import { copyFile, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { FieldPath, FieldValue, getFirestore, type DocumentReference, type DocumentSnapshot, type Firestore, type WriteBatch } from 'firebase-admin/firestore';
import { createDefaultData, createDefaultStudentTemplate } from './default-data.js';
import {
  createPasswordCredentials,
  generatePasswordResetToken,
  hashBackupCode,
  hashPasswordResetToken,
  isDefaultDemoCredentialLogin,
  isStrongPassword,
  shouldBlockDefaultDemoCredentialLogin,
  verifyPassword,
} from './auth-utils.js';
import { decryptSecret, encryptSecret } from './encryption.js';
import { buildTotpAuthUri, generateBackupCodes, generateTotpSecret, normalizeBackupCode, verifyTotpCode } from './totp.js';
import QRCode from 'qrcode';
import {
  AdministratorAccountSummary,
  AdministratorDirectoryEntry,
  ApprovalChainStepRecord,
  ApprovalWorkflowSettingsRecord,
  ApprovalWorkflowSettingsUpdateInput,
  AuditLogEntry,
  AuditLogRecordInput,
  AuthAccountRecord,
  AssignmentSubmissionRecord,
  BrandingSettingsUpdateInput,
  CertificateTemplateSettings,
  CertificateTemplateUpdateInput,
  CompanyEngagementSummary,
  CreateAdministratorAccountResult,
  ChangePasswordInput,
  RemoveAdministratorAccountResult,
  ResetAdministratorPasswordResult,
  EnrollmentStudentRecord,
  ExternalTrainingRequestCreateInput,
  ExternalTrainingRequestDocumentsInput,
  ExternalTrainingRequestReviewInput,
  ExternalTrainingRequestUpdateInput,
  HrIntegrationConfigResponse,
  HrIntegrationConfigUpdateInput,
  HrIntegrationRosterRecord,
  HrIntegrationSyncSummary,
  IssuedCertificateRecord,
  KpiApprovalDecisionInput,
  KpiApprovalRecord,
  KpiApprovalStatus,
  LoginRequestInput,
  LoginRole,
  LmsBrandThemeId,
  LmsDataStore,
  ManagerStatePatch,
  ManagedUserCredentialInput,
  ManagedUserCredentialsUpsertResponse,
  MfaDisableResult,
  MfaEnrollmentConfirmResult,
  MfaEnrollmentStartResponse,
  MfaStatusResponse,
  PasswordResetTokenStatus,
  QuizSubmissionAnswerRecord,
  QuizSubmissionRecord,
  StudentAssessmentAttemptRecord,
  StudentIdpEntryRecord,
  StudentIdpYearRecord,
  StudentKpiEntryRecord,
  StudentKpiScoreRecord,
  StudentKpiYearRecord,
  StudentNotificationRecord,
  StudentSnapshotUpdate,
  StudentRecord,
  StudentSuccessionStatus,
  SubmitKpiTableForApprovalInput,
  SuccessionNominationStatus,
  SuccessionRoleInput,
  SuccessionRoleRecord,
  SuccessionRoleUpdateInput,
  SuccessorNominationCreateInput,
  SuccessorNominationRecord,
  SuccessorNominationUpdateInput,
  SurveySubmissionRecord,
  SystemTrainingManagerRecord,
  TrainingManagerInput,
  TrainingAssessmentQuestion,
  TrainingContentItem,
  TrainingOffering,
  TrainingOfferingUpdate,
  TrainingProviderInput,
  TrainingProviderRecord,
  TrainingProgrammeInput,
  TrainingProgrammeRecord,
  LibraryResourceInput,
  LibraryResourceRecord,
  LibraryCheckoutRecord,
  LibraryFineStatus,
  LibraryHoldRecord,
  LibrarySupplierInput,
  LibrarySupplierRecord,
  LibraryAuthorityInput,
  LibraryAuthorityRecord,
  LibraryBranchInput,
  LibraryBranchRecord,
  LibraryBranchTransferInput,
  LibraryBranchTransferRecord,
  LibraryBranchLoanRequestRecord,
  LibraryBudgetInput,
  LibraryBudgetRecord,
  LibraryOrderInput,
  LibraryOrderRecord,
  LibrarySubscriptionInput,
  LibrarySubscriptionRecord,
  LegalDepositInput,
  LegalDepositRecord,
  LibrarySerialInput,
  LibrarySerialRecord,
  LibrarySerialIssueInput,
  LibrarySerialIssueRecord,
  LibraryItemCopyInput,
  LibraryItemCopyRecord,
  LibraryStockTakeInput,
  LibraryStockTakeRecord,
  LibraryStockTakeEntryRecord,
  LibraryStockTakeEntryResult,
  LibraryDigitalRepositoryItemInput,
  LibraryDigitalRepositoryItemRecord,
  LibraryAnnouncementInput,
  LibraryAnnouncementRecord,
  LibraryCalendarEventInput,
  LibraryCalendarEventRecord,
  LibraryHelpTicketInput,
  LibraryHelpTicketRecord,
} from './contracts.js';

const configuredDataDirectory = process.env['LMS_DATA_DIRECTORY']?.trim();
const dataDirectory = configuredDataDirectory
  ? path.resolve(configuredDataDirectory)
  : path.resolve(process.cwd(), 'server', 'data');
const dataFilePath = path.join(dataDirectory, 'lms-data.json');
const backupDataFilePath = path.join(dataDirectory, 'lms-data.backup.json');
const tempDataFilePath = path.join(dataDirectory, 'lms-data.json.tmp');
// Self-contained inline SVG (base64, since the client concatenates this into an unquoted CSS
// url(...) token — see the matching defaultCourseImage() in student-data.service.ts) rather than
// an external images.unsplash.com URL. That external dependency made a course's thumbnail fail to
// load whenever that third-party host was unreachable from a given user's network (a firewall
// block, an outage) for any course without its own uploaded image — while courses with a real
// thumbnail loaded fine right alongside them, showing up as "some courses just don't load right."
const defaultCourseImage = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnIHdpZHRoPSc0MDAnIGhlaWdodD0nMjI1Jz48ZGVmcz48bGluZWFyR3JhZGllbnQgaWQ9J2cnIHgxPScwJyB5MT0nMCcgeDI9JzEnIHkyPScxJz48c3RvcCBvZmZzZXQ9JzAnIHN0b3AtY29sb3I9JyM2MzY2ZjEnLz48c3RvcCBvZmZzZXQ9JzEnIHN0b3AtY29sb3I9JyMzOGJkZjgnLz48L2xpbmVhckdyYWRpZW50PjwvZGVmcz48cmVjdCB3aWR0aD0nNDAwJyBoZWlnaHQ9JzIyNScgZmlsbD0ndXJsKCNnKScvPjwvc3ZnPg==';
const passwordResetLifetimeMs = 60 * 60 * 1000;
const defaultStudentTemplate = createDefaultStudentTemplate();
// Exported so the one-time companies-migration script (migrate-to-companies.ts) can iterate the
// same authoritative list rather than keeping a second, driftable copy.
export const firestoreCollectionNames = [
  'offerings',
  'students',
  'trainingManagers',
  'managerMessages',
  'mentorshipAssignments',
  'assignmentSubmissions',
  'mentorshipSubmissions',
  'quizSubmissions',
  'externalTrainingRequests',
  'authAccounts',
  'passwordResetTokens',
  'successionRoles',
  'successorNominations',
  'trainingProviders',
  'trainingProgrammes',
  'libraryResources',
  'libraryCheckouts',
  'libraryHolds',
  'librarySuppliers',
  'libraryBudgets',
  'libraryOrders',
  'librarySubscriptions',
  'legalDeposits',
  'librarySerials',
  'librarySerialIssues',
  'libraryItemCopies',
  'libraryStockTakes',
  'libraryStockTakeEntries',
  'libraryDigitalRepositoryItems',
  'libraryAnnouncements',
  'libraryCalendarEvents',
  'libraryHelpTickets',
  'libraryAuthorities',
  'libraryBranches',
  'libraryBranchTransfers',
  'libraryBranchLoanRequests',
  'auditLogs',
] as const satisfies readonly FirestoreCollectionName[];

type FirestoreCollectionName = Exclude<keyof LmsDataStore, 'branding' | 'updatedAt' | 'currentKpiYear' | 'kpiYearsOpened' | 'currentIdpYear' | 'idpYearsOpened' | 'hrIntegration'>;
type FirestoreCollectionRecord<Name extends FirestoreCollectionName> = LmsDataStore[Name] extends Array<infer Item>
  ? Item & { id: string }
  : never;
type FirestoreBatchOperation = (batch: WriteBatch) => void;

function syncPublishedOfferingsToStudents(data: LmsDataStore): LmsDataStore {
  const publishedOfferings = data.offerings.filter((offering) => offering.status === 'Published');
  const publishedOfferingIds = new Set(publishedOfferings.map((offering) => offering.id));
  const publishedOfferingTitles = new Set(publishedOfferings.map((offering) => offering.title));
  const validAssessmentOfferingKeys = new Set(publishedOfferings.flatMap((offering) => [offering.id, offering.title]));

  const students = data.students.map((student) => {
    const assignedOfferingIdSet = new Set(student.assignedOfferingIds);

    // Only retain course cards for offerings the student is explicitly assigned to.
    const retainedCourses = student.courses.filter((course) => {
      if (course.offeringId) {
        return publishedOfferingIds.has(course.offeringId) && assignedOfferingIdSet.has(course.offeringId);
      }
      const matchedOffering = publishedOfferings.find((o) => o.title === course.name);
      return matchedOffering ? assignedOfferingIdSet.has(matchedOffering.id) : false;
    });
    const courseByOfferingId = new Map(retainedCourses.filter((course) => course.offeringId).map((course) => [course.offeringId!, course]));
    const courseByName = new Map(retainedCourses.map((course) => [course.name, course]));

    const nextCourses = retainedCourses.map((course) => {
      const matchedOffering = course.offeringId
        ? publishedOfferings.find((offering) => offering.id === course.offeringId)
        : publishedOfferings.find((offering) => offering.title === course.name);

      if (!matchedOffering) {
        return course;
      }

      return {
        ...course,
        offeringId: matchedOffering.id,
        name: matchedOffering.title,
        image: matchedOffering.thumbnailDataUrl || course.image || defaultCourseImage,
        description: matchedOffering.description || course.description,
      };
    });

    for (const offering of publishedOfferings) {
      if (courseByOfferingId.has(offering.id) || courseByName.has(offering.title)) {
        continue;
      }

      // Only push a course card when the student is explicitly assigned to this offering.
      if (!assignedOfferingIdSet.has(offering.id)) {
        continue;
      }

      nextCourses.unshift({
        offeringId: offering.id,
        name: offering.title,
        progress: 0,
        image: offering.thumbnailDataUrl || defaultCourseImage,
        completed: false,
        description: offering.description,
      });
    }

    // Only retain notified-offering tracking and notifications for assigned published offerings.
    const notifiedOfferingIds = student.notifiedOfferingIds.filter(
      (offeringId) => publishedOfferingIds.has(offeringId) && assignedOfferingIdSet.has(offeringId),
    );
    const notifications = student.notifications.filter((notification) => {
      if (!notification.id.startsWith('course-')) return true;
      const offeringId = notification.id.slice('course-'.length);
      return publishedOfferingIds.has(offeringId) && assignedOfferingIdSet.has(offeringId);
    });
    const assessmentAttempts = Object.fromEntries(
      Object.entries(student.assessmentAttempts ?? {}).filter(([assessmentKey]) => {
        const [offeringKey] = assessmentKey.split('::');
        return validAssessmentOfferingKeys.has(offeringKey);
      }),
    );

    for (const offering of publishedOfferings) {
      if (notifiedOfferingIds.includes(offering.id)) {
        continue;
      }

      // Only notify the student if they are explicitly assigned to this offering.
      if (!assignedOfferingIdSet.has(offering.id)) {
        continue;
      }

      notifiedOfferingIds.push(offering.id);
      notifications.unshift(createOfferingNotification(offering));
    }

    return {
      ...student,
      courses: nextCourses,
      notifications,
      notifiedOfferingIds,
      assessmentAttempts,
    } satisfies StudentRecord;
  });

  return {
    ...data,
    students,
  };
}

function createOfferingNotification(offering: TrainingOffering): StudentNotificationRecord {
  return {
    id: `course-${offering.id}`,
    badge: 'Course',
    title: 'New course available',
    body: `${offering.title} has been loaded to your learner profile and is ready to open.`,
    dateLabel: 'Just now',
    createdAt: new Date().toISOString(),
    unread: true,
  };
}

function createSuccessionNotification(role: SuccessionRoleRecord): StudentNotificationRecord {
  return {
    id: `succession-${role.id}`,
    badge: 'Succession',
    title: "You've been earmarked for a role",
    body: `You've been identified as a potential successor for ${role.title}. View your succession status on your profile.`,
    dateLabel: 'Just now',
    createdAt: new Date().toISOString(),
    unread: true,
  };
}

// Circulation and user services' "notices" (see the Library Management System design decision):
// deliberately in-app only, and deliberately admin-triggered rather than automatic — there's no
// background job in this app that could notice a due date has passed on its own.
function createLibraryHoldReadyNotification(hold: LibraryHoldRecord, resource: LibraryResourceRecord): StudentNotificationRecord {
  return {
    id: `library-hold-${hold.id}`,
    badge: 'Library',
    title: 'Your hold is ready',
    body: `"${resource.title}" has been checked out to you.`,
    dateLabel: 'Just now',
    createdAt: new Date().toISOString(),
    unread: true,
  };
}

function createLibraryOverdueNotification(checkout: LibraryCheckoutRecord, resource: LibraryResourceRecord): StudentNotificationRecord {
  return {
    id: `library-overdue-${checkout.id}-${Date.now()}`,
    badge: 'Library',
    title: 'Overdue library item',
    body: `"${resource.title}" was due back on ${checkout.dueDate}. Please return it as soon as possible.`,
    dateLabel: 'Just now',
    createdAt: new Date().toISOString(),
    unread: true,
  };
}

function createSuccessionIncumbentNotification(role: SuccessionRoleRecord): StudentNotificationRecord {
  return {
    id: `succession-incumbent-${role.id}`,
    badge: 'Succession',
    title: 'Your role has been flagged as business-critical',
    body: `Your manager has identified your position (${role.title}) as a critical role for succession planning. A development entry has been added to your IDP.`,
    dateLabel: 'Just now',
    createdAt: new Date().toISOString(),
    unread: true,
  };
}

function createKpiYearOpenedNotification(year: number): StudentNotificationRecord {
  return {
    id: `kpi-year-${year}`,
    badge: 'Performance',
    title: 'New KPI year started',
    body: `A new KPI year (${year}) has started. Your manager will set up your KPI table for this year.`,
    dateLabel: 'Just now',
    createdAt: new Date().toISOString(),
    unread: true,
  };
}

function createTrainingRequestApprovedNotification(requestId: string, courseName: string): StudentNotificationRecord {
  return {
    id: `training-request-approved-${requestId}-${Date.now()}`,
    badge: 'Training',
    title: 'Training request approved',
    body: `Your request for "${courseName}" has been approved.`,
    dateLabel: 'Just now',
    createdAt: new Date().toISOString(),
    unread: true,
  };
}

function createTrainingRequestNeedsRevisionNotification(requestId: string, courseName: string): StudentNotificationRecord {
  return {
    id: `training-request-revision-${requestId}-${Date.now()}`,
    badge: 'Training',
    title: 'Training request needs changes',
    body: `Your request for "${courseName}" was sent back for changes. Edit and resubmit it for review.`,
    dateLabel: 'Just now',
    createdAt: new Date().toISOString(),
    unread: true,
  };
}

function createIdpYearOpenedNotification(year: number): StudentNotificationRecord {
  return {
    id: `idp-year-${year}`,
    badge: 'IDP',
    title: 'New IDP year started',
    body: `A new IDP year (${year}) has started. Your manager will set up your Individual Development Plan for this year.`,
    dateLabel: 'Just now',
    createdAt: new Date().toISOString(),
    unread: true,
  };
}

// A lightweight placeholder — the manager fills in plannedAction/supportRequired/targetDate
// afterward through the normal IDP screen, same as any other IDP entry.
function createSuccessionIdpEntry(developmentNeed: string, dateCaptured: string): StudentIdpEntryRecord {
  return {
    developmentNeed,
    plannedAction: '',
    supportRequired: '',
    dateCaptured,
    targetDate: '',
    status: 'Not Started',
  };
}

// Only ever returns an Active nomination — Draft/Withdrawn must never reach the learner — and
// deliberately omits nominatedByManagerId / the role's incumbent, per the access rules.
function computeSuccessionStatus(data: LmsDataStore, studentId: string): StudentSuccessionStatus | null {
  const nomination = data.successorNominations.find(
    (entry) => entry.successorStudentId === studentId && entry.status === 'Active',
  );
  if (!nomination) {
    return null;
  }

  const role = data.successionRoles.find((entry) => entry.id === nomination.roleId);
  if (!role) {
    return null;
  }

  return {
    roleTitle: role.title,
    readinessRating: nomination.readinessRating,
    competencyGaps: nomination.competencyGaps,
  };
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function normalizeEnrollmentRole(role: EnrollmentStudentRecord['role'] | LoginRole): EnrollmentStudentRecord['role'] {
  switch (role) {
    case 'training-manager':
      return 'manager';
    // A directory record's base role is always student or manager now — 'administrator' access is
    // granted separately via the isAdmin flag, never as a base role. Legacy 'administrator' values
    // (from data written before that split) fall back to 'student', matching the normalizeData migration.
    case 'administrator':
      return 'student';
    default:
      return role;
  }
}

function normalizeLoginRole(role: EnrollmentStudentRecord['role'] | LoginRole): LoginRole {
  switch (role) {
    case 'manager':
      return 'training-manager';
    default:
      return role;
  }
}

function routeForLoginRole(role: LoginRole) {
  switch (role) {
    case 'administrator':
      return '/admin-profile';
    case 'training-manager':
      return '/training-manager-profile';
    default:
      return '/student-profile';
  }
}

function resolveStudentIdForAccount(data: LmsDataStore, account: Pick<AuthAccountRecord, 'role' | 'email' | 'linkedStudentId'>) {
  if (account.role !== 'student') {
    return undefined;
  }

  if (account.linkedStudentId) {
    return account.linkedStudentId;
  }

  // Email is never validated as unique across the student roster, so more than one student can
  // end up sharing one — in that case this fallback must refuse to guess. Returning an arbitrary
  // first match here is exactly how logging into one account could resolve to a DIFFERENT
  // student's profile/name/course data than the one actually tied to this login.
  const email = account.email.toLowerCase();
  const matches = data.students.filter((entry) => entry.email.toLowerCase() === email);
  return matches.length === 1 ? matches[0].id : undefined;
}

export type ResolvedRoleEntry = {
  role: LoginRole;
  route: string;
  username: string;
  email: string;
  studentId?: string;
  name?: string;
  surname?: string;
};

/** The real "First Last" name behind an account (from its linked directory entry), used to avoid
 *  a username/email-derived placeholder flashing before the real name loads on the client. */
function resolveAccountDisplayNameSync(
  data: LmsDataStore,
  account: Pick<AuthAccountRecord, 'role' | 'email' | 'linkedStudentId'>,
): { name: string; surname: string } | null {
  const studentId = resolveStudentIdForAccount(data, account) ?? account.linkedStudentId;
  if (!studentId) {
    return null;
  }

  const student = data.students.find((entry) => entry.id === studentId);
  return student ? { name: student.name, surname: student.surname } : null;
}

/** The directory record backing this account, regardless of its base role — used to check the
 *  isAdmin flag, which grants full administrator access independently of the student/manager role. */
function resolveLinkedStudentRecord(
  data: LmsDataStore,
  account: Pick<AuthAccountRecord, 'role' | 'email' | 'linkedStudentId'>,
): EnrollmentStudentRecord | null {
  const studentId = resolveStudentIdForAccount(data, account) ?? account.linkedStudentId;
  if (!studentId) {
    return null;
  }

  return data.students.find((entry) => entry.id === studentId) ?? null;
}

/** True for a bare admin account (base role 'administrator', typically created via the Super
 *  Admin's own bootstrap route) AND for a student/manager account promoted to admin through the
 *  isAdmin flag on its linked directory record (the company's own User Management "Admin: Yes"
 *  toggle) — the same two paths login/resolveRoles already grant full administrator access
 *  through, so anything treating "is this account an admin" as just role === 'administrator'
 *  (as the Super Admin's own admin-list/reset-password actions originally did) silently misses
 *  every promoted admin. */
function isAdministratorAccount(data: LmsDataStore, account: Pick<AuthAccountRecord, 'role' | 'email' | 'linkedStudentId'>): boolean {
  if (account.role === 'administrator') {
    return true;
  }

  return resolveLinkedStudentRecord(data, account)?.isAdmin === true;
}

/** Minimal, name/email-only directory of this company's admin users — every authAccount
 *  isAdministratorAccount() considers an admin (bare 'administrator' accounts and promoted
 *  isAdmin===true students/managers alike), the same set that can actually log in and review a
 *  submission. Iterating authAccounts rather than the student roster directly is deliberate: an
 *  isAdmin flag with no login credentials yet couldn't review anything either, so it's correctly
 *  excluded here too. Used to populate the assignment-submission reviewer picker (see
 *  AssignmentSubmissionRecord.assignedReviewerId) — never carries password/hash fields. */
export function buildAdministratorDirectory(data: LmsDataStore): AdministratorDirectoryEntry[] {
  const entries: AdministratorDirectoryEntry[] = [];
  const seenEmails = new Set<string>();

  for (const account of data.authAccounts) {
    if (!isAdministratorAccount(data, account)) {
      continue;
    }

    const email = account.email.trim();
    const normalizedEmail = email.toLowerCase();
    if (!email || seenEmails.has(normalizedEmail)) {
      continue;
    }
    seenEmails.add(normalizedEmail);

    const identity = resolveAccountDisplayNameSync(data, account);
    const name = identity ? `${identity.name} ${identity.surname}`.trim() : account.username;

    entries.push({ id: account.id, name: name || account.username, email });
  }

  return entries.sort((left, right) => left.name.localeCompare(right.name) || left.email.localeCompare(right.email));
}

// resourceId -> copies still available right now, for every 'book'-type library resource —
// see getBootstrap's own comment and LmsBootstrapResponse.libraryAvailableCopies for why this is
// computed here rather than exposing the raw (student-naming) LibraryCheckoutRecord list to
// every role. Electronic resources/research material have no entry here; the client treats any
// id missing from this map as always available (see admin-profile/student-profile's own
// libraryAvailableCopies helpers).
export function computeLibraryAvailableCopies(data: LmsDataStore): Record<string, number> {
  const activeCounts = new Map<string, number>();
  for (const checkout of data.libraryCheckouts) {
    if (checkout.status === 'checked-out') {
      activeCounts.set(checkout.bookId, (activeCounts.get(checkout.bookId) ?? 0) + 1);
    }
  }

  // A copy marked damaged/lost/disposed (see LibraryItemCopyRecord) can't be lent out either —
  // same reasoning as an active checkout, just a different reason it's unavailable. Copy
  // tracking is optional/supplementary, so a resource with no copy rows at all is unaffected —
  // this only ever further reduces availability, never increases it.
  const unavailableCopyCounts = new Map<string, number>();
  for (const copy of data.libraryItemCopies) {
    if (copy.condition !== 'good') {
      unavailableCopyCounts.set(copy.resourceId, (unavailableCopyCounts.get(copy.resourceId) ?? 0) + 1);
    }
  }

  // A copy committed to an 'approved'/'sent' branch loan (see LibraryBranchLoanRequestRecord) is
  // just as unavailable company-wide as one checked out — it's on its way to a different branch
  // for one of that branch's own students. 'requested' doesn't count yet (nothing has been
  // committed), and 'returned'/'closed'/'declined'/'cancelled' no longer count either.
  const outgoingLoanCounts = new Map<string, number>();
  for (const loan of data.libraryBranchLoanRequests) {
    if (loan.status === 'approved' || loan.status === 'sent') {
      outgoingLoanCounts.set(loan.resourceId, (outgoingLoanCounts.get(loan.resourceId) ?? 0) + 1);
    }
  }

  const result: Record<string, number> = {};
  for (const resource of data.libraryResources) {
    if (resource.type === 'book') {
      result[resource.id] = (resource.totalCopies ?? 0)
        - (activeCounts.get(resource.id) ?? 0)
        - (unavailableCopyCounts.get(resource.id) ?? 0)
        - (outgoingLoanCounts.get(resource.id) ?? 0);
    }
  }
  return result;
}

// One row in a branch loan search result — which OTHER branch has this title, and how many
// copies of it are currently available there (see LmsRepository.searchLibraryBranchLoanNetwork).
export type LibraryBranchLoanNetworkSearchResult = {
  lendingBranchId: string;
  lendingBranchName: string;
  resourceId: string;
  title: string;
  author: string;
  language: string;
  availableCopies: number;
};

// Same idea as computeLibraryAvailableCopies, but broken out per branch — used by Branch Loans'
// own search (see searchLibraryBranchLoanNetwork) to find which OTHER branch actually has a copy
// available, not just whether the company as a whole does. Follows the same tracked-copies-else-
// resource.location fallback as libraryResourceHasCopyAtBranch on the client: once a resource has
// any individually tracked copies, those copies' own locations are the only thing that counts —
// resource.location (and the untracked remainder of totalCopies) is ignored entirely rather than
// double-counted. A resource with no tracked copies at all is treated as entirely at its one
// resource.location, for its full totalCopies.
export function computeLibraryAvailableCopiesByBranch(data: LmsDataStore): Record<string, Record<string, number>> {
  const checkoutCountsByResourceAndBranch = new Map<string, Map<string, number>>();
  for (const checkout of data.libraryCheckouts) {
    if (checkout.status !== 'checked-out') {
      continue;
    }
    const byBranch = checkoutCountsByResourceAndBranch.get(checkout.bookId) ?? new Map<string, number>();
    byBranch.set(checkout.branchId, (byBranch.get(checkout.branchId) ?? 0) + 1);
    checkoutCountsByResourceAndBranch.set(checkout.bookId, byBranch);
  }

  const outgoingLoanCountsByResourceAndBranch = new Map<string, Map<string, number>>();
  for (const loan of data.libraryBranchLoanRequests) {
    if (loan.status !== 'approved' && loan.status !== 'sent') {
      continue;
    }
    const byBranch = outgoingLoanCountsByResourceAndBranch.get(loan.resourceId) ?? new Map<string, number>();
    byBranch.set(loan.lendingBranchId, (byBranch.get(loan.lendingBranchId) ?? 0) + 1);
    outgoingLoanCountsByResourceAndBranch.set(loan.resourceId, byBranch);
  }

  const trackedCopiesByResource = new Map<string, LibraryItemCopyRecord[]>();
  for (const copy of data.libraryItemCopies) {
    const copies = trackedCopiesByResource.get(copy.resourceId) ?? [];
    copies.push(copy);
    trackedCopiesByResource.set(copy.resourceId, copies);
  }

  const result: Record<string, Record<string, number>> = {};
  for (const resource of data.libraryResources) {
    if (resource.type !== 'book') {
      continue;
    }

    const checkoutsByBranch = checkoutCountsByResourceAndBranch.get(resource.id) ?? new Map<string, number>();
    const outgoingLoansByBranch = outgoingLoanCountsByResourceAndBranch.get(resource.id) ?? new Map<string, number>();
    const trackedCopies = trackedCopiesByResource.get(resource.id) ?? [];
    const byBranch: Record<string, number> = {};

    if (trackedCopies.length > 0) {
      const goodCopyCountByBranch = new Map<string, number>();
      for (const copy of trackedCopies) {
        if (copy.condition !== 'good') {
          continue;
        }
        goodCopyCountByBranch.set(copy.location, (goodCopyCountByBranch.get(copy.location) ?? 0) + 1);
      }
      for (const [branchId, copyCount] of goodCopyCountByBranch) {
        byBranch[branchId] = Math.max(0, copyCount - (checkoutsByBranch.get(branchId) ?? 0) - (outgoingLoansByBranch.get(branchId) ?? 0));
      }
    } else if (resource.location) {
      byBranch[resource.location] = Math.max(0, (resource.totalCopies ?? 0) - (checkoutsByBranch.get(resource.location) ?? 0) - (outgoingLoansByBranch.get(resource.location) ?? 0));
    }

    result[resource.id] = byBranch;
  }
  return result;
}

function mergeResolvedRole(results: ResolvedRoleEntry[], candidate: ResolvedRoleEntry) {
  const existingIndex = results.findIndex((entry) => entry.role === candidate.role);
  if (existingIndex === -1) {
    results.push(candidate);
    return;
  }

  const existing = results[existingIndex];
  const existingHasStudentId = typeof existing.studentId === 'string' && existing.studentId.trim().length > 0;
  const candidateHasStudentId = typeof candidate.studentId === 'string' && candidate.studentId.trim().length > 0;

  if (!existingHasStudentId && candidateHasStudentId) {
    results[existingIndex] = candidate;
  }
}

export type ResolveRolesOutcome =
  | { status: 'ok'; roles: ResolvedRoleEntry[] }
  // Password verified, but at least one matched account requires a TOTP/backup code — accountIds
  // is every account that verified its password (not just the MFA-enabled one), so
  // finalizeMfaLogin can rebuild the same full role set resolveRoles would otherwise have
  // returned once the code checks out.
  | { status: 'mfa-required'; accountIds: string[] }
  | { status: 'mfa-invalid' };

// Shared by resolveRoles (no MFA required) and finalizeMfaLogin (MFA required and just verified)
// — both need to turn a set of already password-verified accounts into the same resolved role
// list (base role, dual-access student, isAdmin promotion), so this is factored out rather than
// duplicated between them.
function buildResolvedRolesForAccounts(data: LmsDataStore, accounts: AuthAccountRecord[]): ResolvedRoleEntry[] {
  const results: ResolvedRoleEntry[] = [];

  for (const account of accounts) {
    const identity = resolveAccountDisplayNameSync(data, account);

    mergeResolvedRole(results, {
      role: account.role,
      route: account.route,
      username: account.username,
      email: account.email,
      studentId: resolveStudentIdForAccount(data, account),
      name: identity?.name,
      surname: identity?.surname,
    });

    // Dual-access: a training manager or administrator with a linked student profile can also enter the student workspace.
    if ((account.role === 'training-manager' || account.role === 'administrator') && account.linkedStudentId) {
      mergeResolvedRole(results, {
        role: 'student' as const,
        route: '/student-profile',
        username: account.username,
        email: account.email,
        studentId: account.linkedStudentId,
        name: identity?.name,
        surname: identity?.surname,
      });
    }

    // The isAdmin flag on the linked directory record grants full administrator access
    // independently of the account's base role (student or manager).
    const linkedStudentForAdmin = resolveLinkedStudentRecord(data, account);
    if (linkedStudentForAdmin?.isAdmin) {
      mergeResolvedRole(results, {
        role: 'administrator' as const,
        route: '/admin-profile',
        username: account.username,
        email: account.email,
        studentId: resolveStudentIdForAccount(data, account) ?? account.linkedStudentId ?? undefined,
        name: identity?.name,
        surname: identity?.surname,
      });
    }
  }

  return results;
}

// Tries a 6-digit TOTP code first, then falls back to a backup code — used by both the login
// challenge (finalizeMfaLogin) and self-service disable (disableMfa). Returns which method
// matched so the caller knows whether to consume a backup code hash.
function matchMfaCode(account: AuthAccountRecord, code: string): { method: 'totp' } | { method: 'backup'; matchedHash: string } | null {
  const trimmed = code.trim();

  if (account.mfaSecretEncrypted && /^\d{6}$/.test(trimmed)) {
    const secret = decryptSecret(account.mfaSecretEncrypted);
    if (verifyTotpCode(secret, trimmed)) {
      return { method: 'totp' };
    }
  }

  const backupHash = hashBackupCode(normalizeBackupCode(trimmed));
  if (account.mfaBackupCodeHashes?.includes(backupHash)) {
    return { method: 'backup', matchedHash: backupHash };
  }

  return null;
}

function syncLinkedAuthAccounts(data: LmsDataStore) {
  const studentsById = new Map(data.students.map((student) => [student.id, student]));

  // Same reasoning as resolveStudentIdForAccount's own copy of this guard: email is never
  // validated as unique across the roster, so this fallback link must never guess between two
  // students who happen to share one — an ambiguous match is left unlinked, not arbitrarily
  // resolved, to avoid silently attaching an account to the wrong student.
  const studentIdsByEmail = new Map<string, string[]>();
  for (const student of data.students) {
    const key = student.email.toLowerCase();
    const ids = studentIdsByEmail.get(key);
    if (ids) {
      ids.push(student.id);
    } else {
      studentIdsByEmail.set(key, [student.id]);
    }
  }

  // Guard against a linkedStudentId shared by more than one account — a leftover mislink from
  // before resolveStudentIdForAccount/upsertManagedUserCredentials/ensureSwitchStudentProfile were
  // hardened against ambiguous emails could otherwise perpetuate forever below: this function used
  // to trust ANY pre-existing linkedStudentId unconditionally, so two completely different logins
  // sharing one stale link would each keep having that one student's name/email silently re-copied
  // onto them on every single write, forever (this is how one account's login could show a totally
  // different person's profile). Same "never guess when ambiguous" philosophy as the email guard
  // above: an ambiguously-shared link is dropped back to null for every account holding it — a
  // safe, recoverable state, since the per-email fallback just below will only ever re-adopt a
  // student that uniquely matches that one account's own email again.
  const accountCountByLinkedStudentId = new Map<string, number>();
  for (const account of data.authAccounts) {
    if (account.linkedStudentId) {
      accountCountByLinkedStudentId.set(account.linkedStudentId, (accountCountByLinkedStudentId.get(account.linkedStudentId) ?? 0) + 1);
    }
  }

  data.authAccounts = data.authAccounts.reduce<AuthAccountRecord[]>((accounts, account) => {
    const isAmbiguouslyLinked = !!account.linkedStudentId && (accountCountByLinkedStudentId.get(account.linkedStudentId) ?? 0) > 1;
    const emailMatches = account.role === 'student' ? studentIdsByEmail.get(account.email.toLowerCase()) : undefined;
    const linkedStudentId = (isAmbiguouslyLinked ? null : account.linkedStudentId)
      ?? (emailMatches?.length === 1 ? emailMatches[0] : null);

    if (!linkedStudentId) {
      accounts.push(isAmbiguouslyLinked ? { ...account, linkedStudentId: undefined } : account);
      return accounts;
    }

    const linkedStudent = studentsById.get(linkedStudentId);
    if (!linkedStudent) {
      return accounts;
    }

    // An administrator's own base role never follows their linked switch-profile's directory role
    // (always 'manager', see ensureSwitchStudentProfile) — admin access comes from the account's
    // own role or the linked record's isAdmin flag (see isAdministratorAccount), two independent
    // signals by design. Overwriting it here used to silently demote every admin who has a linked
    // student profile down to 'training-manager' on the very next roster write.
    const role = account.role === 'administrator' ? account.role : normalizeLoginRole(linkedStudent.role);
    accounts.push({
      ...account,
      linkedStudentId,
      role,
      route: routeForLoginRole(role),
      email: linkedStudent.email,
    });

    return accounts;
  }, []);
}

function buildStudentFullName(student: Pick<EnrollmentStudentRecord, 'name' | 'surname'>) {
  return [student.name.trim(), student.surname.trim()].filter(Boolean).join(' ');
}

/** The full set of people students can submit an external training request to: the raw
 *  trainingManagers directory plus anyone granted Training Manager access via User Management
 *  (role 'manager', active) — mirrors the client's buildTrainingManagers() merge so a manager
 *  who only exists as a student record with role 'manager' can still be a valid approving manager. */
function resolveApprovingManagers(data: LmsDataStore): SystemTrainingManagerRecord[] {
  const managers = [...data.trainingManagers];
  const seenEmails = new Set(managers.map((manager) => manager.email.trim().toLowerCase()));

  for (const student of data.students) {
    if (student.role !== 'manager' || student.activeStatus !== 'Active') {
      continue;
    }

    const normalizedEmail = student.email.trim().toLowerCase();
    if (!normalizedEmail || seenEmails.has(normalizedEmail)) {
      continue;
    }

    seenEmails.add(normalizedEmail);
    managers.push({
      id: `uploaded-manager-${student.id}`,
      name: buildStudentFullName(student),
      role: student.jobTitle.trim() || 'Training Manager',
      team: student.department.trim() || 'Learning Operations',
      email: student.email.trim(),
    });
  }

  return managers;
}

// Decides whether the caller IS a specific approver-pool entry (see resolveApprovingManagers
// above) — used by decideKpiApproval and the External Training Request review route. Tries the
// id path first: a real, logged-in employee auto-included in the pool via their own student
// record always gets the pool id `uploaded-manager-${studentId}` (see the push above), so a
// direct id comparison against the caller's own identity.studentId is a precise, unambiguous
// match with zero exposure to an email collision. Only falls back to the existing email
// comparison when the caller has no studentId or it doesn't match the pool id — the one case
// that fallback still has to cover is a pure address-book trainingManagers entry describing an
// external approver who's never actually logged into this system, which has no id on the
// caller's side to compare against.
export function isCallerTheApprover(
  approverPoolId: string,
  approverEmail: string,
  caller: { email: string; studentId: string | null },
): boolean {
  if (caller.studentId && `uploaded-manager-${caller.studentId}` === approverPoolId) {
    return true;
  }

  return approverEmail.trim().toLowerCase() === caller.email.trim().toLowerCase();
}

// Feeds the "pick who reviews next" dropdown on both approval chains (training requests and KPI
// tables) — the shared pool above minus whoever has already approved earlier in THIS chain, so
// the same person can't be picked twice in one sequence.
function nextApproverCandidates(
  pool: SystemTrainingManagerRecord[],
  alreadyApprovedIds: string[],
): SystemTrainingManagerRecord[] {
  const approvedIds = new Set(alreadyApprovedIds);
  return pool.filter((manager) => !approvedIds.has(manager.id));
}

/** Best-effort "First Last" display name for an account that has no directory entry yet —
 *  derived from its username/email rather than a hardcoded placeholder. */
function deriveDisplayNameFromIdentity(username: string, email: string): { name: string; surname: string } {
  const titleCase = (segment: string) => segment.length ? segment[0].toUpperCase() + segment.slice(1).toLowerCase() : segment;
  const rawSource = username.trim() || email.split('@')[0] || 'User';
  // A username that's itself a full email address (common when a company just logs people in by
  // email) must still only contribute its local part. Without this, the domain stays glued onto
  // the first "word" and its TLD becomes a meaningless trailing word of its own — e.g. username
  // "jane.doe@acme.co.za" produced name "Jane.doe@acme", surname "Co Za" instead of "Jane Doe".
  const source = rawSource.includes('@') ? rawSource.split('@')[0] : rawSource;
  const words = source.split(/[\s._-]+/).filter(Boolean).map(titleCase);

  if (words.length === 0) {
    return { name: 'User', surname: '' };
  }

  if (words.length === 1) {
    return { name: words[0], surname: 'Profile' };
  }

  return { name: words[0], surname: words.slice(1).join(' ') };
}

function normalizeStudentIdpEntries(entries: unknown): StudentIdpEntryRecord[] {
  if (!Array.isArray(entries)) {
    return [];
  }

  return entries.map((entry) => {
    const candidate = entry as Partial<StudentIdpEntryRecord>;
    const rawStatus = candidate.status;
    const status = rawStatus === 'Not Started' || rawStatus === 'In Progress' || rawStatus === 'Completed' || rawStatus === 'On Hold'
      ? rawStatus
      : 'Not Started';

    return {
      developmentNeed: typeof candidate.developmentNeed === 'string' ? candidate.developmentNeed : '',
      plannedAction: typeof candidate.plannedAction === 'string' ? candidate.plannedAction : '',
      supportRequired: typeof candidate.supportRequired === 'string' ? candidate.supportRequired : '',
      dateCaptured: typeof candidate.dateCaptured === 'string' ? candidate.dateCaptured : '',
      targetDate: typeof candidate.targetDate === 'string' ? candidate.targetDate : '',
      status,
    };
  });
}

function normalizeStudentKpiScore(value: unknown): StudentKpiScoreRecord | null {
  return value === 1 || value === 2 || value === 3 || value === 4 || value === 5 ? value : null;
}

function normalizeStudentKpiEntries(entries: unknown): StudentKpiEntryRecord[] {
  if (!Array.isArray(entries)) {
    return [];
  }

  return entries.map((entry, index) => {
    const candidate = entry as Partial<StudentKpiEntryRecord> & { agreedOutput?: unknown };
    const id = typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id.trim() : `kpi-${Date.now()}-${index}`;
    const weight = typeof candidate.weight === 'number' && Number.isFinite(candidate.weight) ? candidate.weight : 0;
    // Rows saved before the Target/Actual column revision have `agreedOutput` but no `target` yet
    // — migrate it forward on read rather than losing what was already recorded there.
    const target = typeof candidate.target === 'string'
      ? candidate.target
      : typeof candidate.agreedOutput === 'string'
        ? candidate.agreedOutput
        : '';

    return {
      id,
      keyResultArea: typeof candidate.keyResultArea === 'string' ? candidate.keyResultArea : '',
      kpi: typeof candidate.kpi === 'string' ? candidate.kpi : '',
      weight,
      target,
      actual: typeof candidate.actual === 'string' ? candidate.actual : '',
      comments: typeof candidate.comments === 'string' ? candidate.comments : '',
      overallScoring: normalizeStudentKpiScore(candidate.overallScoring),
      managerScoring: normalizeStudentKpiScore(candidate.managerScoring),
      employeeScoring: normalizeStudentKpiScore(candidate.employeeScoring),
      measure: typeof candidate.measure === 'string' ? candidate.measure : '',
      dateOfReview: typeof candidate.dateOfReview === 'string' ? candidate.dateOfReview : '',
      gapInitiative: typeof candidate.gapInitiative === 'string' ? candidate.gapInitiative : '',
      gapComments: typeof candidate.gapComments === 'string' ? candidate.gapComments : '',
      gapTargetDate: typeof candidate.gapTargetDate === 'string' ? candidate.gapTargetDate : '',
    };
  });
}

// employeeScoring, managerScoring, and the three Performance Gap Analysis fields are each frozen
// off from the manager's full-table save form. employeeScoring and the gap fields have their own
// dedicated, more narrowly-scoped endpoints (updateKpiEmployeeScoring, updateKpiGapAnalysis);
// managerScoring has no live editable path left at all since Manager/Employee/Overall Scoring
// collapsed into the single Final Rating column (overallScoring) — but its historical value is
// still preserved rather than deleted. Without this, a manager's Save on
// setKpiEntriesForStudent — built from whatever their edit form last loaded, which doesn't carry
// a live edit to any of these fields — would silently overwrite a student's self-score or a
// manager's own gap-analysis notes the instant anything else on that row gets saved, even minutes
// or hours later: the manager's client has no way to know a newer value exists once their form is
// open. Forcing every incoming row's protected fields back to whatever the CURRENT stored values
// actually are (matched by row id; a genuinely new row simply has no existing value to preserve)
// makes those fields structurally impossible for this endpoint to touch, no matter how stale the
// caller's payload is — this is what actually keeps a saved rating (or gap plan) from ever
// "disappearing again".
function preserveEmployeeScoringOnFullReplace(
  existingEntries: StudentKpiEntryRecord[],
  incomingEntries: StudentKpiEntryRecord[],
): StudentKpiEntryRecord[] {
  const existingById = new Map(existingEntries.map((entry) => [entry.id, entry]));

  return incomingEntries.map((entry) => {
    const existing = existingById.get(entry.id);
    return {
      ...entry,
      managerScoring: existing ? existing.managerScoring : entry.managerScoring,
      employeeScoring: existing ? existing.employeeScoring : entry.employeeScoring,
      gapInitiative: existing ? existing.gapInitiative : entry.gapInitiative,
      gapComments: existing ? existing.gapComments : entry.gapComments,
      gapTargetDate: existing ? existing.gapTargetDate : entry.gapTargetDate,
    };
  });
}

function normalizeApprovalChainStep(candidate: unknown): ApprovalChainStepRecord | null {
  if (!candidate || typeof candidate !== 'object') {
    return null;
  }

  const step = candidate as Partial<ApprovalChainStepRecord>;
  const approverId = typeof step.approverId === 'string' ? step.approverId : '';
  if (!approverId) {
    return null;
  }

  return {
    approverId,
    approverName: typeof step.approverName === 'string' ? step.approverName : '',
    approverEmail: typeof step.approverEmail === 'string' ? step.approverEmail : '',
    decidedAt: typeof step.decidedAt === 'string' ? step.decidedAt : '',
  };
}

// A KPI year record with no (or an invalid) approval field normalizes to undefined — that's what
// keeps a table nobody has ever submitted for approval (or one saved back when
// kpiApproversRequired was still 1) behaving exactly as it did before this feature existed.
function normalizeKpiApproval(candidate: unknown): KpiApprovalRecord | undefined {
  if (!candidate || typeof candidate !== 'object') {
    return undefined;
  }

  const approval = candidate as Partial<KpiApprovalRecord>;
  const status: KpiApprovalStatus = approval.status === 'Approved' || approval.status === 'Needs Revision'
    ? approval.status
    : 'Pending Approval';
  const currentApproverId = typeof approval.currentApproverId === 'string' ? approval.currentApproverId : '';
  const currentApproverEmail = typeof approval.currentApproverEmail === 'string' ? approval.currentApproverEmail : '';
  if (!currentApproverId || !currentApproverEmail) {
    return undefined;
  }

  return {
    status,
    approvalHistory: Array.isArray(approval.approvalHistory)
      ? approval.approvalHistory
        .map((step) => normalizeApprovalChainStep(step))
        .filter((step): step is ApprovalChainStepRecord => step !== null)
      : [],
    currentApproverId,
    currentApproverName: typeof approval.currentApproverName === 'string' ? approval.currentApproverName : '',
    currentApproverEmail,
    approvalsRequired: typeof approval.approvalsRequired === 'number' && Number.isFinite(approval.approvalsRequired)
      ? Math.max(1, Math.round(approval.approvalsRequired))
      : 1,
  };
}

// Migrates the legacy flat kpiEntries array (no year concept — every student had exactly one KPI
// table) into the current year's bucket the first time a record is normalized after the year
// feature shipped. Once a record has kpiYears, that's authoritative and kpiEntries is ignored.
// Explicitly carries the approval field forward (normalizeKpiApproval) rather than reconstructing
// only { year, entries } — the latter would silently drop a table's approval state on every single
// read/write cycle, in both backends (this migrate-on-read path also runs inline against raw
// Firestore snapshots inside the transactional overrides below).
function normalizeStudentKpiYears(
  student: { kpiYears?: unknown; kpiEntries?: unknown },
  currentKpiYear: number,
): StudentKpiYearRecord[] {
  if (Array.isArray(student.kpiYears)) {
    return student.kpiYears.map((candidate) => {
      const yearRecord = candidate as Partial<StudentKpiYearRecord>;
      const year = typeof yearRecord.year === 'number' && Number.isFinite(yearRecord.year) ? yearRecord.year : currentKpiYear;
      return { year, entries: normalizeStudentKpiEntries(yearRecord.entries), approval: normalizeKpiApproval(yearRecord.approval) };
    });
  }

  if (Array.isArray(student.kpiEntries) && student.kpiEntries.length > 0) {
    return [{ year: currentKpiYear, entries: normalizeStudentKpiEntries(student.kpiEntries) }];
  }

  return [];
}

function findKpiYearEntries(kpiYears: StudentKpiYearRecord[], year: number): StudentKpiEntryRecord[] {
  return kpiYears.find((yearRecord) => yearRecord.year === year)?.entries ?? [];
}

function findKpiYearApproval(kpiYears: StudentKpiYearRecord[], year: number): KpiApprovalRecord | null {
  return kpiYears.find((yearRecord) => yearRecord.year === year)?.approval ?? null;
}

// Blocks setKpiEntriesForStudent/updateKpiEmployeeScoring/updateKpiGapAnalysis from touching a
// table that's mid-chain (an edit landing while an approver is reviewing could silently
// invalidate a decision already in flight) or already fully signed off (letting an edit through
// after Approved would defeat the point of the sign-off). Only unblocked by a reject — see
// resolveNextKpiApproval, which is the only thing that ever sets status back to 'Needs Revision' —
// same reasoning as updateExternalTrainingRequest's status gate below. A table with no approval
// object at all (kpiApproversRequired still 1, or a not-yet-submitted year) is unaffected; a new
// year opened via openKpiYear also always starts with no approval object, so this can't trap a
// student's next review cycle.
function ensureKpiTableEditable(kpiYears: StudentKpiYearRecord[], year: number) {
  const approval = findKpiYearApproval(kpiYears, year);
  if (approval && approval.status !== 'Needs Revision') {
    throw new Error(approval.status === 'Approved'
      ? 'This KPI table has already been approved for this year and can no longer be edited.'
      : 'This KPI table is awaiting sign-off and cannot be edited until the approval is resolved or rejected.');
  }
}

// approvalOverride is omitted by every existing caller that only touches entries — omitting it
// preserves whatever approval state (if any) the year record already had, so
// setKpiEntriesForStudent/updateKpiEmployeeScoring/updateKpiGapAnalysis/openKpiYear don't need to
// know anything about approval at all. Pass an explicit KpiApprovalRecord to set it, or null to
// clear it — see withKpiYearApproval below, the only caller that does either.
function withKpiYearEntries(
  kpiYears: StudentKpiYearRecord[],
  year: number,
  entries: StudentKpiEntryRecord[],
  approvalOverride?: KpiApprovalRecord | null,
): StudentKpiYearRecord[] {
  const existing = kpiYears.find((yearRecord) => yearRecord.year === year);
  const next = kpiYears.filter((yearRecord) => yearRecord.year !== year);
  const approval = approvalOverride === null ? undefined : approvalOverride ?? existing?.approval;
  next.push({ year, entries, approval });
  return next.sort((left, right) => left.year - right.year);
}

// Sets (or, with undefined, clears) a year record's approval state without touching its entries —
// used exclusively by submitKpiTableForApproval/decideKpiApproval below.
function withKpiYearApproval(
  kpiYears: StudentKpiYearRecord[],
  year: number,
  approval: KpiApprovalRecord | undefined,
): StudentKpiYearRecord[] {
  const existing = kpiYears.find((yearRecord) => yearRecord.year === year);
  return withKpiYearEntries(kpiYears, year, existing?.entries ?? [], approval ?? null);
}

// Same migrate-on-read convention as normalizeStudentKpiYears above, for IDP. Unlike KPI, an IDP
// entry has no id and opening a new year never carries anything forward (see StudentIdpYearRecord),
// so there's no per-row logic to mirror here — just the legacy-flat-array-to-year-bucket migration.
function normalizeStudentIdpYears(
  student: { idpYears?: unknown; idpEntries?: unknown },
  currentIdpYear: number,
): StudentIdpYearRecord[] {
  if (Array.isArray(student.idpYears)) {
    return student.idpYears.map((candidate) => {
      const yearRecord = candidate as Partial<StudentIdpYearRecord>;
      const year = typeof yearRecord.year === 'number' && Number.isFinite(yearRecord.year) ? yearRecord.year : currentIdpYear;
      return { year, entries: normalizeStudentIdpEntries(yearRecord.entries) };
    });
  }

  if (Array.isArray(student.idpEntries) && student.idpEntries.length > 0) {
    return [{ year: currentIdpYear, entries: normalizeStudentIdpEntries(student.idpEntries) }];
  }

  return [];
}

function findIdpYearEntries(idpYears: StudentIdpYearRecord[], year: number): StudentIdpEntryRecord[] {
  return idpYears.find((yearRecord) => yearRecord.year === year)?.entries ?? [];
}

function withIdpYearEntries(
  idpYears: StudentIdpYearRecord[],
  year: number,
  entries: StudentIdpEntryRecord[],
): StudentIdpYearRecord[] {
  const next = idpYears.filter((yearRecord) => yearRecord.year !== year);
  next.push({ year, entries });
  return next.sort((left, right) => left.year - right.year);
}

function createStudentRecordFromEnrollment(student: EnrollmentStudentRecord): StudentRecord {
  return {
    ...student,
    role: normalizeEnrollmentRole(student.role),
    profile: {
      ...cloneJson(defaultStudentTemplate.profile),
      name: buildStudentFullName(student),
      email: student.email,
    },
    badgeState: cloneJson(defaultStudentTemplate.badgeState),
    settings: cloneJson(defaultStudentTemplate.settings),
    mentorshipProfile: {
      ...cloneJson(defaultStudentTemplate.mentorshipProfile),
      menteeName: student.name,
      menteeSurname: student.surname,
    },
    mentorshipObjectives: cloneJson(defaultStudentTemplate.mentorshipObjectives),
    mentorshipProgressReport: cloneJson(defaultStudentTemplate.mentorshipProgressReport),
    courses: [],
    notifications: [],
    messages: [],
    notifiedOfferingIds: [],
    assessmentAttempts: {},
    idpYears: [],
    kpiYears: [],
  };
}

// Ported verbatim from evaluateQuizQuestion/evaluateQuizAttempt in student-courses.component.ts.
// Grading used to run entirely client-side, which is exactly why the browser had to be sent the
// answer key (choices[].isCorrect, matchingPairs[].answer) in the first place — it needed it to
// grade against. Keeping the exact same algorithm here, quirks included (a question with no
// choice marked isCorrect auto-awards full credit — pre-existing client behavior, not something
// this move is meant to fix), means no existing quiz's pass/fail outcome changes just because
// grading now happens on the server instead of in the browser.
function gradeQuizQuestion(question: TrainingAssessmentQuestion, answer: QuizSubmissionAnswerRecord | undefined) {
  const possiblePointsBase = Math.max(question.points, 1);

  if (question.questionType === 'Matching') {
    const matchingPairs = question.matchingPairs;
    if (!matchingPairs.length) {
      return { earnedPoints: possiblePointsBase, possiblePoints: possiblePointsBase };
    }

    const submittedByPrompt = new Map((answer?.matchingResponses ?? []).map((response) => [response.prompt, response.answer]));
    const incorrectPairs = matchingPairs.filter((pair) => submittedByPrompt.get(pair.prompt) !== pair.answer);
    const correctMatches = matchingPairs.length - incorrectPairs.length;
    const possiblePoints = Math.max(question.points, matchingPairs.length, 1);
    const earnedPoints = Math.round((correctMatches / matchingPairs.length) * possiblePoints);
    return { earnedPoints, possiblePoints };
  }

  const correctOptions = question.choices
    .filter((choice) => choice.isCorrect && choice.text.trim())
    .map((choice) => choice.text.trim().toLowerCase())
    .filter(Boolean);
  const possiblePoints = possiblePointsBase;

  if (!correctOptions.length) {
    return { earnedPoints: possiblePoints, possiblePoints };
  }

  const submittedAnswer = (
    question.questionType === 'Short Answer' || question.questionType === 'Long Answer'
      ? answer?.responseText
      : answer?.selectedOption
  )?.trim().toLowerCase() ?? '';
  // Case-insensitive: only meaningfully matters for the free-typed Short/Long Answer case (a
  // Multiple Choice/True-or-False selectedOption is copied verbatim from a rendered choice's own
  // text, so it already matched exactly either way) — a Quiz Short Answer's correct-answer text
  // is admin-typed too, and requiring students to match its exact capitalisation would be an
  // unreasonable, easy-to-fail bar for what's meant to be a simple fact-recall check.
  const isCorrect = correctOptions.includes(submittedAnswer);

  return { earnedPoints: isCorrect ? possiblePoints : 0, possiblePoints };
}

// A content item with zero configured questions (e.g. a bare "Read and Acknowledge" step) falls
// out of this naturally as possiblePoints === 0 → scorePercentage 100 → passed, the same net
// result the client's old fallback-question path produced (a single synthetic 1-point question
// with no correct answer configured, which its own "no correctOptions → auto full credit" branch
// also scored as 1/1 → 100%) — just arrived at without needing to reconstruct that synthetic
// question here too.
function gradeQuizAttempt(contentItem: TrainingContentItem, answers: QuizSubmissionAnswerRecord[]) {
  const answersByQuestionId = new Map(answers.map((answer) => [answer.questionId, answer]));
  const questionEvaluations = contentItem.questions.map((question, index) => {
    const questionId = `${contentItem.id}-question-${index + 1}`;
    return gradeQuizQuestion(question, answersByQuestionId.get(questionId));
  });

  const earnedPoints = questionEvaluations.reduce((total, evaluation) => total + evaluation.earnedPoints, 0);
  const possiblePoints = questionEvaluations.reduce((total, evaluation) => total + evaluation.possiblePoints, 0);
  const scorePercentage = possiblePoints > 0 ? Math.round((earnedPoints / possiblePoints) * 100) : 100;
  const passed = scorePercentage >= (contentItem.passMarkPercentage ?? 100);

  return { earnedPoints, possiblePoints, scorePercentage, passed };
}

type GradeQuizAttemptResult =
  | { attempt: StudentAssessmentAttemptRecord }
  | { error: 'not-found' | 'attempts-exhausted' };

type AddIssuedCertificateResult =
  | { certificate: IssuedCertificateRecord }
  | { error: 'not-found' };

// Masks (rather than strips) the answer key on every quiz question so a non-privileged (student)
// response never carries choices[].isCorrect / matchingPairs[].answer — now that grading happens
// server-side (gradeQuizAttempt above), the student app never needs these values for anything.
// Masking instead of omitting the field keeps the wire shape matching the shared TrainingOffering
// type on the frontend, so this needs no special-casing in client code that just doesn't read the
// masked fields. Managers/admins still get the real values (needed for quiz authoring).
// Fisher-Yates — used below to scramble which matchingPairs.answer a prompt is shown paired with,
// without changing the set of answer texts themselves.
function shuffled<T>(items: T[]): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [result[index], result[swapIndex]] = [result[swapIndex], result[index]];
  }
  return result;
}

export function maskAssessmentAnswerKey(offerings: TrainingOffering[]): TrainingOffering[] {
  return offerings.map((offering) => ({
    ...offering,
    contentItems: offering.contentItems.map((item) => ({
      ...item,
      questions: item.questions.map((question) => {
        // matchingPairs.answer can't just be blanked like choices.isCorrect — unlike isCorrect,
        // the answer TEXT is real content the student needs (it's the pool of draggable chips
        // rendered in availableMatchingAnswers/the matching UI in student-courses.component.ts,
        // not merely a correctness flag). What must stay hidden is which prompt each answer is
        // *actually* paired with, not the answer text itself, so the fix is to reshuffle which
        // answer sits next to which prompt in the array — the frontend only ever reads
        // matchingPairs[].prompt (per row) and the pooled, order-independent set of
        // matchingPairs[].answer values (the chip bank), never a specific prompt/answer pair's
        // correspondence, so a scrambled pairing renders identically while no longer encoding the
        // real answer key.
        const shuffledAnswers = shuffled(question.matchingPairs.map((pair) => pair.answer));
        return {
          ...question,
          choices: question.choices.map((choice) => ({ ...choice, isCorrect: false })),
          matchingPairs: question.matchingPairs.map((pair, index) => ({ ...pair, answer: shuffledAnswers[index] })),
        };
      }),
    })),
  }));
}

function redactHrIntegrationConfig(config: LmsDataStore['hrIntegration']): HrIntegrationConfigResponse {
  return {
    enabled: config.enabled,
    baseUrl: config.baseUrl,
    authHeaderName: config.authHeaderName,
    hasCredential: config.authHeaderValue.trim().length > 0,
    lastSyncSummary: config.lastSyncSummary,
  };
}

function isValidHrEmailFormat(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

// Same acceptance rule as the client's bulk-upload date normalization (normalizeBulkUploadDate in
// admin-profile.component.ts): accept an already-ISO yyyy-mm-dd string as-is, otherwise anything
// Date-parseable, normalized to yyyy-mm-dd. Returns null for anything that parses to neither.
function normalizeHrDate(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return trimmed;
  }

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
}

// Mirrors createUniqueStudentId in training-manager-data.service.ts (the client-side bulk-upload
// id generator) closely enough to produce similarly readable/debuggable ids, just implemented
// server-side since this sync never goes through the browser.
function createHrSyncedStudentId(name: string, surname: string, email: string, usedIds: Set<string>): string {
  const emailLocalPart = email.split('@')[0] ?? '';
  const baseSlug = `${name}-${surname}-${emailLocalPart}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'hr-student';

  let candidate = baseSlug;
  let suffix = 2;
  while (usedIds.has(candidate)) {
    candidate = `${baseSlug}-${suffix}`;
    suffix += 1;
  }

  usedIds.add(candidate);
  return candidate;
}

function mergeEnrollmentStudentRecord(existing: StudentRecord | undefined, student: EnrollmentStudentRecord): StudentRecord {
  if (!existing) {
    return createStudentRecordFromEnrollment(student);
  }

  return {
    ...existing,
    ...student,
    // assignedOfferingIds/assignedOfferingDeadlines/status are exclusively owned by
    // setStudentOfferingAssignment now (course assignment) and the course-completion logic
    // elsewhere — no caller that reaches this generic merge (updateStudent, bulk upload, group
    // edits, HR sync, patchManagerState's roster patch) ever *intends* to change them.
    // EnrollmentStudentInput explicitly omits all three for exactly this reason. They only ride
    // along in `student` because the caller's own local snapshot still carries whatever these
    // fields happened to be — which, for assignedOfferingIds/assignedOfferingDeadlines
    // especially, is routinely stale within seconds of an assignment, since they change far more
    // often than any other roster field. Always keeping the freshly-read `existing` value instead
    // of trusting the patch is what actually closes the "course (or its deadline) vanishes
    // sometime after being assigned" bug: any unrelated edit to this student (or a completely
    // different manager's stale roster save touching a batch that happens to include them) can no
    // longer silently revert it.
    assignedOfferingIds: existing.assignedOfferingIds,
    assignedOfferingDeadlines: existing.assignedOfferingDeadlines,
    status: existing.status,
    role: normalizeEnrollmentRole(student.role),
    profile: {
      ...existing.profile,
      name: buildStudentFullName(student),
      email: student.email,
    },
    // Keep the mentee's own mentorship-profile name as-is: it starts out seeded from the
    // enrollment name (see createStudentRecordFromEnrollment) but the student can edit it
    // independently afterwards, and a roster sync shouldn't silently discard that edit.
    mentorshipProfile: existing.mentorshipProfile,
  };
}

// A student re-assigned to an offering they were previously (but aren't currently) assigned to
// otherwise keeps whatever assessmentAttempts (quiz pass/fail, score, attempts used) they built
// up during the prior enrollment cycle — stale "already passed"/"attempts exhausted" state from a
// completed-then-removed enrollment makes a brand-new assignment look already finished (and could
// even re-trigger certificate issuance client-side) before the student has done anything this time
// around. Pruned only for offerings newly present in assignedOfferingIds compared to what was
// already stored — not on every save, and not merely because a student is momentarily unassigned
// — so a student who stays continuously assigned keeps their in-progress attempts untouched.
// Keyed the same way gradeQuizAttempt writes them: `${offeringId}::${contentItemId}`.
function pruneStaleAssessmentAttemptsOnReassignment(student: StudentRecord, previouslyAssignedOfferingIds: readonly string[]): StudentRecord {
  const newlyAssignedIds = student.assignedOfferingIds.filter((id) => !previouslyAssignedOfferingIds.includes(id));
  if (!newlyAssignedIds.length || !student.assessmentAttempts) {
    return student;
  }

  const stalePrefixes = newlyAssignedIds.map((id) => `${id}::`);
  const nextAssessmentAttempts = Object.fromEntries(
    Object.entries(student.assessmentAttempts).filter(([key]) => !stalePrefixes.some((prefix) => key.startsWith(prefix))),
  );

  return { ...student, assessmentAttempts: nextAssessmentAttempts };
}

// Mirrors resolveAssignmentState in training-manager-data.service.ts exactly (same
// deadline-max-across-assigned-offerings precedence, same Active/Inactive and
// Not-Started-to-In-Progress rules) so a server-side assignment change and the client's own
// optimistic local update never disagree about what deadlineDate/activeStatus/status should be.
// Per-offering deadlines come from nextAssignedOfferingDeadlines (set at assignment time — see
// setStudentOfferingAssignment below) first, falling back to the offering's own now-legacy
// completionDeadline for anything assigned before that map existed. latestAssignedDeadline, when
// given (assign only), takes precedence over the computed max for the single deadlineDate rollup,
// matching the client's own precedence — it does not affect the per-offering map itself.
function resolveStudentAssignmentFields(
  student: Pick<EnrollmentStudentRecord, 'deadlineDate' | 'status'>,
  nextAssignedOfferingIds: string[],
  assignedOfferings: TrainingOffering[],
  nextAssignedOfferingDeadlines: Record<string, string> | undefined,
  latestAssignedDeadline?: string,
): Pick<EnrollmentStudentRecord, 'assignedOfferingIds' | 'deadlineDate' | 'activeStatus' | 'status' | 'assignedOfferingDeadlines'> {
  const resolvedDeadline = latestAssignedDeadline
    ?? assignedOfferings
      .map((offering) => nextAssignedOfferingDeadlines?.[offering.id] ?? offering.completionDeadline)
      .filter(Boolean)
      .sort()
      .at(-1)
    ?? student.deadlineDate;

  if (!nextAssignedOfferingIds.length) {
    return {
      assignedOfferingIds: nextAssignedOfferingIds,
      deadlineDate: resolvedDeadline,
      assignedOfferingDeadlines: nextAssignedOfferingDeadlines,
      activeStatus: 'Inactive',
      status: 'Not Yet Started',
    };
  }

  return {
    assignedOfferingIds: nextAssignedOfferingIds,
    deadlineDate: resolvedDeadline,
    assignedOfferingDeadlines: nextAssignedOfferingDeadlines,
    activeStatus: 'Active',
    status: student.status === 'Not Yet Started' ? 'In Progress' : student.status,
  };
}

// True only once a student's own effective deadline for this offering is strictly before today —
// mirrors published-offering-card.component.ts's deadlineStatus() "overdue" semantics exactly
// (date-only comparison, due-today is NOT yet overdue) so the cosmetic badge and this real
// enforcement check can never disagree. Effective deadline: this student's own per-offering
// override if one was set at assignment time, else the offering's own legacy completionDeadline.
export function isOfferingDeadlinePassedForStudent(
  student: Pick<EnrollmentStudentRecord, 'assignedOfferingDeadlines'>,
  offeringId: string,
  offerings: Pick<TrainingOffering, 'id' | 'completionDeadline'>[],
): boolean {
  const raw = (student.assignedOfferingDeadlines?.[offeringId] ?? offerings.find((offering) => offering.id === offeringId)?.completionDeadline ?? '').trim();
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!isoMatch) {
    return false;
  }

  const [, year, month, day] = isoMatch;
  const deadline = new Date(Number(year), Number(month) - 1, Number(day));
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  return deadline.getTime() < today.getTime();
}

// Same trimmed projection getBootstrap already builds its students list from — avoids sending an
// assignment-toggle response bloated with the student's full courses/notifications/messages/etc.
function toEnrollmentStudentRecord(student: StudentRecord): EnrollmentStudentRecord {
  const { courses, notifications, messages, notifiedOfferingIds, idpEntries, idpYears, kpiYears, ...enrollmentStudent } = student;
  return enrollmentStudent;
}

function normalizeData(data: LmsDataStore): LmsDataStore {
  const defaults = createDefaultData();
  const offerings = data.offerings ?? defaults.offerings;
  const currentKpiYear = typeof data.currentKpiYear === 'number' && Number.isFinite(data.currentKpiYear)
    ? data.currentKpiYear
    : defaults.currentKpiYear;
  const kpiYearsOpened = Array.isArray(data.kpiYearsOpened) && data.kpiYearsOpened.length > 0
    ? Array.from(new Set(data.kpiYearsOpened.filter((year) => typeof year === 'number' && Number.isFinite(year)))).sort((left, right) => left - right)
    : [currentKpiYear];
  const currentIdpYear = typeof data.currentIdpYear === 'number' && Number.isFinite(data.currentIdpYear)
    ? data.currentIdpYear
    : defaults.currentIdpYear;
  const idpYearsOpened = Array.isArray(data.idpYearsOpened) && data.idpYearsOpened.length > 0
    ? Array.from(new Set(data.idpYearsOpened.filter((year) => typeof year === 'number' && Number.isFinite(year)))).sort((left, right) => left - right)
    : [currentIdpYear];
  const clampApproversRequired = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(1, Math.round(value)) : 1;
  const approvalWorkflowSettings: ApprovalWorkflowSettingsRecord = {
    kpiApproversRequired: clampApproversRequired(data.approvalWorkflowSettings?.kpiApproversRequired),
    trainingApproversRequired: clampApproversRequired(data.approvalWorkflowSettings?.trainingApproversRequired),
  };
  // Per-field fallback (not a whole-object one) — a company's stored certificateTemplate can
  // predate a field added after it was first saved (e.g. textColor), and defaults.certificateTemplate
  // ?? would never kick in since the stored object itself isn't null/undefined, just missing that
  // one key. Without this, that missing key reaches the client as undefined, which JSON silently
  // drops from the save request body, which then fails the server's required-string zod schema —
  // "Failed to save the certificate template" for every company whose template predates the field.
  const certificateTemplate: CertificateTemplateSettings = {
    titleText: data.certificateTemplate?.titleText ?? defaults.certificateTemplate.titleText,
    accentColor: data.certificateTemplate?.accentColor ?? defaults.certificateTemplate.accentColor,
    backgroundColor: data.certificateTemplate?.backgroundColor ?? defaults.certificateTemplate.backgroundColor,
    textColor: data.certificateTemplate?.textColor ?? defaults.certificateTemplate.textColor,
    brandText: data.certificateTemplate?.brandText ?? defaults.certificateTemplate.brandText,
    signatoryName: data.certificateTemplate?.signatoryName ?? defaults.certificateTemplate.signatoryName,
    signatoryTitle: data.certificateTemplate?.signatoryTitle ?? defaults.certificateTemplate.signatoryTitle,
  };
  const students = data.students.map((student) => {
    const rawRole = (student.role ?? defaultStudentTemplate.role ?? 'student') as EnrollmentStudentRecord['role'] | LoginRole | 'admin';
    // Legacy migration: 'admin'/'administrator' used to be a base role. It's now the isAdmin flag
    // layered on top of a student/manager base role — normalize any old data to that shape.
    const isLegacyAdminRole = rawRole === 'admin' || rawRole === 'administrator';
    const role = isLegacyAdminRole ? 'student' as const : normalizeEnrollmentRole(rawRole);
    const isAdmin = isLegacyAdminRole || student.isAdmin === true;
    const settings = {
      ...defaultStudentTemplate.settings,
      ...(student.settings ?? {}),
    };
    const courses = student.courses ?? defaultStudentTemplate.courses ?? [];
    const assignedOfferingIds = student.assignedOfferingIds ?? defaultStudentTemplate.assignedOfferingIds ?? [];
    const notifiedOfferingIds = student.notifiedOfferingIds ?? defaultStudentTemplate.notifiedOfferingIds ?? [];
    const notifications = student.notifications ?? defaultStudentTemplate.notifications ?? [];
    const messages = student.messages ?? defaultStudentTemplate.messages ?? [];
    const idpYears = normalizeStudentIdpYears(student, currentIdpYear);
    const kpiYears = normalizeStudentKpiYears(student, currentKpiYear);

    // Drops the legacy flat kpiEntries/idpEntries fields once and for all now that they've been
    // folded into kpiYears/idpYears above — otherwise they linger forever in storage (and every
    // future write) as dead weight nothing reads anymore.
    const { kpiEntries: _legacyKpiEntries, idpEntries: _legacyIdpEntries, ...studentWithoutLegacyFields } = student as StudentRecord & { kpiEntries?: unknown };

    return {
      ...defaultStudentTemplate,
      ...studentWithoutLegacyFields,
      role,
      isAdmin,
      settings,
      assignedOfferingIds,
      assessmentAttempts: student.assessmentAttempts ?? defaultStudentTemplate.assessmentAttempts ?? {},
      courses,
      notifications,
      messages,
      idpYears,
      kpiYears,
      notifiedOfferingIds,
    } satisfies StudentRecord;
  });

  const normalized = syncPublishedOfferingsToStudents({
    ...data,
    offerings,
    students,
    branding: data.branding ?? defaults.branding,
    trainingManagers: data.trainingManagers ?? defaults.trainingManagers,
    managerMessages: data.managerMessages ?? defaults.managerMessages,
    mentorshipAssignments: data.mentorshipAssignments ?? defaults.mentorshipAssignments,
    mentorshipSubmissions: data.mentorshipSubmissions ?? defaults.mentorshipSubmissions,
    assignmentSubmissions: data.assignmentSubmissions ?? defaults.assignmentSubmissions,
    quizSubmissions: data.quizSubmissions ?? defaults.quizSubmissions,
    surveySubmissions: data.surveySubmissions ?? defaults.surveySubmissions,
    externalTrainingRequests: data.externalTrainingRequests ?? defaults.externalTrainingRequests,
    authAccounts: data.authAccounts ?? defaults.authAccounts,
    passwordResetTokens: (data.passwordResetTokens ?? defaults.passwordResetTokens).filter((token) => !token.consumedAt || new Date(token.consumedAt).getTime() > 0),
    successionRoles: data.successionRoles ?? defaults.successionRoles,
    successorNominations: data.successorNominations ?? defaults.successorNominations,
    trainingProviders: data.trainingProviders ?? defaults.trainingProviders,
    trainingProgrammes: data.trainingProgrammes ?? defaults.trainingProgrammes,
    libraryResources: data.libraryResources ?? defaults.libraryResources,
    libraryCheckouts: data.libraryCheckouts ?? defaults.libraryCheckouts,
    libraryHolds: data.libraryHolds ?? defaults.libraryHolds,
    librarySuppliers: data.librarySuppliers ?? defaults.librarySuppliers,
    libraryBudgets: data.libraryBudgets ?? defaults.libraryBudgets,
    libraryOrders: data.libraryOrders ?? defaults.libraryOrders,
    librarySubscriptions: data.librarySubscriptions ?? defaults.librarySubscriptions,
    legalDeposits: data.legalDeposits ?? defaults.legalDeposits,
    librarySerials: data.librarySerials ?? defaults.librarySerials,
    librarySerialIssues: data.librarySerialIssues ?? defaults.librarySerialIssues,
    libraryItemCopies: data.libraryItemCopies ?? defaults.libraryItemCopies,
    libraryStockTakes: data.libraryStockTakes ?? defaults.libraryStockTakes,
    libraryStockTakeEntries: data.libraryStockTakeEntries ?? defaults.libraryStockTakeEntries,
    libraryDigitalRepositoryItems: data.libraryDigitalRepositoryItems ?? defaults.libraryDigitalRepositoryItems,
    libraryAnnouncements: data.libraryAnnouncements ?? defaults.libraryAnnouncements,
    libraryCalendarEvents: data.libraryCalendarEvents ?? defaults.libraryCalendarEvents,
    libraryHelpTickets: data.libraryHelpTickets ?? defaults.libraryHelpTickets,
    libraryAuthorities: data.libraryAuthorities ?? defaults.libraryAuthorities,
    libraryBranches: data.libraryBranches ?? defaults.libraryBranches,
    libraryBranchTransfers: data.libraryBranchTransfers ?? defaults.libraryBranchTransfers,
    libraryBranchLoanRequests: data.libraryBranchLoanRequests ?? defaults.libraryBranchLoanRequests,
    auditLogs: data.auditLogs ?? defaults.auditLogs,
    updatedAt: data.updatedAt || new Date().toISOString(),
    currentKpiYear,
    kpiYearsOpened,
    currentIdpYear,
    idpYearsOpened,
    hrIntegration: data.hrIntegration ?? defaults.hrIntegration,
    approvalWorkflowSettings,
    certificateTemplate,
  });

  syncLinkedAuthAccounts(normalized);
  return normalized;
}

// Thrown by decideKpiApproval when the caller isn't the record's current approver — kept distinct
// from a plain Error (e.g. "not currently awaiting approval") so server.ts's route can map it to
// 403 instead of the generic error handler's 500. See decideKpiApproval's own comment for why
// this check has to happen INSIDE the same read/transaction that acts on the decision, not as a
// separate pre-check in the route.
export class KpiApprovalAuthorizationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KpiApprovalAuthorizationError';
  }
}

export class LmsRepository {
  // '' for the local-dev JSON-file backend, which is single-tenant and has no real company
  // concept — FirestoreLmsRepository's constructor always supplies a real one (see its own
  // companyId field, which shadows this one for every Firestore-backed instance).
  protected readonly companyId: string;
  private writeQueue = Promise.resolve();

  constructor(companyId = '') {
    this.companyId = companyId;
  }

  protected static readonly successionStatusTransitions: Record<SuccessionNominationStatus, SuccessionNominationStatus[]> = {
    Draft: ['Active', 'Withdrawn'],
    Active: ['Withdrawn'],
    Withdrawn: [],
  };

  private serializeData(data: LmsDataStore) {
    return JSON.stringify(data, null, 2);
  }

  private async writePrimaryStore(data: LmsDataStore, preserveCurrentAsBackup = true) {
    await writeFile(tempDataFilePath, this.serializeData(data), 'utf8');

    if (preserveCurrentAsBackup) {
      try {
        await copyFile(dataFilePath, backupDataFilePath);
      } catch {
        // Continue when there is no current store to preserve yet.
      }
    }

    try {
      await rename(tempDataFilePath, dataFilePath);
    } catch {
      await writeFile(dataFilePath, this.serializeData(data), 'utf8');
      try {
        await unlink(tempDataFilePath);
      } catch {
        // Ignore temp file cleanup failures after the primary write succeeds.
      }
    }
  }

  private async seedStore() {
    const seeded = normalizeData(createDefaultData());
    await this.writePrimaryStore(seeded, false);
    return seeded;
  }

  private async readStoreFile(filePath: string) {
    try {
      const raw = await readFile(filePath, 'utf8');
      const data = normalizeData(JSON.parse(raw) as LmsDataStore);
      // Self-heals a leftover ambiguous linkedStudentId on every read — see the matching comment
      // in FirestoreLmsRepository.read().
      syncLinkedAuthAccounts(data);
      return data;
    } catch {
      return null;
    }
  }

  private async quarantineCorruptedStore() {
    const corruptedFilePath = path.join(dataDirectory, `lms-data.corrupt-${Date.now()}.json`);

    try {
      await copyFile(dataFilePath, corruptedFilePath);
      return;
    } catch {
      // Fall through and try to rename the corrupt file instead.
    }

    try {
      await rename(dataFilePath, corruptedFilePath);
    } catch {
      // Ignore quarantine failures and proceed with store recovery.
    }
  }

  private async ensureStore(): Promise<void> {
    await mkdir(dataDirectory, { recursive: true });

    try {
      await readFile(dataFilePath, 'utf8');
    } catch {
      await this.seedStore();
    }
  }

  async read(): Promise<LmsDataStore> {
    await this.ensureStore();
    const primaryStore = await this.readStoreFile(dataFilePath);
    if (primaryStore) {
      return primaryStore;
    }

    const backupStore = await this.readStoreFile(backupDataFilePath);
    if (backupStore) {
      await this.quarantineCorruptedStore();
      await this.writePrimaryStore(backupStore, false);
      return backupStore;
    }

    await this.quarantineCorruptedStore();
    return this.seedStore();
  }

  async write(data: LmsDataStore): Promise<LmsDataStore> {
    const nextData = normalizeData({
      ...data,
      updatedAt: new Date().toISOString(),
    });

    await this.ensureStore();
    // See the matching comment in FirestoreLmsRepository.write() — .catch(() => {}) here stops
    // one failed write from permanently jamming every write after it.
    this.writeQueue = this.writeQueue.catch(() => {}).then(async () => {
      await this.writePrimaryStore(nextData);
    });
    await this.writeQueue;
    return nextData;
  }

  // `caller` is the requesting session's identity (role/studentId/email off its JWT), passed in by
  // the /api/bootstrap route handler. A manager/administrator session gets the full, unscoped
  // response below — the manager/admin UI genuinely needs every student's IDP/KPI/messages/
  // submissions to do reviews and reporting. Anything else (a student session, or no resolvable
  // identity) gets the *scoped* response further down: every other student's HR/performance data
  // used to ride along in this exact same response and reach the browser of every logged-in user
  // regardless of role, because nothing here scoped it down — the manager/admin UI was the only
  // caller that actually needed the unscoped view, and student-facing frontend code only ever
  // looks up its own record out of what bootstrap returns anyway (see the call sites in
  // student-data.service.ts / student-profile.component.ts / student-courses.component.ts, which
  // all `.find()`/filter down to the caller's own id or email after receiving the response).
  async getBootstrap(caller?: { role: string; studentId: string | null; email: string } | null) {
    const data = await this.read();
    // Only the current year's entries ride along in bootstrap — a past year is fetched on demand
    // (getIdpEntriesForStudentYear/getKpiEntriesForStudentYear) once a year selector actually picks
    // one, so bootstrap doesn't grow with every student's full IDP/KPI history as more years open.
    const idpEntriesByStudent = Object.fromEntries(
      data.students.map((student) => [student.id, findIdpYearEntries(student.idpYears ?? [], data.currentIdpYear)]),
    );
    const kpiEntriesByStudent = Object.fromEntries(
      data.students.map((student) => [student.id, findKpiYearEntries(student.kpiYears ?? [], data.currentKpiYear)]),
    );
    // Own field rather than riding along inside kpiEntriesByStudent — see LmsBootstrapResponse.
    const kpiApprovalByStudent = Object.fromEntries(
      data.students.map((student) => [student.id, findKpiYearApproval(student.kpiYears ?? [], data.currentKpiYear)]),
    );
    const students = data.students.map(({ courses, notifications, messages, notifiedOfferingIds, idpYears, kpiYears, ...student }) => student);
    const administrators = buildAdministratorDirectory(data);
    // Shared by every role (see libraryAvailableCopies' own comment on LmsBootstrapResponse) —
    // computed once here rather than separately in each branch below.
    const libraryAvailableCopies = computeLibraryAvailableCopies(data);

    const isPrivileged = caller?.role === 'administrator' || caller?.role === 'training-manager';
    if (isPrivileged) {
      // Unlike every other field in this branch, succession data is sensitive and NOT shared
      // equally between admin and manager — an admin (L&D) sees every role/nomination for
      // reporting, but a manager must only see roles they own (their own team's flagged
      // positions) and nominations against those roles, never another manager's. ownManagerId is
      // the manager's own EnrollmentStudentRecord id — same email-match resolution as the client's
      // currentManagerStudentId (training-manager-data.service.ts) and server.ts's
      // resolveOwnManagerStudentId, not the unrelated trainingManagers/approving-manager pool.
      const isAdministrator = caller?.role === 'administrator';
      // Refuse to guess when ambiguous — same philosophy as resolveOwnManagerStudentId
      // (server.ts). An arbitrary pick here would scope this bootstrap response's succession
      // roles/nominations to a DIFFERENT manager's team instead of the caller's own.
      const ownManagerId = !isAdministrator && caller
        ? (() => {
            const matches = data.students.filter((student) => student.email.trim().toLowerCase() === caller.email.trim().toLowerCase());
            return matches.length === 1 ? matches[0].id : null;
          })()
        : null;
      const successionRoles = isAdministrator
        ? data.successionRoles
        : data.successionRoles.filter((role) => role.ownerManagerId === ownManagerId);
      const successionRoleIds = new Set(successionRoles.map((role) => role.id));
      const successorNominations = isAdministrator
        ? data.successorNominations
        : data.successorNominations.filter((nomination) => successionRoleIds.has(nomination.roleId));

      return {
        offerings: data.offerings,
        branding: data.branding,
        students,
        idpEntriesByStudent,
        currentIdpYear: data.currentIdpYear,
        idpYearsOpened: data.idpYearsOpened,
        kpiEntriesByStudent,
        currentKpiYear: data.currentKpiYear,
        kpiYearsOpened: data.kpiYearsOpened,
        approvalWorkflowSettings: data.approvalWorkflowSettings,
        certificateTemplate: data.certificateTemplate,
        kpiApprovalByStudent,
        trainingManagers: data.trainingManagers,
        administrators,
        managerMessages: data.managerMessages,
        mentorshipAssignments: data.mentorshipAssignments,
        assignmentSubmissions: data.assignmentSubmissions,
        mentorshipSubmissions: data.mentorshipSubmissions,
        quizSubmissions: data.quizSubmissions,
        surveySubmissions: data.surveySubmissions,
        externalTrainingRequests: data.externalTrainingRequests,
        successionRoles,
        successorNominations,
        // Unlike succession's admin-vs-manager split above, this is a flat, ownerless directory —
        // both roles see the same full list.
        trainingProviders: data.trainingProviders,
        trainingProgrammes: data.trainingProgrammes,
        // Readable by both roles, like trainingProviders/trainingProgrammes above — backs the
        // search & discovery screen, not just the admin's own catalog management UI.
        libraryResources: data.libraryResources,
        libraryAvailableCopies,
        libraryDigitalRepositoryItems: data.libraryDigitalRepositoryItems,
        // Both readable by every role, same as libraryResources above (see LmsBootstrapResponse's
        // own comments on each).
        libraryAnnouncements: data.libraryAnnouncements,
        libraryCalendarEvents: data.libraryCalendarEvents,
        // A shared help-desk queue, not line-management-restricted — both admin and manager see
        // every student's escalated chat, same reasoning as libraryResources above.
        libraryHelpTickets: data.libraryHelpTickets,
        // Administrator only (for this, the full-roster branch) — the raw checkout record names
        // the borrowing student, which is an admin management concern, not something to hand to a
        // training manager (there's no separate "librarian" role in v1). A student session takes
        // the other branch below and gets this same field filtered to just their own records —
        // see that branch's own comment.
        libraryCheckouts: isAdministrator ? data.libraryCheckouts : [],
        libraryHolds: isAdministrator ? data.libraryHolds : [],
        // Acquisitions — a flat, ownerless, purely financial/procurement directory, same
        // reasoning as trainingProviders/trainingProgrammes just above: both roles see it all.
        librarySuppliers: data.librarySuppliers,
        libraryBudgets: data.libraryBudgets,
        libraryOrders: data.libraryOrders,
        librarySubscriptions: data.librarySubscriptions,
        legalDeposits: data.legalDeposits,
        librarySerials: data.librarySerials,
        librarySerialIssues: data.librarySerialIssues,
        libraryItemCopies: data.libraryItemCopies,
        libraryStockTakes: data.libraryStockTakes,
        libraryStockTakeEntries: data.libraryStockTakeEntries,
        libraryAuthorities: data.libraryAuthorities,
        libraryBranches: data.libraryBranches,
        libraryBranchTransfers: data.libraryBranchTransfers,
        // Administrator only, same reasoning as libraryCheckouts/libraryHolds above.
        libraryBranchLoanRequests: isAdministrator ? data.libraryBranchLoanRequests : [],
        // Administrator only — see LmsBootstrapResponse.auditLogs' own comment. A training
        // manager takes this same privileged branch but never sees another user's security
        // events.
        auditLogs: isAdministrator ? data.auditLogs : [],
      };
    }

    // Same resolution order as isOwnStudentRecord in server.ts: prefer the session's studentId
    // claim, fall back to an email match against the roster (the claim can be absent on an older
    // token, or stale if the roster entry was recreated after the session was issued). The
    // fallback refuses to guess when ambiguous — this scopes the CALLER'S ENTIRE bootstrap
    // response (IDP/KPI/assignments/surveys/external-training), so an arbitrary pick on a shared
    // email would hand one student's whole data set to a completely different person.
    const ownStudent = caller
      ? students.find((student) => student.id === caller.studentId)
        ?? (() => {
            const matches = students.filter((student) => student.email.trim().toLowerCase() === caller.email.trim().toLowerCase());
            return matches.length === 1 ? matches[0] : undefined;
          })()
      : undefined;
    const ownStudentId = ownStudent?.id ?? null;
    const ownEmail = (ownStudent?.email ?? caller?.email ?? '').trim().toLowerCase();

    return {
      // Masked: quiz grading happens server-side now (gradeQuizAttempt), so a student session
      // never needs choices[].isCorrect / matchingPairs[].answer — see maskAssessmentAnswerKey.
      offerings: maskAssessmentAnswerKey(data.offerings),
      branding: data.branding,
      students: ownStudent ? [ownStudent] : [],
      idpEntriesByStudent: ownStudentId ? { [ownStudentId]: idpEntriesByStudent[ownStudentId] ?? [] } : {},
      currentIdpYear: data.currentIdpYear,
      idpYearsOpened: data.idpYearsOpened,
      kpiEntriesByStudent: ownStudentId ? { [ownStudentId]: kpiEntriesByStudent[ownStudentId] ?? [] } : {},
      currentKpiYear: data.currentKpiYear,
      kpiYearsOpened: data.kpiYearsOpened,
      approvalWorkflowSettings: data.approvalWorkflowSettings,
      certificateTemplate: data.certificateTemplate,
      kpiApprovalByStudent: ownStudentId ? { [ownStudentId]: kpiApprovalByStudent[ownStudentId] ?? null } : {},
      trainingManagers: data.trainingManagers,
      administrators,
      // The student-facing reply flow fetches its own thread through the dedicated, ownership-
      // scoped GET /api/manager-messages instead — nothing in the student UI reads this bootstrap
      // field, so it's left empty here rather than handing over every other student's inbox.
      managerMessages: [],
      mentorshipAssignments: data.mentorshipAssignments.filter((assignment) => assignment.menteeId === ownStudentId),
      assignmentSubmissions: data.assignmentSubmissions.filter((submission) => submission.studentId === ownStudentId),
      // Not read by any student-facing code today (only via managerData in the manager/admin UI) —
      // left empty rather than handing over every other student's submissions.
      mentorshipSubmissions: [],
      quizSubmissions: [],
      // Filtered (not emptied) like assignmentSubmissions above — the student's own "have I
      // already submitted this survey?" check (isSurveyComplete/currentSurveySubmission) needs
      // this client-side to lock the form after submission.
      surveySubmissions: data.surveySubmissions.filter((submission) => submission.studentId === ownStudentId),
      externalTrainingRequests: data.externalTrainingRequests.filter(
        (request) => request.studentId === ownStudentId || request.studentEmail.trim().toLowerCase() === ownEmail,
      ),
      // A student's own earmarking comes only through successionStatus on their snapshot — the
      // raw collections are never handed to a student session, even filtered to their own id,
      // since that would still leak the role's owner manager / incumbent fields.
      successionRoles: [],
      successorNominations: [],
      // Admin/manager-only directory — a student session has no reason to see it.
      trainingProviders: [],
      trainingProgrammes: [],
      // The whole point of this feature: a student's search & discovery screen needs the real
      // catalog and real availability — see libraryResources/libraryAvailableCopies' own comments
      // on LmsBootstrapResponse.
      libraryResources: data.libraryResources,
      libraryAvailableCopies,
      libraryDigitalRepositoryItems: data.libraryDigitalRepositoryItems,
      // The library's broadcast banner and calendar events — readable by every role, same as
      // libraryResources above (see LmsBootstrapResponse's own comments on each).
      libraryAnnouncements: data.libraryAnnouncements,
      libraryCalendarEvents: data.libraryCalendarEvents,
      // Readable by every role, same as libraryResources above (see LibraryItemCopyRecord's own
      // comment on LmsBootstrapResponse: "a copy's location/condition isn't a student-privacy
      // concern") — this is what powers the student discovery screen's own location filter.
      libraryItemCopies: data.libraryItemCopies,
      // Readable by every role, same as libraryItemCopies above — see LibraryBranchRecord's own
      // comment on LmsBootstrapResponse: this is what the discovery screen's location filter now
      // picks a branch from, instead of the old fixed city list.
      libraryBranches: data.libraryBranches,
      // Filtered (not emptied), same reasoning as assignmentSubmissions above — a student's own
      // chat widget needs its own conversation history, never another student's.
      libraryHelpTickets: data.libraryHelpTickets.filter((ticket) => ticket.studentId === ownStudentId),
      // Filtered (not emptied), same reasoning as libraryHelpTickets just above — a student's own
      // dashboard "Books checked out" card needs their own checkout history, never another
      // student's. Unlike the privileged branch's admin-only restriction (see that branch's own
      // comment), there's nothing sensitive about a student seeing their own borrowing record.
      libraryCheckouts: data.libraryCheckouts.filter((checkout) => checkout.studentId === ownStudentId),
    };
  }

  // Appends one entry to this company's security audit trail — see AuditLogEntry's own comment
  // in contracts.ts for the deliberately bounded event list this covers. Called fire-and-forget
  // from server.ts route handlers (same .catch(() => {}) convention as recordLogin below) so a
  // logging failure never turns an otherwise-successful action into an error for the caller.
  async recordAuditLog(entry: AuditLogRecordInput): Promise<void> {
    const data = await this.read();
    const record: AuditLogEntry = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      ...entry,
    };
    data.auditLogs = [record, ...data.auditLogs];
    await this.write(data);
  }

  // Lazily fetches one past (or current) year's KPI table for a single student — used when a
  // year selector picks something other than the current year, which bootstrap doesn't include.
  async getKpiEntriesForStudentYear(studentId: string, year: number) {
    const data = await this.read();
    const student = data.students.find((entry) => entry.id === studentId);
    if (!student) {
      return null;
    }

    return findKpiYearEntries(student.kpiYears ?? [], year);
  }

  // The manager-facing "open a new KPI year" action: every student's current-year KPI rows are
  // copied forward into a brand-new year bucket with every score cleared (Manager/Employee/
  // Overall scoring and Date of Review all reset — only the KPI text/weight/agreed output/measure
  // carry over, since those rarely change review to review but scores obviously should start
  // fresh). The year being closed stays exactly as it was — kpiYears only ever gains entries here,
  // never loses or edits an existing one, which is what makes every past year a permanent,
  // read-only record once it's no longer current. Rejects reopening/duplicating a year that's
  // already been opened, and requires the new year to move the review cycle forward, not sideways
  // or backward.
  async openKpiYear(year: number) {
    const data = await this.read();
    if (!Number.isInteger(year)) {
      throw new Error('Year must be a whole number.');
    }

    if (data.kpiYearsOpened.includes(year)) {
      throw new Error(`KPI year ${year} has already been opened.`);
    }

    if (year <= data.currentKpiYear) {
      throw new Error(`New KPI year must be after the current year (${data.currentKpiYear}).`);
    }

    data.students = data.students.map((student) => {
      const kpiYears = student.kpiYears ?? [];
      const currentYearEntries = findKpiYearEntries(kpiYears, data.currentKpiYear);
      const carriedForwardEntries: StudentKpiEntryRecord[] = currentYearEntries.map((entry) => ({
        id: `kpi-${year}-${entry.id}`,
        keyResultArea: entry.keyResultArea,
        kpi: entry.kpi,
        weight: entry.weight,
        target: entry.target,
        measure: entry.measure,
        comments: entry.comments,
        // Actual/scores/date all describe THIS review period's outcome, so they reset along with
        // the rating — only the KPI's own definition (KRA/KPI/weight/target/measure) carries over.
        actual: '',
        overallScoring: null,
        managerScoring: null,
        employeeScoring: null,
        dateOfReview: '',
        // A gap plan is written against a specific low score; once the score resets for the new
        // year, last year's plan belongs to last year's (closed, read-only) record, not this one.
        gapInitiative: '',
        gapComments: '',
        gapTargetDate: '',
      }));

      return {
        ...student,
        kpiYears: withKpiYearEntries(kpiYears, year, carriedForwardEntries),
        notifications: [createKpiYearOpenedNotification(year), ...student.notifications],
      };
    });

    data.currentKpiYear = year;
    data.kpiYearsOpened = [...data.kpiYearsOpened, year].sort((left, right) => left - right);

    const next = await this.write(data);
    return { currentKpiYear: next.currentKpiYear, kpiYearsOpened: next.kpiYearsOpened };
  }

  // Lazily fetches one past (or current) year's IDP table for a single student — used when a
  // year selector picks something other than the current year, which bootstrap doesn't include.
  async getIdpEntriesForStudentYear(studentId: string, year: number) {
    const data = await this.read();
    const student = data.students.find((entry) => entry.id === studentId);
    if (!student) {
      return null;
    }

    return findIdpYearEntries(student.idpYears ?? [], year);
  }

  // The manager-facing "open a new IDP year" action. Unlike openKpiYear, nothing carries forward —
  // every student's new year starts as a blank table, since an IDP entry has no stable definition
  // vs. outcome split to carry the "definition" half of (see StudentIdpYearRecord). idpYears only
  // ever gains entries here, never loses or edits an existing one, which is what makes every past
  // year a permanent, read-only record once it's no longer current.
  async openIdpYear(year: number) {
    const data = await this.read();
    if (!Number.isInteger(year)) {
      throw new Error('Year must be a whole number.');
    }

    if (data.idpYearsOpened.includes(year)) {
      throw new Error(`IDP year ${year} has already been opened.`);
    }

    if (year <= data.currentIdpYear) {
      throw new Error(`New IDP year must be after the current year (${data.currentIdpYear}).`);
    }

    data.students = data.students.map((student) => ({
      ...student,
      idpYears: withIdpYearEntries(student.idpYears ?? [], year, []),
      notifications: [createIdpYearOpenedNotification(year), ...student.notifications],
    }));

    data.currentIdpYear = year;
    data.idpYearsOpened = [...data.idpYearsOpened, year].sort((left, right) => left - right);

    const next = await this.write(data);
    return { currentIdpYear: next.currentIdpYear, idpYearsOpened: next.idpYearsOpened };
  }

  // Full replace of a student's IDP table for the CURRENT year — only a training manager or
  // administrator may call this (enforced in server.ts). Every other year in idpYears is a
  // closed, read-only record this never touches.
  async setIdpEntriesForStudent(studentId: string, entries: StudentIdpEntryRecord[]) {
    const data = await this.read();
    const studentIndex = data.students.findIndex((entry) => entry.id === studentId);

    if (studentIndex === -1) {
      return null;
    }

    const idpYears = data.students[studentIndex].idpYears ?? [];
    const nextEntries = normalizeStudentIdpEntries(entries);
    data.students[studentIndex] = {
      ...data.students[studentIndex],
      idpYears: withIdpYearEntries(idpYears, data.currentIdpYear, nextEntries),
    };

    const next = await this.write(data);
    return findIdpYearEntries(next.students.find((entry) => entry.id === studentId)?.idpYears ?? [], next.currentIdpYear);
  }

  async getStudentSnapshot(studentId: string) {
    const data = await this.read();
    const student = data.students.find((entry) => entry.id === studentId);
    return student
      ? {
          studentId,
          profile: {
            ...student.profile,
            idNumber: student.idNumber || student.profile.idNumber || '',
            department: student.department || (student.profile as any).department || (student.profile as any).programme || 'General',
            jobTitle: student.jobTitle || (student.profile as any).jobTitle || 'Not set',
          },
          badgeState: student.badgeState,
          certificatesAndLicences: student.certificatesAndLicences ?? [],
          issuedCertificates: student.issuedCertificates ?? [],
          settings: student.settings,
          mentorshipProfile: student.mentorshipProfile,
          mentorshipObjectives: student.mentorshipObjectives,
          mentorshipProgressReport: student.mentorshipProgressReport,
          courses: student.courses,
          notifications: student.notifications,
          messages: student.messages,
          notifiedOfferingIds: student.notifiedOfferingIds,
          assessmentAttempts: student.assessmentAttempts ?? {},
          successionStatus: computeSuccessionStatus(data, studentId),
        }
      : null;
  }

  async updateStudentSnapshot(studentId: string, snapshot: StudentSnapshotUpdate) {
    const data = await this.read();
    const studentIndex = data.students.findIndex((entry) => entry.id === studentId);

    if (studentIndex === -1) {
      return null;
    }

    const profileNameParts = snapshot.profile.name.trim().split(/\s+/).filter(Boolean);
    const nextFirstName = profileNameParts[0] ?? data.students[studentIndex].name;
    const nextSurname = profileNameParts.slice(1).join(' ') || data.students[studentIndex].surname;

    // Derive learning status from actual course completion data so it stays accurate
    // as students progress through their assigned offerings.
    const assignedIds = new Set(data.students[studentIndex].assignedOfferingIds ?? []);
    let derivedStatus: 'Completed' | 'In Progress' | 'Not Yet Started' | undefined;
    if (assignedIds.size > 0) {
      const assignedCourseRecords = (snapshot.courses ?? []).filter(
        (c) => c.offeringId && assignedIds.has(c.offeringId),
      );
      if (assignedCourseRecords.length > 0) {
        if (assignedCourseRecords.every((c) => c.completed)) {
          derivedStatus = 'Completed';
        } else if (assignedCourseRecords.some((c) => c.completed || (c.progress ?? 0) > 0)) {
          derivedStatus = 'In Progress';
        } else {
          derivedStatus = 'Not Yet Started';
        }
      }
    }

    data.students[studentIndex] = {
      ...data.students[studentIndex],
      name: nextFirstName,
      surname: nextSurname,
      // email is never taken from the client here — the student profile UI no longer offers an
      // editable email field (a student self-editing their own login identity risks colliding
      // with another student's email, since it's never validated as unique across the roster —
      // see resolveStudentIdForAccount/upsertManagedUserCredentials's own hardening against that
      // exact class of bug), but this endpoint still has to stay safe if called directly. Email
      // changes are an admin-only action via User Management.
      email: data.students[studentIndex].email,
      idNumber: snapshot.profile.idNumber,
      ...(derivedStatus !== undefined ? { status: derivedStatus } : {}),
      profile: { ...snapshot.profile, email: data.students[studentIndex].email },
      badgeState: snapshot.badgeState,
      certificatesAndLicences: snapshot.certificatesAndLicences ?? data.students[studentIndex].certificatesAndLicences ?? [],
      // themePreference/libraryInterests are never taken from the client here — same reasoning as
      // assessmentAttempts below. This snapshot save is autosaved on practically every student
      // interaction (dismissing a notification, marking a message read, etc.), so a slow/delayed
      // save carrying stale captured values could otherwise land after — and silently revert — a
      // more recent change made via their own scoped, dedicated write paths
      // (updateStudentThemePreference/updateStudentLibraryInterests).
      settings: {
        ...snapshot.settings,
        themePreference: data.students[studentIndex].settings.themePreference,
        libraryInterests: data.students[studentIndex].settings.libraryInterests,
      },
      mentorshipProfile: snapshot.mentorshipProfile,
      mentorshipObjectives: snapshot.mentorshipObjectives,
      mentorshipProgressReport: snapshot.mentorshipProgressReport,
      courses: snapshot.courses,
      notifications: snapshot.notifications,
      messages: snapshot.messages,
      notifiedOfferingIds: snapshot.notifiedOfferingIds,
      // Never taken from the client — quiz results are graded and written exclusively by
      // gradeQuizAttempt below. A snapshot save (autosaved on practically every student
      // interaction) used to carry the client's own self-graded assessmentAttempts map and
      // overwrite this field wholesale, which is exactly what let a direct API call declare any
      // quiz "passed" with any score, bypassing the quiz UI entirely.
      assessmentAttempts: data.students[studentIndex].assessmentAttempts,
    };

    syncLinkedAuthAccounts(data);

    const next = await this.write(data);
    const student = next.students.find((entry) => entry.id === studentId);
    return student
      ? {
          studentId,
          profile: student.profile,
          badgeState: student.badgeState,
          certificatesAndLicences: student.certificatesAndLicences ?? [],
          issuedCertificates: student.issuedCertificates ?? [],
          settings: student.settings,
          mentorshipProfile: student.mentorshipProfile,
          mentorshipObjectives: student.mentorshipObjectives,
          mentorshipProgressReport: student.mentorshipProgressReport,
          courses: student.courses,
          notifications: student.notifications,
          messages: student.messages,
          notifiedOfferingIds: student.notifiedOfferingIds,
          assessmentAttempts: student.assessmentAttempts ?? {},
          successionStatus: computeSuccessionStatus(next, studentId),
        }
      : null;
  }

  // Its own scoped write path so a theme change can't be reverted by an unrelated, possibly
  // stale-by-the-time-it-arrives updateStudentSnapshot call racing it — see the comment on
  // settings.themePreference above.
  async updateStudentThemePreference(studentId: string, themePreference: LmsBrandThemeId | null): Promise<boolean> {
    const data = await this.read();
    const student = data.students.find((entry) => entry.id === studentId);
    if (!student) {
      return false;
    }

    student.settings = { ...student.settings, themePreference };
    await this.write(data);
    return true;
  }

  // Its own scoped write path, same reasoning as updateStudentThemePreference above — see
  // settings.libraryInterests' own comment on StudentSettingsRecord.
  async updateStudentLibraryInterests(studentId: string, libraryInterests: string[]): Promise<boolean> {
    const data = await this.read();
    const student = data.students.find((entry) => entry.id === studentId);
    if (!student) {
      return false;
    }

    student.settings = { ...student.settings, libraryInterests };
    await this.write(data);
    return true;
  }

  // Full replace of a student's KPI table for the CURRENT year — only a training manager or
  // administrator may call this (enforced in server.ts), since it can add/remove rows and edit
  // every field including Manager scoring. Every other year in kpiYears is a closed, read-only
  // record this never touches.
  async setKpiEntriesForStudent(studentId: string, entries: StudentKpiEntryRecord[]) {
    const data = await this.read();
    const studentIndex = data.students.findIndex((entry) => entry.id === studentId);

    if (studentIndex === -1) {
      return null;
    }

    const kpiYears = data.students[studentIndex].kpiYears ?? [];
    ensureKpiTableEditable(kpiYears, data.currentKpiYear);
    const existingEntries = findKpiYearEntries(kpiYears, data.currentKpiYear);
    const nextEntries = preserveEmployeeScoringOnFullReplace(existingEntries, normalizeStudentKpiEntries(entries));
    data.students[studentIndex] = {
      ...data.students[studentIndex],
      kpiYears: withKpiYearEntries(kpiYears, data.currentKpiYear, nextEntries),
    };

    const next = await this.write(data);
    return findKpiYearEntries(next.students.find((entry) => entry.id === studentId)?.kpiYears ?? [], next.currentKpiYear);
  }

  // Merges only the Employee scoring field into the CURRENT year's KPI rows, matched by id.
  // Unlike setKpiEntriesForStudent, this can't add, remove, or otherwise edit a row, or touch any
  // year but the current one — that's what lets server.ts safely allow a student to call this for
  // their own KPI table without also handing them the ability to rewrite their Manager scoring,
  // the KPI text itself, or a closed past year.
  async updateKpiEmployeeScoring(studentId: string, updates: { id: string; employeeScoring: StudentKpiScoreRecord | null }[]) {
    const data = await this.read();
    const studentIndex = data.students.findIndex((entry) => entry.id === studentId);

    if (studentIndex === -1) {
      return null;
    }

    const scoringById = new Map(updates.map((update) => [update.id, update.employeeScoring]));
    const kpiYears = data.students[studentIndex].kpiYears ?? [];
    ensureKpiTableEditable(kpiYears, data.currentKpiYear);
    const existingEntries = findKpiYearEntries(kpiYears, data.currentKpiYear);
    const nextEntries = existingEntries.map((entry) =>
      scoringById.has(entry.id) ? { ...entry, employeeScoring: scoringById.get(entry.id) ?? null } : entry,
    );

    data.students[studentIndex] = {
      ...data.students[studentIndex],
      kpiYears: withKpiYearEntries(kpiYears, data.currentKpiYear, nextEntries),
    };

    const next = await this.write(data);
    return findKpiYearEntries(next.students.find((entry) => entry.id === studentId)?.kpiYears ?? [], next.currentKpiYear);
  }

  // Merges only the three Performance Gap Analysis fields into the CURRENT year's KPI rows,
  // matched by id — same shape and same reasoning as updateKpiEmployeeScoring above, just
  // manager/admin-only instead of student-writable (see server.ts). Can't add, remove, or
  // otherwise edit a row, touch any scoring field, or reach a closed past year.
  async updateKpiGapAnalysis(
    studentId: string,
    updates: { id: string; gapInitiative: string; gapComments: string; gapTargetDate: string }[],
  ) {
    const data = await this.read();
    const studentIndex = data.students.findIndex((entry) => entry.id === studentId);

    if (studentIndex === -1) {
      return null;
    }

    const updatesById = new Map(updates.map((update) => [update.id, update]));
    const kpiYears = data.students[studentIndex].kpiYears ?? [];
    ensureKpiTableEditable(kpiYears, data.currentKpiYear);
    const existingEntries = findKpiYearEntries(kpiYears, data.currentKpiYear);
    const nextEntries = existingEntries.map((entry) => {
      const update = updatesById.get(entry.id);
      return update
        ? { ...entry, gapInitiative: update.gapInitiative, gapComments: update.gapComments, gapTargetDate: update.gapTargetDate }
        : entry;
    });

    data.students[studentIndex] = {
      ...data.students[studentIndex],
      kpiYears: withKpiYearEntries(kpiYears, data.currentKpiYear, nextEntries),
    };

    const next = await this.write(data);
    return findKpiYearEntries(next.students.find((entry) => entry.id === studentId)?.kpiYears ?? [], next.currentKpiYear);
  }

  // Resolves an authenticated caller's email to their entry in the approver pool (see
  // resolveApprovingManagers) — used by server.ts to know who to record as the manager submitting
  // a KPI table for approval. Falls back to a best-effort display name derived from the caller's
  // own identity (deriveDisplayNameFromIdentity) when they aren't in the pool — e.g. an
  // administrator acting on a manager's behalf, or a manager not yet synced into it.
  async resolveApprovingManagerIdentity(email: string, username: string): Promise<{ id: string; name: string; email: string }> {
    const data = await this.read();
    const normalizedEmail = email.trim().toLowerCase();
    const pooled = resolveApprovingManagers(data).find((manager) => manager.email.trim().toLowerCase() === normalizedEmail);
    if (pooled) {
      return { id: pooled.id, name: pooled.name, email: pooled.email };
    }

    const derived = deriveDisplayNameFromIdentity(username, email);
    return { id: `identity-${normalizedEmail}`, name: [derived.name, derived.surname].filter(Boolean).join(' ').trim() || email.trim(), email: email.trim() };
  }

  // Manager-facing "submit the table for the next sign-off" action — only meaningful once
  // kpiApproversRequired >= 2 (server.ts gates the route on that; this method itself doesn't need
  // to, since resubmitting an already-approved/no-op table is harmless and self-correcting). The
  // year is always resolved server-side as data.currentKpiYear — never trust a client-supplied
  // year, matching every other KPI write method, so a stale client can't submit a closed year for
  // approval. submittingManager* is the caller's own identity (see server.ts), recorded as the
  // first completed step in the chain.
  async submitKpiTableForApproval(
    studentId: string,
    submittingManagerId: string,
    submittingManagerName: string,
    submittingManagerEmail: string,
    nextApproverId: string,
  ) {
    const data = await this.read();
    const studentIndex = data.students.findIndex((entry) => entry.id === studentId);
    if (studentIndex === -1) {
      return null;
    }

    const kpiYears = data.students[studentIndex].kpiYears ?? [];
    const year = data.currentKpiYear;
    const entries = findKpiYearEntries(kpiYears, year);
    if (!entries.length) {
      throw new Error('There are no KPIs to submit for approval.');
    }

    const totalWeight = entries.reduce((total, entry) => total + entry.weight, 0);
    if (Math.abs(totalWeight - 100) > 0.01) {
      throw new Error(`The KPI table's total weight must equal 100% before it can be submitted for approval (currently ${Math.round(totalWeight * 100) / 100}%).`);
    }

    ensureKpiTableEditable(kpiYears, year);
    // Excludes the submitting manager from their own first approval step — same "can't pick the
    // same person twice in one chain" rule nextApproverCandidates already enforces between later
    // steps, applied here so a manager can't submit a table and immediately approve it themselves.
    const nextApprover = nextApproverCandidates(resolveApprovingManagers(data), [submittingManagerId])
      .find((manager) => manager.id === nextApproverId);
    if (!nextApprover) {
      throw new Error('Select who should review this KPI table next.');
    }

    const approval: KpiApprovalRecord = {
      status: 'Pending Approval',
      approvalHistory: [{
        approverId: submittingManagerId,
        approverName: submittingManagerName,
        approverEmail: submittingManagerEmail,
        decidedAt: this.formatDisplayDate(new Date()),
      }],
      currentApproverId: nextApprover.id,
      currentApproverName: nextApprover.name,
      currentApproverEmail: nextApprover.email,
      approvalsRequired: data.approvalWorkflowSettings.kpiApproversRequired,
    };

    data.students[studentIndex] = {
      ...data.students[studentIndex],
      kpiYears: withKpiYearApproval(kpiYears, year, approval),
    };

    const next = await this.write(data);
    return findKpiYearApproval(next.students.find((entry) => entry.id === studentId)?.kpiYears ?? [], next.currentKpiYear);
  }

  // The current approver's decision on a submitted KPI table. Authorization (is the caller
  // isCallerTheApprover for currentApproverId/Email, or are they an administrator) MUST be
  // checked against the SAME approval snapshot this method is about to act on, not a separate
  // pre-read in server.ts — two near-simultaneous decisions could otherwise both read the record
  // while it still names the FIRST approver, both pass that stale check, and the second one would
  // then get applied (by decideKpiApproval's own fresh read here) as if it were the SECOND
  // approver's decision, since nothing re-confirms identity against what actually got read. Year
  // is always resolved server-side, never trusted from a caller, same reasoning as
  // submitKpiTableForApproval above.
  async decideKpiApproval(studentId: string, decision: KpiApprovalStatus, nextApproverId: string | undefined, caller: { isAdministrator: boolean; email: string; studentId: string | null }) {
    const data = await this.read();
    const studentIndex = data.students.findIndex((entry) => entry.id === studentId);
    if (studentIndex === -1) {
      return null;
    }

    const kpiYears = data.students[studentIndex].kpiYears ?? [];
    const year = data.currentKpiYear;
    const approval = findKpiYearApproval(kpiYears, year);
    if (!approval || approval.status !== 'Pending Approval') {
      throw new Error('This KPI table is not currently awaiting approval.');
    }

    if (!caller.isAdministrator && !isCallerTheApprover(approval.currentApproverId, approval.currentApproverEmail, caller)) {
      throw new KpiApprovalAuthorizationError('You are not the approver currently assigned to this KPI table.');
    }

    const decidedAt = this.formatDisplayDate(new Date());
    const nextApproval = this.resolveNextKpiApproval(data, approval, decision, decidedAt, nextApproverId);

    data.students[studentIndex] = {
      ...data.students[studentIndex],
      kpiYears: withKpiYearApproval(kpiYears, year, nextApproval),
    };

    const next = await this.write(data);
    return findKpiYearApproval(next.students.find((entry) => entry.id === studentId)?.kpiYears ?? [], next.currentKpiYear);
  }

  // Shared step-advance logic for decideKpiApproval (both the base and Firestore-transactional
  // implementations) — kept as one method so the "reject sends it all the way back to the first
  // approver" rule can't drift between the two backends.
  protected resolveNextKpiApproval(
    data: LmsDataStore,
    approval: KpiApprovalRecord,
    decision: KpiApprovalStatus,
    decidedAt: string,
    nextApproverId: string | undefined,
  ): KpiApprovalRecord {
    if (decision === 'Needs Revision') {
      const firstStep = approval.approvalHistory[0];
      return {
        ...approval,
        status: 'Needs Revision',
        approvalHistory: [],
        currentApproverId: firstStep?.approverId ?? approval.currentApproverId,
        currentApproverName: firstStep?.approverName ?? approval.currentApproverName,
        currentApproverEmail: firstStep?.approverEmail ?? approval.currentApproverEmail,
      };
    }

    const completedHistory = [
      ...approval.approvalHistory,
      {
        approverId: approval.currentApproverId,
        approverName: approval.currentApproverName,
        approverEmail: approval.currentApproverEmail,
        decidedAt,
      },
    ];

    if (completedHistory.length >= approval.approvalsRequired) {
      return { ...approval, status: 'Approved', approvalHistory: completedHistory };
    }

    const candidates = nextApproverCandidates(resolveApprovingManagers(data), completedHistory.map((step) => step.approverId));
    const nextApprover = candidates.find((manager) => manager.id === nextApproverId);
    if (!nextApprover) {
      throw new Error('Select who should review this KPI table next.');
    }

    return {
      ...approval,
      status: 'Pending Approval',
      approvalHistory: completedHistory,
      currentApproverId: nextApprover.id,
      currentApproverName: nextApprover.name,
      currentApproverEmail: nextApprover.email,
    };
  }

  async listOfferings() {
    const data = await this.read();
    return data.offerings;
  }

  async getBranding() {
    const data = await this.read();
    return data.branding;
  }

  async updateBranding(input: BrandingSettingsUpdateInput) {
    const data = await this.read();
    data.branding = {
      themeId: input.themeId,
      companyLogoDataUrl: input.companyLogoDataUrl,
      // Preserve the existing value when the caller's input doesn't manage this field at all
      // (the company admin's own PUT /api/branding) — see BrandingSettingsUpdateInput's own
      // comment for why an absent field must never be treated as "clear it".
      backgroundImageUrl: input.backgroundImageUrl !== undefined ? input.backgroundImageUrl : data.branding.backgroundImageUrl,
    };

    const next = await this.write(data);
    return next.branding;
  }

  async getHrIntegrationConfig(): Promise<HrIntegrationConfigResponse> {
    const data = await this.read();
    return redactHrIntegrationConfig(data.hrIntegration);
  }

  async updateHrIntegrationConfig(input: HrIntegrationConfigUpdateInput): Promise<HrIntegrationConfigResponse> {
    const data = await this.read();
    const nextAuthHeaderValue = input.authHeaderValue?.trim();

    data.hrIntegration = {
      ...data.hrIntegration,
      enabled: input.enabled,
      baseUrl: input.baseUrl.trim(),
      authHeaderName: input.authHeaderName.trim() || 'Authorization',
      // A blank/omitted value keeps whatever credential is already stored — same convention as
      // password fields elsewhere in this app, so saving the base URL doesn't force re-entering
      // the API key every time. A freshly entered value is encrypted at rest (AES-256-GCM, see
      // encryption.ts); an already-stored value is left exactly as it was, whether that's an
      // encrypted value from a previous save or a legacy plaintext one from before this shipped.
      authHeaderValue: nextAuthHeaderValue ? encryptSecret(nextAuthHeaderValue) : data.hrIntegration.authHeaderValue,
    };

    const next = await this.write(data);
    return redactHrIntegrationConfig(next.hrIntegration);
  }

  // Unlike hrIntegration above, this setting is broadly readable (it rides along in bootstrap for
  // every role — see getBootstrap) since a manager needs it just to know whether to show a
  // "Submit for Approval" action. This is the only way to CHANGE it (admin-only, see server.ts).
  async updateApprovalWorkflowSettings(input: ApprovalWorkflowSettingsUpdateInput): Promise<ApprovalWorkflowSettingsRecord> {
    const data = await this.read();
    data.approvalWorkflowSettings = {
      kpiApproversRequired: Math.max(1, Math.round(input.kpiApproversRequired)),
      trainingApproversRequired: Math.max(1, Math.round(input.trainingApproversRequired)),
    };

    const next = await this.write(data);
    return next.approvalWorkflowSettings;
  }

  // Used by the server-side certificate-issuance route (see addIssuedCertificate/server.ts)
  // instead of the client fetching the whole getBootstrap payload just to read this one setting.
  async getCertificateTemplate(): Promise<CertificateTemplateSettings> {
    const data = await this.read();
    return data.certificateTemplate;
  }

  // Same "broadly readable, admin-only write" shape as approvalWorkflowSettings above — a
  // student session needs this to render its own course-completion certificates.
  async updateCertificateTemplate(input: CertificateTemplateUpdateInput): Promise<CertificateTemplateSettings> {
    const data = await this.read();
    data.certificateTemplate = {
      titleText: input.titleText.trim() || 'Certificate of Completion',
      accentColor: input.accentColor.trim() || '#c9a227',
      backgroundColor: input.backgroundColor.trim() || '#fdfaf3',
      textColor: input.textColor.trim() || '#173446',
      brandText: input.brandText.trim() || 'SKILLSCONNECT',
      signatoryName: input.signatoryName.trim(),
      signatoryTitle: input.signatoryTitle.trim(),
    };

    const next = await this.write(data);
    return next.certificateTemplate;
  }

  // Pulls roster data from the admin-configured external HR endpoint and upserts it into the
  // student roster. Deliberately additive-only: an existing student (matched by email, the same
  // key the bulk-upload flow already dedupes on — see bulkUpsertStudents in
  // training-manager-data.service.ts) is updated, a genuinely new email creates a new record, but
  // nothing is ever deleted or deactivated just because this particular sync's response didn't
  // mention them — unlike PUT /api/manager-state's full-roster-replace semantics (patchManagerState
  // below), which would be unsafe to point an unattended/recurring sync at, since any student the
  // HR feed doesn't happen to list (an admin/manager added directly in the LMS, or simply omitted
  // from that page of the feed) would otherwise be wiped out.
  async syncRosterFromHr(): Promise<
    | { summary: HrIntegrationSyncSummary }
    | { error: 'not-configured' | 'request-failed' | 'invalid-response'; message: string }
  > {
    const data = await this.read();
    const config = data.hrIntegration;

    if (!config.enabled || !config.baseUrl.trim() || !config.authHeaderValue.trim()) {
      return { error: 'not-configured', message: 'HR system integration is not fully configured yet.' };
    }

    let response: Response;
    try {
      response = await fetch(config.baseUrl, {
        headers: { [config.authHeaderName || 'Authorization']: decryptSecret(config.authHeaderValue) },
      });
    } catch {
      return { error: 'request-failed', message: 'Could not reach the configured HR endpoint.' };
    }

    if (!response.ok) {
      return { error: 'request-failed', message: `The HR endpoint responded with status ${response.status}.` };
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return { error: 'invalid-response', message: 'The HR endpoint did not return valid JSON.' };
    }

    if (!Array.isArray(payload)) {
      return { error: 'invalid-response', message: 'Expected the HR endpoint to return a JSON array of roster records.' };
    }

    const existingByEmail = new Map(data.students.map((student) => [student.email.trim().toLowerCase(), student]));
    const usedIds = new Set(data.students.map((student) => student.id));

    let added = 0;
    let updated = 0;
    let skipped = 0;
    const issues: string[] = [];

    payload.forEach((rawRecord, index) => {
      const rowLabel = `Record ${index + 1}`;
      if (typeof rawRecord !== 'object' || rawRecord === null) {
        issues.push(`${rowLabel}: not a valid object.`);
        skipped += 1;
        return;
      }

      const record = rawRecord as Partial<HrIntegrationRosterRecord>;
      const email = record.email?.trim().toLowerCase() ?? '';
      const name = record.name?.trim() ?? '';
      const surname = record.surname?.trim() ?? '';
      const department = record.department?.trim() ?? '';
      const group = record.group?.trim() ?? '';
      const dateEnrolled = normalizeHrDate(record.dateEnrolled ?? '');
      const deadlineDate = normalizeHrDate(record.deadlineDate ?? '');

      if (!email || !isValidHrEmailFormat(email)) {
        issues.push(`${rowLabel}: missing or invalid email.`);
        skipped += 1;
        return;
      }

      if (!name || !surname || !department || !group) {
        issues.push(`${rowLabel} (${email}): missing name, surname, department, or group.`);
        skipped += 1;
        return;
      }

      if (!dateEnrolled || !deadlineDate) {
        issues.push(`${rowLabel} (${email}): missing or invalid dateEnrolled/deadlineDate.`);
        skipped += 1;
        return;
      }

      const activeStatus = record.activeStatus === 'Inactive' ? 'Inactive' as const : 'Active' as const;
      const existing = existingByEmail.get(email);

      const enrollmentInput: EnrollmentStudentRecord = existing
        ? {
            ...existing,
            name,
            surname,
            department,
            group,
            dateEnrolled,
            deadlineDate,
            jobTitle: record.jobTitle?.trim() || existing.jobTitle,
            idNumber: record.idNumber?.trim() || existing.idNumber,
            ofoCode: record.ofoCode?.trim() || existing.ofoCode,
            race: record.race?.trim() || existing.race,
            gender: record.gender?.trim() || existing.gender,
            municipality: record.municipality?.trim() || existing.municipality,
            dateOfBirth: record.dateOfBirth?.trim() || existing.dateOfBirth,
            nqfLevel: record.nqfLevel?.trim() || existing.nqfLevel,
            disability: record.disability === 'Yes' || record.disability === 'No' ? record.disability : existing.disability,
            disabilityType: record.disability === 'Yes'
              ? (record.disabilityType?.trim() || existing.disabilityType)
              : record.disability === 'No' ? undefined : existing.disabilityType,
            activeStatus: record.activeStatus ? activeStatus : existing.activeStatus,
          }
        : {
            id: createHrSyncedStudentId(name, surname, email, usedIds),
            name,
            surname,
            department,
            group,
            dateEnrolled,
            deadlineDate,
            email,
            jobTitle: record.jobTitle?.trim() ?? '',
            idNumber: record.idNumber?.trim() ?? '',
            activeStatus,
            lineManager: '',
            status: 'Not Yet Started',
            assignedOfferingIds: [],
            role: 'student',
            isAdmin: false,
            ofoCode: record.ofoCode?.trim(),
            race: record.race?.trim(),
            gender: record.gender?.trim(),
            municipality: record.municipality?.trim(),
            dateOfBirth: record.dateOfBirth?.trim(),
            nqfLevel: record.nqfLevel?.trim(),
            disability: record.disability === 'Yes' || record.disability === 'No' ? record.disability : undefined,
            disabilityType: record.disability === 'Yes' ? record.disabilityType?.trim() : undefined,
          };

      const merged = mergeEnrollmentStudentRecord(existing, enrollmentInput);
      const studentIndex = data.students.findIndex((student) => student.id === merged.id);
      if (studentIndex === -1) {
        data.students.push(merged);
        added += 1;
      } else {
        data.students[studentIndex] = merged;
        updated += 1;
      }

      existingByEmail.set(email, merged);
    });

    const summary: HrIntegrationSyncSummary = { added, updated, skipped, issues, syncedAt: new Date().toISOString() };
    data.hrIntegration = { ...data.hrIntegration, lastSyncSummary: summary };
    syncLinkedAuthAccounts(data);
    await this.write(data);

    return { summary };
  }

  async createOffering(offering: TrainingOffering) {
    const data = await this.read();
    if (data.offerings.some((entry) => entry.id === offering.id)) {
      return null;
    }

    data.offerings.unshift(offering);
    const next = await this.write(data);
    return next.offerings.find((entry) => entry.id === offering.id) ?? null;
  }

  async updateOffering(update: TrainingOfferingUpdate) {
    const data = await this.read();
    let updated = false;

    data.offerings = data.offerings.map((offering) => {
      if (offering.id !== update.id) {
        return offering;
      }

      updated = true;
      return {
        ...offering,
        title: update.title,
        type: update.type,
        category: update.category,
        description: update.description,
        completionDeadline: update.completionDeadline ?? offering.completionDeadline,
        status: update.status,
        thumbnailDataUrl: update.thumbnailDataUrl,
        contentItems: update.contentItems ?? offering.contentItems,
        trainingProgrammeId: update.trainingProgrammeId,
        durationHours: update.durationHours,
        certificateEnabled: update.certificateEnabled,
      };
    });

    if (!updated) {
      return null;
    }

    const next = await this.write(data);
    return next.offerings.find((offering) => offering.id === update.id) ?? null;
  }

  async deleteOffering(offeringId: string) {
    const data = await this.read();
    const existingOffering = data.offerings.find((offering) => offering.id === offeringId);

    if (!existingOffering) {
      return false;
    }

    data.offerings = data.offerings.filter((offering) => offering.id !== offeringId);
    data.students = data.students.map((student) => {
      if (!student.assignedOfferingIds.includes(offeringId)) {
        return student;
      }

      const assignedOfferingIds = student.assignedOfferingIds.filter((assignedId) => assignedId !== offeringId);
      const assignedOfferings = data.offerings.filter((offering) => assignedOfferingIds.includes(offering.id));
      const assignedOfferingDeadlines = { ...(student.assignedOfferingDeadlines ?? {}) };
      delete assignedOfferingDeadlines[offeringId];

      return {
        ...student,
        ...resolveStudentAssignmentFields(student, assignedOfferingIds, assignedOfferings, assignedOfferingDeadlines),
      };
    });
    data.assignmentSubmissions = data.assignmentSubmissions.filter((submission) => submission.offeringId !== offeringId);
    data.mentorshipSubmissions = data.mentorshipSubmissions.filter((submission) => submission.offeringId !== offeringId);
    data.quizSubmissions = data.quizSubmissions.filter((submission) => submission.courseId !== offeringId);

    await this.write(data);
    return true;
  }

  // A real removal, not a patchManagerState omission — see the Firestore override below for why
  // this needs to exist as its own method rather than relying on the generic patch path. Also
  // drops the student's linked authAccounts login: an orphaned login left behind would keep
  // working (a stale credential nobody can offboard) and keep permanently counting against the
  // company's license limit even though the person is gone.
  async deleteStudent(studentId: string) {
    const data = await this.read();
    const existingStudent = data.students.find((student) => student.id === studentId);

    if (!existingStudent) {
      return false;
    }

    data.students = data.students.filter((student) => student.id !== studentId);
    syncLinkedAuthAccounts(data);
    await this.write(data);
    return true;
  }

  // Applies assignment as a true add/remove against the CURRENT stored assignedOfferingIds,
  // never a full-array replace — see the FirestoreLmsRepository override below for why this
  // matters: a manager's patchManagerState call carries their entire local roster snapshot, which
  // can be stale for students they didn't just edit, and mergeEnrollmentStudentRecord's
  // {...existing, ...student} spread would otherwise let that stale assignedOfferingIds silently
  // overwrite a concurrent assignment from another manager.
  async setStudentOfferingAssignment(studentId: string, offeringId: string, assigned: boolean, deadline?: string) {
    const data = await this.read();
    const studentIndex = data.students.findIndex((entry) => entry.id === studentId);
    if (studentIndex === -1) {
      return null;
    }

    const student = data.students[studentIndex];
    const targetOffering = data.offerings.find((offering) => offering.id === offeringId);
    if (assigned && !targetOffering) {
      return null;
    }

    const nextAssignedOfferingIds = assigned
      ? (student.assignedOfferingIds.includes(offeringId) ? student.assignedOfferingIds : [...student.assignedOfferingIds, offeringId])
      : student.assignedOfferingIds.filter((id) => id !== offeringId);

    // deadline is this student's own per-course override, set at assignment time — never written
    // onto the offering itself (that field is legacy now, see TrainingOffering.completionDeadline).
    // Falling back to the offering's own legacy field when no explicit deadline is chosen preserves
    // today's "leave blank to keep the current deadline" behavior for a first-time assignment.
    const nextAssignedOfferingDeadlines = { ...(student.assignedOfferingDeadlines ?? {}) };
    let latestAssignedDeadline: string | undefined;
    if (assigned) {
      const resolvedNewDeadline = deadline?.trim() || targetOffering?.completionDeadline || undefined;
      if (resolvedNewDeadline) {
        nextAssignedOfferingDeadlines[offeringId] = resolvedNewDeadline;
        latestAssignedDeadline = resolvedNewDeadline;
      }
    } else {
      delete nextAssignedOfferingDeadlines[offeringId];
    }

    const assignedOfferings = data.offerings.filter((offering) => nextAssignedOfferingIds.includes(offering.id));
    const nextStudent = pruneStaleAssessmentAttemptsOnReassignment(
      {
        ...student,
        ...resolveStudentAssignmentFields(student, nextAssignedOfferingIds, assignedOfferings, nextAssignedOfferingDeadlines, latestAssignedDeadline),
      },
      student.assignedOfferingIds,
    );

    data.students[studentIndex] = nextStudent;
    await this.write(data);
    return toEnrollmentStudentRecord(nextStudent);
  }

  async listAssignmentSubmissions() {
    const data = await this.read();
    return data.assignmentSubmissions;
  }

  async listQuizSubmissions() {
    const data = await this.read();
    return data.quizSubmissions;
  }

  async listSurveySubmissions() {
    const data = await this.read();
    return data.surveySubmissions;
  }

  async patchManagerState(patch: ManagerStatePatch) {
    const data = await this.read();

    if (patch.students) {
      const currentStudentsById = new Map(data.students.map((student) => [student.id, student]));
      data.students = patch.students.map((student) => mergeEnrollmentStudentRecord(currentStudentsById.get(student.id), student));
      syncLinkedAuthAccounts(data);
    }

    if (patch.managerMessages) {
      // Merge by ID: preserve any messages added by students that the manager's session
      // doesn't know about yet (e.g. messages delivered via POST /api/manager-messages).
      const patchById = new Map(patch.managerMessages.map((m) => [m.id, m]));
      const onlyInDb = data.managerMessages.filter((m) => !patchById.has(m.id));
      data.managerMessages = [...onlyInDb, ...patch.managerMessages];
    }

    if (patch.mentorshipAssignments) {
      // Merge by ID, same reasoning as managerMessages above: the client only ever loads
      // this collection once at bootstrap, so a naive replace here would silently drop any
      // assignment created/updated by a different session (e.g. another manager, or a
      // student saving their mentorship profile) in the meantime.
      const patchById = new Map(patch.mentorshipAssignments.map((a) => [a.id, a]));
      const onlyInDb = data.mentorshipAssignments.filter((a) => !patchById.has(a.id));
      data.mentorshipAssignments = [...onlyInDb, ...patch.mentorshipAssignments];
    }

    if (patch.mentorshipSubmissions) {
      // Merge by ID for the same reason as mentorshipAssignments above.
      const patchById = new Map(patch.mentorshipSubmissions.map((s) => [s.id, s]));
      const onlyInDb = data.mentorshipSubmissions.filter((s) => !patchById.has(s.id));
      data.mentorshipSubmissions = [...onlyInDb, ...patch.mentorshipSubmissions];
    }

    if (patch.externalTrainingRequests) {
      // Merge by ID, same reasoning as managerMessages/mentorshipAssignments above — a naive
      // replace here would let a stale client cache silently drop another request (submitted or
      // reviewed by a different session in the meantime). No client currently sends this field
      // (requests go through their own dedicated submit/review routes), but keep this path safe
      // rather than leaving a raw-replace landmine for whatever eventually does.
      const patchById = new Map(patch.externalTrainingRequests.map((r) => [r.id, r]));
      const onlyInDb = data.externalTrainingRequests.filter((r) => !patchById.has(r.id));
      data.externalTrainingRequests = [...onlyInDb, ...patch.externalTrainingRequests];
    }

    return this.write(data);
  }

  async appendManagerMessage(message: LmsDataStore['managerMessages'][number]) {
    const data = await this.read();
    data.managerMessages = [message, ...data.managerMessages];
    return this.write(data);
  }

  async upsertAssignmentSubmission(submission: AssignmentSubmissionRecord) {
    const data = await this.read();
    const existingIndex = data.assignmentSubmissions.findIndex((entry) => entry.id === submission.id);

    if (existingIndex === -1) {
      data.assignmentSubmissions.unshift(submission);
    } else {
      data.assignmentSubmissions[existingIndex] = submission;
    }

    const next = await this.write(data);
    return next.assignmentSubmissions.find((entry) => entry.id === submission.id) ?? null;
  }

  async upsertMentorshipSubmission(submission: LmsDataStore['mentorshipSubmissions'][number]) {
    const data = await this.read();
    const existingIndex = data.mentorshipSubmissions.findIndex((entry) => entry.id === submission.id);

    if (existingIndex === -1) {
      data.mentorshipSubmissions.unshift(submission);
    } else {
      data.mentorshipSubmissions[existingIndex] = submission;
    }

    const next = await this.write(data);
    return next.mentorshipSubmissions.find((entry) => entry.id === submission.id) ?? null;
  }

  async upsertQuizSubmission(submission: QuizSubmissionRecord) {
    const data = await this.read();
    const existingIndex = data.quizSubmissions.findIndex((entry) => entry.id === submission.id);

    if (existingIndex === -1) {
      data.quizSubmissions.unshift(submission);
    } else {
      data.quizSubmissions[existingIndex] = submission;
    }

    const next = await this.write(data);
    return next.quizSubmissions.find((entry) => entry.id === submission.id) ?? null;
  }

  async upsertSurveySubmission(submission: SurveySubmissionRecord) {
    const data = await this.read();
    const existingIndex = data.surveySubmissions.findIndex((entry) => entry.id === submission.id);

    if (existingIndex === -1) {
      data.surveySubmissions.unshift(submission);
    } else {
      data.surveySubmissions[existingIndex] = submission;
    }

    const next = await this.write(data);
    return next.surveySubmissions.find((entry) => entry.id === submission.id) ?? null;
  }

  // The sole writer of a student's assessmentAttempts — grades the submitted raw answers against
  // the server's own copy of the offering (never a client-supplied one) and persists the result,
  // rather than trusting a client-computed passed/score the way the old
  // POST /api/quiz-submissions + PUT /.../snapshot combination did. See gradeQuizAttempt/
  // gradeQuizQuestion above for the actual grading algorithm.
  async gradeQuizAttempt(studentId: string, offeringId: string, contentItemId: string, answers: QuizSubmissionAnswerRecord[]): Promise<GradeQuizAttemptResult> {
    const data = await this.read();
    const studentIndex = data.students.findIndex((entry) => entry.id === studentId);
    const offering = data.offerings.find((entry) => entry.id === offeringId);
    const contentItem = offering?.contentItems.find((entry) => entry.id === contentItemId);

    if (studentIndex === -1 || !offering || !contentItem) {
      return { error: 'not-found' };
    }

    const student = data.students[studentIndex];
    const attemptKey = `${offeringId}::${contentItemId}`;
    const existingAttempt = student.assessmentAttempts?.[attemptKey];

    if (typeof contentItem.maxAttempts === 'number' && existingAttempt && existingAttempt.attemptsUsed >= contentItem.maxAttempts) {
      return { error: 'attempts-exhausted' };
    }

    const graded = gradeQuizAttempt(contentItem, answers);
    const attempt: StudentAssessmentAttemptRecord = {
      attemptsUsed: (existingAttempt?.attemptsUsed ?? 0) + 1,
      passed: graded.passed,
      lastScorePercentage: graded.scorePercentage,
      lastScoreEarned: graded.earnedPoints,
      lastScorePossible: graded.possiblePoints,
      lastSubmittedAt: new Date().toISOString(),
    };

    data.students[studentIndex] = {
      ...student,
      assessmentAttempts: { ...(student.assessmentAttempts ?? {}), [attemptKey]: attempt },
    };

    const submission: QuizSubmissionRecord = {
      id: `quiz-${studentId}-${offeringId}-${contentItemId}`,
      studentId,
      studentName: `${student.name} ${student.surname}`.trim(),
      studentEmail: student.email,
      courseId: offeringId,
      courseTitle: offering.title,
      assessmentId: contentItemId,
      assessmentTitle: contentItem.title,
      answers,
      attemptsUsed: attempt.attemptsUsed,
      passed: attempt.passed,
      scorePercentage: attempt.lastScorePercentage,
      scoreEarned: attempt.lastScoreEarned,
      scorePossible: attempt.lastScorePossible,
      submittedAt: attempt.lastSubmittedAt,
    };
    const existingSubmissionIndex = data.quizSubmissions.findIndex((entry) => entry.id === submission.id);
    if (existingSubmissionIndex === -1) {
      data.quizSubmissions.unshift(submission);
    } else {
      data.quizSubmissions[existingSubmissionIndex] = submission;
    }

    await this.write(data);
    return { attempt };
  }

  // The sole writer of issuedCertificates — bypasses the generic snapshot-save path entirely
  // (that schema never even accepts this field from a client, see StudentSnapshotUpdate), and is
  // idempotent by offeringId rather than exact record equality: each call generates a fresh
  // id/serialNumber/timestamp, so two racing "issue my certificate" calls for the same course
  // must resolve to the one record already on file rather than appending a duplicate.
  async addIssuedCertificate(studentId: string, record: IssuedCertificateRecord): Promise<AddIssuedCertificateResult> {
    const data = await this.read();
    const studentIndex = data.students.findIndex((entry) => entry.id === studentId);
    if (studentIndex === -1) {
      return { error: 'not-found' };
    }

    const student = data.students[studentIndex];
    const existing = student.issuedCertificates?.find((entry) => entry.offeringId === record.offeringId);
    if (existing) {
      return { certificate: existing };
    }

    data.students[studentIndex] = {
      ...student,
      issuedCertificates: [...(student.issuedCertificates ?? []), record],
    };

    await this.write(data);
    return { certificate: record };
  }

  async createExternalTrainingRequest(input: ExternalTrainingRequestCreateInput) {
    const data = await this.read();
    const studentName = input.studentName.trim();
    const studentEmail = input.studentEmail.trim();
    const courseName = input.courseName.trim();
    const provider = input.provider.trim();
    const trainingStartDate = input.trainingStartDate.trim();
    const trainingEndDate = input.trainingEndDate.trim();
    const courseCost = input.courseCost.trim();
    const approvingManagerId = input.approvingManagerId.trim();
    const approvingManager = resolveApprovingManagers(data).find((manager) => manager.id === approvingManagerId);

    if (!studentName || !studentEmail || !courseName || !provider || !trainingStartDate || !trainingEndDate || !courseCost || !approvingManager) {
      return null;
    }

    const additionalCostRequired = input.additionalCostRequired;
    const travelCost = input.travelCost.trim();
    const examCost = input.examCost.trim();
    const accommodationCost = input.accommodationCost.trim();

    if (additionalCostRequired === 'Yes' && (!travelCost || !examCost || !accommodationCost)) {
      return null;
    }

    const request = {
      id: `external-training-request-${Date.now()}`,
      studentId: input.studentId.trim(),
      studentName,
      studentEmail,
      courseName,
      provider,
      trainingType: input.trainingType,
      alignedToIdp: input.alignedToIdp,
      trainingStartDate,
      trainingEndDate,
      courseCost,
      additionalCostRequired,
      travelCost: additionalCostRequired === 'Yes' ? travelCost : '',
      examCost: additionalCostRequired === 'Yes' ? examCost : '',
      accommodationCost: additionalCostRequired === 'Yes' ? accommodationCost : '',
      approvingManagerId: approvingManager.id,
      approvingManagerName: approvingManager.name,
      approvingManagerEmail: approvingManager.email,
      invoiceFileName: input.invoiceFileName.trim(),
      invoiceDataUrl: input.invoiceDataUrl,
      brochureFileName: input.brochureFileName.trim(),
      brochureDataUrl: input.brochureDataUrl,
      proofOfPaymentFileName: '',
      proofOfPaymentUrl: '',
      certificateFileName: '',
      certificateUrl: '',
      submittedAt: this.formatDisplayDate(new Date()),
      status: 'Pending Review' as const,
      reviewerName: null,
      reviewerFeedback: '',
      reviewedAt: null,
      // Snapshotted at submission time so a later change to the org-wide setting doesn't reshape
      // a chain already in flight — see ApprovalWorkflowSettingsRecord.trainingApproversRequired.
      approvalHistory: [],
      approvalsRequired: data.approvalWorkflowSettings.trainingApproversRequired,
    };

    data.externalTrainingRequests.unshift(request);
    const next = await this.write(data);
    return next.externalTrainingRequests.find((entry) => entry.id === request.id) ?? null;
  }

  async updateExternalTrainingRequest(input: ExternalTrainingRequestUpdateInput) {
    const data = await this.read();
    const requestId = input.requestId.trim();
    const studentName = input.studentName.trim();
    const studentEmail = input.studentEmail.trim();
    const courseName = input.courseName.trim();
    const provider = input.provider.trim();
    const trainingStartDate = input.trainingStartDate.trim();
    const trainingEndDate = input.trainingEndDate.trim();
    const courseCost = input.courseCost.trim();
    const approvingManagerId = input.approvingManagerId.trim();
    const approvingManager = resolveApprovingManagers(data).find((manager) => manager.id === approvingManagerId);

    if (!requestId || !studentName || !studentEmail || !courseName || !provider || !trainingStartDate || !trainingEndDate || !courseCost || !approvingManager) {
      return null;
    }

    const existingIndex = data.externalTrainingRequests.findIndex((entry) => entry.id === requestId);
    if (existingIndex === -1 || data.externalTrainingRequests[existingIndex]?.status !== 'Needs Revision') {
      return null;
    }

    const additionalCostRequired = input.additionalCostRequired;
    const travelCost = input.travelCost.trim();
    const examCost = input.examCost.trim();
    const accommodationCost = input.accommodationCost.trim();

    if (additionalCostRequired === 'Yes' && (!travelCost || !examCost || !accommodationCost)) {
      return null;
    }

    data.externalTrainingRequests[existingIndex] = {
      ...data.externalTrainingRequests[existingIndex],
      studentName,
      studentEmail,
      courseName,
      provider,
      trainingType: input.trainingType,
      alignedToIdp: input.alignedToIdp,
      trainingStartDate,
      trainingEndDate,
      courseCost,
      additionalCostRequired,
      travelCost: additionalCostRequired === 'Yes' ? travelCost : '',
      examCost: additionalCostRequired === 'Yes' ? examCost : '',
      accommodationCost: additionalCostRequired === 'Yes' ? accommodationCost : '',
      approvingManagerId: approvingManager.id,
      approvingManagerName: approvingManager.name,
      approvingManagerEmail: approvingManager.email,
      invoiceFileName: input.invoiceFileName.trim(),
      invoiceDataUrl: input.invoiceDataUrl,
      brochureFileName: input.brochureFileName.trim(),
      brochureDataUrl: input.brochureDataUrl,
      submittedAt: this.formatDisplayDate(new Date()),
      status: 'Pending Review',
      reviewerName: null,
      reviewerFeedback: '',
      reviewedAt: null,
      // A resubmission is a fresh run through the chain — re-snapshots the setting (in case it
      // changed since the original submission) and clears any prior partial progress.
      approvalHistory: [],
      approvalsRequired: data.approvalWorkflowSettings.trainingApproversRequired,
    };

    const next = await this.write(data);
    return next.externalTrainingRequests.find((entry) => entry.id === requestId) ?? null;
  }

  async reviewExternalTrainingRequest(input: ExternalTrainingRequestReviewInput) {
    const data = await this.read();
    const requestId = input.requestId.trim();
    const reviewerName = input.reviewerName.trim();

    if (!requestId || !reviewerName) {
      return null;
    }

    const existingIndex = data.externalTrainingRequests.findIndex((entry) => entry.id === requestId);
    if (existingIndex === -1) {
      return null;
    }

    const existing = data.externalTrainingRequests[existingIndex];
    const decidedAt = this.formatDisplayDate(new Date());
    // Set only on a truly final outcome for the student (fully Approved, or rejected back to
    // Needs Revision) — never on an intermediate "approved this step, moved to the next approver"
    // update, since the student's own request isn't actually resolved yet at that point.
    let studentNotification: StudentNotificationRecord | null = null;

    if (input.status !== 'Approved') {
      // A rejection at any step sends it all the way back to the first approver to revise and
      // resubmit (see updateExternalTrainingRequest, which only accepts an edit while
      // status === 'Needs Revision').
      const firstStep = existing.approvalHistory?.[0];
      data.externalTrainingRequests[existingIndex] = {
        ...existing,
        reviewerName,
        reviewerFeedback: input.feedback?.trim() ?? '',
        status: input.status,
        reviewedAt: decidedAt,
        approvalHistory: [],
        approvingManagerId: firstStep?.approverId ?? existing.approvingManagerId,
        approvingManagerName: firstStep?.approverName ?? existing.approvingManagerName,
        approvingManagerEmail: firstStep?.approverEmail ?? existing.approvingManagerEmail,
      };
      studentNotification = createTrainingRequestNeedsRevisionNotification(requestId, existing.courseName);
    } else {
      const approvalsRequired = existing.approvalsRequired ?? 1;
      const completedHistory: ApprovalChainStepRecord[] = [
        ...(existing.approvalHistory ?? []),
        { approverId: existing.approvingManagerId, approverName: existing.approvingManagerName, approverEmail: existing.approvingManagerEmail, decidedAt },
      ];

      if (completedHistory.length >= approvalsRequired) {
        data.externalTrainingRequests[existingIndex] = {
          ...existing,
          reviewerName,
          reviewerFeedback: input.feedback?.trim() ?? '',
          status: 'Approved',
          reviewedAt: decidedAt,
          approvalHistory: completedHistory,
        };
        studentNotification = createTrainingRequestApprovedNotification(requestId, existing.courseName);
      } else {
        const candidates = nextApproverCandidates(resolveApprovingManagers(data), completedHistory.map((step) => step.approverId));
        const nextApprover = candidates.find((manager) => manager.id === input.nextApproverId);
        if (!nextApprover) {
          throw new Error('Select who should review this training request next.');
        }

        data.externalTrainingRequests[existingIndex] = {
          ...existing,
          reviewerName,
          reviewerFeedback: input.feedback?.trim() ?? '',
          // Stays Pending Review — it's still actionable, just now by the next approver, not
          // resolved yet, so the existing three-value status enum doesn't need a fourth value.
          status: 'Pending Review',
          reviewedAt: decidedAt,
          approvalHistory: completedHistory,
          approvingManagerId: nextApprover.id,
          approvingManagerName: nextApprover.name,
          approvingManagerEmail: nextApprover.email,
        };
      }
    }

    // Same studentId-preferred, email-fallback match as the annual training report and other
    // legacy-request lookups — older requests submitted before studentId existed on this record
    // only have the email to go on.
    if (studentNotification) {
      const studentIndex = data.students.findIndex((student) =>
        (existing.studentId && student.id === existing.studentId)
        || student.email.trim().toLowerCase() === existing.studentEmail.trim().toLowerCase(),
      );
      if (studentIndex !== -1) {
        data.students[studentIndex] = {
          ...data.students[studentIndex],
          notifications: [studentNotification, ...data.students[studentIndex].notifications],
        };
      }
    }

    const next = await this.write(data);
    return next.externalTrainingRequests.find((entry) => entry.id === requestId) ?? null;
  }

  async attachExternalTrainingRequestDocuments(input: ExternalTrainingRequestDocumentsInput) {
    const data = await this.read();
    const requestId = input.requestId.trim();

    if (!requestId) {
      return null;
    }

    const existingIndex = data.externalTrainingRequests.findIndex((entry) => entry.id === requestId);
    if (existingIndex === -1) {
      return null;
    }

    const existing = data.externalTrainingRequests[existingIndex];
    data.externalTrainingRequests[existingIndex] = {
      ...existing,
      invoiceFileName: input.invoiceFileName !== undefined ? input.invoiceFileName.trim() : existing.invoiceFileName ?? '',
      invoiceDataUrl: input.invoiceDataUrl !== undefined ? input.invoiceDataUrl : existing.invoiceDataUrl ?? '',
      proofOfPaymentFileName: input.proofOfPaymentFileName !== undefined ? input.proofOfPaymentFileName.trim() : existing.proofOfPaymentFileName ?? '',
      proofOfPaymentUrl: input.proofOfPaymentUrl !== undefined ? input.proofOfPaymentUrl : existing.proofOfPaymentUrl ?? '',
      certificateFileName: input.certificateFileName !== undefined ? input.certificateFileName.trim() : existing.certificateFileName ?? '',
      certificateUrl: input.certificateUrl !== undefined ? input.certificateUrl : existing.certificateUrl ?? '',
    };

    const next = await this.write(data);
    return next.externalTrainingRequests.find((entry) => entry.id === requestId) ?? null;
  }

  async authenticateSso(input: { email: string; role?: LoginRole }) {
    const data = await this.read();
    const normalizedEmail = input.email.trim().toLowerCase();
    const requestedRole = input.role;

    if (!normalizedEmail) {
      return null;
    }

    const account = data.authAccounts.find((entry) => entry.email.toLowerCase() === normalizedEmail);
    if (!account) {
      return null;
    }

    if (requestedRole && requestedRole !== account.role) {
      // Allow manager credentials to open the learner workspace when the manager
      // has a linked learner profile.
      if (requestedRole === 'student' && account.role === 'training-manager' && account.linkedStudentId) {
        return {
          role: 'student' as const,
          route: '/student-profile',
          username: account.username,
          email: account.email,
          studentId: account.linkedStudentId,
          accountId: account.id,
        };
      }

      return null;
    }

    return {
      role: account.role,
      route: account.route,
      username: account.username,
      email: account.email,
      studentId: resolveStudentIdForAccount(data, account),
      accountId: account.id,
    };
  }

  async authenticate(input: LoginRequestInput) {
    const data = await this.read();
    const role = input.role;
    const username = input.username.trim();
    const normalizedUsername = username.toLowerCase();
    const password = input.password;

    if (!username || !password) {
      return null;
    }

    if (shouldBlockDefaultDemoCredentialLogin() && isDefaultDemoCredentialLogin(role, username, password)) {
      return null;
    }

    // Primary lookup: find an account whose stored role matches the requested role exactly.
    let account = data.authAccounts.find(
      (entry) => entry.role === role
        && (entry.username.toLowerCase() === normalizedUsername || entry.email.toLowerCase() === normalizedUsername),
    );

    // Dual-access: a training manager or administrator can also be enrolled as a student.
    // Their auth account role is 'training-manager'/'administrator' with a linkedStudentId pointing
    // to their own student record. Allow them to log in as 'student' using the same credentials.
    let lineManagerStudentId: string | undefined;
    if (!account && role === 'student') {
      const managerAccount = data.authAccounts.find(
        (entry) => (entry.role === 'training-manager' || entry.role === 'administrator')
          && entry.linkedStudentId
          && (entry.username.toLowerCase() === normalizedUsername || entry.email.toLowerCase() === normalizedUsername),
      );
      if (managerAccount) {
        account = managerAccount;
        lineManagerStudentId = managerAccount.linkedStudentId ?? undefined;
      }
    }

    if (!account) {
      return null;
    }

    if (!verifyPassword(password, account.passwordSalt, account.passwordHash)) {
      return null;
    }

    // Line manager logging in as student: return student context instead of manager context.
    if (lineManagerStudentId) {
      return {
        role: 'student' as const,
        route: '/student-profile',
        username: account.username,
        email: account.email,
        studentId: lineManagerStudentId,
        accountId: account.id,
      };
    }

    return {
      role: account.role,
      route: account.route,
      username: account.username,
      email: account.email,
      studentId: resolveStudentIdForAccount(data, account),
      accountId: account.id,
    };
  }

  async resolveRoles(input: { username: string; password: string }): Promise<ResolveRolesOutcome> {
    const data = await this.read();
    const username = input.username.trim();
    const normalizedUsername = username.toLowerCase();
    const password = input.password;

    if (!username || !password) {
      return { status: 'ok', roles: [] };
    }

    const matchingAccounts = data.authAccounts.filter(
      (a) => a.username.toLowerCase() === normalizedUsername || a.email.toLowerCase() === normalizedUsername,
    );

    // /api/auth/resolve-roles (server.ts) is the ONLY login path the actual client UI ever calls
    // (login.ts always calls resolveRoles, never the plain authenticate()-backed /api/auth/login
    // route) — but recordLogin, which feeds the Super Admin Reporting tab's "number of logins"
    // column, used to be wired up only to that other, practically-unused route and the SSO
    // callback. Every real username/password login therefore counted as zero, for every company,
    // forever. Collected here (not written per-account inside the loop, since in practice there's
    // almost always exactly one) and persisted in one write once every candidate account below
    // has actually verified its password — never for one that didn't.
    const verifiedAccounts: AuthAccountRecord[] = [];
    for (const account of matchingAccounts) {
      if (shouldBlockDefaultDemoCredentialLogin() && isDefaultDemoCredentialLogin(account.role, username, password)) {
        continue;
      }

      if (!verifyPassword(password, account.passwordSalt, account.passwordHash)) {
        continue;
      }

      verifiedAccounts.push(account);
    }

    if (verifiedAccounts.length === 0) {
      return { status: 'ok', roles: [] };
    }

    // Password verified — but at least one matched account has MFA enabled, so no token is
    // minted yet. The caller (server.ts) signs a short-lived challenge carrying every verified
    // account id and the real role-building + loginCount write below only happens once
    // finalizeMfaLogin confirms the code.
    if (verifiedAccounts.some((account) => account.mfaEnabled)) {
      return { status: 'mfa-required', accountIds: verifiedAccounts.map((account) => account.id) };
    }

    const verifiedAccountIds = new Set(verifiedAccounts.map((account) => account.id));
    data.authAccounts = data.authAccounts.map((account) =>
      verifiedAccountIds.has(account.id)
        ? { ...account, loginCount: (account.loginCount ?? 0) + 1 }
        : account,
    );
    await this.write(data);

    return { status: 'ok', roles: buildResolvedRolesForAccounts(data, verifiedAccounts) };
  }

  // The second step of an MFA-gated login (see resolveRoles above) — accountIds comes straight
  // from the challenge token server.ts issued, not from re-verifying the password, since that
  // already happened in the resolveRoles call that produced this challenge.
  async finalizeMfaLogin(accountIds: string[], code: string): Promise<ResolveRolesOutcome> {
    const data = await this.read();
    const accounts = data.authAccounts.filter((account) => accountIds.includes(account.id));

    const mfaAccount = accounts.find((account) => account.mfaEnabled);
    if (!mfaAccount) {
      // Nothing to verify a code against — refuse rather than silently granting access.
      return { status: 'mfa-invalid' };
    }

    const match = matchMfaCode(mfaAccount, code);
    if (!match) {
      return { status: 'mfa-invalid' };
    }

    data.authAccounts = data.authAccounts.map((account) => {
      if (account.id === mfaAccount.id && match.method === 'backup') {
        return {
          ...account,
          loginCount: (account.loginCount ?? 0) + 1,
          mfaBackupCodeHashes: (account.mfaBackupCodeHashes ?? []).filter((hash) => hash !== match.matchedHash),
        };
      }
      return accountIds.includes(account.id) ? { ...account, loginCount: (account.loginCount ?? 0) + 1 } : account;
    });
    await this.write(data);

    return { status: 'ok', roles: buildResolvedRolesForAccounts(data, accounts) };
  }

  async getMfaStatus(email: string): Promise<MfaStatusResponse> {
    const data = await this.read();
    const account = data.authAccounts.find((entry) => entry.email.toLowerCase() === email.trim().toLowerCase());
    return { enabled: account?.mfaEnabled === true };
  }

  // Generates a fresh TOTP secret and stores it (encrypted) right away, but leaves mfaEnabled
  // false until confirmMfaEnrollment verifies the first code — an enrollment the user never
  // finishes (closed tab, gave up) is harmless: login never checks mfaSecretEncrypted, only
  // mfaEnabled.
  async startMfaEnrollment(email: string): Promise<MfaEnrollmentStartResponse | null> {
    const data = await this.read();
    const account = data.authAccounts.find((entry) => entry.email.toLowerCase() === email.trim().toLowerCase());
    if (!account) {
      return null;
    }

    const secretBase32 = generateTotpSecret();
    data.authAccounts = data.authAccounts.map((entry) =>
      entry.id === account.id ? { ...entry, mfaSecretEncrypted: encryptSecret(secretBase32) } : entry,
    );
    await this.write(data);

    const issuer = 'SkillsConnect';
    const qrCodeDataUrl = await QRCode.toDataURL(buildTotpAuthUri({ secretBase32, accountLabel: account.email, issuer }));
    return { secretBase32, qrCodeDataUrl, issuer, accountLabel: account.email };
  }

  async confirmMfaEnrollment(email: string, code: string): Promise<MfaEnrollmentConfirmResult> {
    const data = await this.read();
    const account = data.authAccounts.find((entry) => entry.email.toLowerCase() === email.trim().toLowerCase());
    if (!account?.mfaSecretEncrypted || !verifyTotpCode(decryptSecret(account.mfaSecretEncrypted), code)) {
      return { status: 'invalid-code' };
    }

    const backupCodes = generateBackupCodes();
    const backupCodeHashes = backupCodes.map((backupCode) => hashBackupCode(normalizeBackupCode(backupCode)));
    data.authAccounts = data.authAccounts.map((entry) =>
      entry.id === account.id
        ? { ...entry, mfaEnabled: true, mfaEnabledAt: new Date().toISOString(), mfaBackupCodeHashes: backupCodeHashes }
        : entry,
    );
    await this.write(data);

    return { status: 'confirmed', backupCodes };
  }

  async disableMfa(email: string, code: string): Promise<MfaDisableResult> {
    const data = await this.read();
    const account = data.authAccounts.find((entry) => entry.email.toLowerCase() === email.trim().toLowerCase());
    if (!account?.mfaEnabled) {
      return 'disabled';
    }

    if (!matchMfaCode(account, code)) {
      return 'invalid-code';
    }

    data.authAccounts = data.authAccounts.map((entry) =>
      entry.id === account.id
        ? { ...entry, mfaEnabled: false, mfaSecretEncrypted: null, mfaBackupCodeHashes: [], mfaEnabledAt: null }
        : entry,
    );
    await this.write(data);

    return 'disabled';
  }

  async resolveRolesByEmail(email: string): Promise<ResolvedRoleEntry[]> {
    const data = await this.read();
    const normalizedEmail = email.trim().toLowerCase();

    if (!normalizedEmail) {
      return [];
    }

    const results: ResolvedRoleEntry[] = [];

    const matchingAccounts = data.authAccounts.filter(
      (a) => a.email.toLowerCase() === normalizedEmail,
    );

    for (const account of matchingAccounts) {
      const identity = resolveAccountDisplayNameSync(data, account);

      mergeResolvedRole(results, {
        role: account.role,
        route: account.route,
        username: account.username,
        email: account.email,
        studentId: resolveStudentIdForAccount(data, account),
        name: identity?.name,
        surname: identity?.surname,
      });

      // Dual-access: a training manager or administrator with a linked student profile can also enter the student workspace.
      if ((account.role === 'training-manager' || account.role === 'administrator') && account.linkedStudentId) {
        mergeResolvedRole(results, {
          role: 'student' as const,
          route: '/student-profile',
          username: account.username,
          email: account.email,
          studentId: account.linkedStudentId,
          name: identity?.name,
          surname: identity?.surname,
        });
      }

      // The isAdmin flag on the linked directory record grants full administrator access
      // independently of the account's base role (student or manager).
      const linkedStudentForAdmin = resolveLinkedStudentRecord(data, account);
      if (linkedStudentForAdmin?.isAdmin) {
        mergeResolvedRole(results, {
          role: 'administrator' as const,
          route: '/admin-profile',
          username: account.username,
          email: account.email,
          studentId: resolveStudentIdForAccount(data, account) ?? account.linkedStudentId ?? undefined,
          name: identity?.name,
          surname: identity?.surname,
        });
      }
    }

    return results;
  }

  /**
   * The real name and profile picture behind an account, regardless of which role it's currently
   * logged in as — resolved from the directory entry linked to that account, not from
   * username/email parsing. Lets the admin and training-manager views show the same name and
   * picture as the student view for accounts with multiple access roles.
   */
  async resolveAccountIdentity(accountEmail: string): Promise<{
    name: string;
    surname: string;
    profileImageUrl: string | null;
    profileImageDataUrl: string | null;
  } | null> {
    const data = await this.read();
    const normalizedEmail = accountEmail.trim().toLowerCase();
    const account = data.authAccounts.find((entry) => entry.email.toLowerCase() === normalizedEmail);
    if (!account) {
      return null;
    }

    const identity = resolveAccountDisplayNameSync(data, account);
    if (!identity) {
      return null;
    }

    const studentId = resolveStudentIdForAccount(data, account) ?? account.linkedStudentId;
    const student = studentId ? data.students.find((entry) => entry.id === studentId) : undefined;

    return {
      ...identity,
      profileImageUrl: student?.profile?.profileImageUrl ?? null,
      profileImageDataUrl: student?.profile?.profileImageDataUrl ?? null,
    };
  }

  /**
   * Updates only the profile picture on the directory entry linked to this account — used so an
   * admin/training-manager's picture upload is visible from every role, not just the one they
   * uploaded it from. Never touches any other field on the student record.
   */
  async updateAccountProfileImage(
    accountEmail: string,
    image: { profileImageUrl: string | null; profileImageDataUrl: string | null },
  ): Promise<boolean> {
    const data = await this.read();
    const normalizedEmail = accountEmail.trim().toLowerCase();
    const account = data.authAccounts.find((entry) => entry.email.toLowerCase() === normalizedEmail);
    if (!account) {
      return false;
    }

    const studentId = resolveStudentIdForAccount(data, account) ?? account.linkedStudentId;
    if (!studentId) {
      return false;
    }

    const studentIndex = data.students.findIndex((entry) => entry.id === studentId);
    if (studentIndex === -1) {
      return false;
    }

    data.students[studentIndex] = {
      ...data.students[studentIndex],
      profile: {
        ...data.students[studentIndex].profile,
        profileImageUrl: image.profileImageUrl,
        profileImageDataUrl: image.profileImageDataUrl,
      },
    };

    await this.write(data);
    return true;
  }

  /**
   * Gives an administrator or training manager a real, persistent student profile to switch into,
   * instead of the generic fallback session (which had no studentId and silently reused whichever
   * student the server happens to be configured with as its default).
   *
   * Reuses a directory entry that already matches this account's email (e.g. one added via User
   * Management) if one exists; otherwise creates a fresh, empty one. Either way the link is saved
   * on the account so every future switch — and every future login — lands on the same profile.
   */
  async ensureSwitchStudentProfile(accountEmail: string): Promise<{ studentId: string } | null> {
    const data = await this.read();
    const normalizedEmail = accountEmail.trim().toLowerCase();

    if (!normalizedEmail) {
      return null;
    }

    const accountIndex = data.authAccounts.findIndex((entry) => entry.email.toLowerCase() === normalizedEmail);
    if (accountIndex === -1) {
      return null;
    }

    const account = data.authAccounts[accountIndex];
    if (account.role !== 'administrator' && account.role !== 'training-manager') {
      return null;
    }

    if (account.linkedStudentId && data.students.some((student) => student.id === account.linkedStudentId)) {
      return { studentId: account.linkedStudentId };
    }

    // Base role is always 'manager' here — admin access (a legacy 'administrator' authAccounts row,
    // which normalizeData migrates away going forward) is granted via isAdmin, not the base role.
    const isAdminAccount = (account.role as string) === 'administrator';
    const directoryRole: EnrollmentStudentRecord['role'] = 'manager';
    // Only adopt an existing directory entry when exactly one shares this email — an ambiguous
    // (shared) email must never be guessed at, since adopting the wrong one would attach this
    // account's own profile switch to a STRANGER'S student record (and mutate their role/isAdmin
    // flags in the process, per the update below). Falls through to creating a fresh one instead.
    const matchingStudents = data.students.filter((student) => student.email.toLowerCase() === normalizedEmail);
    const existingStudent = matchingStudents.length === 1 ? matchingStudents[0] : undefined;

    let studentId: string;
    if (existingStudent) {
      studentId = existingStudent.id;
      if (existingStudent.role !== directoryRole || (isAdminAccount && !existingStudent.isAdmin)) {
        data.students = data.students.map((student) =>
          student.id === studentId ? { ...student, role: directoryRole, isAdmin: student.isAdmin || isAdminAccount } : student,
        );
      }
    } else {
      const displayName = deriveDisplayNameFromIdentity(account.username, account.email);
      studentId = `own-profile-${accountIndex}-${Date.now().toString(36)}`;
      const enrollment: EnrollmentStudentRecord = {
        id: studentId,
        name: displayName.name,
        surname: displayName.surname,
        group: 'Internal',
        dateEnrolled: new Date().toISOString().slice(0, 10),
        deadlineDate: new Date(Date.now() + 1000 * 60 * 60 * 24 * 365).toISOString().slice(0, 10),
        email: account.email,
        jobTitle: isAdminAccount ? 'Administrator' : 'Training Manager',
        idNumber: '',
        activeStatus: 'Active',
        department: isAdminAccount ? 'Administration' : 'Training Management',
        lineManager: '',
        status: 'Not Yet Started',
        assignedOfferingIds: [],
        role: directoryRole,
        isAdmin: isAdminAccount,
      };
      data.students = [...data.students, createStudentRecordFromEnrollment(enrollment)];
    }

    data.authAccounts[accountIndex] = { ...account, linkedStudentId: studentId };
    syncLinkedAuthAccounts(data);
    await this.write(data);

    return { studentId };
  }

  // licenseLimit counts ALL authAccounts in this company (administrator + training-manager +
  // student combined) — a Super-Admin-set cap on the subscription (see CompanyRecord.subscription
  // in contracts.ts), passed in by the caller (server.ts's route handler, which is the layer that
  // actually knows the company's subscription — LmsDataStore itself has no subscription field, by
  // design; see the multi-tenant retrofit plan). Undefined/omitted means unlimited, so existing
  // callers that don't pass it (there are none left, but future ones) aren't silently capped.
  async upsertManagedUserCredentials(inputs: ManagedUserCredentialInput[], licenseLimit?: number): Promise<ManagedUserCredentialsUpsertResponse> {
    const data = await this.read();
    let created = 0;
    let updated = 0;
    let skippedInvalid = 0;
    let skippedByLicenseLimit = 0;
    let skippedByEmailConflict = 0;

    for (const input of inputs) {
      const studentId = input.studentId.trim();
      const password = input.password.trim();

      if (!studentId || !isStrongPassword(password)) {
        skippedInvalid += 1;
        continue;
      }

      const student = data.students.find((entry) => entry.id === studentId);
      if (!student) {
        skippedInvalid += 1;
        continue;
      }

      const email = student.email.trim().toLowerCase();
      const role = normalizeLoginRole(input.role);
      const credentials = createPasswordCredentials(password);

      // Only ever match an account already linked to THIS student, or one with no link at all
      // (a legacy/unlinked account genuinely available to adopt) — never one already linked to a
      // DIFFERENT student that merely happens to share this student's email. The old plain-OR
      // match (`linkedStudentId === studentId || email === email`) would silently reassign that
      // other student's existing login to this one — two roster rows sharing an email (a data
      // mistake, never validated as unique) meant whichever one issued credentials last "stole"
      // the account, and anyone who logged in with it landed on the wrong student's profile.
      const linkedAccountIndex = data.authAccounts.findIndex((entry) => entry.linkedStudentId === studentId);
      const emailAccountIndex = linkedAccountIndex === -1
        ? data.authAccounts.findIndex((entry) => entry.email.toLowerCase() === email)
        : -1;

      if (emailAccountIndex >= 0 && data.authAccounts[emailAccountIndex].linkedStudentId) {
        skippedByEmailConflict += 1;
        continue;
      }

      const accountIndex = linkedAccountIndex >= 0 ? linkedAccountIndex : emailAccountIndex;

      // Only a genuinely NEW account counts against the license — an existing account being
      // updated (password reset, role change) isn't adding a seat.
      if (accountIndex === -1 && typeof licenseLimit === 'number' && data.authAccounts.length >= licenseLimit) {
        skippedByLicenseLimit += 1;
        continue;
      }

      if (accountIndex >= 0) {
        data.authAccounts[accountIndex] = {
          ...data.authAccounts[accountIndex],
          role,
          route: routeForLoginRole(role),
          email,
          linkedStudentId: studentId,
          passwordHash: credentials.passwordHash,
          passwordSalt: credentials.passwordSalt,
        };
        updated += 1;
      } else {
        data.authAccounts.unshift({
          id: `auth-managed-${studentId}`,
          role,
          username: email,
          email,
          usernameLower: email,
          emailLower: email,
          companyId: this.companyId,
          route: routeForLoginRole(role),
          passwordHash: credentials.passwordHash,
          passwordSalt: credentials.passwordSalt,
          linkedStudentId: studentId,
        });
        created += 1;
      }

      data.students = data.students.map((entry) =>
        entry.id === studentId
          ? {
              ...entry,
              profile: {
                ...entry.profile,
                passwordUpdatedAt: 'Updated just now',
              },
            }
          : entry,
      );
    }

    syncLinkedAuthAccounts(data);
    await this.write(data);
    // skippedByPlan is always 0 here — this repository has no notion of subscription plans (see
    // the licenseLimit comment above); server.ts's route handler fills in the real value for rows
    // it filtered out before ever calling this method.
    return {
      created,
      updated,
      skipped: skippedInvalid + skippedByLicenseLimit + skippedByEmailConflict,
      skippedInvalid,
      skippedByLicenseLimit,
      skippedByPlan: 0,
      skippedByEmailConflict,
    };
  }

  // Creates a bare administrator login with no linked student record — the Super Admin's "create
  // this company's first admin" action (POST /api/platform/companies/:id/admins in
  // super-admin-routes.ts). Distinct from upsertManagedUserCredentials above, which always
  // requires an existing student roster entry to attach credentials to; a brand-new company has
  // no roster yet. Discriminated result (rather than a bare null) so the caller can tell an email
  // collision within this company (email is unique per company, enforced the same way login/
  // password-reset already assume) apart from the license limit already being reached, instead of
  // reporting one ambiguous "could be either" message for both.
  async createAdministratorAccount(input: { email: string; password: string }, licenseLimit?: number): Promise<CreateAdministratorAccountResult> {
    const email = input.email.trim().toLowerCase();
    const password = input.password.trim();

    if (!email || !isStrongPassword(password)) {
      return { status: 'invalid-input' };
    }

    const data = await this.read();

    if (data.authAccounts.some((entry) => entry.emailLower === email || entry.email.toLowerCase() === email)) {
      return { status: 'email-taken' };
    }

    if (typeof licenseLimit === 'number' && data.authAccounts.length >= licenseLimit) {
      return { status: 'license-limit-reached' };
    }

    const credentials = createPasswordCredentials(password);
    const account: AuthAccountRecord = {
      id: `auth-admin-${randomUUID()}`,
      role: 'administrator',
      username: email,
      email,
      usernameLower: email,
      emailLower: email,
      companyId: this.companyId,
      route: '/admin-profile',
      passwordHash: credentials.passwordHash,
      passwordSalt: credentials.passwordSalt,
    };

    data.authAccounts.unshift(account);
    await this.write(data);
    return { status: 'created', account };
  }

  // Super Admin's "view this company's admins" list (GET /api/platform/companies/:id/admins in
  // super-admin-routes.ts) — every accountId createAdministratorAccount has ever created for this
  // company, oldest-created first (unshift above means the array itself is newest-first; reversed
  // here so the list reads in the order they were added).
  async listAdministratorAccounts(): Promise<AdministratorAccountSummary[]> {
    const data = await this.read();
    return data.authAccounts
      .filter((entry) => isAdministratorAccount(data, entry))
      .map((entry) => ({ id: entry.id, email: entry.email, username: entry.username }))
      .reverse();
  }

  // Super Admin support action: set a specific admin account's password directly, no email/token
  // round-trip — the same trust level createAdministratorAccount above already operates at (a
  // Super Admin session, not the account owner's). isAdministratorAccount below (not a bare
  // role === 'administrator' check) so this can't miss an account that's an administrator via the
  // isAdmin flag on its linked student record rather than its own base role — a student/manager
  // promoted to admin through the company's own User Management, not created through this
  // bootstrap route, is still a real administrator and must still be reachable here. Company
  // scoping is already structural, since accountId is only ever looked up within this
  // repository's own company-scoped authAccounts.
  async resetAdministratorPassword(accountId: string, password: string): Promise<ResetAdministratorPasswordResult> {
    const trimmedPassword = password.trim();
    if (!isStrongPassword(trimmedPassword)) {
      return { status: 'invalid-password' };
    }

    const data = await this.read();
    const accountIndex = data.authAccounts.findIndex((entry) => entry.id === accountId && isAdministratorAccount(data, entry));
    if (accountIndex === -1) {
      return { status: 'not-found' };
    }

    const credentials = createPasswordCredentials(trimmedPassword);
    data.authAccounts[accountIndex] = {
      ...data.authAccounts[accountIndex],
      passwordHash: credentials.passwordHash,
      passwordSalt: credentials.passwordSalt,
    };
    await this.write(data);
    return { status: 'reset' };
  }

  // Super Admin support action: the one thing createAdministratorAccount/resetAdministratorPassword
  // above were missing — until now, undoing a mistakenly-added (or no-longer-wanted) administrator
  // meant deleting the WHOLE company, since there was no way to remove just one account. Same
  // isAdministratorAccount-based lookup as listAdministratorAccounts (catches an isAdmin-flagged
  // student/manager too, not just a bare role === 'administrator' row) and the same reasoning for
  // why that matters here: an account promoted to admin through the company's own User Management
  // still needs to be reachable as a removal target. Refuses to remove the company's LAST
  // administrator outright — dropping to zero would leave no one able to manage the company at all
  // until a Super Admin happened to notice and added one back by hand.
  async removeAdministratorAccount(accountId: string): Promise<RemoveAdministratorAccountResult> {
    const data = await this.read();
    const account = data.authAccounts.find((entry) => entry.id === accountId);
    if (!account || !isAdministratorAccount(data, account)) {
      return { status: 'not-found' };
    }

    const administratorCount = data.authAccounts.filter((entry) => isAdministratorAccount(data, entry)).length;
    if (administratorCount <= 1) {
      return { status: 'last-admin' };
    }

    if (account.role === 'administrator') {
      // A bare administrator account exists only to grant admin access — removing it means
      // deleting the login entirely, same as it never having been created.
      data.authAccounts = data.authAccounts.filter((entry) => entry.id !== accountId);
    } else {
      // A student/manager promoted to admin via the isAdmin flag on their linked directory
      // record keeps their own student/manager login — only the promotion itself is revoked.
      const linkedStudent = resolveLinkedStudentRecord(data, account);
      if (linkedStudent) {
        data.students = data.students.map((student) =>
          student.id === linkedStudent.id ? { ...student, isAdmin: false } : student,
        );
      }
    }

    await this.write(data);
    return { status: 'removed' };
  }

  // Called from both login routes in server.ts (password and Microsoft SSO) right after a
  // successful authenticate()/authenticateSso() — feeds the Super Admin Reporting tab's "number
  // of logins" column. Silently no-ops on an unknown accountId rather than throwing, since a
  // failure here must never turn a real, already-successful login into an error response.
  async recordLogin(accountId: string): Promise<void> {
    const data = await this.read();
    const accountIndex = data.authAccounts.findIndex((entry) => entry.id === accountId);
    if (accountIndex === -1) {
      return;
    }

    data.authAccounts[accountIndex] = {
      ...data.authAccounts[accountIndex],
      loginCount: (data.authAccounts[accountIndex].loginCount ?? 0) + 1,
    };
    await this.write(data);
  }

  // Feeds the Super Admin Reporting tab's two engagement columns for this one company. Hours only
  // count a course once it has a durationHours set (see that field's own comment in
  // contracts.ts) — a completed course with none set simply contributes 0, not an error, since
  // most existing courses predate the field.
  async getEngagementSummary(): Promise<CompanyEngagementSummary> {
    const data = await this.read();

    const loginCount = data.authAccounts.reduce((total, account) => total + (account.loginCount ?? 0), 0);

    const durationHoursByOfferingId = new Map(
      data.offerings.map((offering) => [offering.id, offering.durationHours ?? 0] as const),
    );
    let totalTrainingHours = 0;
    for (const student of data.students) {
      for (const course of student.courses) {
        if (course.completed && course.offeringId) {
          totalTrainingHours += durationHoursByOfferingId.get(course.offeringId) ?? 0;
        }
      }
    }

    return { loginCount, totalTrainingHours };
  }

  async createPasswordResetRequest(emailAddress: string) {
    const data = await this.read();
    const email = emailAddress.trim().toLowerCase();
    const account = data.authAccounts.find((entry) => entry.email.toLowerCase() === email);

    if (!account) {
      return null;
    }

    const token = generatePasswordResetToken();
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + passwordResetLifetimeMs);

    data.passwordResetTokens = data.passwordResetTokens
      .filter((entry) => entry.accountId !== account.id || entry.consumedAt)
      .filter((entry) => new Date(entry.expiresAt).getTime() > Date.now());

    data.passwordResetTokens.unshift({
      id: `password-reset-${Date.now()}`,
      accountId: account.id,
      tokenHash: hashPasswordResetToken(token),
      createdAt: issuedAt.toISOString(),
      sentAt: issuedAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      consumedAt: null,
      companyId: this.companyId,
    });

    await this.write(data);

    return {
      token,
      accountEmail: account.email,
      username: account.username,
      expiresAt: expiresAt.toISOString(),
    };
  }

  async getPasswordResetTokenStatus(token: string): Promise<PasswordResetTokenStatus> {
    const match = await this.findActivePasswordResetToken(token);

    if (!match) {
      return { valid: false };
    }

    return {
      valid: true,
      email: match.account.email,
      expiresAt: match.record.expiresAt,
    };
  }

  async resetPassword(token: string, nextPassword: string) {
    const password = nextPassword.trim();
    if (!isStrongPassword(password)) {
      return null;
    }

    const data = await this.read();
    const tokenHash = hashPasswordResetToken(token);
    const nowIso = new Date().toISOString();
    const record = data.passwordResetTokens.find((entry) => entry.tokenHash === tokenHash && !entry.consumedAt && new Date(entry.expiresAt).getTime() > Date.now());

    if (!record) {
      return null;
    }

    const accountIndex = data.authAccounts.findIndex((entry) => entry.id === record.accountId);
    if (accountIndex === -1) {
      return null;
    }

    const credentials = createPasswordCredentials(password);
    data.authAccounts[accountIndex] = {
      ...data.authAccounts[accountIndex],
      passwordHash: credentials.passwordHash,
      passwordSalt: credentials.passwordSalt,
    };

    data.passwordResetTokens = data.passwordResetTokens.map((entry) =>
      entry.id === record.id || (entry.accountId === record.accountId && !entry.consumedAt)
        ? { ...entry, consumedAt: nowIso }
        : entry,
    );

    const next = await this.write(data);
    const account = next.authAccounts[accountIndex];

    return {
      role: account.role,
      route: account.route,
      username: account.username,
      email: account.email,
    };
  }

  async changePassword(input: ChangePasswordInput) {
    const email = input.email.trim().toLowerCase();
    const password = input.password.trim();

    if (!email || !isStrongPassword(password)) {
      return null;
    }

    const data = await this.read();
    const accountIndex = data.authAccounts.findIndex((entry) => entry.email.toLowerCase() === email);
    if (accountIndex === -1) {
      return null;
    }

    const credentials = createPasswordCredentials(password);
    data.authAccounts[accountIndex] = {
      ...data.authAccounts[accountIndex],
      passwordHash: credentials.passwordHash,
      passwordSalt: credentials.passwordSalt,
    };

    const studentIndex = data.students.findIndex((entry) => entry.profile.email.toLowerCase() === email);
    if (studentIndex !== -1) {
      data.students[studentIndex] = {
        ...data.students[studentIndex],
        profile: {
          ...data.students[studentIndex].profile,
          passwordUpdatedAt: 'Updated just now',
        },
      };
    }

    const next = await this.write(data);
    const account = next.authAccounts[accountIndex];
    return {
      role: account.role,
      route: account.route,
      username: account.username,
      email: account.email,
    };
  }

  private async findActivePasswordResetToken(token: string) {
    const data = await this.read();
    const tokenHash = hashPasswordResetToken(token);
    const record = data.passwordResetTokens.find((entry) => entry.tokenHash === tokenHash && !entry.consumedAt && new Date(entry.expiresAt).getTime() > Date.now());

    if (!record) {
      return null;
    }

    const account = data.authAccounts.find((entry) => entry.id === record.accountId);
    if (!account) {
      return null;
    }

    return { record, account };
  }

  async listSuccessionRoles() {
    const data = await this.read();
    return data.successionRoles;
  }

  async getSuccessionRole(roleId: string) {
    const data = await this.read();
    return data.successionRoles.find((role) => role.id === roleId) ?? null;
  }

  // ownerManagerId is the flagging manager's own EnrollmentStudentRecord id — a role only ever
  // exists because that manager picked one of their own team's positions (lineManagerId ===
  // ownerManagerId) and flagged it, so title/department are snapshotted from the incumbent
  // rather than independently supplied.
  async createSuccessionRole(input: SuccessionRoleInput, ownerManagerId: string) {
    const data = await this.read();
    const incumbentStudentId = input.incumbentStudentId.trim();
    const incumbent = data.students.find((student) => student.id === incumbentStudentId);

    if (!incumbent || incumbent.lineManagerId !== ownerManagerId) {
      return null;
    }

    if (data.successionRoles.some((role) => role.incumbentStudentId === incumbentStudentId)) {
      return null;
    }

    const now = this.formatDisplayDate(new Date());
    const role: SuccessionRoleRecord = {
      id: `succession-role-${Date.now()}`,
      title: incumbent.jobTitle,
      department: incumbent.department,
      ownerManagerId,
      incumbentStudentId,
      createdOn: now,
    };

    data.successionRoles.push(role);

    // Flagging someone's position as a critical role notifies them and seeds an IDP entry for
    // their development as the incumbent of a role the business now needs continuity planning
    // for — see createSuccessionIdpEntry/createSuccessionIncumbentNotification above.
    const incumbentIndex = data.students.findIndex((student) => student.id === incumbentStudentId);
    if (incumbentIndex !== -1) {
      const idpYears = data.students[incumbentIndex].idpYears ?? [];
      const currentYearEntries = findIdpYearEntries(idpYears, data.currentIdpYear);
      data.students[incumbentIndex] = {
        ...data.students[incumbentIndex],
        notifications: [createSuccessionIncumbentNotification(role), ...data.students[incumbentIndex].notifications],
        idpYears: withIdpYearEntries(idpYears, data.currentIdpYear, [
          ...currentYearEntries,
          createSuccessionIdpEntry(`Succession: your role (${role.title}) has been flagged as business-critical`, now),
        ]),
      };
    }

    await this.write(data);
    return role;
  }

  async updateSuccessionRole(roleId: string, input: SuccessionRoleUpdateInput) {
    const data = await this.read();
    const roleIndex = data.successionRoles.findIndex((role) => role.id === roleId);
    if (roleIndex === -1) {
      return null;
    }

    const role = data.successionRoles[roleIndex];
    const title = input.title.trim();
    const department = input.department.trim();
    const incumbentStudentId = input.incumbentStudentId.trim();
    if (!title || !department) {
      return null;
    }

    const incumbent = data.students.find((student) => student.id === incumbentStudentId);
    if (!incumbent || incumbent.lineManagerId !== role.ownerManagerId) {
      return null;
    }

    // Someone else's role can't claim this incumbent — but the role's own existing incumbent
    // (i.e. unchanged) is fine.
    if (data.successionRoles.some((entry) => entry.id !== roleId && entry.incumbentStudentId === incumbentStudentId)) {
      return null;
    }

    const updatedRole: SuccessionRoleRecord = { ...role, title, department, incumbentStudentId };
    data.successionRoles[roleIndex] = updatedRole;
    await this.write(data);
    return updatedRole;
  }

  async deleteSuccessionRole(roleId: string) {
    const data = await this.read();
    if (!data.successionRoles.some((role) => role.id === roleId)) {
      return false;
    }

    data.successionRoles = data.successionRoles.filter((role) => role.id !== roleId);
    // Withdraw (rather than silently orphan) any nominations still pointed at the deleted role —
    // keeps SuccessorNominationRecord.roleId always resolvable and preserves audit history
    // instead of leaving a dangling reference behind.
    const now = this.formatDisplayDate(new Date());
    data.successorNominations = data.successorNominations.map((nomination) => (
      nomination.roleId === roleId && nomination.status !== 'Withdrawn'
        ? { ...nomination, status: 'Withdrawn' as const, withdrawnOn: now, updatedOn: now }
        : nomination
    ));

    await this.write(data);
    return true;
  }

  async listSuccessorNominations() {
    const data = await this.read();
    return data.successorNominations;
  }

  async createSuccessorNomination(input: SuccessorNominationCreateInput, nominatedByManagerId: string) {
    const data = await this.read();
    const roleId = input.roleId.trim();
    const successorStudentId = input.successorStudentId.trim();
    const role = data.successionRoles.find((entry) => entry.id === roleId);
    const successor = data.students.find((entry) => entry.id === successorStudentId);

    // The successor must be a real candidate from the same team as the role's incumbent — not
    // the incumbent themselves, and not someone pulled in from outside that manager's team.
    if (!role || !successor || successorStudentId === role.incumbentStudentId || successor.lineManagerId !== role.ownerManagerId) {
      return null;
    }

    const now = this.formatDisplayDate(new Date());
    const nomination: SuccessorNominationRecord = {
      id: `succession-nomination-${Date.now()}`,
      roleId,
      successorStudentId,
      nominatedByManagerId,
      readinessRating: input.readinessRating,
      readinessRationale: input.readinessRationale?.trim() || undefined,
      competencyGaps: [],
      status: 'Draft',
      createdOn: now,
      updatedOn: now,
    };

    data.successorNominations.push(nomination);
    await this.write(data);
    return nomination;
  }

  async updateSuccessorNomination(nominationId: string, input: SuccessorNominationUpdateInput) {
    const data = await this.read();
    const index = data.successorNominations.findIndex((entry) => entry.id === nominationId);
    if (index === -1) {
      return null;
    }

    data.successorNominations[index] = {
      ...data.successorNominations[index],
      readinessRating: input.readinessRating,
      readinessRationale: input.readinessRationale?.trim() || undefined,
      competencyGaps: input.competencyGaps,
      updatedOn: this.formatDisplayDate(new Date()),
    };

    const next = await this.write(data);
    return next.successorNominations.find((entry) => entry.id === nominationId) ?? null;
  }

  // Withdrawing a nomination never deletes it — kept for audit history, same convention as every
  // other status-only transition in this codebase (e.g. reviewExternalTrainingRequest).
  async setSuccessorNominationStatus(nominationId: string, status: SuccessionNominationStatus) {
    const data = await this.read();
    const index = data.successorNominations.findIndex((entry) => entry.id === nominationId);
    if (index === -1) {
      return null;
    }

    const current = data.successorNominations[index];
    if (!LmsRepository.successionStatusTransitions[current.status].includes(status)) {
      return null;
    }

    const now = this.formatDisplayDate(new Date());
    data.successorNominations[index] = {
      ...current,
      status,
      updatedOn: now,
      activatedOn: status === 'Active' ? now : current.activatedOn,
      withdrawnOn: status === 'Withdrawn' ? now : current.withdrawnOn,
    };

    if (status === 'Active') {
      const role = data.successionRoles.find((entry) => entry.id === current.roleId);
      const studentIndex = data.students.findIndex((entry) => entry.id === current.successorStudentId);
      if (role && studentIndex !== -1) {
        const idpYears = data.students[studentIndex].idpYears ?? [];
        const currentYearEntries = findIdpYearEntries(idpYears, data.currentIdpYear);
        data.students[studentIndex] = {
          ...data.students[studentIndex],
          notifications: [createSuccessionNotification(role), ...data.students[studentIndex].notifications],
          idpYears: withIdpYearEntries(idpYears, data.currentIdpYear, [
            ...currentYearEntries,
            createSuccessionIdpEntry(`Succession: earmarked as successor for ${role.title}`, now),
          ]),
        };
      }
    }

    const next = await this.write(data);
    return next.successorNominations.find((entry) => entry.id === nominationId) ?? null;
  }

  // A flat, admin-owned directory — no ownership/relation to any other record (unlike
  // SuccessionRoleRecord above), so unlike that pair these need no incumbent/manager validation
  // or cascading side effects on delete.
  async listTrainingProviders() {
    const data = await this.read();
    return data.trainingProviders;
  }

  async createTrainingProvider(input: TrainingProviderInput) {
    const name = input.name.trim();
    if (!name) {
      return null;
    }

    const data = await this.read();
    const provider: TrainingProviderRecord = {
      id: `training-provider-${Date.now()}`,
      name,
      providerType: input.providerType,
      setaAccreditationNumber: input.setaAccreditationNumber.trim(),
      accreditationStatus: input.accreditationStatus,
      accreditationExpiryDate: input.accreditationExpiryDate.trim(),
      bbbeeLevel: input.bbbeeLevel.trim(),
      primaryContactName: input.primaryContactName.trim(),
      email: input.email.trim(),
      phone: input.phone.trim(),
      address: input.address.trim(),
      website: input.website.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.trainingProviders.push(provider);
    await this.write(data);
    return provider;
  }

  async updateTrainingProvider(providerId: string, input: TrainingProviderInput) {
    const name = input.name.trim();
    if (!name) {
      return null;
    }

    const data = await this.read();
    const providerIndex = data.trainingProviders.findIndex((provider) => provider.id === providerId);
    if (providerIndex === -1) {
      return null;
    }

    const updatedProvider: TrainingProviderRecord = {
      ...data.trainingProviders[providerIndex],
      name,
      providerType: input.providerType,
      setaAccreditationNumber: input.setaAccreditationNumber.trim(),
      accreditationStatus: input.accreditationStatus,
      accreditationExpiryDate: input.accreditationExpiryDate.trim(),
      bbbeeLevel: input.bbbeeLevel.trim(),
      primaryContactName: input.primaryContactName.trim(),
      email: input.email.trim(),
      phone: input.phone.trim(),
      address: input.address.trim(),
      website: input.website.trim(),
    };

    data.trainingProviders[providerIndex] = updatedProvider;
    await this.write(data);
    return updatedProvider;
  }

  async deleteTrainingProvider(providerId: string) {
    const data = await this.read();
    if (!data.trainingProviders.some((provider) => provider.id === providerId)) {
      return false;
    }

    data.trainingProviders = data.trainingProviders.filter((provider) => provider.id !== providerId);
    await this.write(data);
    return true;
  }

  // Scoped per-record CRUD for the Settings > Approval Settings directory — see ManagerStatePatch's
  // own comment in contracts.ts for why this replaced a generic full-array-replace patch field.
  // The email-uniqueness check used to live in server.ts, as its own separate repository.read()
  // before this method's independent read()+write() — two full request/response round trips
  // apart, plenty of time for two concurrent creates for the same email to both pass the check
  // and both persist. Checking against the SAME read this method already does, immediately before
  // its own write(), doesn't make this atomic (no transaction), but it collapses the race window
  // from "two full HTTP round trips" down to the width of this one method — the same discriminated
  // { status } convention createAdministratorAccount above already uses for the equivalent check.
  async createApprovingManager(input: TrainingManagerInput): Promise<SystemTrainingManagerRecord | { status: 'invalid-input' } | { status: 'email-taken' }> {
    const name = input.name.trim();
    const email = input.email.trim();
    if (!name || !email) {
      return { status: 'invalid-input' };
    }

    const data = await this.read();
    const normalizedEmail = email.toLowerCase();
    if (data.trainingManagers.some((manager) => manager.email.trim().toLowerCase() === normalizedEmail)) {
      return { status: 'email-taken' };
    }

    const manager: SystemTrainingManagerRecord = {
      id: `training-manager-${Date.now()}`,
      name,
      role: input.role.trim(),
      team: input.team.trim(),
      email,
    };

    data.trainingManagers.push(manager);
    await this.write(data);
    return manager;
  }

  // Same race-window reasoning as createApprovingManager above.
  async updateApprovingManager(managerId: string, input: TrainingManagerInput): Promise<SystemTrainingManagerRecord | { status: 'invalid-input' } | { status: 'email-taken' } | { status: 'not-found' }> {
    const name = input.name.trim();
    const email = input.email.trim();
    if (!name || !email) {
      return { status: 'invalid-input' };
    }

    const data = await this.read();
    const managerIndex = data.trainingManagers.findIndex((manager) => manager.id === managerId);
    if (managerIndex === -1) {
      return { status: 'not-found' };
    }

    const normalizedEmail = email.toLowerCase();
    if (data.trainingManagers.some((manager) => manager.id !== managerId && manager.email.trim().toLowerCase() === normalizedEmail)) {
      return { status: 'email-taken' };
    }

    const updatedManager: SystemTrainingManagerRecord = {
      ...data.trainingManagers[managerIndex],
      name,
      role: input.role.trim(),
      team: input.team.trim(),
      email,
    };

    data.trainingManagers[managerIndex] = updatedManager;
    await this.write(data);
    return updatedManager;
  }

  async deleteApprovingManager(managerId: string) {
    const data = await this.read();
    if (!data.trainingManagers.some((manager) => manager.id === managerId)) {
      return false;
    }

    data.trainingManagers = data.trainingManagers.filter((manager) => manager.id !== managerId);
    await this.write(data);
    return true;
  }

  // Same shape/reasoning as Training Providers above — a flat, admin-owned directory. providerIds
  // is stored verbatim (a plain array of other records' ids, not user-typed text needing a trim);
  // "linked courses" is deliberately not a field here at all — see TrainingOffering.trainingProgrammeId's
  // own comment for why that link only ever lives on the course side.
  async listTrainingProgrammes() {
    const data = await this.read();
    return data.trainingProgrammes;
  }

  async createTrainingProgramme(input: TrainingProgrammeInput) {
    const name = input.name.trim();
    if (!name) {
      return null;
    }

    const data = await this.read();
    const programme: TrainingProgrammeRecord = {
      id: `training-programme-${Date.now()}`,
      name,
      code: input.code.trim(),
      category: input.category.trim(),
      description: input.description.trim(),
      learningOutcomes: input.learningOutcomes.trim(),
      accredited: input.accredited,
      accreditingBody: input.accreditingBody.trim(),
      unitStandardOrQualificationId: input.unitStandardOrQualificationId.trim(),
      nqfLevel: input.nqfLevel.trim(),
      credits: input.credits,
      cpdPoints: input.cpdPoints,
      prerequisites: input.prerequisites.trim(),
      duration: input.duration.trim(),
      assessmentMethod: input.assessmentMethod.trim(),
      providerIds: input.providerIds.filter((id) => id.trim()),
      status: input.status,
      versionRevisionDate: input.versionRevisionDate.trim(),
      owner: input.owner.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.trainingProgrammes.push(programme);
    await this.write(data);
    return programme;
  }

  async updateTrainingProgramme(programmeId: string, input: TrainingProgrammeInput) {
    const name = input.name.trim();
    if (!name) {
      return null;
    }

    const data = await this.read();
    const programmeIndex = data.trainingProgrammes.findIndex((programme) => programme.id === programmeId);
    if (programmeIndex === -1) {
      return null;
    }

    const updatedProgramme: TrainingProgrammeRecord = {
      ...data.trainingProgrammes[programmeIndex],
      name,
      code: input.code.trim(),
      category: input.category.trim(),
      description: input.description.trim(),
      learningOutcomes: input.learningOutcomes.trim(),
      accredited: input.accredited,
      accreditingBody: input.accreditingBody.trim(),
      unitStandardOrQualificationId: input.unitStandardOrQualificationId.trim(),
      nqfLevel: input.nqfLevel.trim(),
      credits: input.credits,
      cpdPoints: input.cpdPoints,
      prerequisites: input.prerequisites.trim(),
      duration: input.duration.trim(),
      assessmentMethod: input.assessmentMethod.trim(),
      providerIds: input.providerIds.filter((id) => id.trim()),
      status: input.status,
      versionRevisionDate: input.versionRevisionDate.trim(),
      owner: input.owner.trim(),
    };

    data.trainingProgrammes[programmeIndex] = updatedProgramme;
    await this.write(data);
    return updatedProgramme;
  }

  async deleteTrainingProgramme(programmeId: string) {
    const data = await this.read();
    if (!data.trainingProgrammes.some((programme) => programme.id === programmeId)) {
      return false;
    }

    data.trainingProgrammes = data.trainingProgrammes.filter((programme) => programme.id !== programmeId);
    await this.write(data);
    return true;
  }

  // Library Management: a flat, admin-owned catalog spanning three resource types (same shape/
  // reasoning as Training Providers above) plus manual checkout/return records for 'book'-type
  // entries. The catalog and checkout list both ride along in GET /api/bootstrap — no dedicated
  // list routes (see server.ts). normalizeLibraryResourceFields below is the one place that
  // decides which of totalCopies/link actually applies, by type — every write path (create,
  // update) routes through it so the two can never both end up populated or both null.
  private normalizeLibraryResourceFields(input: LibraryResourceInput): { totalCopies: number | null; link: string | null; location: string } | null {
    if (input.type === 'book') {
      const totalCopies = Math.round(input.totalCopies ?? NaN);
      const location = (input.location ?? '').trim();
      if (!Number.isFinite(totalCopies) || totalCopies < 1 || !location) {
        return null;
      }
      return { totalCopies, link: null, location };
    }

    const link = (input.link ?? '').trim();
    if (!link) {
      return null;
    }
    // Only a 'book' has a physical shelf location — see LibraryResourceRecord.location's own comment.
    return { totalCopies: null, link, location: '' };
  }

  // Authority-control links (subjectHeadingIds/authorAuthorityId) are only ever stored as IDs
  // that actually resolve to a record of the right type in this company's own authority register
  // — silently dropping anything else (rather than rejecting the write) so a stale/renamed-away
  // id left over from a since-merged or deleted authority record just quietly stops applying
  // instead of blocking the whole save.
  private normalizeLibraryAuthorityLinks(data: LmsDataStore, input: LibraryResourceInput) {
    const subjectIds = new Set(data.libraryAuthorities.filter((authority) => authority.type === 'subject').map((authority) => authority.id));
    const authorIds = new Set(data.libraryAuthorities.filter((authority) => authority.type === 'author').map((authority) => authority.id));
    return {
      subjectHeadingIds: Array.from(new Set((input.subjectHeadingIds ?? []).filter((id) => subjectIds.has(id)))),
      authorAuthorityId: input.authorAuthorityId && authorIds.has(input.authorAuthorityId) ? input.authorAuthorityId : null,
    };
  }

  // A non-empty barcode has to be unique across this company's catalog — the whole point of
  // "scan to find an item" (see library-barcode-scanner.component.ts) breaks if two records
  // share one. An empty barcode (no scanner tag assigned) is never treated as a conflict.
  private isLibraryBarcodeTaken(data: LmsDataStore, barcode: string, excludeResourceId?: string): boolean {
    if (!barcode) {
      return false;
    }
    return data.libraryResources.some((resource) => resource.id !== excludeResourceId && resource.barcode === barcode);
  }

  async createLibraryResource(input: LibraryResourceInput): Promise<LibraryResourceRecord | null | { status: 'barcode-taken' }> {
    const title = input.title.trim();
    const author = input.author.trim();
    const language = input.language.trim();
    const genre = input.genre.trim();
    const typeFields = this.normalizeLibraryResourceFields(input);
    if (!title || !author || !language || !genre || !typeFields) {
      return null;
    }

    const data = await this.read();
    const barcode = input.barcode.trim();
    if (this.isLibraryBarcodeTaken(data, barcode)) {
      return { status: 'barcode-taken' };
    }

    const authorityLinks = this.normalizeLibraryAuthorityLinks(data, input);
    const resource: LibraryResourceRecord = {
      id: `library-resource-${Date.now()}`,
      type: input.type,
      title,
      author,
      language,
      genre,
      ...typeFields,
      isbn: input.isbn.trim(),
      publisher: input.publisher.trim(),
      publicationYear: Number.isFinite(input.publicationYear) ? Math.round(input.publicationYear as number) : null,
      edition: input.edition.trim(),
      classification: input.classification.trim(),
      barcode,
      contentType: input.contentType.trim(),
      mediaType: input.mediaType.trim(),
      carrierType: input.carrierType.trim(),
      ...authorityLinks,
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.libraryResources.push(resource);
    await this.write(data);
    return resource;
  }

  // Refuses to shrink a book's totalCopies below how many copies are currently checked out —
  // that would make the derived "available copies" (totalCopies minus active checkouts) go
  // negative. Changing a resource's type on an existing record is allowed (e.g. correcting a
  // miscategorized entry) provided it has no active checkouts — see the same guard below.
  async updateLibraryResource(resourceId: string, input: LibraryResourceInput): Promise<LibraryResourceRecord | null | { status: 'copies-below-checked-out' | 'barcode-taken' }> {
    const title = input.title.trim();
    const author = input.author.trim();
    const language = input.language.trim();
    const genre = input.genre.trim();
    const typeFields = this.normalizeLibraryResourceFields(input);
    if (!title || !author || !language || !genre || !typeFields) {
      return null;
    }

    const data = await this.read();
    const resourceIndex = data.libraryResources.findIndex((resource) => resource.id === resourceId);
    if (resourceIndex === -1) {
      return null;
    }

    const activeCheckouts = data.libraryCheckouts.filter((checkout) => checkout.bookId === resourceId && checkout.status === 'checked-out').length;
    if (typeFields.totalCopies !== null && typeFields.totalCopies < activeCheckouts) {
      return { status: 'copies-below-checked-out' };
    }
    if (input.type !== 'book' && activeCheckouts > 0) {
      return { status: 'copies-below-checked-out' };
    }

    const barcode = input.barcode.trim();
    if (this.isLibraryBarcodeTaken(data, barcode, resourceId)) {
      return { status: 'barcode-taken' };
    }

    const updatedResource: LibraryResourceRecord = {
      ...data.libraryResources[resourceIndex],
      type: input.type,
      title,
      author,
      language,
      genre,
      ...typeFields,
      isbn: input.isbn.trim(),
      publisher: input.publisher.trim(),
      publicationYear: Number.isFinite(input.publicationYear) ? Math.round(input.publicationYear as number) : null,
      edition: input.edition.trim(),
      classification: input.classification.trim(),
      barcode,
      contentType: input.contentType.trim(),
      mediaType: input.mediaType.trim(),
      carrierType: input.carrierType.trim(),
      ...this.normalizeLibraryAuthorityLinks(data, input),
    };

    data.libraryResources[resourceIndex] = updatedResource;
    await this.write(data);
    return updatedResource;
  }

  async deleteLibraryResource(resourceId: string): Promise<{ status: 'deleted' | 'not-found' | 'has-active-checkouts' }> {
    const data = await this.read();
    if (!data.libraryResources.some((resource) => resource.id === resourceId)) {
      return { status: 'not-found' };
    }

    if (data.libraryCheckouts.some((checkout) => checkout.bookId === resourceId && checkout.status === 'checked-out')) {
      return { status: 'has-active-checkouts' };
    }

    data.libraryResources = data.libraryResources.filter((resource) => resource.id !== resourceId);
    await this.write(data);
    return { status: 'deleted' };
  }

  // Shared by checkoutLibraryBook and fulfillLibraryHold below — both ultimately just hand one
  // copy of one book to one student, the only difference being whether a pending hold triggered
  // it. Mutates and writes `data` itself (the caller has already read it) so fulfillLibraryHold
  // can fold the hold-status update into the very same write.
  private performLibraryCheckout(data: LmsDataStore, bookId: string, studentId: string, dueDate: string, branchId: string): LibraryCheckoutRecord | { errorCode: 'book-not-found' | 'not-a-book' | 'student-not-found' | 'no-copies-available' | 'branch-not-found' } {
    const book = data.libraryResources.find((entry) => entry.id === bookId);
    if (!book) {
      return { errorCode: 'book-not-found' };
    }
    // Electronic resources/research material have no physical copies to check out — the admin UI
    // never offers this action for them, but the route handler trusts a bare id, so this is the
    // one place that actually enforces it.
    if (book.type !== 'book') {
      return { errorCode: 'not-a-book' };
    }
    if (!data.students.some((student) => student.id === studentId)) {
      return { errorCode: 'student-not-found' };
    }
    if (!data.libraryBranches.some((branch) => branch.id === branchId)) {
      return { errorCode: 'branch-not-found' };
    }

    const activeCheckouts = data.libraryCheckouts.filter((checkout) => checkout.bookId === bookId && checkout.status === 'checked-out').length;
    if (activeCheckouts >= (book.totalCopies ?? 0)) {
      return { errorCode: 'no-copies-available' };
    }

    const checkout: LibraryCheckoutRecord = {
      id: `library-checkout-${Date.now()}`,
      bookId,
      studentId,
      status: 'checked-out',
      branchId,
      checkedOutAt: new Date().toISOString(),
      returnedAt: null,
      returnedBranchId: null,
      dueDate,
      fineAmount: 0,
      fineStatus: 'none',
    };

    data.libraryCheckouts.push(checkout);
    return checkout;
  }

  // Error results use `errorCode`, not `status` — LibraryCheckoutRecord already has its own
  // `status` field ('checked-out' | 'returned'), so a shared `status` key on the error branch
  // would make `'status' in result` true for the success case too.
  async checkoutLibraryBook(bookId: string, studentId: string, dueDate: string, branchId: string): Promise<LibraryCheckoutRecord | { errorCode: 'book-not-found' | 'not-a-book' | 'student-not-found' | 'no-copies-available' | 'branch-not-found' }> {
    const data = await this.read();
    const result = this.performLibraryCheckout(data, bookId, studentId, dueDate, branchId);
    if ('errorCode' in result) {
      return result;
    }

    await this.write(data);
    return result;
  }

  async returnLibraryCheckout(checkoutId: string, returnedBranchId: string): Promise<LibraryCheckoutRecord | { errorCode: 'not-found' | 'already-returned' | 'branch-not-found' }> {
    const data = await this.read();
    const checkoutIndex = data.libraryCheckouts.findIndex((entry) => entry.id === checkoutId);
    if (checkoutIndex === -1) {
      return { errorCode: 'not-found' };
    }
    if (data.libraryCheckouts[checkoutIndex].status === 'returned') {
      return { errorCode: 'already-returned' };
    }
    if (!data.libraryBranches.some((branch) => branch.id === returnedBranchId)) {
      return { errorCode: 'branch-not-found' };
    }

    const updatedCheckout: LibraryCheckoutRecord = {
      ...data.libraryCheckouts[checkoutIndex],
      status: 'returned',
      returnedAt: new Date().toISOString(),
      returnedBranchId,
    };

    data.libraryCheckouts[checkoutIndex] = updatedCheckout;
    await this.write(data);
    return updatedCheckout;
  }

  // Circulation and user services' fines: deliberately manual (see the Library Management
  // System design decision) — this just records whatever amount/status the admin entered, with
  // no automatic calculation from how overdue the checkout is.
  async setLibraryCheckoutFine(checkoutId: string, fineAmount: number, fineStatus: LibraryFineStatus): Promise<LibraryCheckoutRecord | { errorCode: 'not-found' }> {
    const data = await this.read();
    const checkoutIndex = data.libraryCheckouts.findIndex((entry) => entry.id === checkoutId);
    if (checkoutIndex === -1) {
      return { errorCode: 'not-found' };
    }

    const updatedCheckout: LibraryCheckoutRecord = {
      ...data.libraryCheckouts[checkoutIndex],
      fineAmount: Math.max(0, fineAmount),
      fineStatus,
    };

    data.libraryCheckouts[checkoutIndex] = updatedCheckout;
    await this.write(data);
    return updatedCheckout;
  }

  // Admin-triggered only (see the Library Management System design decision) — there's no
  // background job in this app that could notice a due date has passed on its own, so the admin
  // decides when to actually send one. Refuses a notice for anything already returned, but
  // deliberately doesn't require the item to actually be overdue — a courtesy reminder a day or
  // two before the due date is a legitimate admin call too.
  async sendLibraryOverdueNotice(checkoutId: string): Promise<{ status: 'sent' } | { errorCode: 'not-found' | 'already-returned' }> {
    const data = await this.read();
    const checkout = data.libraryCheckouts.find((entry) => entry.id === checkoutId);
    if (!checkout) {
      return { errorCode: 'not-found' };
    }
    if (checkout.status === 'returned') {
      return { errorCode: 'already-returned' };
    }

    const resource = data.libraryResources.find((entry) => entry.id === checkout.bookId);
    const studentIndex = data.students.findIndex((entry) => entry.id === checkout.studentId);
    if (!resource || studentIndex === -1) {
      return { errorCode: 'not-found' };
    }

    data.students[studentIndex] = {
      ...data.students[studentIndex],
      notifications: [createLibraryOverdueNotification(checkout, resource), ...data.students[studentIndex].notifications],
    };
    await this.write(data);
    return { status: 'sent' };
  }

  // Circulation and user services' "holds" (admin-only — see LibraryHoldRecord's own comment).
  async createLibraryHold(bookId: string, studentId: string): Promise<LibraryHoldRecord | { errorCode: 'book-not-found' | 'not-a-book' | 'student-not-found' }> {
    const data = await this.read();
    const book = data.libraryResources.find((entry) => entry.id === bookId);
    if (!book) {
      return { errorCode: 'book-not-found' };
    }
    if (book.type !== 'book') {
      return { errorCode: 'not-a-book' };
    }
    if (!data.students.some((student) => student.id === studentId)) {
      return { errorCode: 'student-not-found' };
    }

    const hold: LibraryHoldRecord = {
      id: `library-hold-${Date.now()}`,
      bookId,
      studentId,
      status: 'pending',
      createdAt: new Date().toISOString(),
      fulfilledAt: null,
      cancelledAt: null,
      checkoutId: null,
    };

    data.libraryHolds.push(hold);
    await this.write(data);
    return hold;
  }

  async cancelLibraryHold(holdId: string): Promise<LibraryHoldRecord | { errorCode: 'not-found' | 'not-pending' }> {
    const data = await this.read();
    const holdIndex = data.libraryHolds.findIndex((entry) => entry.id === holdId);
    if (holdIndex === -1) {
      return { errorCode: 'not-found' };
    }
    if (data.libraryHolds[holdIndex].status !== 'pending') {
      return { errorCode: 'not-pending' };
    }

    const updatedHold: LibraryHoldRecord = {
      ...data.libraryHolds[holdIndex],
      status: 'cancelled',
      cancelledAt: new Date().toISOString(),
    };

    data.libraryHolds[holdIndex] = updatedHold;
    await this.write(data);
    return updatedHold;
  }

  // Converts a pending hold into an actual checkout (reusing performLibraryCheckout's own
  // availability/type/student checks) and notifies the student their hold is ready — one write
  // for both the new checkout and the hold's own status change, so they can't end up
  // inconsistent (a fulfilled hold with no matching checkout, or vice versa) if a write failed
  // partway through.
  async fulfillLibraryHold(holdId: string, dueDate: string, branchId: string): Promise<LibraryHoldRecord | { errorCode: 'not-found' | 'not-pending' | 'book-not-found' | 'not-a-book' | 'student-not-found' | 'no-copies-available' | 'branch-not-found' }> {
    const data = await this.read();
    const holdIndex = data.libraryHolds.findIndex((entry) => entry.id === holdId);
    if (holdIndex === -1) {
      return { errorCode: 'not-found' };
    }
    const hold = data.libraryHolds[holdIndex];
    if (hold.status !== 'pending') {
      return { errorCode: 'not-pending' };
    }

    const checkoutResult = this.performLibraryCheckout(data, hold.bookId, hold.studentId, dueDate, branchId);
    if ('errorCode' in checkoutResult) {
      return checkoutResult;
    }

    const resource = data.libraryResources.find((entry) => entry.id === hold.bookId);
    const studentIndex = data.students.findIndex((entry) => entry.id === hold.studentId);
    if (resource && studentIndex !== -1) {
      data.students[studentIndex] = {
        ...data.students[studentIndex],
        notifications: [createLibraryHoldReadyNotification(hold, resource), ...data.students[studentIndex].notifications],
      };
    }

    const updatedHold: LibraryHoldRecord = {
      ...hold,
      status: 'fulfilled',
      fulfilledAt: new Date().toISOString(),
      checkoutId: checkoutResult.id,
    };
    data.libraryHolds[holdIndex] = updatedHold;

    await this.write(data);
    return updatedHold;
  }

  // Acquisitions: flat, admin-owned directories (same shape/reasoning as Training Providers
  // above) — purely financial/procurement, no student or cross-company complexity at all.
  async createLibrarySupplier(input: LibrarySupplierInput) {
    const name = input.name.trim();
    if (!name) {
      return null;
    }

    const data = await this.read();
    const supplier: LibrarySupplierRecord = {
      id: `library-supplier-${Date.now()}`,
      name,
      contactName: input.contactName.trim(),
      email: input.email.trim(),
      phone: input.phone.trim(),
      notes: input.notes.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.librarySuppliers.push(supplier);
    await this.write(data);
    return supplier;
  }

  async updateLibrarySupplier(supplierId: string, input: LibrarySupplierInput) {
    const name = input.name.trim();
    if (!name) {
      return null;
    }

    const data = await this.read();
    const supplierIndex = data.librarySuppliers.findIndex((supplier) => supplier.id === supplierId);
    if (supplierIndex === -1) {
      return null;
    }

    const updatedSupplier: LibrarySupplierRecord = {
      ...data.librarySuppliers[supplierIndex],
      name,
      contactName: input.contactName.trim(),
      email: input.email.trim(),
      phone: input.phone.trim(),
      notes: input.notes.trim(),
    };

    data.librarySuppliers[supplierIndex] = updatedSupplier;
    await this.write(data);
    return updatedSupplier;
  }

  async deleteLibrarySupplier(supplierId: string): Promise<{ status: 'deleted' | 'not-found' | 'in-use' }> {
    const data = await this.read();
    if (!data.librarySuppliers.some((supplier) => supplier.id === supplierId)) {
      return { status: 'not-found' };
    }
    if (
      data.libraryOrders.some((order) => order.supplierId === supplierId)
      || data.librarySubscriptions.some((subscription) => subscription.supplierId === supplierId)
    ) {
      return { status: 'in-use' };
    }

    data.librarySuppliers = data.librarySuppliers.filter((supplier) => supplier.id !== supplierId);
    await this.write(data);
    return { status: 'deleted' };
  }

  // Authority control register — same flat/ownerless shape as Acquisitions above. variants are
  // de-duplicated and never include the preferred term itself (nothing for a "see from" reference
  // to add once it already *is* the heading). headingType is only meaningful for a 'subject'
  // record (see LibraryAuthorityRecord's own comment) — collapsed to null for an 'author' record
  // regardless of what the caller sent, so the two can never disagree.
  async createLibraryAuthority(input: LibraryAuthorityInput) {
    const preferredTerm = input.preferredTerm.trim();
    if (!preferredTerm) {
      return null;
    }

    const data = await this.read();
    const variants = Array.from(new Set(input.variants.map((variant) => variant.trim()).filter((variant) => variant && variant !== preferredTerm)));
    const authority: LibraryAuthorityRecord = {
      id: `library-authority-${Date.now()}`,
      type: input.type,
      headingType: input.type === 'subject' ? input.headingType : null,
      preferredTerm,
      variants,
      source: input.source,
      sourceUri: input.sourceUri ? input.sourceUri.trim() || null : null,
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.libraryAuthorities.push(authority);
    await this.write(data);
    return authority;
  }

  async updateLibraryAuthority(authorityId: string, input: LibraryAuthorityInput) {
    const preferredTerm = input.preferredTerm.trim();
    if (!preferredTerm) {
      return null;
    }

    const data = await this.read();
    const authorityIndex = data.libraryAuthorities.findIndex((authority) => authority.id === authorityId);
    if (authorityIndex === -1) {
      return null;
    }

    const variants = Array.from(new Set(input.variants.map((variant) => variant.trim()).filter((variant) => variant && variant !== preferredTerm)));
    const updatedAuthority: LibraryAuthorityRecord = {
      ...data.libraryAuthorities[authorityIndex],
      type: input.type,
      headingType: input.type === 'subject' ? input.headingType : null,
      preferredTerm,
      variants,
      source: input.source,
      sourceUri: input.sourceUri ? input.sourceUri.trim() || null : null,
    };

    data.libraryAuthorities[authorityIndex] = updatedAuthority;
    await this.write(data);
    return updatedAuthority;
  }

  async deleteLibraryAuthority(authorityId: string): Promise<{ status: 'deleted' | 'not-found' | 'in-use' }> {
    const data = await this.read();
    if (!data.libraryAuthorities.some((authority) => authority.id === authorityId)) {
      return { status: 'not-found' };
    }
    if (data.libraryResources.some((resource) => resource.authorAuthorityId === authorityId || resource.subjectHeadingIds.includes(authorityId))) {
      return { status: 'in-use' };
    }

    data.libraryAuthorities = data.libraryAuthorities.filter((authority) => authority.id !== authorityId);
    await this.write(data);
    return { status: 'deleted' };
  }

  // Branch registry — same flat/ownerless shape as Authority Control above. Deleting a branch is
  // blocked while anything still points at it (a resource's own location, or a tracked copy's)
  // rather than silently orphaning those references, since unlike an authority link there's no
  // sensible "just stops applying" fallback for "where is this book" once a branch name goes away.
  async createLibraryBranch(input: LibraryBranchInput) {
    const name = input.name.trim();
    if (!name) {
      return null;
    }

    const data = await this.read();
    const branch: LibraryBranchRecord = {
      id: `library-branch-${Date.now()}`,
      name,
      address: input.address.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.libraryBranches.push(branch);
    await this.write(data);
    return branch;
  }

  async updateLibraryBranch(branchId: string, input: LibraryBranchInput) {
    const name = input.name.trim();
    if (!name) {
      return null;
    }

    const data = await this.read();
    const branchIndex = data.libraryBranches.findIndex((branch) => branch.id === branchId);
    if (branchIndex === -1) {
      return null;
    }

    const updatedBranch: LibraryBranchRecord = {
      ...data.libraryBranches[branchIndex],
      name,
      address: input.address.trim(),
    };

    data.libraryBranches[branchIndex] = updatedBranch;
    await this.write(data);
    return updatedBranch;
  }

  async deleteLibraryBranch(branchId: string): Promise<{ status: 'deleted' | 'not-found' | 'in-use' }> {
    const data = await this.read();
    if (!data.libraryBranches.some((branch) => branch.id === branchId)) {
      return { status: 'not-found' };
    }
    const inUse = data.libraryResources.some((resource) => resource.location === branchId)
      || data.libraryItemCopies.some((copy) => copy.location === branchId)
      || data.libraryBranchTransfers.some((transfer) => transfer.status === 'requested' && (transfer.fromBranchId === branchId || transfer.toBranchId === branchId));
    if (inUse) {
      return { status: 'in-use' };
    }

    data.libraryBranches = data.libraryBranches.filter((branch) => branch.id !== branchId);
    await this.write(data);
    return { status: 'deleted' };
  }

  // Branch transfers: moving one specific tracked copy from the branch it's currently at to a
  // different one — see LibraryBranchTransferRecord's own comment on why this never needs a
  // second party's approval the way Branch Loans does. 'requested' is the only status a
  // transfer is ever created with; completeLibraryBranchTransfer/cancelLibraryBranchTransfer are
  // the only two ways out of it, same two-way-door shape as every other status-transition method
  // in this file (e.g. decideLibraryBranchLoanRequest).
  async createLibraryBranchTransfer(input: LibraryBranchTransferInput): Promise<LibraryBranchTransferRecord | { errorCode: 'copy-not-found' | 'branch-not-found' | 'same-branch' | 'transfer-already-pending' }> {
    const data = await this.read();
    const copy = data.libraryItemCopies.find((entry) => entry.id === input.copyId);
    if (!copy) {
      return { errorCode: 'copy-not-found' };
    }
    if (!data.libraryBranches.some((branch) => branch.id === input.toBranchId)) {
      return { errorCode: 'branch-not-found' };
    }
    if (copy.location === input.toBranchId) {
      return { errorCode: 'same-branch' };
    }
    if (data.libraryBranchTransfers.some((transfer) => transfer.copyId === input.copyId && transfer.status === 'requested')) {
      return { errorCode: 'transfer-already-pending' };
    }

    const transfer: LibraryBranchTransferRecord = {
      id: `library-branch-transfer-${Date.now()}`,
      resourceId: copy.resourceId,
      copyId: copy.id,
      fromBranchId: copy.location,
      toBranchId: input.toBranchId,
      status: 'requested',
      notes: input.notes.trim(),
      requestedAt: new Date().toISOString(),
      completedAt: null,
    };

    data.libraryBranchTransfers.push(transfer);
    await this.write(data);
    return transfer;
  }

  async completeLibraryBranchTransfer(transferId: string): Promise<LibraryBranchTransferRecord | { errorCode: 'not-found' | 'invalid-status' }> {
    const data = await this.read();
    const transferIndex = data.libraryBranchTransfers.findIndex((transfer) => transfer.id === transferId);
    if (transferIndex === -1) {
      return { errorCode: 'not-found' };
    }
    const transfer = data.libraryBranchTransfers[transferIndex];
    if (transfer.status !== 'requested') {
      return { errorCode: 'invalid-status' };
    }

    const copyIndex = data.libraryItemCopies.findIndex((copy) => copy.id === transfer.copyId);
    if (copyIndex !== -1) {
      data.libraryItemCopies[copyIndex] = { ...data.libraryItemCopies[copyIndex], location: transfer.toBranchId };
    }

    const updatedTransfer: LibraryBranchTransferRecord = { ...transfer, status: 'completed', completedAt: new Date().toISOString() };
    data.libraryBranchTransfers[transferIndex] = updatedTransfer;
    await this.write(data);
    return updatedTransfer;
  }

  async cancelLibraryBranchTransfer(transferId: string): Promise<LibraryBranchTransferRecord | { errorCode: 'not-found' | 'invalid-status' }> {
    const data = await this.read();
    const transferIndex = data.libraryBranchTransfers.findIndex((transfer) => transfer.id === transferId);
    if (transferIndex === -1) {
      return { errorCode: 'not-found' };
    }
    const transfer = data.libraryBranchTransfers[transferIndex];
    if (transfer.status !== 'requested') {
      return { errorCode: 'invalid-status' };
    }

    const updatedTransfer: LibraryBranchTransferRecord = { ...transfer, status: 'cancelled' };
    data.libraryBranchTransfers[transferIndex] = updatedTransfer;
    await this.write(data);
    return updatedTransfer;
  }

  // Branch loans: one branch borrows a book from another branch's stock on behalf of one of its
  // own students, when a title isn't available where that student actually is — see
  // LibraryBranchLoanRequestRecord's own comment for why this keeps the fuller approve/decline/
  // sent/returned/closed lifecycle rather than Branch Transfer's plain no-approval shape.
  async searchLibraryBranchLoanNetwork(query: string, excludeBranchId: string): Promise<LibraryBranchLoanNetworkSearchResult[]> {
    const data = await this.read();
    const normalizedQuery = query.trim().toLowerCase();
    const availableCopiesByBranch = computeLibraryAvailableCopiesByBranch(data);
    const branchNameById = new Map(data.libraryBranches.map((branch) => [branch.id, branch.name]));

    const results: LibraryBranchLoanNetworkSearchResult[] = [];
    for (const resource of data.libraryResources) {
      if (resource.type !== 'book') {
        continue;
      }
      if (
        normalizedQuery
        && !resource.title.toLowerCase().includes(normalizedQuery)
        && !resource.author.toLowerCase().includes(normalizedQuery)
      ) {
        continue;
      }

      const availabilityByBranch = availableCopiesByBranch[resource.id] ?? {};
      for (const [branchId, availableCopies] of Object.entries(availabilityByBranch)) {
        if (branchId === excludeBranchId) {
          continue;
        }
        results.push({
          lendingBranchId: branchId,
          lendingBranchName: branchNameById.get(branchId) ?? 'Unknown branch',
          resourceId: resource.id,
          title: resource.title,
          author: resource.author,
          language: resource.language,
          availableCopies,
        });
      }
    }

    return results.sort((left, right) => left.title.localeCompare(right.title));
  }

  async createLibraryBranchLoanRequest(
    borrowingBranchId: string,
    borrowingStudentId: string,
    lendingBranchId: string,
    resourceId: string,
  ): Promise<LibraryBranchLoanRequestRecord | { errorCode: 'same-branch' | 'borrowing-branch-not-found' | 'lending-branch-not-found' | 'student-not-found' | 'resource-not-found' | 'no-copies-available' }> {
    if (borrowingBranchId === lendingBranchId) {
      return { errorCode: 'same-branch' };
    }

    const data = await this.read();
    if (!data.libraryBranches.some((branch) => branch.id === borrowingBranchId)) {
      return { errorCode: 'borrowing-branch-not-found' };
    }
    if (!data.libraryBranches.some((branch) => branch.id === lendingBranchId)) {
      return { errorCode: 'lending-branch-not-found' };
    }
    if (!data.students.some((student) => student.id === borrowingStudentId)) {
      return { errorCode: 'student-not-found' };
    }

    const resource = data.libraryResources.find((entry) => entry.id === resourceId);
    if (!resource || resource.type !== 'book') {
      return { errorCode: 'resource-not-found' };
    }

    const availableCopiesByBranch = computeLibraryAvailableCopiesByBranch(data);
    const available = availableCopiesByBranch[resourceId]?.[lendingBranchId] ?? 0;
    if (available <= 0) {
      return { errorCode: 'no-copies-available' };
    }

    const request: LibraryBranchLoanRequestRecord = {
      id: `library-branch-loan-${Date.now()}`,
      status: 'requested',
      borrowingBranchId,
      borrowingStudentId,
      lendingBranchId,
      resourceId,
      title: resource.title,
      author: resource.author,
      language: resource.language,
      requestedAt: new Date().toISOString(),
      decidedAt: null,
      sentAt: null,
      returnedAt: null,
      closedAt: null,
      cancelledAt: null,
      notes: '',
    };

    data.libraryBranchLoanRequests.push(request);
    await this.write(data);
    return request;
  }

  async decideLibraryBranchLoanRequest(requestId: string, decision: 'approved' | 'declined'): Promise<LibraryBranchLoanRequestRecord | { errorCode: 'not-found' | 'invalid-status' | 'no-copies-available' }> {
    const data = await this.read();
    const requestIndex = data.libraryBranchLoanRequests.findIndex((entry) => entry.id === requestId);
    if (requestIndex === -1) {
      return { errorCode: 'not-found' };
    }
    const request = data.libraryBranchLoanRequests[requestIndex];
    if (request.status !== 'requested') {
      return { errorCode: 'invalid-status' };
    }

    if (decision === 'approved') {
      // Re-check availability right before committing — it may have changed since this request
      // was made (e.g. another pending request for the same book/branch got approved first).
      const availableCopiesByBranch = computeLibraryAvailableCopiesByBranch(data);
      const available = availableCopiesByBranch[request.resourceId]?.[request.lendingBranchId] ?? 0;
      if (available <= 0) {
        return { errorCode: 'no-copies-available' };
      }
    }

    const updated: LibraryBranchLoanRequestRecord = { ...request, status: decision, decidedAt: new Date().toISOString() };
    data.libraryBranchLoanRequests[requestIndex] = updated;
    await this.write(data);
    return updated;
  }

  async markLibraryBranchLoanSent(requestId: string): Promise<LibraryBranchLoanRequestRecord | { errorCode: 'not-found' | 'invalid-status' }> {
    const data = await this.read();
    const requestIndex = data.libraryBranchLoanRequests.findIndex((entry) => entry.id === requestId);
    if (requestIndex === -1) {
      return { errorCode: 'not-found' };
    }
    const request = data.libraryBranchLoanRequests[requestIndex];
    if (request.status !== 'approved') {
      return { errorCode: 'invalid-status' };
    }

    const updated: LibraryBranchLoanRequestRecord = { ...request, status: 'sent', sentAt: new Date().toISOString() };
    data.libraryBranchLoanRequests[requestIndex] = updated;
    await this.write(data);
    return updated;
  }

  async markLibraryBranchLoanReturned(requestId: string): Promise<LibraryBranchLoanRequestRecord | { errorCode: 'not-found' | 'invalid-status' }> {
    const data = await this.read();
    const requestIndex = data.libraryBranchLoanRequests.findIndex((entry) => entry.id === requestId);
    if (requestIndex === -1) {
      return { errorCode: 'not-found' };
    }
    const request = data.libraryBranchLoanRequests[requestIndex];
    if (request.status !== 'sent') {
      return { errorCode: 'invalid-status' };
    }

    const updated: LibraryBranchLoanRequestRecord = { ...request, status: 'returned', returnedAt: new Date().toISOString() };
    data.libraryBranchLoanRequests[requestIndex] = updated;
    await this.write(data);
    return updated;
  }

  async closeLibraryBranchLoanRequest(requestId: string): Promise<LibraryBranchLoanRequestRecord | { errorCode: 'not-found' | 'invalid-status' }> {
    const data = await this.read();
    const requestIndex = data.libraryBranchLoanRequests.findIndex((entry) => entry.id === requestId);
    if (requestIndex === -1) {
      return { errorCode: 'not-found' };
    }
    const request = data.libraryBranchLoanRequests[requestIndex];
    if (request.status !== 'returned') {
      return { errorCode: 'invalid-status' };
    }

    const updated: LibraryBranchLoanRequestRecord = { ...request, status: 'closed', closedAt: new Date().toISOString() };
    data.libraryBranchLoanRequests[requestIndex] = updated;
    await this.write(data);
    return updated;
  }

  async cancelLibraryBranchLoanRequest(requestId: string): Promise<LibraryBranchLoanRequestRecord | { errorCode: 'not-found' | 'invalid-status' }> {
    const data = await this.read();
    const requestIndex = data.libraryBranchLoanRequests.findIndex((entry) => entry.id === requestId);
    if (requestIndex === -1) {
      return { errorCode: 'not-found' };
    }
    const request = data.libraryBranchLoanRequests[requestIndex];
    if (request.status !== 'requested' && request.status !== 'approved') {
      return { errorCode: 'invalid-status' };
    }

    const updated: LibraryBranchLoanRequestRecord = { ...request, status: 'cancelled', cancelledAt: new Date().toISOString() };
    data.libraryBranchLoanRequests[requestIndex] = updated;
    await this.write(data);
    return updated;
  }

  async createLibraryBudget(input: LibraryBudgetInput) {
    const label = input.label.trim();
    if (!label || !Number.isFinite(input.allocatedAmount) || input.allocatedAmount < 0) {
      return null;
    }

    const data = await this.read();
    const budget: LibraryBudgetRecord = {
      id: `library-budget-${Date.now()}`,
      label,
      allocatedAmount: input.allocatedAmount,
      notes: input.notes.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.libraryBudgets.push(budget);
    await this.write(data);
    return budget;
  }

  async updateLibraryBudget(budgetId: string, input: LibraryBudgetInput) {
    const label = input.label.trim();
    if (!label || !Number.isFinite(input.allocatedAmount) || input.allocatedAmount < 0) {
      return null;
    }

    const data = await this.read();
    const budgetIndex = data.libraryBudgets.findIndex((budget) => budget.id === budgetId);
    if (budgetIndex === -1) {
      return null;
    }

    const updatedBudget: LibraryBudgetRecord = {
      ...data.libraryBudgets[budgetIndex],
      label,
      allocatedAmount: input.allocatedAmount,
      notes: input.notes.trim(),
    };

    data.libraryBudgets[budgetIndex] = updatedBudget;
    await this.write(data);
    return updatedBudget;
  }

  async deleteLibraryBudget(budgetId: string): Promise<{ status: 'deleted' | 'not-found' | 'in-use' }> {
    const data = await this.read();
    if (!data.libraryBudgets.some((budget) => budget.id === budgetId)) {
      return { status: 'not-found' };
    }
    if (
      data.libraryOrders.some((order) => order.budgetId === budgetId)
      || data.librarySubscriptions.some((subscription) => subscription.budgetId === budgetId)
    ) {
      return { status: 'in-use' };
    }

    data.libraryBudgets = data.libraryBudgets.filter((budget) => budget.id !== budgetId);
    await this.write(data);
    return { status: 'deleted' };
  }

  async createLibraryOrder(input: LibraryOrderInput) {
    const title = input.title.trim();
    const supplierId = input.supplierId.trim();
    const orderedOn = input.orderedOn.trim();
    const quantity = Math.round(input.quantity);
    if (!title || !supplierId || !orderedOn || !Number.isFinite(quantity) || quantity < 1 || !Number.isFinite(input.unitCost) || input.unitCost < 0) {
      return null;
    }

    const data = await this.read();
    if (!data.librarySuppliers.some((supplier) => supplier.id === supplierId)) {
      return null;
    }
    const budgetId = input.budgetId && data.libraryBudgets.some((budget) => budget.id === input.budgetId) ? input.budgetId : null;
    const resourceId = input.resourceId && data.libraryResources.some((resource) => resource.id === input.resourceId && resource.type === 'book') ? input.resourceId : null;

    const order: LibraryOrderRecord = {
      id: `library-order-${Date.now()}`,
      title,
      supplierId,
      budgetId,
      resourceId,
      quantity,
      unitCost: input.unitCost,
      status: input.status,
      orderedOn,
      receivedOn: input.status === 'received' ? new Date().toISOString() : null,
      notes: input.notes.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.libraryOrders.push(order);
    await this.write(data);
    return order;
  }

  async updateLibraryOrder(orderId: string, input: LibraryOrderInput) {
    const title = input.title.trim();
    const supplierId = input.supplierId.trim();
    const orderedOn = input.orderedOn.trim();
    const quantity = Math.round(input.quantity);
    if (!title || !supplierId || !orderedOn || !Number.isFinite(quantity) || quantity < 1 || !Number.isFinite(input.unitCost) || input.unitCost < 0) {
      return null;
    }

    const data = await this.read();
    const orderIndex = data.libraryOrders.findIndex((order) => order.id === orderId);
    if (orderIndex === -1) {
      return null;
    }
    if (!data.librarySuppliers.some((supplier) => supplier.id === supplierId)) {
      return null;
    }
    const budgetId = input.budgetId && data.libraryBudgets.some((budget) => budget.id === input.budgetId) ? input.budgetId : null;
    const resourceId = input.resourceId && data.libraryResources.some((resource) => resource.id === input.resourceId && resource.type === 'book') ? input.resourceId : null;
    const existingOrder = data.libraryOrders[orderIndex];

    const updatedOrder: LibraryOrderRecord = {
      ...existingOrder,
      title,
      supplierId,
      budgetId,
      resourceId,
      quantity,
      unitCost: input.unitCost,
      status: input.status,
      orderedOn,
      receivedOn: input.status === 'received' ? (existingOrder.receivedOn ?? new Date().toISOString()) : null,
      notes: input.notes.trim(),
    };

    data.libraryOrders[orderIndex] = updatedOrder;
    await this.write(data);
    return updatedOrder;
  }

  // Marking an order received is the only path that actually touches the catalog: when it's
  // linked to a resource (see LibraryOrderRecord.resourceId's own comment), this bumps that
  // resource's totalCopies by the order's quantity and creates that many new tracked copies at
  // the chosen branch, since an acquisitions order's whole point is adding lendable stock. An
  // order with no linked resource (not catalogued yet) just flips its own status/receivedOn,
  // exactly as the generic updateLibraryOrder path always did — there's nothing to create copies
  // against yet. A dedicated method rather than folding this into updateLibraryOrder, because
  // refusing to run twice (status must still be 'ordered') is what stops re-receiving an
  // already-received order from double-counting the copies/totalCopies bump.
  async receiveLibraryOrder(orderId: string, branchId: string | null): Promise<LibraryOrderRecord | { errorCode: 'not-found' | 'invalid-status' | 'branch-not-found' }> {
    const data = await this.read();
    const orderIndex = data.libraryOrders.findIndex((order) => order.id === orderId);
    if (orderIndex === -1) {
      return { errorCode: 'not-found' };
    }
    const order = data.libraryOrders[orderIndex];
    if (order.status !== 'ordered') {
      return { errorCode: 'invalid-status' };
    }

    if (order.resourceId) {
      if (!branchId || !data.libraryBranches.some((branch) => branch.id === branchId)) {
        return { errorCode: 'branch-not-found' };
      }

      const resourceIndex = data.libraryResources.findIndex((resource) => resource.id === order.resourceId);
      if (resourceIndex !== -1) {
        const resource = data.libraryResources[resourceIndex];
        data.libraryResources[resourceIndex] = { ...resource, totalCopies: (resource.totalCopies ?? 0) + order.quantity };

        const existingCopyCount = data.libraryItemCopies.filter((copy) => copy.resourceId === order.resourceId).length;
        for (let i = 1; i <= order.quantity; i += 1) {
          data.libraryItemCopies.push({
            id: `library-item-copy-${Date.now()}-${i}`,
            resourceId: order.resourceId,
            copyNumber: String(existingCopyCount + i),
            location: branchId,
            condition: 'good',
            notes: `Received from order "${order.title}".`,
            createdOn: this.formatDisplayDate(new Date()),
          });
        }
      }
    }

    const updatedOrder: LibraryOrderRecord = {
      ...order,
      status: 'received',
      receivedOn: new Date().toISOString(),
    };
    data.libraryOrders[orderIndex] = updatedOrder;

    await this.write(data);
    return updatedOrder;
  }

  async deleteLibraryOrder(orderId: string) {
    const data = await this.read();
    if (!data.libraryOrders.some((order) => order.id === orderId)) {
      return false;
    }

    data.libraryOrders = data.libraryOrders.filter((order) => order.id !== orderId);
    await this.write(data);
    return true;
  }

  async createLibrarySubscription(input: LibrarySubscriptionInput) {
    const title = input.title.trim();
    const renewalPeriod = input.renewalPeriod.trim();
    const startDate = input.startDate.trim();
    const renewalDate = input.renewalDate.trim();
    if (!title || !renewalPeriod || !startDate || !renewalDate || !Number.isFinite(input.cost) || input.cost < 0) {
      return null;
    }

    const data = await this.read();
    const supplierId = input.supplierId && data.librarySuppliers.some((supplier) => supplier.id === input.supplierId) ? input.supplierId : null;
    const budgetId = input.budgetId && data.libraryBudgets.some((budget) => budget.id === input.budgetId) ? input.budgetId : null;

    const subscription: LibrarySubscriptionRecord = {
      id: `library-subscription-${Date.now()}`,
      title,
      supplierId,
      budgetId,
      cost: input.cost,
      renewalPeriod,
      startDate,
      renewalDate,
      status: input.status,
      notes: input.notes.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.librarySubscriptions.push(subscription);
    await this.write(data);
    return subscription;
  }

  async updateLibrarySubscription(subscriptionId: string, input: LibrarySubscriptionInput) {
    const title = input.title.trim();
    const renewalPeriod = input.renewalPeriod.trim();
    const startDate = input.startDate.trim();
    const renewalDate = input.renewalDate.trim();
    if (!title || !renewalPeriod || !startDate || !renewalDate || !Number.isFinite(input.cost) || input.cost < 0) {
      return null;
    }

    const data = await this.read();
    const subscriptionIndex = data.librarySubscriptions.findIndex((subscription) => subscription.id === subscriptionId);
    if (subscriptionIndex === -1) {
      return null;
    }
    const supplierId = input.supplierId && data.librarySuppliers.some((supplier) => supplier.id === input.supplierId) ? input.supplierId : null;
    const budgetId = input.budgetId && data.libraryBudgets.some((budget) => budget.id === input.budgetId) ? input.budgetId : null;

    const updatedSubscription: LibrarySubscriptionRecord = {
      ...data.librarySubscriptions[subscriptionIndex],
      title,
      supplierId,
      budgetId,
      cost: input.cost,
      renewalPeriod,
      startDate,
      renewalDate,
      status: input.status,
      notes: input.notes.trim(),
    };

    data.librarySubscriptions[subscriptionIndex] = updatedSubscription;
    await this.write(data);
    return updatedSubscription;
  }

  async deleteLibrarySubscription(subscriptionId: string) {
    const data = await this.read();
    if (!data.librarySubscriptions.some((subscription) => subscription.id === subscriptionId)) {
      return false;
    }

    data.librarySubscriptions = data.librarySubscriptions.filter((subscription) => subscription.id !== subscriptionId);
    await this.write(data);
    return true;
  }

  async createLegalDeposit(input: LegalDepositInput) {
    const title = input.title.trim();
    const publisherName = input.publisherName.trim();
    const dueDate = input.dueDate.trim();
    const expectedCopies = Math.round(input.expectedCopies);
    if (!title || !publisherName || !dueDate || !Number.isFinite(expectedCopies) || expectedCopies < 1) {
      return null;
    }

    const data = await this.read();
    const linkedResourceId = input.linkedResourceId && data.libraryResources.some((resource) => resource.id === input.linkedResourceId) ? input.linkedResourceId : null;

    const deposit: LegalDepositRecord = {
      id: `legal-deposit-${Date.now()}`,
      title,
      publisherName,
      expectedCopies,
      dueDate,
      status: input.status,
      receivedOn: input.status === 'received' ? new Date().toISOString() : null,
      linkedResourceId,
      notes: input.notes.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.legalDeposits.push(deposit);
    await this.write(data);
    return deposit;
  }

  async updateLegalDeposit(depositId: string, input: LegalDepositInput) {
    const title = input.title.trim();
    const publisherName = input.publisherName.trim();
    const dueDate = input.dueDate.trim();
    const expectedCopies = Math.round(input.expectedCopies);
    if (!title || !publisherName || !dueDate || !Number.isFinite(expectedCopies) || expectedCopies < 1) {
      return null;
    }

    const data = await this.read();
    const depositIndex = data.legalDeposits.findIndex((deposit) => deposit.id === depositId);
    if (depositIndex === -1) {
      return null;
    }
    const linkedResourceId = input.linkedResourceId && data.libraryResources.some((resource) => resource.id === input.linkedResourceId) ? input.linkedResourceId : null;
    const existingDeposit = data.legalDeposits[depositIndex];

    const updatedDeposit: LegalDepositRecord = {
      ...existingDeposit,
      title,
      publisherName,
      expectedCopies,
      dueDate,
      status: input.status,
      receivedOn: input.status === 'received' ? (existingDeposit.receivedOn ?? new Date().toISOString()) : null,
      linkedResourceId,
      notes: input.notes.trim(),
    };

    data.legalDeposits[depositIndex] = updatedDeposit;
    await this.write(data);
    return updatedDeposit;
  }

  async deleteLegalDeposit(depositId: string) {
    const data = await this.read();
    if (!data.legalDeposits.some((deposit) => deposit.id === depositId)) {
      return false;
    }

    data.legalDeposits = data.legalDeposits.filter((deposit) => deposit.id !== depositId);
    await this.write(data);
    return true;
  }

  async createLibrarySerial(input: LibrarySerialInput) {
    const title = input.title.trim();
    const publisherName = input.publisherName.trim();
    const frequency = input.frequency.trim();
    if (!title || !publisherName || !frequency) {
      return null;
    }

    const data = await this.read();
    const serial: LibrarySerialRecord = {
      id: `library-serial-${Date.now()}`,
      title,
      publisherName,
      issn: input.issn.trim(),
      frequency,
      notes: input.notes.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.librarySerials.push(serial);
    await this.write(data);
    return serial;
  }

  async updateLibrarySerial(serialId: string, input: LibrarySerialInput) {
    const title = input.title.trim();
    const publisherName = input.publisherName.trim();
    const frequency = input.frequency.trim();
    if (!title || !publisherName || !frequency) {
      return null;
    }

    const data = await this.read();
    const serialIndex = data.librarySerials.findIndex((serial) => serial.id === serialId);
    if (serialIndex === -1) {
      return null;
    }

    const updatedSerial: LibrarySerialRecord = {
      ...data.librarySerials[serialIndex],
      title,
      publisherName,
      issn: input.issn.trim(),
      frequency,
      notes: input.notes.trim(),
    };

    data.librarySerials[serialIndex] = updatedSerial;
    await this.write(data);
    return updatedSerial;
  }

  async deleteLibrarySerial(serialId: string): Promise<{ status: 'deleted' | 'not-found' | 'in-use' }> {
    const data = await this.read();
    if (!data.librarySerials.some((serial) => serial.id === serialId)) {
      return { status: 'not-found' };
    }
    if (data.librarySerialIssues.some((issue) => issue.serialId === serialId)) {
      return { status: 'in-use' };
    }

    data.librarySerials = data.librarySerials.filter((serial) => serial.id !== serialId);
    await this.write(data);
    return { status: 'deleted' };
  }

  async createLibrarySerialIssue(input: LibrarySerialIssueInput) {
    const serialId = input.serialId.trim();
    const issueLabel = input.issueLabel.trim();
    const expectedDate = input.expectedDate.trim();
    if (!serialId || !issueLabel || !expectedDate) {
      return null;
    }

    const data = await this.read();
    if (!data.librarySerials.some((serial) => serial.id === serialId)) {
      return null;
    }

    const issue: LibrarySerialIssueRecord = {
      id: `library-serial-issue-${Date.now()}`,
      serialId,
      issueLabel,
      expectedDate,
      status: input.status,
      receivedDate: input.status === 'received' ? new Date().toISOString() : null,
      notes: input.notes.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.librarySerialIssues.push(issue);
    await this.write(data);
    return issue;
  }

  async updateLibrarySerialIssue(issueId: string, input: LibrarySerialIssueInput) {
    const serialId = input.serialId.trim();
    const issueLabel = input.issueLabel.trim();
    const expectedDate = input.expectedDate.trim();
    if (!serialId || !issueLabel || !expectedDate) {
      return null;
    }

    const data = await this.read();
    const issueIndex = data.librarySerialIssues.findIndex((issue) => issue.id === issueId);
    if (issueIndex === -1) {
      return null;
    }
    if (!data.librarySerials.some((serial) => serial.id === serialId)) {
      return null;
    }
    const existingIssue = data.librarySerialIssues[issueIndex];

    const updatedIssue: LibrarySerialIssueRecord = {
      ...existingIssue,
      serialId,
      issueLabel,
      expectedDate,
      status: input.status,
      receivedDate: input.status === 'received' ? (existingIssue.receivedDate ?? new Date().toISOString()) : null,
      notes: input.notes.trim(),
    };

    data.librarySerialIssues[issueIndex] = updatedIssue;
    await this.write(data);
    return updatedIssue;
  }

  async deleteLibrarySerialIssue(issueId: string) {
    const data = await this.read();
    if (!data.librarySerialIssues.some((issue) => issue.id === issueId)) {
      return false;
    }

    data.librarySerialIssues = data.librarySerialIssues.filter((issue) => issue.id !== issueId);
    await this.write(data);
    return true;
  }

  async createLibraryItemCopy(input: LibraryItemCopyInput) {
    const resourceId = input.resourceId.trim();
    const copyNumber = input.copyNumber.trim();
    if (!resourceId || !copyNumber) {
      return null;
    }

    const data = await this.read();
    const resource = data.libraryResources.find((entry) => entry.id === resourceId);
    if (!resource || resource.type !== 'book') {
      return null;
    }

    const copy: LibraryItemCopyRecord = {
      id: `library-item-copy-${Date.now()}`,
      resourceId,
      copyNumber,
      location: input.location.trim(),
      condition: input.condition,
      notes: input.notes.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.libraryItemCopies.push(copy);
    await this.write(data);
    return copy;
  }

  async updateLibraryItemCopy(copyId: string, input: LibraryItemCopyInput) {
    const resourceId = input.resourceId.trim();
    const copyNumber = input.copyNumber.trim();
    if (!resourceId || !copyNumber) {
      return null;
    }

    const data = await this.read();
    const copyIndex = data.libraryItemCopies.findIndex((copy) => copy.id === copyId);
    if (copyIndex === -1) {
      return null;
    }
    const resource = data.libraryResources.find((entry) => entry.id === resourceId);
    if (!resource || resource.type !== 'book') {
      return null;
    }

    const updatedCopy: LibraryItemCopyRecord = {
      ...data.libraryItemCopies[copyIndex],
      resourceId,
      copyNumber,
      location: input.location.trim(),
      condition: input.condition,
      notes: input.notes.trim(),
    };

    data.libraryItemCopies[copyIndex] = updatedCopy;
    await this.write(data);
    return updatedCopy;
  }

  async deleteLibraryItemCopy(copyId: string) {
    const data = await this.read();
    if (!data.libraryItemCopies.some((copy) => copy.id === copyId)) {
      return false;
    }

    data.libraryItemCopies = data.libraryItemCopies.filter((copy) => copy.id !== copyId);
    await this.write(data);
    return true;
  }

  async createLibraryStockTake(input: LibraryStockTakeInput) {
    const label = input.label.trim();
    if (!label) {
      return null;
    }

    const data = await this.read();
    const stockTake: LibraryStockTakeRecord = {
      id: `library-stock-take-${Date.now()}`,
      label,
      startedOn: new Date().toISOString(),
      completedOn: null,
      status: 'in-progress',
      notes: input.notes.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.libraryStockTakes.push(stockTake);

    // Snapshot every currently-active (non-disposed) copy into a pending entry — see
    // LibraryStockTakeRecord's own comment on why a stock take always covers the whole
    // collection rather than some scoped subset.
    const entries: LibraryStockTakeEntryRecord[] = [];
    for (const copy of data.libraryItemCopies) {
      if (copy.condition !== 'disposed') {
        const entry: LibraryStockTakeEntryRecord = {
          id: `library-stock-take-entry-${Date.now()}-${copy.id}`,
          stockTakeId: stockTake.id,
          copyId: copy.id,
          result: 'pending',
          checkedOn: null,
        };
        entries.push(entry);
        data.libraryStockTakeEntries.push(entry);
      }
    }

    await this.write(data);
    return { stockTake, entries };
  }

  async completeLibraryStockTake(stockTakeId: string): Promise<{ status: 'completed' | 'not-found' | 'already-completed' | 'pending-entries' }> {
    const data = await this.read();
    const stockTakeIndex = data.libraryStockTakes.findIndex((entry) => entry.id === stockTakeId);
    if (stockTakeIndex === -1) {
      return { status: 'not-found' };
    }
    const stockTake = data.libraryStockTakes[stockTakeIndex];
    if (stockTake.status === 'completed') {
      return { status: 'already-completed' };
    }
    const hasPendingEntries = data.libraryStockTakeEntries.some((entry) => entry.stockTakeId === stockTakeId && entry.result === 'pending');
    if (hasPendingEntries) {
      return { status: 'pending-entries' };
    }

    data.libraryStockTakes[stockTakeIndex] = {
      ...stockTake,
      status: 'completed',
      completedOn: new Date().toISOString(),
    };
    await this.write(data);
    return { status: 'completed' };
  }

  async deleteLibraryStockTake(stockTakeId: string) {
    const data = await this.read();
    if (!data.libraryStockTakes.some((entry) => entry.id === stockTakeId)) {
      return false;
    }

    data.libraryStockTakes = data.libraryStockTakes.filter((entry) => entry.id !== stockTakeId);
    data.libraryStockTakeEntries = data.libraryStockTakeEntries.filter((entry) => entry.stockTakeId !== stockTakeId);
    await this.write(data);
    return true;
  }

  async updateLibraryStockTakeEntryResult(entryId: string, result: LibraryStockTakeEntryResult): Promise<
    | { status: 'not-found' }
    | { status: 'stock-take-closed' }
    | { status: 'updated'; entry: LibraryStockTakeEntryRecord; updatedCopy: LibraryItemCopyRecord | null }
  > {
    const data = await this.read();
    const entryIndex = data.libraryStockTakeEntries.findIndex((entry) => entry.id === entryId);
    if (entryIndex === -1) {
      return { status: 'not-found' };
    }
    const entry = data.libraryStockTakeEntries[entryIndex];
    const stockTake = data.libraryStockTakes.find((candidate) => candidate.id === entry.stockTakeId);
    if (!stockTake || stockTake.status === 'completed') {
      return { status: 'stock-take-closed' };
    }

    const updatedEntry: LibraryStockTakeEntryRecord = {
      ...entry,
      result,
      checkedOn: result === 'pending' ? null : new Date().toISOString(),
    };
    data.libraryStockTakeEntries[entryIndex] = updatedEntry;

    // The actual point of a stock take: surface lost items, and let a later stock take walk a
    // "lost" copy back to 'good' if it turns up again. Never touches a 'disposed' copy either
    // way (see LibraryStockTakeEntryRecord's own comment).
    let updatedCopy: LibraryItemCopyRecord | null = null;
    const copyIndex = data.libraryItemCopies.findIndex((copy) => copy.id === entry.copyId);
    if (copyIndex !== -1) {
      const copy = data.libraryItemCopies[copyIndex];
      if (result === 'not-found' && copy.condition !== 'disposed') {
        updatedCopy = { ...copy, condition: 'lost' };
        data.libraryItemCopies[copyIndex] = updatedCopy;
      } else if (result === 'found' && copy.condition === 'lost') {
        updatedCopy = { ...copy, condition: 'good' };
        data.libraryItemCopies[copyIndex] = updatedCopy;
      }
    }

    await this.write(data);
    return { status: 'updated', entry: updatedEntry, updatedCopy };
  }

  async createLibraryDigitalRepositoryItem(input: LibraryDigitalRepositoryItemInput) {
    const title = input.title.trim();
    const fileName = input.fileName.trim();
    const fileUrl = input.fileUrl.trim();
    const filePath = input.filePath.trim();
    if (!title || !fileName || !fileUrl || !filePath) {
      return null;
    }

    const data = await this.read();
    const item: LibraryDigitalRepositoryItemRecord = {
      id: `library-digital-item-${Date.now()}`,
      title,
      description: input.description.trim(),
      fileName,
      fileUrl,
      filePath,
      fileType: input.fileType.trim(),
      uploadedOn: this.formatDisplayDate(new Date()),
    };

    data.libraryDigitalRepositoryItems.push(item);
    await this.write(data);
    return item;
  }

  async updateLibraryDigitalRepositoryItem(itemId: string, input: LibraryDigitalRepositoryItemInput) {
    const title = input.title.trim();
    const fileName = input.fileName.trim();
    const fileUrl = input.fileUrl.trim();
    const filePath = input.filePath.trim();
    if (!title || !fileName || !fileUrl || !filePath) {
      return null;
    }

    const data = await this.read();
    const itemIndex = data.libraryDigitalRepositoryItems.findIndex((entry) => entry.id === itemId);
    if (itemIndex === -1) {
      return null;
    }

    const updatedItem: LibraryDigitalRepositoryItemRecord = {
      ...data.libraryDigitalRepositoryItems[itemIndex],
      title,
      description: input.description.trim(),
      fileName,
      fileUrl,
      filePath,
      fileType: input.fileType.trim(),
    };

    data.libraryDigitalRepositoryItems[itemIndex] = updatedItem;
    await this.write(data);
    return updatedItem;
  }

  // Metadata only — the underlying Storage object is left in place, same convention as
  // removeCompanyDocument in platform-repository.ts.
  async deleteLibraryDigitalRepositoryItem(itemId: string) {
    const data = await this.read();
    if (!data.libraryDigitalRepositoryItems.some((entry) => entry.id === itemId)) {
      return false;
    }

    data.libraryDigitalRepositoryItems = data.libraryDigitalRepositoryItems.filter((entry) => entry.id !== itemId);
    await this.write(data);
    return true;
  }

  async createLibraryAnnouncement(input: LibraryAnnouncementInput) {
    const title = input.title.trim();
    const message = input.message.trim();
    if (!title || !message) {
      return null;
    }

    const data = await this.read();
    const announcement: LibraryAnnouncementRecord = {
      id: `library-announcement-${Date.now()}`,
      title,
      message,
      linkUrl: input.linkUrl.trim(),
      attachmentFileName: input.attachmentFileName.trim(),
      attachmentFileUrl: input.attachmentFileUrl.trim(),
      attachmentFilePath: input.attachmentFilePath.trim(),
      attachmentFileType: input.attachmentFileType.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.libraryAnnouncements.push(announcement);
    await this.write(data);
    return announcement;
  }

  async updateLibraryAnnouncement(announcementId: string, input: LibraryAnnouncementInput) {
    const title = input.title.trim();
    const message = input.message.trim();
    if (!title || !message) {
      return null;
    }

    const data = await this.read();
    const index = data.libraryAnnouncements.findIndex((entry) => entry.id === announcementId);
    if (index === -1) {
      return null;
    }

    const updated: LibraryAnnouncementRecord = {
      ...data.libraryAnnouncements[index],
      title,
      message,
      linkUrl: input.linkUrl.trim(),
      attachmentFileName: input.attachmentFileName.trim(),
      attachmentFileUrl: input.attachmentFileUrl.trim(),
      attachmentFilePath: input.attachmentFilePath.trim(),
      attachmentFileType: input.attachmentFileType.trim(),
    };
    data.libraryAnnouncements[index] = updated;
    await this.write(data);
    return updated;
  }

  async deleteLibraryAnnouncement(announcementId: string) {
    const data = await this.read();
    if (!data.libraryAnnouncements.some((entry) => entry.id === announcementId)) {
      return false;
    }

    data.libraryAnnouncements = data.libraryAnnouncements.filter((entry) => entry.id !== announcementId);
    await this.write(data);
    return true;
  }

  async createLibraryCalendarEvent(input: LibraryCalendarEventInput) {
    const title = input.title.trim();
    const date = input.date.trim();
    if (!title || !date) {
      return null;
    }

    const data = await this.read();
    const event: LibraryCalendarEventRecord = {
      id: `library-calendar-event-${Date.now()}`,
      title,
      date,
      description: input.description.trim(),
      createdOn: this.formatDisplayDate(new Date()),
    };

    data.libraryCalendarEvents.push(event);
    await this.write(data);
    return event;
  }

  async updateLibraryCalendarEvent(eventId: string, input: LibraryCalendarEventInput) {
    const title = input.title.trim();
    const date = input.date.trim();
    if (!title || !date) {
      return null;
    }

    const data = await this.read();
    const index = data.libraryCalendarEvents.findIndex((entry) => entry.id === eventId);
    if (index === -1) {
      return null;
    }

    const updated: LibraryCalendarEventRecord = {
      ...data.libraryCalendarEvents[index],
      title,
      date,
      description: input.description.trim(),
    };
    data.libraryCalendarEvents[index] = updated;
    await this.write(data);
    return updated;
  }

  async deleteLibraryCalendarEvent(eventId: string) {
    const data = await this.read();
    if (!data.libraryCalendarEvents.some((entry) => entry.id === eventId)) {
      return false;
    }

    data.libraryCalendarEvents = data.libraryCalendarEvents.filter((entry) => entry.id !== eventId);
    await this.write(data);
    return true;
  }

  async createLibraryHelpTicket(studentId: string, studentName: string, input: LibraryHelpTicketInput) {
    const body = input.body.trim();
    if (!body) {
      return null;
    }

    const data = await this.read();
    const ticket: LibraryHelpTicketRecord = {
      id: `library-help-ticket-${Date.now()}`,
      studentId,
      studentName,
      subject: input.subject.trim() || 'Library help request',
      preview: body,
      body,
      time: 'Just now',
      unread: true,
      status: 'open',
      replies: [],
    };

    data.libraryHelpTickets.push(ticket);
    await this.write(data);
    return ticket;
  }

  // authorType decides both the sender label and the unread/status effect: a student message
  // always needs staff attention (unread: true, reopens a resolved ticket), a staff reply means
  // it's been addressed (unread: false).
  async addLibraryHelpReply(ticketId: string, reply: { sender: string; body: string; authorType: 'student' | 'contact' }) {
    const body = reply.body.trim();
    if (!body) {
      return null;
    }

    const data = await this.read();
    const ticketIndex = data.libraryHelpTickets.findIndex((entry) => entry.id === ticketId);
    if (ticketIndex === -1) {
      return null;
    }

    const ticket = data.libraryHelpTickets[ticketIndex];
    const updatedTicket: LibraryHelpTicketRecord = {
      ...ticket,
      unread: reply.authorType === 'student',
      status: reply.authorType === 'student' ? 'open' : ticket.status,
      replies: [
        ...ticket.replies,
        {
          id: `library-help-reply-${Date.now()}`,
          sender: reply.sender,
          body,
          time: 'Just now',
          authorType: reply.authorType,
        },
      ],
    };

    data.libraryHelpTickets[ticketIndex] = updatedTicket;
    await this.write(data);
    return updatedTicket;
  }

  async setLibraryHelpTicketStatus(ticketId: string, status: 'open' | 'resolved') {
    const data = await this.read();
    const ticketIndex = data.libraryHelpTickets.findIndex((entry) => entry.id === ticketId);
    if (ticketIndex === -1) {
      return null;
    }

    const updatedTicket: LibraryHelpTicketRecord = {
      ...data.libraryHelpTickets[ticketIndex],
      status,
      unread: false,
    };
    data.libraryHelpTickets[ticketIndex] = updatedTicket;
    await this.write(data);
    return updatedTicket;
  }

  protected formatDisplayDate(date: Date) {
    return new Intl.DateTimeFormat('en-ZA', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(date);
  }
}

// Firestore write-serialization queues, one per company, keyed by companyId. This used to be a
// single instance field back when FirestoreLmsRepository itself was a per-process singleton; now
// that a fresh instance is constructed per request (see createLmsRepository), the queue has to
// live outside any one instance so two requests for the SAME company landing on the same warm
// Cloud Function instance still serialize against each other the same way they always have (see
// the comment on write() below for why that serialization is load-bearing).
const firestoreWriteQueues = new Map<string, Promise<void>>();

class FirestoreLmsRepository extends LmsRepository {
  private readonly firestore: Firestore;
  private static readonly companiesCollectionId = 'companies';

  constructor(companyId: string) {
    if (!companyId) {
      throw new Error('FirestoreLmsRepository requires a companyId.');
    }
    super(companyId);
    const app = getApps().length > 0 ? getApp() : initializeApp();
    this.firestore = getFirestore(app);
  }

  private get storeDocument() {
    return this.firestore.collection(FirestoreLmsRepository.companiesCollectionId).doc(this.companyId);
  }

  // See the comment on firestoreWriteQueues above — this company's slot in that shared map is
  // this instance's write-serialization queue, since the queue itself has to outlive any one
  // per-request repository instance.
  private getWriteQueue(): Promise<void> {
    return firestoreWriteQueues.get(this.companyId) ?? Promise.resolve();
  }

  private setWriteQueue(next: Promise<void>): void {
    firestoreWriteQueues.set(this.companyId, next);
  }

  private collection<Name extends FirestoreCollectionName>(collectionName: Name) {
    return this.storeDocument.collection(collectionName);
  }

  private sanitizeForFirestore<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
  }

  private async readCollection<Name extends FirestoreCollectionName>(collectionName: Name): Promise<FirestoreCollectionRecord<Name>[]> {
    const snapshot = await this.collection(collectionName).get();
    return snapshot.docs.map((documentSnapshot) => documentSnapshot.data() as FirestoreCollectionRecord<Name>);
  }

  private async queueCollectionSync<Name extends FirestoreCollectionName>(
    batchOperations: FirestoreBatchOperation[],
    collectionName: Name,
    nextItems: FirestoreCollectionRecord<Name>[],
  ) {
    const collectionRef = this.collection(collectionName);
    const existingDocuments = await collectionRef.listDocuments();
    const nextIds = new Set(nextItems.map((item) => item.id));

    for (const item of nextItems) {
      const nextValue = this.sanitizeForFirestore(item);
      batchOperations.push((batch) => {
        batch.set(collectionRef.doc(item.id), nextValue);
      });
    }

    for (const document of existingDocuments) {
      if (nextIds.has(document.id)) {
        continue;
      }

      batchOperations.push((batch) => {
        batch.delete(document);
      });
    }
  }

  private async commitBatchOperations(batchOperations: FirestoreBatchOperation[]) {
    if (batchOperations.length === 0) {
      return;
    }

    for (let index = 0; index < batchOperations.length; index += 450) {
      const batch = this.firestore.batch();
      for (const operation of batchOperations.slice(index, index + 450)) {
        operation(batch);
      }
      await batch.commit();
    }
  }

  override async read(): Promise<LmsDataStore> {
    const [
      storeSnapshot,
      offerings,
      students,
      trainingManagers,
      managerMessages,
      mentorshipAssignments,
      assignmentSubmissions,
      mentorshipSubmissions,
      quizSubmissions,
      surveySubmissions,
      externalTrainingRequests,
      authAccounts,
      passwordResetTokens,
      successionRoles,
      successorNominations,
      trainingProviders,
      trainingProgrammes,
      libraryResources,
      libraryCheckouts,
      libraryHolds,
      librarySuppliers,
      libraryBudgets,
      libraryOrders,
      librarySubscriptions,
      legalDeposits,
      librarySerials,
      librarySerialIssues,
      libraryItemCopies,
      libraryStockTakes,
      libraryStockTakeEntries,
      libraryDigitalRepositoryItems,
      libraryAnnouncements,
      libraryCalendarEvents,
      libraryHelpTickets,
      libraryAuthorities,
      libraryBranches,
      libraryBranchTransfers,
      libraryBranchLoanRequests,
      auditLogs,
    ] = await Promise.all([
      this.storeDocument.get(),
      this.readCollection('offerings'),
      this.readCollection('students'),
      this.readCollection('trainingManagers'),
      this.readCollection('managerMessages'),
      this.readCollection('mentorshipAssignments'),
      this.readCollection('assignmentSubmissions'),
      this.readCollection('mentorshipSubmissions'),
      this.readCollection('quizSubmissions'),
      this.readCollection('surveySubmissions'),
      this.readCollection('externalTrainingRequests'),
      this.readCollection('authAccounts'),
      this.readCollection('passwordResetTokens'),
      this.readCollection('successionRoles'),
      this.readCollection('successorNominations'),
      this.readCollection('trainingProviders'),
      this.readCollection('trainingProgrammes'),
      this.readCollection('libraryResources'),
      this.readCollection('libraryCheckouts'),
      this.readCollection('libraryHolds'),
      this.readCollection('librarySuppliers'),
      this.readCollection('libraryBudgets'),
      this.readCollection('libraryOrders'),
      this.readCollection('librarySubscriptions'),
      this.readCollection('legalDeposits'),
      this.readCollection('librarySerials'),
      this.readCollection('librarySerialIssues'),
      this.readCollection('libraryItemCopies'),
      this.readCollection('libraryStockTakes'),
      this.readCollection('libraryStockTakeEntries'),
      this.readCollection('libraryDigitalRepositoryItems'),
      this.readCollection('libraryAnnouncements'),
      this.readCollection('libraryCalendarEvents'),
      this.readCollection('libraryHelpTickets'),
      this.readCollection('libraryAuthorities'),
      this.readCollection('libraryBranches'),
      this.readCollection('libraryBranchTransfers'),
      this.readCollection('libraryBranchLoanRequests'),
      this.readCollection('auditLogs'),
    ]);

    const hasStoredCollections = [
      offerings,
      students,
      trainingManagers,
      managerMessages,
      mentorshipAssignments,
      assignmentSubmissions,
      mentorshipSubmissions,
      quizSubmissions,
      surveySubmissions,
      externalTrainingRequests,
      authAccounts,
      passwordResetTokens,
      successionRoles,
      successorNominations,
      trainingProviders,
      trainingProgrammes,
      libraryResources,
      libraryCheckouts,
      libraryHolds,
      librarySuppliers,
      libraryBudgets,
      libraryOrders,
      librarySubscriptions,
      legalDeposits,
      librarySerials,
      librarySerialIssues,
      libraryItemCopies,
      libraryStockTakes,
      libraryStockTakeEntries,
      libraryDigitalRepositoryItems,
      libraryAnnouncements,
      libraryCalendarEvents,
      libraryHelpTickets,
      libraryAuthorities,
    ].some((records) => records.length > 0);

    if (!storeSnapshot.exists && !hasStoredCollections) {
      const seeded = normalizeData(createDefaultData(this.companyId));
      await this.write(seeded);
      return seeded;
    }

    const defaults = normalizeData(createDefaultData());
    const storeData = storeSnapshot.exists
      ? (storeSnapshot.data() as Partial<Pick<LmsDataStore, 'branding' | 'updatedAt' | 'currentKpiYear' | 'kpiYearsOpened' | 'currentIdpYear' | 'idpYearsOpened' | 'hrIntegration' | 'approvalWorkflowSettings' | 'certificateTemplate'>>)
      : undefined;

    const data = normalizeData({
      offerings,
      students,
      branding: storeData?.branding ?? defaults.branding,
      trainingManagers,
      managerMessages,
      mentorshipAssignments,
      assignmentSubmissions,
      mentorshipSubmissions,
      quizSubmissions,
      surveySubmissions,
      externalTrainingRequests,
      authAccounts,
      passwordResetTokens,
      successionRoles,
      successorNominations,
      trainingProviders,
      trainingProgrammes,
      libraryResources,
      libraryCheckouts,
      libraryHolds,
      librarySuppliers,
      libraryBudgets,
      libraryOrders,
      librarySubscriptions,
      legalDeposits,
      librarySerials,
      librarySerialIssues,
      libraryItemCopies,
      libraryStockTakes,
      libraryStockTakeEntries,
      libraryDigitalRepositoryItems,
      libraryAnnouncements,
      libraryCalendarEvents,
      libraryHelpTickets,
      libraryAuthorities,
      libraryBranches,
      libraryBranchTransfers,
      libraryBranchLoanRequests,
      auditLogs,
      updatedAt: storeData?.updatedAt ?? defaults.updatedAt,
      currentKpiYear: storeData?.currentKpiYear ?? defaults.currentKpiYear,
      kpiYearsOpened: storeData?.kpiYearsOpened ?? defaults.kpiYearsOpened,
      currentIdpYear: storeData?.currentIdpYear ?? defaults.currentIdpYear,
      idpYearsOpened: storeData?.idpYearsOpened ?? defaults.idpYearsOpened,
      hrIntegration: storeData?.hrIntegration ?? defaults.hrIntegration,
      approvalWorkflowSettings: storeData?.approvalWorkflowSettings ?? defaults.approvalWorkflowSettings,
      certificateTemplate: storeData?.certificateTemplate ?? defaults.certificateTemplate,
    });

    // Self-heals every read (not just the specific writes that already called this before
    // persisting) — so a mislink left over from before syncLinkedAuthAccounts's own ambiguous-link
    // guard existed stops affecting logins/bootstrap immediately, without needing to wait for some
    // unrelated roster edit to happen to trigger the correction first. In-memory only here (no
    // write() call) — the next real write to this company persists the correction for good.
    syncLinkedAuthAccounts(data);
    return data;
  }

  override async write(data: LmsDataStore): Promise<LmsDataStore> {
    const nextData = normalizeData({
      ...data,
      updatedAt: new Date().toISOString(),
    });

    // .catch(() => {}) before chaining the next write is load-bearing: without it, a single
    // failed write (e.g. an oversized field) leaves the queue permanently rejected, and every
    // future write for this company silently no-ops (the .then() callback is skipped once the
    // chain is rejected) while still rejecting its own caller with that same stale error —
    // making one bad write look like the server is randomly broken for everyone until the
    // instance recycles. Swallowing the previous failure here only resets the chain for the
    // next write; it doesn't hide this write's own errors — those still propagate normally via
    // the `await` below.
    const nextQueue = this.getWriteQueue().catch(() => {}).then(async () => {
      const batchOperations: FirestoreBatchOperation[] = [
        (batch) => {
          // {merge: true} is required here: the company document also carries Super-Admin-managed
          // identity/subscription fields (name, createdAt, subscription, ...) that this write
          // never touches. Without merge, this ordinary app write would replace the whole document
          // and silently wipe those fields out.
          batch.set(this.storeDocument, this.sanitizeForFirestore({
            branding: nextData.branding,
            updatedAt: nextData.updatedAt,
            currentKpiYear: nextData.currentKpiYear,
            kpiYearsOpened: nextData.kpiYearsOpened,
            currentIdpYear: nextData.currentIdpYear,
            idpYearsOpened: nextData.idpYearsOpened,
            hrIntegration: nextData.hrIntegration,
            approvalWorkflowSettings: nextData.approvalWorkflowSettings,
            certificateTemplate: nextData.certificateTemplate,
          }), { merge: true });
        },
      ];

      await Promise.all(
        firestoreCollectionNames.map((collectionName) => this.queueCollectionSync(
          batchOperations,
          collectionName,
          nextData[collectionName] as FirestoreCollectionRecord<typeof collectionName>[],
        )),
      );

      await this.commitBatchOperations(batchOperations);
    });
    this.setWriteQueue(nextQueue);

    await nextQueue;
    return nextData;
  }

  // Scoped override for company branding (the theme every profile's shell reads) — closes the
  // same "two full-store round trips race, last one to finish wins with its own stale snapshot"
  // issue described in the KPI comment just below, which is exactly what made a saved theme
  // choice appear to revert on its own: any unrelated write elsewhere in the store (a course
  // edit, a KPI entry, a submission — anything going through the inherited read()+write() path)
  // that started reading before this save landed would overwrite it right back with the old
  // branding a moment later. A plain merge-set of just this one field can't be raced that way.
  override async getBranding() {
    const snapshot = await this.storeDocument.get();
    const data = snapshot.exists ? (snapshot.data() as Partial<Pick<LmsDataStore, 'branding'>>) : undefined;
    return data?.branding ?? normalizeData(createDefaultData(this.companyId)).branding;
  }

  override async updateBranding(input: BrandingSettingsUpdateInput) {
    const branding: BrandingSettingsUpdateInput = {
      themeId: input.themeId,
      companyLogoDataUrl: input.companyLogoDataUrl,
      backgroundImageUrl: input.backgroundImageUrl,
    };

    // When the caller's input doesn't manage backgroundImageUrl at all (the company admin's own
    // PUT /api/branding — see BrandingSettingsUpdateInput's own comment), it stays `undefined`
    // here, and sanitizeForFirestore's JSON round-trip drops undefined keys entirely — combined
    // with this write's existing {merge: true}, Firestore then leaves that one nested field
    // exactly as it already was, rather than clearing it, with no extra read needed.
    await this.storeDocument.set(
      this.sanitizeForFirestore({ branding, updatedAt: new Date().toISOString() }),
      { merge: true },
    );
    return (await this.getBranding());
  }

  // Scoped, transactional overrides for the two high-frequency single-student KPI writes.
  // The inherited read()+write() path round-trips and rewrites *every* collection in the whole
  // store for any change, serialized only by an in-memory queue that's local to one warm Cloud
  // Function instance — under real concurrent traffic (two different requests landing on two
  // different instances, which is normal for HTTPS functions under load) two of those full-store
  // read-modify-write cycles can interleave: both read the store before either writes, so
  // whichever writes second overwrites the first's change with its own (older) snapshot of that
  // student. That's what let a student's KPI self-score appear saved and then silently vanish —
  // not a display bug, an actual lost write. Touching only the one affected student document
  // inside a Firestore transaction sidesteps both problems: the transaction's own optimistic-
  // concurrency retry keeps two concurrent writes to the *same* document from losing one, and nothing
  // outside that one document is read or rewritten, so unrelated writes elsewhere can't collide with it.
  override async setKpiEntriesForStudent(studentId: string, entries: StudentKpiEntryRecord[]) {
    const ref = this.collection('students').doc(studentId);
    return this.firestore.runTransaction(async (transaction) => {
      // Both reads have to happen before any write in a Firestore transaction — currentKpiYear
      // lives on the root store document (shared org-wide), the KPI rows on the student's own.
      const [snapshot, storeSnapshot] = await Promise.all([transaction.get(ref), transaction.get(this.storeDocument)]);
      if (!snapshot.exists) {
        return null;
      }

      const currentKpiYear = this.readCurrentKpiYear(storeSnapshot);
      // A raw transaction snapshot never goes through normalizeData, so a document a student
      // still has under the pre-year-feature shape (kpiEntries, no kpiYears yet) has to be
      // migrated right here too — otherwise this write would treat their KPI history as empty
      // and silently orphan it the instant this transaction actually commits a kpiYears field.
      const rawData = snapshot.data() as { kpiYears?: unknown; kpiEntries?: unknown };
      const kpiYears = normalizeStudentKpiYears(rawData, currentKpiYear);
      ensureKpiTableEditable(kpiYears, currentKpiYear);
      const existingEntries = findKpiYearEntries(kpiYears, currentKpiYear);
      const nextEntries = preserveEmployeeScoringOnFullReplace(existingEntries, normalizeStudentKpiEntries(entries));
      transaction.update(ref, {
        kpiYears: this.sanitizeForFirestore(withKpiYearEntries(kpiYears, currentKpiYear, nextEntries)),
        // Once a legacy document has been migrated into kpiYears above, the old flat field is
        // dead weight — left in place it would keep getting read by normalizeStudentKpiYears'
        // Array.isArray(kpiYears) branch forever ignoring it, but never actually cleaned up,
        // since this is a merge (update), not a full-document replace like the generic write()
        // path that normally strips it.
        ...('kpiEntries' in rawData ? { kpiEntries: FieldValue.delete() } : {}),
      });
      return nextEntries;
    });
  }

  override async updateKpiEmployeeScoring(studentId: string, updates: { id: string; employeeScoring: StudentKpiScoreRecord | null }[]) {
    const ref = this.collection('students').doc(studentId);
    return this.firestore.runTransaction(async (transaction) => {
      const [snapshot, storeSnapshot] = await Promise.all([transaction.get(ref), transaction.get(this.storeDocument)]);
      if (!snapshot.exists) {
        return null;
      }

      const currentKpiYear = this.readCurrentKpiYear(storeSnapshot);
      const scoringById = new Map(updates.map((update) => [update.id, update.employeeScoring]));
      // Same migrate-on-read as setKpiEntriesForStudent above — see that comment.
      const rawData = snapshot.data() as { kpiYears?: unknown; kpiEntries?: unknown };
      const kpiYears = normalizeStudentKpiYears(rawData, currentKpiYear);
      ensureKpiTableEditable(kpiYears, currentKpiYear);
      const existingEntries = findKpiYearEntries(kpiYears, currentKpiYear);
      const nextEntries = existingEntries.map((entry) =>
        scoringById.has(entry.id) ? { ...entry, employeeScoring: scoringById.get(entry.id) ?? null } : entry,
      );

      transaction.update(ref, {
        kpiYears: this.sanitizeForFirestore(withKpiYearEntries(kpiYears, currentKpiYear, nextEntries)),
        ...('kpiEntries' in rawData ? { kpiEntries: FieldValue.delete() } : {}),
      });
      return nextEntries;
    });
  }

  override async updateKpiGapAnalysis(
    studentId: string,
    updates: { id: string; gapInitiative: string; gapComments: string; gapTargetDate: string }[],
  ) {
    const ref = this.collection('students').doc(studentId);
    return this.firestore.runTransaction(async (transaction) => {
      const [snapshot, storeSnapshot] = await Promise.all([transaction.get(ref), transaction.get(this.storeDocument)]);
      if (!snapshot.exists) {
        return null;
      }

      const currentKpiYear = this.readCurrentKpiYear(storeSnapshot);
      const updatesById = new Map(updates.map((update) => [update.id, update]));
      // Same migrate-on-read as setKpiEntriesForStudent above — see that comment.
      const rawData = snapshot.data() as { kpiYears?: unknown; kpiEntries?: unknown };
      const kpiYears = normalizeStudentKpiYears(rawData, currentKpiYear);
      ensureKpiTableEditable(kpiYears, currentKpiYear);
      const existingEntries = findKpiYearEntries(kpiYears, currentKpiYear);
      const nextEntries = existingEntries.map((entry) => {
        const update = updatesById.get(entry.id);
        return update
          ? { ...entry, gapInitiative: update.gapInitiative, gapComments: update.gapComments, gapTargetDate: update.gapTargetDate }
          : entry;
      });

      transaction.update(ref, {
        kpiYears: this.sanitizeForFirestore(withKpiYearEntries(kpiYears, currentKpiYear, nextEntries)),
        ...('kpiEntries' in rawData ? { kpiEntries: FieldValue.delete() } : {}),
      });
      return nextEntries;
    });
  }

  // Scoped, transactional overrides of submitKpiTableForApproval/decideKpiApproval — same
  // single-student-document reasoning as setKpiEntriesForStudent above, and the mandatory pattern
  // for any new high-frequency single-student write in this codebase (see setIdpEntriesForStudent/
  // updateStudentSnapshot for the others). resolveApprovingManagers/nextApproverCandidates read the
  // approver pool from a full this.read() rather than the transaction snapshot — the pool
  // (trainingManagers + active manager-role students) changes far less often than any one
  // student's KPI/approval state, so reading it outside the transaction doesn't reintroduce the
  // race this override exists to avoid; only the one student document actually written is read and
  // written inside the transaction.
  override async submitKpiTableForApproval(
    studentId: string,
    submittingManagerId: string,
    submittingManagerName: string,
    submittingManagerEmail: string,
    nextApproverId: string,
  ) {
    const data = await this.read();
    const ref = this.collection('students').doc(studentId);
    return this.firestore.runTransaction(async (transaction) => {
      const [snapshot, storeSnapshot] = await Promise.all([transaction.get(ref), transaction.get(this.storeDocument)]);
      if (!snapshot.exists) {
        return null;
      }

      const currentKpiYear = this.readCurrentKpiYear(storeSnapshot);
      const rawData = snapshot.data() as { kpiYears?: unknown; kpiEntries?: unknown };
      const kpiYears = normalizeStudentKpiYears(rawData, currentKpiYear);
      const entries = findKpiYearEntries(kpiYears, currentKpiYear);
      if (!entries.length) {
        throw new Error('There are no KPIs to submit for approval.');
      }

      const totalWeight = entries.reduce((total, entry) => total + entry.weight, 0);
      if (Math.abs(totalWeight - 100) > 0.01) {
        throw new Error(`The KPI table's total weight must equal 100% before it can be submitted for approval (currently ${Math.round(totalWeight * 100) / 100}%).`);
      }

      ensureKpiTableEditable(kpiYears, currentKpiYear);
      const nextApprover = nextApproverCandidates(resolveApprovingManagers(data), [submittingManagerId])
        .find((manager) => manager.id === nextApproverId);
      if (!nextApprover) {
        throw new Error('Select who should review this KPI table next.');
      }

      const approval: KpiApprovalRecord = {
        status: 'Pending Approval',
        approvalHistory: [{
          approverId: submittingManagerId,
          approverName: submittingManagerName,
          approverEmail: submittingManagerEmail,
          decidedAt: this.formatDisplayDate(new Date()),
        }],
        currentApproverId: nextApprover.id,
        currentApproverName: nextApprover.name,
        currentApproverEmail: nextApprover.email,
        approvalsRequired: data.approvalWorkflowSettings.kpiApproversRequired,
      };

      transaction.update(ref, {
        kpiYears: this.sanitizeForFirestore(withKpiYearApproval(kpiYears, currentKpiYear, approval)),
        ...('kpiEntries' in rawData ? { kpiEntries: FieldValue.delete() } : {}),
      });
      return approval;
    });
  }

  override async decideKpiApproval(studentId: string, decision: KpiApprovalStatus, nextApproverId: string | undefined, caller: { isAdministrator: boolean; email: string; studentId: string | null }) {
    const data = await this.read();
    const ref = this.collection('students').doc(studentId);
    return this.firestore.runTransaction(async (transaction) => {
      const [snapshot, storeSnapshot] = await Promise.all([transaction.get(ref), transaction.get(this.storeDocument)]);
      if (!snapshot.exists) {
        return null;
      }

      const currentKpiYear = this.readCurrentKpiYear(storeSnapshot);
      const rawData = snapshot.data() as { kpiYears?: unknown; kpiEntries?: unknown };
      const kpiYears = normalizeStudentKpiYears(rawData, currentKpiYear);
      const approval = findKpiYearApproval(kpiYears, currentKpiYear);
      if (!approval || approval.status !== 'Pending Approval') {
        throw new Error('This KPI table is not currently awaiting approval.');
      }

      // Checked against THIS transaction's own fresh read, not a separate pre-check in server.ts —
      // see the base LmsRepository.decideKpiApproval comment for the TOCTOU this closes.
      if (!caller.isAdministrator && !isCallerTheApprover(approval.currentApproverId, approval.currentApproverEmail, caller)) {
        throw new KpiApprovalAuthorizationError('You are not the approver currently assigned to this KPI table.');
      }

      const decidedAt = this.formatDisplayDate(new Date());
      const nextApproval = this.resolveNextKpiApproval(data, approval, decision, decidedAt, nextApproverId);

      transaction.update(ref, {
        kpiYears: this.sanitizeForFirestore(withKpiYearApproval(kpiYears, currentKpiYear, nextApproval)),
        ...('kpiEntries' in rawData ? { kpiEntries: FieldValue.delete() } : {}),
      });
      return nextApproval;
    });
  }

  // currentKpiYear lives on the root store document; falls back to the same default the rest of
  // normalizeData uses if the store document hasn't been created yet or predates the year feature.
  private readCurrentKpiYear(storeSnapshot: DocumentSnapshot): number {
    const stored = storeSnapshot.exists ? (storeSnapshot.data() as Partial<LmsDataStore>)?.currentKpiYear : undefined;
    return typeof stored === 'number' && Number.isFinite(stored) ? stored : new Date().getFullYear();
  }

  // Scoped override of the org-wide "open a new KPI year" action. The inherited implementation
  // (base class above) goes through the generic read()+write() path, which re-lists and fully
  // overwrites every document in every collection via an unconditional batch.set() — including
  // every student document — rather than a merge. That's the same full-dataset read-modify-write
  // race the three scoped overrides above exist to avoid: any write that lands on a student
  // document (a self-score, a snapshot autosave) in the window between this method's read and its
  // write gets silently clobbered by this method's own (older) snapshot of that student. Opening a
  // year is rare and manager-initiated rather than high-frequency like those other three, but the
  // blast radius is worse if it does collide — a lost write during an org-wide rollover, not just
  // one student's save. This override narrows every write to only the kpiYears field via update()
  // (merge) instead of set() (full replace), and touches only the students collection and the root
  // store document — nothing else is read or rewritten.
  override async openKpiYear(year: number) {
    if (!Number.isInteger(year)) {
      throw new Error('Year must be a whole number.');
    }

    const resultPromise = this.getWriteQueue().catch(() => {}).then(async () => {
      const storeSnapshot = await this.storeDocument.get();
      const storeData = storeSnapshot.exists ? (storeSnapshot.data() as Partial<LmsDataStore>) : undefined;
      const currentKpiYear = this.readCurrentKpiYear(storeSnapshot);
      const kpiYearsOpened = Array.isArray(storeData?.kpiYearsOpened) ? storeData.kpiYearsOpened : [currentKpiYear];

      if (kpiYearsOpened.includes(year)) {
        throw new Error(`KPI year ${year} has already been opened.`);
      }

      if (year <= currentKpiYear) {
        throw new Error(`New KPI year must be after the current year (${currentKpiYear}).`);
      }

      const studentDocuments = await this.collection('students').get();

      // Each student's carry-forward runs as its own Firestore transaction (reading and writing
      // that one document's kpiYears field together), rather than building one shared batch from
      // this method's single upfront collection read. The batch approach computed nextKpiYears
      // from a read taken once at the top of this method, then unconditionally overwrote the
      // kpiYears field with that stale snapshot — silently discarding a concurrent student
      // self-score save, manager gap-analysis edit, or snapshot autosave that transactionally
      // committed to the same student's kpiYears in the window between this method's read and its
      // batch commit. A per-student transaction reads and writes that document together and
      // retries automatically if it loses that race, matching how setKpiEntriesForStudent/
      // updateKpiEmployeeScoring/updateKpiGapAnalysis/updateStudentSnapshot below are already
      // scoped for exactly this reason.
      await Promise.all(studentDocuments.docs.map((document) => this.firestore.runTransaction(async (transaction) => {
        const ref = document.ref;
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) {
          return;
        }

        const rawData = snapshot.data() as { kpiYears?: unknown; kpiEntries?: unknown; notifications?: StudentNotificationRecord[] };
        const kpiYears = normalizeStudentKpiYears(rawData, currentKpiYear);
        const currentYearEntries = findKpiYearEntries(kpiYears, currentKpiYear);
        const carriedForwardEntries: StudentKpiEntryRecord[] = currentYearEntries.map((entry) => ({
          id: `kpi-${year}-${entry.id}`,
          keyResultArea: entry.keyResultArea,
          kpi: entry.kpi,
          weight: entry.weight,
          target: entry.target,
          measure: entry.measure,
          comments: entry.comments,
          actual: '',
          overallScoring: null,
          managerScoring: null,
          employeeScoring: null,
          dateOfReview: '',
          gapInitiative: '',
          gapComments: '',
          gapTargetDate: '',
        }));

        const nextKpiYears = this.sanitizeForFirestore(withKpiYearEntries(kpiYears, year, carriedForwardEntries));
        transaction.update(ref, {
          kpiYears: nextKpiYears,
          notifications: this.sanitizeForFirestore([createKpiYearOpenedNotification(year), ...(rawData.notifications ?? [])]),
          ...('kpiEntries' in rawData ? { kpiEntries: FieldValue.delete() } : {}),
        });
      })));

      const nextKpiYearsOpened = [...kpiYearsOpened, year].sort((left, right) => left - right);
      await this.storeDocument.set({ currentKpiYear: year, kpiYearsOpened: nextKpiYearsOpened }, { merge: true });

      return { currentKpiYear: year, kpiYearsOpened: nextKpiYearsOpened };
    });

    this.setWriteQueue(resultPromise.then(() => {}, () => {}));
    return resultPromise;
  }

  // currentIdpYear lives on the root store document; falls back to the same default the rest of
  // normalizeData uses if the store document hasn't been created yet or predates the year feature.
  private readCurrentIdpYear(storeSnapshot: DocumentSnapshot): number {
    const stored = storeSnapshot.exists ? (storeSnapshot.data() as Partial<LmsDataStore>)?.currentIdpYear : undefined;
    return typeof stored === 'number' && Number.isFinite(stored) ? stored : new Date().getFullYear();
  }

  // Scoped, transactional override — same reasoning as setKpiEntriesForStudent above (the
  // inherited read()+write() path would re-batch-set every document in the store for a single
  // student's IDP save). No preserveEmployeeScoringOnFullReplace equivalent here — IDP entries
  // have no protected sub-fields another endpoint owns.
  override async setIdpEntriesForStudent(studentId: string, entries: StudentIdpEntryRecord[]) {
    const ref = this.collection('students').doc(studentId);
    return this.firestore.runTransaction(async (transaction) => {
      const [snapshot, storeSnapshot] = await Promise.all([transaction.get(ref), transaction.get(this.storeDocument)]);
      if (!snapshot.exists) {
        return null;
      }

      const currentIdpYear = this.readCurrentIdpYear(storeSnapshot);
      // A raw transaction snapshot never goes through normalizeData, so a document a student
      // still has under the pre-year-feature shape (idpEntries, no idpYears yet) has to be
      // migrated right here too — otherwise this write would treat their IDP history as empty
      // and silently orphan it the instant this transaction actually commits an idpYears field.
      const rawData = snapshot.data() as { idpYears?: unknown; idpEntries?: unknown };
      const idpYears = normalizeStudentIdpYears(rawData, currentIdpYear);
      const nextEntries = normalizeStudentIdpEntries(entries);
      transaction.update(ref, {
        idpYears: this.sanitizeForFirestore(withIdpYearEntries(idpYears, currentIdpYear, nextEntries)),
        // Once a legacy document has been migrated into idpYears above, the old flat field is
        // dead weight — left in place it would keep getting read by normalizeStudentIdpYears'
        // Array.isArray(idpYears) branch forever ignoring it, but never actually cleaned up,
        // since this is a merge (update), not a full-document replace like the generic write()
        // path that normally strips it.
        ...('idpEntries' in rawData ? { idpEntries: FieldValue.delete() } : {}),
      });
      return nextEntries;
    });
  }

  // Scoped override of the org-wide "open a new IDP year" action — same reasoning and structure
  // as openKpiYear above, just simpler: every student's new year starts as an empty bucket rather
  // than a carried-forward/reset one, so there's no per-row mapping to do.
  override async openIdpYear(year: number) {
    if (!Number.isInteger(year)) {
      throw new Error('Year must be a whole number.');
    }

    const resultPromise = this.getWriteQueue().catch(() => {}).then(async () => {
      const storeSnapshot = await this.storeDocument.get();
      const storeData = storeSnapshot.exists ? (storeSnapshot.data() as Partial<LmsDataStore>) : undefined;
      const currentIdpYear = this.readCurrentIdpYear(storeSnapshot);
      const idpYearsOpened = Array.isArray(storeData?.idpYearsOpened) ? storeData.idpYearsOpened : [currentIdpYear];

      if (idpYearsOpened.includes(year)) {
        throw new Error(`IDP year ${year} has already been opened.`);
      }

      if (year <= currentIdpYear) {
        throw new Error(`New IDP year must be after the current year (${currentIdpYear}).`);
      }

      const studentDocuments = await this.collection('students').get();

      // Each student's rollover runs as its own Firestore transaction, same reasoning as
      // openKpiYear above — a per-student transaction reads and writes that document together and
      // retries automatically if it loses a race against a concurrent write to the same document.
      await Promise.all(studentDocuments.docs.map((document) => this.firestore.runTransaction(async (transaction) => {
        const ref = document.ref;
        const snapshot = await transaction.get(ref);
        if (!snapshot.exists) {
          return;
        }

        const rawData = snapshot.data() as { idpYears?: unknown; idpEntries?: unknown; notifications?: StudentNotificationRecord[] };
        const idpYears = normalizeStudentIdpYears(rawData, currentIdpYear);
        const nextIdpYears = this.sanitizeForFirestore(withIdpYearEntries(idpYears, year, []));
        transaction.update(ref, {
          idpYears: nextIdpYears,
          notifications: this.sanitizeForFirestore([createIdpYearOpenedNotification(year), ...(rawData.notifications ?? [])]),
          ...('idpEntries' in rawData ? { idpEntries: FieldValue.delete() } : {}),
        });
      })));

      const nextIdpYearsOpened = [...idpYearsOpened, year].sort((left, right) => left - right);
      await this.storeDocument.set({ currentIdpYear: year, idpYearsOpened: nextIdpYearsOpened }, { merge: true });

      return { currentIdpYear: year, idpYearsOpened: nextIdpYearsOpened };
    });

    this.setWriteQueue(resultPromise.then(() => {}, () => {}));
    return resultPromise;
  }

  // Scoped override of the same shape as the KPI methods above. The inherited read()+write()
  // path (base class, above) merges patch.students into a single in-memory array and hands the
  // whole thing to write(), which batch.set()s *every* student document from that one snapshot —
  // taken once at the top of this call. A student's own concurrent write (a KPI self-score, a
  // snapshot autosave, an IDP entry) landing on their document in the window between that read
  // and this batch's commit gets silently reverted once the batch lands, the same lost-update
  // race already fixed for setKpiEntriesForStudent/updateKpiEmployeeScoring/updateKpiGapAnalysis/
  // updateStudentSnapshot/openKpiYear above — just never applied to this endpoint, even though
  // it's the one behind every roster save (User Management add/edit/delete, bulk CSV upload,
  // course-assignment saves).
  //
  // Each patched student gets its own transaction instead: read fresh, merge via the same
  // mergeEnrollmentStudentRecord used by the inherited path, write inside that same transaction.
  // Passing the whole merged document to transaction.set() still looks like a full replace, but
  // because the read-merge-write happens atomically relative to other writes on that one
  // document, a concurrent write forces this transaction to retry against fresh data instead of
  // racing it — see updateStudentSnapshot's override below for the same pattern.
  //
  // Everything else in the patch (managerMessages/mentorshipAssignments/
  // mentorshipSubmissions/externalTrainingRequests) isn't independently written by any other
  // transactional endpoint, so it doesn't carry this race — its merge semantics are kept exactly
  // as the inherited path computes them, just committed through a batch scoped to only the
  // collections actually present in this patch. Critically, this never delegates to the
  // inherited write() for that part either: write() unconditionally resyncs *all*
  // firestoreCollectionNames, including students, from whatever this method's own (possibly
  // now-stale, post-transactions) read produced — which would quietly reintroduce the very race
  // this override exists to close.
  override async patchManagerState(patch: ManagerStatePatch): Promise<LmsDataStore> {
    if (patch.students) {
      // runTransaction resolves to whatever the callback returns, so this already collects each
      // student's merged record — no need to re-fetch afterward just to sync auth accounts below.
      const mergedStudents = await Promise.all(patch.students.map((patchedStudent) => this.firestore.runTransaction(async (transaction) => {
        const ref = this.collection('students').doc(patchedStudent.id);
        const snapshot = await transaction.get(ref);
        const existing = snapshot.exists ? (snapshot.data() as StudentRecord) : undefined;
        const merged = pruneStaleAssessmentAttemptsOnReassignment(
          mergeEnrollmentStudentRecord(existing, patchedStudent),
          existing?.assignedOfferingIds ?? [],
        );
        transaction.set(ref, this.sanitizeForFirestore(merged));
        return merged;
      })));

      // Same scoped, best-effort sync — and the same accepted gap (accounts matched only by
      // linkedStudentId, not the rarer email-fallback case) — as updateStudentSnapshot's override
      // uses below, rather than the inherited path's full authAccounts-collection scan.
      await Promise.all(mergedStudents.map((student) => this.syncLinkedAuthAccountForStudent(student)));
    }

    const hasOtherChanges = Boolean(
      patch.managerMessages || patch.mentorshipAssignments
      || patch.mentorshipSubmissions || patch.externalTrainingRequests,
    );

    if (hasOtherChanges) {
      const data = await this.read();

      if (patch.managerMessages) {
        const patchById = new Map(patch.managerMessages.map((m) => [m.id, m]));
        const onlyInDb = data.managerMessages.filter((m) => !patchById.has(m.id));
        data.managerMessages = [...onlyInDb, ...patch.managerMessages];
      }

      if (patch.mentorshipAssignments) {
        const patchById = new Map(patch.mentorshipAssignments.map((a) => [a.id, a]));
        const onlyInDb = data.mentorshipAssignments.filter((a) => !patchById.has(a.id));
        data.mentorshipAssignments = [...onlyInDb, ...patch.mentorshipAssignments];
      }

      if (patch.mentorshipSubmissions) {
        const patchById = new Map(patch.mentorshipSubmissions.map((s) => [s.id, s]));
        const onlyInDb = data.mentorshipSubmissions.filter((s) => !patchById.has(s.id));
        data.mentorshipSubmissions = [...onlyInDb, ...patch.mentorshipSubmissions];
      }

      if (patch.externalTrainingRequests) {
        // Merge by ID — see the base LmsRepository.patchManagerState's identical copy of this
        // fix for the full reasoning.
        const patchById = new Map(patch.externalTrainingRequests.map((r) => [r.id, r]));
        const onlyInDb = data.externalTrainingRequests.filter((r) => !patchById.has(r.id));
        data.externalTrainingRequests = [...onlyInDb, ...patch.externalTrainingRequests];
      }

      const batchOperations: FirestoreBatchOperation[] = [
        (batch) => {
          batch.set(this.storeDocument, { updatedAt: new Date().toISOString() }, { merge: true });
        },
      ];

      if (patch.managerMessages) {
        await this.queueCollectionSync(batchOperations, 'managerMessages', data.managerMessages);
      }
      if (patch.mentorshipAssignments) {
        await this.queueCollectionSync(batchOperations, 'mentorshipAssignments', data.mentorshipAssignments);
      }
      if (patch.mentorshipSubmissions) {
        await this.queueCollectionSync(batchOperations, 'mentorshipSubmissions', data.mentorshipSubmissions);
      }
      if (patch.externalTrainingRequests) {
        await this.queueCollectionSync(batchOperations, 'externalTrainingRequests', data.externalTrainingRequests);
      }

      await this.commitBatchOperations(batchOperations);
    }

    // Unused by every caller (patchManagerState's client-side wrapper is typed
    // Observable<unknown> and nothing reads the response body) — this read only exists to satisfy
    // the inherited method's Promise<LmsDataStore> return type.
    return this.read();
  }

  // Scoped override of the same shape as the KPI methods above, for the same reason: the
  // inherited read()+write() path round-trips and rewrites the ENTIRE store for a single
  // student's routine snapshot save (autosaved on practically every student-side interaction —
  // browsing a course, marking a notification read, etc.), so it's the highest-frequency
  // opportunity for the full-dataset lost-update race described on write() above. Concretely: the
  // inherited path spreads the existing student record forward (`...data.students[studentIndex]`)
  // to preserve fields this endpoint doesn't touch, including kpiYears — but if that read
  // happened before a concurrent KPI save landed, this save's own (unrelated) write silently
  // carries the stale kpiYears back over the top of it once it completes. That's what made a
  // student's KPI self-score appear saved and then vanish shortly after, independent of the two
  // dedicated KPI endpoints already being scoped/transactional — this endpoint fires far more
  // often than either of those, so it's the more likely collision partner in practice.
  override async updateStudentSnapshot(studentId: string, snapshot: StudentSnapshotUpdate) {
    const ref = this.collection('students').doc(studentId);
    const updatedStudent = await this.firestore.runTransaction(async (transaction) => {
      const documentSnapshot = await transaction.get(ref);
      if (!documentSnapshot.exists) {
        return null;
      }

      const existing = documentSnapshot.data() as StudentRecord;
      const profileNameParts = snapshot.profile.name.trim().split(/\s+/).filter(Boolean);
      const nextFirstName = profileNameParts[0] ?? existing.name;
      const nextSurname = profileNameParts.slice(1).join(' ') || existing.surname;

      // Derive learning status from actual course completion data so it stays accurate as
      // students progress through their assigned offerings — mirrors the inherited path exactly.
      const assignedIds = new Set(existing.assignedOfferingIds ?? []);
      let derivedStatus: 'Completed' | 'In Progress' | 'Not Yet Started' | undefined;
      if (assignedIds.size > 0) {
        const assignedCourseRecords = (snapshot.courses ?? []).filter(
          (courseRecord) => courseRecord.offeringId && assignedIds.has(courseRecord.offeringId),
        );
        if (assignedCourseRecords.length > 0) {
          if (assignedCourseRecords.every((courseRecord) => courseRecord.completed)) {
            derivedStatus = 'Completed';
          } else if (assignedCourseRecords.some((courseRecord) => courseRecord.completed || (courseRecord.progress ?? 0) > 0)) {
            derivedStatus = 'In Progress';
          } else {
            derivedStatus = 'Not Yet Started';
          }
        }
      }

      const nextStudent: StudentRecord = {
        ...existing,
        name: nextFirstName,
        surname: nextSurname,
        // email is never taken from the client here — same reasoning as the inherited base-class
        // path above: the student profile UI no longer offers an editable email field, and this
        // endpoint has to stay safe on its own if called directly, since email is never validated
        // as unique across the roster. Email changes are an admin-only action via User Management.
        email: existing.email,
        idNumber: snapshot.profile.idNumber,
        ...(derivedStatus !== undefined ? { status: derivedStatus } : {}),
        profile: { ...snapshot.profile, email: existing.email },
        badgeState: snapshot.badgeState,
        certificatesAndLicences: snapshot.certificatesAndLicences ?? existing.certificatesAndLicences ?? [],
        // themePreference/libraryInterests are never taken from this snapshot save — same
        // reasoning as the inherited base-class path (see its comment): they have their own
        // scoped write paths (updateStudentThemePreference/updateStudentLibraryInterests below),
        // so a slow/delayed snapshot save can't revert a more recent change to either.
        settings: {
          ...snapshot.settings,
          themePreference: existing.settings?.themePreference ?? null,
          libraryInterests: existing.settings?.libraryInterests ?? [],
        },
        mentorshipProfile: snapshot.mentorshipProfile,
        mentorshipObjectives: snapshot.mentorshipObjectives,
        mentorshipProgressReport: snapshot.mentorshipProgressReport,
        courses: snapshot.courses,
        notifications: snapshot.notifications,
        messages: snapshot.messages,
        notifiedOfferingIds: snapshot.notifiedOfferingIds,
        // Same reasoning as the inherited base-class path above: quiz results are graded and
        // written exclusively by gradeQuizAttempt now, never taken from a snapshot save. IDP
        // entries are likewise untouched here — they have their own dedicated, year-scoped
        // endpoints (setIdpEntriesForStudent/openIdpYear) — so idpYears/idpEntries just pass
        // through unchanged via the ...existing spread above.
        assessmentAttempts: existing.assessmentAttempts,
      };

      transaction.update(ref, this.sanitizeForFirestore(nextStudent));
      return nextStudent;
    });

    if (!updatedStudent) {
      return null;
    }

    // Best-effort and outside the transaction, since it only matters on the rare save where a
    // student's own email actually changes — keeps their explicitly-linked auth account (if any)
    // in step, without paying the full authAccounts-collection scan syncLinkedAuthAccounts does
    // on every save via the inherited path. An auth account that's only matched by email (no
    // linkedStudentId set) isn't covered here; that fallback-matching case is rare enough for a
    // self-service email change that it's an acceptable gap against fixing the much more common
    // KPI data-loss race above.
    await this.syncLinkedAuthAccountForStudent(updatedStudent);

    return {
      studentId,
      profile: updatedStudent.profile,
      badgeState: updatedStudent.badgeState,
      certificatesAndLicences: updatedStudent.certificatesAndLicences ?? [],
      issuedCertificates: updatedStudent.issuedCertificates ?? [],
      settings: updatedStudent.settings,
      mentorshipProfile: updatedStudent.mentorshipProfile,
      mentorshipObjectives: updatedStudent.mentorshipObjectives,
      mentorshipProgressReport: updatedStudent.mentorshipProgressReport,
      courses: updatedStudent.courses,
      notifications: updatedStudent.notifications,
      messages: updatedStudent.messages,
      notifiedOfferingIds: updatedStudent.notifiedOfferingIds,
      assessmentAttempts: updatedStudent.assessmentAttempts ?? {},
      successionStatus: await this.computeSuccessionStatusForStudent(studentId),
    };
  }

  // A plain dot-path field update rather than a read-modify-write of the whole document (or even
  // a transaction) — Firestore merges just this one nested field server-side, so it can't be
  // raced by (or itself race) a concurrent updateStudentSnapshot call touching the rest of the
  // document. This is what actually closes the "theme reverts unexpectedly" race, not just the
  // settings.themePreference exclusion above (which only stops the OTHER direction: a snapshot
  // save clobbering a theme change).
  override async updateStudentThemePreference(studentId: string, themePreference: LmsBrandThemeId | null): Promise<boolean> {
    const ref = this.collection('students').doc(studentId);
    const snapshot = await ref.get();
    if (!snapshot.exists) {
      return false;
    }

    await ref.update({ 'settings.themePreference': themePreference });
    return true;
  }

  // Same scoped dot-path update as updateStudentThemePreference above, for the same reason.
  override async updateStudentLibraryInterests(studentId: string, libraryInterests: string[]): Promise<boolean> {
    const ref = this.collection('students').doc(studentId);
    const snapshot = await ref.get();
    if (!snapshot.exists) {
      return false;
    }

    await ref.update({ 'settings.libraryInterests': libraryInterests });
    return true;
  }

  // Scoped Firestore read/write for survey submissions, bypassing the generic read()+write()
  // path entirely (see the comment on updateBranding above for the exact race this avoids):
  // assignmentSubmissions/mentorshipSubmissions/quizSubmissions have no such override today and
  // inherit that same "stale snapshot from an unrelated write silently reverts this collection"
  // bug — surveySubmissions is new, so it's built race-safe from the start rather than adding a
  // 4th instance of an already-diagnosed problem. 'surveySubmissions' is deliberately left out
  // of firestoreCollectionNames (above) so the generic write()'s collection-resync loop never
  // touches it — this override is its sole writer.
  override async listSurveySubmissions() {
    return this.readCollection('surveySubmissions');
  }

  override async upsertSurveySubmission(submission: SurveySubmissionRecord) {
    await this.collection('surveySubmissions').doc(submission.id).set(this.sanitizeForFirestore(submission));
    return submission;
  }

  // Single equality filter only (successorStudentId), with the status check done in memory —
  // deliberately avoids a second .where() clause on a different field, which would need a
  // composite Firestore index that doesn't exist and can't be provisioned from here.
  private async computeSuccessionStatusForStudent(studentId: string): Promise<StudentSuccessionStatus | null> {
    const nominationsSnapshot = await this.collection('successorNominations')
      .where('successorStudentId', '==', studentId)
      .get();

    const nomination = nominationsSnapshot.docs
      .map((doc) => doc.data() as SuccessorNominationRecord)
      .find((entry) => entry.status === 'Active');

    if (!nomination) {
      return null;
    }

    const roleSnapshot = await this.collection('successionRoles').doc(nomination.roleId).get();
    if (!roleSnapshot.exists) {
      return null;
    }

    const role = roleSnapshot.data() as SuccessionRoleRecord;
    return {
      roleTitle: role.title,
      readinessRating: nomination.readinessRating,
      competencyGaps: nomination.competencyGaps,
    };
  }

  // The inherited createOffering/updateOffering (base LmsRepository, above) read the *entire*
  // store once and finish with this.write(data) — which, on this Firestore backend, re-syncs
  // EVERY collection (queueCollectionSync below batch.set()s every document in every collection
  // from that one stale snapshot, deleting any document not present in it). That's fine for the
  // dev-mode JSON backend the base class also serves, but on Firestore it means editing a course —
  // routine, frequent activity while actively building one out — silently reverts *any* other
  // concurrent write across the whole store made between this call's own read() and write(),
  // students' course assignments very much included. A manager creating a course and immediately
  // assigning it to students via the wizard, then continuing to tweak it, is exactly this
  // collision: setStudentOfferingAssignment's own transaction commits the assignment correctly,
  // but the next updateOffering call's write() then overwrites the whole students collection with
  // its own earlier, pre-assignment snapshot — the assignment silently vanishes. These overrides
  // touch only the one offering document instead, the same scoping already applied to student
  // writes above.
  override async createOffering(offering: TrainingOffering) {
    const ref = this.collection('offerings').doc(offering.id);
    const existing = await ref.get();
    if (existing.exists) {
      return null;
    }

    await ref.set(this.sanitizeForFirestore(offering));
    return offering;
  }

  override async updateOffering(update: TrainingOfferingUpdate) {
    const ref = this.collection('offerings').doc(update.id);

    return this.firestore.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) {
        return null;
      }

      const existing = snapshot.data() as TrainingOffering;
      const nextOffering: TrainingOffering = {
        ...existing,
        title: update.title,
        type: update.type,
        category: update.category,
        description: update.description,
        completionDeadline: update.completionDeadline ?? existing.completionDeadline,
        status: update.status,
        thumbnailDataUrl: update.thumbnailDataUrl,
        contentItems: update.contentItems ?? existing.contentItems,
        trainingProgrammeId: update.trainingProgrammeId,
        // This override previously omitted durationHours entirely, so the spread of ...existing
        // above silently kept it frozen at whatever it was on creation — editing Duration (hours)
        // on an already-created course had no effect in production (the only repository class
        // actually backing real company data). Fixed alongside adding certificateEnabled here so
        // the new field doesn't ship with the exact same gap.
        durationHours: update.durationHours,
        certificateEnabled: update.certificateEnabled,
      };

      transaction.set(ref, this.sanitizeForFirestore(nextOffering));
      return nextOffering;
    });
  }

  // Same reasoning as updateStudentSnapshot above, applied to course assignment specifically: this
  // touches only the one student document (plus, read-only, the small set of offering documents
  // needed to resolve deadlineDate) via a true add/remove on assignedOfferingIds — never the
  // inherited read()+write() full-store path, and never a full-array replace supplied by the
  // caller, so a manager's stale local roster snapshot can never silently revert another manager's
  // concurrent assignment. See the base LmsRepository implementation above for why this matters.
  override async setStudentOfferingAssignment(studentId: string, offeringId: string, assigned: boolean, deadline?: string) {
    const ref = this.collection('students').doc(studentId);

    return this.firestore.runTransaction(async (transaction) => {
      const studentSnapshot = await transaction.get(ref);
      if (!studentSnapshot.exists) {
        return null;
      }

      const student = studentSnapshot.data() as StudentRecord;

      let targetOfferingSnapshot: DocumentSnapshot | null = null;
      if (assigned) {
        targetOfferingSnapshot = await transaction.get(this.collection('offerings').doc(offeringId));
        if (!targetOfferingSnapshot.exists) {
          return null;
        }
      }

      const nextAssignedOfferingIds = assigned
        ? (student.assignedOfferingIds.includes(offeringId) ? student.assignedOfferingIds : [...student.assignedOfferingIds, offeringId])
        : student.assignedOfferingIds.filter((id) => id !== offeringId);

      // Bounded by how many courses this one student has, not the whole offering catalog — needed
      // to resolve deadlineDate the same way resolveStudentAssignmentFields/resolveAssignmentState
      // (client-side) do: the max completionDeadline across every currently-assigned offering.
      const assignedOfferingSnapshots = await Promise.all(
        nextAssignedOfferingIds
          .filter((id) => id !== offeringId)
          .map((id) => transaction.get(this.collection('offerings').doc(id))),
      );
      const assignedOfferings = assignedOfferingSnapshots
        .filter((snapshot) => snapshot.exists)
        .map((snapshot) => snapshot.data() as TrainingOffering);
      if (targetOfferingSnapshot?.exists) {
        assignedOfferings.push(targetOfferingSnapshot.data() as TrainingOffering);
      }

      // deadline is this student's own per-course override, set at assignment time — never
      // written onto the offering itself. See the base LmsRepository override above for the
      // same logic against the JSON-file backend.
      const nextAssignedOfferingDeadlines = { ...(student.assignedOfferingDeadlines ?? {}) };
      let latestAssignedDeadline: string | undefined;
      if (assigned) {
        const targetOffering = targetOfferingSnapshot!.data() as TrainingOffering;
        const resolvedNewDeadline = deadline?.trim() || targetOffering.completionDeadline || undefined;
        if (resolvedNewDeadline) {
          nextAssignedOfferingDeadlines[offeringId] = resolvedNewDeadline;
          latestAssignedDeadline = resolvedNewDeadline;
        }
      } else {
        delete nextAssignedOfferingDeadlines[offeringId];
      }

      const nextStudent = pruneStaleAssessmentAttemptsOnReassignment(
        {
          ...student,
          ...resolveStudentAssignmentFields(
            student,
            nextAssignedOfferingIds,
            assignedOfferings,
            nextAssignedOfferingDeadlines,
            latestAssignedDeadline,
          ),
        },
        student.assignedOfferingIds,
      );

      transaction.set(ref, this.sanitizeForFirestore(nextStudent));
      return toEnrollmentStudentRecord(nextStudent);
    });
  }

  // The bug this closes: patchManagerState's student handling (above) only ever upserts the
  // students present in a patch — a student simply left out of the array (the old "delete a
  // user" behavior) was never actually removed here. Their document, and their authAccounts
  // login, both survived in Firestore forever: the "deleted" user reappeared on the next full
  // reload, their old credentials still worked, and — the licensing-specific half of this bug —
  // they permanently occupied a license seat with no way to reclaim it, since license usage is
  // counted live off the authAccounts collection (see getCompanyUserCount in
  // platform-repository.ts). This is a real, targeted delete of both documents in one
  // transaction instead.
  override async deleteStudent(studentId: string) {
    const ref = this.collection('students').doc(studentId);

    return this.firestore.runTransaction(async (transaction) => {
      const [studentSnapshot, linkedAccountsSnapshot] = await Promise.all([
        transaction.get(ref),
        transaction.get(this.collection('authAccounts').where('linkedStudentId', '==', studentId)),
      ]);

      if (!studentSnapshot.exists) {
        return false;
      }

      transaction.delete(ref);
      for (const accountDocument of linkedAccountsSnapshot.docs) {
        transaction.delete(accountDocument.ref);
      }

      return true;
    });
  }

  // The inherited upsertManagedUserCredentials (base class, above) does read()-check-write() —
  // read the WHOLE store, compare authAccounts.length against licenseLimit in memory, then
  // write() the whole store back. On Firestore that's a genuine TOCTOU race: two concurrent
  // requests (e.g. a double-submitted bulk import, or two admins acting at once) can both read
  // the same pre-add count, both pass the < licenseLimit check, and both add an account — landing
  // the company one or more seats over its limit with nothing ever noticing. Worse, write()'s
  // full-collection resync (queueCollectionSync) can silently delete the OTHER request's
  // just-created account if the writes serialize, since the second write's stale in-memory
  // snapshot doesn't include it. Scoping this to a transaction over just the students/authAccounts
  // collections it actually needs closes both: Firestore aborts and retries this transaction if
  // either collection changes underneath it before commit, so two concurrent calls can never both
  // observe the same under-limit count, and nothing outside these two collections is read or
  // rewritten for anything else to collide with.
  override async upsertManagedUserCredentials(inputs: ManagedUserCredentialInput[], licenseLimit?: number): Promise<ManagedUserCredentialsUpsertResponse> {
    return this.firestore.runTransaction(async (transaction) => {
      const [studentsSnapshot, authAccountsSnapshot] = await Promise.all([
        transaction.get(this.collection('students')),
        transaction.get(this.collection('authAccounts')),
      ]);

      const studentsById = new Map(studentsSnapshot.docs.map((doc) => [doc.id, doc.data() as StudentRecord]));
      const authAccounts = authAccountsSnapshot.docs.map((doc) => doc.data() as AuthAccountRecord);
      let authAccountsCount = authAccounts.length;

      let created = 0;
      let updated = 0;
      let skippedInvalid = 0;
      let skippedByLicenseLimit = 0;
      let skippedByEmailConflict = 0;
      const touchedStudentIds = new Set<string>();

      for (const input of inputs) {
        const studentId = input.studentId.trim();
        const password = input.password.trim();

        if (!studentId || !isStrongPassword(password)) {
          skippedInvalid += 1;
          continue;
        }

        const student = studentsById.get(studentId);
        if (!student) {
          skippedInvalid += 1;
          continue;
        }

        const email = student.email.trim().toLowerCase();
        const role = normalizeLoginRole(input.role);
        const credentials = createPasswordCredentials(password);

        // Only ever match an account already linked to THIS student, or one with no link at all
        // — never one linked to a DIFFERENT student that merely shares this student's email. See
        // the base LmsRepository.upsertManagedUserCredentials comment for the full reasoning:
        // the old plain-OR match could silently reassign another student's existing login.
        const linkedAccountIndex = authAccounts.findIndex((entry) => entry.linkedStudentId === studentId);
        const emailAccountIndex = linkedAccountIndex === -1
          ? authAccounts.findIndex((entry) => entry.email.toLowerCase() === email)
          : -1;

        if (emailAccountIndex >= 0 && authAccounts[emailAccountIndex].linkedStudentId) {
          skippedByEmailConflict += 1;
          continue;
        }

        const existingAccountIndex = linkedAccountIndex >= 0 ? linkedAccountIndex : emailAccountIndex;

        // Only a genuinely NEW account counts against the license — an existing account being
        // updated (password reset, role change) isn't adding a seat.
        if (existingAccountIndex === -1 && typeof licenseLimit === 'number' && authAccountsCount >= licenseLimit) {
          skippedByLicenseLimit += 1;
          continue;
        }

        let nextAccount: AuthAccountRecord;
        if (existingAccountIndex >= 0) {
          nextAccount = {
            ...authAccounts[existingAccountIndex],
            role,
            route: routeForLoginRole(role),
            email,
            linkedStudentId: studentId,
            passwordHash: credentials.passwordHash,
            passwordSalt: credentials.passwordSalt,
          };
          authAccounts[existingAccountIndex] = nextAccount;
          updated += 1;
        } else {
          nextAccount = {
            id: `auth-managed-${studentId}`,
            role,
            username: email,
            email,
            usernameLower: email,
            emailLower: email,
            companyId: this.companyId,
            route: routeForLoginRole(role),
            passwordHash: credentials.passwordHash,
            passwordSalt: credentials.passwordSalt,
            linkedStudentId: studentId,
          };
          authAccounts.push(nextAccount);
          authAccountsCount += 1;
          created += 1;
        }

        transaction.set(this.collection('authAccounts').doc(nextAccount.id), this.sanitizeForFirestore(nextAccount));
        touchedStudentIds.add(studentId);
      }

      for (const studentId of touchedStudentIds) {
        const student = studentsById.get(studentId)!;
        transaction.set(this.collection('students').doc(studentId), this.sanitizeForFirestore({
          ...student,
          profile: { ...student.profile, passwordUpdatedAt: 'Updated just now' },
        }));
      }

      // skippedByPlan is always 0 here — this repository has no notion of subscription plans (see
      // the licenseLimit comment on the base class method); server.ts's route handler fills in the
      // real value for rows it filtered out before ever calling this method.
      return {
        created,
        updated,
        skipped: skippedInvalid + skippedByLicenseLimit + skippedByEmailConflict,
        skippedInvalid,
        skippedByLicenseLimit,
        skippedByPlan: 0,
        skippedByEmailConflict,
      };
    });
  }

  // Same TOCTOU reasoning as upsertManagedUserCredentials above, applied to the Super Admin's
  // "create this company's first admin" action: the inherited version's email-taken and
  // license-limit checks both read the whole store before writing, so two concurrent calls could
  // both pass either check. Scoped to a transaction over just authAccounts for the same reason.
  override async createAdministratorAccount(input: { email: string; password: string }, licenseLimit?: number): Promise<CreateAdministratorAccountResult> {
    const email = input.email.trim().toLowerCase();
    const password = input.password.trim();

    if (!email || !isStrongPassword(password)) {
      return { status: 'invalid-input' };
    }

    return this.firestore.runTransaction(async (transaction) => {
      const authAccountsSnapshot = await transaction.get(this.collection('authAccounts'));
      const authAccounts = authAccountsSnapshot.docs.map((doc) => doc.data() as AuthAccountRecord);

      if (authAccounts.some((entry) => entry.emailLower === email || entry.email.toLowerCase() === email)) {
        return { status: 'email-taken' };
      }

      if (typeof licenseLimit === 'number' && authAccounts.length >= licenseLimit) {
        return { status: 'license-limit-reached' };
      }

      const credentials = createPasswordCredentials(password);
      const account: AuthAccountRecord = {
        id: `auth-admin-${randomUUID()}`,
        role: 'administrator',
        username: email,
        email,
        usernameLower: email,
        emailLower: email,
        companyId: this.companyId,
        route: '/admin-profile',
        passwordHash: credentials.passwordHash,
        passwordSalt: credentials.passwordSalt,
      };

      transaction.set(this.collection('authAccounts').doc(account.id), this.sanitizeForFirestore(account));
      return { status: 'created', account };
    });
  }

  private async syncLinkedAuthAccountForStudent(student: StudentRecord) {
    const linkedAccountsSnapshot = await this.collection('authAccounts')
      .where('linkedStudentId', '==', student.id)
      .get();

    if (linkedAccountsSnapshot.empty) {
      return;
    }

    const role = normalizeLoginRole(student.role);
    const route = routeForLoginRole(role);
    const batch = this.firestore.batch();
    let hasUpdates = false;

    for (const accountDocument of linkedAccountsSnapshot.docs) {
      const account = accountDocument.data() as FirestoreCollectionRecord<'authAccounts'>;
      if (account.email === student.email && account.role === role && account.route === route) {
        continue;
      }

      hasUpdates = true;
      batch.update(accountDocument.ref, { email: student.email, role, route });
    }

    if (hasUpdates) {
      await batch.commit();
    }
  }

  // Scoped override, same reasoning as updateStudentSnapshot above: writes only the one
  // assessmentAttempts.<attemptKey> field on the student's own document inside a transaction
  // (via FieldPath, so a literal "::" or any other character in the key can't be misread as a
  // further nested field path the way a dotted-string field path could), instead of the inherited
  // read()+write() path rewriting the whole document from a snapshot taken before this
  // transaction started. maxAttempts is enforced against the value read inside the same
  // transaction, so two attempts submitted back-to-back can't both slip in under the limit.
  override async gradeQuizAttempt(studentId: string, offeringId: string, contentItemId: string, answers: QuizSubmissionAnswerRecord[]): Promise<GradeQuizAttemptResult> {
    const offeringSnapshot = await this.collection('offerings').doc(offeringId).get();
    const offering = offeringSnapshot.exists ? (offeringSnapshot.data() as TrainingOffering) : null;
    const contentItem = offering?.contentItems.find((entry) => entry.id === contentItemId);

    if (!offering || !contentItem) {
      return { error: 'not-found' };
    }

    const ref = this.collection('students').doc(studentId);
    const attemptKey = `${offeringId}::${contentItemId}`;

    const transactionResult = await this.firestore.runTransaction(async (transaction): Promise<GradeQuizAttemptResult & { studentName?: string; studentEmail?: string }> => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) {
        return { error: 'not-found' };
      }

      const student = snapshot.data() as StudentRecord;
      const existingAttempt = student.assessmentAttempts?.[attemptKey];

      if (typeof contentItem.maxAttempts === 'number' && existingAttempt && existingAttempt.attemptsUsed >= contentItem.maxAttempts) {
        return { error: 'attempts-exhausted' };
      }

      const graded = gradeQuizAttempt(contentItem, answers);
      const attempt: StudentAssessmentAttemptRecord = {
        attemptsUsed: (existingAttempt?.attemptsUsed ?? 0) + 1,
        passed: graded.passed,
        lastScorePercentage: graded.scorePercentage,
        lastScoreEarned: graded.earnedPoints,
        lastScorePossible: graded.possiblePoints,
        lastSubmittedAt: new Date().toISOString(),
      };

      transaction.update(ref, new FieldPath('assessmentAttempts', attemptKey), this.sanitizeForFirestore(attempt));

      return { attempt, studentName: `${student.name} ${student.surname}`.trim(), studentEmail: student.email };
    });

    if ('error' in transactionResult) {
      return transactionResult;
    }

    const { attempt, studentName, studentEmail } = transactionResult;
    const submission: QuizSubmissionRecord = {
      id: `quiz-${studentId}-${offeringId}-${contentItemId}`,
      studentId,
      studentName: studentName ?? '',
      studentEmail: studentEmail ?? '',
      courseId: offeringId,
      courseTitle: offering.title,
      assessmentId: contentItemId,
      assessmentTitle: contentItem.title,
      answers,
      attemptsUsed: attempt.attemptsUsed,
      passed: attempt.passed,
      scorePercentage: attempt.lastScorePercentage,
      scoreEarned: attempt.lastScoreEarned,
      scorePossible: attempt.lastScorePossible,
      submittedAt: attempt.lastSubmittedAt,
    };
    await this.collection('quizSubmissions').doc(submission.id).set(this.sanitizeForFirestore(submission));

    return { attempt };
  }

  // Scoped override, same reasoning as gradeQuizAttempt above: the idempotency check and the
  // write that follows it happen inside one transaction on just this student's own document, so
  // two racing calls for the same offeringId can't both pass the "no existing certificate" check
  // before either has written — the second one will see the first's write and return it instead
  // of appending a duplicate.
  override async addIssuedCertificate(studentId: string, record: IssuedCertificateRecord): Promise<AddIssuedCertificateResult> {
    const ref = this.collection('students').doc(studentId);

    return this.firestore.runTransaction(async (transaction): Promise<AddIssuedCertificateResult> => {
      const snapshot = await transaction.get(ref);
      if (!snapshot.exists) {
        return { error: 'not-found' };
      }

      const student = snapshot.data() as StudentRecord;
      const existing = student.issuedCertificates?.find((entry) => entry.offeringId === record.offeringId);
      if (existing) {
        return { certificate: existing };
      }

      const nextCertificates = [...(student.issuedCertificates ?? []), record];
      transaction.update(ref, this.sanitizeForFirestore({ issuedCertificates: nextCertificates }));

      return { certificate: record };
    });
  }

  // Succession roles/nominations are brand-new top-level collections nothing else writes to, so
  // — unlike patchManagerState's students collection — there's no other concurrent writer to race
  // against. Even so, these deliberately bypass the inherited read()+write() (which re-syncs
  // *every* collection in the whole store from one stale snapshot, repository.ts:2691) and touch
  // only their own document(s) directly, so a succession-catalog edit can never revert a
  // concurrent, unrelated write elsewhere (a KPI self-score save, a snapshot autosave) the way the
  // inherited path would.
  override async createSuccessionRole(input: SuccessionRoleInput, ownerManagerId: string) {
    const incumbentStudentId = input.incumbentStudentId.trim();

    const [incumbentSnapshot, existingRoleForIncumbent, storeSnapshot] = await Promise.all([
      this.collection('students').doc(incumbentStudentId).get(),
      this.collection('successionRoles').where('incumbentStudentId', '==', incumbentStudentId).get(),
      this.storeDocument.get(),
    ]);

    if (!incumbentSnapshot.exists || !existingRoleForIncumbent.empty) {
      return null;
    }

    const incumbent = incumbentSnapshot.data() as StudentRecord;
    if (incumbent.lineManagerId !== ownerManagerId) {
      return null;
    }

    const now = this.formatDisplayDate(new Date());
    const role: SuccessionRoleRecord = {
      id: `succession-role-${Date.now()}`,
      title: incumbent.jobTitle,
      department: incumbent.department,
      ownerManagerId,
      incumbentStudentId,
      createdOn: now,
    };

    await this.collection('successionRoles').doc(role.id).set(this.sanitizeForFirestore(role));

    // Best-effort, outside the role write — same convention as syncLinkedAuthAccountForStudent
    // below. Notifies the incumbent and seeds an IDP entry for their development in a role the
    // business now needs continuity planning for.
    const currentIdpYear = this.readCurrentIdpYear(storeSnapshot);
    const idpYears = normalizeStudentIdpYears(incumbent, currentIdpYear);
    const currentYearIdpEntries = findIdpYearEntries(idpYears, currentIdpYear);
    await this.collection('students').doc(incumbentStudentId).update(this.sanitizeForFirestore({
      notifications: [createSuccessionIncumbentNotification(role), ...incumbent.notifications],
      idpYears: withIdpYearEntries(idpYears, currentIdpYear, [
        ...currentYearIdpEntries,
        createSuccessionIdpEntry(`Succession: your role (${role.title}) has been flagged as business-critical`, now),
      ]),
    }));

    return role;
  }

  // Scoped the same way as createSuccessionRole above — only touches the successionRoles
  // collection (plus a read of the incumbent's own student doc for the team/uniqueness checks),
  // never the inherited read()+write() full-store path.
  override async updateSuccessionRole(roleId: string, input: SuccessionRoleUpdateInput) {
    const roleRef = this.collection('successionRoles').doc(roleId);
    const roleSnapshot = await roleRef.get();
    if (!roleSnapshot.exists) {
      return null;
    }

    const role = roleSnapshot.data() as SuccessionRoleRecord;
    const title = input.title.trim();
    const department = input.department.trim();
    const incumbentStudentId = input.incumbentStudentId.trim();
    if (!title || !department) {
      return null;
    }

    const [incumbentSnapshot, conflictingRolesSnapshot] = await Promise.all([
      this.collection('students').doc(incumbentStudentId).get(),
      this.collection('successionRoles').where('incumbentStudentId', '==', incumbentStudentId).get(),
    ]);

    if (!incumbentSnapshot.exists) {
      return null;
    }

    const incumbent = incumbentSnapshot.data() as StudentRecord;
    if (incumbent.lineManagerId !== role.ownerManagerId) {
      return null;
    }

    // Someone else's role can't claim this incumbent — but the role's own existing incumbent
    // (i.e. unchanged) is fine.
    if (conflictingRolesSnapshot.docs.some((doc) => doc.id !== roleId)) {
      return null;
    }

    const updatedRole: SuccessionRoleRecord = { ...role, title, department, incumbentStudentId };
    await roleRef.set(this.sanitizeForFirestore(updatedRole));
    return updatedRole;
  }

  override async deleteSuccessionRole(roleId: string) {
    const roleRef = this.collection('successionRoles').doc(roleId);
    const [roleSnapshot, nominationsSnapshot] = await Promise.all([
      roleRef.get(),
      this.collection('successorNominations').where('roleId', '==', roleId).get(),
    ]);

    if (!roleSnapshot.exists) {
      return false;
    }

    const batch = this.firestore.batch();
    batch.delete(roleRef);

    const now = this.formatDisplayDate(new Date());
    for (const doc of nominationsSnapshot.docs) {
      const nomination = doc.data() as SuccessorNominationRecord;
      if (nomination.status !== 'Withdrawn') {
        batch.update(doc.ref, this.sanitizeForFirestore({ status: 'Withdrawn', withdrawnOn: now, updatedOn: now }));
      }
    }

    await batch.commit();
    return true;
  }

  override async createSuccessorNomination(input: SuccessorNominationCreateInput, nominatedByManagerId: string) {
    const roleId = input.roleId.trim();
    const successorStudentId = input.successorStudentId.trim();

    const [roleSnapshot, studentSnapshot] = await Promise.all([
      this.collection('successionRoles').doc(roleId).get(),
      this.collection('students').doc(successorStudentId).get(),
    ]);

    if (!roleSnapshot.exists || !studentSnapshot.exists) {
      return null;
    }

    const role = roleSnapshot.data() as SuccessionRoleRecord;
    const successor = studentSnapshot.data() as StudentRecord;
    // Same team-only rule as the base-class override — see LmsRepository.createSuccessorNomination.
    if (successorStudentId === role.incumbentStudentId || successor.lineManagerId !== role.ownerManagerId) {
      return null;
    }

    const now = this.formatDisplayDate(new Date());
    const nomination: SuccessorNominationRecord = {
      id: `succession-nomination-${Date.now()}`,
      roleId,
      successorStudentId,
      nominatedByManagerId,
      readinessRating: input.readinessRating,
      readinessRationale: input.readinessRationale?.trim() || undefined,
      competencyGaps: [],
      status: 'Draft',
      createdOn: now,
      updatedOn: now,
    };

    await this.collection('successorNominations').doc(nomination.id).set(this.sanitizeForFirestore(nomination));
    return nomination;
  }

  override async updateSuccessorNomination(nominationId: string, input: SuccessorNominationUpdateInput) {
    const ref = this.collection('successorNominations').doc(nominationId);
    const snapshot = await ref.get();
    if (!snapshot.exists) {
      return null;
    }

    const nomination: SuccessorNominationRecord = {
      ...(snapshot.data() as SuccessorNominationRecord),
      readinessRating: input.readinessRating,
      readinessRationale: input.readinessRationale?.trim() || undefined,
      competencyGaps: input.competencyGaps,
      updatedOn: this.formatDisplayDate(new Date()),
    };

    await ref.set(this.sanitizeForFirestore(nomination));
    return nomination;
  }

  // Touches the nomination doc and (only on activation) the successor's own student doc — wrapped
  // in a transaction since those are two different documents that need to move together, and so a
  // concurrent status change on the very same nomination retries against fresh data rather than
  // racing (the same reasoning as setKpiEntriesForStudent above).
  override async setSuccessorNominationStatus(nominationId: string, status: SuccessionNominationStatus) {
    const nominationRef = this.collection('successorNominations').doc(nominationId);

    return this.firestore.runTransaction(async (transaction) => {
      const nominationSnapshot = await transaction.get(nominationRef);
      if (!nominationSnapshot.exists) {
        return null;
      }

      const current = nominationSnapshot.data() as SuccessorNominationRecord;
      if (!LmsRepository.successionStatusTransitions[current.status].includes(status)) {
        return null;
      }

      let roleSnapshot: DocumentSnapshot | null = null;
      let studentRef: DocumentReference | null = null;
      let studentSnapshot: DocumentSnapshot | null = null;
      let storeSnapshot: DocumentSnapshot | null = null;
      if (status === 'Active') {
        studentRef = this.collection('students').doc(current.successorStudentId);
        [roleSnapshot, studentSnapshot, storeSnapshot] = await Promise.all([
          transaction.get(this.collection('successionRoles').doc(current.roleId)),
          transaction.get(studentRef),
          transaction.get(this.storeDocument),
        ]);
      }

      const now = this.formatDisplayDate(new Date());
      const nomination: SuccessorNominationRecord = {
        ...current,
        status,
        updatedOn: now,
        activatedOn: status === 'Active' ? now : current.activatedOn,
        withdrawnOn: status === 'Withdrawn' ? now : current.withdrawnOn,
      };
      transaction.set(nominationRef, this.sanitizeForFirestore(nomination));

      if (status === 'Active' && roleSnapshot?.exists && studentSnapshot?.exists && studentRef && storeSnapshot) {
        const role = roleSnapshot.data() as SuccessionRoleRecord;
        const student = studentSnapshot.data() as StudentRecord;
        const currentIdpYear = this.readCurrentIdpYear(storeSnapshot);
        const idpYears = normalizeStudentIdpYears(student, currentIdpYear);
        const currentYearIdpEntries = findIdpYearEntries(idpYears, currentIdpYear);
        transaction.update(studentRef, this.sanitizeForFirestore({
          notifications: [createSuccessionNotification(role), ...(student.notifications ?? [])],
          idpYears: withIdpYearEntries(idpYears, currentIdpYear, [
            ...currentYearIdpEntries,
            createSuccessionIdpEntry(`Succession: earmarked as successor for ${role.title}`, now),
          ]),
        }));
      }

      return nomination;
    });
  }
}

// companyId selects which company's Firestore document (companies/{companyId}) this repository
// instance reads and writes. It's ignored by the local-dev JSON-file backend (LmsRepository),
// which remains single-tenant — there is no local multi-company dev story, only production
// Firestore is company-scoped.
export function createLmsRepository(companyId: string) {
  const configuredBackend = process.env['LMS_STORAGE_BACKEND']?.trim().toLowerCase();
  const isFirebaseRuntime = Boolean(process.env['FUNCTION_TARGET'] || process.env['FIREBASE_CONFIG']);

  if (configuredBackend === 'firestore' || (!configuredBackend && isFirebaseRuntime)) {
    return new FirestoreLmsRepository(companyId);
  }

  return new LmsRepository();
}