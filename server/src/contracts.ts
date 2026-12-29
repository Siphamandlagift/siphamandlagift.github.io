export type TrainingOfferingType = 'Course' | 'Programme';
export type TrainingAssessmentType = 'Quiz' | 'Assignment' | 'Mentorship' | 'Read and Acknowledge';
export type TrainingContentKind = 'Video' | 'Assessment' | 'Document' | 'Scorm' | 'Survey';
export type TrainingQuestionType = 'Multiple Choice' | 'Short Answer' | 'Long Answer' | 'Document Upload' | 'True or False' | 'Matching';
export type SurveyQuestionType = 'Choice' | 'Checkboxes' | 'Text' | 'Rating' | 'Date' | 'File Upload';
export type SubmissionReviewStatus = 'Pending Review' | 'Approved' | 'Needs Revision';
export type LoginRole = 'administrator' | 'training-manager' | 'student';
export type LmsBrandThemeId = 'ocean' | 'forest' | 'sunrise' | 'purple' | 'black' | 'grey';

export type TrainingAssessmentChoice = {
  text: string;
  points: number;
  isCorrect: boolean;
};

export type TrainingMatchingPair = {
  prompt: string;
  answer: string;
};

export type VideoCheckpointChoice = {
  id: string;
  text: string;
  isCorrect: boolean;
};

// Pauses a natively-played video at timestampSeconds and requires a correct answer before
// playback can resume — see onSelectedVideoTimeUpdate in student-courses.component.ts. Deliberately
// not scored/submitted anywhere (no points, no server-side grading, no answer-key masking the way
// TrainingAssessmentQuestion.choices gets for the real Quiz system) — this is a comprehension
// nudge during a video, not a graded assessment, so isCorrect ships to the client same as every
// other field. Only Multiple Choice/True or False are supported (single correct choice each,
// enforced by the admin builder's setCheckpointCorrectChoice, not by this type).
export type VideoCheckpoint = {
  id: string;
  timestampSeconds: number;
  prompt: string;
  questionType: 'Multiple Choice' | 'True or False';
  choices: VideoCheckpointChoice[];
};

export type TrainingAssessmentQuestion = {
  // Optional: older questions saved before this field existed have none, and fall back to a
  // position-derived id (see createAssessmentStepId, student-courses.component.ts). A persisted
  // id matters specifically for Assignment/Mentorship, where each question is its own
  // independently-submitted task — deleting an earlier question shifted every later question's
  // position-derived id, silently misattributing already-submitted work to the wrong task.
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
  durationSeconds?: number;
  questions: TrainingAssessmentQuestion[];
  surveyQuestions: SurveyQuestion[];
  // Video only — see VideoCheckpoint's own comment.
  checkpoints?: VideoCheckpoint[];
};

export type TrainingOffering = {
  id: string;
  title: string;
  type: TrainingOfferingType;
  category: string;
  description: string;
  // Legacy/frozen: deadlines are now set per student at assignment time
  // (EnrollmentStudentRecord.assignedOfferingDeadlines), never edited from Course Studio anymore.
  // Kept only as the fallback for an offering assigned before that field existed — see
  // resolveStudentAssignmentFields in repository.ts.
  completionDeadline: string;
  thumbnailDataUrl: string | null;
  contentItems: TrainingContentItem[];
  createdOn: string;
  status: 'Published' | 'Draft';
  // Links this course to a TrainingProgrammeRecord — unrelated to `type` above (that's a
  // per-offering SETA-reporting classification, "is this single course itself a Programme-type
  // offering or a plain Course-type one"; this is a real parent-record link to the separate
  // Training Programmes directory). A programme's own "linked courses" is never stored on the
  // programme — it's always computed by filtering offerings for this field.
  trainingProgrammeId?: string;
  // Feeds the Super Admin Reporting tab's "total training hours completed" column (sum of this ×
  // every student's completed StudentCourseRecord for this offering, across a company). Optional
  // and unset on every course that existed before this field shipped — those simply don't
  // contribute to the total until an admin edits the course and fills it in, rather than the whole
  // feature needing a backfill.
  durationHours?: number;
  // Whether a student automatically gets a certificate (rendered from the company's
  // CertificateTemplateSettings) the moment they complete this course. Undefined/missing means
  // true — every course issued one unconditionally before this toggle existed, so an absent value
  // must preserve that behavior rather than silently stop issuing certificates on old courses.
  certificateEnabled?: boolean;
};

export type TrainingOfferingUpdate = {
  id: string;
  title: string;
  type: TrainingOfferingType;
  category: string;
  description: string;
  // Legacy/frozen (see TrainingOffering.completionDeadline) — optional because Course Studio and
  // the course quick-edit panel no longer edit it; omitted means "leave the current value alone."
  completionDeadline?: string;
  status: TrainingOffering['status'];
  thumbnailDataUrl: string | null;
  contentItems?: TrainingContentItem[];
  trainingProgrammeId?: string;
  durationHours?: number;
  certificateEnabled?: boolean;
};

export type StudentCourseRecord = {
  offeringId?: string;
  name: string;
  progress?: number;
  image: string;
  completed: boolean;
  completedAt?: string;
  description: string;
};

export type StudentProfileRecord = {
  name: string;
  email: string;
  idNumber: string;
  age: number;
  contactNumber: string;
  address: string;
  department: string;
  jobTitle: string;
  joined: string;
  learningStreak: string;
  profileImageDataUrl: string | null;
  profileImageUrl: string | null;
  passwordUpdatedAt: string;
};

export type StudentMentorshipProfileRecord = {
  menteeName: string;
  menteeSurname: string;
  menteeJobTitle: string;
  menteeQualification: string;
  menteeExperience: string;
  mentorName: string;
  mentorSurname: string;
  mentorJobTitle: string;
  mentorQualification: string;
  mentorExperience: string;
};

export type StudentMentorshipObjectiveEntryRecord = {
  title: string;
  date: string;
  achievementDate: string;
};

export type StudentMentorshipObjectivesRecord = {
  mentorshipGoals: StudentMentorshipObjectiveEntryRecord[];
  objectives: StudentMentorshipObjectiveEntryRecord[];
};

export type StudentMentorshipProgressEntryRecord = {
  objectiveAchieved: string;
  dateAchieved: string;
};

export type StudentMentorshipProgressReportRecord = {
  dateOfMeeting: string;
  objectivesAchieved: StudentMentorshipProgressEntryRecord[];
  mentorComments: string;
};

export type StudentBadgeStateRecord = {
  earnedBadgeIds: string[];
};

export type StudentCertificateStatusRecord = 'Active' | 'Expired' | 'Pending Renewal';

export type StudentCertificateLicenceRecord = {
  id: string;
  certificationName: string;
  completionDate: string;
  expiryDate: string;
  fileName: string;
  fileDataUrl: string;
  fileUrl?: string | null;
  source?: 'manual' | 'course-completion';
  status: StudentCertificateStatusRecord;
  renewalRequired: 'Yes' | 'No';
  reminderNotification: 'Yes' | 'No';
  reminderDaysBeforeExpiry: number;
};

// A server-issued, tamper-evident PDF — deliberately NOT part of certificatesAndLicences above.
// That array rides through the fully client-writable PUT /api/students/:studentId/snapshot route
// (studentCertificateLicenceSchema accepts whatever status/fileUrl/dates the client sends, with no
// server-side derivation at all), so a direct API call could otherwise insert a fake "certificate"
// record indistinguishable from a real one. issuedCertificates is written exclusively by
// LmsRepository.addIssuedCertificate (server-verified course completion → server-rendered PDF with
// a unique serial number + QR code → recorded here) and is intentionally absent from
// StudentSnapshotUpdate, so the generic snapshot-save schema never accepts it from a client at all
// — see that type's own comment.
export type IssuedCertificateRecord = {
  id: string;
  serialNumber: string;
  offeringId: string;
  courseName: string;
  studentName: string;
  completionDate: string;
  issuedAt: string;
  fileUrl: string;
};

export type IssueCourseCompletionCertificateInput = {
  offeringId: string;
};

// What GET /api/certificates/verify/:serialNumber returns — the one PUBLIC, unauthenticated way
// to confirm a certificate is real. Deliberately minimal: just enough for a third party (an
// employer, an auditor) to compare against what's printed on the PDF they were handed, not a full
// certificate/student record.
export type CertificateVerificationResult =
  | {
      valid: true;
      serialNumber: string;
      studentName: string;
      courseName: string;
      companyName: string;
      completionDate: string;
      issuedAt: string;
    }
  | { valid: false };

export type StudentNotificationPreferencesRecord = {
  emailUpdates: boolean;
  smsAlerts: boolean;
  assignmentReminders: boolean;
  messageNotifications: boolean;
  certificateMilestones: boolean;
};

export type StudentPrivacySettingsRecord = {
  tutorProfileVisibility: boolean;
  classmateProfileVisibility: boolean;
  showEmailAddress: boolean;
  showContactNumber: boolean;
};

export type StudentSettingsRecord = {
  notificationPreferences: StudentNotificationPreferencesRecord;
  privacySettings: StudentPrivacySettingsRecord;
  themePreference: LmsBrandThemeId | null;
  // Library topics the student has opted into (free text matched against catalog items'
  // classification/subject field — see the student Library page's own interest picker and
  // scoreLibraryItemRelevance client-side). Powers "Recommended for you" and boosts matching
  // results in search; never shown to anyone but the student themselves. Same scoped-write-path
  // reasoning as themePreference above (updateStudentLibraryInterests) — a slow/delayed general
  // snapshot save must not revert an interest change made moments later.
  libraryInterests: string[];
};

export type StudentNotificationRecord = {
  id: string;
  badge: string;
  title: string;
  body: string;
  dateLabel: string;
  // ISO timestamp of when this notification was actually created — lets the client render a
  // live, ever-updating "X hours/days ago" label (see relativeTimeLabel in
  // student-dashboard.component.ts) instead of the frozen dateLabel string, which was always set
  // to a hardcoded 'Just now' at creation time and never changed afterward. Optional only for
  // notifications persisted before this field existed.
  createdAt?: string;
  unread: boolean;
};

export type StudentMessageReplyRecord = {
  id: string;
  sender: string;
  body: string;
  time: string;
  authorType: 'student' | 'contact';
  deliveryState?: 'Sent' | 'Delivered';
};

export type StudentMessageRecord = {
  id: string;
  sender: string;
  subject: string;
  preview: string;
  body: string;
  time: string;
  unread: boolean;
  replies: StudentMessageReplyRecord[];
};

export type ManagerMessageReplyRecord = {
  id: string;
  sender: string;
  body: string;
  time: string;
  authorType: 'manager' | 'contact';
  deliveryState?: 'Sent' | 'Delivered';
};

export type ManagerMessageRecord = {
  id: string;
  sender: string;
  subject: string;
  preview: string;
  body: string;
  time: string;
  unread: boolean;
  replies: ManagerMessageReplyRecord[];
};

export type SystemTrainingManagerRecord = {
  id: string;
  name: string;
  role: string;
  team: string;
  email: string;
};

export type TrainingManagerInput = Omit<SystemTrainingManagerRecord, 'id'>;

// Minimal, name/email-only directory of this company's admin users — assembled server-side
// (see buildAdministratorDirectory in repository.ts) from bare authAccounts with role
// 'administrator' unioned with isAdmin===true student records, the same union
// isAdministratorAccount() already checks for authorization. Exposed via bootstrap so a student
// can pick a specific admin to review their assignment submission (see
// AssignmentSubmissionRecord.assignedReviewerId below) — never carries password/hash fields.
export type AdministratorDirectoryEntry = {
  id: string;
  name: string;
  email: string;
};

// Admin-configurable required sign-off counts for the two multi-approver chains below. Defaulting
// both to 1 reproduces today's single-approver, immediately-final behavior exactly — see
// ApprovalChainStepRecord/KpiApprovalRecord and the chain fields on ExternalTrainingRequestRecord.
export type ApprovalWorkflowSettingsRecord = {
  kpiApproversRequired: number;
  trainingApproversRequired: number;
};

export type ApprovalWorkflowSettingsUpdateInput = ApprovalWorkflowSettingsRecord;

// One completed step in either approval chain below. approverEmail is what a reject's "reset back
// to the first approver" actually restores onto the chain's current-approver-email field — without
// it, that reset would have no way to recover the first approver's email once later steps had
// overwritten it.
export type ApprovalChainStepRecord = {
  approverId: string;
  approverName: string;
  approverEmail: string;
  decidedAt: string;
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
  status: SubmissionReviewStatus;
  reviewerName: string | null;
  reviewerFeedback: string;
  reviewedAt: string | null;
  // Multi-approver chain (see ApprovalWorkflowSettingsRecord.trainingApproversRequired). Optional
  // so a record created before this feature shipped (or while the setting is at its default of 1)
  // is indistinguishable from today's single-approver behavior — approvingManagerId/Name/Email
  // above still always means "the current, first, or only approver" either way.
  approvalHistory?: ApprovalChainStepRecord[];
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
  status: SubmissionReviewStatus;
  feedback?: string;
  // Required only when this approval isn't the chain's final step (approvalHistory.length + 1 <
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

export type EnrollmentStudentRecord = {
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
  status: 'Completed' | 'In Progress' | 'Not Yet Started';
  assignedOfferingIds: string[];
  // Per-student, per-course deadline set at assignment time (see setStudentOfferingAssignment) —
  // replaces relying on TrainingOffering.completionDeadline, which is shared by every student
  // assigned to that course and can't hold different deadlines for different assignment runs. An
  // offering assigned before this field existed has no entry here yet; resolveStudentAssignmentFields
  // falls back to the offering's own (now legacy) completionDeadline in that case.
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

export type StudentIdpStatusRecord = 'Not Started' | 'In Progress' | 'Completed' | 'On Hold';

export type StudentIdpEntryRecord = {
  developmentNeed: string;
  plannedAction: string;
  supportRequired: string;
  dateCaptured: string;
  targetDate: string;
  status: StudentIdpStatusRecord;
};

// One IDP table per opened year — mirrors StudentKpiYearRecord below. Unlike KPI rows, IDP entries
// have no stable id and never need one: opening a new year always starts blank (no carry-forward),
// so every write to the current year's table is a full, unconditional replace of that year's array.
export type StudentIdpYearRecord = {
  year: number;
  entries: StudentIdpEntryRecord[];
};

export type StudentKpiScoreRecord = 1 | 2 | 3 | 4 | 5;

export type StudentKpiEntryRecord = {
  id: string;
  // Visible table columns (Key Result Area / Key Performance Indicator / Weight of KPI / Target /
  // Actual / Final Rating / Comments):
  keyResultArea: string;
  kpi: string;
  weight: number;
  target: string;
  actual: string;
  comments: string;
  // The single editable rating going forward — displayed as "Final Rating". Manager Scoring and
  // Employee Scoring are no longer separately editable (the employee self-scoring step was
  // removed), but both fields — and measure/dateOfReview — are kept and preserved on every write
  // rather than deleted, so historical data already recorded under the old three-way scoring
  // model stays intact and readable even though nothing writes new values into them any more.
  overallScoring: StudentKpiScoreRecord | null;
  managerScoring: StudentKpiScoreRecord | null;
  employeeScoring: StudentKpiScoreRecord | null;
  measure: string;
  dateOfReview: string;
  // Performance Gap Analysis — only meaningful once overallScoring lands at 1 or 2. Written
  // through its own dedicated endpoint (see updateKpiGapAnalysis), the same way employeeScoring
  // is, so a manager's full-table save can't silently wipe it out.
  gapInitiative: string;
  gapComments: string;
  gapTargetDate: string;
};

export type StudentKpiEmployeeScoringUpdateInput = {
  entries: { id: string; employeeScoring: StudentKpiScoreRecord | null }[];
};

export type StudentKpiGapAnalysisUpdateInput = {
  entries: { id: string; gapInitiative: string; gapComments: string; gapTargetDate: string }[];
};

export type SuccessionReadinessRating = 'Ready Now' | 'Ready in 1-2 Years' | 'Ready in 3+ Years';
export type SuccessionNominationStatus = 'Draft' | 'Active' | 'Withdrawn';

// A role only ever exists because a manager flagged one of their own team's positions as
// critical — there's no separate role-naming/admin-assignment step, so title/department are
// snapshotted from the incumbent at flagging time rather than independently settable.
export type SuccessionRoleRecord = {
  id: string;
  title: string;
  department: string;
  // The flagging manager's own EnrollmentStudentRecord id — their team is every student whose
  // lineManagerId equals this.
  ownerManagerId: string;
  // Required: the team member whose position was flagged. Display-only to the L&D admin report;
  // never surfaced to the nominated successor (see StudentSuccessionStatus).
  incumbentStudentId: string;
  createdOn: string;
};

export type SuccessionRoleInput = {
  incumbentStudentId: string;
};

// Lets the flagging manager correct the role's basics after the fact — e.g. the incumbent's own
// jobTitle string snapshotted at flagging time isn't the name they'd want on the succession board,
// or the position needs to move to a different team member. Incumbent must still be a real member
// of the manager's own team, same as at creation.
export type SuccessionRoleUpdateInput = {
  title: string;
  department: string;
  incumbentStudentId: string;
};

// A flat, admin-owned directory — no ownership/relation to any other record (unlike
// SuccessionRoleRecord above). The existing free-text `provider` field on
// ExternalTrainingRequestRecord is a separate, pre-existing concept and deliberately not linked
// to this: that field is whatever a student/manager typed in at request time, this is an
// administrator-maintained compliance list.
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

// A second flat, admin-owned directory (same shape/reasoning as TrainingProviderRecord above),
// with two relational fields: providerIds is a real field here (one programme -> many providers).
// The reverse — "which courses belong to this programme" — is deliberately NOT a field on this
// record at all; it's always computed by filtering TrainingOffering.trainingProgrammeId, so it
// can never drift out of sync with the actual courses.
export type TrainingProgrammeRecord = {
  id: string;
  // Identity
  name: string;
  code: string;
  category: string;
  description: string;
  learningOutcomes: string;
  // Accreditation
  accredited: 'Yes' | 'No';
  accreditingBody: string;
  unitStandardOrQualificationId: string;
  nqfLevel: string;
  credits: number | null;
  cpdPoints: number | null;
  // Structure
  prerequisites: string;
  duration: string;
  assessmentMethod: string;
  providerIds: string[];
  // Status
  status: 'Active' | 'Draft' | 'Archived' | 'Under Review';
  versionRevisionDate: string;
  owner: string;
  createdOn: string;
};

export type TrainingProgrammeInput = Omit<TrainingProgrammeRecord, 'id' | 'createdOn'>;

// Library Management: a separate add-on module (see requireLibraryManagement in server.ts and
// CompanyRecord.libraryManagement below), not one of the plan-gated features in plan-features.ts.
// A flat, admin-owned catalog spanning three resource types — same shape/reasoning as
// TrainingProviderRecord above, widened from the original books-only catalog to support the
// student-facing search & discovery screen (see getBootstrap's own comment on libraryResources).
export type LibraryResourceType = 'book' | 'electronic-resource' | 'research-material';

// totalCopies/link are mutually exclusive by type, not a discriminated union — kept as plain
// nullable fields (same flat-shape convention as TrainingProgrammeRecord.credits above) since
// every other field in this codebase's record types works the same way. A 'book' uses
// totalCopies and checks in/out via LibraryCheckoutRecord below; an 'electronic-resource' or
// 'research-material' uses link instead — always open to everyone, nothing to check out.
export type LibraryResourceRecord = {
  id: string;
  type: LibraryResourceType;
  title: string;
  author: string;
  // Free text (e.g. "English", "isiZulu", "Afrikaans") rather than a fixed enum — a catalog can
  // hold whatever languages its resources actually come in. The student search screen's language
  // filter is built from whatever distinct values are present, not a hardcoded list.
  language: string;
  totalCopies: number | null;
  link: string | null;
  // A LibraryBranchRecord id — which branch this item is shelved at, only ever meaningful for a
  // 'book' (electronic-resource/research-material have no physical location, same reasoning as
  // totalCopies above; see normalizeLibraryResourceFields). The student catalog search shows this
  // alongside the available-copies count so they know where to find it once it's checked out to
  // them. This is the resource-level default/fallback branch: the separate, optional per-copy
  // LibraryItemCopyRecord.location is the more precise source once individual copies are tracked
  // (see that field's own comment) — this one stays the sole source of truth until then, and is
  // always present the moment a resource is added.
  location: string;
  // One of the fixed LIBRARY_GENRES (e.g. "Romance", "Science Fiction") the admin picks when
  // cataloguing this resource — drives the student's interest picker and "suggest a book for me"
  // (see libraryInterestOptions/recommendedLibraryResources client-side). Required for every type,
  // unlike location above. Distinct from classification below: that's a bibliographic code/subject
  // heading (e.g. a Dewey number), not a reader-facing genre a student would recognise or pick.
  genre: string;
  // Cataloguing fields below — a simplified bibliographic set (ISBN/ISSN, publisher, publication
  // year, edition, classification/subject) inspired by standard library description, not a full
  // MARC21 implementation. All free text/optional: a research paper or internal resource may
  // genuinely have none of these. isbn doubles as ISSN for a periodical — one field, since the
  // two are never both relevant to the same item.
  isbn: string;
  publisher: string;
  publicationYear: number | null;
  edition: string;
  classification: string;
  // The value a barcode scanner reads for this item (see library-barcode-scanner.component.ts on
  // the client) — used only to look an existing record up quickly, entirely client-side against
  // the catalog already in bootstrap; there's no dedicated lookup route. Unique per company when
  // non-empty (see createLibraryResource/updateLibraryResource's own comment) — a duplicate would
  // make a scan ambiguous. Empty string if this item has no barcode assigned.
  barcode: string;
  // RDA's three "3M" elements (content/media/carrier type) — free text rather than a server-side
  // enum since the fixed RDA term lists the client offers (see RDA_CONTENT_TYPES etc. in
  // library-cataloguing.util.ts) can grow without a server deploy; all optional/blank, same as
  // isbn/publisher/edition above — a research paper or internal resource may have none of these.
  contentType: string;
  mediaType: string;
  carrierType: string;
  // Authority control: subjectHeadingIds links to LibraryAuthorityRecord entries of type
  // 'subject' below (e.g. an imported Library of Congress Subject Heading, or a locally-coined
  // one) rather than storing the heading text directly on the resource — renaming/merging an
  // authority record this way updates every resource that cites it instead of leaving stale,
  // inconsistent text copies scattered across the catalog, which is the actual point of
  // "authority control" in library cataloguing. authorAuthorityId is the equivalent optional link
  // for the author field above; author itself stays a free-text display string either way (not
  // every item is worth the cataloguing effort of a full authority record), this just lets one be
  // attached when it is. Both default empty/null — entirely optional, same as genre/classification.
  subjectHeadingIds: string[];
  authorAuthorityId: string | null;
  createdOn: string;
};

export type LibraryResourceInput = Omit<LibraryResourceRecord, 'id' | 'createdOn'>;

// Authority control for the library catalog: a small, locally-owned register of "preferred
// headings" for authors and subjects, each with its recognised variant/alternate forms — the
// actual mechanism behind "authority control" in cataloguing (one canonical record every
// resource links to, rather than free-text names/subjects that drift into near-duplicates like
// "Mandela, Nelson" vs "Nelson Mandela" vs "N. Mandela" across different catalogue entries).
// source/sourceUri record where a heading came from: 'local' for one an admin coined themselves,
// or 'lcsh'/'lcnaf' when it was imported from the real Library of Congress Linked Data Service
// (id.loc.gov) — sourceUri is that heading's permanent LC URI in that case, null for a local one.
// headingType only applies to type === 'subject', mirroring LCSH's own distinction between a
// topical heading, a named entity used as a subject, a geographic heading, and a genre/form
// heading — left blank for an author record (always a personal/corporate name) or a local subject
// an admin didn't bother to classify.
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

// Digital repository: digitised material (scanned books, archives, PDFs, ...) actually stored in
// Firebase Storage and referenced here — unlike LibraryResourceRecord.link above, which only ever
// points at something hosted elsewhere. fileUrl/filePath come from the same chunked upload flow
// every other large file in this app goes through (see /api/storage/upload-file and
// uploadFileChunked client-side); filePath is kept for traceability only — deleting an item here
// never deletes the underlying Storage object, same convention as removeCompanyDocument in
// platform-repository.ts (metadata only, file left in place). Visible to every role the same way
// libraryResources is (see LmsBootstrapResponse's own comment) — added by an admin, read-only for
// everyone else, no separate publish/draft step.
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

// A library-wide broadcast banner (not a per-student StudentNotificationRecord) — an admin posts a
// short note (e.g. "Library closed for stock take on the 14th") and every student sees it on their
// Dashboard until the admin deletes it. No read/unread or expiry state, same "admin adds it, admin
// removes it when it's no longer relevant" convention as libraryResources/libraryDigitalRepositoryItems.
// linkUrl and the attachment* fields are both optional (empty string when unused) and independent of
// each other — a notice can carry neither, either, or both. The attachment reuses the same chunked
// upload flow as LibraryDigitalRepositoryItemRecord above rather than its own repository entry, since
// it's just one file tied to one notice, not something meant to be browsed as its own catalog.
export type LibraryAnnouncementRecord = {
  id: string;
  title: string;
  message: string;
  linkUrl: string;
  attachmentFileName: string;
  attachmentFileUrl: string;
  attachmentFilePath: string;
  attachmentFileType: string;
  createdOn: string;
};

export type LibraryAnnouncementInput = Omit<LibraryAnnouncementRecord, 'id' | 'createdOn'>;

// A library-authored calendar entry (e.g. "Author talk", "Library closed") merged into every
// student's own calendar (see StudentCalendarEvent's 'library' kind) alongside their course/
// assignment events and the built-in South African public holidays — same flat, admin-owned,
// everyone-sees-the-same-list convention as LibraryAnnouncementRecord above. date is a bare
// "YYYY-MM-DD" (no time component), same convention as LibraryCheckoutRecord.dueDate.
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

// The chat widget's "pass complex queries to a person" escalation — its own collection rather
// than riding on StudentMessageRecord/ManagerMessageRecord, since those go through
// student-messages (see plan-features.ts), a feature excluded for the Library plan itself (the
// one plan this widget actually lives on). Gated purely on requireLibraryManagement instead, so
// it works regardless of whether the company's plan also has Messages enabled. studentId is a
// real EnrollmentStudentRecord id (not the loose sender-name matching StudentMessageRecord uses),
// resolved server-side from the caller's own session — a ticket is always "by the caller, for the
// caller", never created by staff on a student's behalf.
export type LibraryHelpTicketRecord = {
  id: string;
  studentId: string;
  studentName: string;
  subject: string;
  preview: string;
  body: string;
  time: string;
  // Needs staff attention — true when first created, and again whenever the student sends a
  // further message; false once a staff member replies or marks it resolved.
  unread: boolean;
  status: 'open' | 'resolved';
  replies: LibraryHelpReplyRecord[];
};

export type LibraryHelpTicketInput = {
  subject: string;
  body: string;
};

export type LibraryCheckoutStatus = 'checked-out' | 'returned';

// One copy of one book, out to one learner. Only ever created against a 'book'-type resource —
// electronic resources/research material have nothing to check out.
export type LibraryCheckoutRecord = {
  id: string;
  bookId: string;
  studentId: string;
  status: LibraryCheckoutStatus;
  // The LibraryBranchRecord id the book physically left from — required, since the admin always
  // hands a physical copy over at one specific branch counter. Not tied to a specific
  // LibraryItemCopyRecord (same "a checkout isn't tied to one specific copy" simplification as
  // availableCopies), so this doesn't move any copy's own `location` the way completing a branch
  // transfer does — it's a circulation record of where the loan happened, nothing more.
  branchId: string;
  checkedOutAt: string;
  returnedAt: string | null;
  // The branch the book was physically handed back to — defaults to `branchId` when returned, but
  // can differ (a patron can return at a more convenient branch than the one they borrowed from).
  // null until returned.
  returnedBranchId: string | null;
  // Bare "YYYY-MM-DD" (no time component, same convention as SubscriptionRecord.startDate/
  // endDate) — the admin picks the loan period when checking a book out (see
  // libraryCheckoutInputSchema). "Overdue" is never stored; it's always derived by comparing
  // this to today, same reasoning as availableCopies never being stored.
  dueDate: string;
  // Circulation and user services' fines: deliberately manual (see the Library Management
  // System design decision) — the admin enters/waives an amount themselves; nothing here is
  // calculated automatically from how overdue the item is.
  fineAmount: number;
  fineStatus: LibraryFineStatus;
};

export type LibraryFineStatus = 'none' | 'owed' | 'waived' | 'paid';

export type LibraryHoldStatus = 'pending' | 'fulfilled' | 'cancelled';

// Circulation and user services' "holds" (= "bookings" in the feature request — same concept,
// one name): admin-only, same as checkouts — there's no student-facing request action (see the
// Library Management System design decision). The admin reserves a 'book'-type resource for a
// specific student, then later either fulfils it (converts it into a LibraryCheckoutRecord,
// linked via checkoutId) or cancels it.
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

export type LibraryBranchLoanStatus = 'requested' | 'approved' | 'declined' | 'sent' | 'returned' | 'closed' | 'cancelled';

// A branch-to-branch loan: one branch borrows a book from another branch's stock on behalf of
// one of its own students, when a title isn't available where that student actually is. This
// always stays within one company (see LibraryBranchRecord's own comment — a real separate
// organisation's library isn't a concept this app models), so it lives as a plain array in this
// company's own LmsDataStore, same as every other Library record. It still keeps a full
// request -> approve/decline -> sent -> returned -> closed lifecycle rather than collapsing to
// Branch Transfer's simpler no-approval shape: the lending branch still gets an explicit
// checkpoint before giving up one of its own copies, and the request is tied to a specific
// student, which Branch Transfer's pure stock-relocation never is. title/author/language are
// denormalized onto the record at request time, same reasoning as LibraryCheckoutRecord's own
// denormalized fields, so displaying it never needs a second lookup.
export type LibraryBranchLoanRequestRecord = {
  id: string;
  status: LibraryBranchLoanStatus;
  borrowingBranchId: string;
  // The student the borrowing branch intends to lend this to once it arrives.
  borrowingStudentId: string;
  lendingBranchId: string;
  resourceId: string;
  title: string;
  author: string;
  language: string;
  requestedAt: string;
  // Set when the lending branch approves or declines (whichever happens).
  decidedAt: string | null;
  sentAt: string | null;
  returnedAt: string | null;
  closedAt: string | null;
  cancelledAt: string | null;
  notes: string;
};

// Acquisitions: an ordinary, entirely single-company set of flat directories — same shape/
// reasoning as Training Providers/Programmes above, none of the student-privacy complexity
// circulation or Branch Loans have. Purely financial/procurement records; no student is ever
// referenced by any of these.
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

// "Spent" against a budget is never stored here — it's always derived by summing the
// LibraryOrderRecord/LibrarySubscriptionRecord entries that reference this budget's id (see
// computeLibraryBudgetSpend in repository.ts), same "never store what's derivable" convention as
// a book's available copies.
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
  // Optional — an order doesn't have to be drawn against a tracked budget.
  budgetId: string | null;
  // Optional — acquisitions happens before cataloguing, so a brand-new title an order was placed
  // for often doesn't exist as a LibraryResourceRecord yet. When it does (or once the admin has
  // catalogued it), linking it here is what lets receiveLibraryOrder (repository.ts) add the
  // received quantity to that resource's totalCopies and create tracked copies for it at a chosen
  // branch, instead of receipt being a purely financial/procurement event with no catalog effect.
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

// A recurring cost (a journal/database subscription), tracked separately from one-time
// LibraryOrderRecords since it renews rather than completing.
export type LibrarySubscriptionRecord = {
  id: string;
  title: string;
  supplierId: string | null;
  budgetId: string | null;
  cost: number;
  // Free text (e.g. "Annual", "Monthly") rather than a fixed enum — real subscription terms vary
  // too much to usefully constrain, same reasoning as LibraryResourceRecord.language.
  renewalPeriod: string;
  startDate: string;
  renewalDate: string;
  status: LibrarySubscriptionStatus;
  notes: string;
  createdOn: string;
};

export type LibrarySubscriptionInput = Omit<LibrarySubscriptionRecord, 'id' | 'createdOn'>;

export type LegalDepositStatus = 'pending' | 'received' | 'waived';

// Legal deposit: in many jurisdictions, publishers are legally required to submit a copy of
// each publication to designated deposit libraries for preservation/archival purposes. This
// records that obligation per publication and tracks whether it's been fulfilled.
// publisherName is free text, independent of LibrarySupplierRecord (Acquisitions) — same
// reasoning as LibraryResourceRecord.publisher: a legal-deposit publisher isn't necessarily a
// registered supplier. linkedResourceId optionally points at the catalog entry once the
// deposited copy has actually been catalogued — nullable and only validated when set, same
// convention as LibraryOrderRecord.budgetId. receivedOn is never part of the input; it's
// auto-set/cleared from status, same convention as LibraryOrderRecord.receivedOn. "Overdue" is
// never stored — always derived by comparing dueDate to today for a still-'pending' record,
// same reasoning as LibraryCheckoutRecord.dueDate.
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

// Serials: a journal/magazine title tracked for ongoing check-in. publisherName is free text,
// same reasoning as LegalDepositRecord.publisherName above — independent of
// LibrarySupplierRecord. frequency is free text (e.g. "Weekly", "Monthly", "Quarterly") — same
// reasoning as LibrarySubscriptionRecord.renewalPeriod: real publication schedules vary too much
// to usefully constrain.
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

// One expected issue of one serial — its own flat, foreign-keyed record (serialId), same
// convention as LibraryOrderRecord/LibrarySubscriptionRecord referencing supplierId/budgetId,
// rather than an ever-growing array nested inside LibrarySerialRecord (a weekly title run over
// years would make that array unbounded). issueLabel is free text (e.g. "Vol. 12 No. 3",
// "January 2026") since numbering conventions vary by publication. "Missing" is never stored —
// always derived by comparing expectedDate to today for an issue not yet 'received' (see
// isSerialIssueMissing client-side), same reasoning as LibraryCheckoutRecord.dueDate/
// LegalDepositRecord.dueDate above. 'claimed' records that the library has already written to
// the publisher chasing this issue — it's still treated as missing until it's actually received.
// receivedDate is never part of the input; it's auto-set/cleared from status, same convention as
// LibraryOrderRecord.receivedOn.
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

// A physical branch of this one company's library — e.g. a municipal library system's separate
// buildings across a city. Deliberately NOT a separate company/tenant: branches of the same
// library share one catalog, one patron roster and one admin login, same reasoning as any other
// flat, ownerless Library registry (see LibraryAuthorityRecord's own comment on why a resource
// links to a record here rather than storing a name/city string directly — this supersedes the
// earlier fixed LIBRARY_LOCATIONS city list for exactly that reason: a free city name couldn't
// tell two branches in the same city apart, and typos fragmented the location report). Lending
// between branches is always an internal matter — see LibraryBranchLoanRequestRecord — this app
// has no concept of borrowing from a genuinely separate organisation's library.
export type LibraryBranchRecord = {
  id: string;
  name: string;
  address: string;
  createdOn: string;
};

export type LibraryBranchInput = Omit<LibraryBranchRecord, 'id' | 'createdOn'>;

export type LibraryItemCopyCondition = 'good' | 'damaged' | 'lost' | 'disposed';

// One specific physical copy of a 'book'-type catalog resource — tracks where that particular
// copy is shelved and its physical condition. This is optional, supplementary metadata: a
// resource's existing totalCopies stays the authoritative count it always was (see
// LibraryResourceRecord's own comment), and nothing requires a copy row to exist for every unit
// counted there — an admin can register as many or as few individual copies as they want to
// track more precisely. A copy marked 'damaged'/'lost'/'disposed' stops counting toward
// computeLibraryAvailableCopies, on top of the existing checkout/branch-loan subtractions.
// Checkouts still work exactly as before, purely by count against the resource — this never ties
// a checkout to one specific copy. copyNumber is a simple admin-assigned label (e.g. "1", "A",
// an accession number) — free text, since real numbering schemes vary. Never deleted on disposal
// by convention (the admin can still delete it manually); kept with condition:'disposed' for an
// audit trail is the recommended path, same reasoning as a 'returned' checkout or a 'waived'
// legal deposit never being removed automatically. location is a LibraryBranchRecord id (empty
// string when this copy hasn't been assigned to a branch yet) — see LibraryBranchRecord's own
// comment; kept under the name `location` rather than renamed to `branchId` so existing stored
// copies don't need a migration, just a different id format going forward.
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

export type LibraryBranchTransferStatus = 'requested' | 'completed' | 'cancelled';

// An internal move of one specific tracked copy from one branch to another — e.g. a patron asks
// for a title at a branch that's out of copies, or an admin is just rebalancing stock. Unlike
// Branch Loans (LibraryBranchLoanRequestRecord — a specific student, a negotiated approve/decline
// checkpoint), this is pure stock relocation with no borrower attached, so there's no approval
// step — 'requested' just means "the copy is physically on its way and hasn't been confirmed
// received yet". Scoped to tracked
// copies only (LibraryItemCopyRecord): a resource with no individually tracked copies has no one
// copy to move — its own single `location` field can just be edited directly instead. Completing
// a transfer is what actually updates the copy's own `location` to toBranchId (see
// completeLibraryBranchTransfer) — the transfer record itself is kept afterward as a history of
// the move, same "never delete, keep for the record" convention as a 'returned' checkout.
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

export type LibraryStockTakeStatus = 'in-progress' | 'completed';

// A stock take is a dated inventory audit across every currently-active (non-disposed) copy in
// the catalog at the moment it's started — a full-collection snapshot, not a partial one, to
// keep this a straightforward "when was everything last verified" record rather than needing its
// own scoping/filter concept. Each copy captured becomes a LibraryStockTakeEntryRecord below,
// defaulting to 'pending' until the admin physically checks it off. Completing a stock take is
// blocked while any entry is still 'pending' (see completeLibraryStockTake) — an incomplete walk
// of the shelves should never silently get treated as "everything not yet checked is lost".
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

// One copy's result within one stock take. Marking an entry 'not-found' cascades to set the
// underlying copy's condition to 'lost' (unless it's already 'disposed' — a stock take never
// walks that back); marking it 'found' reverts a copy's condition from 'lost' back to 'good' (but
// never un-marks 'damaged' — being found again doesn't fix physical damage). This is the one
// deliberate automation in an otherwise manual-entry feature, since surfacing lost items is the
// actual point of doing a stock take at all.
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
  status: StudentIdpStatusRecord;
  targetDate?: string;
};

export type SuccessionCompetencyGap = {
  id: string;
  competency: string;
  notes?: string;
  developmentActions: SuccessionDevelopmentAction[];
};

// Owned by the nomination itself rather than the existing KPI gap-analysis / IDP entries — those
// have no stable id/linkage to hang a per-gap development plan off today, and this keeps the
// succession feature self-contained instead of retrofitting the actively-used KPI/IDP system.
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

export type SuccessorNominationStatusUpdateInput = {
  status: SuccessionNominationStatus;
};

// What the nominated learner is allowed to see about their own earmarking — role title and their
// own readiness/development plan only, never who nominated them or the role's incumbent.
export type StudentSuccessionStatus = {
  roleTitle: string;
  readinessRating: SuccessionReadinessRating;
  competencyGaps: SuccessionCompetencyGap[];
};

// A sign-off on an entire KPI table for one review year (see
// ApprovalWorkflowSettingsRecord.kpiApproversRequired) — scoped to the whole table, not a single
// row, the same unit the Overall Performance Rating already treats as one thing. currentApproverId
// is the approver-pool entry (see resolveApprovingManagers/buildTrainingManagers);
// currentApproverEmail is what authorization actually checks against, since every identity check in
// this codebase resolves by email (AuthenticatedIdentity has no field that could match a pool id).
export type KpiApprovalStatus = 'Pending Approval' | 'Approved' | 'Needs Revision';

export type KpiApprovalRecord = {
  status: KpiApprovalStatus;
  approvalHistory: ApprovalChainStepRecord[];
  currentApproverId: string;
  currentApproverName: string;
  currentApproverEmail: string;
  approvalsRequired: number;
};

// One KPI table per opened year. Only the org-wide current year (LmsDataStore.currentKpiYear) is
// ever editable; every other year in this array is a closed, read-only historical record — see
// openKpiYear in repository.ts, which is the only thing that ever adds a new entry here.
export type StudentKpiYearRecord = {
  year: number;
  entries: StudentKpiEntryRecord[];
  // Absent whenever kpiApproversRequired is 1 (the default) — a table with no approval object
  // behaves exactly as it did before this feature existed.
  approval?: KpiApprovalRecord;
};

export type OpenKpiYearInput = {
  year: number;
};

export type SubmitKpiTableForApprovalInput = {
  nextApproverId: string;
};

export type KpiApprovalDecisionInput = {
  decision: 'Approved' | 'Needs Revision';
  // Required only when approving a non-final step — same rule as
  // ExternalTrainingRequestReviewInput.nextApproverId.
  nextApproverId?: string;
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

export type StudentRecord = EnrollmentStudentRecord & {
  profile: StudentProfileRecord;
  badgeState: StudentBadgeStateRecord;
  certificatesAndLicences?: StudentCertificateLicenceRecord[];
  issuedCertificates?: IssuedCertificateRecord[];
  settings: StudentSettingsRecord;
  mentorshipProfile: StudentMentorshipProfileRecord;
  mentorshipObjectives: StudentMentorshipObjectivesRecord;
  mentorshipProgressReport: StudentMentorshipProgressReportRecord;
  courses: StudentCourseRecord[];
  notifications: StudentNotificationRecord[];
  messages: StudentMessageRecord[];
  notifiedOfferingIds: string[];
  assessmentAttempts?: Record<string, StudentAssessmentAttemptRecord>;
  // Legacy: one flat, un-yeared IDP table. Migrated into idpYears on first read once the year
  // feature is live (see normalizeStudentIdpYears in repository.ts) — never written again after
  // that.
  idpEntries?: StudentIdpEntryRecord[];
  idpYears?: StudentIdpYearRecord[];
  kpiYears?: StudentKpiYearRecord[];
};

// One shared certificate design per company (Course Studio > Certificate Template), used by
// every course with certificateEnabled on TrainingOffering. Every field has a default that
// reproduces the certificate's original fixed design exactly — see certificate-template.ts.
export type CertificateTemplateSettings = {
  titleText: string;
  accentColor: string;
  backgroundColor: string;
  textColor: string;
  // The small eyebrow line above the title — defaults to 'SKILLSCONNECT' but is editable so a
  // company can put its own name there instead.
  brandText: string;
  // Both optional/blank — the rendered certificate omits the whole signature block when
  // signatoryName is blank, rather than drawing an empty line.
  signatoryName: string;
  signatoryTitle: string;
};

export type CertificateTemplateUpdateInput = CertificateTemplateSettings;

export type BrandingSettingsRecord = {
  themeId: 'ocean' | 'forest' | 'sunrise' | 'purple' | 'black' | 'grey';
  companyLogoDataUrl: string | null;
  // A public Storage URL (never embedded base64 — see the upload route this is populated from)
  // shown as the login page's full-page background image when set, in place of the gradient
  // built from themeId's colors.
  backgroundImageUrl: string | null;
};

export type HrIntegrationSyncSummary = {
  added: number;
  updated: number;
  skipped: number;
  issues: string[];
  syncedAt: string;
};

// Stored server-side, including the real authHeaderValue — never returned to the browser as-is.
// See HrIntegrationConfigResponse below for the shape any GET actually sends back.
export type HrIntegrationConfigRecord = {
  enabled: boolean;
  baseUrl: string;
  authHeaderName: string;
  authHeaderValue: string;
  lastSyncSummary: HrIntegrationSyncSummary | null;
};

// What GET /api/admin/hr-integration actually returns: authHeaderValue is redacted to a boolean
// (hasCredential) so the configured API key/token is never round-tripped to the browser.
export type HrIntegrationConfigResponse = {
  enabled: boolean;
  baseUrl: string;
  authHeaderName: string;
  hasCredential: boolean;
  lastSyncSummary: HrIntegrationSyncSummary | null;
};

// authHeaderValue is optional and, when blank/omitted, leaves the currently stored credential
// untouched — the same "blank input = keep existing secret" convention used for password fields
// elsewhere in this app, so re-saving the base URL doesn't force re-entering the API key.
export type HrIntegrationConfigUpdateInput = {
  enabled: boolean;
  baseUrl: string;
  authHeaderName: string;
  authHeaderValue?: string;
};

// The JSON shape this LMS expects an external HR system's endpoint to return (an array of these).
// Deliberately close to EnrollmentStudentInput/the CSV bulk-upload template fields so the same
// validation and roster-merge logic can be shared between both import paths.
export type HrIntegrationRosterRecord = {
  email: string;
  name: string;
  surname: string;
  department: string;
  group: string;
  dateEnrolled: string;
  deadlineDate: string;
  jobTitle?: string;
  idNumber?: string;
  ofoCode?: string;
  race?: string;
  gender?: string;
  municipality?: string;
  dateOfBirth?: string;
  nqfLevel?: string;
  disability?: 'Yes' | 'No';
  disabilityType?: string;
  activeStatus?: 'Active' | 'Inactive';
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
  status: SubmissionReviewStatus;
  reviewerName: string | null;
  reviewerFeedback: string;
  reviewedAt: string | null;
  // Optional: the specific admin the student chose to mark this submission (from
  // AdministratorDirectoryEntry above), resolved and trusted server-side only — see
  // buildAdministratorDirectory/POST /api/assignment-submissions in server.ts. Unset means
  // today's behavior: any administrator/training-manager may review it.
  assignedReviewerId?: string;
  assignedReviewerName?: string;
  assignedReviewerEmail?: string;
};

export type StudentAssessmentAttemptRecord = {
  attemptsUsed: number;
  passed: boolean;
  lastScorePercentage: number;
  lastScoreEarned: number;
  lastScorePossible: number;
  lastSubmittedAt: string;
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
  status: SubmissionReviewStatus;
  reviewerName: string | null;
  reviewerFeedback: string;
  reviewedAt: string | null;
};

export type SurveyAnswerRecord = {
  questionId: string;
  prompt: string;
  questionType: SurveyQuestionType;
  selectedOptions: string[];
  textResponse: string;
  ratingValue: number | null;
  // Snapshot of the question's scale at submission time (Rating only) — an admin editing the
  // scale later must not silently reinterpret an already-recorded rating against the new max.
  // Optional since records saved before this field existed won't have it.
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
  answers: SurveyAnswerRecord[];
  submittedAt: string;
};

export type AuthAccountRecord = {
  id: string;
  role: LoginRole;
  username: string;
  email: string;
  route: string;
  passwordHash: string;
  passwordSalt: string;
  linkedStudentId?: string | null;
  // Which company this account belongs to (companies/{companyId}, the same id this record's own
  // document already lives under as companies/{companyId}/authAccounts/{id}). Stored explicitly,
  // not just implied by the Firestore path, because login/resolve-roles/SSO run before any
  // companyId is known — they resolve it via a collection-group query on usernameLower/emailLower
  // across every company's authAccounts, then need it as an explicit JWT claim afterward (a JWT
  // can't carry Firestore path ancestry).
  companyId: string;
  usernameLower: string;
  emailLower: string;
  // Incremented on every successful authenticate()/authenticateSso() (see recordLogin in
  // repository.ts, called from /api/auth/login and the Microsoft SSO callback in server.ts) —
  // feeds the Super Admin Reporting tab's "number of logins" column (summed across a company's
  // accounts). Absent on any account that hasn't logged in since this field shipped.
  loginCount?: number;
  // TOTP multi-factor auth (RFC 6238) — see totp.ts and repository.ts's resolveRoles/
  // finalizeMfaLogin. mfaSecretEncrypted is set as soon as enrollment starts (AES-256-GCM, see
  // encryption.ts — never the raw base32 secret) but mfaEnabled only flips to true once the first
  // code is confirmed, so an abandoned enrollment never gates login.
  mfaEnabled?: boolean;
  mfaSecretEncrypted?: string | null;
  // sha256 hashes (see auth-utils.ts's hashBackupCode) — each one removed from this array the
  // first time it's used, so a leaked list can't be replayed.
  mfaBackupCodeHashes?: string[];
  mfaEnabledAt?: string | null;
};

export type PasswordResetTokenRecord = {
  id: string;
  accountId: string;
  tokenHash: string;
  expiresAt: string;
  createdAt: string;
  sentAt: string;
  consumedAt: string | null;
  // Same reasoning as AuthAccountRecord.companyId — password-reset validate/confirm only ever
  // receive a token, so the company has to be resolved via a collection-group query on tokenHash
  // before this record's own company-scoped repository can be constructed.
  companyId: string;
};

export type MfaStatusResponse = {
  enabled: boolean;
};

export type MfaEnrollmentStartResponse = {
  secretBase32: string;
  // A server-rendered PNG data URL (see server.ts's existing certificate-pdf.ts QRCode.toDataURL
  // usage) — the client never has to render a QR code itself.
  qrCodeDataUrl: string;
  issuer: string;
  accountLabel: string;
};

export type MfaEnrollmentConfirmResult =
  | { status: 'invalid-code' }
  // Shown exactly once — the server never returns these again after this response.
  | { status: 'confirmed'; backupCodes: string[] };

export type MfaDisableResult = 'invalid-code' | 'disabled';

// Audit trail — a deliberately bounded set of security-relevant events (auth, MFA, credential and
// access-control changes), not a general-purpose activity log of every CRUD action in the app.
// See repository.ts's recordAuditLog and server.ts's call sites for the exact event list.
export type AuditLogEntry = {
  id: string;
  action: string;
  actorEmail: string | null;
  actorRole: LoginRole | null;
  summary: string;
  entityType?: string | null;
  entityId?: string | null;
  createdAt: string;
};

export type AuditLogRecordInput = Omit<AuditLogEntry, 'id' | 'createdAt'>;

export type QuizSubmissionAnswerRecord = {
  questionId: string;
  prompt: string;
  questionType: string;
  responseText: string;
  selectedOption: string;
  matchingResponses: Array<{
    prompt: string;
    answer: string;
  }>;
};

export type QuizSubmissionRecord = {
  id: string;
  studentId: string;
  studentName: string;
  studentEmail: string;
  courseId: string;
  courseTitle: string;
  assessmentId: string;
  assessmentTitle: string;
  answers: QuizSubmissionAnswerRecord[];
  attemptsUsed: number;
  passed: boolean;
  scorePercentage: number;
  scoreEarned: number;
  scorePossible: number;
  submittedAt: string;
};

export type LmsDataStore = {
  offerings: TrainingOffering[];
  students: StudentRecord[];
  branding: BrandingSettingsRecord;
  trainingManagers: SystemTrainingManagerRecord[];
  managerMessages: ManagerMessageRecord[];
  mentorshipAssignments: MentorshipAssignmentRecord[];
  assignmentSubmissions: AssignmentSubmissionRecord[];
  mentorshipSubmissions: MentorshipSubmissionRecord[];
  quizSubmissions: QuizSubmissionRecord[];
  surveySubmissions: SurveySubmissionRecord[];
  externalTrainingRequests: ExternalTrainingRequestRecord[];
  authAccounts: AuthAccountRecord[];
  passwordResetTokens: PasswordResetTokenRecord[];
  successionRoles: SuccessionRoleRecord[];
  successorNominations: SuccessorNominationRecord[];
  trainingProviders: TrainingProviderRecord[];
  trainingProgrammes: TrainingProgrammeRecord[];
  libraryResources: LibraryResourceRecord[];
  libraryCheckouts: LibraryCheckoutRecord[];
  libraryHolds: LibraryHoldRecord[];
  librarySuppliers: LibrarySupplierRecord[];
  libraryBudgets: LibraryBudgetRecord[];
  libraryOrders: LibraryOrderRecord[];
  librarySubscriptions: LibrarySubscriptionRecord[];
  legalDeposits: LegalDepositRecord[];
  librarySerials: LibrarySerialRecord[];
  librarySerialIssues: LibrarySerialIssueRecord[];
  libraryItemCopies: LibraryItemCopyRecord[];
  libraryStockTakes: LibraryStockTakeRecord[];
  libraryStockTakeEntries: LibraryStockTakeEntryRecord[];
  libraryDigitalRepositoryItems: LibraryDigitalRepositoryItemRecord[];
  libraryAnnouncements: LibraryAnnouncementRecord[];
  libraryCalendarEvents: LibraryCalendarEventRecord[];
  libraryHelpTickets: LibraryHelpTicketRecord[];
  libraryAuthorities: LibraryAuthorityRecord[];
  libraryBranches: LibraryBranchRecord[];
  libraryBranchTransfers: LibraryBranchTransferRecord[];
  libraryBranchLoanRequests: LibraryBranchLoanRequestRecord[];
  auditLogs: AuditLogEntry[];
  updatedAt: string;
  // Org-wide KPI review cycle: currentKpiYear is the one year anyone can still edit; every year a
  // manager has ever opened (including the current one) is recorded in kpiYearsOpened so a year
  // selector can be built without scanning every student's kpiYears. Defaults are seeded in
  // default-data.ts; migrated in from legacy per-student kpiEntries in normalizeData if missing.
  currentKpiYear: number;
  kpiYearsOpened: number[];
  // Same shape as the KPI review cycle above, for IDPs — see StudentIdpYearRecord.
  currentIdpYear: number;
  idpYearsOpened: number[];
  hrIntegration: HrIntegrationConfigRecord;
  approvalWorkflowSettings: ApprovalWorkflowSettingsRecord;
  certificateTemplate: CertificateTemplateSettings;
};

export type LmsBootstrapResponse = {
  offerings: TrainingOffering[];
  branding: BrandingSettingsRecord;
  // Readable by every role (unlike hrIntegration) — a student session needs this to render its
  // own course-completion certificates; only an admin can change it (PUT /certificate-template).
  certificateTemplate: CertificateTemplateSettings;
  // Added by the /api/bootstrap route handler itself, not repository.getBootstrap() — the
  // repository has no concept of subscription/plan (see the multi-tenant retrofit's licensing
  // design). Optional since this type is also used server-side before that merge happens.
  plan?: SubscriptionPlan;
  // Same "added by the route handler, not the repository" reasoning as plan above — true exactly
  // when this company's plan is 'library' (see SubscriptionPlan's own comment).
  libraryManagementEnabled?: boolean;
  // Readable by every role (unlike libraryCheckouts below, which stays admin-only) — the catalog
  // backs the student-facing search & discovery screen, not just the admin's own management UI.
  libraryResources?: LibraryResourceRecord[];
  // resourceId -> copies still available right now (totalCopies minus active checkouts), for
  // every 'book'-type resource. Computed server-side in getBootstrap so every role can show
  // availability without ever seeing the raw LibraryCheckoutRecord list (which names the
  // borrowing student) — see libraryCheckouts' own admin-only comment below.
  libraryAvailableCopies?: Record<string, number>;
  // Digital repository: digitised material actually stored in Firebase Storage (not just a link
  // to something hosted elsewhere, unlike LibraryResourceRecord.link) — readable by every role,
  // same reasoning as libraryResources above. Added by an admin; no separate publish/draft step.
  libraryDigitalRepositoryItems?: LibraryDigitalRepositoryItemRecord[];
  // A library-wide broadcast banner — readable by every role, same as libraryResources above, so
  // every student's Dashboard can show it (see LibraryAnnouncementRecord's own comment).
  libraryAnnouncements?: LibraryAnnouncementRecord[];
  // Merged into every student's own calendar (see StudentCalendarEvent's 'library' kind
  // client-side) alongside course/assignment events and the built-in SA public holidays.
  libraryCalendarEvents?: LibraryCalendarEventRecord[];
  // Scoped per caller like successionRoles above — an admin/manager sees every student's
  // conversation (a shared help-desk queue, not line-management-restricted), a student sees only
  // their own (see getBootstrap).
  libraryHelpTickets?: LibraryHelpTicketRecord[];
  students: EnrollmentStudentRecord[];
  // Only the current year's entries — same "fetch a past year on demand" convention as
  // kpiEntriesByStudent below (GET /students/:studentId/idp-entries/:year).
  idpEntriesByStudent: Record<string, StudentIdpEntryRecord[]>;
  currentIdpYear: number;
  idpYearsOpened: number[];
  // Only the current year's entries — enough for the table everyone actually edits without
  // bloating bootstrap with every student's full KPI history. A past year's entries are fetched
  // on demand (GET /students/:studentId/kpi-entries/:year) only when a year selector picks one.
  kpiEntriesByStudent: Record<string, StudentKpiEntryRecord[]>;
  currentKpiYear: number;
  kpiYearsOpened: number[];
  // Readable by every role (unlike hrIntegration, which never rides along in bootstrap) — a
  // manager needs kpiApproversRequired/trainingApproversRequired just to know whether to show a
  // "Submit for Approval" action at all. Only an admin can change it (PUT
  // /api/approval-workflow-settings).
  approvalWorkflowSettings: ApprovalWorkflowSettingsRecord;
  // Current-year KPI approval state per student — null when kpiApproversRequired is 1 (the
  // default) or the table hasn't been submitted for approval yet. Kept as its own field rather
  // than riding along inside kpiEntriesByStudent's year bucket, since that projection only ever
  // carries the entries array, never the year record's other fields (see StudentKpiYearRecord).
  kpiApprovalByStudent: Record<string, KpiApprovalRecord | null>;
  trainingManagers: SystemTrainingManagerRecord[];
  administrators: AdministratorDirectoryEntry[];
  managerMessages: ManagerMessageRecord[];
  mentorshipAssignments: MentorshipAssignmentRecord[];
  assignmentSubmissions: AssignmentSubmissionRecord[];
  mentorshipSubmissions: MentorshipSubmissionRecord[];
  quizSubmissions: QuizSubmissionRecord[];
  surveySubmissions: SurveySubmissionRecord[];
  externalTrainingRequests: ExternalTrainingRequestRecord[];
  // Scoped per caller (see getBootstrap) — an admin gets every role/nomination, a manager only
  // those for roles they own, and a student gets neither array at all (their view is the single
  // successionStatus field on their own snapshot instead).
  successionRoles: SuccessionRoleRecord[];
  successorNominations: SuccessorNominationRecord[];
  // Admin/manager only — never sent in a student's bootstrap (see getBootstrap), same reasoning
  // as the exclusion note on successionRoles just above: this is an internal compliance
  // directory, not something a student has any reason to see.
  trainingProviders: TrainingProviderRecord[];
  trainingProgrammes: TrainingProgrammeRecord[];
  // Administrator sees every student's checkout, a training manager gets an empty array (see
  // getBootstrap) — the raw checkout record names the borrowing student, which is the admin's own
  // management concern, not something to surface on the shared roster
  // (libraryResources/libraryAvailableCopies above are the privacy-safe projection every role gets
  // instead). A student session gets this same field filtered to just their own checkouts, for
  // their dashboard's "Books checked out" card — there's nothing sensitive about a student seeing
  // their own borrowing record.
  libraryCheckouts: LibraryCheckoutRecord[];
  // Administrator only, same reasoning as libraryCheckouts above — a hold also names a specific
  // student, and there's no student-facing request/hold action in v1.
  libraryHolds: LibraryHoldRecord[];
  // Acquisitions — a flat, ownerless, purely financial/procurement directory, same reasoning as
  // trainingProviders/trainingProgrammes above: both admin and manager see the same full lists.
  librarySuppliers: LibrarySupplierRecord[];
  libraryBudgets: LibraryBudgetRecord[];
  libraryOrders: LibraryOrderRecord[];
  librarySubscriptions: LibrarySubscriptionRecord[];
  // Same visibility as the other Acquisitions-style lists above (both admin and manager) — legal
  // deposit obligations aren't tied to any one student either.
  legalDeposits: LegalDepositRecord[];
  // Serials — same flat, ownerless visibility as the lists above.
  librarySerials: LibrarySerialRecord[];
  librarySerialIssues: LibrarySerialIssueRecord[];
  // Catalog copy tracking/stock takes — readable by both roles, like libraryResources above; a
  // copy's location/condition isn't a student-privacy concern.
  libraryItemCopies: LibraryItemCopyRecord[];
  libraryStockTakes: LibraryStockTakeRecord[];
  libraryStockTakeEntries: LibraryStockTakeEntryRecord[];
  // Authority control register (author/subject headings) — flat, ownerless, both roles see it
  // all, same reasoning as librarySuppliers above.
  libraryAuthorities: LibraryAuthorityRecord[];
  // Readable by every role, including a student session — same reasoning as libraryItemCopies
  // above: a branch's name/address isn't a privacy concern, and the student discovery screen's
  // location filter needs this list to offer branches to pick from (see getBootstrap).
  libraryBranches: LibraryBranchRecord[];
  // Admin/manager only — an internal operational record of copies moving between branches, no
  // student-facing read or write action exists for it (see getBootstrap).
  libraryBranchTransfers: LibraryBranchTransferRecord[];
  // Administrator only, same reasoning as libraryCheckouts/libraryHolds above — a branch loan
  // request also names a specific student, and there's no student-facing action for it.
  libraryBranchLoanRequests: LibraryBranchLoanRequestRecord[];
  // Administrator only — a training manager session gets an empty array here,
  // same restriction as libraryCheckouts/libraryHolds above, since audit entries can name any
  // user in the company, not just that manager's own team.
  auditLogs: AuditLogEntry[];
};

export type StudentSnapshotResponse = {
  studentId: string;
  profile: StudentProfileRecord;
  badgeState: StudentBadgeStateRecord;
  certificatesAndLicences: StudentCertificateLicenceRecord[];
  // Read-only here — deliberately absent from StudentSnapshotUpdate below (see
  // IssuedCertificateRecord's own comment). A client can read this, never write it.
  issuedCertificates: IssuedCertificateRecord[];
  settings: StudentSettingsRecord;
  mentorshipProfile: StudentMentorshipProfileRecord;
  mentorshipObjectives: StudentMentorshipObjectivesRecord;
  mentorshipProgressReport: StudentMentorshipProgressReportRecord;
  courses: StudentCourseRecord[];
  notifications: StudentNotificationRecord[];
  messages: StudentMessageRecord[];
  notifiedOfferingIds: string[];
  assessmentAttempts: Record<string, StudentAssessmentAttemptRecord>;
  // Only an Active nomination surfaces here — Draft/Withdrawn are never returned to the learner,
  // and the role's owner manager / incumbent are deliberately omitted (see StudentSuccessionStatus).
  successionStatus: StudentSuccessionStatus | null;
};

export type StudentSnapshotUpdate = {
  profile: StudentProfileRecord;
  badgeState: StudentBadgeStateRecord;
  certificatesAndLicences: StudentCertificateLicenceRecord[];
  settings: StudentSettingsRecord;
  mentorshipProfile: StudentMentorshipProfileRecord;
  mentorshipObjectives: StudentMentorshipObjectivesRecord;
  mentorshipProgressReport: StudentMentorshipProgressReportRecord;
  courses: StudentCourseRecord[];
  notifications: StudentNotificationRecord[];
  messages: StudentMessageRecord[];
  notifiedOfferingIds: string[];
  // Optional and ignored server-side if present — quiz results are graded and written
  // exclusively through the dedicated quiz-attempt grading endpoint, never through a snapshot
  // save. Kept optional (rather than removed) only so an older client mid-rollout can still
  // include it without the request being rejected.
  assessmentAttempts?: Record<string, StudentAssessmentAttemptRecord>;
  // IDP entries have their own dedicated, year-scoped endpoints (setIdpEntriesForStudent /
  // getIdpEntriesForStudentYear / openIdpYear) rather than riding along here — see the KPI
  // fields' absence from this same type for the identical reasoning (repository.ts's
  // updateStudentSnapshot comment documents the lost-update race this generic endpoint caused
  // before KPI was pulled out of it).
};

export type ManagerStatePatch = {
  students?: EnrollmentStudentRecord[];
  // trainingManagers deliberately has no field here — it has its own scoped, per-record CRUD
  // (createApprovingManager/updateApprovingManager/deleteApprovingManager in repository.ts, routes
  // at /api/approving-managers) for the same reason KPI/IDP entries were pulled out of the
  // student snapshot patch: a generic full-array replace here let a stale client cache silently
  // delete another admin's concurrent addition (queueCollectionSync treats the array it's given
  // as authoritative and deletes anything missing from it).
  managerMessages?: ManagerMessageRecord[];
  mentorshipAssignments?: MentorshipAssignmentRecord[];
  mentorshipSubmissions?: MentorshipSubmissionRecord[];
  externalTrainingRequests?: ExternalTrainingRequestRecord[];
};

export type LoginRequestInput = {
  role: LoginRole;
  username: string;
  password: string;
};

export type LoginResponse = {
  role: LoginRole;
  route: string;
  username: string;
  email: string;
  studentId?: string;
};

export type ManagedUserCredentialInput = {
  studentId: string;
  email: string;
  role: EnrollmentStudentRecord['role'];
  password: string;
};

export type ManagedUserCredentialsUpsertResponse = {
  created: number;
  updated: number;
  // skipped is the total of the four breakdowns below, kept alongside them for any older
  // consumer that only reads the aggregate.
  skipped: number;
  // Missing/duplicate studentId or a password that fails isStrongPassword.
  skippedInvalid: number;
  // A new seat would have pushed the company over its subscription's licenseLimit.
  skippedByLicenseLimit: number;
  // The row asked for the 'manager' role, which the company's plan doesn't include (Starter).
  skippedByPlan: number;
  // This student's email already belongs to a DIFFERENT student's existing login. Reassigning
  // that login here would silently hand one student's account to another — refused instead;
  // the roster's duplicate email needs to be fixed before credentials can be issued for this row.
  skippedByEmailConflict: number;
};

export type PasswordResetRequestInput = {
  email: string;
};

export type PasswordResetRequestResponse = {
  message: string;
};

export type PasswordResetTokenStatus = {
  valid: boolean;
  email?: string;
  expiresAt?: string;
};

export type PasswordResetConfirmInput = {
  token: string;
  password: string;
};

// backgroundImageUrl is optional here (unlike the stored/read record, where it's always a
// concrete value) — the company admin's own PUT /api/branding never manages it at all (see
// server.ts's brandingSettingsSchema), so its input has no opinion on the field one way or the
// other. Both updateBranding implementations (repository.ts) merge against the EXISTING stored
// value when this key is absent, rather than treating a missing field as "clear it" — otherwise
// a company admin saving their own theme/logo would silently wipe out a Super-Admin-set
// background image the two routes both ultimately write to the same underlying record.
export type BrandingSettingsUpdateInput = Omit<BrandingSettingsRecord, 'backgroundImageUrl'> & {
  backgroundImageUrl?: string | null;
};

export type ChangePasswordInput = {
  email: string;
  password: string;
};

// --- Multi-tenant / licensing (Phase 1: types only — not yet wired into LmsDataStore,
// the repository, or any route. See the "Multi-Company / Multi-Tenant Retrofit" plan.) ---

// 'library' is its own standalone plan tier, not an add-on layered on the other three (see
// getCompanySubscriptionContext/requireLibraryManagement in platform-repository.ts/server.ts,
// and isFeatureAllowedForPlan in plan-features.ts) — the entire Library Management module (every
// requireLibraryManagement-gated route) is available if and only if a company's subscription.plan
// is exactly 'library'. A company's plan is a single field, so this is mutually exclusive with
// starter/growth/enterprise: a company needing both, e.g., Enterprise-tier reporting AND the
// Library module, isn't representable today — the Super Admin only ever has one plan per company
// to pick from the one list below.
export type SubscriptionPlan = 'starter' | 'growth' | 'enterprise' | 'library';

// 'expired' is intentionally not a stored status — it's derived at request time from
// endDate, matching the "fail-closed on anything other than exactly 'active'" convention
// this system uses elsewhere for gating.
export type SubscriptionStatus = 'active' | 'suspended' | 'cancelled';

export type SubscriptionRecord = {
  plan: SubscriptionPlan;
  // Counts all users of every role (administrator + training-manager + student) combined.
  licenseLimit: number;
  startDate: string;
  endDate: string;
  status: SubscriptionStatus;
};

// Mirrors LmsDataStore's current root-singleton fields (branding, KPI/IDP year state, HR
// integration, approval workflow settings) plus the new company identity/subscription
// fields — this is what each `companies/{companyId}` document holds once the repository
// is retargeted from the single shared `lmsStores/primary` document.
export type CompanyRecord = {
  id: string;
  name: string;
  createdAt: string;
  createdBySuperAdminId: string;
  subscription: SubscriptionRecord;
  // URL-safe, unique-across-companies identifier for this company's own branded login page
  // (.../login/{slug}) — distinct from `id`, which already carries a random suffix
  // (slugify(name)-{8 random chars}) not meant for a public URL. Unset until a Super Admin
  // deliberately assigns one (see updateCompanySlug in platform-repository.ts); a company with no
  // slug simply has no custom login URL yet and every visitor sees the shared platform branding.
  slug?: string;
  // Commercial terms a Super Admin tracks per company — distinct from `subscription` above
  // (which drives actual access control). Purely informational, so both fields are nullable and
  // absent entirely until a Super Admin fills them in.
  cost?: CompanyCostSettings;
  // Free-form file attachments (invoices, the signed SLA, contracts, ...) — one shared list rather
  // than fixed slots per document type, so a company can have as many or as few as it actually has
  // on file. Small enough in practice (a handful of documents per company) to store inline on the
  // company document rather than a subcollection.
  documents?: CompanyDocumentRecord[];
};

export type CompanyCostSettings = {
  licenseCostPerUser: number | null;
  setupCost: number | null;
};

// A document with a `slot` occupies one of the two standard, single-file slots (Service Level
// Agreement / Invoice) shown above the free-form list — uploading a new file to an occupied slot
// replaces it rather than adding a duplicate (see addCompanyDocument in platform-repository.ts).
// A document with no `slot` is a plain "additional document" with a free-text label, and there
// can be any number of those.
export type CompanyDocumentSlot = 'sla' | 'invoice';

export type CompanyDocumentRecord = {
  id: string;
  label: string;
  fileName: string;
  url: string;
  uploadedAt: string;
  slot?: CompanyDocumentSlot;
};

export type PlatformRole = 'super-admin';

export type PlatformAdminRecord = {
  id: string;
  role: PlatformRole;
  name: string;
  email: string;
  emailLower: string;
  passwordHash: string;
  passwordSalt: string;
};

// Safe to return to a Super Admin caller — never carries passwordHash/passwordSalt, same
// convention as AdministratorAccountSummary for company admins.
export type PlatformAdminSummary = {
  id: string;
  name: string;
  email: string;
};

// --- Phase 3: Super Admin API request/response shapes ---

export type PlatformLoginInput = {
  email: string;
  password: string;
};

export type PlatformAuthenticatedResponse = {
  adminId: string;
  name: string;
  email: string;
  token: string;
};

export type CreateCompanyInput = {
  name: string;
  plan: SubscriptionPlan;
  licenseLimit: number;
  startDate: string;
  endDate: string;
};

export type UpdateCompanySubscriptionInput = {
  plan?: SubscriptionPlan;
  licenseLimit?: number;
  startDate?: string;
  endDate?: string;
  status?: SubscriptionStatus;
};

export type UpdateCompanyCostInput = CompanyCostSettings;

export type AddCompanyDocumentInput = {
  label: string;
  fileName: string;
  url: string;
  slot?: CompanyDocumentSlot;
};

// No name field — AuthAccountRecord itself has none (an account's display name is always derived
// from a linked student profile, created on that admin's first login; see ensureSwitchStudentProfile
// in repository.ts). Matches how the system's own default seeded admin account already behaves.
export type CreateCompanyAdminInput = {
  email: string;
  password: string;
};

// Discriminated so the caller (super-admin-routes.ts) can tell an email collision apart from a
// license-limit rejection, rather than a single ambiguous null for both — see
// LmsRepository.createAdministratorAccount.
export type CreateAdministratorAccountResult =
  | { status: 'created'; account: AuthAccountRecord }
  | { status: 'invalid-input' }
  | { status: 'email-taken' }
  | { status: 'license-limit-reached' };

// Trimmed projection of AuthAccountRecord for the Super Admin's "view this company's admins"
// list — never the password hash/salt.
export type AdministratorAccountSummary = {
  id: string;
  email: string;
  username: string;
};

// Discriminated for the same reason as CreateAdministratorAccountResult above: the caller needs
// to tell "no such admin account in this company" apart from a password that fails the strength
// policy, rather than one ambiguous failure for both.
export type ResetAdministratorPasswordResult =
  | { status: 'reset' }
  | { status: 'not-found' }
  | { status: 'invalid-password' };

// Discriminated the same way — 'last-admin' is its own status (not folded into 'not-found') so
// the Super Admin UI can show a specific "this is the only administrator left" message instead of
// a generic failure.
export type RemoveAdministratorAccountResult =
  | { status: 'removed' }
  | { status: 'not-found' }
  | { status: 'last-admin' };

export type CompanyUsageSummary = {
  userCount: number;
  licenseLimit: number;
};

export type CompanyEngagementSummary = {
  loginCount: number;
  totalTrainingHours: number;
};

export type CompanyWithUsage = CompanyRecord & {
  usage: CompanyUsageSummary;
  engagement: CompanyEngagementSummary;
};