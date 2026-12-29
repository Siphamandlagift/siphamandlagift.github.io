import { HttpClient } from '@angular/common/http';
import { Inject, Injectable, inject } from '@angular/core';
import { Observable, switchMap, map, catchError } from 'rxjs';
import { FirebaseStorageService, UploadEvent } from './firebase-storage.service';
import { LMS_API_CONFIG, LmsApiConfig } from './lms-api.config';
import type {
  AdministratorDirectoryEntry,
  ApprovalWorkflowSettings,
  AssignmentSubmissionRecord,
  CertificateTemplateSettings,
  EnrollmentStudent,
  ExternalTrainingRequestCreateInput,
  ExternalTrainingRequestDocumentsInput,
  ExternalTrainingRequestRecord,
  ExternalTrainingRequestReviewInput,
  ExternalTrainingRequestUpdateInput,
  KpiApprovalRecord,
  KpiApprovalStatus,
  ManagerMessage,
  MentorshipAssignmentRecord,
  MentorshipSubmissionRecord,
  StudentIdpEntry,
  StudentKpiEntry,
  SuccessionRoleInput,
  SuccessionRoleRecord,
  SuccessionRoleUpdateInput,
  SuccessorNominationCreateInput,
  SuccessorNominationRecord,
  SuccessorNominationUpdateInput,
  SurveySubmissionRecord,
  SystemTrainingManager,
  TrainingManagerInput,
  TrainingOffering,
  TrainingQuestionType,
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
  LibraryBranchLoanRequestRecord,
  LibraryBranchLoanNetworkSearchResult,
  LibrarySupplierInput,
  LibrarySupplierRecord,
  LibraryAuthorityInput,
  LibraryAuthorityRecord,
  LibraryAuthorityType,
  LibraryAuthorityLookupResult,
  LibraryBranchInput,
  LibraryBranchRecord,
  LibraryBranchTransferInput,
  LibraryBranchTransferRecord,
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
  LibraryStockTakeEntryResult,
  LibraryStockTakeEntryRecord,
  LibraryDigitalRepositoryItemInput,
  LibraryDigitalRepositoryItemRecord,
  LibraryAnnouncementInput,
  LibraryAnnouncementRecord,
  LibraryCalendarEventInput,
  LibraryCalendarEventRecord,
  LibraryHelpTicketInput,
  LibraryHelpTicketRecord,
  AuditLogEntry,
  MfaStatusResponse,
  MfaEnrollmentStartResponse,
  MfaEnrollmentConfirmResponse,
  MfaDisableResponse,
} from './training-manager-data.service';
import type {
  IssuedCertificate,
  StudentAssessmentAttempt,
  StudentBadgeState,
  StudentCertificateLicence,
  StudentCourse,
  StudentMentorshipObjectives,
  StudentMentorshipProfile,
  StudentMentorshipProgressReport,
  StudentMessage,
  StudentNotification,
  StudentSettingsData,
  StudentProfileData,
  StudentSuccessionStatus,
} from './student-data.service';

export type LmsBrandThemeId = 'ocean' | 'forest' | 'sunrise' | 'purple' | 'black' | 'grey';

// Mirrors the server's SubscriptionPlan (contracts.ts) and the Super Admin module's own copy
// (super-admin/platform-backend.service.ts) — duplicated here rather than imported from that
// module, which is meant to stay an isolated slice or the main app. 'library' is its own
// standalone plan tier, not an add-on layered on the other three — see SubscriptionPlan's own
// comment server-side.
export type SubscriptionPlan = 'starter' | 'growth' | 'enterprise' | 'library';

export type LmsBootstrapResponse = {
  offerings: TrainingOffering[];
  branding: BrandingSettings;
  // Added by the server's /api/bootstrap route handler — see plan-features.ts for how the UI
  // uses it to hide plan-gated nav items.
  plan?: SubscriptionPlan;
  students: EnrollmentStudent[];
  // Current year's entries only — a past year is fetched on demand via getIdpEntriesForYear.
  idpEntriesByStudent?: Record<string, StudentIdpEntry[]>;
  currentIdpYear?: number;
  idpYearsOpened?: number[];
  // Current year's entries only — a past year is fetched on demand via getKpiEntriesForYear.
  kpiEntriesByStudent?: Record<string, StudentKpiEntry[]>;
  currentKpiYear?: number;
  kpiYearsOpened?: number[];
  // Readable by every role — see repository.getBootstrap. Only an admin can change it (PUT
  // /api/approval-workflow-settings).
  approvalWorkflowSettings?: ApprovalWorkflowSettings;
  // Readable by every role — a student session needs this to render its own course-completion
  // certificates. Only an admin can change it (PUT updateCertificateTemplate below).
  certificateTemplate?: CertificateTemplateSettings;
  // Current KPI year's approval chain state per student — null/absent when kpiApproversRequired
  // is 1 (the default) or the table hasn't been submitted for approval.
  kpiApprovalByStudent?: Record<string, KpiApprovalRecord | null>;
  trainingManagers: SystemTrainingManager[];
  administrators?: AdministratorDirectoryEntry[];
  managerMessages: ManagerMessage[];
  mentorshipAssignments: MentorshipAssignmentRecord[];
  assignmentSubmissions: AssignmentSubmissionRecord[];
  mentorshipSubmissions: MentorshipSubmissionRecord[];
  quizSubmissions?: QuizSubmissionRecord[];
  surveySubmissions?: SurveySubmissionRecord[];
  externalTrainingRequests: ExternalTrainingRequestRecord[];
  successionRoles?: SuccessionRoleRecord[];
  successorNominations?: SuccessorNominationRecord[];
  trainingProviders?: TrainingProviderRecord[];
  trainingProgrammes?: TrainingProgrammeRecord[];
  // Readable by every role — backs the search & discovery screen (see getBootstrap server-side).
  libraryResources?: LibraryResourceRecord[];
  // resourceId -> copies still available right now, for every 'book'-type resource. Also
  // readable by every role, unlike libraryCheckouts below (see its own comment).
  libraryAvailableCopies?: Record<string, number>;
  // Digital repository: digitised material actually stored in Firebase Storage. Readable by
  // every role, same as libraryResources above — backs the student-facing display, not just the
  // admin's own management UI.
  libraryDigitalRepositoryItems?: LibraryDigitalRepositoryItemRecord[];
  // A library-wide broadcast banner and calendar events — readable by every role, same as
  // libraryResources above (see getBootstrap server-side).
  libraryAnnouncements?: LibraryAnnouncementRecord[];
  libraryCalendarEvents?: LibraryCalendarEventRecord[];
  // Scoped per caller (see getBootstrap server-side) — admin/manager get every student's
  // escalated chat (a shared help-desk queue), a student gets only their own.
  libraryHelpTickets?: LibraryHelpTicketRecord[];
  // Administrator only — empty/absent for a training manager or student (see getBootstrap
  // server-side and LmsBootstrapResponse's own comment in contracts.ts): the raw checkout record
  // names the borrowing student.
  libraryCheckouts?: LibraryCheckoutRecord[];
  // Administrator only, same reasoning as libraryCheckouts above.
  libraryHolds?: LibraryHoldRecord[];
  // Acquisitions — readable by both admin and manager, same as trainingProviders above.
  librarySuppliers?: LibrarySupplierRecord[];
  libraryBudgets?: LibraryBudgetRecord[];
  libraryOrders?: LibraryOrderRecord[];
  librarySubscriptions?: LibrarySubscriptionRecord[];
  legalDeposits?: LegalDepositRecord[];
  librarySerials?: LibrarySerialRecord[];
  librarySerialIssues?: LibrarySerialIssueRecord[];
  libraryItemCopies?: LibraryItemCopyRecord[];
  libraryStockTakes?: LibraryStockTakeRecord[];
  libraryStockTakeEntries?: LibraryStockTakeEntryRecord[];
  libraryAuthorities?: LibraryAuthorityRecord[];
  // Readable by every role, including a student session — see the server's identical field comment
  // on LmsBootstrapResponse (contracts.ts) for the reasoning.
  libraryBranches?: LibraryBranchRecord[];
  // Admin/manager only — absent for a student session, same reasoning as auditLogs below.
  libraryBranchTransfers?: LibraryBranchTransferRecord[];
  // Administrator only, same reasoning as libraryCheckouts above — a branch loan request also
  // names a specific student.
  libraryBranchLoanRequests?: LibraryBranchLoanRequestRecord[];
  // Administrator only — empty/absent for a training manager or student, same restriction as
  // libraryCheckouts above (see getBootstrap server-side): entries can name any user in the
  // company, not just that manager's own team.
  auditLogs?: AuditLogEntry[];
  // Added by the server's /api/bootstrap route handler — true exactly when `plan` above is
  // 'library' (see SubscriptionPlan's own comment server-side), not an independent toggle.
  libraryManagementEnabled?: boolean;
};

export type QuizSubmissionAnswer = {
  questionId: string;
  prompt: string;
  questionType: TrainingQuestionType;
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
  answers: QuizSubmissionAnswer[];
  attemptsUsed: number;
  passed: boolean;
  scorePercentage: number;
  scoreEarned: number;
  scorePossible: number;
  submittedAt: string;
};

export type StudentSnapshotResponse = {
  studentId: string;
  profile: StudentProfileData;
  badgeState: StudentBadgeState;
  certificatesAndLicences: StudentCertificateLicence[];
  // Read-only here — see its own comment on StudentSnapshotUpdate below for why it's excluded
  // from that type. Written exclusively via issueCourseCompletionCertificate.
  issuedCertificates: IssuedCertificate[];
  settings: StudentSettingsData;
  mentorshipProfile: StudentMentorshipProfile;
  mentorshipObjectives: StudentMentorshipObjectives;
  mentorshipProgressReport: StudentMentorshipProgressReport;
  courses: StudentCourse[];
  notifications: StudentNotification[];
  messages: StudentMessage[];
  notifiedOfferingIds: string[];
  assessmentAttempts: Record<string, StudentAssessmentAttempt>;
  // Server-computed (see repository.computeSuccessionStatus) — only an Active nomination for this
  // learner ever surfaces here, never the nominator's or the role's incumbent's identity.
  successionStatus?: StudentSuccessionStatus | null;
};

// assessmentAttempts is optional (unlike on StudentSnapshotResponse, which the server still
// returns it on) — the server ignores it on this path now and writes it exclusively through
// gradeQuizAttempt, so a snapshot save no longer needs to carry it. successionStatus is likewise
// excluded — it's server-computed and never client-writable. issuedCertificates is excluded for
// the same reason: the server's studentSnapshotUpdateSchema never accepts it from a client at
// all (see StudentSnapshotUpdate in server/src/contracts.ts) — it's written exclusively by
// POST /students/:studentId/certificates/course-completion below.
export type StudentSnapshotUpdate = Omit<StudentSnapshotResponse, 'studentId' | 'assessmentAttempts' | 'successionStatus' | 'issuedCertificates'> & {
  assessmentAttempts?: Record<string, StudentAssessmentAttempt>;
};

// Mirrors the server's CertificateVerificationResult (contracts.ts) — the response from the one
// PUBLIC, unauthenticated certificate-verification lookup (GET /api/certificates/verify/:serial).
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

export type ScormUploadResponse = {
  packageId: string;
  entryPath: string;
  launchUrl: string;
};

export type ScormUploadEvent =
  | { type: 'progress'; percent: number }
  | ({ type: 'complete' } & ScormUploadResponse);

export type ManagerStatePatch = {
  students?: EnrollmentStudent[];
  // trainingManagers deliberately absent — see createApprovingManager/updateApprovingManager/
  // deleteApprovingManager on TrainingManagerDataService and their scoped /api/approving-managers
  // endpoints instead (server/src/contracts.ts's ManagerStatePatch has the full reasoning).
  managerMessages?: ManagerMessage[];
  mentorshipAssignments?: MentorshipAssignmentRecord[];
  mentorshipSubmissions?: MentorshipSubmissionRecord[];
  externalTrainingRequests?: ExternalTrainingRequestRecord[];
};

export type LoginRole = 'administrator' | 'training-manager' | 'student';

export type LoginRequest = {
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
  token: string;
};

export type ResolveRolesRequest = {
  username: string;
  password: string;
};

export type ResolveRolesEntry = {
  role: LoginRole;
  route: string;
  username: string;
  email: string;
  studentId?: string;
  name?: string;
  surname?: string;
  // The company's own URL slug (or companyId when no custom slug is set) — see
  // getCompanyUrlSlug in server/src/platform-repository.ts. Combine with `route` via
  // companyScopedRoute() in session-auth.ts rather than navigating to `route` bare.
  companyUrlSlug: string;
  token: string;
};

export type ResolveRolesResponse =
  | { mfaRequired: true; challengeToken: string }
  | { mfaRequired: false; roles: ResolveRolesEntry[] };

export type MfaVerifyRequest = {
  challengeToken: string;
  code: string;
};

export type SwitchableRolesResponse = {
  roles: LoginRole[];
};

export type MyIdentityResponse = {
  name: string | null;
  surname: string | null;
  profileImageUrl: string | null;
  profileImageDataUrl: string | null;
};

export type MyProfileImageUpdate = {
  profileImageUrl?: string | null;
  profileImageDataUrl?: string | null;
};

export type ManagedUserCredentialInput = {
  studentId: string;
  email: string;
  role: 'student' | 'manager';
  password: string;
};

export type ManagedUserCredentialsUpsertRequest = {
  users: ManagedUserCredentialInput[];
};

export type ManagedUserCredentialsUpsertResponse = {
  created: number;
  updated: number;
  skipped: number;
  skippedInvalid: number;
  skippedByLicenseLimit: number;
  skippedByPlan: number;
  // This student's email already belongs to a different student's existing login — refused
  // rather than silently reassigning that login. Fix the duplicate email on the roster and retry.
  skippedByEmailConflict: number;
};

export type PasswordResetRequest = {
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

export type PasswordResetConfirmRequest = {
  token: string;
  password: string;
};

export type PasswordResetConfirmResponse = {
  message: string;
  username: string;
  route: string;
  role: LoginRole;
  email: string;
};

export type BrandingSettings = {
  themeId: LmsBrandThemeId;
  companyLogoDataUrl: string | null;
  backgroundImageUrl: string | null;
};

export type CompanyBrandingLookup = {
  companyName: string;
  branding: BrandingSettings;
};

export type HrIntegrationSyncSummary = {
  added: number;
  updated: number;
  skipped: number;
  issues: string[];
  syncedAt: string;
};

// authHeaderValue is never included — the server redacts it to hasCredential. See
// redactHrIntegrationConfig in repository.ts.
export type HrIntegrationConfig = {
  enabled: boolean;
  baseUrl: string;
  authHeaderName: string;
  hasCredential: boolean;
  lastSyncSummary: HrIntegrationSyncSummary | null;
};

export type HrIntegrationConfigUpdate = {
  enabled: boolean;
  baseUrl: string;
  authHeaderName: string;
  // Blank/omitted keeps the currently stored credential unchanged.
  authHeaderValue?: string;
};

export type ChangePasswordRequest = {
  email: string;
  password: string;
};

export type ChangePasswordResponse = PasswordResetConfirmResponse;

@Injectable({ providedIn: 'root' })
export class LmsBackendService {
  private readonly http = inject(HttpClient);
  private readonly firebaseStorage = inject(FirebaseStorageService);

  constructor(@Inject(LMS_API_CONFIG) private readonly config: LmsApiConfig) {}

  get healthUrl() {
    return this.config.baseUrl.replace(/\/api$/, '') + '/health';
  }

  get defaultStudentId() {
    return this.config.defaultStudentId;
  }

  getBootstrap(): Observable<LmsBootstrapResponse> {
    return this.http.get<LmsBootstrapResponse>(`${this.config.baseUrl}/bootstrap`);
  }

  login(input: LoginRequest): Observable<LoginResponse> {
    return this.http.post<LoginResponse>(`${this.config.baseUrl}/auth/login`, input);
  }

  resolveRoles(input: ResolveRolesRequest): Observable<ResolveRolesResponse> {
    return this.http.post<ResolveRolesResponse>(`${this.config.baseUrl}/auth/resolve-roles`, input);
  }

  verifyMfaCode(input: MfaVerifyRequest): Observable<ResolveRolesResponse> {
    return this.http.post<ResolveRolesResponse>(`${this.config.baseUrl}/auth/mfa/verify`, input);
  }

  getMfaStatus(): Observable<MfaStatusResponse> {
    return this.http.get<MfaStatusResponse>(`${this.config.baseUrl}/auth/mfa/status`);
  }

  startMfaEnrollment(): Observable<MfaEnrollmentStartResponse> {
    return this.http.post<MfaEnrollmentStartResponse>(`${this.config.baseUrl}/auth/mfa/enroll/start`, {});
  }

  confirmMfaEnrollment(code: string): Observable<MfaEnrollmentConfirmResponse> {
    return this.http.post<MfaEnrollmentConfirmResponse>(`${this.config.baseUrl}/auth/mfa/enroll/confirm`, { code });
  }

  disableMfa(code: string): Observable<MfaDisableResponse> {
    return this.http.post<MfaDisableResponse>(`${this.config.baseUrl}/auth/mfa/disable`, { code });
  }

  getSwitchableRoles(): Observable<SwitchableRolesResponse> {
    return this.http.get<SwitchableRolesResponse>(`${this.config.baseUrl}/auth/switchable-roles`);
  }

  getMyIdentity(): Observable<MyIdentityResponse> {
    return this.http.get<MyIdentityResponse>(`${this.config.baseUrl}/auth/my-identity`);
  }

  updateMyProfileImage(update: MyProfileImageUpdate): Observable<{ message: string }> {
    return this.http.put<{ message: string }>(`${this.config.baseUrl}/auth/my-profile-image`, update);
  }

  switchRole(targetRole: LoginRole): Observable<ResolveRolesEntry> {
    return this.http.post<ResolveRolesEntry>(`${this.config.baseUrl}/auth/switch-role`, { targetRole });
  }

  microsoftSsoStartUrl(role?: LoginRole): string {
    const target = new URL(`${this.config.baseUrl}/auth/sso/microsoft/start`, window.location.origin);
    if (role) {
      target.searchParams.set('role', role);
    }
    return target.toString();
  }

  requestPasswordReset(input: PasswordResetRequest): Observable<PasswordResetRequestResponse> {
    return this.http.post<PasswordResetRequestResponse>(`${this.config.baseUrl}/auth/password-reset/request`, input);
  }

  validatePasswordResetToken(token: string): Observable<PasswordResetTokenStatus> {
    return this.http.get<PasswordResetTokenStatus>(`${this.config.baseUrl}/auth/password-reset/validate`, {
      params: { token },
    });
  }

  confirmPasswordReset(input: PasswordResetConfirmRequest): Observable<PasswordResetConfirmResponse> {
    return this.http.post<PasswordResetConfirmResponse>(`${this.config.baseUrl}/auth/password-reset/confirm`, input);
  }

  changePassword(input: ChangePasswordRequest): Observable<ChangePasswordResponse> {
    return this.http.post<ChangePasswordResponse>(`${this.config.baseUrl}/auth/change-password`, input);
  }

  upsertManagedUserCredentials(input: ManagedUserCredentialsUpsertRequest): Observable<ManagedUserCredentialsUpsertResponse> {
    return this.http.post<ManagedUserCredentialsUpsertResponse>(`${this.config.baseUrl}/auth/managed-users/credentials`, input);
  }

  getBranding(): Observable<BrandingSettings> {
    return this.http.get<BrandingSettings>(`${this.config.baseUrl}/branding`);
  }

  // Authenticated counterpart of getBranding() above — returns the caller's own company's
  // branding instead of always the default company's. See LmsBrandingService.
  getMyBranding(): Observable<BrandingSettings> {
    return this.http.get<BrandingSettings>(`${this.config.baseUrl}/auth/branding`);
  }

  // Public, pre-login lookup for a company's own branded login URL (.../login/:slug) — 404s for
  // an unset/unrecognized slug, which LmsBrandingService falls back to getBranding() for.
  getCompanyBrandingBySlug(slug: string): Observable<CompanyBrandingLookup> {
    return this.http.get<CompanyBrandingLookup>(`${this.config.baseUrl}/companies/${encodeURIComponent(slug)}/branding`);
  }

  updateBranding(input: BrandingSettings): Observable<BrandingSettings> {
    return this.http.put<BrandingSettings>(`${this.config.baseUrl}/branding`, input);
  }

  getHrIntegrationConfig(): Observable<HrIntegrationConfig> {
    return this.http.get<HrIntegrationConfig>(`${this.config.baseUrl}/admin/hr-integration`);
  }

  updateHrIntegrationConfig(input: HrIntegrationConfigUpdate): Observable<HrIntegrationConfig> {
    return this.http.put<HrIntegrationConfig>(`${this.config.baseUrl}/admin/hr-integration`, input);
  }

  syncHrRoster(): Observable<HrIntegrationSyncSummary> {
    return this.http.post<HrIntegrationSyncSummary>(`${this.config.baseUrl}/admin/hr-integration/sync`, {});
  }

  getOfferings(): Observable<TrainingOffering[]> {
    return this.http.get<TrainingOffering[]>(`${this.config.baseUrl}/offerings`);
  }

  createOffering(offering: TrainingOffering): Observable<TrainingOffering> {
    return this.http.post<TrainingOffering>(`${this.config.baseUrl}/offerings`, offering);
  }

  updateOffering(update: TrainingOfferingUpdate): Observable<TrainingOffering> {
    return this.http.put<TrainingOffering>(`${this.config.baseUrl}/offerings/${update.id}`, update);
  }

  deleteOffering(offeringId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/offerings/${offeringId}`);
  }

  // A true add/remove on the student's assignedOfferingIds, not a full roster patch — see
  // TrainingManagerDataService.assignStudentToOffering/removeStudentFromOffering for why this
  // exists as its own endpoint instead of going through patchManagerState.
  setStudentOfferingAssignment(studentId: string, offeringId: string, assigned: boolean, deadline?: string): Observable<EnrollmentStudent> {
    return this.http.put<EnrollmentStudent>(`${this.config.baseUrl}/students/${studentId}/offering-assignment`, { offeringId, assigned, deadline });
  }

  // A real, dedicated removal (also drops the student's linked login/license seat server-side) —
  // not routed through patchManagerState, which only ever upserts students it's given, never
  // deletes ones a caller omits. See TrainingManagerDataService.deleteStudent for the full reason.
  deleteStudent(studentId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/students/${studentId}`);
  }

  uploadFile(file: File, folder: string): Observable<{ url: string; path: string }> {
    return this.firebaseStorage.upload(file, folder);
  }

  /** Uploads small files (e.g. the branding logo) as base64 JSON. Avoids both the
   *  Cloud Functions multer/multipart bug and the direct-to-GCS CORS dependency —
   *  see the /storage/upload-base64 server route for details. Not for large files:
   *  base64 adds ~33% overhead against the server's 50 MB JSON body limit. */
  uploadFileBase64(file: File, folder: string): Observable<{ url: string; path: string }> {
    return new Observable((observer) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = typeof reader.result === 'string' ? reader.result : '';
        const dataBase64 = result.slice(result.indexOf(',') + 1);
        this.http.post<{ url: string; path: string }>(`${this.config.baseUrl}/storage/upload-base64`, {
          folder,
          fileName: file.name,
          contentType: file.type || 'application/octet-stream',
          dataBase64,
        }).subscribe(observer);
      };
      reader.onerror = () => observer.error(reader.error ?? new Error('Could not read the selected file.'));
      reader.readAsDataURL(file);
    });
  }

  /** Emits progress events (`{ type: 'progress', percent: number }`) while uploading,
   *  then a final completion event (`{ type: 'complete', url, path }`). */
  uploadFileWithProgress(file: File, folder: string): Observable<UploadEvent> {
    return this.firebaseStorage.uploadWithProgress(file, folder);
  }

  /** Uploads a file in chunks relayed through our own server — no practical file-size limit,
   *  and avoids a GCS CORS quirk that makes direct-to-storage uploads unreliable. Same event
   *  shape as uploadFileWithProgress. */
  uploadFileChunked(file: File, folder: string): Observable<UploadEvent> {
    return this.firebaseStorage.uploadChunked(file, folder);
  }

  // Multipart form-data upload used to go directly to /storage/upload-scorm, but any stream-based
  // multipart parser (multer/busboy) reliably fails on this Firebase Functions deployment — see
  // the server route's own comment. Instead this reuses the same chunked-upload relay every other
  // large file in this app already goes through (real progress events included, not a fake bar),
  // then asks the server to unzip/extract whatever landed in that staging path.
  uploadScormPackage(file: File): Observable<ScormUploadEvent> {
    return new Observable<ScormUploadEvent>((observer) => {
      const subscription = this.firebaseStorage.uploadChunked(file, 'scorm-staging').subscribe({
        next: (event) => {
          if (event.type === 'progress') {
            observer.next({ type: 'progress', percent: event.percent });
            return;
          }

          this.http.post<ScormUploadResponse>(`${this.config.baseUrl}/storage/upload-scorm`, { path: event.path }).subscribe({
            next: (result) => {
              observer.next({ type: 'complete', ...result });
              observer.complete();
            },
            error: (error) => observer.error(error),
          });
        },
        error: (error) => observer.error(error),
      });

      return () => subscription.unsubscribe();
    });
  }

  convertPptxToPdf(path: string): Observable<{ pdfUrl: string }> {
    return this.http.post<{ pdfUrl: string }>(`${this.config.baseUrl}/storage/convert-pptx`, { path });
  }

  getStudentSnapshot(studentId = this.config.defaultStudentId): Observable<StudentSnapshotResponse> {
    return this.http.get<StudentSnapshotResponse>(`${this.config.baseUrl}/students/${studentId}/snapshot`);
  }

  updateStudentSnapshot(snapshot: StudentSnapshotUpdate, studentId = this.config.defaultStudentId): Observable<StudentSnapshotResponse> {
    return this.http.put<StudentSnapshotResponse>(`${this.config.baseUrl}/students/${studentId}/snapshot`, snapshot);
  }

  // Server renders and serial-numbers the PDF itself (see IssuedCertificateRecord's own comment
  // in server/src/contracts.ts) — idempotent by offeringId, so calling this again for a course
  // that already has a certificate just returns the existing one instead of issuing a duplicate.
  issueCourseCompletionCertificate(offeringId: string, studentId = this.config.defaultStudentId): Observable<{ certificate: IssuedCertificate }> {
    return this.http.post<{ certificate: IssuedCertificate }>(`${this.config.baseUrl}/students/${studentId}/certificates/course-completion`, { offeringId });
  }

  // Public — no session required (see isPublicCertificateVerifyPath in server.ts). Used by
  // VerifyCertificateComponent, the only route in this app reachable with no login at all.
  verifyCertificate(serialNumber: string): Observable<CertificateVerificationResult> {
    return this.http.get<CertificateVerificationResult>(`${this.config.baseUrl}/certificates/verify/${encodeURIComponent(serialNumber)}`);
  }

  // Its own scoped endpoint rather than routing through updateStudentSnapshot above — see
  // repository.updateStudentThemePreference's comment for why: a theme save going through the
  // general snapshot save could be reverted by an unrelated, slower-to-arrive snapshot request.
  updateStudentThemePreference(themePreference: LmsBrandThemeId | null, studentId = this.config.defaultStudentId): Observable<LmsBrandThemeId | null> {
    return this.http
      .put<{ themePreference: LmsBrandThemeId | null }>(`${this.config.baseUrl}/students/${studentId}/theme-preference`, { themePreference })
      .pipe(map((response) => response.themePreference));
  }

  // Same scoped-endpoint reasoning as updateStudentThemePreference above.
  updateStudentLibraryInterests(libraryInterests: string[], studentId = this.config.defaultStudentId): Observable<string[]> {
    return this.http
      .put<{ libraryInterests: string[] }>(`${this.config.baseUrl}/students/${studentId}/library-interests`, { libraryInterests })
      .pipe(map((response) => response.libraryInterests));
  }

  setIdpEntries(studentId: string, entries: StudentIdpEntry[]): Observable<StudentIdpEntry[]> {
    return this.http.put<{ entries: StudentIdpEntry[] }>(`${this.config.baseUrl}/students/${studentId}/idp-entries`, { entries })
      .pipe(map((response) => response.entries));
  }

  // Bootstrap only carries the current year's entries — this fetches any other (or the current)
  // year on demand, e.g. when a year selector picks a past year to browse.
  getIdpEntriesForYear(studentId: string, year: number): Observable<StudentIdpEntry[]> {
    return this.http.get<{ entries: StudentIdpEntry[] }>(`${this.config.baseUrl}/students/${studentId}/idp-entries/${year}`)
      .pipe(map((response) => response.entries));
  }

  openIdpYear(year: number): Observable<{ currentIdpYear: number; idpYearsOpened: number[] }> {
    return this.http.post<{ currentIdpYear: number; idpYearsOpened: number[] }>(`${this.config.baseUrl}/idp-years/open`, { year });
  }

  setKpiEntries(studentId: string, entries: StudentKpiEntry[]): Observable<StudentKpiEntry[]> {
    return this.http.put<{ entries: StudentKpiEntry[] }>(`${this.config.baseUrl}/students/${studentId}/kpi-entries`, { entries })
      .pipe(map((response) => response.entries));
  }

  updateKpiGapAnalysis(
    studentId: string,
    updates: { id: string; gapInitiative: string; gapComments: string; gapTargetDate: string }[],
  ): Observable<StudentKpiEntry[]> {
    return this.http.put<{ entries: StudentKpiEntry[] }>(`${this.config.baseUrl}/students/${studentId}/kpi-entries/gap-analysis`, { entries: updates })
      .pipe(map((response) => response.entries));
  }

  // Bootstrap only carries the current year's entries — this fetches any other (or the current)
  // year on demand, e.g. when a year selector picks a past year to browse.
  getKpiEntriesForYear(studentId: string, year: number): Observable<StudentKpiEntry[]> {
    return this.http.get<{ entries: StudentKpiEntry[] }>(`${this.config.baseUrl}/students/${studentId}/kpi-entries/${year}`)
      .pipe(map((response) => response.entries));
  }

  openKpiYear(year: number): Observable<{ currentKpiYear: number; kpiYearsOpened: number[] }> {
    return this.http.post<{ currentKpiYear: number; kpiYearsOpened: number[] }>(`${this.config.baseUrl}/kpi-years/open`, { year });
  }

  updateApprovalWorkflowSettings(input: ApprovalWorkflowSettings): Observable<ApprovalWorkflowSettings> {
    return this.http.put<ApprovalWorkflowSettings>(`${this.config.baseUrl}/approval-workflow-settings`, input);
  }

  updateCertificateTemplate(input: CertificateTemplateSettings): Observable<CertificateTemplateSettings> {
    return this.http.put<CertificateTemplateSettings>(`${this.config.baseUrl}/certificate-template`, input);
  }

  submitKpiTableForApproval(studentId: string, nextApproverId: string): Observable<KpiApprovalRecord> {
    return this.http.post<KpiApprovalRecord>(`${this.config.baseUrl}/students/${studentId}/kpi-entries/submit-for-approval`, { nextApproverId });
  }

  decideKpiApproval(studentId: string, decision: KpiApprovalStatus, nextApproverId?: string): Observable<KpiApprovalRecord> {
    return this.http.put<KpiApprovalRecord>(`${this.config.baseUrl}/students/${studentId}/kpi-entries/approval`, { decision, nextApproverId });
  }

  createSuccessionRole(input: SuccessionRoleInput): Observable<SuccessionRoleRecord> {
    return this.http.post<SuccessionRoleRecord>(`${this.config.baseUrl}/succession/roles`, input);
  }

  updateSuccessionRole(roleId: string, input: SuccessionRoleUpdateInput): Observable<SuccessionRoleRecord> {
    return this.http.put<SuccessionRoleRecord>(`${this.config.baseUrl}/succession/roles/${roleId}`, input);
  }

  deleteSuccessionRole(roleId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/succession/roles/${roleId}`);
  }

  createSuccessorNomination(input: SuccessorNominationCreateInput): Observable<SuccessorNominationRecord> {
    return this.http.post<SuccessorNominationRecord>(`${this.config.baseUrl}/succession/nominations`, input);
  }

  updateSuccessorNomination(nominationId: string, input: SuccessorNominationUpdateInput): Observable<SuccessorNominationRecord> {
    return this.http.put<SuccessorNominationRecord>(`${this.config.baseUrl}/succession/nominations/${nominationId}`, input);
  }

  setSuccessorNominationStatus(nominationId: string, status: SuccessorNominationRecord['status']): Observable<SuccessorNominationRecord> {
    return this.http.put<SuccessorNominationRecord>(`${this.config.baseUrl}/succession/nominations/${nominationId}/status`, { status });
  }

  createTrainingProvider(input: TrainingProviderInput): Observable<TrainingProviderRecord> {
    return this.http.post<TrainingProviderRecord>(`${this.config.baseUrl}/training-providers`, input);
  }

  updateTrainingProvider(providerId: string, input: TrainingProviderInput): Observable<TrainingProviderRecord> {
    return this.http.put<TrainingProviderRecord>(`${this.config.baseUrl}/training-providers/${providerId}`, input);
  }

  deleteTrainingProvider(providerId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/training-providers/${providerId}`);
  }

  createApprovingManager(input: TrainingManagerInput): Observable<SystemTrainingManager> {
    return this.http.post<SystemTrainingManager>(`${this.config.baseUrl}/approving-managers`, input);
  }

  updateApprovingManager(managerId: string, input: TrainingManagerInput): Observable<SystemTrainingManager> {
    return this.http.put<SystemTrainingManager>(`${this.config.baseUrl}/approving-managers/${managerId}`, input);
  }

  deleteApprovingManager(managerId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/approving-managers/${managerId}`);
  }

  createTrainingProgramme(input: TrainingProgrammeInput): Observable<TrainingProgrammeRecord> {
    return this.http.post<TrainingProgrammeRecord>(`${this.config.baseUrl}/training-programmes`, input);
  }

  updateTrainingProgramme(programmeId: string, input: TrainingProgrammeInput): Observable<TrainingProgrammeRecord> {
    return this.http.put<TrainingProgrammeRecord>(`${this.config.baseUrl}/training-programmes/${programmeId}`, input);
  }

  deleteTrainingProgramme(programmeId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/training-programmes/${programmeId}`);
  }

  createLibraryResource(input: LibraryResourceInput): Observable<LibraryResourceRecord> {
    return this.http.post<LibraryResourceRecord>(`${this.config.baseUrl}/library/resources`, input);
  }

  updateLibraryResource(resourceId: string, input: LibraryResourceInput): Observable<LibraryResourceRecord> {
    return this.http.put<LibraryResourceRecord>(`${this.config.baseUrl}/library/resources/${resourceId}`, input);
  }

  deleteLibraryResource(resourceId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/resources/${resourceId}`);
  }

  checkoutLibraryBook(input: { bookId: string; studentId: string; dueDate: string; branchId: string }): Observable<LibraryCheckoutRecord> {
    return this.http.post<LibraryCheckoutRecord>(`${this.config.baseUrl}/library/checkouts`, input);
  }

  returnLibraryCheckout(checkoutId: string, branchId: string): Observable<LibraryCheckoutRecord> {
    return this.http.put<LibraryCheckoutRecord>(`${this.config.baseUrl}/library/checkouts/${checkoutId}/return`, { branchId });
  }

  setLibraryCheckoutFine(checkoutId: string, fineAmount: number, fineStatus: LibraryFineStatus): Observable<LibraryCheckoutRecord> {
    return this.http.put<LibraryCheckoutRecord>(`${this.config.baseUrl}/library/checkouts/${checkoutId}/fine`, { fineAmount, fineStatus });
  }

  sendLibraryOverdueNotice(checkoutId: string): Observable<{ status: 'sent' }> {
    return this.http.post<{ status: 'sent' }>(`${this.config.baseUrl}/library/checkouts/${checkoutId}/notice`, {});
  }

  createLibraryHold(input: { bookId: string; studentId: string }): Observable<LibraryHoldRecord> {
    return this.http.post<LibraryHoldRecord>(`${this.config.baseUrl}/library/holds`, input);
  }

  cancelLibraryHold(holdId: string): Observable<LibraryHoldRecord> {
    return this.http.put<LibraryHoldRecord>(`${this.config.baseUrl}/library/holds/${holdId}/cancel`, {});
  }

  fulfillLibraryHold(holdId: string, dueDate: string, branchId: string): Observable<LibraryHoldRecord> {
    return this.http.put<LibraryHoldRecord>(`${this.config.baseUrl}/library/holds/${holdId}/fulfill`, { dueDate, branchId });
  }

  searchLibraryBranchLoanNetwork(query: string, borrowingBranchId: string): Observable<LibraryBranchLoanNetworkSearchResult[]> {
    return this.http.get<LibraryBranchLoanNetworkSearchResult[]>(`${this.config.baseUrl}/library/branch-loans/search`, { params: { query, borrowingBranchId } });
  }

  createLibraryBranchLoanRequest(input: { borrowingBranchId: string; lendingBranchId: string; resourceId: string; borrowingStudentId: string }): Observable<LibraryBranchLoanRequestRecord> {
    return this.http.post<LibraryBranchLoanRequestRecord>(`${this.config.baseUrl}/library/branch-loans`, input);
  }

  decideLibraryBranchLoanRequest(requestId: string, decision: 'approve' | 'decline'): Observable<LibraryBranchLoanRequestRecord> {
    return this.http.put<LibraryBranchLoanRequestRecord>(`${this.config.baseUrl}/library/branch-loans/${requestId}/${decision}`, {});
  }

  markLibraryBranchLoanSent(requestId: string): Observable<LibraryBranchLoanRequestRecord> {
    return this.http.put<LibraryBranchLoanRequestRecord>(`${this.config.baseUrl}/library/branch-loans/${requestId}/sent`, {});
  }

  markLibraryBranchLoanReturned(requestId: string): Observable<LibraryBranchLoanRequestRecord> {
    return this.http.put<LibraryBranchLoanRequestRecord>(`${this.config.baseUrl}/library/branch-loans/${requestId}/returned`, {});
  }

  closeLibraryBranchLoanRequest(requestId: string): Observable<LibraryBranchLoanRequestRecord> {
    return this.http.put<LibraryBranchLoanRequestRecord>(`${this.config.baseUrl}/library/branch-loans/${requestId}/close`, {});
  }

  cancelLibraryBranchLoanRequest(requestId: string): Observable<LibraryBranchLoanRequestRecord> {
    return this.http.put<LibraryBranchLoanRequestRecord>(`${this.config.baseUrl}/library/branch-loans/${requestId}/cancel`, {});
  }

  createLibrarySupplier(input: LibrarySupplierInput): Observable<LibrarySupplierRecord> {
    return this.http.post<LibrarySupplierRecord>(`${this.config.baseUrl}/library/suppliers`, input);
  }

  updateLibrarySupplier(supplierId: string, input: LibrarySupplierInput): Observable<LibrarySupplierRecord> {
    return this.http.put<LibrarySupplierRecord>(`${this.config.baseUrl}/library/suppliers/${supplierId}`, input);
  }

  deleteLibrarySupplier(supplierId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/suppliers/${supplierId}`);
  }

  createLibraryAuthority(input: LibraryAuthorityInput): Observable<LibraryAuthorityRecord> {
    return this.http.post<LibraryAuthorityRecord>(`${this.config.baseUrl}/library/authorities`, input);
  }

  updateLibraryAuthority(authorityId: string, input: LibraryAuthorityInput): Observable<LibraryAuthorityRecord> {
    return this.http.put<LibraryAuthorityRecord>(`${this.config.baseUrl}/library/authorities/${authorityId}`, input);
  }

  deleteLibraryAuthority(authorityId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/authorities/${authorityId}`);
  }

  lookupLibraryAuthority(type: LibraryAuthorityType, query: string): Observable<LibraryAuthorityLookupResult[]> {
    const params = new URLSearchParams({ type, q: query });
    return this.http.get<{ results: LibraryAuthorityLookupResult[] }>(`${this.config.baseUrl}/library/authorities/lookup?${params.toString()}`).pipe(
      map((response) => response.results),
    );
  }

  createLibraryBranch(input: LibraryBranchInput): Observable<LibraryBranchRecord> {
    return this.http.post<LibraryBranchRecord>(`${this.config.baseUrl}/library/branches`, input);
  }

  updateLibraryBranch(branchId: string, input: LibraryBranchInput): Observable<LibraryBranchRecord> {
    return this.http.put<LibraryBranchRecord>(`${this.config.baseUrl}/library/branches/${branchId}`, input);
  }

  deleteLibraryBranch(branchId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/branches/${branchId}`);
  }

  createLibraryBranchTransfer(input: LibraryBranchTransferInput): Observable<LibraryBranchTransferRecord> {
    return this.http.post<LibraryBranchTransferRecord>(`${this.config.baseUrl}/library/branch-transfers`, input);
  }

  completeLibraryBranchTransfer(transferId: string): Observable<LibraryBranchTransferRecord> {
    return this.http.put<LibraryBranchTransferRecord>(`${this.config.baseUrl}/library/branch-transfers/${transferId}/complete`, {});
  }

  cancelLibraryBranchTransfer(transferId: string): Observable<LibraryBranchTransferRecord> {
    return this.http.put<LibraryBranchTransferRecord>(`${this.config.baseUrl}/library/branch-transfers/${transferId}/cancel`, {});
  }

  createLibraryBudget(input: LibraryBudgetInput): Observable<LibraryBudgetRecord> {
    return this.http.post<LibraryBudgetRecord>(`${this.config.baseUrl}/library/budgets`, input);
  }

  updateLibraryBudget(budgetId: string, input: LibraryBudgetInput): Observable<LibraryBudgetRecord> {
    return this.http.put<LibraryBudgetRecord>(`${this.config.baseUrl}/library/budgets/${budgetId}`, input);
  }

  deleteLibraryBudget(budgetId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/budgets/${budgetId}`);
  }

  createLibraryOrder(input: LibraryOrderInput): Observable<LibraryOrderRecord> {
    return this.http.post<LibraryOrderRecord>(`${this.config.baseUrl}/library/orders`, input);
  }

  updateLibraryOrder(orderId: string, input: LibraryOrderInput): Observable<LibraryOrderRecord> {
    return this.http.put<LibraryOrderRecord>(`${this.config.baseUrl}/library/orders/${orderId}`, input);
  }

  deleteLibraryOrder(orderId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/orders/${orderId}`);
  }

  receiveLibraryOrder(orderId: string, branchId: string | null): Observable<LibraryOrderRecord> {
    return this.http.put<LibraryOrderRecord>(`${this.config.baseUrl}/library/orders/${orderId}/receive`, { branchId });
  }

  createLibrarySubscription(input: LibrarySubscriptionInput): Observable<LibrarySubscriptionRecord> {
    return this.http.post<LibrarySubscriptionRecord>(`${this.config.baseUrl}/library/subscriptions`, input);
  }

  updateLibrarySubscription(subscriptionId: string, input: LibrarySubscriptionInput): Observable<LibrarySubscriptionRecord> {
    return this.http.put<LibrarySubscriptionRecord>(`${this.config.baseUrl}/library/subscriptions/${subscriptionId}`, input);
  }

  deleteLibrarySubscription(subscriptionId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/subscriptions/${subscriptionId}`);
  }

  createLegalDeposit(input: LegalDepositInput): Observable<LegalDepositRecord> {
    return this.http.post<LegalDepositRecord>(`${this.config.baseUrl}/library/legal-deposits`, input);
  }

  updateLegalDeposit(depositId: string, input: LegalDepositInput): Observable<LegalDepositRecord> {
    return this.http.put<LegalDepositRecord>(`${this.config.baseUrl}/library/legal-deposits/${depositId}`, input);
  }

  deleteLegalDeposit(depositId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/legal-deposits/${depositId}`);
  }

  createLibrarySerial(input: LibrarySerialInput): Observable<LibrarySerialRecord> {
    return this.http.post<LibrarySerialRecord>(`${this.config.baseUrl}/library/serials`, input);
  }

  updateLibrarySerial(serialId: string, input: LibrarySerialInput): Observable<LibrarySerialRecord> {
    return this.http.put<LibrarySerialRecord>(`${this.config.baseUrl}/library/serials/${serialId}`, input);
  }

  deleteLibrarySerial(serialId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/serials/${serialId}`);
  }

  createLibrarySerialIssue(input: LibrarySerialIssueInput): Observable<LibrarySerialIssueRecord> {
    return this.http.post<LibrarySerialIssueRecord>(`${this.config.baseUrl}/library/serial-issues`, input);
  }

  updateLibrarySerialIssue(issueId: string, input: LibrarySerialIssueInput): Observable<LibrarySerialIssueRecord> {
    return this.http.put<LibrarySerialIssueRecord>(`${this.config.baseUrl}/library/serial-issues/${issueId}`, input);
  }

  deleteLibrarySerialIssue(issueId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/serial-issues/${issueId}`);
  }

  createLibraryItemCopy(input: LibraryItemCopyInput): Observable<LibraryItemCopyRecord> {
    return this.http.post<LibraryItemCopyRecord>(`${this.config.baseUrl}/library/item-copies`, input);
  }

  updateLibraryItemCopy(copyId: string, input: LibraryItemCopyInput): Observable<LibraryItemCopyRecord> {
    return this.http.put<LibraryItemCopyRecord>(`${this.config.baseUrl}/library/item-copies/${copyId}`, input);
  }

  deleteLibraryItemCopy(copyId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/item-copies/${copyId}`);
  }

  createLibraryStockTake(input: LibraryStockTakeInput): Observable<{ stockTake: LibraryStockTakeRecord; entries: LibraryStockTakeEntryRecord[] }> {
    return this.http.post<{ stockTake: LibraryStockTakeRecord; entries: LibraryStockTakeEntryRecord[] }>(`${this.config.baseUrl}/library/stock-takes`, input);
  }

  completeLibraryStockTake(stockTakeId: string): Observable<void> {
    return this.http.put<void>(`${this.config.baseUrl}/library/stock-takes/${stockTakeId}/complete`, {});
  }

  deleteLibraryStockTake(stockTakeId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/stock-takes/${stockTakeId}`);
  }

  updateLibraryStockTakeEntryResult(entryId: string, result: LibraryStockTakeEntryResult): Observable<{ entry: LibraryStockTakeEntryRecord; updatedCopy: LibraryItemCopyRecord | null }> {
    return this.http.put<{ entry: LibraryStockTakeEntryRecord; updatedCopy: LibraryItemCopyRecord | null }>(`${this.config.baseUrl}/library/stock-take-entries/${entryId}`, { result });
  }

  createLibraryDigitalRepositoryItem(input: LibraryDigitalRepositoryItemInput): Observable<LibraryDigitalRepositoryItemRecord> {
    return this.http.post<LibraryDigitalRepositoryItemRecord>(`${this.config.baseUrl}/library/digital-repository`, input);
  }

  updateLibraryDigitalRepositoryItem(itemId: string, input: LibraryDigitalRepositoryItemInput): Observable<LibraryDigitalRepositoryItemRecord> {
    return this.http.put<LibraryDigitalRepositoryItemRecord>(`${this.config.baseUrl}/library/digital-repository/${itemId}`, input);
  }

  createLibraryAnnouncement(input: LibraryAnnouncementInput): Observable<LibraryAnnouncementRecord> {
    return this.http.post<LibraryAnnouncementRecord>(`${this.config.baseUrl}/library/announcements`, input);
  }

  updateLibraryAnnouncement(announcementId: string, input: LibraryAnnouncementInput): Observable<LibraryAnnouncementRecord> {
    return this.http.put<LibraryAnnouncementRecord>(`${this.config.baseUrl}/library/announcements/${announcementId}`, input);
  }

  deleteLibraryAnnouncement(announcementId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/announcements/${announcementId}`);
  }

  createLibraryCalendarEvent(input: LibraryCalendarEventInput): Observable<LibraryCalendarEventRecord> {
    return this.http.post<LibraryCalendarEventRecord>(`${this.config.baseUrl}/library/calendar-events`, input);
  }

  updateLibraryCalendarEvent(eventId: string, input: LibraryCalendarEventInput): Observable<LibraryCalendarEventRecord> {
    return this.http.put<LibraryCalendarEventRecord>(`${this.config.baseUrl}/library/calendar-events/${eventId}`, input);
  }

  deleteLibraryCalendarEvent(eventId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/calendar-events/${eventId}`);
  }

  deleteLibraryDigitalRepositoryItem(itemId: string): Observable<void> {
    return this.http.delete<void>(`${this.config.baseUrl}/library/digital-repository/${itemId}`);
  }

  getLibraryHelpTickets(): Observable<LibraryHelpTicketRecord[]> {
    return this.http.get<LibraryHelpTicketRecord[]>(`${this.config.baseUrl}/library/help/tickets`);
  }

  createLibraryHelpTicket(input: LibraryHelpTicketInput): Observable<LibraryHelpTicketRecord> {
    return this.http.post<LibraryHelpTicketRecord>(`${this.config.baseUrl}/library/help/tickets`, input);
  }

  replyToLibraryHelpTicket(ticketId: string, body: string): Observable<LibraryHelpTicketRecord> {
    return this.http.post<LibraryHelpTicketRecord>(`${this.config.baseUrl}/library/help/tickets/${ticketId}/replies`, { body });
  }

  setLibraryHelpTicketStatus(ticketId: string, status: 'open' | 'resolved'): Observable<LibraryHelpTicketRecord> {
    return this.http.put<LibraryHelpTicketRecord>(`${this.config.baseUrl}/library/help/tickets/${ticketId}/status`, { status });
  }

  patchManagerState(patch: ManagerStatePatch): Observable<unknown> {
    return this.http.put(`${this.config.baseUrl}/manager-state`, patch);
  }

  postManagerMessage(message: ManagerMessage): Observable<ManagerMessage> {
    return this.http.post<ManagerMessage>(`${this.config.baseUrl}/manager-messages`, message);
  }

  getManagerMessages(): Observable<ManagerMessage[]> {
    return this.http.get<ManagerMessage[]>(`${this.config.baseUrl}/manager-messages`);
  }

  createExternalTrainingRequest(input: ExternalTrainingRequestCreateInput): Observable<ExternalTrainingRequestRecord> {
    return this.http.post<ExternalTrainingRequestRecord>(`${this.config.baseUrl}/external-training-requests`, input);
  }

  updateExternalTrainingRequest(input: ExternalTrainingRequestUpdateInput): Observable<ExternalTrainingRequestRecord> {
    return this.http.put<ExternalTrainingRequestRecord>(`${this.config.baseUrl}/external-training-requests/${input.requestId}`, input);
  }

  reviewExternalTrainingRequest(input: ExternalTrainingRequestReviewInput): Observable<ExternalTrainingRequestRecord> {
    return this.http.put<ExternalTrainingRequestRecord>(`${this.config.baseUrl}/external-training-requests/${input.requestId}/review`, input);
  }

  attachExternalTrainingRequestDocuments(input: ExternalTrainingRequestDocumentsInput): Observable<ExternalTrainingRequestRecord> {
    return this.http.put<ExternalTrainingRequestRecord>(`${this.config.baseUrl}/external-training-requests/${input.requestId}/documents`, input);
  }

  getAssignmentSubmissions(): Observable<AssignmentSubmissionRecord[]> {
    return this.http.get<AssignmentSubmissionRecord[]>(`${this.config.baseUrl}/assignment-submissions`);
  }

  upsertAssignmentSubmission(submission: AssignmentSubmissionRecord): Observable<AssignmentSubmissionRecord> {
    return this.http.post<AssignmentSubmissionRecord>(`${this.config.baseUrl}/assignment-submissions`, submission);
  }

  upsertQuizSubmission(submission: QuizSubmissionRecord): Observable<QuizSubmissionRecord> {
    return this.http.post<QuizSubmissionRecord>(`${this.config.baseUrl}/quiz-submissions`, submission);
  }

  // Grades a quiz attempt server-side — the server looks up the offering's own copy of the
  // questions/answer key and returns the resulting attempt; this never sends (and the server
  // never trusts) a passed/score value computed here.
  gradeQuizAttempt(studentId: string, offeringId: string, contentItemId: string, answers: QuizSubmissionAnswer[]): Observable<StudentAssessmentAttempt> {
    return this.http.post<StudentAssessmentAttempt>(
      `${this.config.baseUrl}/students/${studentId}/quiz-attempts/${contentItemId}`,
      { offeringId, answers },
    );
  }

  upsertMentorshipSubmission(submission: MentorshipSubmissionRecord): Observable<MentorshipSubmissionRecord> {
    return this.http.post<MentorshipSubmissionRecord>(`${this.config.baseUrl}/mentorship-submissions`, submission);
  }

  upsertSurveySubmission(submission: SurveySubmissionRecord): Observable<SurveySubmissionRecord> {
    return this.http.post<SurveySubmissionRecord>(`${this.config.baseUrl}/survey-submissions`, submission);
  }
}