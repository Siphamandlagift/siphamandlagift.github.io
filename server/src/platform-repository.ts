import { randomUUID } from 'node:crypto';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore, type DocumentReference } from 'firebase-admin/firestore';
import { createPasswordCredentials, generatePasswordResetToken, hashPasswordResetToken, isStrongPassword, verifyPassword } from './auth-utils.js';
import type {
  AddCompanyDocumentInput,
  BrandingSettingsRecord,
  CompanyDocumentRecord,
  CompanyLibraryManagementSettings,
  CompanyRecord,
  CompanyUsageSummary,
  CreateCompanyInput,
  PlatformAdminRecord,
  PlatformAdminSummary,
  SubscriptionPlan,
  SubscriptionRecord,
  UpdateCompanyCostInput,
  UpdateCompanySubscriptionInput,
} from './contracts.js';

const COMPANIES_COLLECTION_ID = 'companies';
const PLATFORM_ADMINS_COLLECTION_ID = 'platformAdmins';
const PLATFORM_SETTINGS_COLLECTION_ID = 'platformSettings';
const PLATFORM_BRANDING_DOC_ID = 'branding';
const PLATFORM_PASSWORD_RESET_TOKENS_COLLECTION_ID = 'platformPasswordResetTokens';
// Same 1-hour lifetime as the company-level flow's own passwordResetLifetimeMs (repository.ts).
const platformPasswordResetLifetimeMs = 60 * 60 * 1000;
const defaultPlatformBranding: BrandingSettingsRecord = { themeId: 'ocean', companyLogoDataUrl: null, backgroundImageUrl: null };

// Company-agnostic Firestore operations — things that have to run BEFORE any companyId is known,
// so they can't go through FirestoreLmsRepository (which always operates inside one already-known
// company's document tree). Today that's exactly the handful of auth entry points that receive
// only a login identifier or a password-reset token, nothing that names a company directly:
// login, resolve-roles, SSO callback, and password-reset request/validate/confirm.
function getFirestoreClient(): Firestore {
  const app = getApps().length > 0 ? getApp() : initializeApp();
  return getFirestore(app);
}

// A collection-group query matches documents named `authAccounts` under ANY company, so the
// company a match belongs to has to be read back off the document's own location — the parent of
// an `authAccounts` subcollection is always the `companies/{companyId}` document.
function companyIdFromSubcollectionDoc(ref: DocumentReference): string | null {
  return ref.parent.parent?.id ?? null;
}

// Resolves every company whose authAccounts contain a matching login identifier (username or
// email — this app has always accepted either at login, see AuthAccountRecord.username vs.
// .email). Email/username uniqueness is only enforced WITHIN one company at write time (see
// createAdministratorAccount/upsertManagedUserCredentials), so two different companies can
// legitimately end up with accounts sharing an identifier — most concretely, every brand-new
// company's seeded default admin used to be identical across all companies. Returning every
// candidate (instead of just the first Firestore happens to return) lets callers verify the
// actual credential/token against each one and commit only to the company where that
// verification succeeds, rather than trusting an arbitrary match.
export async function resolveCompanyIdsForLoginIdentifier(identifier: string): Promise<string[]> {
  const normalized = identifier.trim().toLowerCase();
  if (!normalized) {
    return [];
  }

  const firestore = getFirestoreClient();
  const [byEmail, byUsername] = await Promise.all([
    firestore.collectionGroup('authAccounts').where('emailLower', '==', normalized).get(),
    firestore.collectionGroup('authAccounts').where('usernameLower', '==', normalized).get(),
  ]);

  const companyIds = new Set<string>();
  for (const doc of [...byEmail.docs, ...byUsername.docs]) {
    const companyId = companyIdFromSubcollectionDoc(doc.ref);
    if (companyId) {
      companyIds.add(companyId);
    }
  }

  return [...companyIds];
}

// Resolves which company a password-reset token belongs to, by hashing it the same way
// createPasswordResetRequest/resetPassword do and matching against the stored tokenHash.
export async function resolveCompanyIdForPasswordResetToken(token: string): Promise<string | null> {
  if (!token) {
    return null;
  }

  const tokenHash = hashPasswordResetToken(token);
  const firestore = getFirestoreClient();
  const snapshot = await firestore.collectionGroup('passwordResetTokens').where('tokenHash', '==', tokenHash).limit(1).get();

  if (snapshot.empty) {
    return null;
  }

  return companyIdFromSubcollectionDoc(snapshot.docs[0]!.ref);
}

export type CompanySubscriptionContext = { active: boolean; plan: SubscriptionPlan; libraryManagementEnabled: boolean };

// Fail-closed subscription gate applied to every authenticated, company-scoped request (see
// attachRequestContext in server.ts): a company must have status exactly 'active' AND be within
// its subscription's start/end date window, or every route for that company is rejected. Also
// returns the plan, so attachRequestContext can attach it to the request for the plan-feature
// checks in plan-features.ts, without a second Firestore read for the same document. Reads the
// companies/{companyId} document directly (bypassing FirestoreLmsRepository, which only knows
// about the LmsDataStore-shaped fields, not the company identity/subscription fields that live
// alongside them on the same document) — cheap at the "Super-Admin-managed, small number of
// companies" scale this app runs at. Also returns libraryManagementEnabled from that same read —
// an independent add-on flag, not part of `subscription` (see requireLibraryManagement).
export async function getCompanySubscriptionContext(companyId: string): Promise<CompanySubscriptionContext> {
  if (!companyId) {
    return { active: false, plan: 'enterprise', libraryManagementEnabled: false };
  }

  const firestore = getFirestoreClient();
  const snapshot = await firestore.collection('companies').doc(companyId).get();
  if (!snapshot.exists) {
    return { active: false, plan: 'enterprise', libraryManagementEnabled: false };
  }

  const companyData = snapshot.data() as { subscription?: { status?: string; startDate?: string; endDate?: string; plan?: SubscriptionPlan }; libraryManagement?: { enabled?: boolean } } | undefined;
  const subscription = companyData?.subscription;
  const libraryManagementEnabled = companyData?.libraryManagement?.enabled === true;
  // Fails open on plan (defaults to the unrestricted tier) when the field is missing/malformed —
  // this is a display/access-shaping value, not the security boundary (that's `active` below,
  // which fails closed on anything other than exactly 'active' and currently within its window).
  const plan: SubscriptionPlan = subscription?.plan ?? 'enterprise';

  if (!subscription || subscription.status !== 'active' || !subscription.endDate || !subscription.startDate) {
    return { active: false, plan, libraryManagementEnabled };
  }

  const now = Date.now();
  // A Super Admin can schedule a subscription to begin in the future (e.g. onboarding set up
  // ahead of the agreed start date) — the "Start date" field means nothing if access is granted
  // the moment status flips to 'active', regardless of whether that date has actually arrived yet.
  //
  // endDate is a bare "YYYY-MM-DD" (no time component — see updateSubscriptionSchema/
  // createCompanySchema in super-admin-routes.ts), and `new Date("2026-09-22")` parses as UTC
  // MIDNIGHT AT THE START of that day. Comparing straight against that instant cut a company off
  // from the very first minute of its own end date — up to ~24 hours before a reasonable person
  // (paying "through" that date) would expect, depending on the caller's UTC offset. Compare
  // against the END of the end date instead, so a company keeps access for the whole day it was
  // promised.
  const endOfEndDate = new Date(subscription.endDate);
  endOfEndDate.setUTCHours(23, 59, 59, 999);
  const active = now >= new Date(subscription.startDate).getTime() && now <= endOfEndDate.getTime();
  return { active, plan, libraryManagementEnabled };
}

export async function getCompanyPlan(companyId: string): Promise<SubscriptionPlan> {
  return (await getCompanySubscriptionContext(companyId)).plan;
}

// --- Phase 3: Super Admin platform operations ---

// Create-or-update by id — used by the one-time super-admin seed (see super-admin-routes.ts's
// buildPlatformAdminRecord and seed-super-admin.ts), which is deliberately re-runnable rather than
// a strict one-shot create, so a mistyped email/password can be corrected with another run instead
// of needing a separate "delete the wrong one first" step.
export async function upsertPlatformAdmin(record: PlatformAdminRecord): Promise<void> {
  const firestore = getFirestoreClient();
  await firestore.collection(PLATFORM_ADMINS_COLLECTION_ID).doc(record.id).set(record, { merge: true });
}

export async function findPlatformAdminByEmail(email: string): Promise<PlatformAdminRecord | null> {
  const normalized = email.trim().toLowerCase();
  if (!normalized) {
    return null;
  }

  const firestore = getFirestoreClient();
  const snapshot = await firestore.collection(PLATFORM_ADMINS_COLLECTION_ID).where('emailLower', '==', normalized).limit(1).get();
  if (snapshot.empty) {
    return null;
  }

  return snapshot.docs[0]!.data() as PlatformAdminRecord;
}

export async function listPlatformAdmins(): Promise<PlatformAdminSummary[]> {
  const firestore = getFirestoreClient();
  const snapshot = await firestore.collection(PLATFORM_ADMINS_COLLECTION_ID).get();
  return snapshot.docs.map((doc) => {
    const data = doc.data() as PlatformAdminRecord;
    return { id: data.id, name: data.name, email: data.email };
  });
}

export type CreatePlatformAdminResult =
  | { status: 'ok'; admin: PlatformAdminSummary }
  | { status: 'email-taken' }
  | { status: 'invalid' };

// Unlike upsertPlatformAdmin above (create-or-overwrite-by-id, only meant for the re-runnable
// seed script), this is a genuine create: a fresh random id every time, and it refuses outright
// if the email is already in use rather than silently overwriting that admin's password.
export async function createPlatformAdmin(input: { name: string; email: string; password: string }): Promise<CreatePlatformAdminResult> {
  const name = input.name.trim();
  const email = input.email.trim();
  const emailLower = email.toLowerCase();

  if (!name || !emailLower || !isStrongPassword(input.password)) {
    return { status: 'invalid' };
  }

  const existing = await findPlatformAdminByEmail(emailLower);
  if (existing) {
    return { status: 'email-taken' };
  }

  const credentials = createPasswordCredentials(input.password);
  const record: PlatformAdminRecord = {
    id: `super-admin-${randomUUID()}`,
    role: 'super-admin',
    name,
    email,
    emailLower,
    passwordHash: credentials.passwordHash,
    passwordSalt: credentials.passwordSalt,
  };

  const firestore = getFirestoreClient();
  await firestore.collection(PLATFORM_ADMINS_COLLECTION_ID).doc(record.id).set(record);

  return { status: 'ok', admin: { id: record.id, name: record.name, email: record.email } };
}

export type UpdatePlatformAdminProfileResult =
  | { status: 'ok'; admin: PlatformAdminSummary }
  | { status: 'invalid' }
  | { status: 'email-taken' }
  | { status: 'not-found' };

// A Super Admin's own self-service "My Profile" — unlike a company admin/manager/student, there's
// no higher authority to ask for a change ("contact your administrator" doesn't apply at the top
// of the hierarchy), so email is editable here too, not locked the way it is everywhere else in
// this app. The uniqueness check and the write run inside one transaction — same reasoning as
// updateCompanySlug's own transaction above: a plain read-then-write here would leave a window
// where two concurrent profile updates could both see the new email as "not taken" before either
// commits, letting two Super Admin accounts end up sharing one login email.
export async function updatePlatformAdminProfile(adminId: string, input: { name: string; email: string }): Promise<UpdatePlatformAdminProfileResult> {
  const name = input.name.trim();
  const email = input.email.trim();
  const emailLower = email.toLowerCase();

  if (!name || !emailLower) {
    return { status: 'invalid' };
  }

  const firestore = getFirestoreClient();
  const ref = firestore.collection(PLATFORM_ADMINS_COLLECTION_ID).doc(adminId);

  return firestore.runTransaction(async (transaction): Promise<UpdatePlatformAdminProfileResult> => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) {
      return { status: 'not-found' };
    }

    const current = snapshot.data() as PlatformAdminRecord;
    if (emailLower !== current.emailLower) {
      const conflict = await transaction.get(
        firestore.collection(PLATFORM_ADMINS_COLLECTION_ID).where('emailLower', '==', emailLower).limit(1),
      );
      if (!conflict.empty && conflict.docs[0]!.id !== adminId) {
        return { status: 'email-taken' };
      }
    }

    transaction.set(ref, { name, email, emailLower }, { merge: true });
    return { status: 'ok', admin: { id: adminId, name, email } };
  });
}

export type ChangePlatformAdminPasswordResult =
  | { status: 'ok' }
  | { status: 'invalid-password' }
  | { status: 'incorrect-current-password' }
  | { status: 'not-found' };

// The logged-in counterpart of resetPlatformAdminPassword above (which only ever runs from a
// forgot-password EMAIL token, for someone who's locked out). This is for a Super Admin who's
// already signed in and just wants to change their own password — so it verifies the CURRENT
// password instead of a token, the same self-service shape every other role's own profile page
// already offers.
export async function changePlatformAdminPassword(adminId: string, currentPassword: string, newPassword: string): Promise<ChangePlatformAdminPasswordResult> {
  if (!isStrongPassword(newPassword)) {
    return { status: 'invalid-password' };
  }

  const firestore = getFirestoreClient();
  const ref = firestore.collection(PLATFORM_ADMINS_COLLECTION_ID).doc(adminId);
  const snapshot = await ref.get();
  if (!snapshot.exists) {
    return { status: 'not-found' };
  }

  const admin = snapshot.data() as PlatformAdminRecord;
  if (!verifyPassword(currentPassword, admin.passwordSalt, admin.passwordHash)) {
    return { status: 'incorrect-current-password' };
  }

  const credentials = createPasswordCredentials(newPassword);
  await ref.set({ passwordHash: credentials.passwordHash, passwordSalt: credentials.passwordSalt }, { merge: true });
  return { status: 'ok' };
}

// Platform-level counterpart of repository.ts's createPasswordResetRequest/
// getPasswordResetTokenStatus/resetPassword, simplified since a Super Admin isn't scoped to any
// company: tokens live in their own top-level collection, keyed by the token's own hash as the
// document id — a direct doc(hash).get() rather than the company flow's collection-group query,
// since there's no cross-company ambiguity to resolve here at all.
export async function createPlatformPasswordResetRequest(email: string): Promise<{ token: string; adminName: string; adminEmail: string; expiresAt: string } | null> {
  const admin = await findPlatformAdminByEmail(email);
  if (!admin) {
    return null;
  }

  const token = generatePasswordResetToken();
  const issuedAt = new Date();
  const expiresAt = new Date(issuedAt.getTime() + platformPasswordResetLifetimeMs);

  const firestore = getFirestoreClient();
  await firestore.collection(PLATFORM_PASSWORD_RESET_TOKENS_COLLECTION_ID).doc(hashPasswordResetToken(token)).set({
    adminId: admin.id,
    createdAt: issuedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    consumedAt: null,
  });

  return { token, adminName: admin.name, adminEmail: admin.email, expiresAt: expiresAt.toISOString() };
}

type PlatformPasswordResetTokenDoc = {
  adminId: string;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
};

async function findActivePlatformPasswordResetToken(token: string) {
  const firestore = getFirestoreClient();
  const ref = firestore.collection(PLATFORM_PASSWORD_RESET_TOKENS_COLLECTION_ID).doc(hashPasswordResetToken(token));
  const snapshot = await ref.get();
  if (!snapshot.exists) {
    return null;
  }

  const record = snapshot.data() as PlatformPasswordResetTokenDoc;
  if (record.consumedAt || new Date(record.expiresAt).getTime() <= Date.now()) {
    return null;
  }

  const firestoreAdmins = await firestore.collection(PLATFORM_ADMINS_COLLECTION_ID).doc(record.adminId).get();
  if (!firestoreAdmins.exists) {
    return null;
  }

  return { ref, record, admin: firestoreAdmins.data() as PlatformAdminRecord };
}

export async function getPlatformPasswordResetTokenStatus(token: string): Promise<{ valid: boolean; email?: string; expiresAt?: string }> {
  const match = await findActivePlatformPasswordResetToken(token);
  if (!match) {
    return { valid: false };
  }

  return { valid: true, email: match.admin.email, expiresAt: match.record.expiresAt };
}

export async function resetPlatformAdminPassword(token: string, nextPassword: string): Promise<{ name: string; email: string } | null> {
  const password = nextPassword.trim();
  if (!isStrongPassword(password)) {
    return null;
  }

  const match = await findActivePlatformPasswordResetToken(token);
  if (!match) {
    return null;
  }

  const credentials = createPasswordCredentials(password);
  const firestore = getFirestoreClient();
  const adminRef = firestore.collection(PLATFORM_ADMINS_COLLECTION_ID).doc(match.admin.id);

  await Promise.all([
    adminRef.set({ passwordHash: credentials.passwordHash, passwordSalt: credentials.passwordSalt }, { merge: true }),
    match.ref.set({ consumedAt: new Date().toISOString() }, { merge: true }),
  ]);

  return { name: match.admin.name, email: match.admin.email };
}

// A company document that somehow lost or never got its subscription object (a manual Firestore
// edit, a partial write, a legacy record) must still produce a well-formed CompanyRecord — every
// caller of listCompanies()/getCompanyRecord() (the Super Admin companies list, getCompanyUsage,
// createAdministratorAccount's license check, ...) reads subscription.* without a null check,
// same assumption the type itself makes (CompanyRecord.subscription is non-optional). Defaulting
// here, at the one shared read boundary, is the same "normalize defensively at the read boundary"
// convention repository.ts's normalizeData() uses — it means every one of those call sites never
// has to guard against this itself. The default fails closed (status 'cancelled', same as
// getCompanySubscriptionContext's own handling of a missing subscription) so a company in this
// state reads as inactive/needing attention rather than silently looking like a normal active one.
const missingSubscriptionDefault: SubscriptionRecord = {
  plan: 'starter',
  licenseLimit: 0,
  startDate: '',
  endDate: '',
  status: 'cancelled',
};

function companyDocToRecord(id: string, data: FirebaseFirestore.DocumentData): CompanyRecord {
  return {
    id,
    name: data['name'],
    createdAt: data['createdAt'],
    createdBySuperAdminId: data['createdBySuperAdminId'],
    subscription: data['subscription'] ?? missingSubscriptionDefault,
    ...(typeof data['slug'] === 'string' && data['slug'] ? { slug: data['slug'] } : {}),
    ...(data['cost'] ? { cost: data['cost'] } : {}),
    ...(Array.isArray(data['documents']) ? { documents: data['documents'] } : {}),
    ...(data['libraryManagement'] ? { libraryManagement: data['libraryManagement'] } : {}),
  } as CompanyRecord;
}

export async function listCompanies(): Promise<CompanyRecord[]> {
  const firestore = getFirestoreClient();
  const snapshot = await firestore.collection(COMPANIES_COLLECTION_ID).get();
  return snapshot.docs.map((doc) => companyDocToRecord(doc.id, doc.data()));
}

export async function getCompanyRecord(companyId: string): Promise<CompanyRecord | null> {
  if (!companyId) {
    return null;
  }

  const firestore = getFirestoreClient();
  const snapshot = await firestore.collection(COMPANIES_COLLECTION_ID).doc(companyId).get();
  if (!snapshot.exists) {
    return null;
  }

  return companyDocToRecord(snapshot.id, snapshot.data()!);
}

// Best available URL segment for a company — its custom .../login/{slug} slug when the Super
// Admin has set one, otherwise companyId itself (always present, always unique, just not as
// pretty). Called after every login/switch-role/SSO completion (see server.ts) so the resulting
// dashboard URL always names a company, not just ones that happen to have a custom slug.
export async function getCompanyUrlSlug(companyId: string): Promise<string> {
  const company = await getCompanyRecord(companyId);
  return company?.slug ?? companyId;
}

// Permanently wipes every one of this company's documents — the companies/{companyId} document
// itself AND every subcollection under it (students, offerings, authAccounts, submissions, the
// lot), via Firestore's own recursiveDelete rather than this file enumerating each subcollection
// name by hand (see FirestoreCollectionName in repository.ts for how long that list already is).
// Irreversible: the caller (DELETE /api/platform/companies/:companyId in super-admin-routes.ts)
// is responsible for getting explicit, typed confirmation before ever calling this. Storage
// cleanup (lms-uploads/{companyId}/...) is handled by that same route, not here, since the
// Storage bucket name isn't known at this module's level.
export async function deleteCompanyRecord(companyId: string): Promise<void> {
  const firestore = getFirestoreClient();
  await firestore.recursiveDelete(firestore.collection(COMPANIES_COLLECTION_ID).doc(companyId));
}

// Public, pre-login lookup (see GET /api/companies/:slug/branding in server.ts) — the one way an
// unauthenticated visitor's browsable URL resolves to a specific company, so this must never
// return more than an exact, unambiguous match (a plain equality query already guarantees that;
// slug uniqueness itself is enforced at write time by updateCompanySlug below).
export async function getCompanyRecordBySlug(slug: string): Promise<CompanyRecord | null> {
  const normalized = slug.trim().toLowerCase();
  if (!normalized) {
    return null;
  }

  const firestore = getFirestoreClient();
  const snapshot = await firestore.collection(COMPANIES_COLLECTION_ID).where('slug', '==', normalized).limit(1).get();
  if (snapshot.empty) {
    return null;
  }

  return companyDocToRecord(snapshot.docs[0]!.id, snapshot.docs[0]!.data());
}

function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'company';
}

export async function createCompanyRecord(input: CreateCompanyInput, createdBySuperAdminId: string): Promise<CompanyRecord> {
  const firestore = getFirestoreClient();
  const companyId = `${slugify(input.name)}-${randomUUID().slice(0, 8)}`;

  const record: CompanyRecord = {
    id: companyId,
    name: input.name.trim(),
    createdAt: new Date().toISOString(),
    createdBySuperAdminId,
    subscription: {
      plan: input.plan,
      licenseLimit: input.licenseLimit,
      startDate: input.startDate,
      endDate: input.endDate,
      status: 'active',
    },
  };

  // {merge: true} matches FirestoreLmsRepository's own write() convention (repository.ts) — this
  // document will also gain LmsDataStore's operational singleton fields (branding, currentKpiYear,
  // ...) the moment anything reads/writes through that company's repository for the first time, and
  // this write must not be the thing that clobbers those later (or vice versa).
  await firestore.collection(COMPANIES_COLLECTION_ID).doc(companyId).set(record, { merge: true });
  return record;
}

export async function updateCompanySubscription(companyId: string, patch: UpdateCompanySubscriptionInput): Promise<CompanyRecord | null> {
  const existing = await getCompanyRecord(companyId);
  if (!existing) {
    return null;
  }

  const nextSubscription = {
    ...existing.subscription,
    ...(patch.plan !== undefined ? { plan: patch.plan } : {}),
    ...(patch.licenseLimit !== undefined ? { licenseLimit: patch.licenseLimit } : {}),
    ...(patch.startDate !== undefined ? { startDate: patch.startDate } : {}),
    ...(patch.endDate !== undefined ? { endDate: patch.endDate } : {}),
    ...(patch.status !== undefined ? { status: patch.status } : {}),
  };

  const firestore = getFirestoreClient();
  await firestore.collection(COMPANIES_COLLECTION_ID).doc(companyId).set({ subscription: nextSubscription }, { merge: true });

  return { ...existing, subscription: nextSubscription };
}

// Library Management is an independent add-on toggle, not a field on `subscription` above — see
// CompanyLibraryManagementSettings' own comment on CompanyRecord. Same plain merge-set shape as
// updateCompanySubscription; 'basic' is hardcoded since it's the only tier that exists so far.
export async function updateLibraryManagementSetting(companyId: string, enabled: boolean): Promise<CompanyRecord | null> {
  const existing = await getCompanyRecord(companyId);
  if (!existing) {
    return null;
  }

  const libraryManagement: CompanyLibraryManagementSettings = { enabled, tier: 'basic' };

  const firestore = getFirestoreClient();
  await firestore.collection(COMPANIES_COLLECTION_ID).doc(companyId).set({ libraryManagement }, { merge: true });

  return { ...existing, libraryManagement };
}

export async function updateCompanyCost(companyId: string, input: UpdateCompanyCostInput): Promise<CompanyRecord | null> {
  const existing = await getCompanyRecord(companyId);
  if (!existing) {
    return null;
  }

  const firestore = getFirestoreClient();
  await firestore.collection(COMPANIES_COLLECTION_ID).doc(companyId).set({ cost: input }, { merge: true });

  return { ...existing, cost: input };
}

// Read-modify-write runs inside a transaction (unlike updateCompanySubscription/updateCompanyCost
// above, which just overwrite a single field) because this APPENDS to a list — two Super Admins
// adding a document to the same company at nearly the same moment would otherwise race: both read
// the same starting array, both append, and whichever write lands second silently discards the
// first document instead of both surviving. Firestore retries the transaction automatically if the
// document changes between this read and the write.
export async function addCompanyDocument(companyId: string, input: AddCompanyDocumentInput): Promise<CompanyDocumentRecord | null> {
  const firestore = getFirestoreClient();
  const companyRef = firestore.collection(COMPANIES_COLLECTION_ID).doc(companyId);
  const document: CompanyDocumentRecord = {
    id: randomUUID(),
    label: input.label,
    fileName: input.fileName,
    url: input.url,
    uploadedAt: new Date().toISOString(),
    ...(input.slot ? { slot: input.slot } : {}),
  };

  return firestore.runTransaction(async (transaction): Promise<CompanyDocumentRecord | null> => {
    const snapshot = await transaction.get(companyRef);
    if (!snapshot.exists) {
      return null;
    }

    const existingDocuments: CompanyDocumentRecord[] = Array.isArray(snapshot.data()?.['documents']) ? snapshot.data()!['documents'] : [];
    // A standard slot (SLA/Invoice) holds exactly one file — uploading a new one into an already
    // occupied slot replaces it instead of leaving the old one stranded in the list alongside it.
    const withoutReplacedSlot = input.slot
      ? existingDocuments.filter((existingDocument) => existingDocument.slot !== input.slot)
      : existingDocuments;
    transaction.set(companyRef, { documents: [...withoutReplacedSlot, document] }, { merge: true });
    return document;
  });
}

export type RemoveCompanyDocumentResult = { status: 'ok' } | { status: 'not-found' };

export async function removeCompanyDocument(companyId: string, documentId: string): Promise<RemoveCompanyDocumentResult> {
  const firestore = getFirestoreClient();
  const companyRef = firestore.collection(COMPANIES_COLLECTION_ID).doc(companyId);

  return firestore.runTransaction(async (transaction): Promise<RemoveCompanyDocumentResult> => {
    const snapshot = await transaction.get(companyRef);
    if (!snapshot.exists) {
      return { status: 'not-found' };
    }

    const existingDocuments: CompanyDocumentRecord[] = Array.isArray(snapshot.data()?.['documents']) ? snapshot.data()!['documents'] : [];
    const remaining = existingDocuments.filter((document) => document.id !== documentId);
    if (remaining.length === existingDocuments.length) {
      return { status: 'not-found' };
    }

    transaction.set(companyRef, { documents: remaining }, { merge: true });
    return { status: 'ok' };
  });
}

export type UpdateCompanySlugResult =
  | { status: 'ok'; company: CompanyRecord }
  | { status: 'not-found' }
  | { status: 'invalid' }
  | { status: 'taken' };

// Sets/changes the slug a company's own branded login page (.../login/{slug}) is reached at —
// see getCompanyRecordBySlug's own comment for why this must stay unambiguous. Format matches
// slugify's own output (lowercase letters/digits/hyphens only) so a Super Admin can't
// accidentally create a slug the URL router or slugify's own future auto-suggestions would mangle.
//
// The uniqueness check and the write run inside one Firestore transaction — checking then writing
// as two separate calls (the original implementation) left a real race: two concurrent requests
// assigning the same slug to two different companies could both read "not taken" before either
// wrote, so both would commit, leaving getCompanyRecordBySlug's plain equality query to return
// whichever of the two documents Firestore happened to order first — an arbitrary, non-deterministic
// company for anyone visiting that slug's login URL. A transaction closes this: Firestore tracks
// the query's result set as part of the transaction's read set, so if the losing request's query
// result changes before it commits (because the winner's write landed first), its transaction is
// invalidated and automatically retried — on retry it sees the now-conflicting document and
// correctly returns 'taken' instead of also committing.
export async function updateCompanySlug(companyId: string, rawSlug: string): Promise<UpdateCompanySlugResult> {
  const slug = rawSlug.trim().toLowerCase();
  if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(slug)) {
    return { status: 'invalid' };
  }

  const firestore = getFirestoreClient();
  const companyRef = firestore.collection(COMPANIES_COLLECTION_ID).doc(companyId);

  return firestore.runTransaction(async (transaction): Promise<UpdateCompanySlugResult> => {
    const [companySnapshot, conflictSnapshot] = await Promise.all([
      transaction.get(companyRef),
      transaction.get(firestore.collection(COMPANIES_COLLECTION_ID).where('slug', '==', slug).limit(1)),
    ]);

    if (!companySnapshot.exists) {
      return { status: 'not-found' };
    }

    const conflictDoc = conflictSnapshot.docs[0];
    if (conflictDoc && conflictDoc.id !== companyId) {
      return { status: 'taken' };
    }

    transaction.set(companyRef, { slug }, { merge: true });
    return { status: 'ok', company: companyDocToRecord(companyId, { ...companySnapshot.data(), slug }) };
  });
}

export async function getCompanyUserCount(companyId: string): Promise<number> {
  const firestore = getFirestoreClient();
  const countSnapshot = await firestore.collection(COMPANIES_COLLECTION_ID).doc(companyId).collection('authAccounts').count().get();
  return countSnapshot.data().count;
}

export async function getCompanyUsage(companyId: string): Promise<CompanyUsageSummary | null> {
  const company = await getCompanyRecord(companyId);
  if (!company) {
    return null;
  }

  const userCount = await getCompanyUserCount(companyId);
  return { userCount, licenseLimit: company.subscription.licenseLimit };
}

// The DEFAULT login screen's branding — shown at the plain /login route, and as the fallback for
// any company that hasn't been given its own slug (or whose slug in the URL doesn't resolve to
// one — see GET /api/companies/:slug/branding in server.ts). A company-aware pre-login screen
// asking the visitor to identify themselves first was tried and deliberately reverted (see the
// login-screen retrofit plan); a company reached by its own URL doesn't have that problem, since
// the company is already known from the URL itself with no visitor input needed. Lives in its own
// top-level singleton document rather than any one company's, since it isn't owned by a company
// at all — only a Super Admin (see super-admin-routes.ts's own branding routes) may change it.
export async function getPlatformBranding(): Promise<BrandingSettingsRecord> {
  const firestore = getFirestoreClient();
  const snapshot = await firestore.collection(PLATFORM_SETTINGS_COLLECTION_ID).doc(PLATFORM_BRANDING_DOC_ID).get();
  if (!snapshot.exists) {
    return defaultPlatformBranding;
  }

  const data = snapshot.data() as Partial<BrandingSettingsRecord> | undefined;
  return {
    themeId: data?.themeId ?? defaultPlatformBranding.themeId,
    companyLogoDataUrl: data?.companyLogoDataUrl ?? null,
    backgroundImageUrl: data?.backgroundImageUrl ?? null,
  };
}

export async function updatePlatformBranding(input: BrandingSettingsRecord): Promise<BrandingSettingsRecord> {
  const firestore = getFirestoreClient();
  await firestore.collection(PLATFORM_SETTINGS_COLLECTION_ID).doc(PLATFORM_BRANDING_DOC_ID).set(input);
  return input;
}

// --- Certificate serial verification (public, cross-company) ---

const CERTIFICATE_SERIALS_COLLECTION_ID = 'certificateSerials';
// Unambiguous alphabet (no 0/O, 1/I/L) so a serial printed on a PDF or read aloud can't be
// misread, and typing one into the public verify page isn't tripped up by a font that renders
// those pairs identically.
const CERTIFICATE_SERIAL_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CERTIFICATE_SERIAL_LENGTH = 10;

// What's stored under certificateSerials/{serialNumber} — a top-level, cross-company collection
// (unlike everything in repository.ts, which lives inside one company's own document tree)
// because the one thing that reads this, the public GET /api/certificates/verify/:serialNumber
// route, has no company context at all: a visitor who was just handed a PDF and is typing its
// serial number in. Deliberately denormalized with everything CertificateVerificationResult needs
// to answer them, rather than just a companyId+studentId pointer, so verification never needs a
// second, company-scoped lookup for a caller who by definition has no company to scope it to.
export type CertificateSerialRecord = {
  serialNumber: string;
  companyId: string;
  studentId: string;
  certificateId: string;
  studentName: string;
  courseName: string;
  companyName: string;
  completionDate: string;
  issuedAt: string;
};

function randomCertificateSerial(): string {
  let code = '';
  for (let index = 0; index < CERTIFICATE_SERIAL_LENGTH; index += 1) {
    code += CERTIFICATE_SERIAL_ALPHABET[Math.floor(Math.random() * CERTIFICATE_SERIAL_ALPHABET.length)];
  }
  return `SC-${code}`;
}

export async function lookupCertificateSerial(serialNumber: string): Promise<CertificateSerialRecord | null> {
  const normalized = serialNumber.trim().toUpperCase();
  if (!normalized) {
    return null;
  }

  const firestore = getFirestoreClient();
  const snapshot = await firestore.collection(CERTIFICATE_SERIALS_COLLECTION_ID).doc(normalized).get();
  return snapshot.exists ? (snapshot.data() as CertificateSerialRecord) : null;
}

// Draws a serial not already in use. A fresh random draw colliding with an existing serial is
// vanishingly unlikely (32^10 possibilities) — this loop is a formality against that, not a real
// contention point the way updateCompanySlug's transaction above guards a genuine race, since
// there's no legitimate reason for two callers to ever contend over the SAME candidate serial.
export async function generateUniqueCertificateSerial(): Promise<string> {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate = randomCertificateSerial();
    const existing = await lookupCertificateSerial(candidate);
    if (!existing) {
      return candidate;
    }
  }

  throw new Error('Could not generate a unique certificate serial number after 10 attempts.');
}

// Permanently records a serial's verification details. Uses create() rather than set() so that
// even in the astronomically unlikely case of two concurrent issuances drawing the same candidate
// serial, the second write fails outright instead of silently overwriting the first certificate's
// verification record with the second certificate's details.
export async function recordCertificateSerial(record: CertificateSerialRecord): Promise<void> {
  const firestore = getFirestoreClient();
  await firestore.collection(CERTIFICATE_SERIALS_COLLECTION_ID).doc(record.serialNumber).create(record);
}
