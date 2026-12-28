import { Injectable, computed, inject, signal } from '@angular/core';
import { finalize, firstValueFrom, interval, map, tap, throwError, type Observable } from 'rxjs';
import { LmsBackendService, type SubscriptionPlan } from './lms-backend.service';
import { getCurrentCompanyId, getCurrentSessionEmail, readCompanyScopedCache, writeCompanyScopedCache } from './company-scoped-storage';
import { combineDisplayName, readLmsSessionRecord } from './session-auth';
import type { StudentMessage } from './student-data.service';

export type ManagerPanel = 'dashboard' | 'requested-training' | 'mentorship' | 'messages' | 'idp' | 'performance' | 'succession';

export type ManagerProfile = {
  name: string;
  role: string;
  team: string;
  email: string;
  profileImageUrl: string | null;
};

export type SystemTrainingManager = {
  id: string;
  name: string;
  role: string;
  team: string;
  email: string;
};

export type TrainingManagerInput = Omit<SystemTrainingManager, 'id'>;

// Minimal, name/email-only directory of this company's admin users — used to populate the
// "who should mark this assignment" picker on an Assignment submission (see
// AssignmentSubmissionRecord.assignedReviewerId below). Server-derived only; never carries
// password/hash fields.
export type AdministratorDirectoryEntry = {
  id: string;
  name: string;
  email: string;
};

export type TrainingOfferingType = 'Course' | 'Programme';
export type LearningStatus = 'Completed' | 'In Progress' | 'Not Yet Started';
export type TrainingAssessmentType = 'Quiz' | 'Assignment' | 'Mentorship' | 'Read and Acknowledge';
export type TrainingContentKind = 'Video' | 'Assessment' | 'Document' | 'Scorm' | 'Survey';
export type TrainingQuestionType = 'Multiple Choice' | 'Short Answer' | 'Long Answer' | 'Document Upload' | 'True or False' | 'Matching';
export type SurveyQuestionType = 'Choice' | 'Checkboxes' | 'Text' | 'Rating' | 'Date' | 'File Upload';
export type TrainingIdpStatus = 'Not Started' | 'In Progress' | 'Completed' | 'On Hold';

export type StudentIdpEntry = {
  developmentNeed: string;
  plannedAction: string;
  supportRequired: string;
  dateCaptured: string;
  targetDate: string;
  status: TrainingIdpStatus;
};

export type StudentKpiScore = 1 | 2 | 3 | 4 | 5;

export type StudentKpiEntry = {
  id: string;
  // Visible columns: Key Result Area / Key Performance Indicator / Weight of KPI / Target /
  // Actual / Final Rating (overallScoring) / Comments.
  keyResultArea: string;
  kpi: string;
  weight: number;
  target: string;
  actual: string;
  comments: string;
  overallScoring: StudentKpiScore | null;
  // No longer independently editable — Manager/Employee/Overall Scoring collapsed into the single
  // Final Rating (overallScoring) column above. Kept (not removed) so historical data recorded
  // under the old three-way scoring model stays intact; nothing writes new values into these.
  managerScoring: StudentKpiScore | null;
  employeeScoring: StudentKpiScore | null;
  measure: string;
  dateOfReview: string;
  // Performance Gap Analysis — only meaningful once overallScoring lands at 1 or 2; captured here
  // rather than in a separate structure so it travels with the KPI row through the same save,
  // year-carry-forward, and read-only-past-year rules everything else on the row already follows.
  gapInitiative: string;
  gapComments: string;
  gapTargetDate: string;
};

export type TrainingAssessment = {
  title: string;
  type: TrainingAssessmentType;
};

export type TrainingContentItem = {
  id: string;
  kind: TrainingContentKind;
  title: string;
  assessmentType: TrainingAssessmentType | null;
  passMarkPercentage?: number;
  maxAttempts?: number;
  resourceLink: string;
  uploadedFileName: string;
  uploadedFileDataUrl?: string;
  convertedPdfUrl?: string;
  requiresAcknowledgement?: boolean;
  allowDownload?: boolean;
  /** Real video length in seconds, captured client-side when a video file is uploaded.
   *  Drives the dashboard's "Total Hours Spent" estimate for this step instead of a flat guess. */
  durationSeconds?: number;
  questions: TrainingAssessmentQuestion[];
  surveyQuestions: SurveyQuestion[];
  // Video only — see VideoCheckpoint's own comment.
  checkpoints?: VideoCheckpoint[];
};

export type SurveyQuestionOption = {
  text: string;
};

export type SurveyQuestion = {
  id: string;
  prompt: string;
  questionType: SurveyQuestionType;
  required: boolean;
  options: SurveyQuestionOption[];
  allowLongAnswer: boolean;
  ratingScale: number;
};

export type SurveyAnswer = {
  questionId: string;
  prompt: string;
  questionType: SurveyQuestionType;
  selectedOptions: string[];
  textResponse: string;
  ratingValue: number | null;
  // Snapshot of the question's rating scale at submission time — see the matching field on the
  // server's SurveyAnswerRecord for why (an admin editing the scale later mustn't retroactively
  // reinterpret an already-recorded rating). Optional: older records won't have it.
  ratingScale?: number;
  dateResponse: string;
  fileName: string;
  fileDataUrl: string;
};

export type SurveySubmissionRecord = {
  id: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  courseId?: string;
  offeringId: string;
  offeringTitle: string;
  contentItemId: string;
  surveyTitle: string;
  answers: SurveyAnswer[];
  submittedAt: string;
};

export type TrainingAssessmentQuestion = {
  // Optional: see the matching field on the server's TrainingAssessmentQuestion for why a
  // persisted id matters (Assignment/Mentorship submission identity surviving question deletion).
  id?: string;
  prompt: string;
  questionType: TrainingQuestionType;
  points: number;
  choices: TrainingAssessmentChoice[];
  matchingPairs: TrainingMatchingPair[];
  dragAndDropEnabled: boolean;
  attachmentFileName: string;
  attachmentDataUrl?: string;
};

export type TrainingAssessmentChoice = {
  text: string;
  points: number;
  isCorrect: boolean;
};

export type VideoCheckpointChoice = {
  id: string;
  text: string;
  isCorrect: boolean;
};

// Pauses a natively-played video at timestampSeconds and requires a correct answer before
// playback can resume — see the matching server contract's own comment for the full reasoning
// (not scored/submitted, isCorrect ships to the client unmasked — a comprehension nudge, not a
// graded assessment). Only Multiple Choice/True or False, single correct choice each.
export type VideoCheckpoint = {
  id: string;
  timestampSeconds: number;
  prompt: string;
  questionType: 'Multiple Choice' | 'True or False';
  choices: VideoCheckpointChoice[];
};

export type TrainingMatchingPair = {
  prompt: string;
  answer: string;
};

type LearnerSubmissionResult =
  | { ok: true }
  | { ok: false; message: string };

export type TrainingOffering = {
  id: string;
  title: string;
  type: TrainingOfferingType;
  category: string;
  description: string;
  // Legacy/frozen: deadlines are now set per student at assignment time
  // (EnrollmentStudent.assignedOfferingDeadlines) — never edited from Course Studio anymore. Kept
  // only as the fallback for an offering assigned before that field existed.
  completionDeadline: string;
  thumbnailDataUrl: string | null;
  contentItems: TrainingContentItem[];
  createdOn: string;
  status: 'Published' | 'Draft';
  // Links this course to a TrainingProgrammeRecord — unrelated to `type` above (see the server
  // contract's own comment on this same field for the full "why").
  trainingProgrammeId?: string;
  // Feeds the Super Admin Reporting tab's "total training hours completed" column — see the
  // server contract's own comment on this same field for the full "why".
  durationHours?: number;
  // Whether a student automatically gets a certificate on completion — see the server contract's
  // own comment on this same field. Undefined/missing means true (every course issued one
  // unconditionally before this toggle existed).
  certificateEnabled?: boolean;
};

export type TrainingOfferingUpdate = {
  id: string;
  title: string;
  type: TrainingOfferingType;
  category: string;
  description: string;
  // Legacy/frozen (see TrainingOffering.completionDeadline above) — omitted means "leave the
  // current value alone."
  completionDeadline?: string;
  status: TrainingOffering['status'];
  thumbnailDataUrl: string | null;
  contentItems?: TrainingContentItem[];
  trainingProgrammeId?: string;
  durationHours?: number;
  certificateEnabled?: boolean;
};

export type EnrollmentStudent = {
  id: string;
  name: string;
  surname: string;
  group: string;
  dateEnrolled: string;
  deadlineDate: string;
  email: string;
  jobTitle: string;
  idNumber: string;
  activeStatus: 'Active' | 'Inactive';
  department: string;
  lineManager: string;
  lineManagerId?: string;
  status: LearningStatus;
  assignedOfferingIds: string[];
  // Per-student, per-course deadline set at assignment time — see resolveAssignmentState. An
  // offering assigned before this field existed has no entry here; falls back to that offering's
  // own (now legacy) completionDeadline.
  assignedOfferingDeadlines?: Record<string, string>;
  role: 'student' | 'manager';
  isAdmin: boolean;
  ofoCode?: string;
  race?: string;
  gender?: string;
  municipality?: string;
  dateOfBirth?: string;
  nqfLevel?: string;
  disability?: 'Yes' | 'No';
  // Only meaningful when disability is 'Yes' — left blank/ignored otherwise, same as the SETA
  // reporting templates only ever ask for this alongside a 'Yes' disability status.
  disabilityType?: string;
  idDocumentFileName?: string;
  idDocumentUrl?: string;
  qualification?: string;
  qualificationCertificateFileName?: string;
  qualificationCertificateUrl?: string;
  employmentType?: 'Employed' | 'Unemployed';
  agreementDocumentFileName?: string;
  agreementDocumentUrl?: string;
};

export type EnrollmentStudentInput = Omit<EnrollmentStudent, 'id' | 'status' | 'assignedOfferingIds' | 'jobTitle' | 'idNumber' | 'lineManager' | 'activeStatus'> & {
  jobTitle?: string;
  idNumber?: string;
  lineManager?: string;
  // Optional (unlike the base EnrollmentStudent type) so a bulk-upload row from a file missing
  // this column can omit it entirely and fall through to "keep the existing value" — see
  // buildBulkUploadRow's own comment for why defaulting an absent column to 'Active' was a bug.
  activeStatus?: 'Active' | 'Inactive';
};

export type ManagerDashboardCard = {
  label: string;
  value: string;
  detail: string;
  accent: string;
};

export type LearningActivityItem = {
  label: LearningStatus;
  count: number;
  color: string;
};

export type ManagerMessage = {
  id: string;
  sender: string;
  subject: string;
  preview: string;
  body: string;
  time: string;
  unread: boolean;
  replies: ManagerMessageReply[];
};

export type ManagerMessageReply = {
  id: string;
  sender: string;
  body: string;
  time: string;
  authorType: 'manager' | 'contact';
  deliveryState?: 'Sent' | 'Delivered';
};

export type SubmissionReviewStatus = 'Pending Review' | 'Approved' | 'Needs Revision';
export type MentorshipReviewStatus = SubmissionReviewStatus;
export type AssignmentReviewStatus = SubmissionReviewStatus;

export type ExternalTrainingRequestStatus = SubmissionReviewStatus;

// Admin-configurable required sign-off counts for the KPI-rating and training-request approval
// chains — see Admin > Approval & Reporting Settings. Both default to 1, which reproduces the
// pre-chain single-approver behavior exactly (no "Submit for Approval" action, no chain badge).
export type ApprovalWorkflowSettings = {
  kpiApproversRequired: number;
  trainingApproversRequired: number;
};

// One shared certificate design per company (Course Studio > Certificate Template), used by
// every course with certificateEnabled on TrainingOffering below. Every field defaults to
// reproducing the certificate's original fixed design exactly — see certificate-template.ts.
export type CertificateTemplateSettings = {
  titleText: string;
  accentColor: string;
  backgroundColor: string;
  textColor: string;
  brandText: string;
  signatoryName: string;
  signatoryTitle: string;
};

// One completed step in either approval chain below.
export type ApprovalChainStep = {
  approverId: string;
  approverName: string;
  approverEmail: string;
  decidedAt: string;
};

export type KpiApprovalStatus = 'Pending Approval' | 'Approved' | 'Needs Revision';

// A sign-off in progress (or resolved) on an entire KPI table for one review year — see
// TrainingManagerDataService.kpiApprovalForStudent. Absent/null whenever kpiApproversRequired is 1
// (the default) or nobody has submitted the table for approval yet.
export type KpiApprovalRecord = {
  status: KpiApprovalStatus;
  approvalHistory: ApprovalChainStep[];
  currentApproverId: string;
  currentApproverName: string;
  currentApproverEmail: string;
  approvalsRequired: number;
};

export type ExternalTrainingRequestRecord = {
  id: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  courseName: string;
  provider: string;
  trainingType: 'Accredited' | 'Workshop/Seminar' | 'Informal Training' | 'Short Course';
  alignedToIdp: 'Yes' | 'No';
  trainingStartDate: string;
  trainingEndDate: string;
  courseCost: string;
  additionalCostRequired: 'Yes' | 'No';
  travelCost: string;
  examCost: string;
  accommodationCost: string;
  approvingManagerId: string;
  approvingManagerName: string;
  approvingManagerEmail: string;
  invoiceFileName: string;
  invoiceDataUrl: string;
  brochureFileName: string;
  brochureDataUrl: string;
  proofOfPaymentFileName: string;
  proofOfPaymentUrl: string;
  certificateFileName: string;
  certificateUrl: string;
  submittedAt: string;
  status: ExternalTrainingRequestStatus;
  reviewerName: string | null;
  reviewerFeedback: string;
  reviewedAt: string | null;
  // Multi-approver chain (see ApprovalWorkflowSettings.trainingApproversRequired) — optional so a
  // request from before this feature (or saved while the setting is 1) reads identically to
  // today's single-approver behavior; approvingManagerId/Name/Email above still always means "the
  // current, first, or only approver" either way.
  approvalHistory?: ApprovalChainStep[];
  approvalsRequired?: number;
};

export type ExternalTrainingRequestCreateInput = {
  studentId: string;
  studentName: string;
  studentEmail: string;
  courseName: string;
  provider: string;
  trainingType: 'Accredited' | 'Workshop/Seminar' | 'Informal Training' | 'Short Course';
  alignedToIdp: 'Yes' | 'No';
  trainingStartDate: string;
  trainingEndDate: string;
  courseCost: string;
  additionalCostRequired: 'Yes' | 'No';
  travelCost: string;
  examCost: string;
  accommodationCost: string;
  approvingManagerId: string;
  invoiceFileName: string;
  invoiceDataUrl: string;
  brochureFileName: string;
  brochureDataUrl: string;
};

export type ExternalTrainingRequestUpdateInput = ExternalTrainingRequestCreateInput & {
  requestId: string;
};

export type ExternalTrainingRequestReviewInput = {
  requestId: string;
  reviewerName: string;
  status: ExternalTrainingRequestStatus;
  feedback?: string;
  // Required only when approving a non-final step (approvalHistory.length + 1 <
  // approvalsRequired) — picks who reviews next. Ignored on a reject or a final approval.
  nextApproverId?: string;
};

export type ExternalTrainingRequestDocumentsInput = {
  requestId: string;
  invoiceFileName?: string;
  invoiceDataUrl?: string;
  proofOfPaymentFileName?: string;
  proofOfPaymentUrl?: string;
  certificateFileName?: string;
  certificateUrl?: string;
};

export type SuccessionReadinessRating = 'Ready Now' | 'Ready in 1-2 Years' | 'Ready in 3+ Years';
export type SuccessionNominationStatus = 'Draft' | 'Active' | 'Withdrawn';

export type SuccessionRoleRecord = {
  id: string;
  title: string;
  department: string;
  ownerManagerId: string;
  incumbentStudentId: string;
  createdOn: string;
};

export type SuccessionRoleInput = {
  incumbentStudentId: string;
};

export type SuccessionRoleUpdateInput = {
  title: string;
  department: string;
  incumbentStudentId: string;
};

// A flat, admin-owned directory — no ownership/relation to any other record. Deliberately not
// linked to the separate, pre-existing free-text `provider` field on ExternalTrainingRequest.
export type TrainingProviderRecord = {
  id: string;
  name: string;
  providerType: 'Accredited' | 'Internal' | 'Vendor' | 'Higher Education Institution';
  setaAccreditationNumber: string;
  accreditationStatus: 'Active' | 'Expired' | 'Pending' | 'Not Required';
  accreditationExpiryDate: string;
  bbbeeLevel: string;
  primaryContactName: string;
  email: string;
  phone: string;
  address: string;
  website: string;
  createdOn: string;
};

export type TrainingProviderInput = Omit<TrainingProviderRecord, 'id' | 'createdOn'>;

// A second flat, admin-owned directory — see the server contract's own comment for why
// providerIds/linked-courses are handled the way they are (a real field here, vs. a computed
// filter over offerings for the reverse direction).
export type TrainingProgrammeRecord = {
  id: string;
  name: string;
  code: string;
  category: string;
  description: string;
  learningOutcomes: string;
  accredited: 'Yes' | 'No';
  accreditingBody: string;
  unitStandardOrQualificationId: string;
  nqfLevel: string;
  credits: number | null;
  cpdPoints: number | null;
  prerequisites: string;
  duration: string;
  assessmentMethod: string;
  providerIds: string[];
  status: 'Active' | 'Draft' | 'Archived' | 'Under Review';
  versionRevisionDate: string;
  owner: string;
  createdOn: string;
};

export type TrainingProgrammeInput = Omit<TrainingProgrammeRecord, 'id' | 'createdOn'>;

// Library Management: a separate add-on module (see libraryManagementEnabled below), not one of
// plan-features.ts's gates. A flat, admin-owned catalog spanning three resource types — same
// shape/reasoning as TrainingProviderRecord above, widened from the original books-only catalog
// to back the student-facing search & discovery screen.
export type LibraryResourceType = 'book' | 'electronic-resource' | 'research-material';

// totalCopies/link are mutually exclusive by type (never both populated) but kept as plain
// nullable fields rather than a discriminated union, same flat-shape convention as
// TrainingProgrammeRecord.credits above. A 'book' uses totalCopies and checks in/out via
// LibraryCheckoutRecord below; an 'electronic-resource' or 'research-material' uses link instead
// — always open to everyone, nothing to check out. "Available copies" for a book is never stored
// here; it rides along separately as libraryAvailableCopies (see LmsBootstrapResponse), derived
// server-side from totalCopies minus active checkouts so it can't drift out of sync.
export type LibraryResourceRecord = {
  id: string;
  type: LibraryResourceType;
  title: string;
  author: string;
  language: string;
  totalCopies: number | null;
  link: string | null;
  // Where this item is physically shelved (e.g. "Main Library, Shelf B3") — only ever set for a
  // 'book'; shown to students alongside the available-copies count on the catalog search card.
  location: string;
  // One of the fixed LIBRARY_GENRES (e.g. "Romance", "Science Fiction") — drives both the
  // student's interest picker (see student-profile.component.ts's libraryInterestOptions) and
  // "suggest a book for me". Distinct from classification below, which is a bibliographic
  // code/subject heading, not a reader-facing genre.
  genre: string;
  // Cataloguing fields — a simplified bibliographic set (ISBN/ISSN, publisher, publication year,
  // edition, classification/subject), all free text/optional. isbn doubles as ISSN.
  isbn: string;
  publisher: string;
  publicationYear: number | null;
  edition: string;
  classification: string;
  // The value a barcode scanner reads for this item — unique per company when non-empty (see
  // library-barcode-scanner.component.ts). Empty string if none assigned.
  barcode: string;
  // Interlibrary loans: opts this book into visibility for other companies' interlibrary loan
  // search (see InterlibraryLoanRequestRecord below) — false by default, only ever meaningful
  // for type === 'book'.
  shareableForInterlibraryLoan: boolean;
  // RDA's three "3M" elements (content/media/carrier type) — free text, all optional/blank.
  contentType: string;
  mediaType: string;
  carrierType: string;
  // Authority control — links to LibraryAuthorityRecord entries below rather than storing the
  // heading text directly (see that type's own comment for why).
  subjectHeadingIds: string[];
  authorAuthorityId: string | null;
  createdOn: string;
};

export type LibraryResourceInput = Omit<LibraryResourceRecord, 'id' | 'createdOn'>;

// Authority control for the library catalog — see the server's identical LibraryAuthorityRecord
// for the full reasoning (one canonical "preferred heading" record every resource links to,
// rather than free-text names/subjects that drift into near-duplicates across the catalog).
export type LibraryAuthorityType = 'author' | 'subject';
export type LibraryAuthorityHeadingType = 'topical' | 'name' | 'geographic' | 'genreForm';
export type LibraryAuthoritySource = 'local' | 'lcsh' | 'lcnaf';

export type LibraryAuthorityRecord = {
  id: string;
  type: LibraryAuthorityType;
  headingType: LibraryAuthorityHeadingType | null;
  preferredTerm: string;
  variants: string[];
  source: LibraryAuthoritySource;
  sourceUri: string | null;
  createdOn: string;
};

export type LibraryAuthorityInput = Omit<LibraryAuthorityRecord, 'id' | 'createdOn'>;

// One hit from the live Library of Congress lookup (GET /api/library/authorities/lookup) —
// not yet a saved LibraryAuthorityRecord until the admin chooses to import it.
export type LibraryAuthorityLookupResult = {
  preferredTerm: string;
  sourceUri: string;
  variants: string[];
};

// A physical branch of this one company's library — see the server's identical LibraryBranchRecord
// (contracts.ts) for the full reasoning. Supersedes the fixed LIBRARY_LOCATIONS city list this
// module used to export.
export type LibraryBranchRecord = {
  id: string;
  name: string;
  address: string;
  createdOn: string;
};

export type LibraryBranchInput = Omit<LibraryBranchRecord, 'id' | 'createdOn'>;

export type LibraryBranchTransferStatus = 'requested' | 'completed' | 'cancelled';

export type LibraryBranchTransferRecord = {
  id: string;
  resourceId: string;
  copyId: string;
  fromBranchId: string;
  toBranchId: string;
  status: LibraryBranchTransferStatus;
  notes: string;
  requestedAt: string;
  completedAt: string | null;
};

export type LibraryBranchTransferInput = {
  copyId: string;
  toBranchId: string;
  notes: string;
};

// Security audit trail — mirrors the server's identical AuditLogEntry (contracts.ts). Admin-only,
// see LmsBootstrapResponse.auditLogs' own comment in lms-backend.service.ts.
export type AuditLogEntry = {
  id: string;
  action: string;
  actorEmail: string | null;
  actorRole: 'administrator' | 'training-manager' | 'student' | null;
  summary: string;
  entityType?: string | null;
  entityId?: string | null;
  createdAt: string;
};

// Self-service MFA management (see server/src/contracts.ts's identical types). These don't ride
// along in bootstrap — fetched on demand from the Settings panel, same as HR integration config.
export type MfaStatusResponse = {
  enabled: boolean;
};

export type MfaEnrollmentStartResponse = {
  secretBase32: string;
  qrCodeDataUrl: string;
  issuer: string;
  accountLabel: string;
};

export type MfaEnrollmentConfirmResponse = {
  status: 'confirmed';
  backupCodes: string[];
};

export type MfaDisableResponse = {
  status: 'disabled';
};

export type LibraryCheckoutStatus = 'checked-out' | 'returned';

export type LibraryFineStatus = 'none' | 'owed' | 'waived' | 'paid';

export type LibraryCheckoutRecord = {
  id: string;
  bookId: string;
  studentId: string;
  status: LibraryCheckoutStatus;
  // The LibraryBranchRecord id the book physically left from — see the server's identical field
  // comment (contracts.ts) for why this is a circulation record, not a copy move.
  branchId: string;
  checkedOutAt: string;
  returnedAt: string | null;
  // The branch the book was physically handed back to — can differ from branchId (a patron can
  // return at a different branch than they borrowed from). null until returned.
  returnedBranchId: string | null;
  // Bare "YYYY-MM-DD" — "overdue" is derived client-side by comparing this to today, never stored.
  dueDate: string;
  // Circulation and user services' fines — deliberately manual, admin-entered.
  fineAmount: number;
  fineStatus: LibraryFineStatus;
};

export type LibraryHoldStatus = 'pending' | 'fulfilled' | 'cancelled';

// Circulation and user services' "holds" (= "bookings") — admin-only, same reasoning as
// LibraryCheckoutRecord: there's no student-facing request action.
export type LibraryHoldRecord = {
  id: string;
  bookId: string;
  studentId: string;
  status: LibraryHoldStatus;
  createdAt: string;
  fulfilledAt: string | null;
  cancelledAt: string | null;
  checkoutId: string | null;
};

export type InterlibraryLoanStatus = 'requested' | 'approved' | 'declined' | 'sent' | 'returned' | 'closed' | 'cancelled';

// Interlibrary loans: one company borrows a book from another company's catalog on behalf of one
// of its own students — the one deliberate, narrow exception to this app's usual per-company
// data isolation (see the server's interlibrary-loan-repository.ts for exactly what crosses the
// company boundary and why). Never rides along in bootstrap, unlike the rest of Library
// Management — loaded on demand (see TrainingManagerDataService.loadInterlibraryLoanRequests).
export type InterlibraryLoanRequestRecord = {
  id: string;
  status: InterlibraryLoanStatus;
  // Which side of this request the current company is on — lets the UI split "my requests" from
  // "incoming requests" without needing to know its own company id. Always 'borrower' on the
  // record handed back by createInterlibraryLoanRequest (the creator always is one); set by the
  // server on every record returned by loadInterlibraryLoanRequests.
  callerRole: 'borrower' | 'lender';
  borrowingCompanyId: string;
  borrowingCompanyName: string;
  // Absent when callerRole === 'lender' — the lending company never gets to see which specific
  // student, at another company, a book is ultimately going to.
  borrowingStudentId?: string;
  lendingCompanyId: string;
  lendingCompanyName: string;
  lendingResourceId: string;
  title: string;
  author: string;
  language: string;
  requestedAt: string;
  decidedAt: string | null;
  sentAt: string | null;
  returnedAt: string | null;
  closedAt: string | null;
  cancelledAt: string | null;
  notes: string;
};

// One row in an interlibrary loan search result — deliberately only this much of another
// company's catalog (see searchInterlibraryNetwork's own comment server-side).
export type InterlibraryNetworkSearchResult = {
  lendingCompanyId: string;
  lendingCompanyName: string;
  resourceId: string;
  title: string;
  author: string;
  language: string;
  availableCopies: number;
};

// Acquisitions: a flat, admin-owned, purely financial/procurement set of directories — no
// student or cross-company complexity at all, unlike circulation/interlibrary loans above.
export type LibrarySupplierRecord = {
  id: string;
  name: string;
  contactName: string;
  email: string;
  phone: string;
  notes: string;
  createdOn: string;
};

export type LibrarySupplierInput = Omit<LibrarySupplierRecord, 'id' | 'createdOn'>;

// "Spent" against a budget is derived client-side (see AdminProfileComponent's own
// libraryBudgetSpend) by summing orders/subscriptions that reference it — never stored here.
export type LibraryBudgetRecord = {
  id: string;
  label: string;
  allocatedAmount: number;
  notes: string;
  createdOn: string;
};

export type LibraryBudgetInput = Omit<LibraryBudgetRecord, 'id' | 'createdOn'>;

export type LibraryOrderStatus = 'ordered' | 'received' | 'cancelled';

export type LibraryOrderRecord = {
  id: string;
  title: string;
  supplierId: string;
  budgetId: string | null;
  // Optional link to an existing catalog resource — see the server's identical field comment
  // (contracts.ts). Lets receiveLibraryOrder add the received quantity to that resource's
  // totalCopies and create tracked copies for it at a chosen branch.
  resourceId: string | null;
  quantity: number;
  unitCost: number;
  status: LibraryOrderStatus;
  orderedOn: string;
  receivedOn: string | null;
  notes: string;
  createdOn: string;
};

export type LibraryOrderInput = Omit<LibraryOrderRecord, 'id' | 'receivedOn' | 'createdOn'>;

export type LibrarySubscriptionStatus = 'active' | 'cancelled' | 'expired';

export type LibrarySubscriptionRecord = {
  id: string;
  title: string;
  supplierId: string | null;
  budgetId: string | null;
  cost: number;
  renewalPeriod: string;
  startDate: string;
  renewalDate: string;
  status: LibrarySubscriptionStatus;
  notes: string;
  createdOn: string;
};

export type LibrarySubscriptionInput = Omit<LibrarySubscriptionRecord, 'id' | 'createdOn'>;

export type LegalDepositStatus = 'pending' | 'received' | 'waived';

export type LegalDepositRecord = {
  id: string;
  title: string;
  publisherName: string;
  expectedCopies: number;
  dueDate: string;
  status: LegalDepositStatus;
  receivedOn: string | null;
  linkedResourceId: string | null;
  notes: string;
  createdOn: string;
};

export type LegalDepositInput = Omit<LegalDepositRecord, 'id' | 'receivedOn' | 'createdOn'>;

export type LibrarySerialRecord = {
  id: string;
  title: string;
  publisherName: string;
  issn: string;
  frequency: string;
  notes: string;
  createdOn: string;
};

export type LibrarySerialInput = Omit<LibrarySerialRecord, 'id' | 'createdOn'>;

export type LibrarySerialIssueStatus = 'expected' | 'received' | 'claimed';

export type LibrarySerialIssueRecord = {
  id: string;
  serialId: string;
  issueLabel: string;
  expectedDate: string;
  status: LibrarySerialIssueStatus;
  receivedDate: string | null;
  notes: string;
  createdOn: string;
};

export type LibrarySerialIssueInput = Omit<LibrarySerialIssueRecord, 'id' | 'receivedDate' | 'createdOn'>;

export type LibraryDigitalRepositoryItemRecord = {
  id: string;
  title: string;
  description: string;
  fileName: string;
  fileUrl: string;
  filePath: string;
  fileType: string;
  uploadedOn: string;
};

export type LibraryDigitalRepositoryItemInput = Omit<LibraryDigitalRepositoryItemRecord, 'id' | 'uploadedOn'>;

export type LibraryAnnouncementRecord = {
  id: string;
  title: string;
  message: string;
  createdOn: string;
};

export type LibraryAnnouncementInput = Omit<LibraryAnnouncementRecord, 'id' | 'createdOn'>;

export type LibraryCalendarEventRecord = {
  id: string;
  title: string;
  date: string;
  description: string;
  createdOn: string;
};

export type LibraryCalendarEventInput = Omit<LibraryCalendarEventRecord, 'id' | 'createdOn'>;

export type LibraryHelpReplyRecord = {
  id: string;
  sender: string;
  body: string;
  time: string;
  authorType: 'student' | 'contact';
};

export type LibraryHelpTicketRecord = {
  id: string;
  studentId: string;
  studentName: string;
  subject: string;
  preview: string;
  body: string;
  time: string;
  unread: boolean;
  status: 'open' | 'resolved';
  replies: LibraryHelpReplyRecord[];
};

export type LibraryHelpTicketInput = {
  subject: string;
  body: string;
};

// The fixed set of genres/topics a resource's genre can be set to — free text would let the same
// genre get spelled differently across resources ("Sci-Fi" vs "Science Fiction"), fragmenting both
// the student's interest picker (see LibraryResourceRecord.genre/student-profile.component.ts's
// libraryInterestOptions) and the "suggest a book for me" matching that reads off it.
export const LIBRARY_GENRES: readonly string[] = [
  'Adventure', 'Art & Design', 'Biography & Memoir', 'Business & Finance', "Children's",
  'Classic Literature', 'Comedy', 'Cooking & Food', 'Drama', 'Education & Reference', 'Fantasy',
  'General Fiction', 'Health & Wellness', 'Historical Fiction', 'History', 'Horror', 'Mystery',
  'Non-Fiction', 'Philosophy', 'Poetry', 'Politics & Society', 'Religion & Spirituality', 'Romance',
  'Science', 'Science Fiction', 'Self-Help', 'Technology', 'Thriller', 'Travel', 'True Crime',
  'Young Adult',
];

export type LibraryItemCopyCondition = 'good' | 'damaged' | 'lost' | 'disposed';

export type LibraryItemCopyRecord = {
  id: string;
  resourceId: string;
  copyNumber: string;
  location: string;
  condition: LibraryItemCopyCondition;
  notes: string;
  createdOn: string;
};

export type LibraryItemCopyInput = Omit<LibraryItemCopyRecord, 'id' | 'createdOn'>;

export type LibraryStockTakeStatus = 'in-progress' | 'completed';

export type LibraryStockTakeRecord = {
  id: string;
  label: string;
  startedOn: string;
  completedOn: string | null;
  status: LibraryStockTakeStatus;
  notes: string;
  createdOn: string;
};

export type LibraryStockTakeInput = {
  label: string;
  notes: string;
};

export type LibraryStockTakeEntryResult = 'pending' | 'found' | 'not-found';

export type LibraryStockTakeEntryRecord = {
  id: string;
  stockTakeId: string;
  copyId: string;
  result: LibraryStockTakeEntryResult;
  checkedOn: string | null;
};

export type SuccessionDevelopmentAction = {
  id: string;
  description: string;
  status: TrainingIdpStatus;
  targetDate?: string;
};

export type SuccessionCompetencyGap = {
  id: string;
  competency: string;
  notes?: string;
  developmentActions: SuccessionDevelopmentAction[];
};

export type SuccessorNominationRecord = {
  id: string;
  roleId: string;
  successorStudentId: string;
  nominatedByManagerId: string;
  readinessRating: SuccessionReadinessRating;
  readinessRationale?: string;
  competencyGaps: SuccessionCompetencyGap[];
  status: SuccessionNominationStatus;
  createdOn: string;
  updatedOn: string;
  activatedOn?: string;
  withdrawnOn?: string;
};

export type SuccessorNominationCreateInput = {
  roleId: string;
  successorStudentId: string;
  readinessRating: SuccessionReadinessRating;
  readinessRationale?: string;
};

export type SuccessorNominationUpdateInput = {
  readinessRating: SuccessionReadinessRating;
  readinessRationale?: string;
  competencyGaps: SuccessionCompetencyGap[];
};

export type MentorshipAssignmentRecord = {
  id: string;
  menteeId: string;
  menteeName: string;
  menteeSurname: string;
  mentorshipStartDate: string;
  jobTitle: string;
  mentorName: string;
  mentorSurname: string;
};

export type MentorshipSubmissionRecord = {
  id: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  courseId?: string;
  offeringId: string;
  offeringTitle: string;
  assessmentId?: string;
  assessmentStepId?: string;
  assessmentTitle: string;
  mentorName: string;
  sessionDate: string;
  actionPlan: string;
  attemptsUsed?: number;
  submittedAt: string;
  status: MentorshipReviewStatus;
  reviewerName: string | null;
  reviewerFeedback: string;
  reviewedAt: string | null;
};

export type AssignmentSubmissionRecord = {
  id: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  courseId?: string;
  offeringId: string;
  offeringTitle: string;
  assessmentId?: string;
  assessmentStepId?: string;
  assessmentTitle: string;
  questionType: 'Short Answer' | 'Long Answer' | 'Document Upload';
  responseText: string;
  documentFileName: string;
  documentDataUrl: string;
  possiblePoints: number;
  attemptsUsed?: number;
  awardedPoints: number | null;
  submittedAt: string;
  status: AssignmentReviewStatus;
  reviewerName: string | null;
  reviewerFeedback: string;
  reviewedAt: string | null;
  // Optional: the specific admin the student chose to mark this submission. Unset means today's
  // behavior — any administrator/training-manager may review it.
  assignedReviewerId?: string;
  assignedReviewerName?: string;
  assignedReviewerEmail?: string;
};

@Injectable({ providedIn: 'root' })
export class TrainingManagerDataService {
  private static readonly offeringsStorageKey = 'lms-app.offerings';
  private static readonly studentsStorageKey = 'lms-app.students';
  private static readonly assignmentSubmissionsStorageKey = 'lms-app.assignment-submissions';
  private static readonly idpEntriesByStudentStorageKey = 'lms-app.idp-entries-by-student';
  private static readonly kpiEntriesByStudentStorageKey = 'lms-app.kpi-entries-by-student';

  private readonly backend = inject(LmsBackendService);
  private backendHydrated = false;

  // Every load*/save* pair below (offerings, students, assignment submissions, IDP/KPI entries)
  // used to read/write these keys directly as bare arrays/objects — a real cross-tenant leak: the
  // keys are global, not scoped by company, so a browser that had ever logged into Company A would
  // still have A's cached students sitting under the same key Company B's session reads from.
  // mergeServerAuthoritative below deliberately re-adds any cached record the backend doesn't
  // recognize (to survive a write that failed or hasn't propagated yet) — exactly the mechanism
  // that made A's cached students reappear as "not yet synced" the moment B's
  // (much shorter, or empty) real roster came back from the backend. And the bootstrap fetch's own
  // error handler falls back to this cache with NO server check at all if the request fails outright.
  // Fixed via company-scoped-storage.ts's readCompanyScopedCache/writeCompanyScopedCache, shared
  // with student-data.service.ts and the two student-side components with their own local caches —
  // see that module's own header comment for the full write-up.

  /** Becomes true once offerings have been loaded from the backend (or its cache).
   *  Used by StudentDataService to avoid syncing courses before real data is available, and by
   *  admin/training-manager/student profile shells to gate their own initial render (see
   *  pageLoading in each of those components). */
  private readonly offeringsHydratedSignal = signal(false);
  readonly offeringsHydrated = this.offeringsHydratedSignal.asReadonly();
  // Guards hydrateFromCurrentSession() against overlapping calls — without it, a component's
  // ngOnInit calling refreshForCurrentSession() while the constructor's own initial fetch is
  // still in flight would fire a redundant second bootstrap request.
  private hydrationInFlight = false;
  // The constructor's own message/bootstrap polling intervals must start exactly once for the
  // life of this (app-lifetime singleton) service — refreshForCurrentSession() re-runs the same
  // hydration path on every profile-shell mount, and re-subscribing interval() on each of those
  // would stack up more and more duplicate polls for as long as the tab stays open.
  private bootstrapPollingStarted = false;

  private readonly offeringsSignal = signal<TrainingOffering[]>([]);
  private readonly trainingManagersSignal = signal<SystemTrainingManager[]>([]);
  private readonly administratorsSignal = signal<AdministratorDirectoryEntry[]>([]);
  readonly administrators = this.administratorsSignal.asReadonly();
  // The current company's subscription plan, for hiding plan-gated nav items (see
  // plan-features.ts). Set from bootstrap's own response, not persisted/cached locally like the
  // rest of this service's signals — always fresh from whatever the server just returned.
  private readonly planSignal = signal<SubscriptionPlan | null>(null);
  readonly plan = this.planSignal.asReadonly();
  // Whether this company's plan is 'library' — same "set from bootstrap, never cached locally"
  // convention as plan above (see libraryManagementEnabled's own comment on LmsBootstrapResponse).
  private readonly libraryManagementEnabledSignal = signal(false);
  readonly libraryManagementEnabled = this.libraryManagementEnabledSignal.asReadonly();

  // Show the real logged-in manager's own identity — falling back to the matching directory
  // entry above when this account is one of the known managers, otherwise deriving a display
  // name from the session so an admin (or any manager not in that list) sees their own info
  // instead of a hardcoded placeholder.
  private readonly profileSignal = signal<ManagerProfile>(this.resolveInitialManagerProfile());
  // Which account's identity profileSignal currently reflects (company + email) — lets
  // hydrateOwnDisplayName() tell a genuine same-account refresh apart from a DIFFERENT account
  // having since logged in in this tab, so it can wipe a previous account's stale name/picture
  // immediately instead of leaving it visible until the fresh fetch resolves. Null until the
  // first successful hydrate.
  private profileOwnerSessionKey: string | null = null;

  private readonly managerMessagesSignal = signal<ManagerMessage[]>([]);

  private readonly studentsSignal = signal<EnrollmentStudent[]>([]);

  private readonly mentorshipAssignmentsSignal = signal<MentorshipAssignmentRecord[]>([]);
  private readonly mentorshipSubmissionsSignal = signal<MentorshipSubmissionRecord[]>([]);
  private readonly assignmentSubmissionsSignal = signal<AssignmentSubmissionRecord[]>([]);
  private readonly surveySubmissionsSignal = signal<SurveySubmissionRecord[]>([]);
  private readonly externalTrainingRequestsSignal = signal<ExternalTrainingRequestRecord[]>([]);
  // Already scoped server-side (see getBootstrap): an admin gets every role/nomination, a manager
  // only those for roles they own.
  private readonly successionRolesSignal = signal<SuccessionRoleRecord[]>([]);
  private readonly successorNominationsSignal = signal<SuccessorNominationRecord[]>([]);
  // Flat, ownerless directory — both admin and manager get the same full list unfiltered.
  private readonly trainingProvidersSignal = signal<TrainingProviderRecord[]>([]);
  private readonly trainingProgrammesSignal = signal<TrainingProgrammeRecord[]>([]);
  // Readable by every role (admin, manager, student) — backs the search & discovery screen.
  private readonly libraryResourcesSignal = signal<LibraryResourceRecord[]>([]);
  // resourceId -> copies still available right now, for every 'book'-type resource — see
  // LmsBootstrapResponse.libraryAvailableCopies' own comment. Also readable by every role.
  private readonly libraryAvailableCopiesSignal = signal<Record<string, number>>({});
  // Administrator only — empty for a training manager or student (see getBootstrap server-side);
  // the raw checkout record names the borrowing student.
  private readonly libraryCheckoutsSignal = signal<LibraryCheckoutRecord[]>([]);
  // Administrator only, same reasoning as libraryCheckouts above.
  private readonly libraryHoldsSignal = signal<LibraryHoldRecord[]>([]);
  // Never bootstrap-hydrated, unlike every other library signal above — loaded on demand (see
  // loadInterlibraryLoanRequests) since listing these means reading other companies' own data,
  // not just this company's own document.
  private readonly interlibraryLoanRequestsSignal = signal<InterlibraryLoanRequestRecord[]>([]);
  // Acquisitions — flat, ownerless directories, same "both roles see it all" visibility as
  // trainingProviders/trainingProgrammes.
  private readonly librarySuppliersSignal = signal<LibrarySupplierRecord[]>([]);
  private readonly libraryBudgetsSignal = signal<LibraryBudgetRecord[]>([]);
  private readonly libraryOrdersSignal = signal<LibraryOrderRecord[]>([]);
  private readonly librarySubscriptionsSignal = signal<LibrarySubscriptionRecord[]>([]);
  private readonly legalDepositsSignal = signal<LegalDepositRecord[]>([]);
  private readonly librarySerialsSignal = signal<LibrarySerialRecord[]>([]);
  private readonly librarySerialIssuesSignal = signal<LibrarySerialIssueRecord[]>([]);
  private readonly libraryItemCopiesSignal = signal<LibraryItemCopyRecord[]>([]);
  private readonly libraryStockTakesSignal = signal<LibraryStockTakeRecord[]>([]);
  private readonly libraryStockTakeEntriesSignal = signal<LibraryStockTakeEntryRecord[]>([]);
  // Authority control register — flat, ownerless, same "both roles see it all" visibility as
  // librarySuppliers above.
  private readonly libraryAuthoritiesSignal = signal<LibraryAuthorityRecord[]>([]);
  // Branch registry — visible to a student session too (see LmsBootstrapResponse.libraryBranches'
  // own comment in lms-backend.service.ts).
  private readonly libraryBranchesSignal = signal<LibraryBranchRecord[]>([]);
  // Admin/manager only, never sent to a student session (see LmsBootstrapResponse.libraryBranchTransfers').
  private readonly libraryBranchTransfersSignal = signal<LibraryBranchTransferRecord[]>([]);
  // Administrator only — empty for a training manager (see LmsBootstrapResponse.auditLogs' own
  // comment server-side and in lms-backend.service.ts).
  private readonly auditLogsSignal = signal<AuditLogEntry[]>([]);
  // Readable by every role (admin, manager, student) — same visibility as libraryResources/
  // libraryAvailableCopies above, since this backs the student-facing Digital Repository display
  // too, not just the admin's own management UI.
  private readonly libraryDigitalRepositoryItemsSignal = signal<LibraryDigitalRepositoryItemRecord[]>([]);
  // A library-wide broadcast banner and calendar events — readable by every role, same as
  // libraryDigitalRepositoryItems above (see LibraryAnnouncementRecord/LibraryCalendarEventRecord's
  // own comments server-side).
  private readonly libraryAnnouncementsSignal = signal<LibraryAnnouncementRecord[]>([]);
  private readonly libraryCalendarEventsSignal = signal<LibraryCalendarEventRecord[]>([]);
  // The library chat widget's escalations — a shared, company-wide queue for admin/manager (see
  // getBootstrap server-side), filtered to just the caller's own conversation for a student.
  private readonly libraryHelpTicketsSignal = signal<LibraryHelpTicketRecord[]>([]);
  private readonly idpEntriesByStudentSignal = signal<Record<string, StudentIdpEntry[]>>({});
  private readonly kpiEntriesByStudentSignal = signal<Record<string, StudentKpiEntry[]>>({});

  // The org-wide IDP review cycle — same shape as the KPI one below, just for IDPs. See
  // openIdpYear for what "opening a year" actually does (unlike KPI, nothing carries forward).
  private readonly currentIdpYearSignal = signal<number>(new Date().getFullYear());
  private readonly idpYearsOpenedSignal = signal<number[]>([new Date().getFullYear()]);
  private readonly idpYearEntriesCacheSignal = signal<Record<string, Record<number, StudentIdpEntry[]>>>({});
  private readonly idpYearFetchesInFlight = new Set<string>();

  // The org-wide KPI review cycle: currentKpiYear is the only year anyone can edit; every year a
  // manager has ever opened (including the current one) is listed in kpiYearsOpened for building
  // a year selector. kpiEntriesByStudent above only ever holds the current year's entries — a
  // past year's entries are fetched on demand into kpiYearEntriesCacheSignal (see
  // kpiEntriesForStudentYear / fetchKpiEntriesForStudentYear) rather than loaded eagerly for
  // everyone, since that cache only ever grows as more years get opened.
  private readonly currentKpiYearSignal = signal<number>(new Date().getFullYear());
  private readonly kpiYearsOpenedSignal = signal<number[]>([new Date().getFullYear()]);
  private readonly kpiYearEntriesCacheSignal = signal<Record<string, Record<number, StudentKpiEntry[]>>>({});
  private readonly kpiYearFetchesInFlight = new Set<string>();

  // Admin-set required sign-off counts (see Admin > Approval & Reporting Settings) and, per
  // student, the CURRENT KPI year's approval chain state — mirrors kpiEntriesByStudentSignal's
  // "current year only" convention exactly, since submitKpiTableForApproval/decideKpiApproval only
  // ever act on the current year (a closed year is never re-opened for approval).
  private readonly approvalWorkflowSettingsSignal = signal<ApprovalWorkflowSettings>({ kpiApproversRequired: 1, trainingApproversRequired: 1 });
  // Same reasoning and convention as studentsDirtyAt below: a bootstrap poll already in flight when
  // an admin saves new approver counts (updateApprovalWorkflowSettings) can't reflect that save yet,
  // so its stale response must not be allowed to overwrite it once the poll resolves.
  private approvalWorkflowSettingsDirtyAt: number | null = null;
  private readonly kpiApprovalByStudentSignal = signal<Record<string, KpiApprovalRecord | null>>({});

  // Same "broadly readable, admin-only write, dirty-guard against a racing bootstrap poll" shape
  // as approvalWorkflowSettingsSignal above.
  private readonly certificateTemplateSignal = signal<CertificateTemplateSettings>({
    titleText: 'Certificate of Completion',
    accentColor: '#c9a227',
    backgroundColor: '#fdfaf3',
    textColor: '#173446',
    brandText: 'SKILLSCONNECT',
    signatoryName: '',
    signatoryTitle: '',
  });
  private certificateTemplateDirtyAt: number | null = null;

  // Timestamp of the last local write per student id, so a periodic bootstrap poll that was
  // already in flight when that write happened doesn't clobber it with stale data once the poll
  // resolves (see mergeServerAuthoritativeRecord) — this is what made a student's KPI self-score
  // "disappear" a few seconds after saving.
  private readonly idpEntriesDirtyAt: Record<string, number> = {};
  private readonly kpiEntriesDirtyAt: Record<string, number> = {};
  // Same reasoning as kpiEntriesDirtyAt above, for kpiApprovalByStudentSignal — a periodic poll
  // already in flight when a submit/decide call lands shouldn't clobber it with the pre-decision
  // approval state once that poll resolves.
  private readonly kpiApprovalDirtyAt: Record<string, number> = {};
  // Same reasoning, but for the students array as a whole rather than per-id — studentsSignal
  // (unlike idpEntriesByStudent/kpiEntriesByStudent) is merged via mergeServerAuthoritative, which
  // trusts the server's copy of any id it already knows about wholesale, with no per-item
  // staleness check at all. Without this, a poll already in flight when a manager assigns/
  // unassigns a course (or otherwise edits the roster) resolves afterward with the pre-edit
  // snapshot and silently reverts the edit in this session's own view — and since persistStudents
  // always PUTs the *entire* current students() array, the next unrelated roster edit re-sends
  // that reverted state and erases the original edit server-side too.
  private studentsDirtyAt: number | null = null;
  // studentsDirtyAt alone only protects against a poll whose *request* started before this
  // timestamp — it says nothing about a poll that started later but whose response still lands
  // before an in-flight student write actually settles server-side (two independent HTTP
  // round-trips have no guaranteed relative completion order). That gap let setStudentOfferingAssignment's
  // own success reconciliation "fix" a course a stale poll had just made vanish — a visible
  // disappear-then-reappear flicker instead of the original permanent loss. This counter closes
  // it: while any student write this counter tracks is outstanding, a poll's students merge is
  // skipped entirely for that cycle, no matter when the poll's request started.
  private pendingStudentWriteCount = 0;
  // Same gap as pendingStudentWriteCount, but offeringsSignal had no staleness guard at all before
  // this — every poll merged bootstrap.offerings in unconditionally. A brand-new offering itself is
  // safe (mergeServerAuthoritative keeps a purely-local id the server doesn't know about yet), but
  // an offering already created and still being actively edited (adding content items, setting a
  // deadline, publishing) is a *known* id to the server, so a stale poll response landing mid-edit
  // would silently win over a just-applied change — including status, which is how a freshly-built
  // course could flip back to looking unpublished and vanish from every assigned student's course
  // list, since only Published offerings sync into a student's courses (student-data.service.ts).
  private pendingOfferingWriteCount = 0;

  readonly profile = this.profileSignal.asReadonly();
  readonly offerings = this.offeringsSignal.asReadonly();
  readonly trainingManagers = computed(() => this.buildTrainingManagers());
  // The raw, admin-managed entries only — trainingManagers() above also folds in one synthesized
  // per role==='manager' student (see buildTrainingManagerFromStudent), which isn't a real record
  // that can be edited/deleted from here (editing one of those means editing the student instead).
  readonly explicitTrainingManagers = this.trainingManagersSignal.asReadonly();
  readonly managerMessages = this.managerMessagesSignal.asReadonly();
  readonly unreadManagerMessagesCount = computed(() => this.managerMessages().filter((message) => message.unread).length);
  readonly managerMessageRecipients = computed(() =>
    this.students()
      .map((student) => `${student.name} ${student.surname}`)
      .sort((left, right) => left.localeCompare(right)),
  );
  readonly students = this.studentsSignal.asReadonly();
  readonly mentorshipAssignments = computed(() =>
    [...this.mentorshipAssignmentsSignal()].sort((left, right) =>
      left.menteeName.localeCompare(right.menteeName) || left.menteeSurname.localeCompare(right.menteeSurname),
    ),
  );
  // The mentee's own line manager (a stable id, set by an admin) should always see their
  // mentee's mentorship activity, regardless of whether the student typed the mentor's name
  // correctly in the free-text mentor field. This resolves the current manager's own student
  // record id so it can be compared against a mentee's lineManagerId. Also reused by succession
  // planning to build "my team" (every student whose lineManagerId equals this).
  readonly currentManagerStudentId = computed(() => {
    const currentManagerEmail = this.profile().email.trim().toLowerCase();
    if (!currentManagerEmail) {
      return null;
    }

    // Refuse to guess when ambiguous — mirrors resolveOwnManagerStudentId server-side (server.ts):
    // if two students share this manager's email, picking an arbitrary match here would show this
    // manager a DIFFERENT manager's team/mentorship activity instead of their own.
    const matchingStudents = this.students().filter((student) => student.email.trim().toLowerCase() === currentManagerEmail);
    return matchingStudents.length === 1 ? matchingStudents[0].id : null;
  });
  readonly mentorshipAssignmentsForCurrentManager = computed(() => {
    const currentManagerName = this.normalizePersonName(this.profile().name);
    const currentManagerStudentId = this.currentManagerStudentId();

    if (!currentManagerName && !currentManagerStudentId) {
      return this.mentorshipAssignments();
    }

    const menteesById = new Map(this.students().map((student) => [student.id, student]));

    return this.mentorshipAssignments().filter((assignment) => {
      const mentee = menteesById.get(assignment.menteeId);
      if (currentManagerStudentId && mentee?.lineManagerId === currentManagerStudentId) {
        return true;
      }

      return Boolean(currentManagerName)
        && this.normalizePersonName(`${assignment.mentorName} ${assignment.mentorSurname}`) === currentManagerName;
    });
  });
  readonly mentorshipSubmissions = computed(() =>
    [...this.mentorshipSubmissionsSignal()].sort((left, right) => this.parseDisplayDate(right.submittedAt) - this.parseDisplayDate(left.submittedAt)),
  );
  readonly mentorshipSubmissionsForCurrentManager = computed(() => {
    const currentManagerName = this.normalizePersonName(this.profile().name);
    const currentManagerStudentId = this.currentManagerStudentId();

    if (!currentManagerName && !currentManagerStudentId) {
      return this.mentorshipSubmissions();
    }

    const menteesById = new Map(this.students().map((student) => [student.id, student]));
    const assignmentsByMenteeId = new Map(
      this.mentorshipAssignmentsSignal().map((assignment) => [
        assignment.menteeId,
        this.normalizePersonName(`${assignment.mentorName} ${assignment.mentorSurname}`),
      ]),
    );

    return this.mentorshipSubmissions().filter((submission) => {
      const mentee = menteesById.get(submission.studentId);
      if (currentManagerStudentId && mentee?.lineManagerId === currentManagerStudentId) {
        return true;
      }

      if (!currentManagerName) {
        return false;
      }

      const assignedMentorName = assignmentsByMenteeId.get(submission.studentId) ?? '';

      if (assignedMentorName) {
        return assignedMentorName === currentManagerName;
      }

      return this.normalizePersonName(submission.mentorName) === currentManagerName;
    });
  });
  readonly assignmentSubmissions = computed(() =>
    [...this.assignmentSubmissionsSignal()].sort((left, right) => this.parseDisplayDate(right.submittedAt) - this.parseDisplayDate(left.submittedAt)),
  );
  readonly surveySubmissions = computed(() =>
    [...this.surveySubmissionsSignal()].sort((left, right) => this.parseDisplayDate(right.submittedAt) - this.parseDisplayDate(left.submittedAt)),
  );
  readonly idpEntriesByStudent = this.idpEntriesByStudentSignal.asReadonly();
  readonly kpiEntriesByStudent = this.kpiEntriesByStudentSignal.asReadonly();
  readonly currentIdpYear = this.currentIdpYearSignal.asReadonly();
  readonly idpYearsOpened = this.idpYearsOpenedSignal.asReadonly();
  readonly currentKpiYear = this.currentKpiYearSignal.asReadonly();
  readonly kpiYearsOpened = this.kpiYearsOpenedSignal.asReadonly();
  readonly approvalWorkflowSettings = this.approvalWorkflowSettingsSignal.asReadonly();
  readonly certificateTemplate = this.certificateTemplateSignal.asReadonly();
  readonly kpiApprovalByStudent = this.kpiApprovalByStudentSignal.asReadonly();
  // The shared approver pool (see nextApproverCandidates/buildTrainingManagers) minus anyone who's
  // already approved earlier in a given chain — feeds the "pick who reviews next" dropdown on both
  // the KPI and training-request approval actions.
  nextApproverCandidates(alreadyApprovedIds: string[]): SystemTrainingManager[] {
    const approvedIds = new Set(alreadyApprovedIds);
    return this.trainingManagers().filter((manager) => !approvedIds.has(manager.id));
  }

  kpiApprovalForStudent(studentId: string): KpiApprovalRecord | null {
    return this.kpiApprovalByStudentSignal()[studentId] ?? null;
  }

  // Every student across the whole roster (not just this manager's own team — a later approver in
  // a chain is very often reviewing someone else's report) whose KPI table is awaiting sign-off
  // from the current manager specifically. Feeds the "Awaiting My Approval" tab.
  readonly kpiApprovalsAwaitingMe = computed(() => {
    const ownEmail = this.profile().email.trim().toLowerCase();
    if (!ownEmail) {
      return [];
    }

    const byStudent = this.kpiApprovalByStudentSignal();
    return this.students()
      .map((student) => ({ student, approval: byStudent[student.id] ?? null }))
      .filter((entry): entry is { student: EnrollmentStudent; approval: KpiApprovalRecord } =>
        entry.approval !== null
        && entry.approval.status === 'Pending Approval'
        && entry.approval.currentApproverEmail.trim().toLowerCase() === ownEmail,
      );
  });
  readonly externalTrainingRequests = computed(() =>
    [...this.externalTrainingRequestsSignal()].sort((left, right) => this.parseDisplayDate(right.submittedAt) - this.parseDisplayDate(left.submittedAt)),
  );
  readonly pendingExternalTrainingRequestsCount = computed(() =>
    this.externalTrainingRequestsForCurrentManager().filter((request) => request.status === 'Pending Review').length,
  );
  readonly successionRoles = this.successionRolesSignal.asReadonly();
  readonly successorNominations = this.successorNominationsSignal.asReadonly();
  readonly trainingProviders = this.trainingProvidersSignal.asReadonly();
  readonly trainingProgrammes = this.trainingProgrammesSignal.asReadonly();
  readonly libraryResources = this.libraryResourcesSignal.asReadonly();
  readonly libraryAvailableCopies = this.libraryAvailableCopiesSignal.asReadonly();
  readonly libraryCheckouts = this.libraryCheckoutsSignal.asReadonly();
  readonly libraryHolds = this.libraryHoldsSignal.asReadonly();
  readonly interlibraryLoanRequests = this.interlibraryLoanRequestsSignal.asReadonly();
  readonly librarySuppliers = this.librarySuppliersSignal.asReadonly();
  readonly libraryBudgets = this.libraryBudgetsSignal.asReadonly();
  readonly libraryOrders = this.libraryOrdersSignal.asReadonly();
  readonly librarySubscriptions = this.librarySubscriptionsSignal.asReadonly();
  readonly legalDeposits = this.legalDepositsSignal.asReadonly();
  readonly librarySerials = this.librarySerialsSignal.asReadonly();
  readonly librarySerialIssues = this.librarySerialIssuesSignal.asReadonly();
  readonly libraryItemCopies = this.libraryItemCopiesSignal.asReadonly();
  readonly libraryAuthorities = this.libraryAuthoritiesSignal.asReadonly();
  readonly libraryBranches = this.libraryBranchesSignal.asReadonly();
  readonly libraryBranchTransfers = this.libraryBranchTransfersSignal.asReadonly();
  readonly auditLogs = this.auditLogsSignal.asReadonly();
  readonly libraryStockTakes = this.libraryStockTakesSignal.asReadonly();
  readonly libraryStockTakeEntries = this.libraryStockTakeEntriesSignal.asReadonly();
  readonly libraryDigitalRepositoryItems = this.libraryDigitalRepositoryItemsSignal.asReadonly();
  readonly libraryAnnouncements = this.libraryAnnouncementsSignal.asReadonly();
  readonly libraryCalendarEvents = this.libraryCalendarEventsSignal.asReadonly();
  readonly libraryHelpTickets = this.libraryHelpTicketsSignal.asReadonly();
  // Case/whitespace-insensitive match: a manager's login email (session-derived) and their
  // directory email (used as approvingManagerEmail on requests) are meant to be the same value,
  // but an exact === comparison would silently show zero requests if they ever drift apart
  // (e.g. trailing whitespace, differing casing from a manual edit).
  readonly externalTrainingRequestsForCurrentManager = computed(() => {
    const currentManagerEmail = this.profile().email.trim().toLowerCase();
    return this.externalTrainingRequests().filter((request) => request.approvingManagerEmail.trim().toLowerCase() === currentManagerEmail);
  });
  readonly mentorshipPendingCount = computed(() =>
    this.mentorshipSubmissionsForCurrentManager().filter((submission) => submission.status === 'Pending Review').length,
  );
  readonly mentorshipApprovedCount = computed(() =>
    this.mentorshipSubmissionsForCurrentManager().filter((submission) => submission.status === 'Approved').length,
  );
  readonly mentorshipNeedsRevisionCount = computed(() =>
    this.mentorshipSubmissionsForCurrentManager().filter((submission) => submission.status === 'Needs Revision').length,
  );

  readonly registeredStudentsCount = computed(() => this.students().length);
  readonly publishedCoursesCount = computed(() => this.offerings().filter((offering) => offering.status === 'Published').length);
  readonly programmesCount = computed(() => this.offerings().filter((offering) => offering.type === 'Programme').length);
  readonly assignedStudentsCount = computed(() => this.students().filter((student) => student.assignedOfferingIds.length > 0).length);

  readonly dashboardCards = computed<ManagerDashboardCard[]>(() => [
    {
      label: 'Students Registered',
      value: String(this.registeredStudentsCount()),
      detail: 'Active learners available for assignment right now.',
      accent: 'linear-gradient(90deg, #0f766e, #14b8a6)',
    },
    {
      label: 'Courses Published',
      value: String(this.publishedCoursesCount()),
      detail: 'Courses and programmes currently available in the manager workspace.',
      accent: 'linear-gradient(90deg, #1d4ed8, #38bdf8)',
    },
    {
      label: 'Students Assigned',
      value: String(this.assignedStudentsCount()),
      detail: 'Learners already mapped to at least one created offering.',
      accent: 'linear-gradient(90deg, #f59e0b, #f97316)',
    },
    {
      label: 'External Requests Pending',
      value: String(this.pendingExternalTrainingRequestsCount()),
      detail: 'External training requests waiting for this manager to review.',
      accent: 'linear-gradient(90deg, #7c3aed, #2563eb)',
    },
  ]);

  readonly learningActivity = computed<LearningActivityItem[]>(() => {
    const students = this.students();
    const countByStatus = (status: LearningStatus) => students.filter((student) => student.status === status).length;

    return [
      { label: 'Completed', count: countByStatus('Completed'), color: '#10b981' },
      { label: 'In Progress', count: countByStatus('In Progress'), color: '#3b82f6' },
      { label: 'Not Yet Started', count: countByStatus('Not Yet Started'), color: '#f59e0b' },
    ];
  });

  // Manager-facing: full replace of a student's IDP table for the CURRENT year (add/remove
  // entries, edit every field). Has its own dedicated endpoint (see server.ts) rather than
  // riding along on the general student snapshot — same reasoning as setKpiEntriesForStudent
  // below, which was pulled out of the snapshot endpoint for exactly this reason.
  setIdpEntriesForStudent(studentId: string, entries: StudentIdpEntry[]) {
    const normalizedStudentId = studentId.trim();
    if (!normalizedStudentId) {
      return;
    }

    this.idpEntriesDirtyAt[normalizedStudentId] = Date.now();
    this.idpEntriesByStudentSignal.update((current) => {
      const next = {
        ...current,
        [normalizedStudentId]: entries.map((entry) => this.normalizeIdpEntry(entry)),
      };
      this.saveIdpEntriesByStudent(next);
      return next;
    });

    this.persistIdpEntriesToBackend(normalizedStudentId);
  }

  idpEntriesForStudent(studentId: string): StudentIdpEntry[] {
    return this.idpEntriesByStudentSignal()[studentId] ?? [];
  }

  // The current year is always live (idpEntriesByStudent, kept fresh by the periodic bootstrap
  // refresh); a past year is read-only and, once fetched, never changes again — so it's cached
  // indefinitely here rather than re-fetched every time a year selector lands back on it.
  idpEntriesForStudentYear(studentId: string, year: number): StudentIdpEntry[] {
    if (year === this.currentIdpYearSignal()) {
      return this.idpEntriesForStudent(studentId);
    }

    return this.idpYearEntriesCacheSignal()[studentId]?.[year] ?? [];
  }

  // Populates the cache idpEntriesForStudentYear reads from for a past year. Safe to call
  // whenever a year selector lands on a non-current year — no-ops if already cached or already
  // in flight, so a component doesn't need to track that itself.
  async fetchIdpEntriesForStudentYear(studentId: string, year: number): Promise<void> {
    if (year === this.currentIdpYearSignal()) {
      return;
    }

    if (this.idpYearEntriesCacheSignal()[studentId]?.[year] !== undefined) {
      return;
    }

    const key = `${studentId}::${year}`;
    if (this.idpYearFetchesInFlight.has(key)) {
      return;
    }

    this.idpYearFetchesInFlight.add(key);
    try {
      const entries = await firstValueFrom(this.backend.getIdpEntriesForYear(studentId, year));
      this.idpYearEntriesCacheSignal.update((current) => ({
        ...current,
        [studentId]: { ...(current[studentId] ?? {}), [year]: entries },
      }));
    } catch {
      // Leave uncached — the component can just re-select the year to retry.
    } finally {
      this.idpYearFetchesInFlight.delete(key);
    }
  }

  // The manager-facing "open a new IDP year" action — org-wide, so this affects every student at
  // once. Unlike openKpiYear, nothing carries forward: every student's plan starts blank under
  // the new year (see repository.openIdpYear). Same "await refreshBootstrapState before
  // returning" pattern as openKpiYear below, for the identical reason — it stops a manager who
  // opens a year then immediately opens a student's IDP before the background refresh lands from
  // seeing/resaving stale pre-open data under the new year label.
  async openIdpYear(year: number): Promise<{ success: true } | { success: false; message: string }> {
    try {
      await firstValueFrom(this.backend.openIdpYear(year));
      await this.refreshBootstrapState();
      return { success: true };
    } catch (error) {
      const message = error instanceof Object && 'error' in error && (error as { error?: { message?: string } }).error?.message
        ? (error as { error: { message: string } }).error.message
        : 'Failed to open the new IDP year.';
      return { success: false, message };
    }
  }

  // Manager-facing: full replace of a student's KPI table (add/remove rows, edit every field).
  setKpiEntriesForStudent(studentId: string, entries: StudentKpiEntry[]) {
    const normalizedStudentId = studentId.trim();
    if (!normalizedStudentId) {
      return;
    }

    this.kpiEntriesDirtyAt[normalizedStudentId] = Date.now();
    this.kpiEntriesByStudentSignal.update((current) => {
      const next = {
        ...current,
        [normalizedStudentId]: entries.map((entry) => this.normalizeKpiEntry(entry)),
      };
      this.saveKpiEntriesByStudent(next);
      return next;
    });

    this.persistKpiEntriesToBackend(normalizedStudentId);
  }

  kpiEntriesForStudent(studentId: string): StudentKpiEntry[] {
    return this.kpiEntriesByStudentSignal()[studentId] ?? [];
  }

  // The current year is always live (kpiEntriesByStudent, kept fresh by the periodic bootstrap
  // refresh); a past year is read-only and, once fetched, never changes again — so it's cached
  // indefinitely here rather than re-fetched every time a year selector lands back on it.
  kpiEntriesForStudentYear(studentId: string, year: number): StudentKpiEntry[] {
    if (year === this.currentKpiYearSignal()) {
      return this.kpiEntriesForStudent(studentId);
    }

    return this.kpiYearEntriesCacheSignal()[studentId]?.[year] ?? [];
  }

  // Populates the cache kpiEntriesForStudentYear reads from for a past year. Safe to call
  // whenever a year selector lands on a non-current year — no-ops if already cached or already
  // in flight, so a component doesn't need to track that itself.
  async fetchKpiEntriesForStudentYear(studentId: string, year: number): Promise<void> {
    if (year === this.currentKpiYearSignal()) {
      return;
    }

    if (this.kpiYearEntriesCacheSignal()[studentId]?.[year] !== undefined) {
      return;
    }

    const key = `${studentId}::${year}`;
    if (this.kpiYearFetchesInFlight.has(key)) {
      return;
    }

    this.kpiYearFetchesInFlight.add(key);
    try {
      const entries = await firstValueFrom(this.backend.getKpiEntriesForYear(studentId, year));
      this.kpiYearEntriesCacheSignal.update((current) => ({
        ...current,
        [studentId]: { ...(current[studentId] ?? {}), [year]: entries },
      }));
    } catch {
      // Leave uncached — the component can just re-select the year to retry.
    } finally {
      this.kpiYearFetchesInFlight.delete(key);
    }
  }

  // The manager-facing "open a new KPI year" action — org-wide, so this affects every student at
  // once. The server does all the real work (copies every student's current-year KPI definitions
  // forward with scores cleared; see repository.openKpiYear); this just adopts the new
  // currentKpiYear/kpiYearsOpened it returns and re-pulls bootstrap so kpiEntriesByStudent
  // reflects the new year for everyone, rather than trying to reconstruct that copy-forward
  // locally.
  async openKpiYear(year: number): Promise<{ success: true } | { success: false; message: string }> {
    try {
      await firstValueFrom(this.backend.openKpiYear(year));
      // Deliberately NOT setting currentKpiYearSignal/kpiYearsOpenedSignal from the response here
      // — refreshBootstrapState() below does that itself once the fresh (new-year, blank-scored)
      // entries actually land, and awaiting it before returning is what stops a caller from acting
      // on the new year before its data exists locally. Setting the signals early used to make
      // refreshBootstrapState's own "did the KPI year just change?" check (comparing the bootstrap
      // response's year against currentKpiYearSignal) see them as already equal, silently skipping
      // the safe "take the server's fresh data outright" branch in favour of the ordinary
      // dirty-timestamp merge — which assumes old and new data are the same logical table. That
      // let a manager who opened a new year, then immediately opened a student's KPI table before
      // the background refresh finished, load and resave the *previous* year's already-scored rows
      // under the new year.
      await this.refreshBootstrapState();
      return { success: true };
    } catch (error) {
      const message = error instanceof Object && 'error' in error && (error as { error?: { message?: string } }).error?.message
        ? (error as { error: { message: string } }).error.message
        : 'Failed to open the new KPI year.';
      return { success: false, message };
    }
  }

  // Admin-facing (see Admin > Approval & Reporting Settings). Updates the shared signal directly
  // from the server's response so every other open session's next bootstrap poll — and, for this
  // session, every manager-facing "Submit for Approval" check — sees the new counts immediately.
  async updateApprovalWorkflowSettings(input: ApprovalWorkflowSettings): Promise<{ success: true } | { success: false; message: string }> {
    try {
      this.approvalWorkflowSettingsDirtyAt = Date.now();
      const settings = await firstValueFrom(this.backend.updateApprovalWorkflowSettings(input));
      this.approvalWorkflowSettingsSignal.set(settings);
      return { success: true };
    } catch {
      return { success: false, message: 'Failed to save the approval settings.' };
    }
  }

  // Admin-facing (Course Studio > Certificate Template). Updates the shared signal directly from
  // the server's response so every course's next completion renders with the new design
  // immediately, in this session and (via the next bootstrap poll) every other open one.
  async updateCertificateTemplate(input: CertificateTemplateSettings): Promise<{ success: true } | { success: false; message: string }> {
    try {
      this.certificateTemplateDirtyAt = Date.now();
      const template = await firstValueFrom(this.backend.updateCertificateTemplate(input));
      this.certificateTemplateSignal.set(template);
      return { success: true };
    } catch {
      return { success: false, message: 'Failed to save the certificate template.' };
    }
  }

  // The manager-facing "submit this KPI table for sign-off" action — only meaningful once
  // kpiApproversRequired >= 2 (server.ts enforces the actual business rules; this just calls
  // through). Updates kpiApprovalByStudentSignal directly from the server's response rather than
  // waiting on a full bootstrap refresh, since exactly one student's approval record changed.
  async submitKpiTableForApproval(studentId: string, nextApproverId: string): Promise<{ success: true } | { success: false; message: string }> {
    const normalizedStudentId = studentId.trim();
    if (!normalizedStudentId || !nextApproverId) {
      return { success: false, message: 'Select who should review this KPI table next.' };
    }

    try {
      this.kpiApprovalDirtyAt[normalizedStudentId] = Date.now();
      const approval = await firstValueFrom(this.backend.submitKpiTableForApproval(normalizedStudentId, nextApproverId));
      this.kpiApprovalByStudentSignal.update((current) => ({ ...current, [normalizedStudentId]: approval }));
      return { success: true };
    } catch (error) {
      const message = error instanceof Object && 'error' in error && (error as { error?: { message?: string } }).error?.message
        ? (error as { error: { message: string } }).error.message
        : 'Failed to submit the KPI table for approval.';
      return { success: false, message };
    }
  }

  // The current approver's decision on a submitted KPI table (see the "Awaiting My Approval" tab).
  async decideKpiApproval(
    studentId: string,
    decision: KpiApprovalStatus,
    nextApproverId?: string,
  ): Promise<{ success: true } | { success: false; message: string }> {
    const normalizedStudentId = studentId.trim();
    if (!normalizedStudentId) {
      return { success: false, message: 'Student not found.' };
    }

    try {
      this.kpiApprovalDirtyAt[normalizedStudentId] = Date.now();
      const approval = await firstValueFrom(this.backend.decideKpiApproval(normalizedStudentId, decision, nextApproverId));
      this.kpiApprovalByStudentSignal.update((current) => ({ ...current, [normalizedStudentId]: approval }));
      return { success: true };
    } catch (error) {
      const message = error instanceof Object && 'error' in error && (error as { error?: { message?: string } }).error?.message
        ? (error as { error: { message: string } }).error.message
        : 'Failed to record this decision.';
      return { success: false, message };
    }
  }

  // Manager-facing: merges only the three Performance Gap Analysis fields into existing KPI
  // rows — same shape as the employee-scoring endpoint this app used to have (see server.ts,
  // which keeps that endpoint and the employeeScoring field for historical data even though no
  // client calls it any more), just for the initiative/comments/target
  // date a manager records against a KPI rated 1 or 2. Staged and submitted as one batch by the
  // Performance Gap Analysis card in training-manager-profile.component.ts.
  updateKpiGapAnalysis(
    studentId: string,
    updates: { id: string; gapInitiative: string; gapComments: string; gapTargetDate: string }[],
  ): Promise<boolean> {
    const normalizedStudentId = studentId.trim();
    if (!normalizedStudentId || !updates.length) {
      return Promise.resolve(false);
    }

    const previousEntries = this.kpiEntriesByStudentSignal()[normalizedStudentId] ?? [];
    const updatesById = new Map(updates.map((update) => [update.id, update]));

    this.kpiEntriesDirtyAt[normalizedStudentId] = Date.now();
    this.kpiEntriesByStudentSignal.update((current) => {
      const next = {
        ...current,
        [normalizedStudentId]: previousEntries.map((entry) => {
          const update = updatesById.get(entry.id);
          return update
            ? { ...entry, gapInitiative: update.gapInitiative, gapComments: update.gapComments, gapTargetDate: update.gapTargetDate }
            : entry;
        }),
      };
      this.saveKpiEntriesByStudent(next);
      return next;
    });

    return new Promise<boolean>((resolve) => {
      this.backend.updateKpiGapAnalysis(normalizedStudentId, updates).subscribe({
        next: (entries) => {
          this.kpiEntriesDirtyAt[normalizedStudentId] = Date.now();
          this.kpiEntriesByStudentSignal.update((current) => {
            const next = { ...current, [normalizedStudentId]: entries };
            this.saveKpiEntriesByStudent(next);
            return next;
          });
          resolve(true);
        },
        error: () => {
          this.kpiEntriesByStudentSignal.update((current) => {
            const next = { ...current, [normalizedStudentId]: previousEntries };
            this.saveKpiEntriesByStudent(next);
            return next;
          });
          resolve(false);
        },
      });
    });
  }

  constructor() {
    this.hydrateFromCurrentSession();
  }

  // Re-fetches everything for whichever session is CURRENTLY logged in — called once by the
  // constructor, and again by refreshForCurrentSession() below whenever a profile shell mounts
  // in a browser tab that already hydrated this (app-lifetime singleton) service for an earlier
  // session. Without that second call, offeringsHydrated/plan/every signal below would stay
  // stuck at whatever the FIRST session in this tab loaded: a student logging in after a
  // different company's session ran in the same tab would keep seeing that other company's
  // plan-gated sidebar panels indefinitely (previously self-corrected only up to 20s later, via
  // the periodic refreshBootstrapState() poll below, since nothing re-fetched sooner).
  private hydrateFromCurrentSession() {
    if (this.hydrationInFlight) {
      return;
    }
    this.hydrationInFlight = true;

    // mergeServerAuthoritative below exists to protect a just-created record whose write hasn't
    // round-tripped yet — but on the very FIRST hydration of a session, studentsSignal/
    // offeringsSignal start from whatever savePersistedStudentSnapshot-style localStorage cache
    // the PREVIOUS session left behind (loadStudents/loadOfferings below), not from anything
    // created in this one. Nothing in that leftover cache has a legitimate in-flight write to
    // protect, so treating it as "local-only, re-add it" the same way a genuine pending write is
    // treated resurrects any student/offering that was for real deleted server-side sometime
    // after this browser last cached it — permanently, on every poll, for as long as this
    // browser's cache lives (concretely: a training manager's dashboard counts and Learning
    // Activity chart kept including a long-deleted student, and the chart's own 60s refresh loop
    // 404'd on that id forever). Skipping the merge on just this first call lets the server's own
    // list win outright instead, with no such phantom entries — see its two uses below.
    const isFirstHydrationOfSession = !this.backendHydrated;

    // Captured now, checked again once the request resolves below — this service is an
    // app-lifetime singleton (providedIn: 'root'), so if the account logs out and a DIFFERENT
    // one logs in (same tab, no reload — logout/login are both plain SPA navigation here) while
    // this request is still in flight, the response arriving late must never be applied to the
    // now-current session. Without this guard, that response silently overwrote the whole roster/
    // offerings/plan with the PREVIOUS company's data — the concrete "wrong company's data shows
    // after logging into a different account" bug. See hydrateOwnDisplayName's own copy of this
    // guard for the matching topbar-identity half of the same bug.
    const requestCompanyId = getCurrentCompanyId();
    // Same requestStartedAt/pending-write guard refreshBootstrapState uses below — captured here
    // too so the very first hydrate of a session gets the same protection an in-flight local edit
    // already has on every later poll (see mergeServerAuthoritative and studentsDirtyAt/
    // pendingStudentWriteCount/pendingOfferingWriteCount's own comments for the full reasoning).
    const requestStartedAt = Date.now();

    this.hydrateOwnDisplayName();

    const localOfferings = this.loadOfferings();
    if (localOfferings.length) {
      this.offeringsSignal.set(localOfferings);
    }

    const localStudents = this.loadStudents();
    if (localStudents.length) {
      this.studentsSignal.set(localStudents);
    }

    const localIdpEntriesByStudent = this.loadIdpEntriesByStudent();
    this.idpEntriesByStudentSignal.set(localIdpEntriesByStudent);

    const localKpiEntriesByStudent = this.loadKpiEntriesByStudent();
    this.kpiEntriesByStudentSignal.set(localKpiEntriesByStudent);

    this.backend.getBootstrap().subscribe({
      next: (bootstrap) => {
        // The session that's current NOW is not the one that issued this request — discard this
        // stale response instead of applying it, and re-run hydration for whoever actually is
        // logged in now (refreshForCurrentSession's own call, if any, was swallowed by the
        // hydrationInFlight guard above while this request was still pending).
        if (requestCompanyId !== getCurrentCompanyId()) {
          this.hydrationInFlight = false;
          this.hydrateFromCurrentSession();
          return;
        }

        // Server-authoritative, not "local wins when different" (that used to mean a browser's
        // leftover cache from BEFORE an HR sync, or another admin's edit, would win over fresher
        // server data on every fresh login/tab-open, silently reverting it) — same merge and the
        // same pending-write/dirty-timestamp gating refreshBootstrapState's poll already uses, so
        // a real edit made in the brief window before this first fetch resolves still isn't lost.
        const mergedOfferings = this.pendingOfferingWriteCount > 0
          ? this.offeringsSignal()
          : isFirstHydrationOfSession
            ? bootstrap.offerings
            : this.mergeServerAuthoritative(bootstrap.offerings, this.offeringsSignal());
        const isStudentsStale = this.pendingStudentWriteCount > 0
          || (this.studentsDirtyAt !== null && this.studentsDirtyAt >= requestStartedAt);
        const mergedStudents = isStudentsStale
          ? this.studentsSignal()
          : isFirstHydrationOfSession
            ? bootstrap.students
            : this.mergeServerAuthoritative(bootstrap.students, this.studentsSignal());
        this.offeringsSignal.set(mergedOfferings);
        this.saveOfferings(mergedOfferings);
        this.studentsSignal.set(mergedStudents);
        this.saveStudents(mergedStudents);
        this.managerMessagesSignal.set(bootstrap.managerMessages);
        this.trainingManagersSignal.set(bootstrap.trainingManagers);
        this.administratorsSignal.set(bootstrap.administrators ?? []);
        this.mentorshipAssignmentsSignal.set(bootstrap.mentorshipAssignments);
        this.mentorshipSubmissionsSignal.set(bootstrap.mentorshipSubmissions);
        this.assignmentSubmissionsSignal.set(this.hydrateAssignmentSubmissions(bootstrap.assignmentSubmissions));
        this.surveySubmissionsSignal.set(bootstrap.surveySubmissions ?? []);
        this.externalTrainingRequestsSignal.set(bootstrap.externalTrainingRequests);
        this.successionRolesSignal.set(bootstrap.successionRoles ?? []);
        this.successorNominationsSignal.set(bootstrap.successorNominations ?? []);
        this.trainingProvidersSignal.set(bootstrap.trainingProviders ?? []);
        this.trainingProgrammesSignal.set(bootstrap.trainingProgrammes ?? []);
        this.libraryResourcesSignal.set(bootstrap.libraryResources ?? []);
        this.libraryAvailableCopiesSignal.set(bootstrap.libraryAvailableCopies ?? {});
        this.libraryCheckoutsSignal.set(bootstrap.libraryCheckouts ?? []);
        this.libraryHoldsSignal.set(bootstrap.libraryHolds ?? []);
        this.librarySuppliersSignal.set(bootstrap.librarySuppliers ?? []);
        this.libraryBudgetsSignal.set(bootstrap.libraryBudgets ?? []);
        this.libraryOrdersSignal.set(bootstrap.libraryOrders ?? []);
        this.librarySubscriptionsSignal.set(bootstrap.librarySubscriptions ?? []);
        this.legalDepositsSignal.set(bootstrap.legalDeposits ?? []);
        this.librarySerialsSignal.set(bootstrap.librarySerials ?? []);
        this.librarySerialIssuesSignal.set(bootstrap.librarySerialIssues ?? []);
        this.libraryItemCopiesSignal.set(bootstrap.libraryItemCopies ?? []);
        this.libraryStockTakesSignal.set(bootstrap.libraryStockTakes ?? []);
        this.libraryStockTakeEntriesSignal.set(bootstrap.libraryStockTakeEntries ?? []);
        this.libraryDigitalRepositoryItemsSignal.set(bootstrap.libraryDigitalRepositoryItems ?? []);
        this.libraryAnnouncementsSignal.set(bootstrap.libraryAnnouncements ?? []);
        this.libraryCalendarEventsSignal.set(bootstrap.libraryCalendarEvents ?? []);
        this.libraryHelpTicketsSignal.set(bootstrap.libraryHelpTickets ?? []);
        this.libraryAuthoritiesSignal.set(bootstrap.libraryAuthorities ?? []);
        this.libraryBranchesSignal.set(bootstrap.libraryBranches ?? []);
        this.libraryBranchTransfersSignal.set(bootstrap.libraryBranchTransfers ?? []);
        this.auditLogsSignal.set(bootstrap.auditLogs ?? []);
        const backendIdpEntriesByStudent = this.normalizeIdpEntriesByStudent(bootstrap.idpEntriesByStudent);
        const mergedIdpEntriesByStudent = {
          ...localIdpEntriesByStudent,
          ...backendIdpEntriesByStudent,
        };
        this.idpEntriesByStudentSignal.set(mergedIdpEntriesByStudent);
        this.saveIdpEntriesByStudent(mergedIdpEntriesByStudent);
        if (typeof bootstrap.currentIdpYear === 'number') {
          this.currentIdpYearSignal.set(bootstrap.currentIdpYear);
        }
        if (bootstrap.idpYearsOpened?.length) {
          this.idpYearsOpenedSignal.set(bootstrap.idpYearsOpened);
        }
        const backendKpiEntriesByStudent = this.normalizeKpiEntriesByStudent(bootstrap.kpiEntriesByStudent);
        const mergedKpiEntriesByStudent = {
          ...localKpiEntriesByStudent,
          ...backendKpiEntriesByStudent,
        };
        this.kpiEntriesByStudentSignal.set(mergedKpiEntriesByStudent);
        this.saveKpiEntriesByStudent(mergedKpiEntriesByStudent);
        if (typeof bootstrap.currentKpiYear === 'number') {
          this.currentKpiYearSignal.set(bootstrap.currentKpiYear);
        }
        if (bootstrap.kpiYearsOpened?.length) {
          this.kpiYearsOpenedSignal.set(bootstrap.kpiYearsOpened);
        }
        const isApprovalWorkflowSettingsStale = this.approvalWorkflowSettingsDirtyAt !== null && this.approvalWorkflowSettingsDirtyAt >= requestStartedAt;
        if (bootstrap.approvalWorkflowSettings && !isApprovalWorkflowSettingsStale) {
          this.approvalWorkflowSettingsSignal.set(bootstrap.approvalWorkflowSettings);
        }
        const isCertificateTemplateStale = this.certificateTemplateDirtyAt !== null && this.certificateTemplateDirtyAt >= requestStartedAt;
        if (bootstrap.certificateTemplate && !isCertificateTemplateStale) {
          this.certificateTemplateSignal.set(bootstrap.certificateTemplate);
        }
        if (bootstrap.kpiApprovalByStudent) {
          this.kpiApprovalByStudentSignal.set(bootstrap.kpiApprovalByStudent);
        }
        if (bootstrap.plan) {
          this.planSignal.set(bootstrap.plan);
        }
        this.libraryManagementEnabledSignal.set(bootstrap.libraryManagementEnabled === true);
        this.backendHydrated = true;
        this.offeringsHydratedSignal.set(true);
        this.hydrationInFlight = false;

        if (!this.bootstrapPollingStarted) {
          this.bootstrapPollingStarted = true;
          // Start polling for new messages after initial load.
          interval(15000).subscribe(() => this.refreshManagerMessages());
          // Also periodically refresh the rest of the bootstrap-loaded collections, which
          // otherwise never update again for the life of the session (see refreshBootstrapState).
          interval(20000).subscribe(() => this.refreshBootstrapState());
        }
      },
      error: () => {
        if (requestCompanyId !== getCurrentCompanyId()) {
          this.hydrationInFlight = false;
          this.hydrateFromCurrentSession();
          return;
        }

        const savedOfferings = this.loadOfferings();
        if (savedOfferings.length) {
          this.offeringsSignal.set(savedOfferings);
        }

        const savedStudents = this.loadStudents();
        if (savedStudents.length) {
          this.studentsSignal.set(savedStudents);
        }



        this.assignmentSubmissionsSignal.set(this.loadAssignmentSubmissions());

        this.backendHydrated = true;
        this.offeringsHydratedSignal.set(true);
        this.hydrationInFlight = false;
      },
    });
  }

  // Called by each profile shell's ngOnInit (admin/training-manager/student) so a NEW login in a
  // tab that already hydrated this service for a different session gets this session's own fresh
  // data — see hydrateFromCurrentSession's own comment for why this matters. Resetting
  // offeringsHydrated back to false first re-engages those shells' pageLoading overlay for the
  // duration of the re-fetch, so the previous session's now-stale data is never visible.
  refreshForCurrentSession() {
    if (this.hydrationInFlight) {
      return;
    }
    this.offeringsHydratedSignal.set(false);
    this.backendHydrated = false;
    this.hydrateFromCurrentSession();
  }

  readonly offeringAssignmentCounts = computed(() => {
    const counts = new Map<string, number>();

    for (const student of this.students()) {
      for (const offeringId of student.assignedOfferingIds) {
        counts.set(offeringId, (counts.get(offeringId) ?? 0) + 1);
      }
    }

    return counts;
  });

  createOffering(input: {
    title: string;
    type: TrainingOfferingType;
    category: string;
    description: string;
    completionDeadline: string;
    thumbnailDataUrl: string | null;
    trainingProgrammeId?: string;
    durationHours?: number;
    certificateEnabled?: boolean;
    contentItems: Array<{
      id?: string;
      kind: TrainingContentKind;
      title: string;
      assessmentType: TrainingAssessmentType | null;
      passMarkPercentage?: number;
      maxAttempts?: number;
      resourceLink: string;
      uploadedFileName: string;
      uploadedFileDataUrl?: string;
      convertedPdfUrl?: string;
      requiresAcknowledgement?: boolean;
      allowDownload?: boolean;
      durationSeconds?: number;
      questions: Array<{
        id?: string;
        prompt: string;
        questionType: TrainingQuestionType;
        points: number;
        choices: Array<{
          text: string;
          points: number;
          isCorrect: boolean;
        }>;
        matchingPairs: Array<{
          prompt: string;
          answer: string;
        }>;
        dragAndDropEnabled: boolean;
        attachmentFileName: string;
        attachmentDataUrl: string;
      }>;
      surveyQuestions: Array<{
        id?: string;
        prompt: string;
        questionType: SurveyQuestionType;
        required: boolean;
        options: Array<{ text: string }>;
        allowLongAnswer: boolean;
        ratingScale: number;
      }>;
      checkpoints?: Array<{
        id?: string;
        timestampSeconds: number;
        prompt: string;
        questionType: 'Multiple Choice' | 'True or False';
        choices: Array<{
          id?: string;
          text: string;
          isCorrect: boolean;
        }>;
      }>;
    }>;
  }): TrainingOffering | null {
    const normalizedTitle = input.title.trim();
    const normalizedCategory = input.category.trim();
    const normalizedDescription = input.description.trim();
    const normalizedContentItems = this.normalizeOfferingContentItems(input.contentItems, normalizedTitle);

    // A course made up entirely of survey units doesn't need Category/Description — see the
    // matching relaxation of those fields' Validators in admin-profile.component.ts.
    const surveyOnly = input.contentItems.length > 0 && input.contentItems.every((item) => item.kind === 'Survey');

    if (!normalizedTitle || (!surveyOnly && (!normalizedCategory || !normalizedDescription))) {
      return null;
    }

    const offeringId = this.createUniqueOfferingId(normalizedTitle);

    const newOffering: TrainingOffering = {
      id: offeringId,
      title: normalizedTitle,
      type: input.type,
      category: normalizedCategory,
      description: normalizedDescription,
      completionDeadline: input.completionDeadline,
      thumbnailDataUrl: input.thumbnailDataUrl,
      contentItems: normalizedContentItems,
      createdOn: this.formatDisplayDate(new Date()),
      status: 'Published',
      trainingProgrammeId: input.trainingProgrammeId,
      durationHours: input.durationHours,
      certificateEnabled: input.certificateEnabled,
    };

    this.offeringsSignal.update((items) => [newOffering, ...items]);
    this.saveOfferings(this.offerings());

    this.pendingOfferingWriteCount += 1;
    this.backend.createOffering(newOffering).pipe(
      finalize(() => {
        this.pendingOfferingWriteCount = Math.max(0, this.pendingOfferingWriteCount - 1);
      }),
    ).subscribe({
      next: (savedOffering) => {
        this.offeringsSignal.update((items) =>
          items.map((item) => {
            if (item.id !== savedOffering.id) return item;
            // Preserve local content data (data URLs) not stored in the backend
            return { ...savedOffering, contentItems: item.contentItems, thumbnailDataUrl: item.thumbnailDataUrl ?? savedOffering.thumbnailDataUrl };
          }),
        );
        this.saveOfferings(this.offerings());
      },
      error: () => {
        this.saveOfferings(this.offerings());
      },
    });

    return newOffering;
  }

  // Applies this call's own fields against whatever the offering *currently* is, never against a
  // stale response — see the identical reasoning on applyOfferingAssignmentLocally. Reused for
  // both the initial optimistic update and the success reconciliation below, so two updateOffering
  // calls for the SAME offering landing close together (e.g. the assign wizard's deadline update
  // right before assignStudentToOffering, or a manager rapidly saving title/content/status edits
  // while actively building out a brand-new course) can never have the later-arriving response
  // wholesale-overwrite fields a different, already-applied concurrent edit had just changed —
  // which is how a just-created course's status could silently flip back to Draft (making it
  // vanish from every assigned student, since only Published offerings sync into their courses)
  // even though every individual edit, taken on its own, set status: 'Published' correctly.
  private applyOfferingUpdateLocally(input: TrainingOfferingUpdate, normalizedContentItems: TrainingContentItem[] | undefined): TrainingOffering | null {
    let updatedOffering: TrainingOffering | null = null;

    this.offeringsSignal.update((items) =>
      items.map((item) => {
        if (item.id !== input.id) {
          return item;
        }

        updatedOffering = {
          ...item,
          title: input.title,
          type: input.type,
          category: input.category,
          description: input.description,
          completionDeadline: input.completionDeadline ?? item.completionDeadline,
          status: input.status,
          thumbnailDataUrl: input.thumbnailDataUrl,
          contentItems: normalizedContentItems ?? item.contentItems,
          trainingProgrammeId: input.trainingProgrammeId,
          durationHours: input.durationHours,
          certificateEnabled: input.certificateEnabled,
        };
        return updatedOffering;
      }),
    );

    return updatedOffering;
  }

  updateOffering(input: TrainingOfferingUpdate) {
    const normalizedTitle = input.title.trim();
    const normalizedCategory = input.category.trim();
    const normalizedDescription = input.description.trim();
    const normalizedContentItems = input.contentItems ? this.normalizeOfferingContentItems(input.contentItems, normalizedTitle) : undefined;
    const contentItemsForSurveyCheck = input.contentItems ?? this.offerings().find((offering) => offering.id === input.id)?.contentItems ?? [];
    const surveyOnly = contentItemsForSurveyCheck.length > 0 && contentItemsForSurveyCheck.every((item) => item.kind === 'Survey');

    if (!normalizedTitle || (!surveyOnly && (!normalizedCategory || !normalizedDescription))) {
      return null;
    }

    const normalizedInput: TrainingOfferingUpdate = {
      ...input,
      title: normalizedTitle,
      category: normalizedCategory,
      description: normalizedDescription,
    };

    const updatedOffering = this.applyOfferingUpdateLocally(normalizedInput, normalizedContentItems);
    this.saveOfferings(this.offerings());

    this.pendingOfferingWriteCount += 1;
    this.backend.updateOffering({ ...normalizedInput, contentItems: normalizedContentItems }).pipe(
      finalize(() => {
        this.pendingOfferingWriteCount = Math.max(0, this.pendingOfferingWriteCount - 1);
      }),
    ).subscribe({
      next: () => {
        this.applyOfferingUpdateLocally(normalizedInput, normalizedContentItems);
        this.saveOfferings(this.offerings());
      },
      error: () => {
        this.saveOfferings(this.offerings());
      },
    });

    return updatedOffering;
  }

  deleteOffering(offeringId: string) {
    const normalizedOfferingId = offeringId.trim();

    if (!normalizedOfferingId || !this.offerings().some((offering) => offering.id === normalizedOfferingId)) {
      return false;
    }

    this.offeringsSignal.update((items) => items.filter((item) => item.id !== normalizedOfferingId));
    this.studentsSignal.update((students) =>
      students.map((student) => {
        if (!student.assignedOfferingIds.includes(normalizedOfferingId)) {
          return student;
        }

        const assignedOfferingIds = student.assignedOfferingIds.filter((assignedId) => assignedId !== normalizedOfferingId);
        const assignedOfferingDeadlines = { ...(student.assignedOfferingDeadlines ?? {}) };
        delete assignedOfferingDeadlines[normalizedOfferingId];

        return {
          ...student,
          ...this.resolveAssignmentState(student, assignedOfferingIds, assignedOfferingDeadlines),
        };
      }),
    );
    this.assignmentSubmissionsSignal.update((submissions) =>
      submissions.filter((submission) => submission.offeringId !== normalizedOfferingId),
    );
    this.mentorshipSubmissionsSignal.update((submissions) =>
      submissions.filter((submission) => submission.offeringId !== normalizedOfferingId),
    );

    this.saveOfferings(this.offerings());
    this.saveAssignmentSubmissions(this.assignmentSubmissionsSignal());
    // This also just optimistically edited every affected student's assignedOfferingIds locally
    // (above) ahead of the server's own independent cleanup of the same field — same staleness
    // guard as persistStudents, for the same reason.
    this.studentsDirtyAt = Date.now();

    if (this.backendHydrated) {
      this.backend.deleteOffering(normalizedOfferingId).subscribe({
        error: () => {
          // Keep local state if the API is temporarily unavailable.
        },
      });
    }

    return true;
  }

  private normalizeOfferingContentItems(
    contentItems: Array<{
      id?: string;
      kind: TrainingContentKind;
      title: string;
      assessmentType: TrainingAssessmentType | null;
      passMarkPercentage?: number;
      maxAttempts?: number;
      resourceLink: string;
      uploadedFileName: string;
      uploadedFileDataUrl?: string;
      convertedPdfUrl?: string;
      requiresAcknowledgement?: boolean;
      allowDownload?: boolean;
      durationSeconds?: number;
      questions: Array<{
        id?: string;
        prompt: string;
        questionType: TrainingQuestionType;
        points: number;
        choices: Array<{
          text: string;
          points: number;
          isCorrect: boolean;
        }>;
        matchingPairs: Array<{
          prompt: string;
          answer: string;
        }>;
        dragAndDropEnabled: boolean;
        attachmentFileName: string;
        attachmentDataUrl?: string;
      }>;
      surveyQuestions: Array<{
        id?: string;
        prompt: string;
        questionType: SurveyQuestionType;
        required: boolean;
        options: Array<{ text: string }>;
        allowLongAnswer: boolean;
        ratingScale: number;
      }>;
      checkpoints?: Array<{
        id?: string;
        timestampSeconds: number;
        prompt: string;
        questionType: 'Multiple Choice' | 'True or False';
        choices: Array<{
          id?: string;
          text: string;
          isCorrect: boolean;
        }>;
      }>;
    }>,
    normalizedTitle: string,
  ) {
    return contentItems
      .map((item, index) => {
        const normalizedResourceLink = item.resourceLink.trim();
        const normalizedUploadedDataUrl = item.uploadedFileDataUrl?.trim() ?? '';

        return {
        id: item.id?.trim() || `${this.slugify(normalizedTitle || `item-${index + 1}`)}-${index + 1}`,
        kind: item.kind,
        title: item.title.trim(),
        assessmentType: item.kind === 'Assessment' ? item.assessmentType ?? 'Quiz' : null,
        passMarkPercentage: item.kind === 'Assessment' ? this.normalizePassMarkPercentage(item.passMarkPercentage) : undefined,
        maxAttempts: item.kind === 'Assessment' ? this.normalizeMaxAttempts(item.maxAttempts) : undefined,
        resourceLink: normalizedResourceLink,
        uploadedFileName: item.uploadedFileName.trim(),
        // Prefer hosted links for persistence and keep data-URL fallback only for older records.
        uploadedFileDataUrl: normalizedResourceLink ? '' : normalizedUploadedDataUrl,
        convertedPdfUrl: item.convertedPdfUrl?.trim() || undefined,
        requiresAcknowledgement: item.kind === 'Document' ? Boolean(item.requiresAcknowledgement) : false,
        allowDownload: item.kind === 'Document' || item.kind === 'Scorm' ? item.allowDownload !== false : undefined,
        durationSeconds: item.kind === 'Video' && typeof item.durationSeconds === 'number' && item.durationSeconds > 0
          ? Math.round(item.durationSeconds)
          : undefined,
        questions: item.kind === 'Assessment'
          ? item.questions
              .map((question) => ({
                id: question.id?.trim() || this.createAssessmentQuestionIdFallback(),
                prompt: question.prompt.trim(),
                questionType: question.questionType,
                points: Math.max(1, Number(question.points) || 1),
                // Quiz Short Answer also keeps its (single) choice — that's where its
                // admin-authored correct-answer text lives, per gradeQuizQuestion. Every other
                // assessmentType's Short Answer has no such concept (human-reviewed, or
                // auto-passing for Read and Acknowledge) and stays empty as before.
                choices: question.questionType === 'Multiple Choice' || question.questionType === 'True or False'
                  || (item.assessmentType === 'Quiz' && question.questionType === 'Short Answer')
                  ? question.choices
                      .map((choice) => ({
                        text: choice.text.trim(),
                        points: Math.max(0, Number(choice.points) || 0),
                        isCorrect: Boolean(choice.isCorrect),
                      }))
                      .filter((choice) => choice.text.length > 0)
                  : [],
                matchingPairs: question.questionType === 'Matching'
                  ? question.matchingPairs
                      .map((pair) => ({
                        prompt: pair.prompt.trim(),
                        answer: pair.answer.trim(),
                      }))
                      .filter((pair) => pair.prompt.length > 0 && pair.answer.length > 0)
                  : [],
                dragAndDropEnabled: question.questionType === 'Matching' ? Boolean(question.dragAndDropEnabled) : false,
                attachmentFileName: question.attachmentFileName.trim(),
                attachmentDataUrl: question.attachmentDataUrl?.trim() ?? '',
              }))
              .filter((question) => question.prompt.length > 0)
          : [],
        surveyQuestions: item.kind === 'Survey'
          ? item.surveyQuestions
              .map((question) => ({
                id: question.id?.trim() || this.createSurveyQuestionIdFallback(),
                prompt: question.prompt.trim(),
                questionType: question.questionType,
                required: Boolean(question.required),
                options: question.questionType === 'Choice' || question.questionType === 'Checkboxes'
                  ? question.options.map((option) => ({ text: option.text.trim() })).filter((option) => option.text.length > 0)
                  : [],
                allowLongAnswer: question.questionType === 'Text' ? Boolean(question.allowLongAnswer) : false,
                ratingScale: question.questionType === 'Rating' ? Math.min(10, Math.max(2, Math.round(question.ratingScale) || 5)) : 5,
              }))
              .filter((question) => question.prompt.length > 0)
          : [],
        checkpoints: item.kind === 'Video'
          ? (item.checkpoints ?? [])
              .map((checkpoint) => ({
                id: checkpoint.id?.trim() || this.createVideoCheckpointIdFallback(),
                timestampSeconds: Math.max(0, Math.round(Number(checkpoint.timestampSeconds) || 0)),
                prompt: checkpoint.prompt.trim(),
                questionType: checkpoint.questionType,
                choices: checkpoint.choices
                  .map((choice) => ({
                    id: choice.id?.trim() || this.createVideoCheckpointChoiceIdFallback(),
                    text: choice.text.trim(),
                    isCorrect: Boolean(choice.isCorrect),
                  }))
                  .filter((choice) => choice.text.length > 0),
              }))
              .filter((checkpoint) => checkpoint.prompt.length > 0 && checkpoint.choices.some((choice) => choice.isCorrect))
              .sort((a, b) => a.timestampSeconds - b.timestampSeconds)
          : [],
          };
          })
      .filter((item) => item.title.length > 0);
  }

  private createVideoCheckpointIdFallback() {
    return `checkpoint-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private createVideoCheckpointChoiceIdFallback() {
    return `checkpoint-choice-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private createSurveyQuestionIdFallback() {
    return `survey-q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private createAssessmentQuestionIdFallback() {
    return `assessment-q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  }

  private normalizePassMarkPercentage(value: number | undefined) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return undefined;
    }

    return Math.min(100, Math.max(1, Math.round(value)));
  }

  private normalizeMaxAttempts(value: number | undefined) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return undefined;
    }

    return Math.max(1, Math.round(value));
  }

  assignStudentToOffering(studentId: string, offeringId: string, deadline?: string) {
    this.applyOfferingAssignmentLocally(studentId, offeringId, true, deadline);
    this.persistStudentOfferingAssignment(studentId, offeringId, true, deadline);
  }

  removeStudentFromOffering(studentId: string, offeringId: string) {
    const changed = this.applyOfferingAssignmentLocally(studentId, offeringId, false);
    this.persistStudentOfferingAssignment(studentId, offeringId, false);

    return changed ? 1 : 0;
  }

  // Applies the add/remove against whatever assignedOfferingIds *currently* is, never against a
  // captured-earlier snapshot — critical when several offerings are being assigned to the same
  // student back-to-back (the assign wizard's bulk loop does exactly this): each call's own
  // network response only reflects that one call's own commit, so re-deriving from the latest
  // local state here (both for the initial optimistic update AND for reconciling a successful
  // response, see persistStudentOfferingAssignment) keeps multiple concurrent assignments to the
  // same student from stepping on each other. Returns whether anything actually changed.
  // deadline is this student's own per-course override chosen at assignment time — never applied
  // to the offering itself. Falls back to the offering's own legacy completionDeadline when left
  // blank, matching setStudentOfferingAssignment server-side.
  private applyOfferingAssignmentLocally(studentId: string, offeringId: string, assigned: boolean, deadline?: string): boolean {
    const assignedOffering = assigned ? this.offerings().find((offering) => offering.id === offeringId) : undefined;
    let changed = false;

    this.studentsSignal.update((students) =>
      students.map((student) => {
        if (student.id !== studentId) {
          return student;
        }

        const isCurrentlyAssigned = student.assignedOfferingIds.includes(offeringId);
        if (assigned === isCurrentlyAssigned) {
          return student;
        }

        changed = true;
        const nextAssignedOfferingIds = assigned
          ? [...student.assignedOfferingIds, offeringId]
          : student.assignedOfferingIds.filter((assignedId) => assignedId !== offeringId);

        const nextAssignedOfferingDeadlines = { ...(student.assignedOfferingDeadlines ?? {}) };
        let latestAssignedDeadline: string | undefined;
        if (assigned) {
          const resolvedNewDeadline = deadline?.trim() || assignedOffering?.completionDeadline || undefined;
          if (resolvedNewDeadline) {
            nextAssignedOfferingDeadlines[offeringId] = resolvedNewDeadline;
            latestAssignedDeadline = resolvedNewDeadline;
          }
        } else {
          delete nextAssignedOfferingDeadlines[offeringId];
        }

        return {
          ...student,
          ...this.resolveAssignmentState(student, nextAssignedOfferingIds, nextAssignedOfferingDeadlines, latestAssignedDeadline),
        };
      }),
    );

    return changed;
  }

  // Scoped to just this one student's assignedOfferingIds via a dedicated endpoint instead of
  // persistStudents' full-roster patch — a manager's local roster snapshot can be stale for
  // students they didn't just touch (most commonly: another manager's concurrent assignment to a
  // *different* student), and patchManagerState's merge would otherwise let that staleness
  // silently revert it.
  //
  // Neither the success nor the error path touches anything but this ONE offeringId, deliberately.
  // An earlier version reconciled success by adopting the response record wholesale, and rolled
  // back failure to a snapshot captured before this call's own optimistic update — both looked
  // correct for a single assignment in isolation, but broke as soon as several offerings were
  // assigned to the *same* student back-to-back (exactly what the assign wizard's bulk loop does
  // when setting a student up with their initial courses): each call's response/rollback only
  // knows about its own commit, so whichever one settled last would silently overwrite whatever
  // the other concurrent calls had already added — a freshly-assigned course vanishing right after
  // being set up. Using the same idempotent add/remove (applyOfferingAssignmentLocally) for
  // confirmation *and* rollback means every call can only ever affect its own offeringId, so
  // concurrent calls for the same student can never step on each other regardless of arrival order.
  private persistStudentOfferingAssignment(studentId: string, offeringId: string, assigned: boolean, deadline?: string) {
    this.studentsDirtyAt = Date.now();
    this.saveStudents(this.students());

    if (!this.backendHydrated) {
      return;
    }

    this.pendingStudentWriteCount += 1;
    this.backend.setStudentOfferingAssignment(studentId, offeringId, assigned, deadline).pipe(
      finalize(() => {
        this.pendingStudentWriteCount = Math.max(0, this.pendingStudentWriteCount - 1);
      }),
    ).subscribe({
      next: () => {
        this.applyOfferingAssignmentLocally(studentId, offeringId, assigned, deadline);
        this.saveStudents(this.students());
      },
      error: () => {
        this.applyOfferingAssignmentLocally(studentId, offeringId, !assigned);
        this.saveStudents(this.students());
      },
    });
  }

  updateStudent(studentId: string, input: EnrollmentStudentInput) {
    const normalizedName = input.name.trim();
    const normalizedSurname = input.surname.trim();
    const normalizedGroup = input.group.trim();
    const normalizedEmail = input.email.trim();
    const normalizedDepartment = input.department.trim();

    if (
      !normalizedName ||
      !normalizedSurname ||
      !normalizedGroup ||
      !input.dateEnrolled ||
      !input.deadlineDate ||
      !normalizedEmail ||
      !normalizedDepartment
    ) {
      return;
    }

    this.studentsSignal.update((students) =>
      students.map((student) =>
        student.id === studentId
          ? {
              ...student,
              name: normalizedName,
              surname: normalizedSurname,
              group: normalizedGroup,
              dateEnrolled: input.dateEnrolled,
              deadlineDate: input.deadlineDate,
              email: normalizedEmail,
              jobTitle: input.jobTitle === undefined ? student.jobTitle : input.jobTitle.trim(),
              idNumber: input.idNumber === undefined ? student.idNumber : input.idNumber.trim(),
              activeStatus: input.activeStatus === undefined ? student.activeStatus : input.activeStatus,
              department: normalizedDepartment,
              lineManager: input.lineManager === undefined ? student.lineManager : input.lineManager.trim(),
              lineManagerId: input.lineManagerId === undefined ? student.lineManagerId : (input.lineManagerId.trim() || undefined),
              ofoCode: input.ofoCode === undefined ? student.ofoCode : input.ofoCode.trim(),
              race: input.race === undefined ? student.race : input.race.trim(),
              gender: input.gender === undefined ? student.gender : input.gender.trim(),
              municipality: input.municipality === undefined ? student.municipality : input.municipality.trim(),
              dateOfBirth: input.dateOfBirth === undefined ? student.dateOfBirth : input.dateOfBirth.trim(),
              nqfLevel: input.nqfLevel === undefined ? student.nqfLevel : input.nqfLevel.trim(),
              disability: input.disability === undefined ? student.disability : input.disability,
              disabilityType: input.disabilityType === undefined ? student.disabilityType : input.disabilityType.trim(),
              idDocumentFileName: input.idDocumentFileName === undefined ? student.idDocumentFileName : input.idDocumentFileName.trim(),
              idDocumentUrl: input.idDocumentUrl === undefined ? student.idDocumentUrl : input.idDocumentUrl.trim(),
              qualification: input.qualification === undefined ? student.qualification : input.qualification.trim(),
              qualificationCertificateFileName: input.qualificationCertificateFileName === undefined ? student.qualificationCertificateFileName : input.qualificationCertificateFileName.trim(),
              qualificationCertificateUrl: input.qualificationCertificateUrl === undefined ? student.qualificationCertificateUrl : input.qualificationCertificateUrl.trim(),
              employmentType: input.employmentType === undefined ? student.employmentType : input.employmentType,
              agreementDocumentFileName: input.agreementDocumentFileName === undefined ? student.agreementDocumentFileName : input.agreementDocumentFileName.trim(),
              agreementDocumentUrl: input.agreementDocumentUrl === undefined ? student.agreementDocumentUrl : input.agreementDocumentUrl.trim(),
              role: input.role,
              isAdmin: input.isAdmin,
            }
          : student,
      ),
    );

    this.persistStudents();
  }

  bulkUpsertStudents(inputs: EnrollmentStudentInput[]) {
    const normalizedInputs = inputs
      .map((input) => this.normalizeStudentInput(input))
      .filter((input): input is EnrollmentStudentInput => input !== null);

    if (!normalizedInputs.length) {
      return { added: 0, updated: 0, skipped: inputs.length };
    }

    let added = 0;
    let updated = 0;

    this.studentsSignal.update((students) => {
      const nextStudents = [...students];
      const studentsByEmail = new Map(nextStudents.map((student) => [student.email.toLowerCase(), student]));
      const usedIds = new Set(nextStudents.map((student) => student.id));

      for (const input of normalizedInputs) {
        const emailKey = input.email.toLowerCase();
        const existing = studentsByEmail.get(emailKey);

        if (existing) {
          const existingIndex = nextStudents.findIndex((student) => student.id === existing.id);
          if (existingIndex >= 0) {
            nextStudents[existingIndex] = {
              ...existing,
              ...input,
            };
            studentsByEmail.set(emailKey, nextStudents[existingIndex]);
            updated += 1;
          }

          continue;
        }

        const id = this.createUniqueStudentId(input, usedIds);
        usedIds.add(id);

        const newStudent: EnrollmentStudent = {
          id,
          ...input,
          jobTitle: input.jobTitle?.trim() ?? '',
          idNumber: input.idNumber?.trim() ?? '',
          activeStatus: input.activeStatus ?? 'Active',
          status: 'Not Yet Started',
          assignedOfferingIds: [],
          lineManager: input.lineManager?.trim() ?? '',
          ...(input.lineManagerId?.trim() ? { lineManagerId: input.lineManagerId.trim() } : {}),
          ofoCode: input.ofoCode?.trim() ?? '',
          race: input.race?.trim() ?? '',
          gender: input.gender?.trim() ?? '',
          municipality: input.municipality?.trim() ?? '',
          disability: input.disability ?? 'No',
          disabilityType: input.disabilityType?.trim() ?? '',
        };

        nextStudents.push(newStudent);
        studentsByEmail.set(emailKey, newStudent);
        added += 1;
      }

      return nextStudents;
    });

    this.persistStudents();

    return {
      added,
      updated,
      skipped: inputs.length - normalizedInputs.length,
    };
  }

  // Deliberately NOT routed through persistStudents/PUT /api/manager-state — that endpoint's
  // production (Firestore) handler treats `students` as a set of upserts keyed by id, never as
  // the full authoritative roster, so a student simply omitted from the patch (the old behavior
  // here) was never actually deleted server-side: their record and linked login both survived
  // forever, permanently and irreversibly consuming a license seat with no way to reclaim it.
  // DELETE /api/students/:studentId is a real, dedicated removal that also drops the linked
  // authAccounts login — see LmsRepository.deleteStudent / its Firestore override. Await +
  // optimistic update + rollback on failure, same pattern as submitAssignmentSubmission, so a
  // failed delete doesn't leave the admin's own view out of sync with the server.
  async deleteStudent(studentId: string): Promise<boolean> {
    const normalizedStudentId = studentId.trim();

    if (!normalizedStudentId) {
      return false;
    }

    const previousStudents = this.studentsSignal();
    if (!previousStudents.some((student) => student.id === normalizedStudentId)) {
      return false;
    }

    this.studentsSignal.set(previousStudents.filter((student) => student.id !== normalizedStudentId));
    this.saveStudents(this.students());

    if (!this.backendHydrated) {
      return true;
    }

    const deleted = await this.persistStudentDeletion(normalizedStudentId);
    if (!deleted) {
      this.studentsSignal.set(previousStudents);
      this.saveStudents(this.students());
    }

    return deleted;
  }

  private persistStudentDeletion(studentId: string): Promise<boolean> {
    return new Promise((resolve) => {
      this.backend.deleteStudent(studentId).subscribe({
        next: () => resolve(true),
        error: () => resolve(false),
      });
    });
  }

  // Goes through the same scoped removeStudentFromOffering per member as the Assign Wizard
  // already uses for group-assign (assignStudentToOffering in a loop) — NOT the generic
  // persistStudents()/patchManagerState path this used to take. assignedOfferingIds is
  // deliberately pinned to the server's own value by mergeEnrollmentStudentRecord (repository.ts)
  // for every write that goes through that generic path, specifically so a stale roster snapshot
  // can never silently revert a real, concurrent assignment change — which meant this method's
  // own attempt to remove an offering via that same path could never actually persist: the UI
  // showed it removed, then it silently reappeared on the next reload.
  removeGroupFromOffering(groupName: string, offeringId: string) {
    const normalizedGroupName = groupName.trim();

    if (!normalizedGroupName) {
      return 0;
    }

    const affectedStudentIds = this.students()
      .filter((student) => student.group === normalizedGroupName && student.assignedOfferingIds.includes(offeringId))
      .map((student) => student.id);

    for (const studentId of affectedStudentIds) {
      this.removeStudentFromOffering(studentId, offeringId);
    }

    return affectedStudentIds.length;
  }

  updateGroup(groupName: string, input: { name: string; startDate: string; endDate: string; additionalStudentIds?: string[]; removedStudentIds?: string[] }) {
    const normalizedCurrentName = groupName.trim();
    const normalizedNextName = input.name.trim();
    const additionalStudentIds = new Set(input.additionalStudentIds ?? []);
    const removedStudentIds = new Set(input.removedStudentIds ?? []);

    if (!normalizedCurrentName || !normalizedNextName || !input.startDate || !input.endDate) {
      return;
    }

    this.studentsSignal.update((students) =>
      students.map((student) =>
        removedStudentIds.has(student.id)
          ? {
              ...student,
              group: 'Ungrouped',
            }
          : student.group === normalizedCurrentName || additionalStudentIds.has(student.id)
          ? {
              ...student,
              group: normalizedNextName,
              dateEnrolled: input.startDate,
              deadlineDate: input.endDate,
            }
          : student,
      ),
    );

    this.persistStudents();
  }

  createGroup(input: { name: string; startDate: string; endDate: string; studentIds: string[] }) {
    const normalizedName = input.name.trim();
    const studentIds = new Set(input.studentIds);

    if (!normalizedName || !input.startDate || !input.endDate || studentIds.size === 0) {
      return;
    }

    this.studentsSignal.update((students) =>
      students.map((student) =>
        studentIds.has(student.id)
          ? {
              ...student,
              group: normalizedName,
              dateEnrolled: input.startDate,
              deadlineDate: input.endDate,
            }
          : student,
      ),
    );

    this.persistStudents();
  }

  deleteGroup(groupName: string) {
    const normalizedGroupName = groupName.trim();

    if (!normalizedGroupName) {
      return;
    }

    this.studentsSignal.update((students) =>
      students.map((student) =>
        student.group === normalizedGroupName
          ? {
              ...student,
              group: 'Ungrouped',
            }
          : student,
      ),
    );

    this.persistStudents();
  }

  offeringsForStudent(student: EnrollmentStudent) {
    const assignments = new Set(student.assignedOfferingIds);
    return this.offerings().filter((offering) => assignments.has(offering.id));
  }

  offeringsForGroup(students: EnrollmentStudent[]) {
    const assignments = new Set(students.flatMap((student) => student.assignedOfferingIds));
    return this.offerings().filter((offering) => assignments.has(offering.id));
  }

  markManagerMessageRead(messageId: string) {
    this.managerMessagesSignal.update((messages) =>
      messages.map((message) =>
        message.id === messageId
          ? {
              ...message,
              unread: false,
            }
          : message,
      ),
    );

    this.persistManagerMessages();
  }

  sendManagerMessage(recipient: string, subject: string, message: string) {
    const normalizedRecipient = recipient.trim();
    const normalizedSubject = subject.trim();
    const normalizedMessage = message.trim();

    if (!normalizedRecipient || !normalizedSubject || !normalizedMessage) {
      return;
    }

    this.managerMessagesSignal.update((messages) => [
      {
        id: `manager-message-${Date.now()}`,
        sender: `To: ${normalizedRecipient}`,
        subject: normalizedSubject,
        preview: normalizedMessage,
        body: normalizedMessage,
        time: 'Just now',
        unread: false,
        replies: [],
      },
      ...messages,
    ]);

    this.persistManagerMessages();
    this.deliverManagerMessageToStudent(normalizedRecipient, normalizedSubject, normalizedMessage);
  }

  replyToManagerMessage(messageId: string, message: string) {
    const normalizedMessage = message.trim();

    if (!normalizedMessage) {
      return;
    }

    this.managerMessagesSignal.update((messages) =>
      messages.map((item) =>
        item.id === messageId
          ? {
              ...item,
              replies: [
                ...item.replies,
                {
                  id: `${messageId}-reply-${Date.now()}`,
                  sender: this.profile().name,
                  body: normalizedMessage,
                  time: 'Just now',
                  authorType: 'manager',
                  deliveryState: 'Sent',
                },
              ],
            }
          : item,
      ),
    );

    this.persistManagerMessages();

    // Deliver the manager's reply to the student's snapshot so the learner can see it.
    const originalThread = this.managerMessagesSignal().find((m) => m.id === messageId);
    if (originalThread) {
      this.deliverManagerReplyToStudent(originalThread.sender, originalThread.subject, normalizedMessage);
    }
  }

  private deliverManagerReplyToStudent(studentName: string, subject: string, message: string) {
    const student = this.findStudentByMessageRecipient(studentName);

    if (!student) {
      return;
    }

    const normalizedSubject = subject.trim().toLocaleLowerCase();

    this.backend.getStudentSnapshot(student.id).subscribe({
      next: (snapshot) => {
        const threadIndex = snapshot.messages.findIndex(
          (m) => m.subject.trim().toLocaleLowerCase() === normalizedSubject,
        );

        if (threadIndex === -1) {
          return;
        }

        const thread = snapshot.messages[threadIndex];
        const reply = {
          id: `${thread.id}-reply-${Date.now()}`,
          sender: this.profile().name,
          body: message,
          time: 'Just now',
          authorType: 'contact' as const,
          deliveryState: 'Delivered' as const,
        };

        const updatedMessages = snapshot.messages.map((m, i) =>
          i === threadIndex ? { ...m, unread: true, replies: [...m.replies, reply] } : m,
        );

        this.backend.updateStudentSnapshot({ ...snapshot, messages: updatedMessages }, student.id).subscribe({
          error: () => {
            // Non-critical — manager reply is already recorded on the manager side.
          },
        });
      },
      error: () => {
        // Ignore if student snapshot is unavailable.
      },
    });
  }

  createMentorshipAssignment(input: {
    menteeId: string;
    mentorshipStartDate: string;
    jobTitle: string;
    mentorName: string;
    mentorSurname: string;
  }) {
    const mentee = this.students().find((student) => student.id === input.menteeId.trim());
    const mentorshipStartDate = input.mentorshipStartDate;
    const jobTitle = input.jobTitle.trim();
    const mentorName = input.mentorName.trim();
    const mentorSurname = input.mentorSurname.trim();

    if (!mentee || !mentorshipStartDate || !jobTitle || !mentorName || !mentorSurname) {
      return;
    }

    const existingAssignment = this.mentorshipAssignmentsSignal().find((assignment) => assignment.menteeId === mentee.id);

    if (existingAssignment) {
      this.updateMentorshipAssignment(existingAssignment.id, {
        menteeId: mentee.id,
        mentorshipStartDate,
        jobTitle,
        mentorName,
        mentorSurname,
      });
      return;
    }

    this.mentorshipAssignmentsSignal.update((assignments) => [
      {
        id: `mentorship-assignment-${mentee.id}`,
        menteeId: mentee.id,
        menteeName: mentee.name,
        menteeSurname: mentee.surname,
        mentorshipStartDate,
        jobTitle,
        mentorName,
        mentorSurname,
      },
      ...assignments,
    ]);

    this.persistMentorshipAssignments();
  }

  createBulkMentorshipAssignments(input: { menteeIds: string[] }) {
    const uniqueMenteeIds = Array.from(new Set(input.menteeIds.map((menteeId) => menteeId.trim()).filter(Boolean)));

    if (!uniqueMenteeIds.length) {
      return;
    }

    const today = new Date();
    const mentorshipStartDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

    for (const menteeId of uniqueMenteeIds) {
      const mentee = this.students().find((student) => student.id === menteeId);
      const existingAssignment = this.mentorshipAssignmentsSignal().find((assignment) => assignment.menteeId === menteeId);

      if (!mentee || existingAssignment) {
        continue;
      }

      this.mentorshipAssignmentsSignal.update((assignments) => [
        {
          id: `mentorship-assignment-${mentee.id}`,
          menteeId: mentee.id,
          menteeName: mentee.name,
          menteeSurname: mentee.surname,
          mentorshipStartDate,
          jobTitle: mentee.jobTitle,
          mentorName: '',
          mentorSurname: '',
        },
        ...assignments,
      ]);
    }

    this.persistMentorshipAssignments();
  }

  updateMentorshipAssignment(assignmentId: string, input: {
    menteeId: string;
    mentorshipStartDate: string;
    jobTitle: string;
    mentorName: string;
    mentorSurname: string;
  }) {
    const normalizedAssignmentId = assignmentId.trim();
    const mentee = this.students().find((student) => student.id === input.menteeId.trim());
    const mentorshipStartDate = input.mentorshipStartDate;
    const jobTitle = input.jobTitle.trim();
    const mentorName = input.mentorName.trim();
    const mentorSurname = input.mentorSurname.trim();

    if (!normalizedAssignmentId || !mentee || !mentorshipStartDate || !jobTitle || !mentorName || !mentorSurname) {
      return;
    }

    this.mentorshipAssignmentsSignal.update((assignments) =>
      assignments.map((assignment) =>
        assignment.id === normalizedAssignmentId
          ? {
              ...assignment,
              menteeId: mentee.id,
              menteeName: mentee.name,
              menteeSurname: mentee.surname,
              mentorshipStartDate,
              jobTitle,
              mentorName,
              mentorSurname,
            }
          : assignment,
      ),
    );

    this.persistMentorshipAssignments();
  }

  deleteMentorshipAssignment(assignmentId: string) {
    const normalizedAssignmentId = assignmentId.trim();

    if (!normalizedAssignmentId) {
      return;
    }

    this.mentorshipAssignmentsSignal.update((assignments) =>
      assignments.filter((assignment) => assignment.id !== normalizedAssignmentId),
    );

    this.persistMentorshipAssignments();
  }

  mentorshipSubmissionForStudentOffering(studentId: string, offeringId: string, assessmentStepId?: string, includeLegacyFallback = true) {
    const submissions = this.mentorshipSubmissionsSignal().filter((submission) => submission.studentId === studentId && submission.offeringId === offeringId);
    if (!assessmentStepId) {
      return submissions[0] ?? null;
    }

    const matchingSubmission = submissions.find((submission) => submission.assessmentStepId === assessmentStepId);
    if (matchingSubmission) {
      return matchingSubmission;
    }

    return includeLegacyFallback
      ? submissions.find((submission) => !submission.assessmentStepId) ?? null
      : null;
  }

  assignmentSubmissionForStudentOffering(studentId: string, offeringId: string, assessmentStepId?: string, includeLegacyFallback = true) {
    const submissions = this.assignmentSubmissionsSignal().filter((submission) => submission.studentId === studentId && submission.offeringId === offeringId);
    if (!assessmentStepId) {
      return submissions[0] ?? null;
    }

    const matchingSubmission = submissions.find((submission) => submission.assessmentStepId === assessmentStepId);
    if (matchingSubmission) {
      return matchingSubmission;
    }

    return includeLegacyFallback
      ? submissions.find((submission) => !submission.assessmentStepId) ?? null
      : null;
  }

  // Simpler than the two lookups above — a survey has no per-question step id (it's one record
  // covering every question, submitted together), so matching on contentItemId directly is
  // exact, no legacy-fallback concept needed.
  surveySubmissionForStudentOffering(studentId: string, offeringId: string, contentItemId: string) {
    return this.surveySubmissionsSignal().find((submission) =>
      submission.studentId === studentId && submission.offeringId === offeringId && submission.contentItemId === contentItemId,
    ) ?? null;
  }

  submitMentorshipSubmission(input: {
    studentId: string;
    offeringId: string;
    assessmentStepId?: string;
    assessmentTitle?: string;
    mentorName: string;
    sessionDate: string;
    actionPlan: string;
  }): LearnerSubmissionResult {
    const student = this.students().find((item) => item.id === input.studentId);
    const offering = this.offerings().find((item) => item.id === input.offeringId);
    const mentorshipStep = this.findAssessmentStep(offering, 'Mentorship', input.assessmentStepId);
    const mentorName = input.mentorName.trim();
    const sessionDate = input.sessionDate.trim();
    const actionPlan = input.actionPlan.trim();
    const assessmentStepId = input.assessmentStepId?.trim() ?? '';
    const assessmentTitle = input.assessmentTitle?.trim() || mentorshipStep?.item.title || '';

    if (!student || !offering || !mentorshipStep || !assessmentTitle) {
      return {
        ok: false,
        message: 'This mentorship response could not be submitted right now. Refresh the course and try again.',
      };
    }

    if (!mentorName || !sessionDate || !actionPlan) {
      return {
        ok: false,
        message: 'Complete the mentor name, session date, and action plan before submitting.',
      };
    }

    const submittedAt = this.formatDisplayDate(new Date());
    const maxAttempts = this.normalizeMaxAttempts(mentorshipStep.item.maxAttempts);
    let submissionRejected = false;

    this.mentorshipSubmissionsSignal.update((submissions) => {
      const existingSubmission = submissions.find((submission) =>
        submission.studentId === student.id
        && submission.offeringId === offering.id
        && (submission.assessmentStepId ?? '') === assessmentStepId,
      );
      const nextAttemptsUsed = (existingSubmission ? existingSubmission.attemptsUsed ?? 1 : 0) + 1;
      const recordIdSuffix = assessmentStepId.replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '') || 'default';

      if (maxAttempts !== undefined && nextAttemptsUsed > maxAttempts) {
        submissionRejected = true;
        return submissions;
      }

      if (!existingSubmission) {
        return [
          {
            id: `mentorship-${student.id}-${offering.id}-${recordIdSuffix}`,
            studentId: student.id,
            studentName: `${student.name} ${student.surname}`,
            studentEmail: student.email,
            courseId: offering.id,
            offeringId: offering.id,
            offeringTitle: offering.title,
            assessmentId: mentorshipStep.stepId,
            assessmentStepId: assessmentStepId || undefined,
            assessmentTitle,
            mentorName,
            sessionDate,
            actionPlan,
            attemptsUsed: nextAttemptsUsed,
            submittedAt,
            status: 'Pending Review',
            reviewerName: null,
            reviewerFeedback: '',
            reviewedAt: null,
          },
          ...submissions,
        ];
      }

      return submissions.map((submission) =>
        submission.id === existingSubmission.id
          ? {
              ...submission,
              courseId: offering.id,
              assessmentId: mentorshipStep.stepId,
              assessmentStepId: assessmentStepId || undefined,
              assessmentTitle,
              mentorName,
              sessionDate,
              actionPlan,
              attemptsUsed: nextAttemptsUsed,
              submittedAt,
              status: 'Pending Review',
              reviewerName: null,
              reviewerFeedback: '',
              reviewedAt: null,
            }
          : submission,
      );
    });

    if (submissionRejected) {
      return {
        ok: false,
        message: 'No attempts remain for this mentorship response.',
      };
    }

    this.persistMentorshipSubmissions();
    return { ok: true };
  }

  submitMentorshipFormSubmission(input: {
    studentId: string;
    studentName: string;
    studentEmail: string;
    mentorName: string;
    formId: 'profile' | 'objectives' | 'progress-report';
    formTitle: string;
    actionPlan: string;
    sessionDate?: string;
    profileData?: {
      jobTitle: string;
      mentorName: string;
      mentorSurname: string;
    };
  }) {
    const studentId = input.studentId.trim();
    const student = this.students().find((item) => item.id === studentId);
    const studentName = student ? `${student.name} ${student.surname}` : input.studentName.trim();
    const studentEmail = student?.email ?? input.studentEmail.trim();
    const mentorName = input.mentorName.trim();
    const formId = input.formId.trim();
    const formTitle = input.formTitle.trim();
    const actionPlan = input.actionPlan.trim();
    const submittedAt = this.formatDisplayDate(new Date());
    const sessionDate = input.sessionDate?.trim() || submittedAt;
    const mentorshipFormsOfferingId = 'mentorship-workspace-forms';

    if (!studentId || !studentName || !studentEmail || !mentorName || !formId || !formTitle || !actionPlan) {
      return;
    }

    const nextSubmission: MentorshipSubmissionRecord = {
      id: `mentorship-form-${studentId}-${formId}`,
      studentId,
      studentName,
      studentEmail,
      courseId: mentorshipFormsOfferingId,
      offeringId: mentorshipFormsOfferingId,
      offeringTitle: 'Mentorship Workspace',
      assessmentId: `mentorship-form-${formId}`,
      assessmentStepId: `mentorship-form-${formId}`,
      assessmentTitle: formTitle,
      mentorName,
      sessionDate,
      actionPlan,
      submittedAt,
      status: 'Pending Review',
      reviewerName: null,
      reviewerFeedback: '',
      reviewedAt: null,
    };

    this.mentorshipSubmissionsSignal.update((submissions) => {
      const existingSubmission = submissions.find((submission) => submission.id === nextSubmission.id);

      if (!existingSubmission) {
        return [nextSubmission, ...submissions];
      }

      return submissions.map((submission) =>
        submission.id === existingSubmission.id ? nextSubmission : submission,
      );
    });

    this.persistMentorshipSubmissions();

    // When the mentorship profile form is saved, upsert the corresponding
    // mentorship assignment row so the manager's mentorship tab always shows
    // the latest mentee + mentor details.
    if (input.formId === 'profile' && input.profileData) {
      const profileData = input.profileData;
      const jobTitle = profileData.jobTitle.trim() || student?.jobTitle?.trim() || '';
      const mentorName = profileData.mentorName.trim();
      const mentorSurname = profileData.mentorSurname.trim();

      if (jobTitle && mentorName && mentorSurname) {
        const today = new Date();
        const mentorshipStartDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;

        this.createMentorshipAssignment({
          menteeId: studentId,
          mentorshipStartDate,
          jobTitle,
          mentorName,
          mentorSurname,
        });
      }
    }
  }

  async submitAssignmentSubmission(input: {
    studentId: string;
    offeringId: string;
    assessmentStepId?: string;
    assessmentTitle?: string;
    questionType: 'Short Answer' | 'Long Answer' | 'Document Upload';
    responseText?: string;
    documentFileName?: string;
    documentDataUrl?: string;
    assignedReviewerId?: string;
  }): Promise<LearnerSubmissionResult> {
    const student = this.students().find((item) => item.id === input.studentId);
    const offering = this.offerings().find((item) => item.id === input.offeringId);
    const assignmentStep = this.findAssessmentStep(offering, 'Assignment', input.assessmentStepId);
    const assignmentItem = assignmentStep?.item;
    const assignmentQuestion = assignmentStep?.question;
    const responseText = input.responseText?.trim() ?? '';
    const documentFileName = input.documentFileName?.trim() ?? '';
    const documentDataUrl = input.documentDataUrl?.trim() ?? '';
    const assessmentStepId = input.assessmentStepId?.trim() ?? '';
    const assessmentTitle = input.assessmentTitle?.trim() || assignmentItem?.title || '';

    if (!student || !offering || !assignmentItem || !assignmentQuestion || !assessmentTitle) {
      return {
        ok: false,
        message: 'This assignment could not be submitted right now. Refresh the course and try again.',
      };
    }

    if (
      assignmentQuestion.questionType !== 'Short Answer'
      && assignmentQuestion.questionType !== 'Long Answer'
      && assignmentQuestion.questionType !== 'Document Upload'
    ) {
      return {
        ok: false,
        message: 'This assignment question is not supported for learner submissions yet.',
      };
    }

    if (assignmentQuestion.questionType !== input.questionType) {
      return {
        ok: false,
        message: 'This assignment no longer matches the latest course version. Refresh the course and try again.',
      };
    }

    if ((input.questionType === 'Short Answer' || input.questionType === 'Long Answer') && !responseText) {
      return {
        ok: false,
        message: 'Enter your assignment response before submitting.',
      };
    }

    if (input.questionType === 'Document Upload' && (!documentFileName || !documentDataUrl)) {
      return {
        ok: false,
        message: 'Choose a document before submitting this assignment.',
      };
    }

    const submittedAt = this.formatDisplayDate(new Date());
    const maxAttempts = this.normalizeMaxAttempts(assignmentItem.maxAttempts);
    const existingSubmission = this.assignmentSubmissionsSignal().find((submission) =>
      submission.studentId === student.id
      && submission.offeringId === offering.id
      && (submission.assessmentStepId ?? '') === assessmentStepId,
    );
    const nextAttemptsUsed = (existingSubmission ? existingSubmission.attemptsUsed ?? 1 : 0) + 1;

    if (maxAttempts !== undefined && nextAttemptsUsed > maxAttempts) {
      return {
        ok: false,
        message: 'No attempts remain for this assignment.',
      };
    }

    const recordIdSuffix = assessmentStepId.replace(/[^a-z0-9-]+/gi, '-').replace(/^-+|-+$/g, '') || 'default';
    // Falls back to whatever was already assigned on a resubmission (revision flow) rather than
    // silently dropping it just because the student didn't touch the picker again — an explicit
    // different pick still overrides it.
    const chosenReviewerId = input.assignedReviewerId || existingSubmission?.assignedReviewerId;
    const chosenReviewer = chosenReviewerId
      ? this.administratorsSignal().find((admin) => admin.id === chosenReviewerId)
      : undefined;

    const nextSubmission: AssignmentSubmissionRecord = {
      id: existingSubmission?.id ?? `assignment-${student.id}-${offering.id}-${recordIdSuffix}`,
      studentId: student.id,
      studentName: `${student.name} ${student.surname}`,
      studentEmail: student.email,
      courseId: offering.id,
      offeringId: offering.id,
      offeringTitle: offering.title,
      assessmentId: assignmentStep.stepId,
      assessmentStepId: assessmentStepId || undefined,
      assessmentTitle,
      questionType: input.questionType,
      responseText: input.questionType === 'Short Answer' || input.questionType === 'Long Answer' ? responseText : '',
      documentFileName: input.questionType === 'Document Upload' ? documentFileName : '',
      documentDataUrl: input.questionType === 'Document Upload' ? documentDataUrl : '',
      possiblePoints: assignmentQuestion.points,
      attemptsUsed: nextAttemptsUsed,
      awardedPoints: null,
      submittedAt,
      status: 'Pending Review',
      reviewerName: null,
      reviewerFeedback: '',
      reviewedAt: null,
      assignedReviewerId: chosenReviewer?.id,
      assignedReviewerName: chosenReviewer?.name,
      assignedReviewerEmail: chosenReviewer?.email,
    };

    const previousSubmissions = this.assignmentSubmissionsSignal();
    const nextSubmissions = !existingSubmission
      ? [nextSubmission, ...previousSubmissions]
      : previousSubmissions.map((submission) =>
      submission.id === existingSubmission.id ? nextSubmission : submission,
    );

    this.assignmentSubmissionsSignal.set(nextSubmissions);
    this.saveAssignmentSubmissions(nextSubmissions);

    const saved = await this.persistAssignmentSubmission(nextSubmission);
    if (!saved) {
      this.assignmentSubmissionsSignal.set(previousSubmissions);
      this.saveAssignmentSubmissions(previousSubmissions);
      return { ok: false, message: 'Your assignment could not be submitted. Please check your connection and try again.' };
    }

    return { ok: true };
  }

  // Await + optimistic update + rollback on failure, same as submitAssignmentSubmission above —
  // not the fire-and-forget pattern submitMentorshipSubmission uses, since the caller (the
  // student "Submit survey" button) needs to know whether it actually reached the server before
  // locking the form into its read-only submitted state.
  async submitSurveySubmission(input: {
    studentId: string;
    offeringId: string;
    contentItemId: string;
    surveyTitle: string;
    answers: SurveyAnswer[];
  }): Promise<LearnerSubmissionResult> {
    const student = this.students().find((item) => item.id === input.studentId);
    const offering = this.offerings().find((item) => item.id === input.offeringId);

    if (!student || !offering) {
      return { ok: false, message: 'This survey could not be submitted right now. Refresh the course and try again.' };
    }

    if (this.surveySubmissionForStudentOffering(student.id, offering.id, input.contentItemId)) {
      return { ok: false, message: 'This survey has already been submitted.' };
    }

    const nextSubmission: SurveySubmissionRecord = {
      id: `survey-${student.id}-${offering.id}-${input.contentItemId}`,
      studentId: student.id,
      studentName: `${student.name} ${student.surname}`,
      studentEmail: student.email,
      courseId: offering.id,
      offeringId: offering.id,
      offeringTitle: offering.title,
      contentItemId: input.contentItemId,
      surveyTitle: input.surveyTitle,
      answers: input.answers,
      // ISO, not a pre-formatted display string like every other submission type's submittedAt
      // — a locale-formatted "16 Sep 2026, 14:32" string sorts lexicographically (day digit
      // first), which is NOT chronological order once responses span more than one month. ISO
      // 8601's field order (year-month-day-hour-minute) makes plain string comparison correct,
      // and callers format it for display at render time (see formatSurveySubmittedAt in
      // admin-profile.component.ts) instead of storing the formatted string.
      submittedAt: new Date().toISOString(),
    };

    const previousSubmissions = this.surveySubmissionsSignal();
    this.surveySubmissionsSignal.set([nextSubmission, ...previousSubmissions]);

    const saved = await this.persistSurveySubmission(nextSubmission);
    if (!saved) {
      this.surveySubmissionsSignal.set(previousSubmissions);
      return { ok: false, message: 'Your survey could not be submitted. Please check your connection and try again.' };
    }

    return { ok: true };
  }

  private persistSurveySubmission(submission: SurveySubmissionRecord): Promise<boolean> {
    return new Promise((resolve) => {
      this.backend.upsertSurveySubmission(submission).subscribe({
        next: () => resolve(true),
        error: () => resolve(false),
      });
    });
  }

  private findAssessmentStep(
    offering: TrainingOffering | undefined,
    assessmentType: 'Assignment' | 'Mentorship',
    assessmentStepId?: string,
  ) {
    if (!offering) {
      return null;
    }

    const normalizedStepId = assessmentStepId?.trim() ?? '';
    for (let itemIndex = 0; itemIndex < offering.contentItems.length; itemIndex += 1) {
      const item = offering.contentItems[itemIndex];
      if (item.kind !== 'Assessment' || item.assessmentType !== assessmentType) {
        continue;
      }

      if (!item.questions.length) {
        continue;
      }

      for (let questionIndex = 0; questionIndex < item.questions.length; questionIndex += 1) {
        const question = item.questions[questionIndex];
        // Mirrors buildWorkspaceAssessment's usePersistedQuestionId convention in
        // student-courses.component.ts: Assignment/Mentorship questions are identified by their
        // own persisted id (present on every authored question — see createAssessmentQuestionIdFallback
        // above), not a position-derived one, so that reordering/deleting an earlier question never
        // reshuffles a later question's identity. That's the id the client actually sends as
        // assessmentStepId; matching only the position-derived id here (as this used to) meant it
        // never equaled what the client sent, so findAssessmentStep always returned null and every
        // Assignment/Mentorship submission failed with a generic "could not be submitted" error.
        const stepId = question.id?.trim() || this.createAssessmentStepId(offering.id, item.id, itemIndex, questionIndex);
        if (!normalizedStepId || stepId === normalizedStepId) {
          return { item, question, stepId };
        }
      }
    }

    return null;
  }

  private createAssessmentStepId(offeringId: string, itemId: string, itemIndex: number, questionIndex: number) {
    const baseId = itemId || `${offeringId}-assessment-${itemIndex + 1}`;
    return `${baseId}-question-${questionIndex + 1}`;
  }

  async reviewAssignmentSubmission(input: {
    submissionId: string;
    reviewerName: string;
    status: AssignmentReviewStatus;
    feedback: string;
    awardedPoints: number | null;
  }): Promise<LearnerSubmissionResult> {
    const submissionId = input.submissionId.trim();
    const reviewerName = input.reviewerName.trim();
    const feedback = input.feedback.trim();

    if (!submissionId || !reviewerName || !feedback) {
      return { ok: false, message: 'Add reviewer feedback before submitting your review.' };
    }

    const previousSubmissions = this.assignmentSubmissionsSignal();
    const activeSubmission = previousSubmissions.find((submission) => submission.id === submissionId);
    if (!activeSubmission) {
      return { ok: false, message: 'This submission could not be found. Refresh and try again.' };
    }

    const awardedPoints = input.status === 'Approved'
      ? (typeof input.awardedPoints === 'number' && Number.isFinite(input.awardedPoints)
        ? Math.max(0, Math.min(activeSubmission.possiblePoints, Math.round(input.awardedPoints)))
        : null)
      : null;

    if (input.status === 'Approved' && awardedPoints === null) {
      return { ok: false, message: 'Enter the points to award before approving this submission.' };
    }

    const updatedSubmission: AssignmentSubmissionRecord = {
      ...activeSubmission,
      reviewerName,
      reviewerFeedback: feedback,
      awardedPoints,
      status: input.status,
      reviewedAt: this.formatDisplayDate(new Date()),
    };

    const nextSubmissions = previousSubmissions.map((submission) =>
      submission.id === submissionId ? updatedSubmission : submission,
    );

    this.assignmentSubmissionsSignal.set(nextSubmissions);
    this.saveAssignmentSubmissions(nextSubmissions);

    const saved = await this.persistAssignmentSubmission(updatedSubmission);
    if (!saved) {
      this.assignmentSubmissionsSignal.set(previousSubmissions);
      this.saveAssignmentSubmissions(previousSubmissions);
      return { ok: false, message: 'Your review could not be saved. Please check your connection and try again.' };
    }

    return { ok: true };
  }

  private persistAssignmentSubmission(submission: AssignmentSubmissionRecord): Promise<boolean> {
    return new Promise((resolve) => {
      this.backend.upsertAssignmentSubmission(submission).subscribe({
        next: () => resolve(true),
        error: () => resolve(false),
      });
    });
  }

  reviewMentorshipSubmission(input: {
    submissionId: string;
    reviewerName: string;
    status: MentorshipReviewStatus;
    feedback: string;
  }) {
    const submissionId = input.submissionId.trim();
    const reviewerName = input.reviewerName.trim();
    const feedback = input.feedback.trim();

    if (!submissionId || !reviewerName || !feedback) {
      return;
    }

    this.mentorshipSubmissionsSignal.update((submissions) =>
      submissions.map((submission) =>
        submission.id === submissionId
          ? {
              ...submission,
              reviewerName,
              reviewerFeedback: feedback,
              status: input.status,
              reviewedAt: this.formatDisplayDate(new Date()),
            }
          : submission,
      ),
    );

    this.persistMentorshipSubmissions();
  }

  // Returns null only for a client-side validation failure the caller should already have caught
  // via its own form validators — every other outcome (including a failed server round-trip) is
  // reported through the Observable so the caller can tell the difference between "submitted" and
  // "looked submitted locally but the manager will never see it" (see persistExternalTrainingRequestCreate).
  submitExternalTrainingRequest(input: ExternalTrainingRequestCreateInput): Observable<ExternalTrainingRequestRecord> | null {
    const studentId = input.studentId.trim();
    const studentName = input.studentName.trim();
    const studentEmail = input.studentEmail.trim();
    const courseName = input.courseName.trim();
    const provider = input.provider.trim();
    const trainingType = input.trainingType;
    const alignedToIdp = input.alignedToIdp;
    const trainingStartDate = input.trainingStartDate.trim();
    const trainingEndDate = input.trainingEndDate.trim();
    const courseCost = input.courseCost.trim();
    const additionalCostRequired = input.additionalCostRequired;
    const travelCost = input.travelCost.trim();
    const examCost = input.examCost.trim();
    const accommodationCost = input.accommodationCost.trim();
    const approvingManager = this.trainingManagers().find((manager) => manager.id === input.approvingManagerId.trim());

    if (!studentName || !studentEmail || !courseName || !provider || !trainingStartDate || !trainingEndDate || !courseCost || !approvingManager) {
      return null;
    }

    if (additionalCostRequired === 'Yes' && (!travelCost || !examCost || !accommodationCost)) {
      return null;
    }

    const temporaryRequestId = `external-training-request-${Date.now()}`;
    const nextRequest: ExternalTrainingRequestRecord = {
      id: temporaryRequestId,
      studentId,
      studentName,
      studentEmail,
      courseName,
      provider,
      trainingType,
      alignedToIdp,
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
      status: 'Pending Review',
      reviewerName: null,
      reviewerFeedback: '',
      reviewedAt: null,
    };

    this.externalTrainingRequestsSignal.update((requests) => [nextRequest, ...requests]);
    return this.persistExternalTrainingRequestCreate(temporaryRequestId, {
      studentId,
      studentName,
      studentEmail,
      courseName,
      provider,
      trainingType,
      alignedToIdp,
      trainingStartDate,
      trainingEndDate,
      courseCost,
      additionalCostRequired,
      travelCost,
      examCost,
      accommodationCost,
      approvingManagerId: approvingManager.id,
      invoiceFileName: input.invoiceFileName.trim(),
      invoiceDataUrl: input.invoiceDataUrl,
      brochureFileName: input.brochureFileName.trim(),
      brochureDataUrl: input.brochureDataUrl,
    });
  }

  updateExternalTrainingRequest(input: ExternalTrainingRequestUpdateInput): Observable<ExternalTrainingRequestRecord> | null {
    const requestId = input.requestId.trim();
    const existingRequest = this.externalTrainingRequestsSignal().find((request) => request.id === requestId);
    const studentName = input.studentName.trim();
    const studentEmail = input.studentEmail.trim();
    const courseName = input.courseName.trim();
    const provider = input.provider.trim();
    const trainingType = input.trainingType;
    const alignedToIdp = input.alignedToIdp;
    const trainingStartDate = input.trainingStartDate.trim();
    const trainingEndDate = input.trainingEndDate.trim();
    const courseCost = input.courseCost.trim();
    const additionalCostRequired = input.additionalCostRequired;
    const travelCost = input.travelCost.trim();
    const examCost = input.examCost.trim();
    const accommodationCost = input.accommodationCost.trim();
    const approvingManager = this.trainingManagers().find((manager) => manager.id === input.approvingManagerId.trim());

    if (
      !requestId
      || !existingRequest
      || existingRequest.status !== 'Needs Revision'
      || !studentName
      || !studentEmail
      || !courseName
      || !provider
      || !trainingStartDate
      || !trainingEndDate
      || !courseCost
      || !approvingManager
    ) {
      return null;
    }

    if (additionalCostRequired === 'Yes' && (!travelCost || !examCost || !accommodationCost)) {
      return null;
    }

    const nextRequest: ExternalTrainingRequestRecord = {
      ...existingRequest,
      studentName,
      studentEmail,
      courseName,
      provider,
      trainingType,
      alignedToIdp,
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
    };

    this.externalTrainingRequestsSignal.update((requests) =>
      requests.map((request) => request.id === requestId ? nextRequest : request),
    );
    return this.persistExternalTrainingRequestUpdate(existingRequest, {
      requestId,
      studentId: existingRequest.studentId,
      studentName,
      studentEmail,
      courseName,
      provider,
      trainingType,
      alignedToIdp,
      trainingStartDate,
      trainingEndDate,
      courseCost,
      additionalCostRequired,
      travelCost,
      examCost,
      accommodationCost,
      approvingManagerId: approvingManager.id,
      invoiceFileName: input.invoiceFileName.trim(),
      invoiceDataUrl: input.invoiceDataUrl,
      brochureFileName: input.brochureFileName.trim(),
      brochureDataUrl: input.brochureDataUrl,
    });
  }

  reviewExternalTrainingRequest(input: ExternalTrainingRequestReviewInput) {
    const requestId = input.requestId.trim();
    const reviewerName = input.reviewerName.trim();

    if (!requestId || !reviewerName) {
      return;
    }

    const feedback = input.feedback?.trim() ?? '';
    const decidedAt = this.formatDisplayDate(new Date());

    this.externalTrainingRequestsSignal.update((requests) => {
      const nextRequests = requests.map((request) =>
        request.id === requestId
          ? this.buildOptimisticTrainingRequestDecision(request, input.status, reviewerName, feedback, decidedAt, input.nextApproverId)
          : request,
      );

      this.persistExternalTrainingRequestReview({
        requestId,
        reviewerName,
        status: input.status,
        feedback,
        nextApproverId: input.nextApproverId,
      });
      return nextRequests;
    });
  }

  // Mirrors reviewExternalTrainingRequest/resolveNextKpiApproval's server-side chain-advance logic
  // just closely enough to avoid a wrong-looking optimistic flash — e.g. showing "Approved" when a
  // non-final approval actually just moved the request on to the next approver. The server's own
  // response (see persistExternalTrainingRequestReview) is what actually lands a moment later; this
  // is purely cosmetic for the gap before it arrives.
  private buildOptimisticTrainingRequestDecision(
    existing: ExternalTrainingRequestRecord,
    status: ExternalTrainingRequestStatus,
    reviewerName: string,
    feedback: string,
    decidedAt: string,
    nextApproverId: string | undefined,
  ): ExternalTrainingRequestRecord {
    if (status !== 'Approved') {
      // A rejection at any step sends it all the way back to the first approver.
      const firstStep = existing.approvalHistory?.[0];
      return {
        ...existing,
        reviewerName,
        reviewerFeedback: feedback,
        status,
        reviewedAt: decidedAt,
        approvalHistory: [],
        approvingManagerId: firstStep?.approverId ?? existing.approvingManagerId,
        approvingManagerName: firstStep?.approverName ?? existing.approvingManagerName,
        approvingManagerEmail: firstStep?.approverEmail ?? existing.approvingManagerEmail,
      };
    }

    const approvalsRequired = existing.approvalsRequired ?? 1;
    const completedHistory = [
      ...(existing.approvalHistory ?? []),
      { approverId: existing.approvingManagerId, approverName: existing.approvingManagerName, approverEmail: existing.approvingManagerEmail, decidedAt },
    ];

    if (completedHistory.length >= approvalsRequired) {
      return { ...existing, reviewerName, reviewerFeedback: feedback, status: 'Approved', reviewedAt: decidedAt, approvalHistory: completedHistory };
    }

    const nextApprover = this.nextApproverCandidates(completedHistory.map((step) => step.approverId))
      .find((manager) => manager.id === nextApproverId);
    if (!nextApprover) {
      return existing;
    }

    return {
      ...existing,
      reviewerName,
      reviewerFeedback: feedback,
      status: 'Pending Review',
      reviewedAt: decidedAt,
      approvalHistory: completedHistory,
      approvingManagerId: nextApprover.id,
      approvingManagerName: nextApprover.name,
      approvingManagerEmail: nextApprover.email,
    };
  }

  attachExternalTrainingRequestDocuments(input: ExternalTrainingRequestDocumentsInput) {
    const requestId = input.requestId.trim();
    const existingRequest = this.externalTrainingRequestsSignal().find((request) => request.id === requestId);

    if (!requestId || !existingRequest) {
      return;
    }

    this.externalTrainingRequestsSignal.update((requests) =>
      requests.map((request) =>
        request.id === requestId
          ? {
              ...request,
              ...(input.invoiceFileName !== undefined ? { invoiceFileName: input.invoiceFileName } : {}),
              ...(input.invoiceDataUrl !== undefined ? { invoiceDataUrl: input.invoiceDataUrl } : {}),
              ...(input.proofOfPaymentFileName !== undefined ? { proofOfPaymentFileName: input.proofOfPaymentFileName } : {}),
              ...(input.proofOfPaymentUrl !== undefined ? { proofOfPaymentUrl: input.proofOfPaymentUrl } : {}),
              ...(input.certificateFileName !== undefined ? { certificateFileName: input.certificateFileName } : {}),
              ...(input.certificateUrl !== undefined ? { certificateUrl: input.certificateUrl } : {}),
            }
          : request,
      ),
    );

    this.persistExternalTrainingRequestDocuments(input);
  }

  private persistStudents() {
    this.studentsDirtyAt = Date.now();
    this.saveStudents(this.students());

    if (!this.backendHydrated) {
      return;
    }

    this.backend.patchManagerState({ students: this.students() }).subscribe({
      error: () => {
        // Keep local state if the API is temporarily unavailable.
      },
    });
  }

  private persistManagerMessages() {
    if (!this.backendHydrated) {
      return;
    }

    this.backend.patchManagerState({ managerMessages: this.managerMessagesSignal() }).subscribe({
      error: () => {
        // Keep local state if the API is temporarily unavailable.
      },
    });
  }

  private refreshManagerMessages() {
    // This poll keeps running on its own interval for the life of this app-lifetime singleton,
    // including straight through a logout/login switch (same tab, no reload) — so a request
    // fired for the previous session can still resolve after a different one has logged in. See
    // hydrateFromCurrentSession's own copy of this guard for the fuller explanation.
    const requestCompanyId = getCurrentCompanyId();

    this.backend.getManagerMessages().subscribe({
      next: (messages) => {
        if (requestCompanyId !== getCurrentCompanyId()) {
          return;
        }

        // Merge: keep in-memory messages the server doesn't know yet, update the rest.
        const serverById = new Map(messages.map((m) => [m.id, m]));
        const onlyLocal = this.managerMessagesSignal().filter((m) => !serverById.has(m.id));
        this.managerMessagesSignal.set([...messages, ...onlyLocal]);
      },
      error: () => { /* Silently skip failed polls */ },
    });
  }

  // Server-authoritative merge: trust the server's copy of anything it knows about (so this
  // session sees edits/creations from other sessions), but keep any purely local item the
  // server doesn't have yet (e.g. a just-created record whose write is still in flight) instead
  // of letting it flicker away until the write round-trips. Same reasoning as refreshManagerMessages.
  private mergeServerAuthoritative<T extends { id: string }>(serverItems: T[], localItems: T[]): T[] {
    const serverIds = new Set(serverItems.map((item) => item.id));
    const onlyLocal = localItems.filter((item) => !serverIds.has(item.id));
    return [...serverItems, ...onlyLocal];
  }

  // requestStartedAt/dirtyAt guard against a poll that was already in flight when a local write
  // happened: if the write landed after this particular fetch started, the fetch's response can't
  // possibly reflect it yet, so the (more current) local value wins instead of being clobbered by
  // that stale response once it resolves.
  private mergeServerAuthoritativeRecord<T>(
    serverRecord: Record<string, T>,
    localRecord: Record<string, T>,
    dirtyAt?: Record<string, number>,
    requestStartedAt?: number,
  ): Record<string, T> {
    const merged = { ...serverRecord };
    for (const [key, value] of Object.entries(localRecord)) {
      const dirtiedAt = dirtyAt?.[key];
      const isStaleForKey = dirtiedAt !== undefined && requestStartedAt !== undefined && dirtiedAt >= requestStartedAt;
      if (!(key in merged) || isStaleForKey) {
        merged[key] = value;
      }
    }
    return merged;
  }

  /** Periodically refreshes the bootstrap-loaded collections (offerings, students, mentorship,
   *  assignment submissions, external training requests, IDP entries) so the manager/admin
   *  dashboards don't silently go stale for the life of a long-lived session — mirroring the
   *  refresh that already existed for managerMessages. Returns a Promise (resolving once this
   *  particular fetch settles, success or failure) so a caller that needs the refresh to have
   *  actually landed before proceeding — e.g. openKpiYear, which shouldn't report success until
   *  the new year's data is really in the local cache — can await it; the periodic poll below
   *  still just fires it without awaiting, which is unaffected by this being awaitable. */
  /** Public entry point for a caller that just wrote something outside this service's own
   *  optimistic-update methods (e.g. admin-profile.component.ts's bulk training-record upload,
   *  which calls the backend directly rather than through submitExternalTrainingRequest/
   *  reviewExternalTrainingRequest so it can await the real server-assigned id between the create
   *  and review calls) and wants the local signals to reflect that write immediately, rather than
   *  waiting for the next 20s poll. */
  async refreshNow(): Promise<void> {
    await this.refreshBootstrapState();
  }

  private refreshBootstrapState(): Promise<void> {
    const requestStartedAt = Date.now();
    // Same cross-session staleness guard as hydrateFromCurrentSession/refreshManagerMessages —
    // this poll runs on its own interval for the life of this singleton, straight through any
    // logout/login switch in the same tab.
    const requestCompanyId = getCurrentCompanyId();
    return new Promise<void>((resolve) => {
      this.backend.getBootstrap().subscribe({
        next: (bootstrap) => {
          if (requestCompanyId !== getCurrentCompanyId()) {
            resolve();
            return;
          }

          this.offeringsSignal.set(
            this.pendingOfferingWriteCount > 0
              ? this.offeringsSignal()
              : this.mergeServerAuthoritative(bootstrap.offerings, this.offeringsSignal()),
          );
          // A local roster write that started after this particular fetch did can't possibly be
          // reflected in bootstrap.students yet, so it wins outright this cycle instead of being
          // clobbered by this (now-stale) response — see studentsDirtyAt above. The next poll,
          // started after that write, will pick up the confirmed server state normally. That
          // alone doesn't cover a write that started *before* this fetch but hasn't settled
          // server-side yet (two independent requests race with no guaranteed completion order) —
          // pendingStudentWriteCount closes that gap, so this cycle backs off entirely while any
          // tracked student write is still outstanding rather than risking a stale merge.
          const isStudentsStale = this.pendingStudentWriteCount > 0
            || (this.studentsDirtyAt !== null && this.studentsDirtyAt >= requestStartedAt);
          this.studentsSignal.set(isStudentsStale ? this.studentsSignal() : this.mergeServerAuthoritative(bootstrap.students, this.studentsSignal()));
          this.trainingManagersSignal.set(bootstrap.trainingManagers);
          this.administratorsSignal.set(bootstrap.administrators ?? []);
          this.mentorshipAssignmentsSignal.set(this.mergeServerAuthoritative(bootstrap.mentorshipAssignments, this.mentorshipAssignmentsSignal()));
          this.mentorshipSubmissionsSignal.set(this.mergeServerAuthoritative(bootstrap.mentorshipSubmissions, this.mentorshipSubmissionsSignal()));
          this.assignmentSubmissionsSignal.set(
            this.mergeServerAuthoritative(this.hydrateAssignmentSubmissions(bootstrap.assignmentSubmissions), this.assignmentSubmissionsSignal()),
          );
          this.surveySubmissionsSignal.set(
            this.mergeServerAuthoritative(bootstrap.surveySubmissions ?? [], this.surveySubmissionsSignal()),
          );
          this.externalTrainingRequestsSignal.set(
            this.mergeServerAuthoritative(bootstrap.externalTrainingRequests, this.externalTrainingRequestsSignal()),
          );
          this.successionRolesSignal.set(bootstrap.successionRoles ?? []);
          this.successorNominationsSignal.set(bootstrap.successorNominations ?? []);
          this.trainingProvidersSignal.set(bootstrap.trainingProviders ?? []);
          this.trainingProgrammesSignal.set(bootstrap.trainingProgrammes ?? []);
          this.libraryResourcesSignal.set(bootstrap.libraryResources ?? []);
          this.libraryAvailableCopiesSignal.set(bootstrap.libraryAvailableCopies ?? {});
          this.libraryCheckoutsSignal.set(bootstrap.libraryCheckouts ?? []);
          this.libraryHoldsSignal.set(bootstrap.libraryHolds ?? []);
          this.librarySuppliersSignal.set(bootstrap.librarySuppliers ?? []);
          this.libraryBudgetsSignal.set(bootstrap.libraryBudgets ?? []);
          this.libraryOrdersSignal.set(bootstrap.libraryOrders ?? []);
          this.librarySubscriptionsSignal.set(bootstrap.librarySubscriptions ?? []);
          this.legalDepositsSignal.set(bootstrap.legalDeposits ?? []);
          this.librarySerialsSignal.set(bootstrap.librarySerials ?? []);
          this.librarySerialIssuesSignal.set(bootstrap.librarySerialIssues ?? []);
          this.libraryItemCopiesSignal.set(bootstrap.libraryItemCopies ?? []);
          this.libraryStockTakesSignal.set(bootstrap.libraryStockTakes ?? []);
          this.libraryStockTakeEntriesSignal.set(bootstrap.libraryStockTakeEntries ?? []);
          this.libraryDigitalRepositoryItemsSignal.set(bootstrap.libraryDigitalRepositoryItems ?? []);
          this.libraryAnnouncementsSignal.set(bootstrap.libraryAnnouncements ?? []);
          this.libraryCalendarEventsSignal.set(bootstrap.libraryCalendarEvents ?? []);
          this.libraryHelpTicketsSignal.set(bootstrap.libraryHelpTickets ?? []);
          this.libraryAuthoritiesSignal.set(bootstrap.libraryAuthorities ?? []);
          this.libraryBranchesSignal.set(bootstrap.libraryBranches ?? []);
          this.libraryBranchTransfersSignal.set(bootstrap.libraryBranchTransfers ?? []);
          this.auditLogsSignal.set(bootstrap.auditLogs ?? []);
          // A year the local cache's dirty timestamps were recorded against isn't comparable to a
          // *different* year's server data once someone opens a new IDP year mid-session — the
          // dirty-merge logic assumes "local" and "server" are the same logical table, which is no
          // longer true across a year boundary. Just take the server's fresh (new-year) data
          // outright in that case, and drop the now-irrelevant dirty timestamps from the old year.
          if (typeof bootstrap.currentIdpYear === 'number' && bootstrap.currentIdpYear !== this.currentIdpYearSignal()) {
            this.idpEntriesByStudentSignal.set(this.normalizeIdpEntriesByStudent(bootstrap.idpEntriesByStudent));
            for (const key of Object.keys(this.idpEntriesDirtyAt)) {
              delete this.idpEntriesDirtyAt[key];
            }
          } else {
            this.idpEntriesByStudentSignal.set(
              this.mergeServerAuthoritativeRecord(
                this.normalizeIdpEntriesByStudent(bootstrap.idpEntriesByStudent),
                this.idpEntriesByStudentSignal(),
                this.idpEntriesDirtyAt,
                requestStartedAt,
              ),
            );
          }
          if (typeof bootstrap.currentIdpYear === 'number') {
            this.currentIdpYearSignal.set(bootstrap.currentIdpYear);
          }
          if (bootstrap.idpYearsOpened?.length) {
            this.idpYearsOpenedSignal.set(bootstrap.idpYearsOpened);
          }
          // Same year-boundary reasoning as IDP above, for KPI — kpiApprovalByStudentSignal below
          // mirrors this exact branch (the comment on kpiApprovalDirtyAt's own declaration always
          // claimed it did; it previously didn't actually clear on a year change, so a stale
          // prior-year approval badge — "Approved"/"Pending Approval"/"Needs Revision" — could
          // survive into a brand-new (server-blank) year's KPI table until the next polling cycle).
          const kpiYearChanged = typeof bootstrap.currentKpiYear === 'number' && bootstrap.currentKpiYear !== this.currentKpiYearSignal();
          if (kpiYearChanged) {
            this.kpiEntriesByStudentSignal.set(this.normalizeKpiEntriesByStudent(bootstrap.kpiEntriesByStudent));
            for (const key of Object.keys(this.kpiEntriesDirtyAt)) {
              delete this.kpiEntriesDirtyAt[key];
            }
          } else {
            this.kpiEntriesByStudentSignal.set(
              this.mergeServerAuthoritativeRecord(
                this.normalizeKpiEntriesByStudent(bootstrap.kpiEntriesByStudent),
                this.kpiEntriesByStudentSignal(),
                this.kpiEntriesDirtyAt,
                requestStartedAt,
              ),
            );
          }
          if (typeof bootstrap.currentKpiYear === 'number') {
            this.currentKpiYearSignal.set(bootstrap.currentKpiYear);
          }
          if (bootstrap.kpiYearsOpened?.length) {
            this.kpiYearsOpenedSignal.set(bootstrap.kpiYearsOpened);
          }
          const isApprovalWorkflowSettingsStale = this.approvalWorkflowSettingsDirtyAt !== null && this.approvalWorkflowSettingsDirtyAt >= requestStartedAt;
          if (bootstrap.approvalWorkflowSettings && !isApprovalWorkflowSettingsStale) {
            this.approvalWorkflowSettingsSignal.set(bootstrap.approvalWorkflowSettings);
          }
          const isCertificateTemplateStale = this.certificateTemplateDirtyAt !== null && this.certificateTemplateDirtyAt >= requestStartedAt;
          if (bootstrap.certificateTemplate && !isCertificateTemplateStale) {
            this.certificateTemplateSignal.set(bootstrap.certificateTemplate);
          }
          if (bootstrap.kpiApprovalByStudent) {
            if (kpiYearChanged) {
              this.kpiApprovalByStudentSignal.set(bootstrap.kpiApprovalByStudent);
              for (const key of Object.keys(this.kpiApprovalDirtyAt)) {
                delete this.kpiApprovalDirtyAt[key];
              }
            } else {
              this.kpiApprovalByStudentSignal.set(
                this.mergeServerAuthoritativeRecord(
                  bootstrap.kpiApprovalByStudent,
                  this.kpiApprovalByStudentSignal(),
                  this.kpiApprovalDirtyAt,
                  requestStartedAt,
                ),
              );
            }
          }
          if (bootstrap.plan) {
            this.planSignal.set(bootstrap.plan);
          }
          this.libraryManagementEnabledSignal.set(bootstrap.libraryManagementEnabled === true);
          resolve();
        },
        error: () => {
          // Silently skip failed polls — but still resolve, so an awaiting caller (openKpiYear)
          // doesn't hang forever on a transient network failure.
          resolve();
        },
      });
    });
  }

  private persistMentorshipAssignments() {
    if (!this.backendHydrated) {
      return;
    }

    this.backend.patchManagerState({ mentorshipAssignments: this.mentorshipAssignmentsSignal() }).subscribe({
      error: () => {
        // Keep local state if the API is temporarily unavailable.
      },
    });
  }

  private persistMentorshipSubmissions() {
    if (!this.backendHydrated) {
      return;
    }

    this.backend.patchManagerState({ mentorshipSubmissions: this.mentorshipSubmissionsSignal() }).subscribe({
      error: () => {
        // Keep local state if the API is temporarily unavailable.
      },
    });
  }

  // Returns the actual server round-trip so the caller (the student's submission form) can tell a
  // real success apart from a failure — previously this subscribed internally and swallowed
  // errors, leaving the optimistic local record in place forever on failure. That made a failed
  // submission look identical to a successful one client-side: the student saw their own "request
  // submitted" state while the approving manager, reading fresh from the server in their own
  // session, never received anything at all.
  private persistExternalTrainingRequestCreate(temporaryRequestId: string, input: ExternalTrainingRequestCreateInput): Observable<ExternalTrainingRequestRecord> {
    if (!this.backendHydrated) {
      this.externalTrainingRequestsSignal.update((requests) => requests.filter((request) => request.id !== temporaryRequestId));
      return throwError(() => new Error('Not connected to the server yet.'));
    }

    return this.backend.createExternalTrainingRequest(input).pipe(
      tap({
        next: (savedRequest) => {
          this.externalTrainingRequestsSignal.update((requests) =>
            requests.map((request) => request.id === temporaryRequestId ? savedRequest : request),
          );
        },
        error: () => {
          // Roll back the optimistic record — it never reached the server, so leaving it in place
          // would keep showing the student a "submitted" request the approving manager can't see.
          this.externalTrainingRequestsSignal.update((requests) => requests.filter((request) => request.id !== temporaryRequestId));
        },
      }),
    );
  }

  // previousRequest is the pre-edit record — on failure the optimistic edit is rolled back to it
  // instead of being left in place, same reasoning as persistExternalTrainingRequestCreate above.
  // This path matters most for a resubmission after "Needs Revision": a silently-failed
  // resubmission previously looked identical to a real one, so the approving manager never saw it
  // come back.
  private persistExternalTrainingRequestUpdate(previousRequest: ExternalTrainingRequestRecord, input: ExternalTrainingRequestUpdateInput): Observable<ExternalTrainingRequestRecord> {
    if (!this.backendHydrated) {
      this.externalTrainingRequestsSignal.update((requests) =>
        requests.map((request) => request.id === previousRequest.id ? previousRequest : request),
      );
      return throwError(() => new Error('Not connected to the server yet.'));
    }

    return this.backend.updateExternalTrainingRequest(input).pipe(
      tap({
        next: (savedRequest) => {
          this.externalTrainingRequestsSignal.update((requests) =>
            requests.map((request) => request.id === savedRequest.id ? savedRequest : request),
          );
        },
        error: () => {
          this.externalTrainingRequestsSignal.update((requests) =>
            requests.map((request) => request.id === previousRequest.id ? previousRequest : request),
          );
        },
      }),
    );
  }

  private persistExternalTrainingRequestReview(input: ExternalTrainingRequestReviewInput) {
    if (!this.backendHydrated) {
      return;
    }

    this.backend.reviewExternalTrainingRequest(input).subscribe({
      next: (savedRequest) => {
        this.externalTrainingRequestsSignal.update((requests) =>
          requests.map((request) => request.id === savedRequest.id ? savedRequest : request),
        );
      },
      error: () => {
        // Keep local state if the API is temporarily unavailable.
      },
    });
  }

  private persistExternalTrainingRequestDocuments(input: ExternalTrainingRequestDocumentsInput) {
    if (!this.backendHydrated) {
      return;
    }

    this.backend.attachExternalTrainingRequestDocuments(input).subscribe({
      next: (savedRequest) => {
        this.externalTrainingRequestsSignal.update((requests) =>
          requests.map((request) => request.id === savedRequest.id ? savedRequest : request),
        );
      },
      error: () => {
        // Keep local state if the API is temporarily unavailable.
      },
    });
  }

  // Succession planning: unlike the external-training-request flow above, there's no client-side
  // temporary-id/reconcile dance here — these are deliberate, low-frequency manager/admin actions,
  // so the caller just waits for the real server record (with its real id) before updating local
  // state, rather than optimistically rendering a placeholder.
  createSuccessionRole(input: SuccessionRoleInput): Observable<SuccessionRoleRecord> {
    return this.backend.createSuccessionRole(input).pipe(
      tap((role) => this.successionRolesSignal.update((roles) => [...roles, role])),
    );
  }

  updateSuccessionRole(roleId: string, input: SuccessionRoleUpdateInput): Observable<SuccessionRoleRecord> {
    return this.backend.updateSuccessionRole(roleId, input).pipe(
      tap((role) => this.successionRolesSignal.update((roles) => roles.map((entry) => (entry.id === role.id ? role : entry)))),
    );
  }

  deleteSuccessionRole(roleId: string): Observable<void> {
    return this.backend.deleteSuccessionRole(roleId).pipe(
      tap(() => {
        this.successionRolesSignal.update((roles) => roles.filter((entry) => entry.id !== roleId));
        // Mirrors the server's own cascade (LmsRepository.deleteSuccessionRole) — withdraw rather
        // than drop, so the local list stays consistent with what a refresh would show.
        this.successorNominationsSignal.update((nominations) => nominations.map((entry) => (
          entry.roleId === roleId && entry.status !== 'Withdrawn'
            ? { ...entry, status: 'Withdrawn' as const }
            : entry
        )));
      }),
    );
  }

  createSuccessorNomination(input: SuccessorNominationCreateInput): Observable<SuccessorNominationRecord> {
    return this.backend.createSuccessorNomination(input).pipe(
      tap((nomination) => this.successorNominationsSignal.update((nominations) => [...nominations, nomination])),
    );
  }

  updateSuccessorNomination(nominationId: string, input: SuccessorNominationUpdateInput): Observable<SuccessorNominationRecord> {
    return this.backend.updateSuccessorNomination(nominationId, input).pipe(
      tap((nomination) => this.successorNominationsSignal.update((nominations) => nominations.map((entry) => (entry.id === nomination.id ? nomination : entry)))),
    );
  }

  setSuccessorNominationStatus(nominationId: string, status: SuccessionNominationStatus): Observable<SuccessorNominationRecord> {
    return this.backend.setSuccessorNominationStatus(nominationId, status).pipe(
      tap((nomination) => this.successorNominationsSignal.update((nominations) => nominations.map((entry) => (entry.id === nomination.id ? nomination : entry)))),
    );
  }

  // Same wait-for-server reasoning as succession planning above — a flat, ownerless directory
  // with no cascade concerns on delete.
  createTrainingProvider(input: TrainingProviderInput): Observable<TrainingProviderRecord> {
    return this.backend.createTrainingProvider(input).pipe(
      tap((provider) => this.trainingProvidersSignal.update((providers) => [...providers, provider])),
    );
  }

  updateTrainingProvider(providerId: string, input: TrainingProviderInput): Observable<TrainingProviderRecord> {
    return this.backend.updateTrainingProvider(providerId, input).pipe(
      tap((provider) => this.trainingProvidersSignal.update((providers) => providers.map((entry) => (entry.id === provider.id ? provider : entry)))),
    );
  }

  deleteTrainingProvider(providerId: string): Observable<void> {
    return this.backend.deleteTrainingProvider(providerId).pipe(
      tap(() => this.trainingProvidersSignal.update((providers) => providers.filter((entry) => entry.id !== providerId))),
    );
  }

  createTrainingProgramme(input: TrainingProgrammeInput): Observable<TrainingProgrammeRecord> {
    return this.backend.createTrainingProgramme(input).pipe(
      tap((programme) => this.trainingProgrammesSignal.update((programmes) => [...programmes, programme])),
    );
  }

  updateTrainingProgramme(programmeId: string, input: TrainingProgrammeInput): Observable<TrainingProgrammeRecord> {
    return this.backend.updateTrainingProgramme(programmeId, input).pipe(
      tap((programme) => this.trainingProgrammesSignal.update((programmes) => programmes.map((entry) => (entry.id === programme.id ? programme : entry)))),
    );
  }

  deleteTrainingProgramme(programmeId: string): Observable<void> {
    return this.backend.deleteTrainingProgramme(programmeId).pipe(
      tap(() => this.trainingProgrammesSignal.update((programmes) => programmes.filter((entry) => entry.id !== programmeId))),
    );
  }

  createLibraryResource(input: LibraryResourceInput): Observable<LibraryResourceRecord> {
    return this.backend.createLibraryResource(input).pipe(
      tap((resource) => this.libraryResourcesSignal.update((resources) => [...resources, resource])),
    );
  }

  updateLibraryResource(resourceId: string, input: LibraryResourceInput): Observable<LibraryResourceRecord> {
    return this.backend.updateLibraryResource(resourceId, input).pipe(
      tap((resource) => this.libraryResourcesSignal.update((resources) => resources.map((entry) => (entry.id === resource.id ? resource : entry)))),
    );
  }

  deleteLibraryResource(resourceId: string): Observable<void> {
    return this.backend.deleteLibraryResource(resourceId).pipe(
      tap(() => this.libraryResourcesSignal.update((resources) => resources.filter((entry) => entry.id !== resourceId))),
    );
  }

  checkoutLibraryBook(input: { bookId: string; studentId: string; dueDate: string; branchId: string }): Observable<LibraryCheckoutRecord> {
    return this.backend.checkoutLibraryBook(input).pipe(
      tap((checkout) => this.libraryCheckoutsSignal.update((checkouts) => [...checkouts, checkout])),
    );
  }

  returnLibraryCheckout(checkoutId: string, branchId: string): Observable<LibraryCheckoutRecord> {
    return this.backend.returnLibraryCheckout(checkoutId, branchId).pipe(
      tap((checkout) => this.libraryCheckoutsSignal.update((checkouts) => checkouts.map((entry) => (entry.id === checkout.id ? checkout : entry)))),
    );
  }

  setLibraryCheckoutFine(checkoutId: string, fineAmount: number, fineStatus: LibraryFineStatus): Observable<LibraryCheckoutRecord> {
    return this.backend.setLibraryCheckoutFine(checkoutId, fineAmount, fineStatus).pipe(
      tap((checkout) => this.libraryCheckoutsSignal.update((checkouts) => checkouts.map((entry) => (entry.id === checkout.id ? checkout : entry)))),
    );
  }

  sendLibraryOverdueNotice(checkoutId: string): Observable<{ status: 'sent' }> {
    return this.backend.sendLibraryOverdueNotice(checkoutId);
  }

  createLibraryHold(input: { bookId: string; studentId: string }): Observable<LibraryHoldRecord> {
    return this.backend.createLibraryHold(input).pipe(
      tap((hold) => this.libraryHoldsSignal.update((holds) => [...holds, hold])),
    );
  }

  cancelLibraryHold(holdId: string): Observable<LibraryHoldRecord> {
    return this.backend.cancelLibraryHold(holdId).pipe(
      tap((hold) => this.libraryHoldsSignal.update((holds) => holds.map((entry) => (entry.id === hold.id ? hold : entry)))),
    );
  }

  fulfillLibraryHold(holdId: string, dueDate: string, branchId: string): Observable<LibraryHoldRecord> {
    return this.backend.fulfillLibraryHold(holdId, dueDate, branchId).pipe(
      tap((hold) => {
        this.libraryHoldsSignal.update((holds) => holds.map((entry) => (entry.id === hold.id ? hold : entry)));
        if (hold.checkoutId) {
          // The server created a real checkout as part of fulfilling this hold — bootstrap would
          // eventually pick it up on its own next poll, but refreshing now means the Checked Out
          // table reflects it immediately instead of looking like the hold vanished into nothing.
          this.refreshForCurrentSession();
        }
      }),
    );
  }

  searchInterlibraryNetwork(query: string): Observable<InterlibraryNetworkSearchResult[]> {
    return this.backend.searchInterlibraryNetwork(query);
  }

  createInterlibraryLoanRequest(input: { lendingCompanyId: string; lendingResourceId: string; borrowingStudentId: string }): Observable<InterlibraryLoanRequestRecord> {
    return this.backend.createInterlibraryLoanRequest(input).pipe(
      tap((request) => this.interlibraryLoanRequestsSignal.update((requests) => [request, ...requests])),
    );
  }

  loadInterlibraryLoanRequests(): Observable<InterlibraryLoanRequestRecord[]> {
    return this.backend.listInterlibraryLoanRequests().pipe(
      tap((requests) => this.interlibraryLoanRequestsSignal.set(requests)),
    );
  }

  private updateInterlibraryLoanRequestSignal(request: InterlibraryLoanRequestRecord) {
    this.interlibraryLoanRequestsSignal.update((requests) => requests.map((entry) => (entry.id === request.id ? request : entry)));
  }

  approveInterlibraryLoanRequest(requestId: string): Observable<InterlibraryLoanRequestRecord> {
    return this.backend.decideInterlibraryLoanRequest(requestId, 'approve').pipe(tap((request) => this.updateInterlibraryLoanRequestSignal(request)));
  }

  declineInterlibraryLoanRequest(requestId: string): Observable<InterlibraryLoanRequestRecord> {
    return this.backend.decideInterlibraryLoanRequest(requestId, 'decline').pipe(tap((request) => this.updateInterlibraryLoanRequestSignal(request)));
  }

  markInterlibraryLoanSent(requestId: string): Observable<InterlibraryLoanRequestRecord> {
    return this.backend.markInterlibraryLoanSent(requestId).pipe(tap((request) => this.updateInterlibraryLoanRequestSignal(request)));
  }

  markInterlibraryLoanReturned(requestId: string): Observable<InterlibraryLoanRequestRecord> {
    return this.backend.markInterlibraryLoanReturned(requestId).pipe(tap((request) => this.updateInterlibraryLoanRequestSignal(request)));
  }

  closeInterlibraryLoanRequest(requestId: string): Observable<InterlibraryLoanRequestRecord> {
    return this.backend.closeInterlibraryLoanRequest(requestId).pipe(tap((request) => this.updateInterlibraryLoanRequestSignal(request)));
  }

  cancelInterlibraryLoanRequest(requestId: string): Observable<InterlibraryLoanRequestRecord> {
    return this.backend.cancelInterlibraryLoanRequest(requestId).pipe(tap((request) => this.updateInterlibraryLoanRequestSignal(request)));
  }

  createLibrarySupplier(input: LibrarySupplierInput): Observable<LibrarySupplierRecord> {
    return this.backend.createLibrarySupplier(input).pipe(
      tap((supplier) => this.librarySuppliersSignal.update((suppliers) => [...suppliers, supplier])),
    );
  }

  updateLibrarySupplier(supplierId: string, input: LibrarySupplierInput): Observable<LibrarySupplierRecord> {
    return this.backend.updateLibrarySupplier(supplierId, input).pipe(
      tap((supplier) => this.librarySuppliersSignal.update((suppliers) => suppliers.map((entry) => (entry.id === supplier.id ? supplier : entry)))),
    );
  }

  deleteLibrarySupplier(supplierId: string): Observable<void> {
    return this.backend.deleteLibrarySupplier(supplierId).pipe(
      tap(() => this.librarySuppliersSignal.update((suppliers) => suppliers.filter((entry) => entry.id !== supplierId))),
    );
  }

  createLibraryAuthority(input: LibraryAuthorityInput): Observable<LibraryAuthorityRecord> {
    return this.backend.createLibraryAuthority(input).pipe(
      tap((authority) => this.libraryAuthoritiesSignal.update((authorities) => [...authorities, authority])),
    );
  }

  updateLibraryAuthority(authorityId: string, input: LibraryAuthorityInput): Observable<LibraryAuthorityRecord> {
    return this.backend.updateLibraryAuthority(authorityId, input).pipe(
      tap((authority) => this.libraryAuthoritiesSignal.update((authorities) => authorities.map((entry) => (entry.id === authority.id ? authority : entry)))),
    );
  }

  deleteLibraryAuthority(authorityId: string): Observable<void> {
    return this.backend.deleteLibraryAuthority(authorityId).pipe(
      tap(() => this.libraryAuthoritiesSignal.update((authorities) => authorities.filter((entry) => entry.id !== authorityId))),
    );
  }

  // Live LCSH/LCNAF lookup — read-only, never touches libraryAuthoritiesSignal itself (see
  // createLibraryAuthority above for turning a chosen hit into a saved local record).
  lookupLibraryAuthority(type: LibraryAuthorityType, query: string): Observable<LibraryAuthorityLookupResult[]> {
    return this.backend.lookupLibraryAuthority(type, query);
  }

  createLibraryBranch(input: LibraryBranchInput): Observable<LibraryBranchRecord> {
    return this.backend.createLibraryBranch(input).pipe(
      tap((branch) => this.libraryBranchesSignal.update((branches) => [...branches, branch])),
    );
  }

  updateLibraryBranch(branchId: string, input: LibraryBranchInput): Observable<LibraryBranchRecord> {
    return this.backend.updateLibraryBranch(branchId, input).pipe(
      tap((branch) => this.libraryBranchesSignal.update((branches) => branches.map((entry) => (entry.id === branch.id ? branch : entry)))),
    );
  }

  deleteLibraryBranch(branchId: string): Observable<void> {
    return this.backend.deleteLibraryBranch(branchId).pipe(
      tap(() => this.libraryBranchesSignal.update((branches) => branches.filter((entry) => entry.id !== branchId))),
    );
  }

  createLibraryBranchTransfer(input: LibraryBranchTransferInput): Observable<LibraryBranchTransferRecord> {
    return this.backend.createLibraryBranchTransfer(input).pipe(
      tap((transfer) => this.libraryBranchTransfersSignal.update((transfers) => [...transfers, transfer])),
    );
  }

  completeLibraryBranchTransfer(transferId: string): Observable<LibraryBranchTransferRecord> {
    return this.backend.completeLibraryBranchTransfer(transferId).pipe(
      tap((transfer) => {
        this.libraryBranchTransfersSignal.update((transfers) => transfers.map((entry) => (entry.id === transfer.id ? transfer : entry)));
        this.libraryItemCopiesSignal.update((copies) => copies.map((copy) => (copy.id === transfer.copyId ? { ...copy, location: transfer.toBranchId } : copy)));
      }),
    );
  }

  cancelLibraryBranchTransfer(transferId: string): Observable<LibraryBranchTransferRecord> {
    return this.backend.cancelLibraryBranchTransfer(transferId).pipe(
      tap((transfer) => this.libraryBranchTransfersSignal.update((transfers) => transfers.map((entry) => (entry.id === transfer.id ? transfer : entry)))),
    );
  }

  createLibraryBudget(input: LibraryBudgetInput): Observable<LibraryBudgetRecord> {
    return this.backend.createLibraryBudget(input).pipe(
      tap((budget) => this.libraryBudgetsSignal.update((budgets) => [...budgets, budget])),
    );
  }

  updateLibraryBudget(budgetId: string, input: LibraryBudgetInput): Observable<LibraryBudgetRecord> {
    return this.backend.updateLibraryBudget(budgetId, input).pipe(
      tap((budget) => this.libraryBudgetsSignal.update((budgets) => budgets.map((entry) => (entry.id === budget.id ? budget : entry)))),
    );
  }

  deleteLibraryBudget(budgetId: string): Observable<void> {
    return this.backend.deleteLibraryBudget(budgetId).pipe(
      tap(() => this.libraryBudgetsSignal.update((budgets) => budgets.filter((entry) => entry.id !== budgetId))),
    );
  }

  createLibraryOrder(input: LibraryOrderInput): Observable<LibraryOrderRecord> {
    return this.backend.createLibraryOrder(input).pipe(
      tap((order) => this.libraryOrdersSignal.update((orders) => [...orders, order])),
    );
  }

  updateLibraryOrder(orderId: string, input: LibraryOrderInput): Observable<LibraryOrderRecord> {
    return this.backend.updateLibraryOrder(orderId, input).pipe(
      tap((order) => this.libraryOrdersSignal.update((orders) => orders.map((entry) => (entry.id === order.id ? order : entry)))),
    );
  }

  receiveLibraryOrder(orderId: string, branchId: string | null): Observable<LibraryOrderRecord> {
    return this.backend.receiveLibraryOrder(orderId, branchId).pipe(
      tap((order) => {
        this.libraryOrdersSignal.update((orders) => orders.map((entry) => (entry.id === order.id ? order : entry)));
        if (order.resourceId) {
          // Receiving a linked order also bumped that resource's totalCopies and created new
          // tracked copies server-side (see receiveLibraryOrder, repository.ts) — neither of which
          // this response carries, so pick them up with a fresh bootstrap rather than going stale.
          this.refreshForCurrentSession();
        }
      }),
    );
  }

  deleteLibraryOrder(orderId: string): Observable<void> {
    return this.backend.deleteLibraryOrder(orderId).pipe(
      tap(() => this.libraryOrdersSignal.update((orders) => orders.filter((entry) => entry.id !== orderId))),
    );
  }

  createLibrarySubscription(input: LibrarySubscriptionInput): Observable<LibrarySubscriptionRecord> {
    return this.backend.createLibrarySubscription(input).pipe(
      tap((subscription) => this.librarySubscriptionsSignal.update((subscriptions) => [...subscriptions, subscription])),
    );
  }

  updateLibrarySubscription(subscriptionId: string, input: LibrarySubscriptionInput): Observable<LibrarySubscriptionRecord> {
    return this.backend.updateLibrarySubscription(subscriptionId, input).pipe(
      tap((subscription) => this.librarySubscriptionsSignal.update((subscriptions) => subscriptions.map((entry) => (entry.id === subscription.id ? subscription : entry)))),
    );
  }

  deleteLibrarySubscription(subscriptionId: string): Observable<void> {
    return this.backend.deleteLibrarySubscription(subscriptionId).pipe(
      tap(() => this.librarySubscriptionsSignal.update((subscriptions) => subscriptions.filter((entry) => entry.id !== subscriptionId))),
    );
  }

  createLegalDeposit(input: LegalDepositInput): Observable<LegalDepositRecord> {
    return this.backend.createLegalDeposit(input).pipe(
      tap((deposit) => this.legalDepositsSignal.update((deposits) => [...deposits, deposit])),
    );
  }

  updateLegalDeposit(depositId: string, input: LegalDepositInput): Observable<LegalDepositRecord> {
    return this.backend.updateLegalDeposit(depositId, input).pipe(
      tap((deposit) => this.legalDepositsSignal.update((deposits) => deposits.map((entry) => (entry.id === deposit.id ? deposit : entry)))),
    );
  }

  deleteLegalDeposit(depositId: string): Observable<void> {
    return this.backend.deleteLegalDeposit(depositId).pipe(
      tap(() => this.legalDepositsSignal.update((deposits) => deposits.filter((entry) => entry.id !== depositId))),
    );
  }

  createLibrarySerial(input: LibrarySerialInput): Observable<LibrarySerialRecord> {
    return this.backend.createLibrarySerial(input).pipe(
      tap((serial) => this.librarySerialsSignal.update((serials) => [...serials, serial])),
    );
  }

  updateLibrarySerial(serialId: string, input: LibrarySerialInput): Observable<LibrarySerialRecord> {
    return this.backend.updateLibrarySerial(serialId, input).pipe(
      tap((serial) => this.librarySerialsSignal.update((serials) => serials.map((entry) => (entry.id === serial.id ? serial : entry)))),
    );
  }

  deleteLibrarySerial(serialId: string): Observable<void> {
    return this.backend.deleteLibrarySerial(serialId).pipe(
      tap(() => this.librarySerialsSignal.update((serials) => serials.filter((entry) => entry.id !== serialId))),
    );
  }

  createLibrarySerialIssue(input: LibrarySerialIssueInput): Observable<LibrarySerialIssueRecord> {
    return this.backend.createLibrarySerialIssue(input).pipe(
      tap((issue) => this.librarySerialIssuesSignal.update((issues) => [...issues, issue])),
    );
  }

  updateLibrarySerialIssue(issueId: string, input: LibrarySerialIssueInput): Observable<LibrarySerialIssueRecord> {
    return this.backend.updateLibrarySerialIssue(issueId, input).pipe(
      tap((issue) => this.librarySerialIssuesSignal.update((issues) => issues.map((entry) => (entry.id === issue.id ? issue : entry)))),
    );
  }

  deleteLibrarySerialIssue(issueId: string): Observable<void> {
    return this.backend.deleteLibrarySerialIssue(issueId).pipe(
      tap(() => this.librarySerialIssuesSignal.update((issues) => issues.filter((entry) => entry.id !== issueId))),
    );
  }

  createLibraryItemCopy(input: LibraryItemCopyInput): Observable<LibraryItemCopyRecord> {
    return this.backend.createLibraryItemCopy(input).pipe(
      tap((copy) => this.libraryItemCopiesSignal.update((copies) => [...copies, copy])),
    );
  }

  updateLibraryItemCopy(copyId: string, input: LibraryItemCopyInput): Observable<LibraryItemCopyRecord> {
    return this.backend.updateLibraryItemCopy(copyId, input).pipe(
      tap((copy) => this.libraryItemCopiesSignal.update((copies) => copies.map((entry) => (entry.id === copy.id ? copy : entry)))),
    );
  }

  deleteLibraryItemCopy(copyId: string): Observable<void> {
    return this.backend.deleteLibraryItemCopy(copyId).pipe(
      tap(() => this.libraryItemCopiesSignal.update((copies) => copies.filter((entry) => entry.id !== copyId))),
    );
  }

  createLibraryStockTake(input: LibraryStockTakeInput): Observable<LibraryStockTakeRecord> {
    return this.backend.createLibraryStockTake(input).pipe(
      tap(({ stockTake, entries }) => {
        this.libraryStockTakesSignal.update((stockTakes) => [...stockTakes, stockTake]);
        this.libraryStockTakeEntriesSignal.update((existing) => [...existing, ...entries]);
      }),
      map(({ stockTake }) => stockTake),
    );
  }

  completeLibraryStockTake(stockTakeId: string): Observable<void> {
    return this.backend.completeLibraryStockTake(stockTakeId).pipe(
      tap(() => this.libraryStockTakesSignal.update((stockTakes) => stockTakes.map((entry) => (
        entry.id === stockTakeId ? { ...entry, status: 'completed', completedOn: new Date().toISOString() } : entry
      )))),
    );
  }

  deleteLibraryStockTake(stockTakeId: string): Observable<void> {
    return this.backend.deleteLibraryStockTake(stockTakeId).pipe(
      tap(() => {
        this.libraryStockTakesSignal.update((stockTakes) => stockTakes.filter((entry) => entry.id !== stockTakeId));
        this.libraryStockTakeEntriesSignal.update((entries) => entries.filter((entry) => entry.stockTakeId !== stockTakeId));
      }),
    );
  }

  updateLibraryStockTakeEntryResult(entryId: string, result: LibraryStockTakeEntryResult): Observable<void> {
    return this.backend.updateLibraryStockTakeEntryResult(entryId, result).pipe(
      tap(({ entry, updatedCopy }) => {
        this.libraryStockTakeEntriesSignal.update((entries) => entries.map((existing) => (existing.id === entry.id ? entry : existing)));
        if (updatedCopy) {
          this.libraryItemCopiesSignal.update((copies) => copies.map((copy) => (copy.id === updatedCopy.id ? updatedCopy : copy)));
        }
      }),
      map(() => undefined),
    );
  }

  createLibraryDigitalRepositoryItem(input: LibraryDigitalRepositoryItemInput): Observable<LibraryDigitalRepositoryItemRecord> {
    return this.backend.createLibraryDigitalRepositoryItem(input).pipe(
      tap((item) => this.libraryDigitalRepositoryItemsSignal.update((items) => [...items, item])),
    );
  }

  updateLibraryDigitalRepositoryItem(itemId: string, input: LibraryDigitalRepositoryItemInput): Observable<LibraryDigitalRepositoryItemRecord> {
    return this.backend.updateLibraryDigitalRepositoryItem(itemId, input).pipe(
      tap((item) => this.libraryDigitalRepositoryItemsSignal.update((items) => items.map((entry) => (entry.id === item.id ? item : entry)))),
    );
  }

  deleteLibraryDigitalRepositoryItem(itemId: string): Observable<void> {
    return this.backend.deleteLibraryDigitalRepositoryItem(itemId).pipe(
      tap(() => this.libraryDigitalRepositoryItemsSignal.update((items) => items.filter((entry) => entry.id !== itemId))),
    );
  }

  createLibraryAnnouncement(input: LibraryAnnouncementInput): Observable<LibraryAnnouncementRecord> {
    return this.backend.createLibraryAnnouncement(input).pipe(
      tap((announcement) => this.libraryAnnouncementsSignal.update((items) => [...items, announcement])),
    );
  }

  updateLibraryAnnouncement(announcementId: string, input: LibraryAnnouncementInput): Observable<LibraryAnnouncementRecord> {
    return this.backend.updateLibraryAnnouncement(announcementId, input).pipe(
      tap((announcement) => this.libraryAnnouncementsSignal.update((items) => items.map((entry) => (entry.id === announcement.id ? announcement : entry)))),
    );
  }

  deleteLibraryAnnouncement(announcementId: string): Observable<void> {
    return this.backend.deleteLibraryAnnouncement(announcementId).pipe(
      tap(() => this.libraryAnnouncementsSignal.update((items) => items.filter((entry) => entry.id !== announcementId))),
    );
  }

  createLibraryCalendarEvent(input: LibraryCalendarEventInput): Observable<LibraryCalendarEventRecord> {
    return this.backend.createLibraryCalendarEvent(input).pipe(
      tap((event) => this.libraryCalendarEventsSignal.update((items) => [...items, event])),
    );
  }

  updateLibraryCalendarEvent(eventId: string, input: LibraryCalendarEventInput): Observable<LibraryCalendarEventRecord> {
    return this.backend.updateLibraryCalendarEvent(eventId, input).pipe(
      tap((event) => this.libraryCalendarEventsSignal.update((items) => items.map((entry) => (entry.id === event.id ? event : entry)))),
    );
  }

  deleteLibraryCalendarEvent(eventId: string): Observable<void> {
    return this.backend.deleteLibraryCalendarEvent(eventId).pipe(
      tap(() => this.libraryCalendarEventsSignal.update((items) => items.filter((entry) => entry.id !== eventId))),
    );
  }

  // Re-fetches the role-scoped ticket list on demand — used by the chat widget's light polling
  // while its panel is open, and by the admin Library Help panel's manual refresh, rather than
  // waiting for the next full bootstrap.
  refreshLibraryHelpTickets(): Observable<LibraryHelpTicketRecord[]> {
    return this.backend.getLibraryHelpTickets().pipe(
      tap((tickets) => this.libraryHelpTicketsSignal.set(tickets)),
    );
  }

  createLibraryHelpTicket(input: LibraryHelpTicketInput): Observable<LibraryHelpTicketRecord> {
    return this.backend.createLibraryHelpTicket(input).pipe(
      tap((ticket) => this.libraryHelpTicketsSignal.update((tickets) => [ticket, ...tickets])),
    );
  }

  replyToLibraryHelpTicket(ticketId: string, body: string): Observable<LibraryHelpTicketRecord> {
    return this.backend.replyToLibraryHelpTicket(ticketId, body).pipe(
      tap((ticket) => this.libraryHelpTicketsSignal.update((tickets) => tickets.map((entry) => (entry.id === ticket.id ? ticket : entry)))),
    );
  }

  setLibraryHelpTicketStatus(ticketId: string, status: 'open' | 'resolved'): Observable<LibraryHelpTicketRecord> {
    return this.backend.setLibraryHelpTicketStatus(ticketId, status).pipe(
      tap((ticket) => this.libraryHelpTicketsSignal.update((tickets) => tickets.map((entry) => (entry.id === ticket.id ? ticket : entry)))),
    );
  }

  private slugify(value: string) {
    return value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
  }

  private createUniqueOfferingId(title: string) {
    const baseId = this.slugify(title) || 'course';
    const existingIds = new Set(this.offerings().map((offering) => offering.id));

    if (!existingIds.has(baseId)) {
      return baseId;
    }

    let suffix = 2;
    let nextId = `${baseId}-${suffix}`;

    while (existingIds.has(nextId)) {
      suffix += 1;
      nextId = `${baseId}-${suffix}`;
    }

    return nextId;
  }

  private normalizeStudentInput(input: EnrollmentStudentInput) {
    const normalizedName = input.name.trim();
    const normalizedSurname = input.surname.trim();
    const normalizedGroup = input.group.trim();
    const normalizedEmail = input.email.trim();
    const normalizedDepartment = input.department.trim();

    if (
      !normalizedName ||
      !normalizedSurname ||
      !normalizedGroup ||
      !input.dateEnrolled ||
      !input.deadlineDate ||
      !normalizedEmail ||
      !normalizedDepartment
    ) {
      return null;
    }

    return {
      name: normalizedName,
      surname: normalizedSurname,
      group: normalizedGroup,
      dateEnrolled: input.dateEnrolled,
      deadlineDate: input.deadlineDate,
      email: normalizedEmail,
      ...(input.jobTitle !== undefined ? { jobTitle: input.jobTitle.trim() } : {}),
      ...(input.idNumber !== undefined ? { idNumber: input.idNumber.trim() } : {}),
      ...(input.activeStatus !== undefined ? { activeStatus: input.activeStatus } : {}),
      department: normalizedDepartment,
      ...(input.lineManager !== undefined ? { lineManager: input.lineManager.trim() } : {}),
      ...(input.lineManagerId !== undefined ? { lineManagerId: input.lineManagerId.trim() || undefined } : {}),
      ...(input.ofoCode !== undefined ? { ofoCode: input.ofoCode.trim() } : {}),
      ...(input.race !== undefined ? { race: input.race.trim() } : {}),
      ...(input.gender !== undefined ? { gender: input.gender.trim() } : {}),
      ...(input.municipality !== undefined ? { municipality: input.municipality.trim() } : {}),
      ...(input.dateOfBirth !== undefined ? { dateOfBirth: input.dateOfBirth.trim() } : {}),
      ...(input.nqfLevel !== undefined ? { nqfLevel: input.nqfLevel.trim() } : {}),
      ...(input.disability !== undefined ? { disability: input.disability } : {}),
      ...(input.disabilityType !== undefined ? { disabilityType: input.disabilityType.trim() } : {}),
      ...(input.idDocumentFileName !== undefined ? { idDocumentFileName: input.idDocumentFileName.trim() } : {}),
      ...(input.idDocumentUrl !== undefined ? { idDocumentUrl: input.idDocumentUrl.trim() } : {}),
      ...(input.qualification !== undefined ? { qualification: input.qualification.trim() } : {}),
      ...(input.qualificationCertificateFileName !== undefined ? { qualificationCertificateFileName: input.qualificationCertificateFileName.trim() } : {}),
      ...(input.qualificationCertificateUrl !== undefined ? { qualificationCertificateUrl: input.qualificationCertificateUrl.trim() } : {}),
      ...(input.employmentType !== undefined ? { employmentType: input.employmentType } : {}),
      ...(input.agreementDocumentFileName !== undefined ? { agreementDocumentFileName: input.agreementDocumentFileName.trim() } : {}),
      ...(input.agreementDocumentUrl !== undefined ? { agreementDocumentUrl: input.agreementDocumentUrl.trim() } : {}),
      role: input.role,
      isAdmin: input.isAdmin,
    };
  }

  private buildTrainingManagers() {
    const managers = [...this.trainingManagersSignal()];
    const seenEmails = new Set(managers.map((manager) => manager.email.trim().toLowerCase()));

    for (const student of this.students()) {
      if (student.role !== 'manager' || student.activeStatus !== 'Active') {
        continue;
      }

      const normalizedEmail = student.email.trim().toLowerCase();
      if (!normalizedEmail || seenEmails.has(normalizedEmail)) {
        continue;
      }

      seenEmails.add(normalizedEmail);
      managers.push(this.buildTrainingManagerFromStudent(student));
    }

    return managers.sort((left, right) => left.name.localeCompare(right.name) || left.email.localeCompare(right.email));
  }

  private buildTrainingManagerFromStudent(student: EnrollmentStudent): SystemTrainingManager {
    return {
      id: `uploaded-manager-${student.id}`,
      name: `${student.name} ${student.surname}`.trim(),
      role: student.jobTitle.trim() || 'Training Manager',
      team: student.department.trim() || 'Learning Operations',
      email: student.email.trim(),
    };
  }

  // Admin-facing approving-manager management (Settings > Approval settings) — scoped, per-record
  // create/update/delete against their own dedicated endpoints, rather than the old full-array-
  // replace PUT /api/manager-state path: that let a stale client cache permanently DELETE another
  // admin's concurrent addition, since the server-side write treated whatever array it was given
  // as the complete, authoritative list. See ManagerStatePatch's own comment (contracts.ts) for
  // the full reasoning. Each method only ever touches local state after the server confirms the
  // write, so there's nothing to roll back on failure.
  async createApprovingManager(input: Omit<SystemTrainingManager, 'id'>): Promise<{ success: true; manager: SystemTrainingManager } | { success: false; errorMessage: string }> {
    try {
      const manager = await firstValueFrom(this.backend.createApprovingManager(input));
      this.trainingManagersSignal.update((managers) => [...managers, manager]);
      return { success: true, manager };
    } catch (error: any) {
      return { success: false, errorMessage: error?.error?.message || 'Could not add this approving manager. Please check your connection and try again.' };
    }
  }

  async updateApprovingManager(managerId: string, input: Omit<SystemTrainingManager, 'id'>): Promise<{ success: true; manager: SystemTrainingManager } | { success: false; errorMessage: string }> {
    try {
      const manager = await firstValueFrom(this.backend.updateApprovingManager(managerId, input));
      this.trainingManagersSignal.update((managers) => managers.map((entry) => (entry.id === managerId ? manager : entry)));
      return { success: true, manager };
    } catch (error: any) {
      return { success: false, errorMessage: error?.error?.message || 'Could not save this approving manager. Please check your connection and try again.' };
    }
  }

  async deleteApprovingManager(managerId: string): Promise<boolean> {
    try {
      await firstValueFrom(this.backend.deleteApprovingManager(managerId));
      this.trainingManagersSignal.update((managers) => managers.filter((entry) => entry.id !== managerId));
      return true;
    } catch {
      return false;
    }
  }

  // Matched/deduped by email (case-insensitive), same as bulkUpsertStudents above — a row whose
  // email matches an existing approving manager updates that record in place (keeping its id)
  // rather than creating a duplicate entry. Rows are sent one at a time (this is an admin-curated,
  // rarely-large list) so each one is checked against the outcome of the ones before it in the
  // same file, not just the pre-upload snapshot.
  async bulkUpsertApprovingManagers(inputs: Omit<SystemTrainingManager, 'id'>[]): Promise<{ added: number; updated: number; failed: number }> {
    let added = 0;
    let updated = 0;
    let failed = 0;

    for (const input of inputs) {
      const emailKey = input.email.toLowerCase();
      const existing = this.trainingManagersSignal().find((manager) => manager.email.toLowerCase() === emailKey);

      const result = existing
        ? await this.updateApprovingManager(existing.id, input)
        : await this.createApprovingManager(input);

      if (!result.success) {
        failed += 1;
        continue;
      }

      if (existing) {
        updated += 1;
      } else {
        added += 1;
      }
    }

    return { added, updated, failed };
  }

  private createUniqueStudentId(input: EnrollmentStudentInput, usedIds: Set<string>) {
    const baseId = this.slugify(`${input.name}-${input.surname}-${input.email.split('@')[0]}`) || 'student';
    let nextId = baseId;
    let suffix = 2;

    while (usedIds.has(nextId)) {
      nextId = `${baseId}-${suffix}`;
      suffix += 1;
    }

    return nextId;
  }

  private deliverManagerMessageToStudent(recipient: string, subject: string, message: string) {
    const student = this.findStudentByMessageRecipient(recipient);

    if (!student) {
      return;
    }

    this.backend.getStudentSnapshot(student.id).subscribe({
      next: (snapshot) => {
        const nextMessage: StudentMessage = {
          id: `student-message-${Date.now()}`,
          sender: this.profile().name,
          subject,
          preview: message,
          body: message,
          time: 'Just now',
          unread: true,
          replies: [],
        };

        this.backend.updateStudentSnapshot({
          ...snapshot,
          messages: [nextMessage, ...snapshot.messages],
        }, student.id).subscribe({
          error: () => {
            // Keep manager-side send success even if learner delivery fails.
          },
        });
      },
      error: () => {
        // Ignore learner delivery if the backend snapshot is unavailable.
      },
    });
  }

  private findStudentByMessageRecipient(recipient: string) {
    const normalizedRecipient = recipient.trim().toLocaleLowerCase();

    if (!normalizedRecipient) {
      return null;
    }

    return this.students().find((student) => {
      const fullName = `${student.name} ${student.surname}`.trim().toLocaleLowerCase();
      return fullName === normalizedRecipient || student.email.trim().toLocaleLowerCase() === normalizedRecipient;
    }) ?? null;
  }

  private loadAssignmentSubmissions() {
    const data = readCompanyScopedCache(TrainingManagerDataService.assignmentSubmissionsStorageKey);
    return Array.isArray(data) ? this.hydrateAssignmentSubmissions(data) : [];
  }

  private hydrateAssignmentSubmissions(submissions: Array<Partial<AssignmentSubmissionRecord>>) {
    return submissions.map((submission) => ({
      ...submission,
      possiblePoints: this.resolveAssignmentPossiblePoints(submission) ?? 0,
      awardedPoints: typeof submission?.awardedPoints === 'number' && Number.isFinite(submission.awardedPoints) ? submission.awardedPoints : null,
      status: submission?.status ?? 'Pending Review',
      reviewerName: submission?.reviewerName ?? null,
      reviewerFeedback: submission?.reviewerFeedback ?? '',
      reviewedAt: submission?.reviewedAt ?? null,
    })) as AssignmentSubmissionRecord[];
  }

  private loadOfferings() {
    const data = readCompanyScopedCache(TrainingManagerDataService.offeringsStorageKey);
    return Array.isArray(data) ? (data as TrainingOffering[]) : [];
  }

  private loadStudents() {
    const data = readCompanyScopedCache(TrainingManagerDataService.studentsStorageKey);
    return Array.isArray(data) ? (data as EnrollmentStudent[]) : [];
  }

  private saveOfferings(offerings: TrainingOffering[]) {
    writeCompanyScopedCache(TrainingManagerDataService.offeringsStorageKey, offerings);
  }

  private saveStudents(students: EnrollmentStudent[]) {
    writeCompanyScopedCache(TrainingManagerDataService.studentsStorageKey, students);
  }

  private saveAssignmentSubmissions(submissions: AssignmentSubmissionRecord[]) {
    writeCompanyScopedCache(TrainingManagerDataService.assignmentSubmissionsStorageKey, submissions);
  }

  private loadIdpEntriesByStudent() {
    const parsed = readCompanyScopedCache(TrainingManagerDataService.idpEntriesByStudentStorageKey);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }

    const entriesByStudent: Record<string, StudentIdpEntry[]> = {};
    for (const [studentId, entries] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(entries) || !studentId.trim()) {
        continue;
      }

      entriesByStudent[studentId] = entries.map((entry) => this.normalizeIdpEntry(entry));
    }

    return entriesByStudent;
  }

  private saveIdpEntriesByStudent(entriesByStudent: Record<string, StudentIdpEntry[]>) {
    writeCompanyScopedCache(TrainingManagerDataService.idpEntriesByStudentStorageKey, entriesByStudent);
  }

  private normalizeIdpEntry(entry: unknown): StudentIdpEntry {
    const candidate = (entry && typeof entry === 'object' ? entry : {}) as Partial<StudentIdpEntry>;
    const status = this.normalizeIdpStatus(candidate.status);

    return {
      developmentNeed: typeof candidate.developmentNeed === 'string' ? candidate.developmentNeed.trim() : '',
      plannedAction: typeof candidate.plannedAction === 'string' ? candidate.plannedAction.trim() : '',
      supportRequired: typeof candidate.supportRequired === 'string' ? candidate.supportRequired.trim() : '',
      dateCaptured: typeof candidate.dateCaptured === 'string' ? candidate.dateCaptured.trim() : '',
      targetDate: typeof candidate.targetDate === 'string' ? candidate.targetDate.trim() : '',
      status,
    };
  }

  private normalizeIdpStatus(status: unknown): TrainingIdpStatus {
    if (status === 'In Progress' || status === 'Completed' || status === 'On Hold') {
      return status;
    }

    return 'Not Started';
  }

  private normalizeIdpEntriesByStudent(entriesByStudent: unknown) {
    if (!entriesByStudent || typeof entriesByStudent !== 'object' || Array.isArray(entriesByStudent)) {
      return {};
    }

    const normalized: Record<string, StudentIdpEntry[]> = {};
    for (const [studentId, entries] of Object.entries(entriesByStudent as Record<string, unknown>)) {
      if (!studentId.trim() || !Array.isArray(entries)) {
        continue;
      }

      normalized[studentId] = entries.map((entry) => this.normalizeIdpEntry(entry));
    }

    return normalized;
  }

  // IDP entries have their own dedicated, year-scoped endpoint (see server.ts) rather than riding
  // along on the general student snapshot — this used to round-trip through
  // getStudentSnapshot/updateStudentSnapshot, the same generic endpoint that caused a documented
  // KPI lost-update race before KPI was pulled out of it (see repository.updateStudentSnapshot).
  private persistIdpEntriesToBackend(studentId: string) {
    if (!this.backendHydrated) {
      return;
    }

    const idpEntries = this.idpEntriesForStudent(studentId);
    this.backend.setIdpEntries(studentId, idpEntries).subscribe({
      next: (entries) => {
        this.idpEntriesByStudentSignal.update((current) => {
          const next = { ...current, [studentId]: entries };
          this.saveIdpEntriesByStudent(next);
          return next;
        });
      },
      error: () => {
        // Keep local IDP state if backend persistence is temporarily unavailable.
      },
    });
  }

  private loadKpiEntriesByStudent() {
    const parsed = readCompanyScopedCache(TrainingManagerDataService.kpiEntriesByStudentStorageKey);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }

    const entriesByStudent: Record<string, StudentKpiEntry[]> = {};
    for (const [studentId, entries] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(entries) || !studentId.trim()) {
        continue;
      }

      entriesByStudent[studentId] = entries.map((entry) => this.normalizeKpiEntry(entry));
    }

    return entriesByStudent;
  }

  private saveKpiEntriesByStudent(entriesByStudent: Record<string, StudentKpiEntry[]>) {
    writeCompanyScopedCache(TrainingManagerDataService.kpiEntriesByStudentStorageKey, entriesByStudent);
  }

  private normalizeKpiScoreValue(score: unknown): StudentKpiScore | null {
    return score === 1 || score === 2 || score === 3 || score === 4 || score === 5 ? score : null;
  }

  private normalizeKpiEntry(entry: unknown): StudentKpiEntry {
    const candidate = (entry && typeof entry === 'object' ? entry : {}) as Partial<StudentKpiEntry> & { agreedOutput?: unknown };
    const weight = typeof candidate.weight === 'number' && Number.isFinite(candidate.weight) ? candidate.weight : 0;
    // A locally cached entry from before the Target/Actual column revision has `agreedOutput` but
    // no `target` yet — migrate it forward rather than losing what was already recorded there.
    const target = typeof candidate.target === 'string'
      ? candidate.target
      : typeof candidate.agreedOutput === 'string'
        ? candidate.agreedOutput
        : '';

    return {
      id: typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id.trim() : `kpi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      keyResultArea: typeof candidate.keyResultArea === 'string' ? candidate.keyResultArea : '',
      kpi: typeof candidate.kpi === 'string' ? candidate.kpi : '',
      weight,
      target,
      actual: typeof candidate.actual === 'string' ? candidate.actual : '',
      comments: typeof candidate.comments === 'string' ? candidate.comments : '',
      overallScoring: this.normalizeKpiScoreValue(candidate.overallScoring),
      managerScoring: this.normalizeKpiScoreValue(candidate.managerScoring),
      employeeScoring: this.normalizeKpiScoreValue(candidate.employeeScoring),
      measure: typeof candidate.measure === 'string' ? candidate.measure : '',
      dateOfReview: typeof candidate.dateOfReview === 'string' ? candidate.dateOfReview : '',
      gapInitiative: typeof candidate.gapInitiative === 'string' ? candidate.gapInitiative : '',
      gapComments: typeof candidate.gapComments === 'string' ? candidate.gapComments : '',
      gapTargetDate: typeof candidate.gapTargetDate === 'string' ? candidate.gapTargetDate : '',
    };
  }

  private normalizeKpiEntriesByStudent(entriesByStudent: unknown) {
    if (!entriesByStudent || typeof entriesByStudent !== 'object' || Array.isArray(entriesByStudent)) {
      return {};
    }

    const normalized: Record<string, StudentKpiEntry[]> = {};
    for (const [studentId, entries] of Object.entries(entriesByStudent as Record<string, unknown>)) {
      if (!studentId.trim() || !Array.isArray(entries)) {
        continue;
      }

      normalized[studentId] = entries.map((entry) => this.normalizeKpiEntry(entry));
    }

    return normalized;
  }

  // KPI entries have their own dedicated endpoint (see server.ts) rather than riding along on the
  // general student snapshot — that's what lets the server enforce the full-table-vs-scoped write
  // split described on setKpiEntriesForStudent / updateKpiGapAnalysis.
  private persistKpiEntriesToBackend(studentId: string) {
    if (!this.backendHydrated) {
      return;
    }

    const kpiEntries = this.kpiEntriesForStudent(studentId);
    this.backend.setKpiEntries(studentId, kpiEntries).subscribe({
      next: (entries) => {
        this.kpiEntriesByStudentSignal.update((current) => {
          const next = { ...current, [studentId]: entries };
          this.saveKpiEntriesByStudent(next);
          return next;
        });
      },
      error: () => {
        // Keep local KPI state if backend persistence is temporarily unavailable.
      },
    });
  }

  private resolveAssignmentPossiblePoints(submission: Partial<AssignmentSubmissionRecord>) {
    if (typeof submission.possiblePoints === 'number' && Number.isFinite(submission.possiblePoints) && submission.possiblePoints > 0) {
      return submission.possiblePoints;
    }

    const offering = this.offerings().find((item) => item.id === submission.offeringId);
    if (!offering) {
      return null;
    }

    const normalizedStepId = submission.assessmentStepId?.trim() ?? '';
    const normalizedAssessmentId = submission.assessmentId?.trim() ?? '';
    const normalizedAssessmentTitle = submission.assessmentTitle?.trim().toLocaleLowerCase() ?? '';
    let fallbackPoints: number | null = null;

    for (let itemIndex = 0; itemIndex < offering.contentItems.length; itemIndex += 1) {
      const item = offering.contentItems[itemIndex];
      if (item.kind !== 'Assessment' || item.assessmentType !== 'Assignment') {
        continue;
      }

      if (fallbackPoints === null) {
        fallbackPoints = item.questions[0]?.points ?? null;
      }

      if (normalizedAssessmentTitle && item.title.trim().toLocaleLowerCase() === normalizedAssessmentTitle) {
        fallbackPoints = item.questions[0]?.points ?? fallbackPoints;
      }

      if (normalizedAssessmentId && item.id === normalizedAssessmentId) {
        fallbackPoints = item.questions[0]?.points ?? fallbackPoints;
      }

      for (let questionIndex = 0; questionIndex < item.questions.length; questionIndex += 1) {
        const question = item.questions[questionIndex];
        const stepId = this.createAssessmentStepId(offering.id, item.id, itemIndex, questionIndex);

        if ((normalizedStepId && stepId === normalizedStepId) || (!normalizedStepId && normalizedAssessmentId && stepId === normalizedAssessmentId)) {
          return question.points;
        }
      }
    }

    return fallbackPoints;
  }

  private normalizePersonName(value: string) {
    return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase();
  }

  /** Resolves the logged-in user's own identity for the manager workspace header — matching
   *  against the known managers directory when possible, otherwise deriving a display name
   *  from the session so this never shows a hardcoded placeholder for a different person. */
  private resolveInitialManagerProfile(): ManagerProfile {
    const session = readLmsSessionRecord();
    const sessionEmail = session?.email?.trim().toLowerCase();

    if (sessionEmail) {
      const matchedManager = this.trainingManagersSignal().find(
        (manager) => manager.email.toLowerCase() === sessionEmail,
      );
      if (matchedManager) {
        return {
          name: matchedManager.name,
          role: matchedManager.role,
          team: matchedManager.team,
          email: matchedManager.email,
          profileImageUrl: null,
        };
      }
    }

    return {
      name: session?.displayName ?? this.deriveDisplayNameFromIdentity(session?.username, session?.email),
      role: 'Training Manager',
      team: 'People Enablement',
      email: session?.email?.trim() || '',
      profileImageUrl: null,
    };
  }

  // Prefer the account's real directory name and picture (the same ones shown in the student and
  // admin views) over the username/email-derived fallback, so accounts with multiple access roles
  // show one consistent identity everywhere. Public so the manager component can re-run this on
  // every visit — this service is a root singleton constructed once, so a picture uploaded from
  // another role after that first construction would otherwise never be picked up here.
  refreshOwnIdentity() {
    this.hydrateOwnDisplayName();
  }

  /** Optimistically updates the topbar avatar right after this account's own picture is
   *  uploaded/removed, without waiting for a full identity refetch. */
  setOwnProfileImage(profileImageUrl: string | null) {
    this.profileSignal.update((profile) => ({ ...profile, profileImageUrl }));
  }

  private hydrateOwnDisplayName() {
    // Same stale-response race as hydrateFromCurrentSession above, applied to the topbar
    // name/avatar specifically: this has no in-flight guard of its own and is called on every
    // profile-shell mount (refreshOwnIdentity), so a slow response from a PREVIOUS session can
    // resolve after a different account has logged in (same tab, no reload) and overwrite
    // profileSignal with the wrong person's name and picture. Guarded by session email as well
    // as company, since two different accounts in the SAME company (e.g. two managers) would
    // otherwise pass a companyId-only check — this was the concrete cross-account leak: account
    // B could briefly (or, on a slow/out-of-order response, indefinitely) see account A's name
    // and profile picture in the topbar.
    const requestCompanyId = getCurrentCompanyId();
    const requestSessionEmail = getCurrentSessionEmail();
    const requestSessionKey = `${requestCompanyId ?? ''}::${requestSessionEmail ?? ''}`;

    // profileSignal still holds whatever a DIFFERENT account's own hydrate last wrote into it —
    // clear it to this session's own (picture-less) fallback right away, rather than leaving the
    // previous account's picture on screen for however long this fetch takes to resolve.
    if (this.profileOwnerSessionKey !== null && this.profileOwnerSessionKey !== requestSessionKey) {
      this.profileSignal.set(this.resolveInitialManagerProfile());
    }

    this.backend.getMyIdentity().subscribe({
      next: (identity) => {
        if (requestCompanyId !== getCurrentCompanyId() || requestSessionEmail !== getCurrentSessionEmail()) {
          return;
        }

        const fullName = combineDisplayName(identity.name ?? undefined, identity.surname ?? undefined);
        this.profileSignal.update((profile) => ({
          ...profile,
          name: fullName ?? profile.name,
          profileImageUrl: identity.profileImageUrl || identity.profileImageDataUrl || null,
        }));
        this.profileOwnerSessionKey = requestSessionKey;
      },
      error: () => {
        // Keep the derived fallback name and initials avatar if the lookup fails.
      },
    });
  }

  private deriveDisplayNameFromIdentity(username: string | undefined, email: string | undefined): string {
    const source = username?.trim() || email?.trim().split('@')[0] || '';
    const words = source
      .split(/[\s._-]+/)
      .filter(Boolean)
      .map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase());

    return words.join(' ') || 'Training Manager';
  }

  private formatDisplayDate(date: Date) {
    return new Intl.DateTimeFormat('en-ZA', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(date);
  }

  // formatDisplayDate's output ("20 Feb 2026") is day-first, so a plain localeCompare on two of
  // those strings sorts lexicographically by the leading day-of-month digit, not chronologically
  // — e.g. "05 Mar 2026" sorts before "20 Feb 2026" ('0' < '2') even though March is later. Used
  // to order every "most recent submission/request first" list below; parse to a real timestamp
  // instead of comparing the display string directly. Also handles the (now-ISO, already
  // chronologically sortable) submittedAt values submitSurveySubmission writes.
  private parseDisplayDate(value: string): number {
    const parsed = new Date(value).getTime();
    return Number.isNaN(parsed) ? 0 : parsed;
  }

  private resolveAssignmentState(
    student: EnrollmentStudent,
    assignedOfferingIds: string[],
    nextAssignedOfferingDeadlines?: Record<string, string>,
    latestAssignedDeadline?: string,
  ) {
    const resolvedDeadline = latestAssignedDeadline
      ?? this.offerings()
        .filter((offering) => assignedOfferingIds.includes(offering.id))
        .map((offering) => nextAssignedOfferingDeadlines?.[offering.id] ?? offering.completionDeadline)
        .filter(Boolean)
        .sort()
        .at(-1)
      ?? student.deadlineDate;

    if (!assignedOfferingIds.length) {
      return {
        assignedOfferingIds,
        deadlineDate: resolvedDeadline,
        assignedOfferingDeadlines: nextAssignedOfferingDeadlines,
        activeStatus: 'Inactive' as const,
        status: 'Not Yet Started' as LearningStatus,
      };
    }

    return {
      assignedOfferingIds,
      deadlineDate: resolvedDeadline,
      assignedOfferingDeadlines: nextAssignedOfferingDeadlines,
      activeStatus: 'Active' as const,
      status: student.status === 'Not Yet Started' ? 'In Progress' as LearningStatus : student.status,
    };
  }
}
