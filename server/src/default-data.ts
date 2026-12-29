import { LmsDataStore } from './contracts.js';
import { createPasswordCredentials } from './auth-utils.js';

const publishedOfferingIds: string[] = [];

function createStudentProfile(name: string, email: string, age: number, contactNumber: string, address: string): LmsDataStore['students'][number]['profile'] {
  return {
    name,
    email,
    idNumber: '',
    age,
    contactNumber,
    address,
    department: 'General',
    jobTitle: 'Not set',
    joined: 'January 2026',
    learningStreak: '8 days',
    profileImageDataUrl: null,
    profileImageUrl: null,
    passwordUpdatedAt: 'Not updated yet',
  };
}

function createMentorshipProfile(name: string, surname: string): LmsDataStore['students'][number]['mentorshipProfile'] {
  return {
    menteeName: name,
    menteeSurname: surname,
    menteeJobTitle: '',
    menteeQualification: '',
    menteeExperience: '',
    mentorName: '',
    mentorSurname: '',
    mentorJobTitle: '',
    mentorQualification: '',
    mentorExperience: '',
  };
}

function createMentorshipObjectives(): LmsDataStore['students'][number]['mentorshipObjectives'] {
  return {
    mentorshipGoals: [{ title: '', date: '', achievementDate: '' }],
    objectives: [{ title: '', date: '', achievementDate: '' }],
  };
}

function createMentorshipProgressReport(): LmsDataStore['students'][number]['mentorshipProgressReport'] {
  return {
    dateOfMeeting: '',
    objectivesAchieved: [{ objectiveAchieved: '', dateAchieved: '' }],
    mentorComments: '',
  };
}

function createStudentSettings(): LmsDataStore['students'][number]['settings'] {
  return {
    notificationPreferences: {
      emailUpdates: true,
      smsAlerts: false,
      assignmentReminders: true,
      messageNotifications: true,
      certificateMilestones: true,
    },
    privacySettings: {
      tutorProfileVisibility: true,
      classmateProfileVisibility: false,
      showEmailAddress: false,
      showContactNumber: false,
    },
    themePreference: null,
    libraryInterests: [],
  };
}

// Bootstraps a single administrator account so a brand-new deployment isn't unusable — this
// weak default password only works locally: shouldBlockDefaultDemoCredentialLogin() (see
// auth-utils.ts) refuses it on any hosted runtime unless LMS_ALLOW_DEMO_CREDENTIALS=true.
// companyId is only meaningful for the one call site that actually seeds a brand-new company's
// Firestore document (FirestoreLmsRepository.read()) — every other caller (local single-tenant
// dev, or a "defaults" object used only as a fallback source for unrelated fields) leaves it
// blank, since nothing ever persists this particular authAccounts array under those paths.
// The username/email are namespaced by companyId (rather than the same literal
// 'admin'/'admin@skillsconnect.app' every company used to get) so a brand-new company's default
// admin can never collide with another company's login identifier — email/username uniqueness
// is only enforced WITHIN one company at write time (see createAdministratorAccount), so an
// identical seed across every company was a guaranteed cross-company collision at the login
// identifier-resolution layer (see resolveCompanyIdsForLoginIdentifier in platform-repository.ts).
function createAuthAccounts(companyId: string): LmsDataStore['authAccounts'] {
  const administratorPassword = createPasswordCredentials('admin');
  const username = companyId ? `admin-${companyId}` : 'admin';
  const email = companyId ? `admin+${companyId}@skillsconnect.app` : 'admin@skillsconnect.app';

  return [
    {
      id: 'auth-administrator',
      role: 'administrator',
      username,
      email,
      usernameLower: username.toLowerCase(),
      emailLower: email.toLowerCase(),
      companyId,
      route: '/admin-profile',
      passwordHash: administratorPassword.passwordHash,
      passwordSalt: administratorPassword.passwordSalt,
    },
  ];
}

/** Shape-only template for a brand-new student record — every field is empty/neutral so it
 *  can be safely spread as defaults under a real, manually-entered student without leaking
 *  a fake identity. Not part of the seeded roster (which starts empty). */
export function createDefaultStudentTemplate(): LmsDataStore['students'][number] {
  return {
    id: '',
    name: '',
    surname: '',
    group: '',
    dateEnrolled: '',
    deadlineDate: '',
    email: '',
    jobTitle: 'Not set',
    idNumber: '',
    activeStatus: 'Active',
    department: 'General',
    lineManager: '',
    status: 'Not Yet Started',
    assignedOfferingIds: [],
    role: 'student',
    isAdmin: false,
    profile: createStudentProfile('', '', 0, '', ''),
    badgeState: { earnedBadgeIds: [] },
    settings: createStudentSettings(),
    mentorshipProfile: createMentorshipProfile('', ''),
    mentorshipObjectives: createMentorshipObjectives(),
    mentorshipProgressReport: createMentorshipProgressReport(),
    notifiedOfferingIds: [...publishedOfferingIds],
    courses: [],
    notifications: [],
    messages: [],
  };
}

export function createDefaultData(companyId = ''): LmsDataStore {
  return {
    offerings: [],
    students: [],
    trainingManagers: [],
    managerMessages: [],
    mentorshipAssignments: [],
    assignmentSubmissions: [],
    mentorshipSubmissions: [],
    quizSubmissions: [],
    surveySubmissions: [],
    externalTrainingRequests: [],
    branding: {
      themeId: 'ocean',
      companyLogoDataUrl: null,
      backgroundImageUrl: null,
    },
    authAccounts: createAuthAccounts(companyId),
    passwordResetTokens: [],
    successionRoles: [],
    successorNominations: [],
    trainingProviders: [],
    trainingProgrammes: [],
    libraryResources: [],
    libraryCheckouts: [],
    libraryHolds: [],
    librarySuppliers: [],
    libraryBudgets: [],
    libraryOrders: [],
    librarySubscriptions: [],
    legalDeposits: [],
    librarySerials: [],
    librarySerialIssues: [],
    libraryItemCopies: [],
    libraryStockTakes: [],
    libraryStockTakeEntries: [],
    libraryDigitalRepositoryItems: [],
    libraryAnnouncements: [],
    libraryCalendarEvents: [],
    libraryHelpTickets: [],
    libraryAuthorities: [],
    libraryBranches: [],
    libraryBranchTransfers: [],
    libraryBranchLoanRequests: [],
    auditLogs: [],
    updatedAt: new Date().toISOString(),
    currentKpiYear: new Date().getFullYear(),
    kpiYearsOpened: [new Date().getFullYear()],
    currentIdpYear: new Date().getFullYear(),
    idpYearsOpened: [new Date().getFullYear()],
    hrIntegration: {
      enabled: false,
      baseUrl: '',
      authHeaderName: 'Authorization',
      authHeaderValue: '',
      lastSyncSummary: null,
    },
    approvalWorkflowSettings: {
      kpiApproversRequired: 1,
      trainingApproversRequired: 1,
    },
    // Reproduces the certificate's original fixed design — see certificate-template.ts.
    certificateTemplate: {
      titleText: 'Certificate of Completion',
      accentColor: '#c9a227',
      backgroundColor: '#fdfaf3',
      textColor: '#173446',
      brandText: 'SKILLSCONNECT',
      signatoryName: '',
      signatoryTitle: '',
    },
  };
}