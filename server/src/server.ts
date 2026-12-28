import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { unzipSync } from 'fflate';
import { z } from 'zod';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getStorage } from 'firebase-admin/storage';
import { createDefaultData } from './default-data.js';
import { buildAdministratorDirectory, createLmsRepository, isCallerTheApprover, isOfferingDeadlinePassedForStudent, KpiApprovalAuthorizationError, maskAssessmentAnswerKey, type LmsRepository, type ResolvedRoleEntry } from './repository.js';
import { PasswordResetEmailService } from './email-service.js';
import { isStrongPassword, passwordPolicyMessage } from './auth-utils.js';
import {
  resolveCompanyIdsForLoginIdentifier,
  resolveCompanyIdForPasswordResetToken,
  getCompanyRecord,
  getCompanyRecordBySlug,
  getCompanyUrlSlug,
  getCompanySubscriptionContext,
  getCompanyPlan,
  getCompanyUsage,
  getPlatformBranding,
  generateUniqueCertificateSerial,
  recordCertificateSerial,
  lookupCertificateSerial,
} from './platform-repository.js';
import { createSuperAdminRouter } from './super-admin-routes.js';
import {
  searchInterlibraryNetwork,
  createInterlibraryLoanRequest,
  listInterlibraryLoanRequestsForCompany,
  decideInterlibraryLoanRequest,
  markInterlibraryLoanSent,
  markInterlibraryLoanReturned,
  closeInterlibraryLoanRequest,
  cancelInterlibraryLoanRequest,
  getActiveOutgoingInterlibraryLoanCounts,
} from './interlibrary-loan-repository.js';
import { isFeatureAllowedForPlan, type GatedFeature } from './plan-features.js';
import type { AuditLogRecordInput, AuthAccountRecord, CertificateVerificationResult, EnrollmentStudentRecord, InterlibraryLoanRequestRecord, IssuedCertificateRecord, SubscriptionPlan } from './contracts.js';
import { renderCourseCompletionCertificatePdf } from './certificate-pdf.js';

// Augments Express's Request with the per-request state the middleware chain below attaches
// after decoding the caller's JWT: their identity (including which company they belong to), a
// repository instance already scoped to that company's Firestore document, and that company's
// subscription plan (for the plan-feature gates in plan-features.ts). Every route handler that
// used to read a module-level `repository` singleton now reads `request.repository` instead —
// see attachRequestContext.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      authIdentity?: AuthenticatedIdentity | null;
      repository?: LmsRepository;
      companyPlan?: SubscriptionPlan;
      // Whether this company's plan is exactly 'library' — see requireLibraryManagement and
      // SubscriptionPlan's own comment in contracts.ts. Derived purely from companyPlan, not an
      // independent toggle.
      libraryManagementEnabled?: boolean;
    }
  }
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

// Prefer an explicitly configured app URL, but fall back to request origin
// so hosted deployments behind Firebase rewrites do not produce localhost links.
const configuredAppBaseUrl = process.env['LMS_APP_BASE_URL']?.trim();
const appBaseUrl = configuredAppBaseUrl?.replace(/\/$/, '') || 'http://localhost:4200';
const isHostedRuntime = Boolean(process.env['K_SERVICE'] || process.env['FUNCTION_TARGET'] || process.env['FUNCTION_NAME']);

function resolveAppBaseUrl(request?: express.Request): string {
  if (configuredAppBaseUrl) {
    return appBaseUrl;
  }

  if (!request) {
    return appBaseUrl;
  }

  const forwardedProtoHeader = request.headers['x-forwarded-proto'];
  const forwardedHostHeader = request.headers['x-forwarded-host'];
  const forwardedProto = typeof forwardedProtoHeader === 'string'
    ? forwardedProtoHeader.split(',')[0]?.trim()
    : undefined;
  const forwardedHost = typeof forwardedHostHeader === 'string'
    ? forwardedHostHeader.split(',')[0]?.trim()
    : undefined;

  const protocol = forwardedProto || request.protocol;
  const host = forwardedHost || request.get('host');

  if (!host) {
    return appBaseUrl;
  }

  return `${protocol}://${host}`.replace(/\/$/, '');
}
const defaultAllowedOrigins = isHostedRuntime
  ? 'https://skillsconnect-f2275.web.app,https://skillsconnect-f2275.firebaseapp.com,https://skillsconnect-sa.co.za'
  : 'http://localhost:4200,https://skillsconnect-f2275.web.app,https://skillsconnect-f2275.firebaseapp.com,https://skillsconnect-sa.co.za';

const allowedOrigins = new Set(
  (process.env['LMS_ALLOWED_ORIGINS'] || defaultAllowedOrigins)
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)
);

const corsOptions: cors.CorsOptions = {
  origin(requestOrigin, callback) {
    // Allow server-to-server requests (no Origin header) and listed browser origins.
    if (!requestOrigin || allowedOrigins.has(requestOrigin)) {
      callback(null, true);
    } else {
      callback(new Error(`CORS: Origin '${requestOrigin}' is not allowed.`));
    }
  },
  credentials: false,
};

export const app = express();
app.use(helmet());
const emailService = new PasswordResetEmailService();
const port = Number(process.env['PORT'] || process.env['LMS_API_PORT'] || 3000);
const jwtSecret = requireEnv('LMS_JWT_SECRET');
const jwtExpiresIn = '12h';

// Routes that do not require a JWT token.
const publicPaths = new Set([
  '/health',
  '/api/health',
  '/api/branding',
  '/api/auth/login',
  '/api/auth/resolve-roles',
  // The second step of an MFA-gated login — no bearer token exists yet at this point (that's the
  // whole reason it's a separate step), so this has to be public too. It authenticates itself via
  // the short-lived challengeToken the resolve-roles step issued (verified inside the route
  // handler, same jwtSecret, not via requireAuth's Authorization-header check).
  '/api/auth/mfa/verify',
  '/api/auth/sso/microsoft/start',
  '/api/auth/sso/microsoft/callback',
  '/api/auth/password-reset/request',
  '/api/auth/password-reset/validate',
  '/api/auth/password-reset/confirm',
  '/api/platform/auth/login',
  '/api/platform/auth/password-reset/request',
  '/api/platform/auth/password-reset/validate',
  '/api/platform/auth/password-reset/confirm',
]);

// GET /api/companies/:slug/branding (server.ts, above) is the one public route with a wildcard
// URL segment publicPaths' plain Set can't hold — narrowly matched (not just startsWith
// '/api/companies/') so nothing else ever added under that prefix is accidentally made public by
// this check.
function isPublicCompanyBrandingPath(path: string): boolean {
  return /^\/api\/companies\/[^/]+\/branding$/.test(path);
}

// GET /api/certificates/verify/:serialNumber (server.ts, below) — the one public, unauthenticated
// way to confirm a certificate is real (see CertificateVerificationResult in contracts.ts). Same
// reasoning as isPublicCompanyBrandingPath above: a plain publicPaths.has() string can't match a
// route with a :serialNumber param, so it needs its own narrow pattern rather than making anything
// else under /api/certificates/ accidentally public.
function isPublicCertificateVerifyPath(path: string): boolean {
  return /^\/api\/certificates\/verify\/[^/]+$/.test(path);
}

function requireAuth(request: express.Request, response: express.Response, next: express.NextFunction) {
  // Publicly readable uploaded files do not require auth.
  if (
    publicPaths.has(request.path)
    || request.path.startsWith('/api/files/')
    || request.path.startsWith('/api/storage/scorm')
    || isPublicCompanyBrandingPath(request.path)
    || isPublicCertificateVerifyPath(request.path)
  ) {
    next();
    return;
  }
  const authHeader = request.headers['authorization'];
  const token = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
    ? authHeader.slice(7)
    : null;
  if (!token) {
    response.status(401).json({ message: 'Authentication required. Please log in.' });
    return;
  }
  try {
    jwt.verify(token, jwtSecret);
    next();
  } catch {
    response.status(401).json({ message: 'Your session has expired. Please log in again.' });
  }
}

type AuthenticatedIdentity = { role: string; username: string; email: string; studentId: string | null; companyId: string | null };

// Decodes the caller's JWT. Called exactly once per request, by attachRequestContext below —
// every route handler and helper instead reads the cached result off request.authIdentity via
// getAuthenticatedIdentity/readAuthenticatedSessionPayload (previously these two, plus requireAuth
// itself, each independently re-verified the token).
function decodeAuthenticatedIdentity(request: express.Request): AuthenticatedIdentity | null {
  const authHeader = request.headers['authorization'];
  const token = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
    ? authHeader.slice(7)
    : null;

  if (!token) {
    return null;
  }

  try {
    const decoded = jwt.verify(token, jwtSecret);
    if (typeof decoded !== 'object' || decoded === null) {
      return null;
    }

    const payload = decoded as { role?: unknown; username?: unknown; email?: unknown; studentId?: unknown; companyId?: unknown };
    return {
      role: typeof payload.role === 'string' ? payload.role : '',
      username: typeof payload.username === 'string' ? payload.username : '',
      email: typeof payload.email === 'string' ? payload.email : '',
      // Tokens issued before this claim existed won't have it — callers that check student
      // ownership must fall back to another signal (e.g. matching email) when this is null.
      studentId: typeof payload.studentId === 'string' && payload.studentId ? payload.studentId : null,
      // Same story as studentId: absent on any token issued before the multi-tenant retrofit
      // shipped. attachRequestContext treats that as an expired session (see below) rather than
      // letting a route run with no company context at all.
      companyId: typeof payload.companyId === 'string' && payload.companyId ? payload.companyId : null,
    };
  } catch {
    return null;
  }
}

// Runs once per request, right after requireAuth, for every non-public path. Resolves the
// caller's company-scoped repository from their JWT's companyId claim and rejects requests for a
// company whose subscription isn't active (fail-closed on anything other than exactly 'active'
// and not yet past its end date — see isCompanySubscriptionActive). Public paths are skipped
// entirely: those routes (login, password-reset, SSO, ...) have no token yet and resolve their
// own company via platform-repository.ts's collection-group lookups instead.
async function attachRequestContext(request: express.Request, response: express.Response, next: express.NextFunction) {
  // /api/platform/* carries its own, entirely separate auth (a Super Admin token has no
  // companyId at all — see super-admin-routes.ts's own requireSuperAdmin) — this middleware's
  // company-scoping logic doesn't apply there and must not run against those tokens.
  if (
    publicPaths.has(request.path)
    || request.path.startsWith('/api/files/')
    || request.path.startsWith('/api/storage/scorm')
    || request.path.startsWith('/api/platform/')
    || isPublicCompanyBrandingPath(request.path)
    || isPublicCertificateVerifyPath(request.path)
  ) {
    next();
    return;
  }

  const identity = decodeAuthenticatedIdentity(request);
  request.authIdentity = identity;

  if (!identity?.companyId) {
    // requireAuth (registered just before this middleware) already rejected any request with a
    // missing/invalid/expired token, so the only way to reach here without a companyId is a token
    // issued before that claim existed — i.e. every session from before this retrofit shipped.
    // Force a clean re-login rather than let a route handler run with no request.repository.
    response.status(401).json({ message: 'Your session has expired. Please log in again.' });
    return;
  }

  const { active, plan, libraryManagementEnabled } = await getCompanySubscriptionContext(identity.companyId);
  if (!active) {
    // reason is a stable field the client's interceptor matches on (see lms-auth.interceptor.ts)
    // to force a logout-with-explanation instead of leaving an already-open session showing
    // increasingly stale data forever — message text alone isn't safe to match against.
    response.status(403).json({ message: "This company's SkillsConnect subscription is not active. Please contact your administrator.", reason: 'subscription-inactive' });
    return;
  }

  request.repository = createLmsRepository(identity.companyId);
  request.companyPlan = plan;
  request.libraryManagementEnabled = libraryManagementEnabled;
  next();
}

// Applied to the write-side routes for each plan-gated feature (see plan-features.ts) —
// registered as normal Express middleware alongside requireAdministrator/requireRole etc.,
// after attachRequestContext has already set request.companyPlan.
function requirePlanFeature(feature: GatedFeature) {
  return (request: express.Request, response: express.Response, next: express.NextFunction) => {
    if (!request.companyPlan || !isFeatureAllowedForPlan(request.companyPlan, feature)) {
      response.status(403).json({ message: 'This feature is not included in your company\'s current plan.' });
      return;
    }

    next();
  };
}

// The entire Library Management module is gated on its own plan tier, not plan-features.ts's
// per-feature gates — see SubscriptionPlan's own comment in contracts.ts and
// getCompanySubscriptionContext/attachRequestContext above.
function requireLibraryManagement(request: express.Request, response: express.Response, next: express.NextFunction) {
  if (!request.libraryManagementEnabled) {
    response.status(403).json({ message: 'Library Management requires the Library plan.' });
    return;
  }

  next();
}

// requireAuth only proves the caller has SOME valid session — it never checks role or ownership.
// Route handlers that touch another user's data or a manager/admin-only action must call this
// themselves and check the result; do not assume being logged in is enough authorization.
function getAuthenticatedIdentity(request: express.Request): AuthenticatedIdentity | null {
  return request.authIdentity ?? null;
}

function requireRole(...allowedRoles: string[]) {
  return (request: express.Request, response: express.Response, next: express.NextFunction) => {
    const identity = getAuthenticatedIdentity(request);

    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }

    if (!allowedRoles.includes(identity.role)) {
      response.status(403).json({ message: 'You do not have permission to perform this action.' });
      return;
    }

    next();
  };
}

const requireAdministrator = requireRole('administrator');
const requireManagerOrAdministrator = requireRole('administrator', 'training-manager');
const requireTrainingManager = requireRole('training-manager');

async function isOwnStudentRecord(repository: LmsRepository, studentId: string, identity: AuthenticatedIdentity): Promise<boolean> {
  // Prefer the studentId claim: it's the session's actual linked student record, set at login.
  if (identity.studentId === studentId) {
    return true;
  }

  // Falls back to an email match against the roster whenever the claim doesn't directly match —
  // both when there's no claim at all (tokens issued before this claim existed), and when the
  // claim itself has simply gone stale (e.g. an admin recreated this student's roster entry,
  // under a new id, sometime after the session was issued). Without this fallback, a stale claim
  // would make the server reject a student's own legitimate write to their current, correct
  // record purely because it doesn't match an outdated id still sitting in their token — the
  // client resolves the same way (see matchedKpiStudentId in student-profile.component.ts), so
  // this keeps the two in agreement instead of one trusting the claim and the other not.
  const data = await repository.read();
  const normalizedEmail = identity.email.trim().toLowerCase();
  const matchingStudents = data.students.filter((entry) => entry.email.trim().toLowerCase() === normalizedEmail);
  // Only trust this fallback when the email unambiguously identifies exactly one student — if
  // two students happen to share an email (possible for data predating checkDuplicateStudentEmails
  // in this same file), either one's own valid login could otherwise pass this ownership check
  // for the OTHER one's record, since a bare id-match-then-compare-email doesn't verify the email
  // is actually unique to that one id.
  return matchingStudents.length === 1 && matchingStudents[0].id === studentId;
}

// A succession role's ownerManagerId is the flagging manager's own EnrollmentStudentRecord id
// (their team is every student whose lineManagerId points back at that id) — same email-match
// resolution as the client's currentManagerStudentId (training-manager-data.service.ts) and
// isOwnStudentRecord's fallback above, not the unrelated trainingManagers/approving-manager pool.
async function resolveOwnManagerStudentId(repository: LmsRepository, identity: AuthenticatedIdentity): Promise<string | null> {
  if (identity.role !== 'training-manager') {
    return null;
  }

  const data = await repository.read();
  const email = identity.email.trim().toLowerCase();
  // Refuse to guess when ambiguous — same "never resolve an arbitrary match" philosophy as
  // syncLinkedAuthAccounts in repository.ts. Picking an arbitrary match here would let one
  // manager's login resolve to a DIFFERENT manager's student record, gaining ownerManagerId-gated
  // access (create/edit/withdraw) over that other manager's succession roles and nominations.
  const matchingStudents = data.students.filter((student) => student.email.trim().toLowerCase() === email);
  return matchingStudents.length === 1 ? matchingStudents[0].id : null;
}

// Admin is fully view-only for succession planning — only the role's own flagging manager may
// create/edit/withdraw its nominations or unflag it.
async function isOwnManagedRole(repository: LmsRepository, roleId: string, identity: AuthenticatedIdentity): Promise<boolean> {
  const [role, ownManagerId] = await Promise.all([
    repository.getSuccessionRole(roleId),
    resolveOwnManagerStudentId(repository, identity),
  ]);

  return Boolean(role && ownManagerId && role.ownerManagerId === ownManagerId);
}

// Scopes a training manager's single-learner actions (view/edit/delete a specific student's
// profile, IDP, KPIs, course assignment, ...) to their own team — an administrator keeps full
// company-wide access, same as every other admin-vs-manager split in this file. A manager's
// "team" is every student whose lineManagerId points back at their own EnrollmentStudentRecord id
// (see resolveOwnManagerStudentId's own comment) — the exact same definition the client's own
// myTeam() (training-manager-profile.component.ts) builds the Succession Planning team list from.
// Before this existed, routes guarded by nothing more than "role is administrator or
// training-manager" let any training manager read, edit, or delete ANY student in the company —
// including another manager's own team members — not just their own.
async function isOwnManagedStudent(repository: LmsRepository, studentId: string, identity: AuthenticatedIdentity): Promise<boolean> {
  if (identity.role === 'administrator') {
    return true;
  }

  if (identity.role !== 'training-manager') {
    return false;
  }

  const [ownManagerId, data] = await Promise.all([
    resolveOwnManagerStudentId(repository, identity),
    repository.read(),
  ]);

  if (!ownManagerId) {
    return false;
  }

  const targetStudent = data.students.find((entry) => entry.id === studentId);
  return Boolean(targetStudent && targetStudent.lineManagerId === ownManagerId);
}

function readAuthenticatedSessionPayload(request: express.Request) {
  return request.authIdentity ?? null;
}

function fallbackSwitchableRolesForRole(role: string): Array<'administrator' | 'training-manager' | 'student'> {
  if (role === 'administrator') {
    return ['training-manager', 'student'];
  }

  if (role === 'training-manager') {
    return ['student'];
  }

  return [];
}

function routeForTargetRole(targetRole: 'administrator' | 'training-manager' | 'student') {
  switch (targetRole) {
    case 'administrator':
      return '/admin-profile';
    case 'training-manager':
      return '/training-manager-profile';
    default:
      return '/student-profile';
  }
}

function fallbackRoleResolution(
  payload: { role: string; username: string; email: string },
  targetRole: 'administrator' | 'training-manager' | 'student',
) {
  const allowedTargets = fallbackSwitchableRolesForRole(payload.role);
  if (!allowedTargets.includes(targetRole)) {
    return null;
  }

  return {
    role: targetRole,
    route: routeForTargetRole(targetRole),
    username: payload.username,
    email: payload.email,
    studentId: undefined,
  };
}


const trainingAssessmentChoiceSchema = z.object({
  text: z.string(),
  points: z.number(),
  isCorrect: z.boolean(),
});

const trainingMatchingPairSchema = z.object({
  prompt: z.string(),
  answer: z.string(),
});

const videoCheckpointChoiceSchema = z.object({
  id: z.string().min(1),
  text: z.string(),
  isCorrect: z.boolean(),
});

const videoCheckpointSchema = z.object({
  id: z.string().min(1),
  timestampSeconds: z.number().nonnegative(),
  prompt: z.string(),
  questionType: z.enum(['Multiple Choice', 'True or False']),
  choices: z.array(videoCheckpointChoiceSchema),
});

const trainingAssessmentQuestionSchema = z.object({
  id: z.string().optional(),
  prompt: z.string(),
  questionType: z.enum(['Multiple Choice', 'Short Answer', 'Long Answer', 'Document Upload', 'True or False', 'Matching']),
  points: z.number(),
  choices: z.array(trainingAssessmentChoiceSchema),
  matchingPairs: z.array(trainingMatchingPairSchema),
  dragAndDropEnabled: z.boolean(),
  attachmentFileName: z.string(),
  attachmentDataUrl: z.string().optional(),
});

const surveyQuestionOptionSchema = z.object({
  text: z.string(),
});

const surveyQuestionSchema = z.object({
  id: z.string().min(1),
  prompt: z.string(),
  questionType: z.enum(['Choice', 'Checkboxes', 'Text', 'Rating', 'Date', 'File Upload']),
  required: z.boolean(),
  options: z.array(surveyQuestionOptionSchema),
  allowLongAnswer: z.boolean(),
  ratingScale: z.number().int().min(2).max(10),
});

const trainingContentItemSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(['Video', 'Assessment', 'Document', 'Scorm', 'Survey']),
  title: z.string().min(1),
  assessmentType: z.enum(['Quiz', 'Assignment', 'Mentorship', 'Read and Acknowledge']).nullable(),
  passMarkPercentage: z.number().int().min(1).max(100).optional(),
  maxAttempts: z.number().int().min(1).optional(),
  resourceLink: z.string(),
  uploadedFileName: z.string(),
  uploadedFileDataUrl: z.string().optional(),
  convertedPdfUrl: z.string().optional(),
  requiresAcknowledgement: z.boolean().optional(),
  allowDownload: z.boolean().optional(),
  durationSeconds: z.number().min(0).optional(),
  questions: z.array(trainingAssessmentQuestionSchema),
  surveyQuestions: z.array(surveyQuestionSchema),
  checkpoints: z.array(videoCheckpointSchema).optional(),
});

// category/description are only required unless the course is survey-only (every content item
// kind 'Survey') — enforced here via superRefine rather than a blanket .min(1), which had
// previously relaxed the requirement for EVERY course kind, not just survey-only ones (a bug:
// a direct API call could save a Video/Document/Assessment course with a blank category or
// description, since only the client-side Validators in admin-profile.component.ts were still
// enforcing it). See the matching isSurveyOnlyCourse() there and the surveyOnly check in
// training-manager-data.service.ts createOffering/updateOffering — all three must agree.
function isSurveyOnlyContentItems(contentItems: { kind: string }[] | undefined): boolean {
  return Boolean(contentItems && contentItems.length > 0 && contentItems.every((item) => item.kind === 'Survey'));
}

function requireCategoryAndDescriptionUnlessSurveyOnly(
  value: { category: string; description: string; contentItems?: { kind: string }[] },
  ctx: z.RefinementCtx,
) {
  if (isSurveyOnlyContentItems(value.contentItems)) {
    return;
  }

  if (!value.category.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['category'], message: 'Category is required.' });
  }

  if (!value.description.trim()) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['description'], message: 'Description is required.' });
  }
}

const trainingOfferingSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  type: z.enum(['Course', 'Programme']),
  category: z.string(),
  description: z.string(),
  completionDeadline: z.string(),
  thumbnailDataUrl: z.string().nullable(),
  contentItems: z.array(trainingContentItemSchema),
  createdOn: z.string().min(1),
  status: z.enum(['Published', 'Draft']),
  // Links to a TrainingProgrammeRecord — see the field's own comment in contracts.ts for why
  // this is unrelated to `type` above.
  trainingProgrammeId: z.string().optional(),
  durationHours: z.number().nonnegative().optional(),
  certificateEnabled: z.boolean().optional(),
}).superRefine(requireCategoryAndDescriptionUnlessSurveyOnly);

const trainingOfferingUpdateSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  type: z.enum(['Course', 'Programme']),
  category: z.string(),
  description: z.string(),
  // Legacy/frozen — omitted means "leave the current value alone" (see contracts.ts).
  completionDeadline: z.string().optional(),
  status: z.enum(['Published', 'Draft']),
  thumbnailDataUrl: z.string().nullable(),
  contentItems: z.array(trainingContentItemSchema).optional(),
  trainingProgrammeId: z.string().optional(),
  durationHours: z.number().nonnegative().optional(),
  certificateEnabled: z.boolean().optional(),
}).superRefine(requireCategoryAndDescriptionUnlessSurveyOnly);

const assignmentSubmissionSchema = z.object({
  id: z.string().min(1),
  studentId: z.string().min(1),
  studentName: z.string().min(1),
  studentEmail: z.string().min(1),
  courseId: z.string().min(1).optional(),
  offeringId: z.string().min(1),
  offeringTitle: z.string().min(1),
  assessmentId: z.string().min(1).optional(),
  assessmentStepId: z.string().min(1).optional(),
  assessmentTitle: z.string().min(1),
  questionType: z.enum(['Short Answer', 'Long Answer', 'Document Upload']),
  responseText: z.string(),
  documentFileName: z.string(),
  // A short Storage URL (see uploadFileBase64/the /storage/upload-base64 route the client now
  // uploads through first), never the raw file — capped defensively well below any realistic URL
  // length so a client sending the raw base64 data: URL this field used to hold gets a clean 400
  // instead of risking a Firestore write failure past its 1 MiB document limit for anything but a
  // tiny file.
  documentDataUrl: z.string().max(2000),
  possiblePoints: z.number(),
  attemptsUsed: z.number().int().min(1).optional(),
  awardedPoints: z.number().nullable(),
  submittedAt: z.string().min(1),
  status: z.enum(['Pending Review', 'Approved', 'Needs Revision']),
  reviewerName: z.string().nullable(),
  reviewerFeedback: z.string(),
  reviewedAt: z.string().nullable(),
  // Client-supplied assignedReviewerId is re-validated against buildAdministratorDirectory
  // server-side (see POST /api/assignment-submissions below) — name/email are never trusted
  // as sent; the server always overwrites them from the resolved account.
  assignedReviewerId: z.string().optional(),
  assignedReviewerName: z.string().optional(),
  assignedReviewerEmail: z.string().optional(),
});

const managerMessageReplySchema = z.object({
  id: z.string().min(1),
  sender: z.string().min(1),
  body: z.string(),
  time: z.string().min(1),
  authorType: z.enum(['manager', 'contact']),
  deliveryState: z.enum(['Sent', 'Delivered']).optional(),
});

const managerMessageSchema = z.object({
  id: z.string().min(1),
  sender: z.string().min(1),
  subject: z.string().min(1),
  preview: z.string(),
  body: z.string(),
  time: z.string().min(1),
  unread: z.boolean(),
  replies: z.array(managerMessageReplySchema),
});


const trainingManagerInputSchema = z.object({
  name: z.string().min(1),
  role: z.string(),
  team: z.string(),
  email: z.string().min(1),
});

const externalTrainingRequestSchema = z.object({
  id: z.string(),
  studentId: z.string().optional().default(''),
  studentName: z.string(),
  studentEmail: z.string(),
  courseName: z.string(),
  provider: z.string(),
  trainingType: z.enum(['Accredited', 'Workshop/Seminar', 'Informal Training', 'Short Course']),
  alignedToIdp: z.enum(['Yes', 'No']),
  trainingStartDate: z.string(),
  trainingEndDate: z.string(),
  courseCost: z.string(),
  additionalCostRequired: z.enum(['Yes', 'No']),
  travelCost: z.string(),
  examCost: z.string(),
  accommodationCost: z.string(),
  approvingManagerId: z.string(),
  approvingManagerName: z.string(),
  approvingManagerEmail: z.string(),
  invoiceFileName: z.string(),
  invoiceDataUrl: z.string(),
  brochureFileName: z.string(),
  brochureDataUrl: z.string(),
  proofOfPaymentFileName: z.string().optional().default(''),
  proofOfPaymentUrl: z.string().optional().default(''),
  certificateFileName: z.string().optional().default(''),
  certificateUrl: z.string().optional().default(''),
  status: z.enum(['Pending Review', 'Approved', 'Needs Revision']),
  submittedAt: z.string(),
  reviewerName: z.string().nullable(),
  reviewerFeedback: z.string(),
  reviewedAt: z.string().nullable(),
});

const externalTrainingRequestInputSchema = z.object({
  studentId: z.string().optional().default(''),
  studentName: z.string().min(1),
  studentEmail: z.string().min(1),
  courseName: z.string().min(1),
  provider: z.string().min(1),
  trainingType: z.enum(['Accredited', 'Workshop/Seminar', 'Informal Training', 'Short Course']),
  alignedToIdp: z.enum(['Yes', 'No']),
  trainingStartDate: z.string().min(1),
  trainingEndDate: z.string().min(1),
  courseCost: z.string().min(1),
  additionalCostRequired: z.enum(['Yes', 'No']),
  travelCost: z.string(),
  examCost: z.string(),
  accommodationCost: z.string(),
  approvingManagerId: z.string().min(1),
  invoiceFileName: z.string(),
  invoiceDataUrl: z.string(),
  brochureFileName: z.string(),
  brochureDataUrl: z.string(),
});

const externalTrainingRequestCreateSchema = externalTrainingRequestInputSchema.superRefine((value, context) => {
  if (value.additionalCostRequired === 'Yes') {
    if (!value.travelCost.trim()) {
      context.addIssue({ code: 'custom', message: 'Travel cost is required when additional costs are requested.', path: ['travelCost'] });
    }

    if (!value.examCost.trim()) {
      context.addIssue({ code: 'custom', message: 'Exam cost is required when additional costs are requested.', path: ['examCost'] });
    }

    if (!value.accommodationCost.trim()) {
      context.addIssue({ code: 'custom', message: 'Accommodation cost is required when additional costs are requested.', path: ['accommodationCost'] });
    }
  }
});

const externalTrainingRequestUpdateSchema = externalTrainingRequestInputSchema.extend({
  requestId: z.string().min(1),
}).superRefine((value, context) => {
  if (value.additionalCostRequired === 'Yes') {
    if (!value.travelCost.trim()) {
      context.addIssue({ code: 'custom', message: 'Travel cost is required when additional costs are requested.', path: ['travelCost'] });
    }

    if (!value.examCost.trim()) {
      context.addIssue({ code: 'custom', message: 'Exam cost is required when additional costs are requested.', path: ['examCost'] });
    }

    if (!value.accommodationCost.trim()) {
      context.addIssue({ code: 'custom', message: 'Accommodation cost is required when additional costs are requested.', path: ['accommodationCost'] });
    }
  }
});

const externalTrainingRequestReviewSchema = z.object({
  requestId: z.string().min(1),
  reviewerName: z.string().min(1),
  status: z.enum(['Pending Review', 'Approved', 'Needs Revision']),
  feedback: z.string().optional(),
  // Required only when approving a non-final chain step — see reviewExternalTrainingRequest.
  nextApproverId: z.string().optional(),
});

const externalTrainingRequestDocumentsSchema = z.object({
  requestId: z.string().min(1),
  invoiceFileName: z.string().optional(),
  invoiceDataUrl: z.string().optional(),
  proofOfPaymentFileName: z.string().optional(),
  proofOfPaymentUrl: z.string().optional(),
  certificateFileName: z.string().optional(),
  certificateUrl: z.string().optional(),
});
const mentorshipAssignmentSchema = z.object({
  id: z.string().min(1),
  menteeId: z.string().min(1),
  menteeName: z.string().min(1),
  menteeSurname: z.string().min(1),
  mentorshipStartDate: z.string().min(1),
  jobTitle: z.string(),
  mentorName: z.string(),
  mentorSurname: z.string(),
});

const mentorshipSubmissionSchema = z.object({
  id: z.string().min(1),
  studentId: z.string().min(1),
  studentName: z.string().min(1),
  studentEmail: z.string().min(1),
  courseId: z.string().min(1).optional(),
  offeringId: z.string().min(1),
  offeringTitle: z.string().min(1),
  assessmentId: z.string().min(1).optional(),
  assessmentStepId: z.string().min(1).optional(),
  assessmentTitle: z.string().min(1),
  mentorName: z.string().min(1),
  sessionDate: z.string().min(1),
  actionPlan: z.string().min(1),
  attemptsUsed: z.number().int().positive().optional(),
  submittedAt: z.string().min(1),
  status: z.enum(['Pending Review', 'Approved', 'Needs Revision']),
  reviewerName: z.string().nullable(),
  reviewerFeedback: z.string(),
  reviewedAt: z.string().nullable(),
});

const quizSubmissionMatchingResponseSchema = z.object({
  prompt: z.string().min(1),
  answer: z.string(),
});

const quizSubmissionAnswerSchema = z.object({
  questionId: z.string().min(1),
  prompt: z.string().min(1),
  questionType: z.string().min(1),
  responseText: z.string(),
  selectedOption: z.string(),
  matchingResponses: z.array(quizSubmissionMatchingResponseSchema),
});

const quizSubmissionSchema = z.object({
  id: z.string().min(1),
  studentId: z.string().min(1),
  studentName: z.string().min(1),
  studentEmail: z.string().min(1),
  courseId: z.string().min(1),
  courseTitle: z.string().min(1),
  assessmentId: z.string().min(1),
  assessmentTitle: z.string().min(1),
  answers: z.array(quizSubmissionAnswerSchema).min(1),
  attemptsUsed: z.number().int().min(1),
  passed: z.boolean(),
  scorePercentage: z.number(),
  scoreEarned: z.number(),
  scorePossible: z.number(),
  submittedAt: z.string().min(1),
});

const surveyAnswerSchema = z.object({
  questionId: z.string().min(1),
  prompt: z.string(),
  questionType: z.enum(['Choice', 'Checkboxes', 'Text', 'Rating', 'Date', 'File Upload']),
  selectedOptions: z.array(z.string()),
  textResponse: z.string(),
  ratingValue: z.number().nullable(),
  ratingScale: z.number().int().min(2).max(10).optional(),
  dateResponse: z.string(),
  fileName: z.string(),
  fileDataUrl: z.string(),
});

const surveySubmissionSchema = z.object({
  id: z.string().min(1),
  studentId: z.string().min(1),
  studentName: z.string().min(1),
  studentEmail: z.string().min(1),
  courseId: z.string().min(1).optional(),
  offeringId: z.string().min(1),
  offeringTitle: z.string().min(1),
  contentItemId: z.string().min(1),
  surveyTitle: z.string().min(1),
  answers: z.array(surveyAnswerSchema).min(1),
  submittedAt: z.string().min(1),
});

const enrollmentStudentRoleSchema = z.enum(['student', 'manager', 'training-manager'])
  .transform((role) => role === 'training-manager' ? 'manager' as const : role);

const enrollmentStudentSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  surname: z.string().min(1),
  group: z.string().min(1),
  dateEnrolled: z.string().min(1),
  deadlineDate: z.string().min(1),
  email: z.string().min(1),
  jobTitle: z.string(),
  idNumber: z.string(),
  activeStatus: z.enum(['Active', 'Inactive']),
  department: z.string().min(1),
  lineManager: z.string(),
  lineManagerId: z.string().optional(),
  status: z.enum(['Completed', 'In Progress', 'Not Yet Started']),
  assignedOfferingIds: z.array(z.string()),
  role: enrollmentStudentRoleSchema,
  isAdmin: z.boolean().optional().default(false),
  ofoCode: z.string().optional(),
  race: z.string().optional(),
  gender: z.string().optional(),
  municipality: z.string().optional(),
  dateOfBirth: z.string().optional(),
  nqfLevel: z.string().optional(),
  disability: z.enum(['Yes', 'No']).optional(),
  disabilityType: z.string().optional(),
  idDocumentFileName: z.string().optional(),
  idDocumentUrl: z.string().optional(),
  qualification: z.string().optional(),
  qualificationCertificateFileName: z.string().optional(),
  qualificationCertificateUrl: z.string().optional(),
  employmentType: z.enum(['Employed', 'Unemployed']).optional(),
  agreementDocumentFileName: z.string().optional(),
  agreementDocumentUrl: z.string().optional(),
});

const studentMessageReplySchema = z.object({
  id: z.string().min(1),
  sender: z.string().min(1),
  body: z.string(),
  time: z.string().min(1),
  authorType: z.enum(['student', 'contact']),
  deliveryState: z.enum(['Sent', 'Delivered']).optional(),
});

const studentMessageSchema = z.object({
  id: z.string().min(1),
  sender: z.string().min(1),
  subject: z.string().min(1),
  preview: z.string(),
  body: z.string(),
  time: z.string().min(1),
  unread: z.boolean(),
  replies: z.array(studentMessageReplySchema),
});

const studentNotificationSchema = z.object({
  id: z.string().min(1),
  badge: z.string().min(1),
  title: z.string().min(1),
  body: z.string().min(1),
  dateLabel: z.string().min(1),
  createdAt: z.string().optional(),
  unread: z.boolean(),
});

const studentCourseSchema = z.object({
  offeringId: z.string().optional(),
  name: z.string().min(1),
  progress: z.number().optional(),
  image: z.string().min(1),
  completed: z.boolean(),
  completedAt: z.string().optional(),
  description: z.string().min(1),
});

const studentProfileSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  idNumber: z.string(),
  // Not required (unlike name/email) — createDefaultStudentTemplate (default-data.ts) seeds a
  // brand-new student's age/contactNumber/address as 0/''/'' until they're actually filled in,
  // and ensureSwitchStudentProfile's auto-created "own student workspace" for an administrator/
  // training-manager never collects these at all (there's no enrollment form for it to come
  // from). Requiring >=1 here rejected every snapshot save for such a student — including every
  // autosave of their courses/badges/notifications — with no way to ever satisfy the requirement
  // short of manually editing a profile field nothing prompted them to fill in.
  age: z.number().min(0),
  contactNumber: z.string(),
  address: z.string(),
  department: z.string(),
  jobTitle: z.string(),
  joined: z.string().min(1),
  learningStreak: z.string().min(1),
  profileImageDataUrl: z.string().nullable(),
  profileImageUrl: z.string().nullable().optional().default(null),
  passwordUpdatedAt: z.string().min(1),
});

const mentorshipObjectiveEntrySchema = z.object({
  title: z.string(),
  date: z.string(),
  achievementDate: z.string(),
});

const mentorshipProgressEntrySchema = z.object({
  objectiveAchieved: z.string(),
  dateAchieved: z.string(),
});

const studentMentorshipProfileSchema = z.object({
  menteeName: z.string(),
  menteeSurname: z.string(),
  menteeJobTitle: z.string(),
  menteeQualification: z.string(),
  menteeExperience: z.string(),
  mentorName: z.string(),
  mentorSurname: z.string(),
  mentorJobTitle: z.string(),
  mentorQualification: z.string(),
  mentorExperience: z.string(),
});

const studentMentorshipObjectivesSchema = z.object({
  mentorshipGoals: z.array(mentorshipObjectiveEntrySchema),
  objectives: z.array(mentorshipObjectiveEntrySchema),
});

const studentMentorshipProgressReportSchema = z.object({
  dateOfMeeting: z.string(),
  objectivesAchieved: z.array(mentorshipProgressEntrySchema),
  mentorComments: z.string(),
});

const studentBadgeStateSchema = z.object({
  earnedBadgeIds: z.array(z.string()),
});

const studentCertificateLicenceSchema = z.object({
  id: z.string().min(1),
  certificationName: z.string().min(1),
  completionDate: z.string(),
  expiryDate: z.string(),
  fileName: z.string(),
  fileDataUrl: z.string(),
  fileUrl: z.string().nullable().optional(),
  source: z.enum(['manual', 'course-completion']).optional(),
  status: z.enum(['Active', 'Expired', 'Pending Renewal']),
  renewalRequired: z.enum(['Yes', 'No']),
  reminderNotification: z.enum(['Yes', 'No']),
  reminderDaysBeforeExpiry: z.number().int().min(0),
});

const studentAssessmentAttemptSchema = z.object({
  attemptsUsed: z.number().int().min(1),
  passed: z.boolean(),
  lastScorePercentage: z.number().min(0).max(100),
  lastScoreEarned: z.number().min(0),
  lastScorePossible: z.number().min(0),
  lastSubmittedAt: z.string().min(1),
});

const studentIdpEntrySchema = z.object({
  developmentNeed: z.string(),
  plannedAction: z.string(),
  supportRequired: z.string(),
  dateCaptured: z.string(),
  targetDate: z.string(),
  status: z.enum(['Not Started', 'In Progress', 'Completed', 'On Hold']),
});

const studentKpiScoreSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]).nullable();

const studentKpiEntrySchema = z.object({
  id: z.string().min(1),
  keyResultArea: z.string(),
  kpi: z.string(),
  // Bounded to a single row's plausible share of the table — the *sum* across all rows is
  // separately required to total 100% below, but nothing previously stopped an individual row from
  // being negative or over 100, which could still sum to exactly 100% (e.g. -50 and 150) while
  // corrupting the weighted-rating average every downstream view assumes is built from sane,
  // non-negative per-row weights.
  weight: z.number().min(0).max(100),
  target: z.string(),
  actual: z.string(),
  comments: z.string(),
  overallScoring: studentKpiScoreSchema,
  // No longer independently editable in the manager's form (see the Final Rating column) — sent
  // through as hidden fields carrying forward whatever's already stored so this full-table save
  // can't blank them out. Kept required (not .default('')/nullable-optional) because the client
  // always includes them now, unlike gapInitiative/etc. below which it genuinely omits.
  managerScoring: studentKpiScoreSchema,
  employeeScoring: studentKpiScoreSchema,
  measure: z.string(),
  dateOfReview: z.string(),
  // The manager's full-table save form never carries these — they're written independently
  // through the gap-analysis endpoint below and forced back to whatever's already stored by
  // preserveEmployeeScoringOnFullReplace regardless of what's sent here (see repository.ts), the
  // same way employeeScoring is. .default('') just keeps a client that omits them entirely (as
  // this one does) from failing schema validation.
  gapInitiative: z.string().default(''),
  gapComments: z.string().default(''),
  gapTargetDate: z.string().default(''),
});

const kpiEntriesReplaceSchema = z.object({
  entries: z.array(studentKpiEntrySchema),
});

const idpEntriesReplaceSchema = z.object({
  entries: z.array(studentIdpEntrySchema),
});

const kpiEmployeeScoringUpdateSchema = z.object({
  entries: z.array(z.object({
    id: z.string().min(1),
    employeeScoring: studentKpiScoreSchema,
  })),
});

const kpiGapAnalysisUpdateSchema = z.object({
  entries: z.array(z.object({
    id: z.string().min(1),
    gapInitiative: z.string(),
    gapComments: z.string(),
    gapTargetDate: z.string(),
  })),
});

const openKpiYearSchema = z.object({
  year: z.number().int(),
});

const openIdpYearSchema = z.object({
  year: z.number().int(),
});

const approvalWorkflowSettingsUpdateSchema = z.object({
  kpiApproversRequired: z.number().int().min(1),
  trainingApproversRequired: z.number().int().min(1),
});

const certificateTemplateUpdateSchema = z.object({
  titleText: z.string(),
  accentColor: z.string(),
  backgroundColor: z.string(),
  textColor: z.string(),
  brandText: z.string(),
  signatoryName: z.string(),
  signatoryTitle: z.string(),
});

const issueCourseCompletionCertificateSchema = z.object({
  offeringId: z.string().min(1),
});

const kpiApprovalSubmitSchema = z.object({
  nextApproverId: z.string().min(1),
});

const kpiApprovalDecisionSchema = z.object({
  decision: z.enum(['Approved', 'Needs Revision']),
  // Required only when approving a non-final chain step — see decideKpiApproval.
  nextApproverId: z.string().optional(),
});

const studentOfferingAssignmentSchema = z.object({
  offeringId: z.string().min(1),
  assigned: z.boolean(),
  // This student's own deadline for this course, chosen at assignment time (see
  // EnrollmentStudentRecord.assignedOfferingDeadlines) — never written onto the offering itself.
  deadline: z.string().optional(),
});

const successionRoleInputSchema = z.object({
  incumbentStudentId: z.string().min(1),
});

const successionRoleUpdateSchema = z.object({
  title: z.string().min(1),
  department: z.string().min(1),
  incumbentStudentId: z.string().min(1),
});

// Reused for both create and update bodies — a flat, ownerless directory has no reason for the
// two to differ the way succession's input/update-input pair do (that split exists only because
// creation there is implicit, via flagging an incumbent, while update lets the fields be
// corrected afterward).
const trainingProviderInputSchema = z.object({
  name: z.string().min(1),
  providerType: z.enum(['Accredited', 'Internal', 'Vendor', 'Higher Education Institution']),
  setaAccreditationNumber: z.string(),
  accreditationStatus: z.enum(['Active', 'Expired', 'Pending', 'Not Required']),
  accreditationExpiryDate: z.string(),
  bbbeeLevel: z.string(),
  primaryContactName: z.string(),
  email: z.string(),
  phone: z.string(),
  address: z.string(),
  website: z.string(),
});

// Same reasoning as trainingProviderInputSchema above — reused for both create and update.
const trainingProgrammeInputSchema = z.object({
  name: z.string().min(1),
  code: z.string(),
  category: z.string(),
  description: z.string(),
  learningOutcomes: z.string(),
  accredited: z.enum(['Yes', 'No']),
  accreditingBody: z.string(),
  unitStandardOrQualificationId: z.string(),
  nqfLevel: z.string(),
  credits: z.number().nullable(),
  cpdPoints: z.number().nullable(),
  prerequisites: z.string(),
  duration: z.string(),
  assessmentMethod: z.string(),
  providerIds: z.array(z.string()),
  status: z.enum(['Active', 'Draft', 'Archived', 'Under Review']),
  versionRevisionDate: z.string(),
  owner: z.string(),
});

// Library Management: a flat, admin-owned book catalog — same reasoning as
// trainingProviderInputSchema above, reused for both create and update.
// totalCopies/link are both nullable/optional here (collapsed to an explicit null for whichever
// one doesn't apply, right below) rather than made conditionally required at the schema level —
// the real by-type validation happens in LmsRepository.normalizeLibraryResourceFields, which
// trims/re-checks either way.
// Cataloguing fields (isbn/publisher/publicationYear/edition/classification/barcode) are all
// plain optional strings/numbers at the schema level — LmsRepository.createLibraryResource/
// updateLibraryResource trim them and collapse publicationYear to null the same way
// totalCopies/link are handled just below, rather than duplicating that normalization here.
const libraryResourceInputSchema = z.object({
  type: z.enum(['book', 'electronic-resource', 'research-material']),
  title: z.string().min(1),
  author: z.string().min(1),
  language: z.string().min(1),
  totalCopies: z.number().int().min(1).nullable().optional(),
  link: z.string().min(1).nullable().optional(),
  location: z.string().optional(),
  genre: z.string().optional(),
  isbn: z.string().optional(),
  publisher: z.string().optional(),
  publicationYear: z.number().int().nullable().optional(),
  edition: z.string().optional(),
  classification: z.string().optional(),
  barcode: z.string().optional(),
  shareableForInterlibraryLoan: z.boolean().optional(),
  // RDA 3M elements + authority-control links — all optional at the schema level, same
  // "trim/default in the repository" convention as the other cataloguing fields above.
  contentType: z.string().optional(),
  mediaType: z.string().optional(),
  carrierType: z.string().optional(),
  subjectHeadingIds: z.array(z.string()).optional(),
  authorAuthorityId: z.string().nullable().optional(),
}).transform((input) => ({
  ...input,
  totalCopies: input.totalCopies ?? null,
  link: input.link ?? null,
  location: input.location ?? '',
  genre: input.genre ?? '',
  isbn: input.isbn ?? '',
  publisher: input.publisher ?? '',
  publicationYear: input.publicationYear ?? null,
  edition: input.edition ?? '',
  classification: input.classification ?? '',
  barcode: input.barcode ?? '',
  shareableForInterlibraryLoan: input.shareableForInterlibraryLoan ?? false,
  contentType: input.contentType ?? '',
  mediaType: input.mediaType ?? '',
  carrierType: input.carrierType ?? '',
  subjectHeadingIds: input.subjectHeadingIds ?? [],
  authorAuthorityId: input.authorAuthorityId ?? null,
}));

// Authority control — mirrors librarySupplierInputSchema's own reasoning (reused for both create
// and update). variants/sourceUri are collapsed to an empty array / explicit null the same way
// librarySupplierInputSchema and libraryResourceInputSchema collapse their own optional fields.
const libraryAuthorityInputSchema = z.object({
  type: z.enum(['author', 'subject']),
  headingType: z.enum(['topical', 'name', 'geographic', 'genreForm']).nullable().optional(),
  preferredTerm: z.string().min(1),
  variants: z.array(z.string()).optional(),
  source: z.enum(['local', 'lcsh', 'lcnaf']),
  sourceUri: z.string().nullable().optional(),
}).transform((input) => ({
  ...input,
  headingType: input.headingType ?? null,
  variants: input.variants ?? [],
  sourceUri: input.sourceUri ?? null,
}));

const libraryBranchInputSchema = z.object({
  name: z.string().min(1),
  address: z.string().optional(),
}).transform((input) => ({
  ...input,
  address: input.address ?? '',
}));

const libraryBranchTransferInputSchema = z.object({
  copyId: z.string().min(1),
  toBranchId: z.string().min(1),
  notes: z.string().optional(),
}).transform((input) => ({
  ...input,
  notes: input.notes ?? '',
}));

const libraryCheckoutInputSchema = z.object({
  bookId: z.string().min(1),
  studentId: z.string().min(1),
  // The admin picks the loan period (see LibraryCheckoutRecord.dueDate's own comment) — the
  // client defaults this to +14 days but always sends an explicit value, same "no server-side
  // default" convention as createCompanySchema's dates.
  dueDate: z.string().min(1),
  branchId: z.string().min(1),
});

const libraryReturnCheckoutInputSchema = z.object({
  branchId: z.string().min(1),
});

const libraryHoldInputSchema = z.object({
  bookId: z.string().min(1),
  studentId: z.string().min(1),
});

const libraryFulfillHoldInputSchema = z.object({
  dueDate: z.string().min(1),
  branchId: z.string().min(1),
});

const libraryFineInputSchema = z.object({
  fineAmount: z.number().min(0),
  fineStatus: z.enum(['none', 'owed', 'waived', 'paid']),
});

const libraryInterlibraryRequestInputSchema = z.object({
  lendingCompanyId: z.string().min(1),
  lendingResourceId: z.string().min(1),
  borrowingStudentId: z.string().min(1),
});

// Acquisitions — same reasoning as trainingProviderInputSchema above, reused for both create and
// update. supplierId/budgetId are collapsed to an explicit null for whichever is left out, same
// convention as libraryResourceInputSchema's totalCopies/link.
const librarySupplierInputSchema = z.object({
  name: z.string().min(1),
  contactName: z.string(),
  email: z.string(),
  phone: z.string(),
  notes: z.string(),
});

const libraryBudgetInputSchema = z.object({
  label: z.string().min(1),
  allocatedAmount: z.number().min(0),
  notes: z.string(),
});

const libraryOrderInputSchema = z.object({
  title: z.string().min(1),
  supplierId: z.string().min(1),
  budgetId: z.string().nullable().optional(),
  resourceId: z.string().nullable().optional(),
  quantity: z.number().int().min(1),
  unitCost: z.number().min(0),
  status: z.enum(['ordered', 'received', 'cancelled']),
  orderedOn: z.string().min(1),
  notes: z.string(),
}).transform((input) => ({ ...input, budgetId: input.budgetId ?? null, resourceId: input.resourceId ?? null }));

const libraryReceiveOrderInputSchema = z.object({
  branchId: z.string().nullable().optional(),
}).transform((input) => ({ ...input, branchId: input.branchId ?? null }));

const librarySubscriptionInputSchema = z.object({
  title: z.string().min(1),
  supplierId: z.string().nullable().optional(),
  budgetId: z.string().nullable().optional(),
  cost: z.number().min(0),
  renewalPeriod: z.string().min(1),
  startDate: z.string().min(1),
  renewalDate: z.string().min(1),
  status: z.enum(['active', 'cancelled', 'expired']),
  notes: z.string(),
}).transform((input) => ({ ...input, supplierId: input.supplierId ?? null, budgetId: input.budgetId ?? null }));

// Legal deposit — linkedResourceId is collapsed to an explicit null for the "no catalog entry
// yet" case, same convention as libraryOrderInputSchema's budgetId above.
const legalDepositInputSchema = z.object({
  title: z.string().min(1),
  publisherName: z.string().min(1),
  expectedCopies: z.number().int().min(1),
  dueDate: z.string().min(1),
  status: z.enum(['pending', 'received', 'waived']),
  linkedResourceId: z.string().nullable().optional(),
  notes: z.string(),
}).transform((input) => ({ ...input, linkedResourceId: input.linkedResourceId ?? null }));

const librarySerialInputSchema = z.object({
  title: z.string().min(1),
  publisherName: z.string().min(1),
  issn: z.string(),
  frequency: z.string().min(1),
  notes: z.string(),
});

const librarySerialIssueInputSchema = z.object({
  serialId: z.string().min(1),
  issueLabel: z.string().min(1),
  expectedDate: z.string().min(1),
  status: z.enum(['expected', 'received', 'claimed']),
  notes: z.string(),
});

const libraryItemCopyInputSchema = z.object({
  resourceId: z.string().min(1),
  copyNumber: z.string().min(1),
  location: z.string(),
  condition: z.enum(['good', 'damaged', 'lost', 'disposed']),
  notes: z.string(),
});

const libraryStockTakeInputSchema = z.object({
  label: z.string().min(1),
  notes: z.string(),
});

const libraryStockTakeEntryResultSchema = z.object({
  result: z.enum(['pending', 'found', 'not-found']),
});

const libraryDigitalRepositoryItemInputSchema = z.object({
  title: z.string().min(1),
  description: z.string(),
  fileName: z.string().min(1),
  fileUrl: z.string().min(1),
  filePath: z.string().min(1),
  fileType: z.string(),
});

const libraryAnnouncementInputSchema = z.object({
  title: z.string().min(1),
  message: z.string().min(1),
});

const libraryCalendarEventInputSchema = z.object({
  title: z.string().min(1),
  date: z.string().min(1),
  description: z.string(),
});

const libraryHelpTicketCreateSchema = z.object({
  subject: z.string(),
  body: z.string().min(1),
});

const libraryHelpReplyCreateSchema = z.object({
  body: z.string().min(1),
});

const libraryHelpTicketStatusSchema = z.object({
  status: z.enum(['open', 'resolved']),
});

const successionDevelopmentActionSchema = z.object({
  id: z.string().min(1),
  description: z.string(),
  status: z.enum(['Not Started', 'In Progress', 'Completed', 'On Hold']),
  targetDate: z.string().optional(),
});

const successionCompetencyGapSchema = z.object({
  id: z.string().min(1),
  competency: z.string(),
  notes: z.string().optional(),
  developmentActions: z.array(successionDevelopmentActionSchema),
});

const successionReadinessRatingSchema = z.enum(['Ready Now', 'Ready in 1-2 Years', 'Ready in 3+ Years']);

const successorNominationCreateSchema = z.object({
  roleId: z.string().min(1),
  successorStudentId: z.string().min(1),
  readinessRating: successionReadinessRatingSchema,
  readinessRationale: z.string().optional(),
});

const successorNominationUpdateSchema = z.object({
  readinessRating: successionReadinessRatingSchema,
  readinessRationale: z.string().optional(),
  competencyGaps: z.array(successionCompetencyGapSchema),
});

const successorNominationStatusUpdateSchema = z.object({
  status: z.enum(['Draft', 'Active', 'Withdrawn']),
});

const studentNotificationPreferencesSchema = z.object({
  emailUpdates: z.boolean(),
  smsAlerts: z.boolean(),
  assignmentReminders: z.boolean(),
  messageNotifications: z.boolean(),
  certificateMilestones: z.boolean(),
});

const studentPrivacySettingsSchema = z.object({
  tutorProfileVisibility: z.boolean(),
  classmateProfileVisibility: z.boolean(),
  showEmailAddress: z.boolean(),
  showContactNumber: z.boolean(),
});

const studentSettingsSchema = z.object({
  notificationPreferences: studentNotificationPreferencesSchema,
  privacySettings: studentPrivacySettingsSchema,
  themePreference: z.enum(['ocean', 'forest', 'sunrise', 'purple', 'black', 'grey']).nullable(),
  // Accepted here only for type-completeness (StudentSettingsRecord requires it) — always
  // overwritten with the existing stored value regardless of what the client sends, same as
  // themePreference just above (see updateStudentSnapshot's own comment in repository.ts).
  // Optional/defaulted (unlike themePreference) purely so an old cached frontend bundle that
  // predates this field can't fail this validation during a deploy's transition window.
  libraryInterests: z.array(z.string()).optional().default([]),
});

const studentThemePreferenceUpdateSchema = z.object({
  themePreference: z.enum(['ocean', 'forest', 'sunrise', 'purple', 'black', 'grey']).nullable(),
});

const studentLibraryInterestsUpdateSchema = z.object({
  libraryInterests: z.array(z.string()),
});

const brandingSettingsSchema = z.object({
  themeId: z.enum(['ocean', 'forest', 'sunrise', 'purple', 'black', 'grey']),
  companyLogoDataUrl: z.string().nullable(),
});

const hrIntegrationConfigUpdateSchema = z.object({
  enabled: z.boolean(),
  baseUrl: z.string().min(1).url('Enter a valid URL for the HR endpoint.'),
  authHeaderName: z.string().min(1),
  // Optional and left blank by the client whenever the admin isn't changing the stored
  // credential — see updateHrIntegrationConfig in repository.ts for the "blank = keep existing"
  // handling.
  authHeaderValue: z.string().optional(),
});

const studentSnapshotUpdateSchema = z.object({
  profile: studentProfileSchema,
  badgeState: studentBadgeStateSchema,
  certificatesAndLicences: z.array(studentCertificateLicenceSchema).optional().default([]),
  settings: studentSettingsSchema,
  mentorshipProfile: studentMentorshipProfileSchema,
  mentorshipObjectives: studentMentorshipObjectivesSchema,
  mentorshipProgressReport: studentMentorshipProgressReportSchema,
  courses: z.array(studentCourseSchema),
  notifications: z.array(studentNotificationSchema),
  messages: z.array(studentMessageSchema),
  notifiedOfferingIds: z.array(z.string()),
  // Optional and ignored (see repository.updateStudentSnapshot) — accepted rather than rejected
  // only to tolerate an older client mid-deploy still sending it on an unrelated autosave.
  assessmentAttempts: z.record(z.string(), studentAssessmentAttemptSchema).optional(),
});

const managerStatePatchSchema = z.object({
  students: z.array(enrollmentStudentSchema).optional(),
  // trainingManagers is deliberately absent — see its own scoped CRUD routes
  // (/api/approving-managers) and the ManagerStatePatch contract's comment on why.
  managerMessages: z.array(managerMessageSchema).optional(),
  mentorshipAssignments: z.array(mentorshipAssignmentSchema).optional(),
  mentorshipSubmissions: z.array(mentorshipSubmissionSchema).optional(),
  externalTrainingRequests: z.array(externalTrainingRequestSchema).optional(),
});

const loginRequestSchema = z.object({
  role: z.enum(['administrator', 'training-manager', 'student']),
  username: z.string().min(1),
  password: z.string().min(1),
});

const resolveRolesRequestSchema = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

const switchRoleRequestSchema = z.object({
  targetRole: z.enum(['administrator', 'training-manager', 'student']),
});

const mfaVerifyRequestSchema = z.object({
  challengeToken: z.string().min(1),
  code: z.string().min(1),
});

const mfaCodeRequestSchema = z.object({
  code: z.string().min(1),
});

const passwordResetRequestSchema = z.object({
  email: z.string().email(),
});

const strongPasswordSchema = z.string().refine(isStrongPassword, {
  message: passwordPolicyMessage,
});

const passwordResetConfirmSchema = z.object({
  token: z.string().min(1),
  password: strongPasswordSchema,
});

const changePasswordSchema = z.object({
  email: z.string().email(),
  password: strongPasswordSchema,
});

const managedUserCredentialSchema = z.object({
  studentId: z.string().min(1),
  email: z.string().email(),
  role: enrollmentStudentRoleSchema,
  password: strongPasswordSchema,
});

const managedUserCredentialsUpsertSchema = z.object({
  users: z.array(managedUserCredentialSchema),
});

const ssoRoleSchema = z.enum(['administrator', 'training-manager', 'student']);
const microsoftSsoStartQuerySchema = z.object({
  role: ssoRoleSchema.optional(),
});

type SsoRole = z.infer<typeof ssoRoleSchema>;

type MicrosoftSsoState = {
  nonce: string;
  role?: SsoRole;
  appBaseUrl: string;
};

type MicrosoftSsoConfig = {
  clientId: string;
  clientSecret: string;
  tenantId: string;
  redirectUri: string;
  allowedEmailDomains: Set<string>;
};

function resolveMicrosoftSsoConfig(request: express.Request): MicrosoftSsoConfig | null {
  const clientId = process.env['LMS_SSO_MICROSOFT_CLIENT_ID']?.trim();
  const clientSecret = process.env['LMS_SSO_MICROSOFT_CLIENT_SECRET']?.trim();

  if (!clientId || !clientSecret) {
    return null;
  }

  const tenantId = process.env['LMS_SSO_MICROSOFT_TENANT_ID']?.trim() || 'organizations';
  const redirectUri = process.env['LMS_SSO_MICROSOFT_REDIRECT_URI']?.trim()
    || `${resolveAppBaseUrl(request)}/api/auth/sso/microsoft/callback`;
  const allowedDomainsRaw = process.env['LMS_SSO_ALLOWED_EMAIL_DOMAINS']?.trim() || '';

  return {
    clientId,
    clientSecret,
    tenantId,
    redirectUri,
    allowedEmailDomains: new Set(
      allowedDomainsRaw
        .split(',')
        .map((domain) => domain.trim().toLowerCase())
        .filter(Boolean),
    ),
  };
}

function encodeBase64UrlJson(value: unknown) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const segments = token.split('.');
  if (segments.length < 2) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(segments[1], 'base64url').toString('utf8')) as unknown;
    if (!decoded || typeof decoded !== 'object') {
      return null;
    }
    return decoded as Record<string, unknown>;
  } catch {
    return null;
  }
}

function resolveMicrosoftSsoEmail(claims: Record<string, unknown>): string | null {
  const candidates = [claims['preferred_username'], claims['email'], claims['upn']];

  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim().toLowerCase();
    }
  }

  return null;
}

function buildMicrosoftSsoRedirect(baseUrl: string, params: Record<string, string>) {
  const target = new URL(baseUrl);
  for (const [key, value] of Object.entries(params)) {
    target.searchParams.set(key, value);
  }
  return target.toString();
}

app.use(cors(corsOptions));
app.use(express.json({ limit: '50mb' }));
app.use(requireAuth);
app.use(attachRequestContext);

// --- LMS RESET ENDPOINTS ---
app.post('/api/admin/reset-data', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    await repository.write(createDefaultData(request.authIdentity!.companyId!));
    response.json({ message: 'LMS data reset to default.' });
  } catch (error) {
    next(error);
  }
});

// --- SUPER ADMIN PLATFORM (see super-admin-routes.ts) ---
// storageBucket is declared just below (resolveStorageBucket is a hoisted function declaration,
// so calling it here, before its own definition further down, is safe) — needed here for the
// Super Admin branding-image upload route, which has no company-scoped upload path of its own.
const storageBucket = resolveStorageBucket();
app.use('/api/platform', createSuperAdminRouter({ jwtSecret, jwtExpiresIn, emailService, resolveAppBaseUrl, storageBucket }));

// Rate-limit the login endpoint: max 10 attempts per 15 minutes per IP.
const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { message: 'Too many login attempts. Please wait 15 minutes and try again.' },
  skipSuccessfulRequests: true,
});

app.use('/api/auth/login', loginRateLimiter);
app.use('/api/auth/resolve-roles', loginRateLimiter);
// A 6-digit TOTP/backup code is far more brute-forceable than a password — same limiter as the
// credential-entry step above.
app.use('/api/auth/mfa/verify', loginRateLimiter);

// --- FILE UPLOAD ---
// Auto-detect the Firebase Storage bucket from the runtime FIREBASE_CONFIG when
// LMS_STORAGE_BUCKET is not explicitly set. Only resolve from FIREBASE_CONFIG in the
// actual Cloud Function runtime (FUNCTION_NAME / K_SERVICE are set there but NOT during
// the Firebase CLI's local code-analysis step — which would otherwise keep the process
// alive through the pending GCS CORS call and trigger a 10-second loading timeout).
function resolveStorageBucket(): string {
  const explicit = process.env['LMS_STORAGE_BUCKET']?.trim();
  if (explicit) return explicit;
  const isCloudRuntime = process.env['FUNCTION_NAME'] || process.env['K_SERVICE'];
  if (!isCloudRuntime) return '';
  const firebaseConfigRaw = process.env['FIREBASE_CONFIG'];
  if (firebaseConfigRaw) {
    try {
      const config = JSON.parse(firebaseConfigRaw) as { storageBucket?: string };
      if (config.storageBucket) return config.storageBucket;
    } catch {
      // ignore parse errors
    }
  }
  return '';
}
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 9 * 1024 * 1024 }, // 9 MB safety cap for small/thumbnail uploads
});

// Legacy local uploads directory (read-only compatibility for older links).
const uploadsDirectory = path.resolve(
  process.env['LMS_UPLOADS_DIRECTORY'] ||
  path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '../../data/uploads')
);
try {
  fs.mkdirSync(uploadsDirectory, { recursive: true });
} catch {
  // In Cloud Functions environments the deployment directory is read-only;
  // local-disk upload endpoints are unused there — files go through Firebase Storage (GCS).
}

function normalizeScormRelativePath(inputPath: string) {
  const normalized = inputPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('..')) {
    return '';
  }

  return normalized
    .split('/')
    .filter(Boolean)
    .join('/');
}

function contentTypeForFile(filePath: string) {
  const extension = path.extname(filePath).toLowerCase();

  switch (extension) {
    case '.html':
    case '.htm':
      return 'text/html; charset=utf-8';
    case '.js':
      return 'application/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.xml':
      return 'application/xml; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.mp4':
      return 'video/mp4';
    case '.mp3':
      return 'audio/mpeg';
    case '.woff':
      return 'font/woff';
    case '.woff2':
      return 'font/woff2';
    default:
      return 'application/octet-stream';
  }
}

function resolveScormLaunchEntry(filePaths: string[], manifestContent: string | null) {
  const normalizedPaths = filePaths.map((filePath) => normalizeScormRelativePath(filePath)).filter(Boolean);
  const pathSet = new Set(normalizedPaths);

  if (manifestContent) {
    const hrefMatch = manifestContent.match(/<resource[^>]*href\s*=\s*"([^"]+)"/i);
    const manifestHref = normalizeScormRelativePath(hrefMatch?.[1] ?? '');
    if (manifestHref && pathSet.has(manifestHref)) {
      return manifestHref;
    }
  }

  if (pathSet.has('index.html')) {
    return 'index.html';
  }

  if (pathSet.has('index.htm')) {
    return 'index.htm';
  }

  const firstHtmlPath = normalizedPaths.find((filePath) => filePath.toLowerCase().endsWith('.html') || filePath.toLowerCase().endsWith('.htm'));
  if (firstHtmlPath) {
    return firstHtmlPath;
  }

  return normalizedPaths[0] || '';
}

function encodePathSegments(value: string) {
  return value
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

// Serve uploaded files publicly (no auth required).
app.use('/api/files', express.static(uploadsDirectory, { maxAge: '30d', fallthrough: false }));

// Backward-compatible upload endpoint that now targets Firebase Storage.
app.post('/api/storage/upload-file', upload.single('file'), async (request, response, next) => {
  try {
    if (!storageBucket) {
      response.status(503).json({ message: 'Firebase Storage is not configured on this server.' });
      return;
    }
    if (!request.file) {
      response.status(400).json({ message: 'No file provided.' });
      return;
    }

    const folder = (request.body as { folder?: string }).folder?.replace(/[^a-zA-Z0-9_-]/g, '') || 'uploads';
    const ext = request.file.originalname.split('.').pop() ?? '';
    const safeName = `${Date.now()}-${Math.random().toString(36).slice(2)}${ext ? '.' + ext : ''}`;
    const filePath = `lms-uploads/${request.authIdentity!.companyId}/${folder}/${safeName}`;

    const adminApp = getApps().length > 0 ? getApp() : initializeApp();
    const bucket = getStorage(adminApp).bucket(storageBucket);
    const storageFile = bucket.file(filePath);

    await storageFile.save(request.file.buffer, { contentType: request.file.mimetype });
    await storageFile.makePublic();

    const publicUrl = `https://storage.googleapis.com/${storageBucket}/${filePath}`;
    response.json({ url: publicUrl, path: filePath });
  } catch (error) {
    next(error);
  }
});

// Configure GCS bucket CORS so browsers can PUT directly to Firebase Storage
// (used by the direct-to-GCS resumable upload flow — see /storage/upload-url below).
async function applyStorageBucketCors() {
  if (!storageBucket) {
    return { applied: false, message: 'Firebase Storage is not configured on this server.' };
  }

  const adminApp = getApps().length > 0 ? getApp() : initializeApp();
  const bucket = getStorage(adminApp).bucket(storageBucket);
  const origins = (process.env['LMS_ALLOWED_ORIGINS'] || '*').split(',').map((o) => o.trim());
  const [setMetadataResult] = await bucket.setMetadata({
    cors: [
      {
        maxAgeSeconds: 3600,
        method: ['GET', 'PUT', 'POST', 'HEAD', 'OPTIONS'],
        origin: origins,
        responseHeader: ['Content-Type', 'x-goog-resumable', 'Content-Range', 'Range'],
      },
    ],
  });

  // Read back from Google directly — setMetadata resolving without throwing does not by
  // itself confirm the value actually persisted, so verify rather than assume.
  const [readBackMetadata] = await bucket.getMetadata();

  return { applied: true, requestedOrigins: origins, setMetadataResponseCors: setMetadataResult?.cors, persistedCors: readBackMetadata?.cors };
}

// Run once per Cloud Function instance at startup (fire-and-forget — non-critical).
// Guard with FUNCTION_NAME/K_SERVICE so the async GCS call does NOT run during the
// Firebase CLI's local code-analysis step (where LMS_STORAGE_BUCKET may still be set
// via .env but the process must exit quickly for the 10-second backend-spec timeout).
const isActualCloudRuntime = Boolean(process.env['FUNCTION_NAME'] || process.env['K_SERVICE']);
if (storageBucket && isActualCloudRuntime) {
  applyStorageBucketCors().catch((error) => {
    console.error('Failed to configure Storage bucket CORS at startup:', error);
  });
}

// Lets an administrator re-run the bucket CORS setup on demand and see the real result —
// the startup attempt above is fire-and-forget, so failures there are otherwise silent.
app.post('/api/admin/storage/configure-cors', requireAdministrator, async (_request, response, next) => {
  try {
    const result = await applyStorageBucketCors();
    response.json(result);
  } catch (error) {
    next(error);
  }
});

// Existing small-file upload through the Cloud Function (kept for thumbnails / tiny assets).
app.post('/api/storage/upload', upload.single('file'), async (request, response, next) => {
  try {
    if (!storageBucket) {
      response.status(503).json({ message: 'Firebase Storage is not configured on this server.' });
      return;
    }
    if (!request.file) {
      response.status(400).json({ message: 'No file provided.' });
      return;
    }
    const folder = (request.body as { folder?: string }).folder?.replace(/[^a-zA-Z0-9_-]/g, '') || 'uploads';
    const ext = request.file.originalname.split('.').pop() ?? '';
    const safeName = `${Date.now()}-${Math.random().toString(36).slice(2)}${ext ? '.' + ext : ''}`;
    const filePath = `lms-uploads/${request.authIdentity!.companyId}/${folder}/${safeName}`;

    const adminApp = getApps().length > 0 ? getApp() : initializeApp();
    const bucket = getStorage(adminApp).bucket(storageBucket);
    const storageFile = bucket.file(filePath);

    await storageFile.save(request.file.buffer, { contentType: request.file.mimetype });
    await storageFile.makePublic();

    const publicUrl = `https://storage.googleapis.com/${storageBucket}/${filePath}`;
    response.json({ url: publicUrl, path: filePath });
  } catch (error) {
    next(error);
  }
});

type ScormProcessResult =
  | { ok: true; packageId: string; entryPath: string; launchUrl: string }
  | { ok: false; status: number; message: string };

// Unzips an already-uploaded SCORM package and writes every entry to Storage individually
// (so relative asset references inside the content resolve, and each file gets the right
// Content-Type — see contentTypeForFile/streamScormAsset). Split out from the route handler
// so both the (now-removed) direct-upload path and the staged-upload path below can share it.
async function processScormZipBuffer(zipBuffer: Buffer, request: express.Request): Promise<ScormProcessResult> {
  // Deliberately NOT company-scoped, unlike the lms-uploads/* paths below — SCORM asset
  // streaming (streamScormAsset, GET /api/storage/scorm/*) is intentionally public/unauthenticated
  // (see requireAuth/attachRequestContext's shared bypass list), since it's loaded via browser-
  // native resource requests (iframes etc.) that can't attach an Authorization header. There is
  // therefore no authenticated companyId available on the READ side to match a scoped WRITE path
  // against, and the existing query-string legacy route makes changing this URL shape again a
  // real migration, not a one-line change. packageId's own randomness (timestamp + random
  // suffix) already makes a same-instant collision between two different companies practically
  // impossible, which is what this scoping is actually protecting against for lms-uploads/* too.
  const packageId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const packagePrefix = `lms-scorm/${packageId}`;

  let zipEntries: ReturnType<typeof unzipSync>;
  try {
    zipEntries = unzipSync(new Uint8Array(zipBuffer));
  } catch {
    return { ok: false, status: 400, message: 'This file is not a valid SCORM .zip package. Please re-export it and try again.' };
  }

  const safeEntries = Object.entries(zipEntries)
    .map(([entryPath, content]) => ({
      entryPath: normalizeScormRelativePath(entryPath),
      content,
    }))
    .filter((entry) => entry.entryPath.length > 0 && !entry.entryPath.endsWith('/'));

  if (!safeEntries.length) {
    return { ok: false, status: 400, message: 'The SCORM package did not contain any readable files.' };
  }

  const manifestEntry = safeEntries.find((entry) => entry.entryPath.toLowerCase().endsWith('imsmanifest.xml'));
  const manifestContent = manifestEntry ? Buffer.from(manifestEntry.content).toString('utf-8') : null;
  const launchEntryPath = resolveScormLaunchEntry(safeEntries.map((entry) => entry.entryPath), manifestContent);

  if (!launchEntryPath) {
    return { ok: false, status: 400, message: 'Unable to determine a SCORM launch file.' };
  }

  if (!storageBucket) {
    return { ok: false, status: 503, message: 'Firebase Storage is not configured on this server.' };
  }

  const adminApp = getApps().length > 0 ? getApp() : initializeApp();
  const bucket = getStorage(adminApp).bucket(storageBucket);

  for (const entry of safeEntries) {
    const storageFile = bucket.file(`${packagePrefix}/${entry.entryPath}`);
    await storageFile.save(Buffer.from(entry.content), {
      contentType: contentTypeForFile(entry.entryPath),
      resumable: false,
    });
    await storageFile.makePublic();
  }

  // Path-based (not query-string) so relative references inside the SCORM content
  // (<script src="js/app.js">, relative fetch()/XHR, etc.) resolve against the real
  // package folder structure instead of collapsing to /api/storage/.
  const launchUrl = `${resolveAppBaseUrl(request)}/api/storage/scorm/${encodeURIComponent(packageId)}/${encodePathSegments(launchEntryPath)}`;
  return { ok: true, packageId, entryPath: launchEntryPath, launchUrl };
}

// Takes a {path} to a .zip already sitting in Storage — put there by the client's normal
// chunked-upload flow (POST /storage/chunked-upload/start + PUT .../chunk, the same mechanism
// every other large file in this app uses) — rather than receiving the file directly in this
// request. multer/busboy (any stream-based multipart parser) reliably fails with "Unexpected
// end of form" on this Firebase Functions deployment: the Functions runtime pre-buffers the
// whole request body before Express ever sees it, so a stream parser finds nothing left to
// read (see the /storage/upload-base64 route's own comment for the two other routes that hit
// the same issue and were migrated off multer for it). This route used to take the .zip
// directly via multer and hit exactly that failure; splitting the upload from the processing
// step sidesteps it the same way base64/chunked-upload already do for every other file type.
app.post('/api/storage/upload-scorm', async (request, response, next) => {
  try {
    if (!storageBucket) {
      response.status(503).json({ message: 'Firebase Storage is not configured on this server.' });
      return;
    }

    const { path: stagedPath } = z.object({
      path: z.string().min(1),
    }).parse(request.body);

    // Only ever a path this server itself handed back from chunked-upload/start for this exact
    // company+folder — never let the client name an arbitrary bucket path to read.
    const expectedPrefix = `lms-uploads/${request.authIdentity!.companyId}/scorm-staging/`;
    if (!stagedPath.startsWith(expectedPrefix) || !/\.zip$/i.test(stagedPath)) {
      response.status(400).json({ message: 'Invalid SCORM upload reference. Please try uploading again.' });
      return;
    }

    const adminApp = getApps().length > 0 ? getApp() : initializeApp();
    const bucket = getStorage(adminApp).bucket(storageBucket);
    const stagedFile = bucket.file(stagedPath);

    const [exists] = await stagedFile.exists();
    if (!exists) {
      response.status(400).json({ message: 'Uploaded package could not be found. Please try uploading again.' });
      return;
    }

    let zipBuffer: Buffer;
    try {
      [zipBuffer] = await stagedFile.download();
    } finally {
      // Best-effort cleanup of the staged raw upload regardless of outcome — either its
      // contents are now extracted under lms-scorm/{packageId}/..., or the package failed
      // validation, and either way there's no reason to keep the temporary zip around.
      stagedFile.delete().catch(() => { /* non-critical */ });
    }

    const result = await processScormZipBuffer(zipBuffer, request);
    if (!result.ok) {
      response.status(result.status).json({ message: result.message });
      return;
    }

    response.status(201).json({ packageId: result.packageId, entryPath: result.entryPath, launchUrl: result.launchUrl });
  } catch (error) {
    next(error);
  }
});

// SCORM content is untrusted third-party HTML/JS that almost always relies on inline
// <script> to call the SCORM API — Helmet's default CSP (script-src 'self', no
// 'unsafe-inline') silently blocks that, so both SCORM routes strip the CSP header
// Helmet already attached to this response before streaming the asset back.
function stripContentSecurityPolicy(response: express.Response) {
  response.removeHeader('Content-Security-Policy');
  response.removeHeader('Content-Security-Policy-Report-Only');
}

async function streamScormAsset(packageId: string, filePath: string, response: express.Response, next: express.NextFunction) {
  try {
    if (!packageId || !filePath) {
      response.status(400).json({ message: 'packageId and file are required.' });
      return;
    }

    stripContentSecurityPolicy(response);
    response.setHeader('Cache-Control', 'public, max-age=3600');
    response.setHeader('Content-Type', contentTypeForFile(filePath));

    if (!storageBucket) {
      response.status(503).json({ message: 'Firebase Storage is not configured on this server.' });
      return;
    }

    const adminApp = getApps().length > 0 ? getApp() : initializeApp();
    const bucket = getStorage(adminApp).bucket(storageBucket);
    const storageFile = bucket.file(`lms-scorm/${packageId}/${filePath}`);
    const [exists] = await storageFile.exists();

    if (!exists) {
      response.status(404).json({ message: 'SCORM asset not found.' });
      return;
    }

    storageFile.createReadStream()
      .on('error', next)
      .pipe(response);
  } catch (error) {
    next(error);
  }
}

// Path-based route (current): the URL shape new uploads get, so relative asset
// references inside the SCORM package resolve correctly.
app.get('/api/storage/scorm/:packageId/*splat', async (request, response, next) => {
  const packageId = normalizeScormRelativePath(String(request.params['packageId'] || ''));
  const splatParam = request.params['splat'];
  const rawFilePath = Array.isArray(splatParam) ? splatParam.join('/') : String(splatParam ?? '');
  const filePath = normalizeScormRelativePath(rawFilePath);
  await streamScormAsset(packageId, filePath, response, next);
});

// Query-string route (legacy): kept so SCORM items uploaded before this fix — whose
// saved resourceLink still points at the old shape — keep working, not just new ones.
app.get('/api/storage/scorm', async (request, response, next) => {
  const packageId = normalizeScormRelativePath(String(request.query['packageId'] || ''));
  const filePath = normalizeScormRelativePath(String(request.query['file'] || ''));
  await streamScormAsset(packageId, filePath, response, next);
});

// Direct-to-GCS upload: returns a resumable session URL the browser PUTs to directly.
// This bypasses the Cloud Function 10 MB body limit entirely — supports files of any size.
app.post('/api/storage/upload-url', async (request, response, next) => {
  try {
    if (!storageBucket) {
      response.status(503).json({ message: 'File storage is not configured on this server.' });
      return;
    }
    const { folder, fileName, contentType } = z.object({
      folder: z.string().regex(/^[a-zA-Z0-9_-]+$/).max(64),
      fileName: z.string().min(1).max(255),
      contentType: z.string().min(1).max(127),
    }).parse(request.body);

    const ext = fileName.split('.').pop() ?? '';
    const safeName = `${Date.now()}-${Math.random().toString(36).slice(2)}${ext ? '.' + ext : ''}`;
    const filePath = `lms-uploads/${request.authIdentity!.companyId}/${folder}/${safeName}`;

    const adminApp = getApps().length > 0 ? getApp() : initializeApp();
    const bucket = getStorage(adminApp).bucket(storageBucket);
    const storageFile = bucket.file(filePath);

    const [uploadUrl] = await storageFile.createResumableUpload({
      metadata: { contentType },
      public: true, // object will be publicly readable after upload
    });

    const publicUrl = `https://storage.googleapis.com/${storageBucket}/${filePath}`;
    response.json({ uploadUrl, publicUrl, path: filePath });
  } catch (error) {
    next(error);
  }
});

// JSON/base64 upload: works around two Cloud Functions incompatibilities that break
// uploads for small files like the LMS branding logo —
//   1) multer/busboy fails with "Unexpected end of form" because the Functions runtime
//      already buffers the raw request body before Express sees it, so multer's
//      stream-based multipart parser finds nothing left to read.
//   2) the direct-to-GCS resumable PUT (see /storage/upload-url above) requires the
//      bucket's CORS policy to already allow this origin, which is set up as a
//      fire-and-forget background call and isn't guaranteed to have run yet.
// Sending the file as base64 inside a normal JSON body sidesteps both: express.json()
// (50 MB limit, configured above) already parses it reliably, and the object is written
// to Storage server-side via firebase-admin, so the browser never talks to GCS directly.
const maxJsonUploadBytes = 8 * 1024 * 1024;
app.post('/api/storage/upload-base64', async (request, response, next) => {
  try {
    if (!storageBucket) {
      response.status(503).json({ message: 'File storage is not configured on this server.' });
      return;
    }
    const { folder, fileName, contentType, dataBase64 } = z.object({
      folder: z.string().regex(/^[a-zA-Z0-9_-]+$/).max(64),
      fileName: z.string().min(1).max(255),
      contentType: z.string().min(1).max(127),
      dataBase64: z.string().min(1),
    }).parse(request.body);

    const buffer = Buffer.from(dataBase64, 'base64');
    if (buffer.length > maxJsonUploadBytes) {
      response.status(413).json({ message: 'File is too large. Please upload a file under 8 MB.' });
      return;
    }

    const ext = fileName.split('.').pop() ?? '';
    const safeName = `${Date.now()}-${Math.random().toString(36).slice(2)}${ext ? '.' + ext : ''}`;
    const filePath = `lms-uploads/${request.authIdentity!.companyId}/${folder}/${safeName}`;

    const adminApp = getApps().length > 0 ? getApp() : initializeApp();
    const bucket = getStorage(adminApp).bucket(storageBucket);
    const storageFile = bucket.file(filePath);

    await storageFile.save(buffer, { contentType });
    await storageFile.makePublic();

    const publicUrl = `https://storage.googleapis.com/${storageBucket}/${filePath}`;
    response.json({ url: publicUrl, path: filePath });
  } catch (error) {
    next(error);
  }
});

// Large-file upload: the browser never talks to Google Cloud Storage directly (that path is
// broken — GCS returns the finished object without CORS headers on the completing PUT, so the
// browser blocks reading the response even though the upload actually succeeded server-side).
// Instead the client sends the file in small chunks to this server, which relays each chunk to
// a GCS resumable upload session using firebase-admin (server-to-server, not subject to browser
// CORS at all) — so there's no practical file-size ceiling beyond how long the upload takes.
type ChunkedUploadSession = { gcsUploadUrl: string; path: string; publicUrl: string; createdAt: number };
const chunkedUploadSessions = new Map<string, ChunkedUploadSession>();
const chunkedUploadSessionTtlMs = 60 * 60 * 1000; // 1 hour — generous for a slow connection, not indefinite.

function pruneStaleChunkedUploadSessions() {
  const cutoff = Date.now() - chunkedUploadSessionTtlMs;
  for (const [sessionId, session] of chunkedUploadSessions) {
    if (session.createdAt < cutoff) {
      chunkedUploadSessions.delete(sessionId);
    }
  }
}

app.post('/api/storage/chunked-upload/start', async (request, response, next) => {
  try {
    if (!storageBucket) {
      response.status(503).json({ message: 'File storage is not configured on this server.' });
      return;
    }

    const { folder, fileName, contentType } = z.object({
      folder: z.string().regex(/^[a-zA-Z0-9_-]+$/).max(64),
      fileName: z.string().min(1).max(255),
      contentType: z.string().min(1).max(127),
    }).parse(request.body);

    pruneStaleChunkedUploadSessions();

    const ext = fileName.split('.').pop() ?? '';
    const safeName = `${Date.now()}-${Math.random().toString(36).slice(2)}${ext ? '.' + ext : ''}`;
    const filePath = `lms-uploads/${request.authIdentity!.companyId}/${folder}/${safeName}`;

    const adminApp = getApps().length > 0 ? getApp() : initializeApp();
    const bucket = getStorage(adminApp).bucket(storageBucket);
    const [gcsUploadUrl] = await bucket.file(filePath).createResumableUpload({
      metadata: { contentType },
      public: true,
    });

    const sessionId = randomUUID();
    const publicUrl = `https://storage.googleapis.com/${storageBucket}/${filePath}`;
    chunkedUploadSessions.set(sessionId, { gcsUploadUrl, path: filePath, publicUrl, createdAt: Date.now() });

    response.json({ sessionId, path: filePath, publicUrl });
  } catch (error) {
    next(error);
  }
});

app.put('/api/storage/chunked-upload/chunk', async (request, response, next) => {
  try {
    const { sessionId, start, end, total } = z.object({
      sessionId: z.string().min(1),
      start: z.coerce.number().int().min(0),
      end: z.coerce.number().int().min(0),
      total: z.coerce.number().int().min(1),
    }).parse(request.query);

    const session = chunkedUploadSessions.get(sessionId);
    if (!session) {
      response.status(404).json({ message: 'Upload session not found or expired. Please restart the upload.' });
      return;
    }

    // Chunk bodies are raw bytes (application/octet-stream), not JSON, so the global
    // express.json() above leaves them unparsed. Rather than run them through a body-parser
    // stream parser (express.raw() takes 20-30+ seconds for a multi-MB body here — the Functions
    // runtime pre-buffers the whole request before Express sees it, and stream-based parsers
    // interact badly with that already-consumed stream), read the pre-buffered body directly —
    // req.rawBody is populated by the firebase-functions request wrapper before Express runs.
    const chunk = (request as express.Request & { rawBody?: Buffer }).rawBody;
    if (!Buffer.isBuffer(chunk) || chunk.length === 0) {
      response.status(400).json({ message: 'No chunk data received.' });
      return;
    }

    const gcsResponse = await fetch(session.gcsUploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Content-Length': String(chunk.length),
      },
      // Cast rather than rely on structural BodyInit matching: editors pinned to a different
      // TypeScript/lib version than the project's (node_modules/typescript, which builds and
      // deploys cleanly) can disagree with Node's own runtime-accurate fetch typing here — and
      // this project's own lib config doesn't even include the DOM-only 'BodyInit' type name.
      body: chunk as any,
    });

    if (gcsResponse.status === 308) {
      // Resume Incomplete — GCS has this chunk, more are expected.
      response.status(202).json({ complete: false });
      return;
    }

    if (gcsResponse.status === 200 || gcsResponse.status === 201) {
      chunkedUploadSessions.delete(sessionId);
      response.json({ complete: true, url: session.publicUrl, path: session.path });
      return;
    }

    chunkedUploadSessions.delete(sessionId);
    const details = await gcsResponse.text().catch(() => '');
    response.status(502).json({ message: `Storage upload failed (status ${gcsResponse.status}).`, details: details.slice(0, 500) });
  } catch (error) {
    next(error);
  }
});

// --- PPTX-to-PDF conversion endpoint ---

const execFileAsync = promisify(execFile);

function findLibreOfficeBinary(): string | null {
  if (process.platform === 'win32') {
    const candidates = [
      'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
      'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
    ];
    return candidates.find((p) => fs.existsSync(p)) ?? null;
  }
  // Linux/macOS — try well-known paths, then rely on PATH
  const candidates = ['/usr/bin/libreoffice', '/usr/bin/soffice', '/usr/local/bin/libreoffice', '/usr/local/bin/soffice'];
  const found = candidates.find((p) => fs.existsSync(p));
  return found ?? 'libreoffice';
}

/**
 * Converts a PPTX buffer to PDF using the Google Drive API.
 * The service account uploads the file, Drive converts it to Google Slides,
 * then we export it as PDF and delete the temporary Drive file.
 * Requires the Drive API to be enabled in the GCP project.
 */
async function convertPptxViaDriveApi(fileBuffer: Buffer): Promise<Buffer> {
  const { GoogleAuth } = await import('google-auth-library');
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/drive'] });
  const token = await auth.getAccessToken();
  if (!token) throw new Error('Unable to obtain Drive API access token.');

  const boundary = `pptx_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const metadata = JSON.stringify({
    name: `pptx_temp_${Date.now()}.pptx`,
    mimeType: 'application/vnd.google-apps.presentation',
  });
  const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

  const bodyParts = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: ${PPTX_MIME}\r\n\r\n`),
    fileBuffer,
    Buffer.from(`\r\n--${boundary}--`),
  ]);

  const uploadRes = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary="${boundary}"`,
        'Content-Length': String(bodyParts.length),
      },
      body: bodyParts,
    }
  );

  if (!uploadRes.ok) {
    const errText = await uploadRes.text().catch(() => uploadRes.statusText);
    throw new Error(`Drive upload failed (${uploadRes.status}): ${errText}`);
  }

  const { id: fileId } = (await uploadRes.json()) as { id: string };

  try {
    const exportRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}/export?mimeType=application/pdf`,
      { headers: { 'Authorization': `Bearer ${token}` } }
    );

    if (!exportRes.ok) {
      const errText = await exportRes.text().catch(() => exportRes.statusText);
      throw new Error(`Drive export failed (${exportRes.status}): ${errText}`);
    }

    return Buffer.from(await exportRes.arrayBuffer());
  } finally {
    // Best-effort: delete the temporary Drive file after export
    fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${token}` },
    }).catch(() => {});
  }
}

// Used to be a separate multer instance accepting the .pptx/.ppt file directly — but any
// stream-based multipart parser (multer/busboy) reliably fails with "Unexpected end of form" on
// this Firebase Functions deployment (the Functions runtime pre-buffers the whole request body
// before Express ever sees it, draining the stream multer expects to read from — see the SCORM
// upload route's own comment for the fuller explanation, and processScormZipBuffer for the same
// fix applied there first). This route no longer receives the file at all: the client already
// uploaded it via the ordinary chunked-upload relay (the SAME "content-items" upload every other
// content file goes through, well before this route is ever called) and just hands back the
// Storage path that upload already landed at — no second upload, no multer, nothing to fail.
app.post('/api/storage/convert-pptx', async (request, response, next) => {
  try {
    const { path: uploadedPath } = z.object({
      path: z.string().min(1),
    }).parse(request.body);

    // Only ever a path this server itself handed back from the earlier content-items upload for
    // this exact company — never let the client name an arbitrary bucket path to read.
    const expectedPrefix = `lms-uploads/${request.authIdentity!.companyId}/content-items/`;
    if (!uploadedPath.startsWith(expectedPrefix) || !/\.pptx?$/i.test(uploadedPath)) {
      response.status(400).json({ message: 'Invalid file reference. Please try uploading again.' });
      return;
    }

    if (!storageBucket) {
      response.status(503).json({ message: 'Firebase Storage is not configured on this server.' });
      return;
    }

    const adminApp = getApps().length > 0 ? getApp() : initializeApp();
    const bucket = getStorage(adminApp).bucket(storageBucket);
    const uploadedFile = bucket.file(uploadedPath);

    const [exists] = await uploadedFile.exists();
    if (!exists) {
      response.status(400).json({ message: 'Uploaded file could not be found. Please try uploading again.' });
      return;
    }

    const [fileBuffer] = await uploadedFile.download();
    const originalExtension = path.extname(uploadedPath) || '.pptx';

    let pdfBuffer: Buffer;

    const soffice = findLibreOfficeBinary();
    if (soffice) {
      // LibreOffice path (local dev or servers with LibreOffice installed)
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lms-pptx-'));
      const pptxPath = path.join(tmpDir, 'presentation' + originalExtension);
      fs.writeFileSync(pptxPath, fileBuffer);

      try {
        await execFileAsync(soffice, ['--headless', '--convert-to', 'pdf', '--outdir', tmpDir, pptxPath]);

        const pdfPath = path.join(tmpDir, 'presentation.pdf');
        if (!fs.existsSync(pdfPath)) {
          response.status(500).json({ message: 'PDF conversion failed: the output file was not produced.' });
          return;
        }

        pdfBuffer = fs.readFileSync(pdfPath);
      } finally {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          // Non-critical cleanup failure — temp files will be cleaned by the OS.
        }
      }
    } else {
      // Fallback: Google Drive API (works in Firebase Cloud Functions / Cloud Run)
      pdfBuffer = await convertPptxViaDriveApi(fileBuffer);
    }

    const safeName = `${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`;
    const filePath = `lms-uploads/${request.authIdentity!.companyId}/content-items/${safeName}`;
    const storageFile = bucket.file(filePath);
    await storageFile.save(pdfBuffer, { contentType: 'application/pdf' });
    await storageFile.makePublic();
    const pdfUrl = `https://storage.googleapis.com/${storageBucket}/${filePath}`;

    response.json({ pdfUrl });
  } catch (error) {
    next(error);
  }
});

app.get('/health', (_request, response) => {
  response.json({
    status: 'ok',
    passwordResetEmailConfigured: emailService.isConfigured(),
  });
});

app.get('/api/health', (_request, response) => {
  response.json({
    status: 'ok',
    passwordResetEmailConfigured: emailService.isConfigured(),
  });
});

app.get('/api/bootstrap', async (request, response, next) => {
  try {
    const repository = request.repository!;
    const bootstrap = await repository.getBootstrap(getAuthenticatedIdentity(request));
    // plan rides along here (rather than a separate endpoint) since bootstrap is already the
    // "give the client everything it needs on load" call every profile makes — the client uses
    // it to hide plan-gated nav items (see plan-features.ts on both sides). libraryManagementEnabled
    // rides along the same way, for the Library-plan-gated Library nav item.
    // libraryAvailableCopies, however, has to be adjusted here rather than inside getBootstrap —
    // repository.ts has no idea interlibrary loans exist at all (see
    // interlibrary-loan-repository.ts's own top-of-file comment on why that's a deliberate, one-
    // directional exception: a book this company is lending out via an approved/sent interlibrary
    // loan is just as unavailable locally as one checked out to one of its own students, and
    // every role that can see availability at all needs to see it correctly.
    if (bootstrap.libraryAvailableCopies && request.libraryManagementEnabled) {
      const outgoingLoans = await getActiveOutgoingInterlibraryLoanCounts(request.authIdentity!.companyId!);
      for (const [resourceId, count] of Object.entries(outgoingLoans)) {
        if (bootstrap.libraryAvailableCopies[resourceId] !== undefined) {
          bootstrap.libraryAvailableCopies[resourceId] = Math.max(0, bootstrap.libraryAvailableCopies[resourceId] - count);
        }
      }
    }
    response.json({ ...bootstrap, plan: request.companyPlan, libraryManagementEnabled: request.libraryManagementEnabled === true });
  } catch (error) {
    next(error);
  }
});

// Public, pre-login default: shown at the plain /login route, and as the fallback for any
// visitor whose URL either names no company at all or a slug that doesn't resolve to one (see
// GET /api/companies/:slug/branding below) — there's no way to know which company an
// unauthenticated visitor belongs to without either asking them to type something first (tried
// and deliberately reverted — see the login-screen retrofit plan) or the company being named
// directly in the URL itself, which is what that route is for. This one stays the
// Super-Admin-managed shared look (see super-admin-routes.ts's own branding routes).
app.get('/api/branding', async (_request, response, next) => {
  try {
    response.json(await getPlatformBranding());
  } catch (error) {
    next(error);
  }
});

app.put('/api/branding', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const payload = brandingSettingsSchema.parse(request.body);
    response.json(await repository.updateBranding(payload));
  } catch (error) {
    next(error);
  }
});

// Public, pre-login, for a company reached by its own branded login URL (.../login/:slug — see
// app.routes.ts). Unlike the shared default above, the company IS known here — directly from the
// URL, with no visitor input needed — so this can safely return that one company's own branding.
// 404s (rather than falling back to the default itself) for an unset/unrecognized slug, letting
// the client fall back to GET /api/branding — the exact same shared look an unslugged /login
// shows, so a bad/stale bookmark degrades gracefully instead of erroring. Added to requireAuth's/
// attachRequestContext's public-path prefix exceptions below (this repo's other unauthenticated
// GET, unlike /api/branding, needs a wildcard segment a plain Set can't hold).
app.get('/api/companies/:slug/branding', async (request, response, next) => {
  try {
    const company = await getCompanyRecordBySlug(request.params['slug'] as string);
    if (!company) {
      response.status(404).json({ message: 'No company found for this login URL.' });
      return;
    }

    const repository = createLmsRepository(company.id);
    response.json({ companyName: company.name, branding: await repository.getBranding() });
  } catch (error) {
    next(error);
  }
});

// Authenticated counterpart of the public GET /api/branding above: returns the CALLER'S OWN
// company's branding via request.repository, instead of always falling back to defaultCompanyId.
// Any logged-in role may read it (matches the public route's own no-role-restriction convention) —
// used once a session exists (see LmsBrandingService.refreshForAuthenticatedSession on the
// client), so a non-default company's admin/manager/student sees their own real logo/theme
// instead of another company's.
app.get('/api/auth/branding', async (request, response, next) => {
  try {
    const repository = request.repository!;
    response.json(await repository.getBranding());
  } catch (error) {
    next(error);
  }
});

// Admin-only: the stored authHeaderValue is never included in this response — see
// getHrIntegrationConfig/redactHrIntegrationConfig in repository.ts.
app.get('/api/admin/hr-integration', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    response.json(await repository.getHrIntegrationConfig());
  } catch (error) {
    next(error);
  }
});

app.put('/api/admin/hr-integration', requireAdministrator, requirePlanFeature('admin-hr-integration'), async (request, response, next) => {
  try {
    const repository = request.repository!;
    const payload = hrIntegrationConfigUpdateSchema.parse(request.body);
    const result = await repository.updateHrIntegrationConfig(payload);

    const actorIdentity = getAuthenticatedIdentity(request);
    void repository.recordAuditLog({
      action: 'admin.hr-integration.updated',
      actorEmail: actorIdentity?.email ?? null,
      actorRole: actorIdentity?.role as AuditLogRecordInput['actorRole'] ?? null,
      summary: `${actorIdentity?.email ?? 'An administrator'} updated the HR system integration settings.`,
    }).catch(() => {});

    response.json(result);
  } catch (error) {
    next(error);
  }
});

// Admin-only write side — reading the current counts rides along in bootstrap for every role
// instead (see repository.getBootstrap), since a manager needs them just to know whether to show
// a "Submit for Approval" action at all.
app.put('/api/approval-workflow-settings', requireAdministrator, requirePlanFeature('admin-approval-settings'), async (request, response, next) => {
  try {
    const repository = request.repository!;
    const payload = approvalWorkflowSettingsUpdateSchema.parse(request.body);
    response.json(await repository.updateApprovalWorkflowSettings(payload));
  } catch (error) {
    next(error);
  }
});

// Admin-only write side — reading the current template rides along in bootstrap for every role
// instead (see repository.getBootstrap), since a student session needs it to render its own
// course-completion certificates.
app.put('/api/certificate-template', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const payload = certificateTemplateUpdateSchema.parse(request.body);
    response.json(await repository.updateCertificateTemplate(payload));
  } catch (error) {
    next(error);
  }
});

app.post('/api/admin/hr-integration/sync', requireAdministrator, requirePlanFeature('admin-hr-integration'), async (request, response, next) => {
  try {
    const repository = request.repository!;
    const result = await repository.syncRosterFromHr();
    if ('error' in result) {
      response.status(result.error === 'not-configured' ? 400 : 502).json({ message: result.message });
      return;
    }

    response.json(result.summary);
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/login', async (request, response, next) => {
  try {
    const credentials = loginRequestSchema.parse(request.body);
    const candidateCompanyIds = await resolveCompanyIdsForLoginIdentifier(credentials.username);

    let companyId: string | null = null;
    let authenticated: Awaited<ReturnType<LmsRepository['authenticate']>> = null;
    for (const candidateCompanyId of candidateCompanyIds) {
      const candidateResult = await createLmsRepository(candidateCompanyId).authenticate(credentials);
      if (candidateResult) {
        companyId = candidateCompanyId;
        authenticated = candidateResult;
        break;
      }
    }

    if (!companyId || !authenticated) {
      response.status(401).json({ message: 'Invalid login credentials.' });
      return;
    }

    // Refuse a fresh login outright for an expired/inactive company, rather than issuing a token
    // that only fails on the very next request (attachRequestContext's own copy of this check) —
    // that left the user thinking they'd logged in successfully with no explanation for the
    // confusing failure right after. Checked after credentials are verified (not before) so this
    // can't be used to probe whether a given username's company has lapsed without a real password.
    if (!(await getCompanySubscriptionContext(companyId)).active) {
      response.status(403).json({ message: "Your company's SkillsConnect subscription has expired. Please contact your administrator.", reason: 'subscription-inactive' });
      return;
    }

    // No Training Manager profile at all on a Starter plan — treated as an ordinary invalid-
    // credentials response rather than a distinct error, so this doesn't double as a way to
    // probe which plan a company is on.
    if (authenticated.role === 'training-manager' && !isFeatureAllowedForPlan(await getCompanyPlan(companyId), 'training-manager-profile')) {
      response.status(401).json({ message: 'Invalid login credentials.' });
      return;
    }

    // Fire-and-forget: feeds the Super Admin Reporting tab's "number of logins" column, but a
    // failure here must never turn an already-successful, fully-authorized login into an error
    // response for the user — the .catch swallows it rather than leaving an unhandled rejection.
    void createLmsRepository(companyId).recordLogin(authenticated.accountId).catch(() => {});

    const token = jwt.sign(
      { role: authenticated.role, username: authenticated.username, email: authenticated.email, studentId: authenticated.studentId, companyId },
      jwtSecret,
      { expiresIn: jwtExpiresIn },
    );
    response.json({ ...authenticated, token });
  } catch (error) {
    next(error);
  }
});

// Shared by /api/auth/resolve-roles (MFA not required) and /api/auth/mfa/verify (MFA required
// and just confirmed) — both end up with the same plain ResolvedRoleEntry[] from the repository
// and need the same plan-filtering/dual-access-student/token-minting treatment before a response
// can go out. Returns null when no role survives the plan filter (caller responds 401).
async function finalizeLoginRoles(companyId: string, repository: LmsRepository, resolvedRoles: ResolvedRoleEntry[]) {
  // No Training Manager profile at all on a Starter plan — dropped before any of the logic
  // below, so a multi-role account (e.g. training-manager + student) simply never offers the
  // training-manager option rather than needing to be filtered out of it separately.
  let roles = isFeatureAllowedForPlan(await getCompanyPlan(companyId), 'training-manager-profile')
    ? resolvedRoles
    : resolvedRoles.filter((entry) => entry.role !== 'training-manager');

  if (roles.length === 0) {
    return null;
  }

  // Administrators and training managers always land on their own student workspace first —
  // give them a real, persistent linked profile right away if they don't already have one.
  const elevatedEntry = roles.find((r) => r.role === 'administrator') ?? roles.find((r) => r.role === 'training-manager');
  if (elevatedEntry && !roles.some((r) => r.role === 'student')) {
    const ensured = await repository.ensureSwitchStudentProfile(elevatedEntry.email);
    if (ensured) {
      roles = [
        ...roles,
        {
          role: 'student' as const,
          route: '/student-profile',
          username: elevatedEntry.username,
          email: elevatedEntry.email,
          studentId: ensured.studentId,
        },
      ];
    }
  }

  const companyUrlSlug = await getCompanyUrlSlug(companyId);
  return roles.map((r) => ({
    ...r,
    companyUrlSlug,
    token: jwt.sign(
      { role: r.role, username: r.username, email: r.email, studentId: r.studentId, companyId },
      jwtSecret,
      { expiresIn: jwtExpiresIn },
    ),
  }));
}

app.post('/api/auth/resolve-roles', async (request, response, next) => {
  try {
    const credentials = resolveRolesRequestSchema.parse(request.body);
    const candidateCompanyIds = await resolveCompanyIdsForLoginIdentifier(credentials.username);

    let companyId: string | null = null;
    let repository: LmsRepository | null = null;
    let outcome: Awaited<ReturnType<LmsRepository['resolveRoles']>> | null = null;
    for (const candidateCompanyId of candidateCompanyIds) {
      const candidateRepository = createLmsRepository(candidateCompanyId);
      const candidateOutcome = await candidateRepository.resolveRoles(credentials);
      if (candidateOutcome.status === 'mfa-required' || (candidateOutcome.status === 'ok' && candidateOutcome.roles.length > 0)) {
        companyId = candidateCompanyId;
        repository = candidateRepository;
        outcome = candidateOutcome;
        break;
      }
    }

    if (!companyId || !repository || !outcome) {
      response.status(401).json({ message: 'Invalid login credentials.' });
      return;
    }

    // Same "refuse a fresh login outright, don't just let it fail on the next request" reasoning
    // as /api/auth/login above.
    if (!(await getCompanySubscriptionContext(companyId)).active) {
      response.status(403).json({ message: "Your company's SkillsConnect subscription has expired. Please contact your administrator.", reason: 'subscription-inactive' });
      return;
    }

    if (outcome.status === 'mfa-required') {
      const challengeToken = jwt.sign(
        { mfaChallenge: true, companyId, accountIds: outcome.accountIds },
        jwtSecret,
        { expiresIn: '5m' },
      );
      response.json({ mfaRequired: true, challengeToken });
      return;
    }

    if (outcome.status !== 'ok') {
      response.status(401).json({ message: 'Invalid login credentials.' });
      return;
    }

    const rolesWithTokens = await finalizeLoginRoles(companyId, repository, outcome.roles);
    if (!rolesWithTokens) {
      response.status(401).json({ message: 'Invalid login credentials.' });
      return;
    }

    void repository.recordAuditLog({
      action: 'auth.login.success',
      actorEmail: rolesWithTokens[0]?.email ?? null,
      actorRole: rolesWithTokens[0]?.role ?? null,
      summary: `${rolesWithTokens[0]?.email ?? credentials.username} signed in.`,
    }).catch(() => {});

    response.json({ mfaRequired: false, roles: rolesWithTokens });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/mfa/verify', async (request, response, next) => {
  try {
    const { challengeToken, code } = mfaVerifyRequestSchema.parse(request.body);

    let challengePayload: { mfaChallenge?: unknown; companyId?: unknown; accountIds?: unknown };
    try {
      challengePayload = jwt.verify(challengeToken, jwtSecret) as typeof challengePayload;
    } catch {
      response.status(401).json({ message: 'This verification step has expired. Please log in again.' });
      return;
    }

    const companyId = typeof challengePayload.companyId === 'string' ? challengePayload.companyId : null;
    const accountIds = Array.isArray(challengePayload.accountIds)
      ? challengePayload.accountIds.filter((id): id is string => typeof id === 'string')
      : [];
    if (!challengePayload.mfaChallenge || !companyId || accountIds.length === 0) {
      response.status(401).json({ message: 'Invalid verification request. Please log in again.' });
      return;
    }

    if (!(await getCompanySubscriptionContext(companyId)).active) {
      response.status(403).json({ message: "Your company's SkillsConnect subscription has expired. Please contact your administrator.", reason: 'subscription-inactive' });
      return;
    }

    const repository = createLmsRepository(companyId);
    const outcome = await repository.finalizeMfaLogin(accountIds, code);

    if (outcome.status !== 'ok') {
      void repository.recordAuditLog({
        action: 'auth.mfa.verify-failed',
        actorEmail: null,
        actorRole: null,
        summary: 'A sign-in attempt entered an incorrect multi-factor code.',
      }).catch(() => {});
      response.status(401).json({ message: 'That code is incorrect or has expired.' });
      return;
    }

    const rolesWithTokens = await finalizeLoginRoles(companyId, repository, outcome.roles);
    if (!rolesWithTokens) {
      response.status(401).json({ message: 'Invalid login credentials.' });
      return;
    }

    void repository.recordAuditLog({
      action: 'auth.login.success',
      actorEmail: rolesWithTokens[0]?.email ?? null,
      actorRole: rolesWithTokens[0]?.role ?? null,
      summary: `${rolesWithTokens[0]?.email ?? 'A user'} signed in (multi-factor verified).`,
    }).catch(() => {});

    response.json({ mfaRequired: false, roles: rolesWithTokens });
  } catch (error) {
    next(error);
  }
});

// Self-service multi-factor auth management — every route below operates on the CALLER'S OWN
// account only (identity.email off their own already-verified session), same "you can only act
// on yourself" boundary as /api/auth/change-password above. The data model supports MFA for any
// role, but this pass only wires up the enroll/disable UI on the admin profile's Settings panel
// (see admin-profile.component.ts) — a training manager/student could call these directly, but
// nothing in their own UI surfaces them yet.
app.get('/api/auth/mfa/status', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Authentication required.' });
      return;
    }

    response.json(await request.repository.getMfaStatus(identity.email));
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/mfa/enroll/start', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Authentication required.' });
      return;
    }

    const result = await request.repository.startMfaEnrollment(identity.email);
    if (!result) {
      response.status(404).json({ message: 'No account found.' });
      return;
    }

    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/mfa/enroll/confirm', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Authentication required.' });
      return;
    }

    const { code } = mfaCodeRequestSchema.parse(request.body);
    const result = await request.repository.confirmMfaEnrollment(identity.email, code);
    if (result.status === 'invalid-code') {
      response.status(400).json({ message: 'That code is incorrect. Please try again.' });
      return;
    }

    void request.repository.recordAuditLog({
      action: 'auth.mfa.enabled',
      actorEmail: identity.email,
      actorRole: identity.role as AuditLogRecordInput['actorRole'],
      summary: `${identity.email} enabled multi-factor authentication.`,
    }).catch(() => {});

    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/mfa/disable', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Authentication required.' });
      return;
    }

    const { code } = mfaCodeRequestSchema.parse(request.body);
    const result = await request.repository.disableMfa(identity.email, code);
    if (result === 'invalid-code') {
      response.status(400).json({ message: 'That code is incorrect.' });
      return;
    }

    void request.repository.recordAuditLog({
      action: 'auth.mfa.disabled',
      actorEmail: identity.email,
      actorRole: identity.role as AuditLogRecordInput['actorRole'],
      summary: `${identity.email} disabled multi-factor authentication.`,
    }).catch(() => {});

    response.json({ status: result });
  } catch (error) {
    next(error);
  }
});

app.get('/api/auth/my-identity', async (request, response, next) => {
  try {
    const payload = readAuthenticatedSessionPayload(request);
    if (!payload?.email || !request.repository) {
      response.status(401).json({ message: 'Authentication required.' });
      return;
    }

    const identity = await request.repository.resolveAccountIdentity(payload.email);
    response.json({
      name: identity?.name ?? null,
      surname: identity?.surname ?? null,
      profileImageUrl: identity?.profileImageUrl ?? null,
      profileImageDataUrl: identity?.profileImageDataUrl ?? null,
    });
  } catch (error) {
    next(error);
  }
});

const myProfileImageSchema = z.object({
  profileImageUrl: z.string().nullable().optional(),
  profileImageDataUrl: z.string().nullable().optional(),
});

app.put('/api/auth/my-profile-image', async (request, response, next) => {
  try {
    const payload = readAuthenticatedSessionPayload(request);
    if (!payload?.email || !request.repository) {
      response.status(401).json({ message: 'Authentication required.' });
      return;
    }

    const image = myProfileImageSchema.parse(request.body);
    const updated = await request.repository.updateAccountProfileImage(payload.email, {
      profileImageUrl: image.profileImageUrl ?? null,
      profileImageDataUrl: image.profileImageDataUrl ?? null,
    });

    if (!updated) {
      response.status(404).json({ message: 'No linked profile found for this account.' });
      return;
    }

    response.json({ message: 'Profile picture updated.' });
  } catch (error) {
    next(error);
  }
});

app.get('/api/auth/switchable-roles', async (request, response, next) => {
  try {
    const payload = readAuthenticatedSessionPayload(request);
    if (!payload?.email || !payload.role || !request.repository) {
      response.status(401).json({ message: 'Authentication required.' });
      return;
    }

    // Union every role this email really has (e.g. an administrator viewing their student
    // workspace still has their underlying 'administrator' access) with what each of those
    // roles is allowed to switch into — not just what the *current* session's role allows —
    // so the option to go back up is still there no matter which workspace they're currently in.
    const realRoles = await request.repository.resolveRolesByEmail(payload.email);
    const candidateRoles = new Set<string>();
    for (const entry of realRoles) {
      candidateRoles.add(entry.role);
      for (const fallbackRole of fallbackSwitchableRolesForRole(entry.role)) {
        candidateRoles.add(fallbackRole);
      }
    }
    candidateRoles.delete(payload.role);

    // No Training Manager profile at all on a Starter plan (see login/resolve-roles/switch-role
    // above) — but resolveRolesByEmail reads real authAccounts rows, which still have role
    // 'training-manager' for anyone whose account was created before a later downgrade to
    // Starter. Login and switch-role both already refuse that role outright, so without this
    // filter here too, this list would keep offering a switch target that only ever 403s.
    if (!isFeatureAllowedForPlan(request.companyPlan!, 'training-manager-profile')) {
      candidateRoles.delete('training-manager');
    }

    response.json({ roles: Array.from(candidateRoles) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/switch-role', async (request, response, next) => {
  try {
    const { targetRole } = switchRoleRequestSchema.parse(request.body);

    // No Training Manager profile at all on a Starter plan (see requirePlanFeature and the
    // login/resolve-roles checks above) — a Starter account should never actually have this
    // role to switch to, but reject explicitly rather than relying on that.
    if (targetRole === 'training-manager' && !isFeatureAllowedForPlan(request.companyPlan!, 'training-manager-profile')) {
      response.status(403).json({ message: 'Your account does not have access to this role.' });
      return;
    }

    const payload = readAuthenticatedSessionPayload(request);
    if (!payload?.email || !request.repository) {
      response.status(401).json({ message: 'Token payload is invalid.' });
      return;
    }
    const repository = request.repository;

    const roles = await repository.resolveRolesByEmail(payload.email);
    // Every entry for this email shares the same underlying identity, so any resolved role
    // already carries the real display name — reuse it for fallback matches below too.
    const knownIdentity = roles.find((entry) => entry.name);
    let match: {
      role: 'administrator' | 'training-manager' | 'student';
      route: string;
      username: string;
      email: string;
      studentId?: string;
      name?: string;
      surname?: string;
    } | null | undefined = roles.find((roleEntry) => roleEntry.role === targetRole);

    // An admin/training-manager switching to Student for the first time has no linked student
    // record yet — give them a real, persistent one instead of falling back to a generic session.
    const hasElevatedAccess = roles.some((entry) => entry.role === 'administrator' || entry.role === 'training-manager');
    if (!match && targetRole === 'student' && hasElevatedAccess) {
      const ensured = await repository.ensureSwitchStudentProfile(payload.email);
      if (ensured) {
        match = {
          role: 'student',
          route: '/student-profile',
          username: payload.username,
          email: payload.email,
          studentId: ensured.studentId,
          name: knownIdentity?.name,
          surname: knownIdentity?.surname,
        };
      }
    }

    // Everyone now lands on their Student workspace by default, so the *current* session's role
    // is often 'student' even for an administrator or training manager — check whether any of
    // this email's real underlying roles grants access to targetRole, not just the current one.
    if (!match) {
      const grantingRole = roles.find((entry) => fallbackSwitchableRolesForRole(entry.role).includes(targetRole));
      if (grantingRole) {
        match = {
          role: targetRole,
          route: routeForTargetRole(targetRole),
          username: payload.username,
          email: payload.email,
          studentId: undefined,
          name: knownIdentity?.name,
          surname: knownIdentity?.surname,
        };
      }
    }

    match = match ?? fallbackRoleResolution(payload, targetRole);

    if (!match) {
      response.status(403).json({ message: 'Your account does not have access to this role.' });
      return;
    }

    const newToken = jwt.sign(
      { role: match.role, username: match.username, email: match.email, studentId: match.studentId, companyId: request.authIdentity!.companyId },
      jwtSecret,
      { expiresIn: jwtExpiresIn },
    );
    const companyUrlSlug = await getCompanyUrlSlug(request.authIdentity!.companyId!);

    response.json({ ...match, companyUrlSlug, token: newToken });
  } catch (error) {
    next(error);
  }
});

app.get('/api/auth/sso/microsoft/start', async (request, response, next) => {
  try {
    const config = resolveMicrosoftSsoConfig(request);
    if (!config) {
      response.status(503).json({ message: 'Microsoft SSO is not configured on the server.' });
      return;
    }

    const query = microsoftSsoStartQuerySchema.parse({
      role: typeof request.query['role'] === 'string' ? request.query['role'] : undefined,
    });

    const nonce = randomUUID();
    const appBaseUrl = resolveAppBaseUrl(request);
    const stateToken = jwt.sign(
      {
        nonce,
        role: query.role,
        appBaseUrl,
      } satisfies MicrosoftSsoState,
      jwtSecret,
      { expiresIn: '10m' },
    );

    const authorizeUrl = new URL(`https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0/authorize`);
    authorizeUrl.searchParams.set('client_id', config.clientId);
    authorizeUrl.searchParams.set('response_type', 'code');
    authorizeUrl.searchParams.set('redirect_uri', config.redirectUri);
    authorizeUrl.searchParams.set('response_mode', 'query');
    authorizeUrl.searchParams.set('scope', 'openid profile email');
    authorizeUrl.searchParams.set('state', stateToken);
    authorizeUrl.searchParams.set('nonce', nonce);
    authorizeUrl.searchParams.set('prompt', 'select_account');

    response.redirect(authorizeUrl.toString());
  } catch (error) {
    next(error);
  }
});

app.get('/api/auth/sso/microsoft/callback', async (request, response, next) => {
  try {
    const config = resolveMicrosoftSsoConfig(request);
    const appBaseUrl = resolveAppBaseUrl(request);

    if (!config) {
      response.redirect(buildMicrosoftSsoRedirect(appBaseUrl, {
        ssoError: 'Microsoft SSO is not configured on the server.',
      }));
      return;
    }

    const providerError = typeof request.query['error'] === 'string' ? request.query['error'] : null;
    if (providerError) {
      const providerErrorDescription = typeof request.query['error_description'] === 'string'
        ? request.query['error_description']
        : 'Sign-in was canceled or rejected by Microsoft.';
      response.redirect(buildMicrosoftSsoRedirect(appBaseUrl, {
        ssoError: providerErrorDescription,
      }));
      return;
    }

    const code = typeof request.query['code'] === 'string' ? request.query['code'] : '';
    const stateToken = typeof request.query['state'] === 'string' ? request.query['state'] : '';

    if (!code || !stateToken) {
      response.redirect(buildMicrosoftSsoRedirect(appBaseUrl, {
        ssoError: 'SSO callback is missing required parameters.',
      }));
      return;
    }

    const verifiedState = jwt.verify(stateToken, jwtSecret) as MicrosoftSsoState;
    const stateAppBaseUrl = typeof verifiedState.appBaseUrl === 'string' && verifiedState.appBaseUrl.trim()
      ? verifiedState.appBaseUrl
      : appBaseUrl;

    const tokenResponse = await fetch(`https://login.microsoftonline.com/${config.tenantId}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: config.redirectUri,
      }),
    });

    if (!tokenResponse.ok) {
      response.redirect(buildMicrosoftSsoRedirect(stateAppBaseUrl, {
        ssoError: 'Microsoft token exchange failed. Please try again.',
      }));
      return;
    }

    const tokenPayload = await tokenResponse.json() as { id_token?: string };
    if (!tokenPayload.id_token) {
      response.redirect(buildMicrosoftSsoRedirect(stateAppBaseUrl, {
        ssoError: 'Microsoft SSO response was incomplete.',
      }));
      return;
    }

    const idTokenClaims = decodeJwtPayload(tokenPayload.id_token);
    if (!idTokenClaims) {
      response.redirect(buildMicrosoftSsoRedirect(stateAppBaseUrl, {
        ssoError: 'Microsoft ID token could not be read.',
      }));
      return;
    }

    const tokenNonce = typeof idTokenClaims['nonce'] === 'string' ? idTokenClaims['nonce'] : '';
    if (!tokenNonce || tokenNonce !== verifiedState.nonce) {
      response.redirect(buildMicrosoftSsoRedirect(stateAppBaseUrl, {
        ssoError: 'SSO validation failed. Please sign in again.',
      }));
      return;
    }

    const email = resolveMicrosoftSsoEmail(idTokenClaims);
    if (!email) {
      response.redirect(buildMicrosoftSsoRedirect(stateAppBaseUrl, {
        ssoError: 'No corporate email address was provided by Microsoft.',
      }));
      return;
    }

    if (config.allowedEmailDomains.size) {
      const domain = email.split('@')[1]?.toLowerCase() || '';
      if (!domain || !config.allowedEmailDomains.has(domain)) {
        response.redirect(buildMicrosoftSsoRedirect(stateAppBaseUrl, {
          ssoError: 'Your email domain is not allowed for SSO access.',
        }));
        return;
      }
    }

    const ssoCandidateCompanyIds = await resolveCompanyIdsForLoginIdentifier(email);

    let ssoCompanyId: string | null = null;
    let authenticated: Awaited<ReturnType<LmsRepository['authenticateSso']>> = null;
    for (const candidateCompanyId of ssoCandidateCompanyIds) {
      const candidateResult = await createLmsRepository(candidateCompanyId).authenticateSso({
        email,
        role: verifiedState.role,
      });
      if (candidateResult) {
        ssoCompanyId = candidateCompanyId;
        authenticated = candidateResult;
        break;
      }
    }

    if (!ssoCompanyId || !authenticated) {
      response.redirect(buildMicrosoftSsoRedirect(stateAppBaseUrl, {
        ssoError: 'This Microsoft account is not linked to an LMS user.',
      }));
      return;
    }

    // Same "refuse a fresh login outright" reasoning as /api/auth/login above — this flow is a
    // full-page redirect, not an XHR call, so it reuses the ssoError query param login.ts already
    // reads and displays rather than the JSON reason field the other two login routes use.
    if (!(await getCompanySubscriptionContext(ssoCompanyId)).active) {
      response.redirect(buildMicrosoftSsoRedirect(stateAppBaseUrl, {
        ssoError: "Your company's SkillsConnect subscription has expired. Please contact your administrator.",
      }));
      return;
    }

    // Same fire-and-forget reasoning as /api/auth/login above.
    void createLmsRepository(ssoCompanyId).recordLogin(authenticated.accountId).catch(() => {});

    const token = jwt.sign(
      { role: authenticated.role, username: authenticated.username, email: authenticated.email, studentId: authenticated.studentId, companyId: ssoCompanyId },
      jwtSecret,
      { expiresIn: jwtExpiresIn },
    );

    const ssoPayload = encodeBase64UrlJson({
      role: authenticated.role,
      route: authenticated.route,
      username: authenticated.username,
      email: authenticated.email,
      studentId: authenticated.studentId,
      companyUrlSlug: await getCompanyUrlSlug(ssoCompanyId),
      token,
    });

    response.redirect(buildMicrosoftSsoRedirect(stateAppBaseUrl, { sso: ssoPayload }));
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/password-reset/request', async (request, response, next) => {
  try {
    const payload = passwordResetRequestSchema.parse(request.body);

    if (!emailService.isConfigured()) {
      response.status(503).json({ message: 'Password reset email is not configured on the server.' });
      return;
    }

    // Usually exactly one company matches this email — but if two companies happen to share it
    // (see resolveCompanyIdsForLoginIdentifier), send a working reset link for every one of them
    // rather than arbitrarily picking one, so the account the requester actually meant always
    // gets a real link regardless of Firestore's match order.
    const resetCandidateCompanyIds = await resolveCompanyIdsForLoginIdentifier(payload.email);
    for (const candidateCompanyId of resetCandidateCompanyIds) {
      const resetRequest = await createLmsRepository(candidateCompanyId).createPasswordResetRequest(payload.email);
      if (resetRequest) {
        const resetUrl = `${resolveAppBaseUrl(request)}/reset-password?token=${encodeURIComponent(resetRequest.token)}`;
        await emailService.sendPasswordResetEmail({
          to: resetRequest.accountEmail,
          username: resetRequest.username,
          resetUrl,
          expiresAt: resetRequest.expiresAt,
        });
      }
    }

    response.status(202).json({ message: 'If that email address exists in the LMS, a password reset link has been sent.' });
  } catch (error) {
    next(error);
  }
});

app.get('/api/auth/password-reset/validate', async (request, response, next) => {
  try {
    const token = String(request.query['token'] || '');
    if (!token) {
      response.status(400).json({ valid: false, message: 'Reset token is required.' });
      return;
    }

    const validateCompanyId = await resolveCompanyIdForPasswordResetToken(token);
    const status = validateCompanyId
      ? await createLmsRepository(validateCompanyId).getPasswordResetTokenStatus(token)
      : { valid: false };
    response.json(status);
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/password-reset/confirm', async (request, response, next) => {
  try {
    const payload = passwordResetConfirmSchema.parse(request.body);
    const confirmCompanyId = await resolveCompanyIdForPasswordResetToken(payload.token);
    const confirmRepository = confirmCompanyId ? createLmsRepository(confirmCompanyId) : null;
    const result = confirmRepository
      ? await confirmRepository.resetPassword(payload.token, payload.password)
      : null;

    if (!result) {
      response.status(400).json({ message: 'This password reset link is invalid or has expired.' });
      return;
    }

    void confirmRepository!.recordAuditLog({
      action: 'auth.password.reset-completed',
      actorEmail: result.email,
      actorRole: result.role as AuditLogRecordInput['actorRole'],
      summary: `${result.email} completed a password reset.`,
    }).catch(() => {});

    response.json({
      message: 'Password updated successfully.',
      username: result.username,
      route: result.route,
      role: result.role,
      email: result.email,
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/change-password', async (request, response, next) => {
  try {
    const payload = changePasswordSchema.parse(request.body);
    const identity = getAuthenticatedIdentity(request);

    // This endpoint has no current-password check, so it must only ever be usable on the
    // caller's own account — otherwise any authenticated session could take over any other
    // account (including an administrator's) just by knowing their email.
    if (!identity || !request.repository || identity.email.trim().toLowerCase() !== payload.email.trim().toLowerCase()) {
      response.status(403).json({ message: 'You can only change your own password.' });
      return;
    }

    const result = await request.repository.changePassword(payload);

    if (!result) {
      response.status(400).json({ message: 'Password could not be updated.' });
      return;
    }

    void request.repository.recordAuditLog({
      action: 'auth.password.changed',
      actorEmail: result.email,
      actorRole: result.role as AuditLogRecordInput['actorRole'],
      summary: `${result.email} changed their password.`,
    }).catch(() => {});

    response.json({
      message: 'Password updated successfully.',
      username: result.username,
      route: result.route,
      role: result.role,
      email: result.email,
    });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/managed-users/credentials', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const payload = managedUserCredentialsUpsertSchema.parse(request.body);

    // No Training Manager profile at all on a Starter plan — filtered out here rather than in
    // the repository, since this same upsert both creates NEW accounts and can promote an
    // EXISTING student account's role to 'manager', and neither should succeed under Starter.
    const allowedUsers = isFeatureAllowedForPlan(request.companyPlan!, 'training-manager-profile')
      ? payload.users
      : payload.users.filter((user) => user.role !== 'manager');
    const blockedByPlan = payload.users.length - allowedUsers.length;

    const usage = await getCompanyUsage(request.authIdentity!.companyId!);
    const result = await repository.upsertManagedUserCredentials(allowedUsers, usage?.licenseLimit);

    if (allowedUsers.length > 0) {
      const actorIdentity = getAuthenticatedIdentity(request);
      void repository.recordAuditLog({
        action: 'admin.managed-users.credentials-updated',
        actorEmail: actorIdentity?.email ?? null,
        actorRole: actorIdentity?.role as AuditLogRecordInput['actorRole'] ?? null,
        summary: `${actorIdentity?.email ?? 'An administrator'} set or updated credentials for ${allowedUsers.length} user(s).`,
      }).catch(() => {});
    }

    response.json({ ...result, skipped: result.skipped + blockedByPlan, skippedByPlan: blockedByPlan });
  } catch (error) {
    next(error);
  }
});

app.get('/api/offerings', async (request, response, next) => {
  try {
    const repository = request.repository!;
    const identity = getAuthenticatedIdentity(request);
    const isPrivileged = identity?.role === 'administrator' || identity?.role === 'training-manager';
    const offerings = await repository.listOfferings();
    response.json(isPrivileged ? offerings : maskAssessmentAnswerKey(offerings));
  } catch (error) {
    next(error);
  }
});

app.post('/api/offerings', requireManagerOrAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const offering = trainingOfferingSchema.parse(request.body);
    const created = await repository.createOffering(offering);

    if (!created) {
      response.status(409).json({ message: 'An offering with this id already exists.' });
      return;
    }

    response.status(201).json(created);
  } catch (error) {
    next(error);
  }
});

app.put('/api/offerings/:offeringId', requireManagerOrAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const update = trainingOfferingUpdateSchema.parse({ ...request.body, id: request.params['offeringId'] });
    const saved = await repository.updateOffering(update);

    if (!saved) {
      response.status(404).json({ message: 'Offering not found.' });
      return;
    }

    response.json(saved);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/offerings/:offeringId', requireManagerOrAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const deleted = await repository.deleteOffering(request.params['offeringId'] as string);

    if (!deleted) {
      response.status(404).json({ message: 'Offering not found.' });
      return;
    }

    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

// Applies as a true add/remove on the student's assignedOfferingIds, deliberately not routed
// through PUT /api/manager-state — that endpoint replaces a manager's *entire* patched student
// record, and a manager's local roster snapshot going stale for a student they didn't just edit
// (a second manager's concurrent assignment, most commonly) would otherwise silently revert it.
// See LmsRepository.setStudentOfferingAssignment / its Firestore override for the actual fix.
app.put('/api/students/:studentId/offering-assignment', requireManagerOrAdministrator, async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request)!;
    const repository = request.repository!;
    const studentId = request.params['studentId'] as string;

    if (!(await isOwnManagedStudent(repository, studentId, identity))) {
      response.status(403).json({ message: 'You do not have permission to assign courses for this student.' });
      return;
    }

    const body = studentOfferingAssignmentSchema.parse(request.body);
    const student = await repository.setStudentOfferingAssignment(studentId, body.offeringId, body.assigned, body.deadline);

    if (!student) {
      response.status(404).json({ message: 'Student or offering not found.' });
      return;
    }

    // This is the route the Assign Wizard/Create Group/individual "assign" actions actually go
    // through (see training-manager-data.service.ts's assignStudentToOffering) — patchManagerState
    // below has its own "newly assigned offering" email, but that only fires for its own full-
    // roster-replace callers (bulk student import), never for this one. Only on a genuine new
    // assignment, not a removal.
    if (body.assigned && emailService.isConfigured() && student.email) {
      const offerings = await repository.listOfferings();
      const offering = offerings.find((entry) => entry.id === body.offeringId);
      if (offering) {
        emailService.sendCourseAssignedEmail({
          to: student.email,
          studentName: `${student.name} ${student.surname}`.trim(),
          offeringTitle: offering.title,
          // This student's own per-course deadline, not the offering's shared legacy field.
          deadline: student.assignedOfferingDeadlines?.[body.offeringId] ?? offering.completionDeadline,
          appUrl: resolveAppBaseUrl(request),
        }).catch(() => { /* non-critical — do not fail the request */ });
      }
    }

    response.json(student);
  } catch (error) {
    next(error);
  }
});

// A real deletion — not routed through PUT /api/manager-state, whose production handler only
// ever upserts the students it's given and never removes one simply left out of the array (that
// was the actual bug: "deleting" a user client-side never removed their Firestore record or
// their login, so they reappeared on reload, their old credentials kept working, and they
// permanently occupied a license seat — see LmsRepository.deleteStudent / its Firestore override
// for the fix). Also removes the student's linked authAccounts login in the same transaction.
app.delete('/api/students/:studentId', requireManagerOrAdministrator, async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request)!;
    const repository = request.repository!;
    const studentId = request.params['studentId'] as string;

    if (!(await isOwnManagedStudent(repository, studentId, identity))) {
      response.status(403).json({ message: 'You do not have permission to delete this student.' });
      return;
    }

    const deleted = await repository.deleteStudent(studentId);

    if (!deleted) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    response.status(204).send();
  } catch (error) {
    next(error);
  }
});

app.get('/api/students/:studentId/snapshot', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    // A student may only read their own snapshot; an administrator may read any student's; a
    // training manager may read their own team's.
    if (!(await isOwnStudentRecord(repository, request.params.studentId, identity)) && !(await isOwnManagedStudent(repository, request.params.studentId, identity))) {
      response.status(403).json({ message: 'You do not have permission to view this student.' });
      return;
    }

    const snapshot = await repository.getStudentSnapshot(request.params.studentId);

    if (!snapshot) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    response.json(snapshot);
  } catch (error) {
    next(error);
  }
});

app.put('/api/students/:studentId/snapshot', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    // A student may only write their own snapshot; an administrator may write any student's; a
    // training manager may write their own team's.
    if (!(await isOwnStudentRecord(repository, request.params.studentId, identity)) && !(await isOwnManagedStudent(repository, request.params.studentId, identity))) {
      response.status(403).json({ message: 'You do not have permission to update this student.' });
      return;
    }

    const snapshot = studentSnapshotUpdateSchema.parse(request.body);
    const updated = await repository.updateStudentSnapshot(request.params.studentId, snapshot);

    if (!updated) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    response.json(updated);
  } catch (error) {
    next(error);
  }
});

// Issues a server-rendered, serial-numbered, QR-verifiable PDF certificate for a completed
// course — the tamper-resistant replacement for the client-side canvas PNG that
// generateCourseCompletionCertificate (student-data.service.ts) used to build and upload itself.
// Deliberately a separate route rather than something folded into the snapshot PUT above: that
// route's schema never even accepts issuedCertificates from a client (see StudentSnapshotUpdate
// in contracts.ts), so this is the ONLY way that field is ever written.
app.post('/api/students/:studentId/certificates/course-completion', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository || !identity.companyId) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;
    const studentId = request.params.studentId;

    // A student may only issue their own certificate; an administrator may issue any student's; a
    // training manager may issue their own team's.
    if (!(await isOwnStudentRecord(repository, studentId, identity)) && !(await isOwnManagedStudent(repository, studentId, identity))) {
      response.status(403).json({ message: 'You do not have permission to issue a certificate for this student.' });
      return;
    }

    const { offeringId } = issueCourseCompletionCertificateSchema.parse(request.body);

    const [snapshot, offerings] = await Promise.all([
      repository.getStudentSnapshot(studentId),
      repository.listOfferings(),
    ]);
    if (!snapshot) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    const offering = offerings.find((entry) => entry.id === offeringId);
    if (!offering) {
      response.status(404).json({ message: 'Course not found.' });
      return;
    }
    if (offering.certificateEnabled === false) {
      response.status(400).json({ message: 'This course does not issue a certificate.' });
      return;
    }

    // Trusts the same completion signal the rest of the app already does (see
    // offeringIssuesCertificate/syncCourseProgress in student-data.service.ts) — this route's own
    // job is making the ISSUED CERTIFICATE tamper-proof and uniquely verifiable, not re-deriving
    // course-completion truth from scratch.
    const course = snapshot.courses.find((entry) => entry.offeringId === offeringId)
      ?? snapshot.courses.find((entry) => entry.name === offering.title);
    if (!course?.completed) {
      response.status(400).json({ message: 'This course has not been completed yet.' });
      return;
    }

    const existingCertificate = snapshot.issuedCertificates.find((entry) => entry.offeringId === offeringId);
    if (existingCertificate) {
      response.json({ certificate: existingCertificate });
      return;
    }

    if (!storageBucket) {
      response.status(503).json({ message: 'Firebase Storage is not configured on this server.' });
      return;
    }

    const studentName = snapshot.profile.name.trim() || 'Learner';
    const completionDate = course.completedAt ?? new Date().toISOString().slice(0, 10);
    const certificateTemplate = await repository.getCertificateTemplate();
    const serialNumber = await generateUniqueCertificateSerial();
    const verifyUrl = `${resolveAppBaseUrl(request)}/verify/${serialNumber}`;

    const pdfBytes = await renderCourseCompletionCertificatePdf({
      studentName,
      courseName: offering.title,
      completionDate,
      serialNumber,
      verifyUrl,
      titleText: certificateTemplate.titleText,
      accentColor: certificateTemplate.accentColor,
      backgroundColor: certificateTemplate.backgroundColor,
      textColor: certificateTemplate.textColor,
      brandText: certificateTemplate.brandText,
      signatoryName: certificateTemplate.signatoryName,
      signatoryTitle: certificateTemplate.signatoryTitle,
    });

    const adminApp = getApps().length > 0 ? getApp() : initializeApp();
    const bucket = getStorage(adminApp).bucket(storageBucket);
    const safeCourseName = offering.title.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '') || 'certificate';
    const filePath = `lms-uploads/${identity.companyId}/certificates/${studentId}/${serialNumber}-${safeCourseName}.pdf`;
    const storageFile = bucket.file(filePath);
    await storageFile.save(Buffer.from(pdfBytes), { contentType: 'application/pdf' });
    await storageFile.makePublic();
    const fileUrl = `https://storage.googleapis.com/${storageBucket}/${filePath}`;

    const record: IssuedCertificateRecord = {
      id: `issued-cert-${randomUUID()}`,
      serialNumber,
      offeringId,
      courseName: offering.title,
      studentName,
      completionDate,
      issuedAt: new Date().toISOString(),
      fileUrl,
    };

    const result = await repository.addIssuedCertificate(studentId, record);
    if ('error' in result) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    // Only register the serial globally when OUR record actually won the idempotency race in
    // addIssuedCertificate — if a concurrent request for the same offering landed first,
    // result.certificate is THAT one (a different serial we just built a PDF for, for nothing;
    // an acceptable, rare bit of waste next to the alternative of two verifiable certificates
    // existing for one course completion).
    if (result.certificate.id === record.id) {
      const company = await getCompanyRecord(identity.companyId);
      await recordCertificateSerial({
        serialNumber,
        companyId: identity.companyId,
        studentId,
        certificateId: record.id,
        studentName,
        courseName: offering.title,
        companyName: company?.name ?? '',
        completionDate,
        issuedAt: record.issuedAt,
      });
    }

    response.json({ certificate: result.certificate });
  } catch (error) {
    next(error);
  }
});

// The one PUBLIC, unauthenticated way to confirm a certificate is real — an employer or auditor
// handed a printed certificate (or scanning its QR code) types/visits this with no SkillsConnect
// session at all. Deliberately returns only CertificateVerificationResult's minimal fields (see
// its own comment in contracts.ts), never the student's full record.
app.get('/api/certificates/verify/:serialNumber', async (request, response, next) => {
  try {
    const record = await lookupCertificateSerial(request.params.serialNumber);
    const result: CertificateVerificationResult = record
      ? {
          valid: true,
          serialNumber: record.serialNumber,
          studentName: record.studentName,
          courseName: record.courseName,
          companyName: record.companyName,
          completionDate: record.completionDate,
          issuedAt: record.issuedAt,
        }
      : { valid: false };

    response.json(result);
  } catch (error) {
    next(error);
  }
});

// Its own endpoint (rather than going through the snapshot route above) so a theme change gets
// repository.updateStudentThemePreference's scoped, race-free write instead of the general
// snapshot save's full read-modify-write, which is what let a slow/delayed autosave from an
// unrelated interaction silently revert a more recent theme choice — see that method's comment.
app.put('/api/students/:studentId/theme-preference', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    if (!(await isOwnStudentRecord(repository, request.params.studentId, identity)) && !(await isOwnManagedStudent(repository, request.params.studentId, identity))) {
      response.status(403).json({ message: 'You do not have permission to update this student.' });
      return;
    }

    const { themePreference } = studentThemePreferenceUpdateSchema.parse(request.body);
    const updated = await repository.updateStudentThemePreference(request.params.studentId, themePreference);

    if (!updated) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    response.json({ themePreference });
  } catch (error) {
    next(error);
  }
});

app.put('/api/students/:studentId/library-interests', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    if (!(await isOwnStudentRecord(repository, request.params.studentId, identity)) && !(await isOwnManagedStudent(repository, request.params.studentId, identity))) {
      response.status(403).json({ message: 'You do not have permission to update this student.' });
      return;
    }

    const { libraryInterests } = studentLibraryInterestsUpdateSchema.parse(request.body);
    const updated = await repository.updateStudentLibraryInterests(request.params.studentId, libraryInterests);

    if (!updated) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    response.json({ libraryInterests });
  } catch (error) {
    next(error);
  }
});

// KPI tables are deliberately NOT part of the general student snapshot above — they need a
// write split the snapshot endpoint can't express: a training manager can rewrite every field
// on every row, but a student may only fill in Employee scoring on rows that already exist. Two
// endpoints below enforce that split at the schema level rather than by trusting the client to
// only send the field it's allowed to.
// Full replace of a student's IDP table for the current IDP year — see repository.
// setIdpEntriesForStudent. Same permission gate as the KPI equivalent below, minus the
// weight-sum validation (IDP rows have no weight field).
app.put('/api/students/:studentId/idp-entries', requirePlanFeature('student-idp'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    if (identity.role !== 'administrator' && identity.role !== 'training-manager') {
      response.status(403).json({ message: 'Only a training manager or administrator can edit an IDP table.' });
      return;
    }
    if (!(await isOwnManagedStudent(repository, request.params['studentId'] as string, identity))) {
      response.status(403).json({ message: 'You can only edit an IDP table for your own team.' });
      return;
    }

    const body = idpEntriesReplaceSchema.parse(request.body);
    const entries = await repository.setIdpEntriesForStudent(request.params['studentId'] as string, body.entries);

    if (entries === null) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    response.json({ entries });
  } catch (error) {
    next(error);
  }
});

app.put('/api/students/:studentId/kpi-entries', requirePlanFeature('student-performance'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    if (identity.role !== 'administrator' && identity.role !== 'training-manager') {
      response.status(403).json({ message: 'Only a training manager or administrator can edit a KPI table.' });
      return;
    }
    if (!(await isOwnManagedStudent(repository, request.params['studentId'] as string, identity))) {
      response.status(403).json({ message: 'You can only edit a KPI table for your own team.' });
      return;
    }

    const body = kpiEntriesReplaceSchema.parse(request.body);

    // A KPI table is meant to add up to a complete picture of the role — a manager saving a
    // table that doesn't sum to 100% (missing coverage, or double-counted) would silently skew
    // every weighted rating downstream (kpiOverallWeightedRating here, the same computation on
    // the student's own view, and the admin performance report/gauge). Rejecting it here is what
    // actually enforces that, rather than just the client-side warning label — a request crafted
    // by hand, or sent before a client-side check existed, would otherwise sail through. Skipped
    // for an empty table (a manager who hasn't set up any KPIs yet isn't required to hit 100% of
    // nothing), and compared with a small tolerance since weights are entered as decimals and can
    // pick up floating-point rounding noise (e.g. three rows of 33.33... summing to 99.99...).
    const totalWeight = body.entries.reduce((total, entry) => total + entry.weight, 0);
    if (body.entries.length > 0 && Math.abs(totalWeight - 100) > 0.01) {
      response.status(400).json({
        message: `The KPI table's total weight must equal 100% before it can be saved (currently ${Math.round(totalWeight * 100) / 100}%).`,
      });
      return;
    }

    const entries = await repository.setKpiEntriesForStudent(request.params['studentId'] as string, body.entries);

    if (entries === null) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    response.json({ entries });
  } catch (error) {
    next(error);
  }
});

app.put('/api/students/:studentId/kpi-entries/employee-scoring', requirePlanFeature('student-performance'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    // A student may only score their own KPI table; an administrator may score any student's; a
    // training manager may score their own team's.
    if (!(await isOwnStudentRecord(repository, request.params['studentId'] as string, identity)) && !(await isOwnManagedStudent(repository, request.params['studentId'] as string, identity))) {
      response.status(403).json({ message: 'You do not have permission to update this student.' });
      return;
    }

    const body = kpiEmployeeScoringUpdateSchema.parse(request.body);
    const entries = await repository.updateKpiEmployeeScoring(request.params['studentId'] as string, body.entries);

    if (entries === null) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    // updateKpiEmployeeScoring only merges scoring onto rows that already exist in the CURRENT
    // year's table, matched by id — it never errors on an id it can't find (see repository.ts).
    // That's normally fine (a manager may have removed a row since the client last loaded it),
    // but if NONE of the submitted ids matched anything, the table has changed out from under the
    // client wholesale — most commonly because a manager opened a new KPI year while the client
    // still had the closed year's row ids staged locally. Silently 200-ing that would tell the
    // client its ratings saved when nothing was actually written. Surface it as a conflict instead
    // so the client rolls back its optimistic update and the user sees a real error to retry from.
    const entryIds = new Set(entries.map((entry) => entry.id));
    const matchedCount = body.entries.filter((update) => entryIds.has(update.id)).length;
    if (body.entries.length > 0 && matchedCount === 0) {
      response.status(409).json({
        message: 'These KPI ratings could not be saved because the KPI table has changed — for example, a new review year may have opened. Please refresh and try again.',
      });
      return;
    }

    response.json({ entries });
  } catch (error) {
    next(error);
  }
});

// Performance Gap Analysis: only a training manager or administrator may write it (a low rating
// is theirs to plan a response to, not the employee's to self-report), and — like employee
// scoring — it merges only these three fields onto rows that already exist in the CURRENT year's
// table, matched by id, so it can't be used to sneak an edit to the KPI text, weight, or any
// scoring field through this endpoint.
app.put('/api/students/:studentId/kpi-entries/gap-analysis', requirePlanFeature('student-performance'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    if (identity.role !== 'administrator' && identity.role !== 'training-manager') {
      response.status(403).json({ message: 'Only a training manager or administrator can update a performance gap analysis.' });
      return;
    }
    if (!(await isOwnManagedStudent(repository, request.params['studentId'] as string, identity))) {
      response.status(403).json({ message: 'You can only update a performance gap analysis for your own team.' });
      return;
    }

    const body = kpiGapAnalysisUpdateSchema.parse(request.body);
    const entries = await repository.updateKpiGapAnalysis(request.params['studentId'] as string, body.entries);

    if (entries === null) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    // Same stale-table guard as employee-scoring above — see that route for why.
    const entryIds = new Set(entries.map((entry) => entry.id));
    const matchedCount = body.entries.filter((update) => entryIds.has(update.id)).length;
    if (body.entries.length > 0 && matchedCount === 0) {
      response.status(409).json({
        message: 'This performance gap analysis could not be saved because the KPI table has changed — for example, a new review year may have opened. Please refresh and try again.',
      });
      return;
    }

    response.json({ entries });
  } catch (error) {
    next(error);
  }
});

// Bootstrap only carries the current year's KPI entries (see getBootstrap) to keep its payload
// from growing with every year opened; a year selector fetches a past (or current) year here on
// demand instead. Same access rule as scoring a student's table: a student may only see their
// own KPI history, managers/admins may see any student's.
// Bootstrap only carries the current IDP year — this fetches any other (or the current) year on
// demand, e.g. when a year selector picks a past year to browse. Manager/admin, or the student
// themselves for their own record.
app.get('/api/students/:studentId/idp-entries/:year', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    if (!(await isOwnStudentRecord(repository, request.params.studentId, identity)) && !(await isOwnManagedStudent(repository, request.params.studentId, identity))) {
      response.status(403).json({ message: 'You do not have permission to view this student.' });
      return;
    }

    const year = Number(request.params.year);
    if (!Number.isInteger(year)) {
      response.status(400).json({ message: 'Year must be a whole number.' });
      return;
    }

    const entries = await repository.getIdpEntriesForStudentYear(request.params.studentId, year);
    if (entries === null) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    response.json({ entries });
  } catch (error) {
    next(error);
  }
});

// The manager-facing "open a new IDP year" action — org-wide, so only a training manager or
// administrator may call it. See repository.openIdpYear: unlike KPI, nothing carries forward —
// every student's plan starts blank under the new year, the year being closed is left exactly as
// it was, and currentIdpYear moves forward to the new year.
app.post('/api/idp-years/open', requirePlanFeature('student-idp'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    if (identity.role !== 'administrator' && identity.role !== 'training-manager') {
      response.status(403).json({ message: 'Only a training manager or administrator can open a new IDP year.' });
      return;
    }

    const body = openIdpYearSchema.parse(request.body);
    const result = await repository.openIdpYear(body.year);
    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.get('/api/students/:studentId/kpi-entries/:year', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    if (!(await isOwnStudentRecord(repository, request.params.studentId, identity)) && !(await isOwnManagedStudent(repository, request.params.studentId, identity))) {
      response.status(403).json({ message: 'You do not have permission to view this student.' });
      return;
    }

    const year = Number(request.params.year);
    if (!Number.isInteger(year)) {
      response.status(400).json({ message: 'Year must be a whole number.' });
      return;
    }

    const entries = await repository.getKpiEntriesForStudentYear(request.params.studentId, year);
    if (entries === null) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    response.json({ entries });
  } catch (error) {
    next(error);
  }
});

// The manager-facing "open a new KPI year" action — org-wide, so only a training manager or
// administrator may call it. See repository.openKpiYear for what actually happens: every
// student's current-year KPI definitions are copied forward into a brand-new year with every
// score cleared, the year being closed is left exactly as it was, and currentKpiYear moves
// forward to the new year.
app.post('/api/kpi-years/open', requirePlanFeature('student-performance'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    if (identity.role !== 'administrator' && identity.role !== 'training-manager') {
      response.status(403).json({ message: 'Only a training manager or administrator can open a new KPI year.' });
      return;
    }

    const body = openKpiYearSchema.parse(request.body);
    const result = await repository.openKpiYear(body.year);
    response.json(result);
  } catch (error) {
    next(error);
  }
});

// Manager-facing "submit this KPI table for sign-off" action — only meaningful once
// approvalWorkflowSettings.kpiApproversRequired >= 2, though nothing here actually needs to check
// that: submitting a table when it's still 1 just creates an approval chain of length 1, which
// decideKpiApproval immediately resolves to Approved on its very next (only) step.
app.post('/api/students/:studentId/kpi-entries/submit-for-approval', requirePlanFeature('student-performance'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    if (identity.role !== 'administrator' && identity.role !== 'training-manager') {
      response.status(403).json({ message: 'Only a training manager or administrator can submit a KPI table for approval.' });
      return;
    }
    if (!(await isOwnManagedStudent(repository, request.params['studentId'] as string, identity))) {
      response.status(403).json({ message: 'You can only submit a KPI table for approval for your own team.' });
      return;
    }

    const body = kpiApprovalSubmitSchema.parse(request.body);
    const submitter = await repository.resolveApprovingManagerIdentity(identity.email, identity.username);
    const approval = await repository.submitKpiTableForApproval(
      request.params['studentId'] as string,
      submitter.id,
      submitter.name,
      submitter.email,
      body.nextApproverId,
    );

    if (approval === null) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    response.json(approval);
  } catch (error) {
    next(error);
  }
});

// The current approver's decision on a submitted KPI table — only the record's own
// currentApproverEmail (or an administrator) may decide it; every other authenticated session,
// including the manager who submitted it, is rejected. See KpiApprovalRecord for why authorization
// resolves by email rather than the approver-pool id.
//
// Authorization is enforced INSIDE repository.decideKpiApproval, against the same fresh read it
// acts on — not as a separate pre-check here. A pre-check here reads the record, THEN calls
// decideKpiApproval (which reads it again); two near-simultaneous decisions could both pass a
// pre-check taken while the record still named the first approver, and the second would then get
// applied as if it were actually made by whoever the record had since advanced to. See
// KpiApprovalAuthorizationError / decideKpiApproval's own comment for the full reasoning.
app.put('/api/students/:studentId/kpi-entries/approval', requirePlanFeature('student-performance'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    const studentId = request.params['studentId'] as string;
    const body = kpiApprovalDecisionSchema.parse(request.body);

    let approval;
    try {
      approval = await repository.decideKpiApproval(studentId, body.decision, body.nextApproverId, {
        isAdministrator: identity.role === 'administrator',
        email: identity.email,
        studentId: identity.studentId,
      });
    } catch (error) {
      if (error instanceof KpiApprovalAuthorizationError) {
        response.status(403).json({ message: error.message });
        return;
      }
      throw error;
    }

    if (approval === null) {
      response.status(404).json({ message: 'Student not found.' });
      return;
    }

    response.json(approval);
  } catch (error) {
    next(error);
  }
});

// Succession-planning role selection: a manager flags one of their own team's positions as
// critical (team = every student whose lineManagerId is the manager's own EnrollmentStudentRecord
// id). There's no admin-managed catalog any more — admin is fully view-only for succession
// planning (see the GET /api/bootstrap scoping in repository.ts, which already hands an admin
// caller every role/nomination unfiltered for reporting).
app.post('/api/succession/roles', requireTrainingManager, requirePlanFeature('admin-succession'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    const ownerManagerId = await resolveOwnManagerStudentId(repository, identity);
    if (!ownerManagerId) {
      response.status(403).json({ message: 'Could not resolve your own manager profile.' });
      return;
    }

    const body = successionRoleInputSchema.parse(request.body);
    const role = await repository.createSuccessionRole(body, ownerManagerId);
    if (!role) {
      response.status(400).json({ message: 'That employee is not on your team, or their position is already flagged as a critical role.' });
      return;
    }

    response.status(201).json(role);
  } catch (error) {
    next(error);
  }
});

app.put('/api/succession/roles/:roleId', requireTrainingManager, requirePlanFeature('admin-succession'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    const roleId = request.params['roleId'] as string;
    if (!(await isOwnManagedRole(repository, roleId, identity))) {
      response.status(403).json({ message: 'You can only edit critical roles on your own team.' });
      return;
    }

    const body = successionRoleUpdateSchema.parse(request.body);
    const role = await repository.updateSuccessionRole(roleId, body);
    if (!role) {
      response.status(400).json({ message: 'That employee is not on your team, or their position is already flagged as a different critical role.' });
      return;
    }

    response.json(role);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/succession/roles/:roleId', requireTrainingManager, requirePlanFeature('admin-succession'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    if (!(await isOwnManagedRole(repository, request.params['roleId'] as string, identity))) {
      response.status(403).json({ message: 'You can only un-flag critical roles on your own team.' });
      return;
    }

    const deleted = await repository.deleteSuccessionRole(request.params['roleId'] as string);
    if (!deleted) {
      response.status(404).json({ message: 'Succession role not found.' });
      return;
    }

    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

// Successor nominations: only the role's own flagging manager may create/edit — see
// isOwnManagedRole. A learner never reaches these routes at all; their own earmarked status comes
// read-only through their student snapshot's successionStatus field instead.
app.post('/api/succession/nominations', requireTrainingManager, requirePlanFeature('admin-succession'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    const body = successorNominationCreateSchema.parse(request.body);
    if (!(await isOwnManagedRole(repository, body.roleId, identity))) {
      response.status(403).json({ message: 'You can only nominate successors for roles you manage.' });
      return;
    }

    const nominatedByManagerId = await resolveOwnManagerStudentId(repository, identity) ?? '';
    const nomination = await repository.createSuccessorNomination(body, nominatedByManagerId);
    if (!nomination) {
      response.status(404).json({ message: 'That employee is not eligible as a successor — pick someone from the same team who isn\'t already the incumbent.' });
      return;
    }

    response.status(201).json(nomination);
  } catch (error) {
    next(error);
  }
});

app.put('/api/succession/nominations/:nominationId', requireTrainingManager, requirePlanFeature('admin-succession'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    const existing = (await repository.listSuccessorNominations()).find((entry) => entry.id === request.params['nominationId']);
    if (!existing || !(await isOwnManagedRole(repository, existing.roleId, identity))) {
      response.status(403).json({ message: 'You can only edit nominations for roles you manage.' });
      return;
    }

    const body = successorNominationUpdateSchema.parse(request.body);
    const nomination = await repository.updateSuccessorNomination(request.params['nominationId'] as string, body);
    if (!nomination) {
      response.status(404).json({ message: 'Nomination not found.' });
      return;
    }

    response.json(nomination);
  } catch (error) {
    next(error);
  }
});

// Draft -> Active makes the nomination live and visible to the learner (and fires their
// notification); Active/Draft -> Withdrawn takes it down but never deletes it, preserving audit
// history — see LmsRepository.successionStatusTransitions for the allowed moves.
app.put('/api/succession/nominations/:nominationId/status', requireTrainingManager, requirePlanFeature('admin-succession'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    const existing = (await repository.listSuccessorNominations()).find((entry) => entry.id === request.params['nominationId']);
    if (!existing || !(await isOwnManagedRole(repository, existing.roleId, identity))) {
      response.status(403).json({ message: 'You can only change the status of nominations for roles you manage.' });
      return;
    }

    const body = successorNominationStatusUpdateSchema.parse(request.body);
    const nomination = await repository.setSuccessorNominationStatus(request.params['nominationId'] as string, body.status);
    if (!nomination) {
      response.status(409).json({ message: 'This status change is not allowed from the nomination\'s current status.' });
      return;
    }

    response.json(nomination);
  } catch (error) {
    next(error);
  }
});

// Training Providers: a flat, administrator-owned compliance directory under the Admin menu —
// no per-manager ownership to check (unlike succession's roles above), so plain
// requireAdministrator is enough. The list itself rides along in GET /api/bootstrap (see
// repository.getBootstrap), same as succession roles/nominations — no dedicated list route.
app.post('/api/training-providers', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = trainingProviderInputSchema.parse(request.body);
    const provider = await repository.createTrainingProvider(body);

    if (!provider) {
      response.status(400).json({ message: 'Provider name is required.' });
      return;
    }

    response.status(201).json(provider);
  } catch (error) {
    next(error);
  }
});

app.put('/api/training-providers/:providerId', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = trainingProviderInputSchema.parse(request.body);
    const provider = await repository.updateTrainingProvider(request.params['providerId'] as string, body);

    if (!provider) {
      response.status(404).json({ message: 'Training provider not found.' });
      return;
    }

    response.json(provider);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/training-providers/:providerId', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const deleted = await repository.deleteTrainingProvider(request.params['providerId'] as string);

    if (!deleted) {
      response.status(404).json({ message: 'Training provider not found.' });
      return;
    }

    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

// Approving Managers (Settings > Approval Settings): scoped per-record CRUD, same reasoning as
// Training Providers above and IDP/KPI entries elsewhere — a generic full-array-replace here (the
// old PATCH /api/manager-state trainingManagers field) let a stale client cache permanently delete
// another admin's concurrent addition, since the write path treats the array it's given as the
// complete, authoritative list. See ManagerStatePatch's own comment in contracts.ts.
app.post('/api/approving-managers', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = trainingManagerInputSchema.parse(request.body);

    const result = await repository.createApprovingManager(body);
    if ('status' in result) {
      if (result.status === 'email-taken') {
        response.status(409).json({ message: 'Another approving manager already uses this email address.' });
        return;
      }
      response.status(400).json({ message: 'Name and email are required.' });
      return;
    }

    response.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

app.put('/api/approving-managers/:managerId', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const managerId = request.params['managerId'] as string;
    const body = trainingManagerInputSchema.parse(request.body);

    const result = await repository.updateApprovingManager(managerId, body);
    if ('status' in result) {
      if (result.status === 'email-taken') {
        response.status(409).json({ message: 'Another approving manager already uses this email address.' });
        return;
      }
      if (result.status === 'not-found') {
        response.status(404).json({ message: 'Approving manager not found.' });
        return;
      }
      response.status(400).json({ message: 'Name and email are required.' });
      return;
    }

    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/approving-managers/:managerId', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const deleted = await repository.deleteApprovingManager(request.params['managerId'] as string);

    if (!deleted) {
      response.status(404).json({ message: 'Approving manager not found.' });
      return;
    }

    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

// Training Programmes: same shape as Training Providers above. providerIds is trusted as-is —
// referential integrity against the Training Providers directory (e.g. a deleted provider still
// named in some programme's providerIds) is not enforced here, same "no cascade" simplicity the
// base repository methods themselves accept.
app.post('/api/training-programmes', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = trainingProgrammeInputSchema.parse(request.body);
    const programme = await repository.createTrainingProgramme(body);

    if (!programme) {
      response.status(400).json({ message: 'Programme name is required.' });
      return;
    }

    response.status(201).json(programme);
  } catch (error) {
    next(error);
  }
});

app.put('/api/training-programmes/:programmeId', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = trainingProgrammeInputSchema.parse(request.body);
    const programme = await repository.updateTrainingProgramme(request.params['programmeId'] as string, body);

    if (!programme) {
      response.status(404).json({ message: 'Training programme not found.' });
      return;
    }

    response.json(programme);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/training-programmes/:programmeId', requireAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const deleted = await repository.deleteTrainingProgramme(request.params['programmeId'] as string);

    if (!deleted) {
      response.status(404).json({ message: 'Training programme not found.' });
      return;
    }

    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

// Library Management: gated on its own plan tier (see requireLibraryManagement and
// SubscriptionPlan's own comment in contracts.ts), not the individual plan-features.ts gates used
// elsewhere in this file. Catalog writes stay admin only — there's no separate "librarian" role —
// but the catalog itself (and derived availability) now rides along in GET /api/bootstrap for
// every role, backing the student-facing search & discovery screen (see getBootstrap's own
// comments). Only the raw
// checkout list stays admin-only. No dedicated list routes here, same convention as Training
// Providers above.
app.post('/api/library/resources', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryResourceInputSchema.parse(request.body);
    const result = await repository.createLibraryResource(body);

    if (!result) {
      response.status(400).json({ message: 'Title, author, language, and either a copy count (for a book) or a link (for an electronic resource/research material) are required.' });
      return;
    }

    if ('status' in result) {
      response.status(409).json({ message: 'Another item in this catalog already uses that barcode.' });
      return;
    }

    response.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/resources/:resourceId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryResourceInputSchema.parse(request.body);
    const result = await repository.updateLibraryResource(request.params['resourceId'] as string, body);

    if (!result) {
      response.status(404).json({ message: 'Resource not found, or the title/author/language/copies/link fields were incomplete.' });
      return;
    }

    if ('status' in result) {
      const message = result.status === 'barcode-taken'
        ? 'Another item in this catalog already uses that barcode.'
        : 'Cannot reduce copies below the number currently checked out, or change a book with active checkouts to another type.';
      response.status(409).json({ message });
      return;
    }

    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/resources/:resourceId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const result = await repository.deleteLibraryResource(request.params['resourceId'] as string);

    if (result.status === 'not-found') {
      response.status(404).json({ message: 'Resource not found.' });
      return;
    }

    if (result.status === 'has-active-checkouts') {
      response.status(409).json({ message: 'This book has copies still checked out — they must be returned before it can be removed.' });
      return;
    }

    const actorIdentity = getAuthenticatedIdentity(request);
    void repository.recordAuditLog({
      action: 'library.resource.deleted',
      actorEmail: actorIdentity?.email ?? null,
      actorRole: actorIdentity?.role as AuditLogRecordInput['actorRole'] ?? null,
      summary: `${actorIdentity?.email ?? 'An administrator'} deleted a library catalog resource.`,
      entityType: 'libraryResource',
      entityId: request.params['resourceId'] as string,
    }).catch(() => {});

    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

// Shared by the checkout and fulfill-hold routes below — both report the same checkout-side
// errorCodes, so this maps either result to the same response shape.
function respondWithLibraryCheckoutError(response: express.Response, errorCode: 'book-not-found' | 'not-a-book' | 'student-not-found' | 'no-copies-available' | 'branch-not-found'): void {
  const messagesByCode: Record<typeof errorCode, string> = {
    'book-not-found': 'Book not found.',
    'not-a-book': 'Only books can be checked out — electronic resources and research material are always accessible via their link.',
    'student-not-found': 'Learner not found.',
    'no-copies-available': 'No copies of this book are available right now.',
    'branch-not-found': 'Branch not found.',
  };
  response.status(errorCode === 'no-copies-available' ? 409 : 404).json({ message: messagesByCode[errorCode] });
}

app.post('/api/library/checkouts', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryCheckoutInputSchema.parse(request.body);
    const result = await repository.checkoutLibraryBook(body.bookId, body.studentId, body.dueDate, body.branchId);

    if ('errorCode' in result) {
      respondWithLibraryCheckoutError(response, result.errorCode);
      return;
    }

    response.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/checkouts/:checkoutId/return', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryReturnCheckoutInputSchema.parse(request.body);
    const result = await repository.returnLibraryCheckout(request.params['checkoutId'] as string, body.branchId);

    if ('errorCode' in result) {
      const messagesByCode: Record<typeof result.errorCode, string> = {
        'not-found': 'Checkout record not found.',
        'already-returned': 'This copy has already been returned.',
        'branch-not-found': 'Branch not found.',
      };
      response.status(result.errorCode === 'not-found' || result.errorCode === 'branch-not-found' ? 404 : 409).json({ message: messagesByCode[result.errorCode] });
      return;
    }

    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/checkouts/:checkoutId/fine', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryFineInputSchema.parse(request.body);
    const result = await repository.setLibraryCheckoutFine(request.params['checkoutId'] as string, body.fineAmount, body.fineStatus);

    if ('errorCode' in result) {
      response.status(404).json({ message: 'Checkout record not found.' });
      return;
    }

    response.json(result);
  } catch (error) {
    next(error);
  }
});

// Circulation and user services' "notices": deliberately admin-triggered, not automatic — see
// sendLibraryOverdueNotice's own comment.
app.post('/api/library/checkouts/:checkoutId/notice', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const result = await repository.sendLibraryOverdueNotice(request.params['checkoutId'] as string);

    if ('errorCode' in result) {
      response.status(result.errorCode === 'not-found' ? 404 : 409).json({
        message: result.errorCode === 'not-found' ? 'Checkout record not found.' : 'This copy has already been returned.',
      });
      return;
    }

    response.json(result);
  } catch (error) {
    next(error);
  }
});

// Circulation and user services' "holds" (= "bookings" in the feature request) — admin-only, see
// LibraryHoldRecord's own comment. Rides along in GET /api/bootstrap, same convention as
// checkouts — no dedicated list route.
app.post('/api/library/holds', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryHoldInputSchema.parse(request.body);
    const result = await repository.createLibraryHold(body.bookId, body.studentId);

    if ('errorCode' in result) {
      response.status(404).json({ message: result.errorCode === 'book-not-found' ? 'Book not found.' : result.errorCode === 'not-a-book' ? 'Only books can be held — electronic resources and research material are always accessible via their link.' : 'Learner not found.' });
      return;
    }

    response.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/holds/:holdId/cancel', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const result = await repository.cancelLibraryHold(request.params['holdId'] as string);

    if ('errorCode' in result) {
      response.status(result.errorCode === 'not-found' ? 404 : 409).json({
        message: result.errorCode === 'not-found' ? 'Hold not found.' : 'This hold has already been fulfilled or cancelled.',
      });
      return;
    }

    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/holds/:holdId/fulfill', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryFulfillHoldInputSchema.parse(request.body);
    const result = await repository.fulfillLibraryHold(request.params['holdId'] as string, body.dueDate, body.branchId);

    if ('errorCode' in result) {
      if (result.errorCode === 'not-found') {
        response.status(404).json({ message: 'Hold not found.' });
        return;
      }
      if (result.errorCode === 'not-pending') {
        response.status(409).json({ message: 'This hold has already been fulfilled or cancelled.' });
        return;
      }
      respondWithLibraryCheckoutError(response, result.errorCode);
      return;
    }

    response.json(result);
  } catch (error) {
    next(error);
  }
});

// Interlibrary loans: the one deliberate, narrow exception to this app's per-company data
// isolation — see interlibrary-loan-repository.ts's own top-of-file comment for exactly what
// crosses the company boundary and why it's safe. Deliberately NOT riding along in GET
// /api/bootstrap (unlike the rest of Library Management) — search/list here read every other
// company's own data, which is categorically more expensive than bootstrap's usual same-document
// reads, and interlibrary loans are an occasional, explicitly admin-triggered action.
app.get('/api/library/interlibrary/search', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const query = typeof request.query['query'] === 'string' ? request.query['query'] : '';
    const results = await searchInterlibraryNetwork(query, request.authIdentity!.companyId!);
    response.json(results);
  } catch (error) {
    next(error);
  }
});

app.get('/api/library/interlibrary/requests', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const results = await listInterlibraryLoanRequestsForCompany(request.authIdentity!.companyId!);
    response.json(results);
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/interlibrary/requests', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const body = libraryInterlibraryRequestInputSchema.parse(request.body);
    const result = await createInterlibraryLoanRequest(request.authIdentity!.companyId!, body.borrowingStudentId, body.lendingCompanyId, body.lendingResourceId);

    if ('errorCode' in result) {
      const messagesByCode: Record<typeof result.errorCode, string> = {
        'same-company': 'You already own this book — no need to borrow it from yourself.',
        'borrowing-company-not-found': 'Your own company record could not be found.',
        'lending-company-not-found': 'That library could not be found.',
        'student-not-found': 'Learner not found.',
        'resource-not-found': 'That book is no longer in that library\'s catalog.',
        'not-shareable': 'That library is no longer offering this book for interlibrary loan.',
        'no-copies-available': 'No copies of this book are available for interlibrary loan right now.',
      };
      response.status(result.errorCode === 'no-copies-available' ? 409 : 404).json({ message: messagesByCode[result.errorCode] });
      return;
    }

    // The creator is always the borrower.
    response.status(201).json(toInterlibraryLoanView(result, 'borrower'));
  } catch (error) {
    next(error);
  }
});

// Shared by every interlibrary loan status-transition route below — each repository function
// reports the same errorCode shape.
function respondWithInterlibraryLoanActionError(response: express.Response, errorCode: 'not-found' | 'wrong-company' | 'invalid-status' | 'no-copies-available'): void {
  const messagesByCode: Record<typeof errorCode, string> = {
    'not-found': 'Interlibrary loan request not found.',
    'wrong-company': 'This request does not belong to your library.',
    'invalid-status': 'This request is not in a state that allows that action.',
    'no-copies-available': 'No copies of this book are available for interlibrary loan right now.',
  };
  response.status(errorCode === 'not-found' ? 404 : 409).json({ message: messagesByCode[errorCode] });
}

// Same callerRole/borrowingStudentId-redaction shape as listInterlibraryLoanRequestsForCompany's
// own view — every mutation route below hands its result straight back to whichever company
// just acted on it, so that company's role in this one record is already known from which
// action it called, not from comparing ids.
function toInterlibraryLoanView(record: InterlibraryLoanRequestRecord, callerRole: 'borrower' | 'lender') {
  if (callerRole === 'borrower') {
    return { ...record, callerRole };
  }
  const { borrowingStudentId: _borrowingStudentId, ...withoutStudent } = record;
  return { ...withoutStudent, callerRole };
}

app.put('/api/library/interlibrary/requests/:requestId/approve', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const result = await decideInterlibraryLoanRequest(request.params['requestId'] as string, request.authIdentity!.companyId!, 'approved');
    if ('errorCode' in result) {
      respondWithInterlibraryLoanActionError(response, result.errorCode);
      return;
    }
    response.json(toInterlibraryLoanView(result, 'lender'));
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/interlibrary/requests/:requestId/decline', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const result = await decideInterlibraryLoanRequest(request.params['requestId'] as string, request.authIdentity!.companyId!, 'declined');
    if ('errorCode' in result) {
      respondWithInterlibraryLoanActionError(response, result.errorCode);
      return;
    }
    response.json(toInterlibraryLoanView(result, 'lender'));
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/interlibrary/requests/:requestId/sent', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const result = await markInterlibraryLoanSent(request.params['requestId'] as string, request.authIdentity!.companyId!);
    if ('errorCode' in result) {
      respondWithInterlibraryLoanActionError(response, result.errorCode);
      return;
    }
    response.json(toInterlibraryLoanView(result, 'lender'));
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/interlibrary/requests/:requestId/returned', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const result = await markInterlibraryLoanReturned(request.params['requestId'] as string, request.authIdentity!.companyId!);
    if ('errorCode' in result) {
      respondWithInterlibraryLoanActionError(response, result.errorCode);
      return;
    }
    response.json(toInterlibraryLoanView(result, 'borrower'));
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/interlibrary/requests/:requestId/close', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const result = await closeInterlibraryLoanRequest(request.params['requestId'] as string, request.authIdentity!.companyId!);
    if ('errorCode' in result) {
      respondWithInterlibraryLoanActionError(response, result.errorCode);
      return;
    }
    response.json(toInterlibraryLoanView(result, 'lender'));
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/interlibrary/requests/:requestId/cancel', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const result = await cancelInterlibraryLoanRequest(request.params['requestId'] as string, request.authIdentity!.companyId!);
    if ('errorCode' in result) {
      respondWithInterlibraryLoanActionError(response, result.errorCode);
      return;
    }
    response.json(toInterlibraryLoanView(result, 'borrower'));
  } catch (error) {
    next(error);
  }
});

// Acquisitions: a flat, admin-owned set of financial/procurement directories, same reasoning as
// Training Providers above — admin-only writes, but both admin and manager see the lists (see
// getBootstrap). The lists themselves ride along in GET /api/bootstrap — no dedicated list
// routes here.
app.post('/api/library/suppliers', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = librarySupplierInputSchema.parse(request.body);
    const supplier = await repository.createLibrarySupplier(body);
    if (!supplier) {
      response.status(400).json({ message: 'A supplier name is required.' });
      return;
    }
    response.status(201).json(supplier);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/suppliers/:supplierId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = librarySupplierInputSchema.parse(request.body);
    const supplier = await repository.updateLibrarySupplier(request.params['supplierId'] as string, body);
    if (!supplier) {
      response.status(404).json({ message: 'Supplier not found.' });
      return;
    }
    response.json(supplier);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/suppliers/:supplierId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const result = await repository.deleteLibrarySupplier(request.params['supplierId'] as string);
    if (result.status === 'not-found') {
      response.status(404).json({ message: 'Supplier not found.' });
      return;
    }
    if (result.status === 'in-use') {
      response.status(409).json({ message: 'This supplier is referenced by an order or subscription — remove those first.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

// Authority control — same CRUD shape as Suppliers above.
app.post('/api/library/authorities', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryAuthorityInputSchema.parse(request.body);
    const authority = await repository.createLibraryAuthority(body);
    if (!authority) {
      response.status(400).json({ message: 'A preferred term is required.' });
      return;
    }
    response.status(201).json(authority);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/authorities/:authorityId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryAuthorityInputSchema.parse(request.body);
    const authority = await repository.updateLibraryAuthority(request.params['authorityId'] as string, body);
    if (!authority) {
      response.status(404).json({ message: 'Authority record not found.' });
      return;
    }
    response.json(authority);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/authorities/:authorityId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const result = await repository.deleteLibraryAuthority(request.params['authorityId'] as string);
    if (result.status === 'not-found') {
      response.status(404).json({ message: 'Authority record not found.' });
      return;
    }
    if (result.status === 'in-use') {
      response.status(409).json({ message: 'This authority record is linked to one or more catalog resources — unlink those first.' });
      return;
    }

    const actorIdentity = getAuthenticatedIdentity(request);
    void repository.recordAuditLog({
      action: 'library.authority.deleted',
      actorEmail: actorIdentity?.email ?? null,
      actorRole: actorIdentity?.role as AuditLogRecordInput['actorRole'] ?? null,
      summary: `${actorIdentity?.email ?? 'An administrator'} deleted an authority-control record.`,
      entityType: 'libraryAuthority',
      entityId: request.params['authorityId'] as string,
    }).catch(() => {});

    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

// Live authority lookup against the real Library of Congress Linked Data Service (id.loc.gov) —
// a free, public, unauthenticated JSON API LC itself provides exactly for this ("suggest2"). This
// is what makes the cataloguing feature's LCSH/LCNAF support real rather than a locally bundled
// (and immediately stale) copy of the vocabulary: every lookup reflects LC's actual current
// authority file. Proxied server-side rather than called directly from the browser so this app
// controls the request/timeout/error handling in one place regardless of the admin's own
// network/CORS situation. type 'subject' searches LCSH (authorities/subjects); 'author' searches
// LCNAF (authorities/names) — the two LC maintains that this app's own authority types map onto.
app.get('/api/library/authorities/lookup', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const type = request.query['type'];
    const q = request.query['q'];
    if ((type !== 'author' && type !== 'subject') || typeof q !== 'string' || !q.trim()) {
      response.status(400).json({ message: 'A lookup needs type=author|subject and a non-empty q.' });
      return;
    }

    const vocabulary = type === 'author' ? 'names' : 'subjects';
    const lcUrl = `https://id.loc.gov/authorities/${vocabulary}/suggest2/?q=${encodeURIComponent(q.trim())}&count=15`;

    let lcResponse: Response;
    try {
      lcResponse = await fetch(lcUrl, { signal: AbortSignal.timeout(8000) });
    } catch {
      response.status(502).json({ message: 'Could not reach the Library of Congress lookup service — try again shortly.' });
      return;
    }

    if (!lcResponse.ok) {
      response.status(502).json({ message: 'The Library of Congress lookup service returned an error.' });
      return;
    }

    const payload = await lcResponse.json() as { hits?: Array<Record<string, unknown>> };
    const results = (payload.hits ?? [])
      .map((hit) => {
        const preferredTerm = typeof hit['aLabel'] === 'string' && hit['aLabel']
          ? hit['aLabel'] as string
          : (typeof hit['label'] === 'string' ? hit['label'] as string : '');
        const sourceUri = typeof hit['uri'] === 'string' ? hit['uri'] as string : '';
        const variant = typeof hit['vLabel'] === 'string' && hit['vLabel'] ? [hit['vLabel'] as string] : [];
        return { preferredTerm, sourceUri, variants: variant };
      })
      .filter((result) => result.preferredTerm && result.sourceUri);

    response.json({ results });
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/branches', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryBranchInputSchema.parse(request.body);
    const branch = await repository.createLibraryBranch(body);
    if (!branch) {
      response.status(400).json({ message: 'A branch name is required.' });
      return;
    }
    response.status(201).json(branch);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/branches/:branchId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryBranchInputSchema.parse(request.body);
    const branch = await repository.updateLibraryBranch(request.params['branchId'] as string, body);
    if (!branch) {
      response.status(404).json({ message: 'Branch not found.' });
      return;
    }
    response.json(branch);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/branches/:branchId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const result = await repository.deleteLibraryBranch(request.params['branchId'] as string);
    if (result.status === 'not-found') {
      response.status(404).json({ message: 'Branch not found.' });
      return;
    }
    if (result.status === 'in-use') {
      response.status(409).json({ message: 'This branch still has catalog resources, copies, or a pending transfer linked to it.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

const branchTransferErrorMessages: Record<string, string> = {
  'copy-not-found': 'That copy could not be found.',
  'branch-not-found': 'That branch could not be found.',
  'same-branch': 'That copy is already at this branch.',
  'transfer-already-pending': 'This copy already has a transfer in progress.',
  'not-found': 'Transfer not found.',
  'invalid-status': 'This transfer has already been completed or cancelled.',
};

app.post('/api/library/branch-transfers', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryBranchTransferInputSchema.parse(request.body);
    const result = await repository.createLibraryBranchTransfer(body);
    if ('errorCode' in result) {
      response.status(409).json({ message: branchTransferErrorMessages[result.errorCode] });
      return;
    }
    response.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/branch-transfers/:transferId/complete', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const result = await repository.completeLibraryBranchTransfer(request.params['transferId'] as string);
    if ('errorCode' in result) {
      response.status(result.errorCode === 'not-found' ? 404 : 409).json({ message: branchTransferErrorMessages[result.errorCode] });
      return;
    }
    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/branch-transfers/:transferId/cancel', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const result = await repository.cancelLibraryBranchTransfer(request.params['transferId'] as string);
    if ('errorCode' in result) {
      response.status(result.errorCode === 'not-found' ? 404 : 409).json({ message: branchTransferErrorMessages[result.errorCode] });
      return;
    }
    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/budgets', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryBudgetInputSchema.parse(request.body);
    const budget = await repository.createLibraryBudget(body);
    if (!budget) {
      response.status(400).json({ message: 'A label and a non-negative allocated amount are required.' });
      return;
    }
    response.status(201).json(budget);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/budgets/:budgetId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryBudgetInputSchema.parse(request.body);
    const budget = await repository.updateLibraryBudget(request.params['budgetId'] as string, body);
    if (!budget) {
      response.status(404).json({ message: 'Budget not found.' });
      return;
    }
    response.json(budget);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/budgets/:budgetId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const result = await repository.deleteLibraryBudget(request.params['budgetId'] as string);
    if (result.status === 'not-found') {
      response.status(404).json({ message: 'Budget not found.' });
      return;
    }
    if (result.status === 'in-use') {
      response.status(409).json({ message: 'This budget is referenced by an order or subscription — remove those first.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/orders', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryOrderInputSchema.parse(request.body);
    const order = await repository.createLibraryOrder(body);
    if (!order) {
      response.status(400).json({ message: 'Title, a valid supplier, order date, quantity and unit cost are required.' });
      return;
    }
    response.status(201).json(order);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/orders/:orderId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryOrderInputSchema.parse(request.body);
    const order = await repository.updateLibraryOrder(request.params['orderId'] as string, body);
    if (!order) {
      response.status(404).json({ message: 'Order not found, or the title/supplier/date/quantity/unit cost fields were incomplete.' });
      return;
    }
    response.json(order);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/orders/:orderId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const deleted = await repository.deleteLibraryOrder(request.params['orderId'] as string);
    if (!deleted) {
      response.status(404).json({ message: 'Order not found.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/orders/:orderId/receive', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryReceiveOrderInputSchema.parse(request.body);
    const result = await repository.receiveLibraryOrder(request.params['orderId'] as string, body.branchId);
    if ('errorCode' in result) {
      const messagesByCode: Record<typeof result.errorCode, string> = {
        'not-found': 'Order not found.',
        'invalid-status': 'This order has already been received or cancelled.',
        'branch-not-found': 'Pick a branch for the received copies to go to.',
      };
      response.status(result.errorCode === 'not-found' ? 404 : result.errorCode === 'branch-not-found' ? 400 : 409).json({ message: messagesByCode[result.errorCode] });
      return;
    }
    response.json(result);
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/subscriptions', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = librarySubscriptionInputSchema.parse(request.body);
    const subscription = await repository.createLibrarySubscription(body);
    if (!subscription) {
      response.status(400).json({ message: 'Title, renewal period, start date, renewal date and a non-negative cost are required.' });
      return;
    }
    response.status(201).json(subscription);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/subscriptions/:subscriptionId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = librarySubscriptionInputSchema.parse(request.body);
    const subscription = await repository.updateLibrarySubscription(request.params['subscriptionId'] as string, body);
    if (!subscription) {
      response.status(404).json({ message: 'Subscription not found, or the title/renewal period/dates/cost fields were incomplete.' });
      return;
    }
    response.json(subscription);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/subscriptions/:subscriptionId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const deleted = await repository.deleteLibrarySubscription(request.params['subscriptionId'] as string);
    if (!deleted) {
      response.status(404).json({ message: 'Subscription not found.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/legal-deposits', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = legalDepositInputSchema.parse(request.body);
    const deposit = await repository.createLegalDeposit(body);
    if (!deposit) {
      response.status(400).json({ message: 'Title, publisher, due date and a whole number of expected copies (1 or more) are required.' });
      return;
    }
    response.status(201).json(deposit);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/legal-deposits/:depositId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = legalDepositInputSchema.parse(request.body);
    const deposit = await repository.updateLegalDeposit(request.params['depositId'] as string, body);
    if (!deposit) {
      response.status(404).json({ message: 'Legal deposit record not found, or the title/publisher/due date/expected copies fields were incomplete.' });
      return;
    }
    response.json(deposit);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/legal-deposits/:depositId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const deleted = await repository.deleteLegalDeposit(request.params['depositId'] as string);
    if (!deleted) {
      response.status(404).json({ message: 'Legal deposit record not found.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/serials', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = librarySerialInputSchema.parse(request.body);
    const serial = await repository.createLibrarySerial(body);
    if (!serial) {
      response.status(400).json({ message: 'Title, publisher and frequency are required.' });
      return;
    }
    response.status(201).json(serial);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/serials/:serialId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = librarySerialInputSchema.parse(request.body);
    const serial = await repository.updateLibrarySerial(request.params['serialId'] as string, body);
    if (!serial) {
      response.status(404).json({ message: 'Serial not found, or the title/publisher/frequency fields were incomplete.' });
      return;
    }
    response.json(serial);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/serials/:serialId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const result = await repository.deleteLibrarySerial(request.params['serialId'] as string);
    if (result.status === 'not-found') {
      response.status(404).json({ message: 'Serial not found.' });
      return;
    }
    if (result.status === 'in-use') {
      response.status(409).json({ message: 'This serial has tracked issues — remove those first.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/serial-issues', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = librarySerialIssueInputSchema.parse(request.body);
    const issue = await repository.createLibrarySerialIssue(body);
    if (!issue) {
      response.status(400).json({ message: 'A valid serial, issue label and expected date are required.' });
      return;
    }
    response.status(201).json(issue);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/serial-issues/:issueId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = librarySerialIssueInputSchema.parse(request.body);
    const issue = await repository.updateLibrarySerialIssue(request.params['issueId'] as string, body);
    if (!issue) {
      response.status(404).json({ message: 'Issue not found, or the serial/issue label/expected date fields were incomplete.' });
      return;
    }
    response.json(issue);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/serial-issues/:issueId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const deleted = await repository.deleteLibrarySerialIssue(request.params['issueId'] as string);
    if (!deleted) {
      response.status(404).json({ message: 'Issue not found.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/item-copies', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryItemCopyInputSchema.parse(request.body);
    const copy = await repository.createLibraryItemCopy(body);
    if (!copy) {
      response.status(400).json({ message: 'A valid book resource and a copy number are required.' });
      return;
    }
    response.status(201).json(copy);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/item-copies/:copyId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryItemCopyInputSchema.parse(request.body);
    const copy = await repository.updateLibraryItemCopy(request.params['copyId'] as string, body);
    if (!copy) {
      response.status(404).json({ message: 'Copy not found, or the resource/copy number fields were incomplete.' });
      return;
    }
    response.json(copy);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/item-copies/:copyId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const deleted = await repository.deleteLibraryItemCopy(request.params['copyId'] as string);
    if (!deleted) {
      response.status(404).json({ message: 'Copy not found.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/stock-takes', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryStockTakeInputSchema.parse(request.body);
    const result = await repository.createLibraryStockTake(body);
    if (!result) {
      response.status(400).json({ message: 'A label is required.' });
      return;
    }
    response.status(201).json(result);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/stock-takes/:stockTakeId/complete', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const result = await repository.completeLibraryStockTake(request.params['stockTakeId'] as string);
    if (result.status === 'not-found') {
      response.status(404).json({ message: 'Stock take not found.' });
      return;
    }
    if (result.status === 'already-completed') {
      response.status(409).json({ message: 'This stock take is already completed.' });
      return;
    }
    if (result.status === 'pending-entries') {
      response.status(409).json({ message: 'Every copy must be checked off as found or not found before completing this stock take.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/stock-takes/:stockTakeId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const deleted = await repository.deleteLibraryStockTake(request.params['stockTakeId'] as string);
    if (!deleted) {
      response.status(404).json({ message: 'Stock take not found.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/stock-take-entries/:entryId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryStockTakeEntryResultSchema.parse(request.body);
    const result = await repository.updateLibraryStockTakeEntryResult(request.params['entryId'] as string, body.result);
    if (result.status === 'not-found') {
      response.status(404).json({ message: 'Stock take entry not found.' });
      return;
    }
    if (result.status === 'stock-take-closed') {
      response.status(409).json({ message: 'This stock take is already completed — its entries can no longer be changed.' });
      return;
    }
    response.json({ entry: result.entry, updatedCopy: result.updatedCopy });
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/digital-repository', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryDigitalRepositoryItemInputSchema.parse(request.body);
    const item = await repository.createLibraryDigitalRepositoryItem(body);
    if (!item) {
      response.status(400).json({ message: 'A title and an uploaded file are required.' });
      return;
    }
    response.status(201).json(item);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/digital-repository/:itemId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryDigitalRepositoryItemInputSchema.parse(request.body);
    const item = await repository.updateLibraryDigitalRepositoryItem(request.params['itemId'] as string, body);
    if (!item) {
      response.status(404).json({ message: 'Digital repository item not found, or the title/file fields were incomplete.' });
      return;
    }
    response.json(item);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/digital-repository/:itemId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const deleted = await repository.deleteLibraryDigitalRepositoryItem(request.params['itemId'] as string);
    if (!deleted) {
      response.status(404).json({ message: 'Digital repository item not found.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/announcements', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryAnnouncementInputSchema.parse(request.body);
    const announcement = await repository.createLibraryAnnouncement(body);
    if (!announcement) {
      response.status(400).json({ message: 'A title and a message are required.' });
      return;
    }
    response.status(201).json(announcement);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/announcements/:announcementId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryAnnouncementInputSchema.parse(request.body);
    const announcement = await repository.updateLibraryAnnouncement(request.params['announcementId'] as string, body);
    if (!announcement) {
      response.status(404).json({ message: 'Notice not found, or the title/message fields were incomplete.' });
      return;
    }
    response.json(announcement);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/announcements/:announcementId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const deleted = await repository.deleteLibraryAnnouncement(request.params['announcementId'] as string);
    if (!deleted) {
      response.status(404).json({ message: 'Notice not found.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/calendar-events', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryCalendarEventInputSchema.parse(request.body);
    const event = await repository.createLibraryCalendarEvent(body);
    if (!event) {
      response.status(400).json({ message: 'A title and a date are required.' });
      return;
    }
    response.status(201).json(event);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/calendar-events/:eventId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const body = libraryCalendarEventInputSchema.parse(request.body);
    const event = await repository.updateLibraryCalendarEvent(request.params['eventId'] as string, body);
    if (!event) {
      response.status(404).json({ message: 'Calendar event not found, or the title/date fields were incomplete.' });
      return;
    }
    response.json(event);
  } catch (error) {
    next(error);
  }
});

app.delete('/api/library/calendar-events/:eventId', requireAdministrator, requireLibraryManagement, async (request, response, next) => {
  try {
    const repository = request.repository!;
    const deleted = await repository.deleteLibraryCalendarEvent(request.params['eventId'] as string);
    if (!deleted) {
      response.status(404).json({ message: 'Calendar event not found.' });
      return;
    }
    response.status(204).end();
  } catch (error) {
    next(error);
  }
});

// Library Help: the chat widget's "pass complex queries to a person" escalation. Its own
// collection, gated only by requireLibraryManagement rather than requirePlanFeature
// ('student-messages') — that feature is excluded for the Library plan itself (see
// plan-features.ts), the one plan this widget lives on, so reusing it isn't possible. A ticket's
// studentId is always resolved from the caller's own session, never accepted from the request —
// there's no "staff creates a ticket on a student's behalf" case here, unlike theme-preference/
// library-interests, which do accept an admin editing their own managed student's record.
app.get('/api/library/help/tickets', requireLibraryManagement, async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const data = await request.repository.read();
    const isPrivileged = identity.role === 'administrator' || identity.role === 'training-manager';

    if (isPrivileged) {
      // A shared help-desk queue, not team-restricted — any staff member can see and pick up any
      // student's escalated chat, same reasoning as the digital repository/catalog being visible
      // to both admin and manager regardless of line-management structure.
      response.json(data.libraryHelpTickets);
      return;
    }

    const ownStudent = data.students.find((student) => student.id === identity.studentId)
      ?? (() => {
          const matches = data.students.filter((student) => student.email.trim().toLowerCase() === identity.email.trim().toLowerCase());
          return matches.length === 1 ? matches[0] : undefined;
        })();
    const ownTickets = ownStudent ? data.libraryHelpTickets.filter((ticket) => ticket.studentId === ownStudent.id) : [];
    response.json(ownTickets);
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/help/tickets', requireLibraryManagement, async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;
    const input = libraryHelpTicketCreateSchema.parse(request.body);

    const data = await repository.read();
    const ownStudent = data.students.find((student) => student.id === identity.studentId)
      ?? (() => {
          const matches = data.students.filter((student) => student.email.trim().toLowerCase() === identity.email.trim().toLowerCase());
          return matches.length === 1 ? matches[0] : undefined;
        })();
    if (!ownStudent) {
      response.status(403).json({ message: 'Only a student session can start a library help conversation.' });
      return;
    }

    const created = await repository.createLibraryHelpTicket(ownStudent.id, `${ownStudent.name} ${ownStudent.surname}`.trim(), input);
    if (!created) {
      response.status(400).json({ message: 'Library help request could not be created.' });
      return;
    }

    response.status(201).json(created);
  } catch (error) {
    next(error);
  }
});

app.post('/api/library/help/tickets/:ticketId/replies', requireLibraryManagement, async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;
    const { body } = libraryHelpReplyCreateSchema.parse(request.body);

    const data = await repository.read();
    const ticket = data.libraryHelpTickets.find((entry) => entry.id === request.params['ticketId']);
    if (!ticket) {
      response.status(404).json({ message: 'Library help conversation not found.' });
      return;
    }

    const isPrivileged = identity.role === 'administrator' || identity.role === 'training-manager';
    const ownsTicket = await isOwnStudentRecord(repository, ticket.studentId, identity);
    if (!isPrivileged && !ownsTicket) {
      response.status(403).json({ message: 'You do not have permission to reply to this conversation.' });
      return;
    }

    const authorType: 'student' | 'contact' = isPrivileged ? 'contact' : 'student';
    const sender = isPrivileged ? 'Library team' : ticket.studentName;

    const updated = await repository.addLibraryHelpReply(ticket.id, { sender, body, authorType });
    if (!updated) {
      response.status(400).json({ message: 'Reply could not be sent.' });
      return;
    }

    response.json(updated);
  } catch (error) {
    next(error);
  }
});

app.put('/api/library/help/tickets/:ticketId/status', requireLibraryManagement, async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const isPrivileged = identity.role === 'administrator' || identity.role === 'training-manager';
    if (!isPrivileged) {
      response.status(403).json({ message: 'Only a staff member can update this conversation.' });
      return;
    }

    const { status } = libraryHelpTicketStatusSchema.parse(request.body);
    const updated = await request.repository.setLibraryHelpTicketStatus(request.params['ticketId'] as string, status);
    if (!updated) {
      response.status(404).json({ message: 'Library help conversation not found.' });
      return;
    }

    response.json(updated);
  } catch (error) {
    next(error);
  }
});

// `students` and `externalTrainingRequests` are patched by replacing the entire collection (this
// is how "delete" features work — a record missing from the array is treated as deleted). Every
// legitimate caller only ever removes a few records at a time, from a
// fully-hydrated client list. An array far smaller than the current collection almost certainly
// means the caller sent a partial/stale list by mistake — refuse rather than silently delete
// everything else. Returns an error message, or null if the replacement looks safe.
function checkBulkReplaceGuard(currentCount: number, nextCount: number, label: string): string | null {
  const maxAllowedReduction = Math.max(3, Math.ceil(currentCount * 0.2));
  if (currentCount > 5 && nextCount < currentCount - maxAllowedReduction) {
    return `Refusing to replace ${currentCount} ${label} records with only ${nextCount}. This looks like an incomplete list rather than an intentional bulk delete — if you really do want to remove ${currentCount - nextCount} of them, delete them a few at a time instead.`;
  }

  return null;
}

// Email is the only thing tying a login (AuthAccountRecord) back to a directory entry
// (EnrollmentStudentRecord) whenever linkedStudentId isn't already set — see
// resolveStudentIdForAccount/syncLinkedAuthAccounts/ensureSwitchStudentProfile/
// upsertManagedUserCredentials in repository.ts, which all have to defensively "refuse to guess"
// whenever two students share one. This is the root-cause fix: refuse to ever let that ambiguity
// be created in the first place, at the one choke point every add/edit/bulk-import write goes
// through. Checks against both the resulting student roster AND any bare authAccount (a login
// with no id-matched student, e.g. a company admin) — a patch student ending up with the same
// email as one of those is exactly the same collision class, just on the other collection.
// Returns every conflicting email, or null if the patch is safe to apply.
function checkDuplicateStudentEmails(
  existingStudents: EnrollmentStudentRecord[],
  existingAuthAccounts: AuthAccountRecord[],
  patchStudents: EnrollmentStudentRecord[],
): string | null {
  const patchIds = new Set(patchStudents.map((student) => student.id));
  const emailOwnerId = new Map<string, string>();

  for (const student of existingStudents) {
    if (!patchIds.has(student.id)) {
      const email = student.email.trim().toLowerCase();
      if (email) {
        emailOwnerId.set(email, student.id);
      }
    }
  }

  for (const account of existingAuthAccounts) {
    if (!account.linkedStudentId || !patchIds.has(account.linkedStudentId)) {
      const email = account.email.trim().toLowerCase();
      if (email && !emailOwnerId.has(email)) {
        emailOwnerId.set(email, account.linkedStudentId ?? `auth-account:${account.id}`);
      }
    }
  }

  const conflicts = new Set<string>();
  for (const student of patchStudents) {
    const email = student.email.trim().toLowerCase();
    if (!email) {
      continue;
    }

    const ownerId = emailOwnerId.get(email);
    if (ownerId && ownerId !== student.id) {
      conflicts.add(student.email.trim());
      continue;
    }

    emailOwnerId.set(email, student.id);
  }

  if (!conflicts.size) {
    return null;
  }

  return `Email already in use by another user: ${[...conflicts].join(', ')}. Each user must have a unique email address.`;
}

app.put('/api/manager-state', async (request, response, next) => {
  try {
    const repository = request.repository!;
    const patch = managerStatePatchSchema.parse(request.body);

    if (patch.students || patch.externalTrainingRequests) {
      // These fields cover the student roster (including role/isAdmin) and external training
      // requests — student sessions legitimately PATCH this same endpoint for their own
      // mentorship/message data, but must not be able to touch these manager/admin-owned
      // collections, or a student could e.g. grant themselves isAdmin via a roster patch.
      const identity = getAuthenticatedIdentity(request);
      if (!identity || (identity.role !== 'administrator' && identity.role !== 'training-manager')) {
        response.status(403).json({ message: 'You do not have permission to update student or external training records.' });
        return;
      }

      const dataBefore = await repository.read();

      if (patch.students) {
        const guardMessage = checkBulkReplaceGuard(dataBefore.students.length, patch.students.length, 'student');
        if (guardMessage) {
          response.status(400).json({ message: guardMessage });
          return;
        }

        const duplicateEmailMessage = checkDuplicateStudentEmails(dataBefore.students, dataBefore.authAccounts, patch.students);
        if (duplicateEmailMessage) {
          response.status(409).json({ message: duplicateEmailMessage });
          return;
        }
      }

      if (patch.externalTrainingRequests) {
        const guardMessage = checkBulkReplaceGuard(dataBefore.externalTrainingRequests.length, patch.externalTrainingRequests.length, 'external training request');
        if (guardMessage) {
          response.status(400).json({ message: guardMessage });
          return;
        }
      }

      // Detect newly assigned offerings so we can email students.
      if (patch.students && emailService.isConfigured()) {
        const prevById = new Map(dataBefore.students.map((s) => [s.id, s]));
        const offeringTitleById = new Map(dataBefore.offerings.map((o) => [o.id, o.title]));
        const offeringDeadlineById = new Map(dataBefore.offerings.map((o) => [o.id, o.completionDeadline]));

        for (const student of patch.students) {
          const prev = prevById.get(student.id);
          const prevIds = new Set(prev?.assignedOfferingIds ?? []);
          const newlyAssigned = student.assignedOfferingIds.filter((id) => !prevIds.has(id));

          for (const offeringId of newlyAssigned) {
            const title = offeringTitleById.get(offeringId);
            if (!title || !student.email) continue;
            emailService.sendCourseAssignedEmail({
              to: student.email,
              studentName: `${student.name} ${student.surname}`.trim(),
              offeringTitle: title,
              deadline: offeringDeadlineById.get(offeringId) ?? '',
              appUrl: resolveAppBaseUrl(request),
            }).catch(() => { /* non-critical — do not fail the request */ });
          }
        }
      }
    }

    // mentorshipSubmissions has no ownership/review-authorization check here at all, unlike the
    // dedicated (but effectively unused — the client always goes through this endpoint instead)
    // POST /api/mentorship-submissions route, which correctly restricts a review write
    // (status/reviewer fields) to a manager/admin and a plain write to the submitting student's
    // own record. Without the same check here, any authenticated student session could PATCH in
    // {status: 'Approved', reviewerName: '...', awardedPoints: ...} for their own OR any other
    // student's mentorship submission — a full authorization bypass, not just a missing
    // attempt-limit check (see exceedsMaxAttempts above, also enforced here for the same reason
    // it's enforced on the assignment-submissions route).
    if (patch.mentorshipSubmissions) {
      const identity = getAuthenticatedIdentity(request);
      if (!identity) {
        response.status(401).json({ message: 'Your session has expired. Please log in again.' });
        return;
      }

      const isManagerOrAdmin = identity.role === 'administrator' || identity.role === 'training-manager';

      for (const submission of patch.mentorshipSubmissions) {
        if (isReviewWrite(submission)) {
          if (!isManagerOrAdmin) {
            response.status(403).json({ message: 'Only a training manager or administrator can review a submission.' });
            return;
          }

          continue;
        }

        if (isManagerOrAdmin) {
          continue;
        }

        if (!(await isOwnStudentRecord(repository, submission.studentId, identity))) {
          response.status(403).json({ message: 'You can only submit your own mentorship response.' });
          return;
        }

        if (await exceedsMaxAttempts(repository, submission.offeringId, submission.assessmentId, submission.attemptsUsed)) {
          response.status(409).json({ message: 'No attempts remain for this mentorship submission.' });
          return;
        }
      }
    }

    response.json(await repository.patchManagerState(patch));
  } catch (error) {
    next(error);
  }
});

app.get('/api/manager-messages', async (request, response, next) => {
  try {
    const repository = request.repository!;
    const identity = getAuthenticatedIdentity(request);
    const isPrivileged = identity?.role === 'administrator' || identity?.role === 'training-manager';
    const data = await repository.read();

    if (isPrivileged) {
      response.json(data.managerMessages);
      return;
    }

    // A student session only ever needs its own thread(s) — the reply flow (see
    // deliverReplyToManagerInbox in student-data.service.ts) fetches this list purely to locate
    // its own message by sender name before appending a reply and PUTing the whole list back
    // through PUT /api/manager-state (which merges by id, so handing back a filtered list here
    // doesn't touch other students' threads). Matching by profile.name mirrors exactly what the
    // client already sets `sender` to when it first creates a message (deliverMessageToManagerInbox).
    // Returning every student's support-ticket queue to any authenticated caller was the bug this
    // closes.
    const ownStudent = identity
      ? data.students.find((student) => student.id === identity.studentId)
        ?? data.students.find((student) => student.email.trim().toLowerCase() === identity.email.trim().toLowerCase())
      : undefined;
    const ownSenderName = ownStudent?.profile?.name?.trim().toLowerCase();
    const ownMessages = ownSenderName
      ? data.managerMessages.filter((message) => message.sender.trim().toLowerCase() === ownSenderName)
      : [];

    response.json(ownMessages);
  } catch (error) {
    next(error);
  }
});

app.post('/api/manager-messages', requirePlanFeature('student-messages'), async (request, response, next) => {
  try {
    const repository = request.repository!;
    const message = managerMessageSchema.parse(request.body);
    await repository.appendManagerMessage(message);
    response.status(201).json(message);
  } catch (error) {
    next(error);
  }
});

app.post('/api/external-training-requests', requirePlanFeature('student-external-training'), async (request, response, next) => {
  try {
    const repository = request.repository!;
    const externalTrainingRequest = externalTrainingRequestCreateSchema.parse(request.body);
    const identity = getAuthenticatedIdentity(request);
    const isPrivileged = identity?.role === 'administrator' || identity?.role === 'training-manager';
    // Only a manager/admin (who never actually calls this route today — see
    // persistExternalTrainingRequestCreate in training-manager-data.service.ts, only invoked from
    // the student's own submission form) or the student themself may submit a request under a
    // given studentEmail. Without this, any authenticated session could forge a training request
    // attributed to someone else purely by putting their email/name in the body.
    if (!isPrivileged && identity?.email.trim().toLowerCase() !== externalTrainingRequest.studentEmail.trim().toLowerCase()) {
      response.status(403).json({ message: 'You can only submit an external training request for your own account.' });
      return;
    }

    const created = await repository.createExternalTrainingRequest(externalTrainingRequest);

    if (!created) {
      response.status(400).json({ message: 'External training request could not be created.' });
      return;
    }

    if (emailService.isConfigured() && created.approvingManagerEmail) {
      emailService.sendTrainingRequestEmail({
        to: created.approvingManagerEmail,
        managerName: created.approvingManagerName,
        studentName: created.studentName,
        courseName: created.courseName,
        provider: created.provider,
        trainingType: created.trainingType,
        startDate: created.trainingStartDate,
        endDate: created.trainingEndDate,
        cost: created.courseCost,
        appUrl: resolveAppBaseUrl(request),
      }).catch(() => { /* non-critical — do not fail the request */ });
    }

    response.status(201).json(created);
  } catch (error) {
    next(error);
  }
});

app.put('/api/external-training-requests/:requestId', requirePlanFeature('student-external-training'), async (request, response, next) => {
  try {
    const repository = request.repository!;
    const externalTrainingRequest = externalTrainingRequestUpdateSchema.parse({
      ...request.body,
      requestId: request.params['requestId'],
    });
    const identity = getAuthenticatedIdentity(request);
    const isPrivileged = identity?.role === 'administrator' || identity?.role === 'training-manager';
    if (!isPrivileged) {
      // Checked against the *existing* record's studentEmail, not the submitted body's — otherwise
      // an attacker could point requestId at someone else's "Needs Revision" request while putting
      // their own email in the body, passing an ownership check that only looked at the payload.
      const data = await repository.read();
      const existing = data.externalTrainingRequests.find((entry) => entry.id === externalTrainingRequest.requestId);
      const ownsExisting = Boolean(identity && existing && existing.studentEmail.trim().toLowerCase() === identity.email.trim().toLowerCase());
      if (!ownsExisting) {
        response.status(403).json({ message: 'You can only edit your own external training request.' });
        return;
      }
    }

    const updated = await repository.updateExternalTrainingRequest(externalTrainingRequest);

    if (!updated) {
      response.status(404).json({ message: 'External training request not found or unavailable for editing.' });
      return;
    }

    response.json(updated);
  } catch (error) {
    next(error);
  }
});

app.put('/api/external-training-requests/:requestId/review', requireManagerOrAdministrator, requirePlanFeature('student-external-training'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    const requestId = request.params['requestId'] as string;
    const data = await repository.read();
    const existing = data.externalTrainingRequests.find((entry) => entry.id === requestId);
    if (!existing) {
      response.status(404).json({ message: 'External training request not found.' });
      return;
    }

    // Only the request's own currentApprover (approvingManagerId, falling back to
    // approvingManagerEmail for an external approver with no linked login — see
    // isCallerTheApprover) may act on it — role alone used to be enough, which let any
    // manager/admin review (and approve) a request nobody had actually assigned to them. An
    // administrator may still always override.
    const isAdministrator = identity.role === 'administrator';
    const isAssignedApprover = isCallerTheApprover(existing.approvingManagerId, existing.approvingManagerEmail, { email: identity.email, studentId: identity.studentId });
    if (!isAdministrator && !isAssignedApprover) {
      response.status(403).json({ message: 'You are not the approver currently assigned to this training request.' });
      return;
    }

    const review = externalTrainingRequestReviewSchema.parse({
      ...request.body,
      requestId,
      // The assigned approver's own name is already known and can't be spoofed via the request
      // body; an administrator override keeps whatever name the client sent (admin actions are
      // already trusted elsewhere in this app), falling back to the assigned approver's name if
      // the client didn't send one.
      reviewerName: isAssignedApprover
        ? existing.approvingManagerName
        : (typeof request.body?.reviewerName === 'string' && request.body.reviewerName.trim() ? request.body.reviewerName : existing.approvingManagerName),
    });
    const updated = await repository.reviewExternalTrainingRequest(review);

    if (!updated) {
      response.status(404).json({ message: 'External training request not found.' });
      return;
    }

    response.json(updated);
  } catch (error) {
    next(error);
  }
});

app.put('/api/external-training-requests/:requestId/documents', requireManagerOrAdministrator, requirePlanFeature('student-external-training'), async (request, response, next) => {
  try {
    const repository = request.repository!;
    const documents = externalTrainingRequestDocumentsSchema.parse({
      ...request.body,
      requestId: request.params['requestId'],
    });
    const updated = await repository.attachExternalTrainingRequestDocuments(documents);

    if (!updated) {
      response.status(404).json({ message: 'External training request not found.' });
      return;
    }

    response.json(updated);
  } catch (error) {
    next(error);
  }
});

// Not called by any current frontend code (assignment/quiz submissions reach the student and
// manager/admin UIs scoped, through bootstrap and the student snapshot) — gated to manager/admin
// rather than left open to any authenticated session, which previously let any student pull every
// other student's assignment submissions (responseText, uploaded documents, reviewer feedback).
app.get('/api/assignment-submissions', requireManagerOrAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    response.json(await repository.listAssignmentSubmissions());
  } catch (error) {
    next(error);
  }
});

// Same reasoning as GET /api/assignment-submissions above — unused by any current frontend code,
// previously reachable by any authenticated session including a plain student.
app.get('/api/quiz-submissions', requireManagerOrAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    response.json(await repository.listQuizSubmissions());
  } catch (error) {
    next(error);
  }
});

// A write is a "review write" when it sets any field only a manager/admin should be able to
// set (status other than the initial Pending Review, or any reviewer field) — as opposed to a
// student's own submit/resubmit, which always lands in Pending Review with no reviewer set yet.
function isReviewWrite(submission: { status: string; reviewerName: string | null; awardedPoints?: number | null; reviewedAt: string | null }) {
  return submission.status !== 'Pending Review'
    || submission.reviewerName !== null
    || submission.reviewedAt !== null
    || (('awardedPoints' in submission) && submission.awardedPoints !== null);
}

// Assignment/Mentorship submissions have no scoped grading endpoint of their own (unlike Quiz's
// gradeQuizAttempt, which independently checks attemptsUsed >= contentItem.maxAttempts server-side
// before ever accepting a new attempt) — upsertAssignmentSubmission/upsertMentorshipSubmission
// persist whatever attemptsUsed the client sends, with the only enforcement being the client's
// own local signal, bypassable via a direct API call or a race between two sessions. This mirrors
// that same check for the two routes below, applied only to the student's own new/resubmission
// writes (a manager's review write isn't creating a new attempt, so it's exempt).
async function exceedsMaxAttempts(repository: LmsRepository, offeringId: string, assessmentId: string | undefined, attemptsUsed: number | undefined) {
  if (!assessmentId || typeof attemptsUsed !== 'number') {
    return false;
  }

  const offerings = await repository.listOfferings();
  const contentItem = offerings.find((offering) => offering.id === offeringId)?.contentItems.find((item) => item.id === assessmentId);
  return typeof contentItem?.maxAttempts === 'number' && attemptsUsed > contentItem.maxAttempts;
}

app.post('/api/assignment-submissions', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    const submission = assignmentSubmissionSchema.parse(request.body);
    const isManagerOrAdmin = identity.role === 'administrator' || identity.role === 'training-manager';
    const data = await repository.read();
    const existing = data.assignmentSubmissions.find((entry) => entry.id === submission.id);

    if (isReviewWrite(submission)) {
      if (!isManagerOrAdmin) {
        response.status(403).json({ message: 'Only a training manager or administrator can review a submission.' });
        return;
      }

      // If the student assigned a specific admin to mark this submission, only that admin may
      // act on it — mirrors isAssignedApprover for External Training Requests, but with no
      // "any administrator overrides" escape hatch: the assigned party is itself already an
      // admin, so restricting to literally them is what actually delivers "they will be the
      // ones marking it" rather than leaving the shared pool open regardless.
      const assignedReviewerEmail = existing?.assignedReviewerEmail?.trim().toLowerCase();
      if (assignedReviewerEmail && assignedReviewerEmail !== identity.email.trim().toLowerCase()) {
        response.status(403).json({ message: 'You are not the reviewer assigned to this assignment submission.' });
        return;
      }

      // A review write never gets to change who was assigned to review it — always carries the
      // existing record's assignment forward verbatim, regardless of what the reviewing client sent.
      submission.assignedReviewerId = existing?.assignedReviewerId;
      submission.assignedReviewerName = existing?.assignedReviewerName;
      submission.assignedReviewerEmail = existing?.assignedReviewerEmail;
    } else {
      if (!isManagerOrAdmin && !(await isOwnStudentRecord(repository, submission.studentId, identity))) {
        response.status(403).json({ message: 'You can only submit your own assignment.' });
        return;
      }

      if (await exceedsMaxAttempts(repository, submission.offeringId, submission.assessmentId, submission.attemptsUsed)) {
        response.status(409).json({ message: 'No attempts remain for this assignment.' });
        return;
      }

      const submittingStudent = data.students.find((entry) => entry.id === submission.studentId);
      if (!isManagerOrAdmin && submittingStudent && isOfferingDeadlinePassedForStudent(submittingStudent, submission.offeringId, data.offerings)) {
        response.status(409).json({ message: 'The deadline for this course has passed.' });
        return;
      }

      // Re-resolve the student's chosen reviewer against the real admin directory — name/email
      // are never trusted from the client. An id that no longer resolves to a real admin falls
      // open to today's shared pool rather than failing the whole submission.
      const chosenReviewer = submission.assignedReviewerId
        ? buildAdministratorDirectory(data).find((admin) => admin.id === submission.assignedReviewerId)
        : undefined;
      submission.assignedReviewerId = chosenReviewer?.id;
      submission.assignedReviewerName = chosenReviewer?.name;
      submission.assignedReviewerEmail = chosenReviewer?.email;
    }

    response.status(201).json(await repository.upsertAssignmentSubmission(submission));
  } catch (error) {
    next(error);
  }
});

const quizAttemptRequestSchema = z.object({
  offeringId: z.string().min(1),
  answers: z.array(quizSubmissionAnswerSchema),
});

// The sole write path for a quiz result — see repository.gradeQuizAttempt. Grades the submitted
// raw answers against the server's own copy of the offering (never a client-supplied one) and
// returns the resulting attempt; the client never sends (and the server never trusts) a
// passed/score value for this. Replaces the old client-side-grade-then-report flow
// (evaluateQuizAttempt in student-courses.component.ts + POST /api/quiz-submissions +
// PUT /.../snapshot's assessmentAttempts field), which required shipping the answer key
// (choices[].isCorrect, matchingPairs[].answer) to every student's browser to grade against.
app.post('/api/students/:studentId/quiz-attempts/:contentItemId', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    const isPrivileged = identity.role === 'administrator' || identity.role === 'training-manager';
    if (!isPrivileged && !(await isOwnStudentRecord(repository, request.params.studentId, identity))) {
      response.status(403).json({ message: 'You can only submit your own quiz attempts.' });
      return;
    }

    const { offeringId, answers } = quizAttemptRequestSchema.parse(request.body);

    if (!isPrivileged) {
      const data = await repository.read();
      const student = data.students.find((entry) => entry.id === request.params.studentId);
      if (student && isOfferingDeadlinePassedForStudent(student, offeringId, data.offerings)) {
        response.status(409).json({ message: 'The deadline for this course has passed.' });
        return;
      }
    }

    const result = await repository.gradeQuizAttempt(request.params.studentId, offeringId, request.params.contentItemId, answers);

    if ('error' in result) {
      if (result.error === 'attempts-exhausted') {
        response.status(409).json({ message: 'No attempts remaining for this assessment.' });
        return;
      }

      response.status(404).json({ message: 'Assessment not found.' });
      return;
    }

    response.status(201).json(result.attempt);
  } catch (error) {
    next(error);
  }
});

app.post('/api/quiz-submissions', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    const submission = quizSubmissionSchema.parse(request.body);
    const isManagerOrAdmin = identity.role === 'administrator' || identity.role === 'training-manager';

    if (!isManagerOrAdmin && !(await isOwnStudentRecord(repository, submission.studentId, identity))) {
      response.status(403).json({ message: 'You can only submit your own quiz.' });
      return;
    }

    if (!isManagerOrAdmin) {
      const data = await repository.read();
      const student = data.students.find((entry) => entry.id === submission.studentId);
      if (student && isOfferingDeadlinePassedForStudent(student, submission.courseId, data.offerings)) {
        response.status(409).json({ message: 'The deadline for this course has passed.' });
        return;
      }
    }

    response.status(201).json(await repository.upsertQuizSubmission(submission));
  } catch (error) {
    next(error);
  }
});

// Mirrors GET /api/assignment-submissions/GET /api/quiz-submissions above — manager/admin only,
// not used by any current frontend code (the admin Survey Results tab reads survey submissions
// via the bootstrap-hydrated array instead, same convention as assignmentSubmissions).
app.get('/api/survey-submissions', requireManagerOrAdministrator, async (request, response, next) => {
  try {
    const repository = request.repository!;
    response.json(await repository.listSurveySubmissions());
  } catch (error) {
    next(error);
  }
});

// A survey has no reviewer-writable fields (not graded, not reviewed) — the only authorization
// question is ownership, same as the quiz-submissions route above. No requirePlanFeature gate:
// content-item kinds are never plan-gated in this app, only separate student-profile features.
app.post('/api/survey-submissions', async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    const submission = surveySubmissionSchema.parse(request.body);
    const isManagerOrAdmin = identity.role === 'administrator' || identity.role === 'training-manager';

    if (!isManagerOrAdmin && !(await isOwnStudentRecord(repository, submission.studentId, identity))) {
      response.status(403).json({ message: 'You can only submit your own survey response.' });
      return;
    }

    if (!isManagerOrAdmin) {
      const data = await repository.read();
      const student = data.students.find((entry) => entry.id === submission.studentId);
      if (student && isOfferingDeadlinePassedForStudent(student, submission.offeringId, data.offerings)) {
        response.status(409).json({ message: 'The deadline for this course has passed.' });
        return;
      }
    }

    response.status(201).json(await repository.upsertSurveySubmission(submission));
  } catch (error) {
    next(error);
  }
});

app.post('/api/mentorship-submissions', requirePlanFeature('student-mentorship'), async (request, response, next) => {
  try {
    const identity = getAuthenticatedIdentity(request);
    if (!identity || !request.repository) {
      response.status(401).json({ message: 'Your session has expired. Please log in again.' });
      return;
    }
    const repository = request.repository;

    const submission = mentorshipSubmissionSchema.parse(request.body);
    const isManagerOrAdmin = identity.role === 'administrator' || identity.role === 'training-manager';

    if (isReviewWrite(submission)) {
      if (!isManagerOrAdmin) {
        response.status(403).json({ message: 'Only a training manager or administrator can review a submission.' });
        return;
      }
    } else {
      if (!isManagerOrAdmin && !(await isOwnStudentRecord(repository, submission.studentId, identity))) {
        response.status(403).json({ message: 'You can only submit your own mentorship response.' });
        return;
      }

      if (!isManagerOrAdmin) {
        const data = await repository.read();
        const student = data.students.find((entry) => entry.id === submission.studentId);
        if (student && isOfferingDeadlinePassedForStudent(student, submission.offeringId, data.offerings)) {
          response.status(409).json({ message: 'The deadline for this course has passed.' });
          return;
        }
      }
    }

    response.status(201).json(await repository.upsertMentorshipSubmission(submission));
  } catch (error) {
    next(error);
  }
});

app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  if (error instanceof z.ZodError) {
    // Surfaces the first issue's own message (e.g. a schema's .refine() message, like "endDate
    // must be after startDate") instead of always the same generic string — every route that
    // parses its body/query with zod benefits, not just the one this was first noticed on. Full
    // detail stays available in `issues` for any caller that wants it.
    const message = error.issues[0]?.message || 'Invalid request payload.';
    response.status(400).json({ message, issues: error.issues });
    return;
  }

  const message = error instanceof Error ? error.message : 'Unexpected server error.';
  response.status(500).json({ message });
});

const isFirebaseFunctionRuntime = Boolean(process.env['FUNCTION_TARGET'] || process.env['FIREBASE_CONFIG']);

if (process.env['LMS_SERVER_MODE'] !== 'firebase-function' && !isFirebaseFunctionRuntime) {
  app.listen(port, () => {
    console.log(`LMS API listening on port ${port}`);
  });
}