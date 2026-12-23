// Interlibrary loans: the one deliberate, narrow exception to this app's per-company data
// isolation (every other feature in this codebase enforces that a company only ever reads or
// writes its own data — see attachRequestContext in server.ts and createLmsRepository's own
// comment in repository.ts). Real libraries borrow from and lend to each other; doing that on
// this platform necessarily means one company's admin can see a *narrow, specific* slice of
// another company's data. What crosses the company boundary is kept as small as this feature can
// possibly work with:
//   - A book only becomes visible to other companies at all when ITS OWN admin explicitly marks
//     it shareableForInterlibraryLoan — a company's whole catalog is never exposed just because
//     Library Management (or even interlibrary loans) is switched on.
//   - A search result (see searchInterlibraryNetwork) carries only title/author/language/the
//     lending company's name/a copy count — never anything else from that company's catalog, and
//     never anything about its students, checkouts or holds.
//   - A request record (InterlibraryLoanRequestRecord) denormalizes title/author/language and
//     both companies' names onto itself at creation time specifically so neither side ever has
//     to read live data out of the other company's own documents to display or act on it later.
//   - The borrowing student's identity is never readable by the lending company at all — it's
//     this app's usual internal concern for who gets the book once it physically arrives.
// Lives in its own top-level Firestore collection (interlibraryLoanRequests), not nested under
// either company's document, since both companies need to read and write the same record.
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { getCompanyRecord, listCompanies } from './platform-repository.js';
import { createLmsRepository, computeLibraryAvailableCopies } from './repository.js';
import type { InterlibraryLoanRequestRecord, InterlibraryLoanStatus } from './contracts.js';

const INTERLIBRARY_LOAN_REQUESTS_COLLECTION_ID = 'interlibraryLoanRequests';

function getFirestoreClient(): Firestore {
  const app = getApps().length > 0 ? getApp() : initializeApp();
  return getFirestore(app);
}

function requestsCollection() {
  return getFirestoreClient().collection(INTERLIBRARY_LOAN_REQUESTS_COLLECTION_ID);
}

// resourceId -> count of this lending company's own requests currently in 'approved' or 'sent'
// status — these are committed-or-already-gone copies that have to come off that company's own
// availability (see computeLibraryAvailableCopies in repository.ts, which has no idea
// interlibrary loans exist) on top of its ordinary local checkouts. A single equality filter on
// a plain (non-collection-group) collection, same low-risk shape as every other Firestore query
// already in this codebase — the status/resourceId narrowing happens in memory afterward rather
// than risking a composite-index requirement for what's expected to be a small result set per
// company anyway.
export async function getActiveOutgoingInterlibraryLoanCounts(lendingCompanyId: string): Promise<Record<string, number>> {
  const snapshot = await requestsCollection().where('lendingCompanyId', '==', lendingCompanyId).get();
  const counts: Record<string, number> = {};
  for (const doc of snapshot.docs) {
    const request = doc.data() as InterlibraryLoanRequestRecord;
    if (request.status === 'approved' || request.status === 'sent') {
      counts[request.lendingResourceId] = (counts[request.lendingResourceId] ?? 0) + 1;
    }
  }
  return counts;
}

export type InterlibraryNetworkSearchResult = {
  lendingCompanyId: string;
  lendingCompanyName: string;
  resourceId: string;
  title: string;
  author: string;
  language: string;
  availableCopies: number;
};

// Reads every OTHER company's full LmsDataStore to find shareable books — not a cheap operation,
// but interlibrary loan search is an occasional, explicitly admin-triggered action (not something
// that rides along in every bootstrap call the way same-company data does), and this app runs at
// a "handful of companies" scale throughout (see every other company-listing operation in
// platform-repository.ts). A real collection-group query across every company's libraryResources
// would be cheaper, but risks needing a composite Firestore index this app has no mechanism to
// deploy ahead of time — reusing each company's own already-correct read()/
// computeLibraryAvailableCopies is the safer trade here.
export async function searchInterlibraryNetwork(query: string, excludeCompanyId: string): Promise<InterlibraryNetworkSearchResult[]> {
  const normalizedQuery = query.trim().toLowerCase();
  const companies = await listCompanies();
  const results: InterlibraryNetworkSearchResult[] = [];

  await Promise.all(companies
    .filter((company) => company.id !== excludeCompanyId)
    .map(async (company) => {
      const [data, outgoingLoans] = await Promise.all([
        createLmsRepository(company.id).read(),
        getActiveOutgoingInterlibraryLoanCounts(company.id),
      ]);
      const availableCopies = computeLibraryAvailableCopies(data);

      for (const resource of data.libraryResources) {
        if (resource.type !== 'book' || !resource.shareableForInterlibraryLoan) {
          continue;
        }
        if (
          normalizedQuery
          && !resource.title.toLowerCase().includes(normalizedQuery)
          && !resource.author.toLowerCase().includes(normalizedQuery)
        ) {
          continue;
        }

        const available = Math.max(0, (availableCopies[resource.id] ?? 0) - (outgoingLoans[resource.id] ?? 0));
        results.push({
          lendingCompanyId: company.id,
          lendingCompanyName: company.name,
          resourceId: resource.id,
          title: resource.title,
          author: resource.author,
          language: resource.language,
          availableCopies: available,
        });
      }
    }));

  return results.sort((left, right) => left.title.localeCompare(right.title));
}

export type InterlibraryLoanCreateError =
  | { errorCode: 'same-company' | 'borrowing-company-not-found' | 'lending-company-not-found' | 'student-not-found' | 'resource-not-found' | 'not-shareable' | 'no-copies-available' };

export async function createInterlibraryLoanRequest(
  borrowingCompanyId: string,
  borrowingStudentId: string,
  lendingCompanyId: string,
  lendingResourceId: string,
): Promise<InterlibraryLoanRequestRecord | InterlibraryLoanCreateError> {
  if (borrowingCompanyId === lendingCompanyId) {
    return { errorCode: 'same-company' };
  }

  const [borrowingCompany, lendingCompany, borrowingData, lendingData] = await Promise.all([
    getCompanyRecord(borrowingCompanyId),
    getCompanyRecord(lendingCompanyId),
    createLmsRepository(borrowingCompanyId).read(),
    createLmsRepository(lendingCompanyId).read(),
  ]);

  if (!borrowingCompany) {
    return { errorCode: 'borrowing-company-not-found' };
  }
  if (!lendingCompany) {
    return { errorCode: 'lending-company-not-found' };
  }
  if (!borrowingData.students.some((student) => student.id === borrowingStudentId)) {
    return { errorCode: 'student-not-found' };
  }

  const resource = lendingData.libraryResources.find((entry) => entry.id === lendingResourceId);
  if (!resource) {
    return { errorCode: 'resource-not-found' };
  }
  if (resource.type !== 'book' || !resource.shareableForInterlibraryLoan) {
    return { errorCode: 'not-shareable' };
  }

  const [availableCopies, outgoingLoans] = await Promise.all([
    computeLibraryAvailableCopies(lendingData),
    getActiveOutgoingInterlibraryLoanCounts(lendingCompanyId),
  ]);
  const available = (availableCopies[resource.id] ?? 0) - (outgoingLoans[resource.id] ?? 0);
  if (available <= 0) {
    return { errorCode: 'no-copies-available' };
  }

  const request: InterlibraryLoanRequestRecord = {
    id: `ill-request-${Date.now()}`,
    status: 'requested',
    borrowingCompanyId,
    borrowingCompanyName: borrowingCompany.name,
    borrowingStudentId,
    lendingCompanyId,
    lendingCompanyName: lendingCompany.name,
    lendingResourceId,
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

  await requestsCollection().doc(request.id).set(request);
  return request;
}

// Which side of a request the calling company is on, plus the record itself — the client uses
// callerRole to split "my requests" from "incoming requests" without needing to know its own
// company id at all. borrowingStudentId is stripped out whenever the caller is the lender: a
// lending company has no business knowing which specific student, at another company, this book
// is ultimately going to (see this module's own top-of-file comment) — only the two companies'
// names and the book matter to them.
export type InterlibraryLoanRequestView = Omit<InterlibraryLoanRequestRecord, 'borrowingStudentId'> & {
  callerRole: 'borrower' | 'lender';
  borrowingStudentId?: string;
};

// Both sides of a request only ever need "requests I made" + "requests made to me" — two plain
// equality queries merged in memory, rather than an OR query (Firestore's `Filter.or` exists but
// this avoids depending on it for what's expected to be a short list either way).
export async function listInterlibraryLoanRequestsForCompany(companyId: string): Promise<InterlibraryLoanRequestView[]> {
  const [asBorrower, asLender] = await Promise.all([
    requestsCollection().where('borrowingCompanyId', '==', companyId).get(),
    requestsCollection().where('lendingCompanyId', '==', companyId).get(),
  ]);

  const byId = new Map<string, InterlibraryLoanRequestRecord>();
  for (const doc of [...asBorrower.docs, ...asLender.docs]) {
    byId.set(doc.id, doc.data() as InterlibraryLoanRequestRecord);
  }

  return Array.from(byId.values())
    .sort((left, right) => right.requestedAt.localeCompare(left.requestedAt))
    .map((request): InterlibraryLoanRequestView => {
      if (request.borrowingCompanyId === companyId) {
        return { ...request, callerRole: 'borrower' };
      }
      const { borrowingStudentId: _borrowingStudentId, ...withoutStudent } = request;
      return { ...withoutStudent, callerRole: 'lender' };
    });
}

export type InterlibraryLoanActionError = { errorCode: 'not-found' | 'wrong-company' | 'invalid-status' | 'no-copies-available' };

async function getInterlibraryLoanRequest(requestId: string): Promise<InterlibraryLoanRequestRecord | null> {
  const snapshot = await requestsCollection().doc(requestId).get();
  return snapshot.exists ? (snapshot.data() as InterlibraryLoanRequestRecord) : null;
}

// decision/status transitions below are deliberately manual admin actions, same philosophy as
// every other circulation action in this app (see the Library Management System design
// decisions) — nothing here happens automatically. Each one checks that the COMPANY ACTING is
// the correct party for that transition, using the caller's own authenticated companyId (never a
// company id taken from the request body) — the same "never trust the client for authorization"
// rule attachRequestContext enforces everywhere else in this app.
export async function decideInterlibraryLoanRequest(requestId: string, actingCompanyId: string, decision: 'approved' | 'declined'): Promise<InterlibraryLoanRequestRecord | InterlibraryLoanActionError> {
  const request = await getInterlibraryLoanRequest(requestId);
  if (!request) {
    return { errorCode: 'not-found' };
  }
  if (request.lendingCompanyId !== actingCompanyId) {
    return { errorCode: 'wrong-company' };
  }
  if (request.status !== 'requested') {
    return { errorCode: 'invalid-status' };
  }

  if (decision === 'approved') {
    // Re-check availability right before committing — it may have changed since this request
    // was made (e.g. another pending request for the same book got approved first).
    const lendingData = await createLmsRepository(actingCompanyId).read();
    const resource = lendingData.libraryResources.find((entry) => entry.id === request.lendingResourceId);
    const availableCopies = computeLibraryAvailableCopies(lendingData);
    const outgoingLoans = await getActiveOutgoingInterlibraryLoanCounts(actingCompanyId);
    const available = resource ? (availableCopies[resource.id] ?? 0) - (outgoingLoans[resource.id] ?? 0) : 0;
    if (available <= 0) {
      return { errorCode: 'no-copies-available' };
    }
  }

  const updated: InterlibraryLoanRequestRecord = { ...request, status: decision, decidedAt: new Date().toISOString() };
  await requestsCollection().doc(requestId).set(updated);
  return updated;
}

export async function markInterlibraryLoanSent(requestId: string, actingCompanyId: string): Promise<InterlibraryLoanRequestRecord | InterlibraryLoanActionError> {
  const request = await getInterlibraryLoanRequest(requestId);
  if (!request) {
    return { errorCode: 'not-found' };
  }
  if (request.lendingCompanyId !== actingCompanyId) {
    return { errorCode: 'wrong-company' };
  }
  if (request.status !== 'approved') {
    return { errorCode: 'invalid-status' };
  }

  const updated: InterlibraryLoanRequestRecord = { ...request, status: 'sent', sentAt: new Date().toISOString() };
  await requestsCollection().doc(requestId).set(updated);
  return updated;
}

export async function markInterlibraryLoanReturned(requestId: string, actingCompanyId: string): Promise<InterlibraryLoanRequestRecord | InterlibraryLoanActionError> {
  const request = await getInterlibraryLoanRequest(requestId);
  if (!request) {
    return { errorCode: 'not-found' };
  }
  if (request.borrowingCompanyId !== actingCompanyId) {
    return { errorCode: 'wrong-company' };
  }
  if (request.status !== 'sent') {
    return { errorCode: 'invalid-status' };
  }

  const updated: InterlibraryLoanRequestRecord = { ...request, status: 'returned', returnedAt: new Date().toISOString() };
  await requestsCollection().doc(requestId).set(updated);
  return updated;
}

export async function closeInterlibraryLoanRequest(requestId: string, actingCompanyId: string): Promise<InterlibraryLoanRequestRecord | InterlibraryLoanActionError> {
  const request = await getInterlibraryLoanRequest(requestId);
  if (!request) {
    return { errorCode: 'not-found' };
  }
  if (request.lendingCompanyId !== actingCompanyId) {
    return { errorCode: 'wrong-company' };
  }
  if (request.status !== 'returned') {
    return { errorCode: 'invalid-status' };
  }

  const updated: InterlibraryLoanRequestRecord = { ...request, status: 'closed', closedAt: new Date().toISOString() };
  await requestsCollection().doc(requestId).set(updated);
  return updated;
}

export async function cancelInterlibraryLoanRequest(requestId: string, actingCompanyId: string): Promise<InterlibraryLoanRequestRecord | InterlibraryLoanActionError> {
  const request = await getInterlibraryLoanRequest(requestId);
  if (!request) {
    return { errorCode: 'not-found' };
  }
  if (request.borrowingCompanyId !== actingCompanyId) {
    return { errorCode: 'wrong-company' };
  }
  if (request.status !== 'requested' && request.status !== 'approved') {
    return { errorCode: 'invalid-status' };
  }

  const updated: InterlibraryLoanRequestRecord = { ...request, status: 'cancelled', cancelledAt: new Date().toISOString() };
  await requestsCollection().doc(requestId).set(updated);
  return updated;
}

// Re-exported only for type use at call sites (server.ts) that branch on status.
export type { InterlibraryLoanStatus };
