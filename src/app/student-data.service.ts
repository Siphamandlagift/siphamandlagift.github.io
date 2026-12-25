import { effect, Injectable, computed, inject, signal, untracked } from '@angular/core';
import { firstValueFrom, interval } from 'rxjs';
import { LmsBackendService } from './lms-backend.service';
import { LmsBrandThemeId } from './lms-branding.service';
import { ManagerMessage, ManagerMessageReply, TrainingManagerDataService, TrainingOffering } from './training-manager-data.service';
import { getCurrentCompanyId, readCompanyScopedCache, writeCompanyScopedCache } from './company-scoped-storage';

export type StudentProfileData = {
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

// The student dashboard's "Books checked out" card — a trimmed projection of
// LibraryCheckoutRecord joined with the book's title, never the raw record (which also carries
// fine/return-history fields the dashboard has no use for).
export type StudentLibraryCheckoutSummary = {
  id: string;
  bookTitle: string;
  dueDate: string;
  overdue: boolean;
};

export type StudentMentorshipProfile = {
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

export type StudentMentorshipObjectives = {
  mentorshipGoals: StudentMentorshipObjectiveEntry[];
  objectives: StudentMentorshipObjectiveEntry[];
};

export type StudentMentorshipObjectiveEntry = {
  title: string;
  date: string;
  achievementDate: string;
};

export type StudentMentorshipProgressEntry = {
  objectiveAchieved: string;
  dateAchieved: string;
};

export type StudentMentorshipProgressReport = {
  dateOfMeeting: string;
  objectivesAchieved: StudentMentorshipProgressEntry[];
  mentorComments: string;
};

export type StudentDashboardStats = {
  enrolledCourses: number;
  hoursEarned: number;
  badgesEarned: number;
  courseFootnote: string;
  hoursFootnote: string;
  badgesFootnote: string;
  weeklyConsistency: number;
  upcomingTasks: string;
};

export type StudentNotification = {
  id: string;
  badge: string;
  title: string;
  body: string;
  dateLabel: string;
  createdAt?: string;
  unread: boolean;
  dismissed?: boolean;
};

// Deliberately excludes who nominated the learner and the role's incumbent — see the server's
// computeSuccessionStatus, the one place that enforces this.
export type StudentSuccessionDevelopmentAction = {
  id: string;
  description: string;
  status: 'Not Started' | 'In Progress' | 'Completed' | 'On Hold';
  targetDate?: string;
};

export type StudentSuccessionCompetencyGap = {
  id: string;
  competency: string;
  notes?: string;
  developmentActions: StudentSuccessionDevelopmentAction[];
};

export type StudentSuccessionStatus = {
  roleTitle: string;
  readinessRating: 'Ready Now' | 'Ready in 1-2 Years' | 'Ready in 3+ Years';
  competencyGaps: StudentSuccessionCompetencyGap[];
};

export type StudentMessage = {
  id: string;
  sender: string;
  subject: string;
  preview: string;
  body: string;
  time: string;
  unread: boolean;
  replies: StudentMessageReply[];
};

export type StudentMessageReply = {
  id: string;
  sender: string;
  body: string;
  time: string;
  authorType: 'student' | 'contact';
  deliveryState?: 'Sent' | 'Delivered';
};

export type StudentCourse = {
  offeringId?: string;
  name: string;
  progress?: number;
  image: string;
  completed: boolean;
  completedAt?: string;
  description: string;
};

export type StudentCalendarEvent = {
  id: string;
  date: Date;
  title: string;
  kind: 'course' | 'assignment' | 'holiday' | 'library';
  courseName?: string;
  offeringId?: string;
  stepId?: string;
  actionLabel?: string;
  // Only ever set for a 'library' kind event (see buildLibraryCalendarEvents) — an admin-authored
  // calendar event's own free-text note, shown in the calendar's tooltip since there's no course
  // to navigate to the way an assignment's actionLabel does.
  description?: string;
};

export type StudentCourseNavigationRequest = {
  courseName: string;
  offeringId?: string;
  stepId?: string;
};

export type StudentAssessmentAttempt = {
  attemptsUsed: number;
  passed: boolean;
  lastScorePercentage: number;
  lastScoreEarned: number;
  lastScorePossible: number;
  lastSubmittedAt: string;
};

type StudentEngagementState = {
  /** Number of consecutive calendar days the student has engaged with any course. */
  streakDays: number;
  /** ISO date string (YYYY-MM-DD) of the most recent engagement. */
  lastEngagedDate: string;
};

export type StudentBadge = {
  id: string;
  title: string;
  category: string;
  description: string;
  earnedOn: string;
  color: string;
  icon: 'star' | 'bolt' | 'book' | 'flask';
  earned: boolean;
};

type StudentDashboardBaseStats = {
  badgesFootnote: string;
  weeklyConsistency: number;
};

type StudentBadgeDefinition = Omit<StudentBadge, 'earned' | 'earnedOn'> & {
  earnedOnWhenLocked: string;
};

export type StudentBadgeState = {
  earnedBadgeIds: string[];
};

export type StudentCertificateStatus = 'Active' | 'Expired' | 'Pending Renewal';

export type StudentCertificateLicence = {
  id: string;
  certificationName: string;
  completionDate: string;
  expiryDate: string;
  fileName: string;
  fileDataUrl: string;
  fileUrl?: string | null;
  source?: 'manual' | 'course-completion';
  status: StudentCertificateStatus;
  renewalRequired: 'Yes' | 'No';
  reminderNotification: 'Yes' | 'No';
  reminderDaysBeforeExpiry: number;
};

// A server-issued, tamper-evident PDF — see IssuedCertificateRecord's own comment in
// server/src/contracts.ts. Deliberately separate from StudentCertificateLicence above: that type
// rides through the fully client-writable snapshot save, this one is written exclusively by the
// server (addIssuedCertificate) and is read-only here.
export type IssuedCertificate = {
  id: string;
  serialNumber: string;
  offeringId: string;
  courseName: string;
  studentName: string;
  completionDate: string;
  issuedAt: string;
  fileUrl: string;
};

export type StudentNotificationPreferences = {
  emailUpdates: boolean;
  smsAlerts: boolean;
  assignmentReminders: boolean;
  messageNotifications: boolean;
  certificateMilestones: boolean;
};

export type StudentPrivacySettings = {
  tutorProfileVisibility: boolean;
  classmateProfileVisibility: boolean;
  showEmailAddress: boolean;
  showContactNumber: boolean;
};

export type StudentSettingsData = {
  notificationPreferences: StudentNotificationPreferences;
  privacySettings: StudentPrivacySettings;
  // null means "follow the company's theme" — the student hasn't personally overridden it.
  themePreference: LmsBrandThemeId | null;
  // Library topics the student has opted into — see updateLibraryInterests and the Library
  // page's own interest picker. Powers "Recommended for you" and boosts matching search results.
  libraryInterests: string[];
};

export type StudentProfileUpdateResult = {
  success: boolean;
  errorMessage?: string;
};

type PersistedStudentSnapshot = {
  studentId: string;
  profile: StudentProfileData;
  badgeState: StudentBadgeState;
  certificatesAndLicences: StudentCertificateLicence[];
  // Optional for backward compat with a snapshot cached locally before this field existed.
  issuedCertificates?: IssuedCertificate[];
  settings: StudentSettingsData;
  mentorshipProfile: StudentMentorshipProfile;
  mentorshipObjectives: StudentMentorshipObjectives;
  mentorshipProgressReport: StudentMentorshipProgressReport;
  courses: StudentCourse[];
  notifications: StudentNotification[];
  messages: StudentMessage[];
  notifiedOfferingIds: string[];
  assessmentAttempts: Record<string, StudentAssessmentAttempt>;
  engagementState?: StudentEngagementState;
  successionStatus?: StudentSuccessionStatus | null;
};

@Injectable({ providedIn: 'root' })
export class StudentDataService {
  private static readonly studentSnapshotStorageKeyPrefix = 'lms-app.student-snapshot';
  private static readonly badgesStorageKey = 'lms-app.student-badges';
  private static readonly mentorshipProfileStorageKey = 'lms-app.student-mentorship-profile';
  private static readonly mentorshipObjectivesStorageKey = 'lms-app.student-mentorship-objectives';
  private static readonly mentorshipProgressReportStorageKey = 'lms-app.student-mentorship-progress-report';
  private static readonly notifiedOfferingIdsStorageKey = 'lms-app.student-notified-offering-ids';
  private static readonly snapshotRefreshIntervalMs = 10000;
  private static readonly legacySeedCourseTitles = new Set([
    'Company Induction',
    'Project Management Fundamentals',
    'Leadership Readiness Programme',
    'Sexual Harassment In The Workplace',
    'Workplace Communication Essentials',
    'Data Protection And Compliance',
  ]);

  private readonly managerData = inject(TrainingManagerDataService);
  private readonly backend = inject(LmsBackendService);
  private backendHydrated = false;
  // Public mirror of backendHydrated, set at the same two call sites (refreshStudentSnapshot's
  // next/error handlers) — lets the student profile shell gate its initial render on the real
  // fetch having resolved, rather than showing whatever this signal's field initializers below
  // seeded from a locally-cached (possibly stale, or a previous student's) snapshot.
  private readonly backendHydratedSignal = signal(false);
  readonly dataHydrated = this.backendHydratedSignal.asReadonly();
  private readonly initialPersistedStudentSnapshot = this.loadPersistedStudentSnapshot();
  private studentStateHydrated = !!this.initialPersistedStudentSnapshot;
  private pendingSnapshotWriteCount = 0;
  private refreshInFlight = false;

  private readonly profileSignal = signal<StudentProfileData>(
    this.initialPersistedStudentSnapshot?.profile ?? this.createInitialProfile(),
  );

  private readonly mentorshipProfileSignal = signal<StudentMentorshipProfile>(
    this.initialPersistedStudentSnapshot?.mentorshipProfile ?? this.loadMentorshipProfile(),
  );
  private readonly mentorshipObjectivesSignal = signal<StudentMentorshipObjectives>(
    this.initialPersistedStudentSnapshot?.mentorshipObjectives ?? this.loadMentorshipObjectives(),
  );
  private readonly mentorshipProgressReportSignal = signal<StudentMentorshipProgressReport>(
    this.initialPersistedStudentSnapshot?.mentorshipProgressReport ?? this.loadMentorshipProgressReport(),
  );
  private readonly settingsSignal = signal<StudentSettingsData>(
    this.initialPersistedStudentSnapshot?.settings ?? this.createInitialSettings(),
  );

  private readonly dashboardBaseStatsSignal = signal<StudentDashboardBaseStats>({
    badgesFootnote: 'Next badge at 80 hours',
    weeklyConsistency: 78,
  });

  private readonly coursesSignal = signal<StudentCourse[]>(
    this.filterLegacySeedCourses(this.initialPersistedStudentSnapshot?.courses ?? []),
  );
  // Offering ids (or, for legacy title-matched courses, `title:<name>`) that
  // syncPublishedOfferingsToLearnerCourses saw as no longer published/assigned on the *previous*
  // run but held back rather than removing immediately. offerings()/students() are two
  // independently-polled signals (see pendingOfferingWriteCount/pendingStudentWriteCount in
  // training-manager-data.service.ts) that don't always land in the same tick, so a single sync
  // where a course's offering is momentarily missing from one of them is expected, routine timing
  // skew, not a real unassignment. The bug this guards against: this function's caller persists its
  // result to the server immediately afterward (persistStudentSnapshot, right below in the same
  // effect), so without this a single glitchy tick could permanently wipe a student's course. Real
  // removals still take effect, just one sync cycle later once the condition is confirmed twice.
  private readonly pendingCourseRemovalKeys = new Set<string>();
  private readonly certificatesAndLicencesSignal = signal<StudentCertificateLicence[]>(
    this.initialPersistedStudentSnapshot?.certificatesAndLicences ?? [],
  );
  private readonly issuedCertificatesSignal = signal<IssuedCertificate[]>(
    this.initialPersistedStudentSnapshot?.issuedCertificates ?? [],
  );
  private readonly assessmentAttemptsSignal = signal<Record<string, StudentAssessmentAttempt>>(
    this.initialPersistedStudentSnapshot?.assessmentAttempts ?? {},
  );

  private readonly courseNavigationRequestSignal = signal<StudentCourseNavigationRequest | null>(null);

  private readonly badgeDefinitions: StudentBadgeDefinition[] = [
    {
      id: 'fast-finisher',
      title: 'Fast Finisher',
      category: 'Performance',
      description: 'Completed a weekly task before the due date three times in a row.',
      color: '#6366f1',
      icon: 'bolt',
      earnedOnWhenLocked: 'Complete 3 early submissions',
    },
    {
      id: 'consistency-star',
      title: 'Consistency Star',
      category: 'Attendance',
      description: 'Maintained a 7-day learning streak in the student workspace.',
      color: '#f59e0b',
      icon: 'star',
      earnedOnWhenLocked: 'Reach a 7-day streak',
    },
    {
      id: 'induction-complete',
      title: 'Induction Complete',
      category: 'Completion',
      description: 'Completed your first course and unlocked your onboarding certificate.',
      color: '#10b981',
      icon: 'book',
      earnedOnWhenLocked: 'Complete your first course',
    },
    {
      id: 'respect-at-work',
      title: 'Respect At Work',
      category: 'Achievement',
      description: 'Completed 3 courses, showing consistent commitment to workplace learning.',
      color: '#0ea5e9',
      icon: 'flask',
      earnedOnWhenLocked: 'Complete 3 courses',
    },
  ];

  private readonly persistedEarnedBadgeIdsSignal = signal<string[]>(
    this.initialPersistedStudentSnapshot?.badgeState.earnedBadgeIds ?? this.loadPersistedBadgeIds(),
  );
  private readonly notifiedOfferingIdsSignal = signal<string[]>(
    this.initialPersistedStudentSnapshot?.notifiedOfferingIds ?? this.loadNotifiedOfferingIds(this.managerData.offerings()),
  );

  private readonly notificationsSignal = signal<StudentNotification[]>(
    this.initialPersistedStudentSnapshot?.notifications ?? this.createInitialNotifications(),
  );

  private readonly messagesSignal = signal<StudentMessage[]>(
    this.initialPersistedStudentSnapshot?.messages ?? this.createInitialMessages(),
  );

  private readonly engagementSignal = signal<StudentEngagementState>(
    this.initialPersistedStudentSnapshot?.engagementState ?? { streakDays: 0, lastEngagedDate: '' },
  );

  private readonly successionStatusSignal = signal<StudentSuccessionStatus | null>(
    this.initialPersistedStudentSnapshot?.successionStatus ?? null,
  );

  readonly profile = this.profileSignal.asReadonly();
  readonly settings = this.settingsSignal.asReadonly();
  readonly mentorshipProfile = this.mentorshipProfileSignal.asReadonly();
  readonly mentorshipObjectives = this.mentorshipObjectivesSignal.asReadonly();
  readonly mentorshipProgressReport = this.mentorshipProgressReportSignal.asReadonly();
  readonly notifications = this.notificationsSignal.asReadonly();
  readonly successionStatus = this.successionStatusSignal.asReadonly();
  readonly messages = this.messagesSignal.asReadonly();
  readonly courses = this.coursesSignal.asReadonly();
  readonly certificatesAndLicences = this.certificatesAndLicencesSignal.asReadonly();
  readonly issuedCertificates = this.issuedCertificatesSignal.asReadonly();
  readonly calendarEvents = computed(() => {
    const courseEvents = this.buildCalendarEvents(this.coursesSignal(), this.managerData.offerings());
    const currentYear = new Date().getFullYear();
    // A few years either side of "now" comfortably covers everything the month-grid and Upcoming
    // Events views can actually show. This doesn't need to re-derive on the passage of time itself —
    // the computed only reruns when courses/offerings change — and a browser session only lasts
    // minutes/hours, not long enough to drift outside this window.
    const holidayEvents = this.buildSouthAfricanHolidayEvents([currentYear - 1, currentYear, currentYear + 1, currentYear + 2]);
    const libraryEvents = this.buildLibraryCalendarEvents();
    return [...courseEvents, ...holidayEvents, ...libraryEvents].sort((left, right) => left.date.getTime() - right.date.getTime());
  });
  // A library-wide broadcast banner (see LibraryAnnouncementRecord's own comment server-side) —
  // newest first. Reversed rather than sorted by createdOn, which is a locale-formatted display
  // string ("25 Dec 2026"), not something safe to re-parse/compare client-side — the server only
  // ever appends new notices, so the stored array is already oldest-to-newest.
  readonly libraryAnnouncements = computed(() => [...this.managerData.libraryAnnouncements()].reverse());
  readonly courseNavigationRequest = this.courseNavigationRequestSignal.asReadonly();
  readonly assessmentAttempts = this.assessmentAttemptsSignal.asReadonly();
  readonly loadedTrainingManagers = computed(() => this.managerData.trainingManagers());
  readonly libraryAllowed = computed(() => this.managerData.libraryManagementEnabled());
  // The Library plan is a standalone module-only tier (see plan-features.ts's own comment) — the
  // generic LMS dashboard sections (enrolled courses/hours/badges stats, the course/badge/updates
  // search bar, "This Week" progress) have nothing meaningful to show a Library-plan company, so
  // the dashboard hides those for this plan specifically. Recent Notifications stays, since it can
  // still carry genuine library alerts (a hold ready for pickup, an overdue book — see
  // createLibraryHoldReadyNotification/createLibraryOverdueNotification server-side).
  readonly libraryOnlyPlan = computed(() => this.managerData.plan() === 'library');
  // The server already scopes bootstrap's libraryCheckouts down to just this student's own
  // records for a student session (see repository.ts's getBootstrap) — no studentId filtering
  // needed here, only the "still checked out" status and joining in the book's title for the
  // dashboard's "Books checked out" card.
  readonly myCheckedOutBooks = computed<StudentLibraryCheckoutSummary[]>(() => {
    const today = new Date().toISOString().slice(0, 10);
    const resourcesById = new Map(this.managerData.libraryResources().map((resource) => [resource.id, resource]));
    return this.managerData.libraryCheckouts()
      .filter((checkout) => checkout.status === 'checked-out')
      .map((checkout) => ({
        id: checkout.id,
        bookTitle: resourcesById.get(checkout.bookId)?.title ?? 'Unknown book',
        dueDate: checkout.dueDate,
        overdue: checkout.dueDate < today,
      }));
  });
  readonly badges = computed<StudentBadge[]>(() => {
    const persistedIds = new Set(this.persistedEarnedBadgeIdsSignal());
    const completedCourses = this.completedCourses();
    const learningStreakDays = this.learningStreakDays();
    const fastFinisherEarnedOn = this.fastFinisherEarnedOn();

    return this.badgeDefinitions.map((badge) => {
      const earned = persistedIds.has(badge.id) || this.isBadgeEarnedByRules(badge.id, completedCourses, learningStreakDays, fastFinisherEarnedOn);

      if (earned && !persistedIds.has(badge.id)) {
        queueMicrotask(() => this.persistBadgeUnlock(badge.id));
      }

      return {
        ...badge,
        earned,
        earnedOn: earned ? this.resolveEarnedDate(badge.id, completedCourses, fastFinisherEarnedOn) : badge.earnedOnWhenLocked,
      };
    });
  });
  readonly earnedBadges = computed(() => this.badges().filter((badge) => badge.earned));

  readonly displayName = computed(() => this.profile().name.split(' ')[0] || this.profile().name);
  readonly completedCourses = computed(() => this.courses().filter((course) => course.completed));
  readonly inProgressCourses = computed(() => this.courses().filter((course) => !course.completed));
  readonly dashboardStats = computed<StudentDashboardStats>(() => {
    const stats = this.dashboardBaseStatsSignal();
    const courses = this.courses();
    const offerings = this.managerData.offerings();
    const earnedBadges = this.earnedBadges();
    const nextBadge = this.badges().find((badge) => !badge.earned);
    const upcomingEvents = this.calendarEvents().filter((event) => event.date >= this.startOfToday());
    const nearCompletionCount = courses.filter((course) => !course.completed && (course.progress ?? 0) >= 75).length;
    const totalTrainingMinutesSpent = courses.reduce(
      (totalMinutes, course) => totalMinutes + this.calculateCourseMinutesSpent(course, offerings),
      0,
    );

    return {
      enrolledCourses: courses.length,
      hoursEarned: this.formatTrainingHours(totalTrainingMinutesSpent),
      badgesEarned: earnedBadges.length,
      courseFootnote: nearCompletionCount
        ? `${nearCompletionCount} course${nearCompletionCount === 1 ? '' : 's'} near completion`
        : `${this.completedCourses().length} course${this.completedCourses().length === 1 ? '' : 's'} completed`,
      hoursFootnote: totalTrainingMinutesSpent > 0
        ? `${this.formatTrainingMinutes(totalTrainingMinutesSpent)} spent across active training progress`
        : 'Hours will update as you complete training course steps',
      badgesFootnote: nextBadge ? `Next badge: ${nextBadge.title}` : stats.badgesFootnote,
      weeklyConsistency: this.consistencyPercent(),
      upcomingTasks: `${upcomingEvents.length} upcoming task${upcomingEvents.length === 1 ? '' : 's'}`,
    };
  });
  readonly unreadNotificationsCount = computed(() => this.notifications().filter((item) => item.unread && !item.dismissed).length);
  readonly unreadMessagesCount = computed(() => this.messages().filter((item) => item.unread).length);
  readonly earnedBadgesCount = computed(() => this.earnedBadges().length);

  /**
   * The effective learning streak (consecutive days engaged).
   * Returns 0 if the streak has been broken (last engagement was before yesterday).
   */
  readonly currentEngagementStreak = computed(() => {
    const { streakDays, lastEngagedDate } = this.engagementSignal();
    const today = this.todayDateString();
    const yesterday = this.yesterdayDateString();
    return lastEngagedDate === today || lastEngagedDate === yesterday ? streakDays : 0;
  });

  /** 100 when the student has an active streak, 0 when it has been broken. */
  readonly consistencyPercent = computed(() => (this.currentEngagementStreak() > 0 ? 100 : 0));

  readonly consistencyLabel = computed(() => {
    const streak = this.currentEngagementStreak();
    if (streak > 0) {
      return `${streak} day${streak !== 1 ? 's' : ''} streak — keep it up!`;
    }
    return 'Engage with a course today to start your streak';
  });
  readonly profileHighlights = computed(() => {
    const profile = this.profile();
    return [
      { label: 'Department', value: profile.department },
      { label: 'Job title', value: profile.jobTitle },
      { label: 'ID number', value: profile.idNumber || 'Not provided' },
      { label: 'Contact', value: profile.contactNumber },
      { label: 'Address', value: profile.address },
      { label: 'Joined', value: profile.joined },
      {
        label: 'Learning streak',
        value: (() => {
          const streak = this.currentEngagementStreak();
          return streak > 0 ? `${streak} day${streak !== 1 ? 's' : ''}` : 'No active streak';
        })(),
      },
      { label: 'Password', value: profile.passwordUpdatedAt },
    ];
  });

  constructor() {
    this.refreshStudentSnapshot(true);
    interval(StudentDataService.snapshotRefreshIntervalMs).subscribe(() => {
      this.refreshStudentSnapshot();
    });

    effect(
      () => {
        // Wait until the manager backend data has loaded before syncing offerings.
        // Without this guard the effect fires immediately with an empty offerings signal,
        // wiping every student course (and resetting progress to 0) before real data arrives.
        if (!this.managerData.offeringsHydrated()) {
          return;
        }

        const publishedOfferings = this.managerData.offerings().filter((offering) => offering.status === 'Published');
        const knownNotifiedIds = this.notifiedOfferingIdsSignal();

        // Scope course sync and notifications to only the offerings this specific student is assigned to.
        const currentStudentId = this.currentSessionStudentId();
        const assignedOfferingIds = new Set(
          this.managerData.students().find((s) => s.id === currentStudentId)?.assignedOfferingIds ?? [],
        );
        const assignedPublishedOfferings = publishedOfferings.filter((o) => assignedOfferingIds.has(o.id));
        const assignedPublishedIds = assignedPublishedOfferings.map((o) => o.id);

        untracked(() => {
          this.syncPublishedOfferingsToLearnerCourses(assignedPublishedOfferings);
          // Prune notifications for offerings the student is no longer assigned to (or that are unpublished).
          this.pruneRemovedOfferingNotifications(assignedPublishedIds);
          // Scoped to this student's own current assignments, matching pruneRemovedOfferingNotifications
          // right above — previously used the unfiltered publishedOfferings (every published offering
          // company-wide), so an attempt was only ever pruned if its offering was fully unpublished,
          // never merely unassigned from this student. A student unassigned from a still-published
          // offering kept their old assessmentAttempts for it indefinitely, so re-assigning them to the
          // same offering later showed it as already passed/attempts-exhausted before they'd done
          // anything in the new enrollment.
          this.pruneRemovedOfferingAssessmentAttempts(assignedPublishedOfferings);
          this.addNotificationsForNewOfferings(assignedPublishedOfferings, knownNotifiedIds);

          // Track only assigned offering IDs so future assignments generate fresh notifications.
          if (this.haveOfferingIdsChanged(knownNotifiedIds, assignedPublishedIds)) {
            this.notifiedOfferingIdsSignal.set(assignedPublishedIds);
            this.saveNotifiedOfferingIds(assignedPublishedIds);
          }

          this.persistStudentSnapshot();
        });
      },
    );
  }

  refreshForCurrentSession() {
    // Reset back to false first (rather than leaving it at whatever a PREVIOUS session in this
    // tab left it at) so student-profile.component.ts's pageLoading overlay re-engages for the
    // duration of this refetch, instead of leaving that previous session's now-stale signal
    // values on screen unguarded — see the analogous fix on TrainingManagerDataService's own
    // refreshForCurrentSession for the full reasoning.
    this.backendHydratedSignal.set(false);
    this.applyPersistedStudentStateForCurrentSession();
    this.refreshStudentSnapshot(true);
  }

  updateCertificatesAndLicences(records: StudentCertificateLicence[]) {
    this.certificatesAndLicencesSignal.set(records);
    this.persistStudentSnapshot();
  }

  async updateProfile(
    profile: Pick<StudentProfileData, 'name' | 'email' | 'idNumber' | 'age' | 'contactNumber' | 'address'> & {
      profileImageDataUrl?: string | null;
      profileImageUrl?: string | null;
      newPassword?: string;
    },
  ): Promise<StudentProfileUpdateResult> {
    const currentProfile = this.profileSignal();
    const nextPassword = profile.newPassword?.trim();
    let passwordUpdatedAt = currentProfile.passwordUpdatedAt;
    let errorMessage: string | undefined;

    if (nextPassword) {
      try {
        await firstValueFrom(
          this.backend.changePassword({
            email: currentProfile.email,
            password: nextPassword,
          }),
        );
        passwordUpdatedAt = 'Updated just now';
      } catch {
        errorMessage = 'Profile details were saved, but the new password could not be updated.';
      }
    }

    this.profileSignal.update((current) => ({
      ...current,
      idNumber: profile.idNumber,
      name: profile.name,
      email: profile.email,
      age: profile.age,
      contactNumber: profile.contactNumber,
      address: profile.address,
      profileImageDataUrl: profile.profileImageDataUrl ?? current.profileImageDataUrl,
      profileImageUrl: profile.profileImageUrl ?? current.profileImageUrl,
      passwordUpdatedAt,
    }));

    // persistStudentSnapshot() resolves false (rather than throwing) specifically so a caller can
    // warn the user instead of assuming the save reached the server — every sibling
    // updateMentorship*/updateThemePreference method already awaits and surfaces this; this one
    // used to fire-and-forget it, so a failed save still showed "Profile saved!" and the edit was
    // silently discarded the next time the periodic snapshot refresh pulled the real (unsaved)
    // server state back over it.
    const snapshotSaved = await this.persistStudentSnapshot();
    if (!snapshotSaved) {
      // Roll back only the fields this call just optimistically changed — the password change (if
      // any) above already succeeded against the server independently, so passwordUpdatedAt stays.
      this.profileSignal.update((current) => ({
        ...current,
        idNumber: currentProfile.idNumber,
        name: currentProfile.name,
        email: currentProfile.email,
        age: currentProfile.age,
        contactNumber: currentProfile.contactNumber,
        address: currentProfile.address,
        profileImageDataUrl: currentProfile.profileImageDataUrl,
        profileImageUrl: currentProfile.profileImageUrl,
      }));

      const snapshotErrorMessage = 'Profile details could not be saved. Please check your connection and try again.';
      return {
        success: false,
        errorMessage: errorMessage ? `${errorMessage} ${snapshotErrorMessage}` : snapshotErrorMessage,
      };
    }

    return { success: !errorMessage, errorMessage };
  }

  updateMentorshipProfile(profile: StudentMentorshipProfile): Promise<boolean> {
    const nextProfile = {
      menteeName: profile.menteeName.trim(),
      menteeSurname: profile.menteeSurname.trim(),
      menteeJobTitle: profile.menteeJobTitle.trim(),
      menteeQualification: profile.menteeQualification.trim(),
      menteeExperience: profile.menteeExperience.trim(),
      mentorName: profile.mentorName.trim(),
      mentorSurname: profile.mentorSurname.trim(),
      mentorJobTitle: profile.mentorJobTitle.trim(),
      mentorQualification: profile.mentorQualification.trim(),
      mentorExperience: profile.mentorExperience.trim(),
    };

    this.mentorshipProfileSignal.set(nextProfile);
    this.saveMentorshipProfile(nextProfile);
    return this.persistStudentSnapshot();
  }

  updateMentorshipObjectives(objectives: StudentMentorshipObjectives): Promise<boolean> {
    const nextObjectives = {
      mentorshipGoals: objectives.mentorshipGoals
        .map((goal) => ({
          title: goal.title.trim(),
          date: goal.date,
          achievementDate: goal.achievementDate,
        }))
        .filter((goal) => goal.title || goal.date || goal.achievementDate),
      objectives: objectives.objectives
        .map((objective) => ({
          title: objective.title.trim(),
          date: objective.date,
          achievementDate: objective.achievementDate,
        }))
        .filter((objective) => objective.title || objective.date || objective.achievementDate),
    };

    this.mentorshipObjectivesSignal.set(nextObjectives);
    this.saveMentorshipObjectives(nextObjectives);
    return this.persistStudentSnapshot();
  }

  updateMentorshipProgressReport(report: StudentMentorshipProgressReport): Promise<boolean> {
    const nextReport = {
      dateOfMeeting: report.dateOfMeeting,
      objectivesAchieved: report.objectivesAchieved
        .map((entry) => ({
          objectiveAchieved: entry.objectiveAchieved.trim(),
          dateAchieved: entry.dateAchieved,
        }))
        .filter((entry) => entry.objectiveAchieved || entry.dateAchieved),
      mentorComments: report.mentorComments.trim(),
    };

    this.mentorshipProgressReportSignal.set(nextReport);
    this.saveMentorshipProgressReport(nextReport);
    return this.persistStudentSnapshot();
  }

  updateNotificationPreferences(preferences: StudentNotificationPreferences): StudentProfileUpdateResult {
    this.settingsSignal.update((current) => ({
      ...current,
      notificationPreferences: {
        emailUpdates: preferences.emailUpdates,
        smsAlerts: preferences.smsAlerts,
        assignmentReminders: preferences.assignmentReminders,
        messageNotifications: preferences.messageNotifications,
        certificateMilestones: preferences.certificateMilestones,
      },
    }));
    this.persistStudentSnapshot();
    return { success: true };
  }

  updatePrivacySettings(settings: StudentPrivacySettings): StudentProfileUpdateResult {
    this.settingsSignal.update((current) => ({
      ...current,
      privacySettings: {
        tutorProfileVisibility: settings.tutorProfileVisibility,
        classmateProfileVisibility: settings.classmateProfileVisibility,
        showEmailAddress: settings.showEmailAddress,
        showContactNumber: settings.showContactNumber,
      },
    }));
    this.persistStudentSnapshot();
    return { success: true };
  }

  // Uses its own scoped backend.updateStudentThemePreference call rather than the general
  // persistStudentSnapshot autosave path — persistStudentSnapshot fires on practically every
  // student interaction, and a slower/delayed one of those in flight from before this save could
  // otherwise land after it and silently revert the theme back to what it captured. See
  // repository.updateStudentThemePreference's comment on the server for the full race.
  async updateThemePreference(themePreference: LmsBrandThemeId | null): Promise<StudentProfileUpdateResult> {
    const previousThemePreference = this.settingsSignal().themePreference;
    this.settingsSignal.update((current) => ({
      ...current,
      themePreference,
    }));

    // Same "never write the shared default student" guard persistStudentSnapshot applies —
    // without a real own studentId this is a stale/incomplete session, so just keep the local
    // (already-updated) signal without sending anything.
    if (!this.readSessionOwnStudentId()) {
      return { success: true };
    }

    try {
      await firstValueFrom(this.backend.updateStudentThemePreference(themePreference, this.currentSessionStudentId()));
      return { success: true };
    } catch {
      // Roll back so the UI doesn't keep showing a theme that was never actually saved.
      this.settingsSignal.update((current) => ({
        ...current,
        themePreference: previousThemePreference,
      }));
      return { success: false, errorMessage: 'Your theme could not be saved. Please check your connection and try again.' };
    }
  }

  // Same scoped-write-path reasoning as updateThemePreference above.
  async updateLibraryInterests(libraryInterests: string[]): Promise<StudentProfileUpdateResult> {
    const previousLibraryInterests = this.settingsSignal().libraryInterests;
    this.settingsSignal.update((current) => ({
      ...current,
      libraryInterests,
    }));

    if (!this.readSessionOwnStudentId()) {
      return { success: true };
    }

    try {
      await firstValueFrom(this.backend.updateStudentLibraryInterests(libraryInterests, this.currentSessionStudentId()));
      return { success: true };
    } catch {
      this.settingsSignal.update((current) => ({
        ...current,
        libraryInterests: previousLibraryInterests,
      }));
      return { success: false, errorMessage: 'Your interests could not be saved. Please check your connection and try again.' };
    }
  }

  openCalendarEvent(event: StudentCalendarEvent) {
    if (!event.courseName) {
      return;
    }

    this.courseNavigationRequestSignal.set({
      courseName: event.courseName,
      offeringId: event.offeringId,
      stepId: event.stepId,
    });
  }

  clearCourseNavigationRequest() {
    this.courseNavigationRequestSignal.set(null);
  }

  markNotificationsRead() {
    this.notificationsSignal.update((items) => items.map((item) => ({ ...item, unread: false })));
    this.persistStudentSnapshot();
  }

  dismissNotification(id: string) {
    this.notificationsSignal.update((items) =>
      items.map((item) => item.id === id ? { ...item, dismissed: true, unread: false } : item),
    );
    this.persistStudentSnapshot();
  }

  markMessagesRead() {
    this.messagesSignal.update((items) => items.map((item) => ({ ...item, unread: false })));
    this.persistStudentSnapshot();
  }

  markMessageRead(messageId: string) {
    this.messagesSignal.update((items) =>
      items.map((item) =>
        item.id === messageId
          ? {
              ...item,
              unread: false,
            }
          : item,
      ),
    );

    this.persistStudentSnapshot();
  }

  sendMessage(recipient: string, subject: string, message: string) {
    const normalizedRecipient = recipient.trim();
    const normalizedSubject = subject.trim();
    const normalizedMessage = message.trim();

    if (!normalizedRecipient || !normalizedSubject || !normalizedMessage) {
      return;
    }

    this.messagesSignal.update((items) => [
      {
        id: `student-message-${Date.now()}`,
        sender: `To: ${normalizedRecipient}`,
        subject: normalizedSubject,
        preview: normalizedMessage,
        body: normalizedMessage,
        time: 'Just now',
        unread: false,
        replies: [],
      },
      ...items,
    ]);

    this.persistStudentSnapshot();
    this.deliverMessageToManagerInbox(normalizedRecipient, normalizedSubject, normalizedMessage);
  }

  replyToMessage(messageId: string, message: string) {
    const normalizedMessage = message.trim();

    if (!normalizedMessage) {
      return;
    }

    this.messagesSignal.update((items) =>
      items.map((item) =>
        item.id === messageId
          ? {
              ...item,
              replies: [
                ...item.replies,
                {
                  id: `${messageId}-reply-${Date.now()}`,
                  sender: 'You',
                  body: normalizedMessage,
                  time: 'Just now',
                  authorType: 'student',
                  deliveryState: 'Sent',
                },
              ],
            }
          : item,
      ),
    );

    this.persistStudentSnapshot();

    // Deliver student reply to the manager inbox so the manager can see it.
    const originalMessage = this.messagesSignal().find((m) => m.id === messageId);
    if (originalMessage) {
      const recipientName = originalMessage.sender.startsWith('To: ')
        ? originalMessage.sender.slice(4).trim()
        : originalMessage.sender.trim();
      this.deliverReplyToManagerInbox(messageId, recipientName, originalMessage.subject, normalizedMessage);
    }
  }

  private deliverMessageToManagerInbox(recipient: string, subject: string, message: string) {
    const normalizedRecipient = recipient.trim().toLocaleLowerCase();
    const matchedManager = this.managerData.trainingManagers().find((manager) => {
      return manager.name.trim().toLocaleLowerCase() === normalizedRecipient;
    });

    if (!matchedManager) {
      return;
    }

    const senderName = this.profile().name || 'Learner';
    const inboxMessage: ManagerMessage = {
      id: `manager-message-${Date.now()}`,
      sender: senderName,
      subject,
      preview: message,
      body: message,
      time: 'Just now',
      unread: true,
      replies: [],
    };

    this.backend.postManagerMessage(inboxMessage).subscribe({
      error: () => {
        // Ignore delivery failures — student sent record is already persisted.
      },
    });
  }

  private deliverReplyToManagerInbox(messageId: string, recipient: string, subject: string, message: string) {
    const normalizedSubject = subject.trim().toLocaleLowerCase();
    const senderName = this.profile().name || 'Learner';
    const normalizedSender = senderName.trim().toLocaleLowerCase();

    this.backend.getManagerMessages().subscribe({
      next: (allMessages) => {
        // Match the manager thread by subject and sender (the student's name).
        const threadIndex = allMessages.findIndex(
          (m) =>
            m.subject.trim().toLocaleLowerCase() === normalizedSubject &&
            m.sender.trim().toLocaleLowerCase() === normalizedSender,
        );

        if (threadIndex === -1) {
          return;
        }

        const thread = allMessages[threadIndex];
        const reply: ManagerMessageReply = {
          id: `${thread.id}-reply-${Date.now()}`,
          sender: senderName,
          body: message,
          time: 'Just now',
          authorType: 'contact',
          deliveryState: 'Delivered',
        };

        const updatedMessages = allMessages.map((m, i) =>
          i === threadIndex ? { ...m, unread: true, replies: [...m.replies, reply] } : m,
        );

        this.backend.patchManagerState({ managerMessages: updatedMessages }).subscribe({
          error: () => {
            // Non-critical — student reply is already recorded locally.
          },
        });
      },
      error: () => {
        // Ignore — student reply is already recorded locally.
      },
    });
  }

  advanceCourseProgress(courseName: string, step = 10) {
    this.coursesSignal.update((courses) =>
      courses.map((course) => {
        if (course.name !== courseName || course.completed) {
          return course;
        }

        const nextProgress = Math.min(100, (course.progress ?? 0) + step);
        const nextCompleted = nextProgress >= 100;
        return {
          ...course,
          progress: nextProgress,
          completed: nextCompleted,
          completedAt: nextCompleted ? (course.completedAt ?? this.createCompletionDateStamp()) : course.completedAt,
        };
      }),
    );

    this.recordCourseEngagement();
    this.persistStudentSnapshot();
  }

  // Identifies the course by offeringId when the caller has one, falling back to name only for
  // legacy course records that predate offeringId — the same "prefer offeringId, name is only a
  // fallback" rule syncPublishedOfferingsToLearnerCourses and the courseStepKey migration above
  // already enforce. Matching on name alone here (as this used to) meant two offerings that happen
  // to share a title — an already-acknowledged, legitimate case elsewhere in this file (a course
  // re-run for a new cohort, a copy-pasted name) — had their progress/completed state silently
  // shared: finishing steps in one bumped (or wrongly flipped "Completed" on) the other, unrelated
  // course's card too, since course.name === courseName matched both rows.
  syncCourseProgress(course: { offeringId?: string; name: string }, progress: number) {
    const normalizedProgress = Math.max(0, Math.min(100, Math.round(progress)));
    let updatedCourse: StudentCourse | null = null;
    let justCompleted = false;

    this.coursesSignal.update((courses) =>
      courses.map((existingCourse) => {
        const isMatch = course.offeringId
          ? existingCourse.offeringId === course.offeringId
          : existingCourse.name === course.name;

        if (!isMatch) {
          return existingCourse;
        }

        const nextProgress = Math.max(existingCourse.progress ?? 0, normalizedProgress);
        const nextCompleted = existingCourse.completed || nextProgress >= 100;
        const nextCompletedAt = nextCompleted ? (existingCourse.completedAt ?? this.createCompletionDateStamp()) : existingCourse.completedAt;

        if ((existingCourse.progress ?? 0) === nextProgress && existingCourse.completed === nextCompleted && existingCourse.completedAt === nextCompletedAt) {
          updatedCourse = existingCourse;
          return existingCourse;
        }

        justCompleted = nextCompleted && !existingCourse.completed;

        updatedCourse = {
          ...existingCourse,
          progress: nextProgress,
          completed: nextCompleted,
          completedAt: nextCompletedAt,
        };
        return updatedCourse;
      }),
    );

    if (updatedCourse) {
      const completedCourse: StudentCourse = updatedCourse;
      this.recordCourseEngagement();
      if (justCompleted && this.offeringIssuesCertificate(completedCourse)) {
        this.issueCourseCompletionCertificate(completedCourse.offeringId);
      }
      this.persistStudentSnapshot();
    }

    return updatedCourse;
  }

  completeCourse(courseName: string) {
    this.coursesSignal.update((courses) =>
      courses.map((course) =>
        course.name === courseName
          ? {
              ...course,
              progress: 100,
              completed: true,
              completedAt: course.completedAt ?? this.createCompletionDateStamp(),
            }
          : course,
      ),
    );

    this.recordCourseEngagement();
    this.persistStudentSnapshot();
  }

  recordAssessmentAttempt(assessmentKey: string, attempt: StudentAssessmentAttempt) {
    const normalizedKey = assessmentKey.trim();
    if (!normalizedKey) {
      return;
    }

    this.assessmentAttemptsSignal.update((current) => ({
      ...current,
      [normalizedKey]: attempt,
    }));

    this.persistStudentSnapshot();
  }

  /** Returns whether the backend write actually succeeded (or true if there was nothing to send
   *  to the backend yet), so callers that need to tell the user a save failed — rather than
   *  silently keeping the local-only copy — can await this instead of firing and forgetting. */
  private persistStudentSnapshot(): Promise<boolean> {
    const studentId = this.currentSessionStudentId();
    const persistedSnapshot = this.buildPersistedStudentSnapshot(studentId);

    if (this.studentStateHydrated) {
      this.savePersistedStudentSnapshot(persistedSnapshot);
    }

    // Never write to the shared default student — only ever write to a session's own,
    // real studentId. Without a real one, this is a stale/incomplete session (e.g. an
    // elevated account whose linked student profile hasn't resolved yet); saving here
    // would silently overwrite whichever real student the server treats as its default.
    if (!this.readSessionOwnStudentId()) {
      return Promise.resolve(true);
    }

    if (!this.backendHydrated) {
      return Promise.resolve(true);
    }

    // assessmentAttempts is dropped rather than sent: the server now ignores it on this path and
    // writes it exclusively through gradeQuizAttempt (see recordAssessmentAttempt above), so
    // sending the local copy here would just be redundant, stale-by-construction payload.
    // issuedCertificates is dropped the same way — the server's schema for this route doesn't
    // even accept it (see StudentSnapshotUpdate's own comment), it's written exclusively through
    // issueCourseCompletionCertificate above.
    const { studentId: _studentId, assessmentAttempts: _assessmentAttempts, issuedCertificates: _issuedCertificates, ...snapshotUpdate } = persistedSnapshot;
    const snapshotUpdateForBackend = {
      ...snapshotUpdate,
      // Strip the bulky base64 blob from backend writes once a Firebase Storage URL exists for
      // it — but never null it out if it's the only copy of the picture we have, or an unrelated
      // save (e.g. an autosave triggered while browsing courses) would silently delete it.
      profile: {
        ...snapshotUpdate.profile,
        profileImageDataUrl: snapshotUpdate.profile.profileImageUrl ? null : snapshotUpdate.profile.profileImageDataUrl,
      },
      // Keep fileDataUrl (a heavy base64 blob) out of Firestore once a durable Storage
      // fileUrl exists for it — same split as profileImageDataUrl/profileImageUrl above.
      certificatesAndLicences: snapshotUpdate.certificatesAndLicences.map((record) => ({
        ...record,
        fileDataUrl: record.fileUrl ? '' : record.fileDataUrl,
      })),
    };
    this.pendingSnapshotWriteCount += 1;

    return new Promise((resolve) => {
      this.backend.updateStudentSnapshot(snapshotUpdateForBackend, studentId).subscribe({
        next: () => {
          this.pendingSnapshotWriteCount = Math.max(0, this.pendingSnapshotWriteCount - 1);
          resolve(true);
        },
        error: () => {
          this.pendingSnapshotWriteCount = Math.max(0, this.pendingSnapshotWriteCount - 1);
          // Keep local state if the API is temporarily unavailable — but tell the caller so it
          // can warn the user instead of assuming the save reached the server.
          resolve(false);
        },
      });
    });
  }

  private createCompletionDateStamp() {
    const now = new Date();
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  // Same offeringId-preferred, name-fallback match as syncCourseProgress's own isMatch above —
  // certificateEnabled undefined/missing means true, since every course issued one
  // unconditionally before this toggle existed (see TrainingOffering.certificateEnabled).
  private offeringIssuesCertificate(course: { offeringId?: string; name: string }): boolean {
    const offering = course.offeringId
      ? this.managerData.offerings().find((item) => item.id === course.offeringId)
      : this.managerData.offerings().find((item) => item.title === course.name);
    return offering?.certificateEnabled !== false;
  }

  /** Asks the server to issue a tamper-evident, serial-numbered PDF certificate for a
   *  just-finished course (see IssuedCertificateRecord in server/src/contracts.ts) and adds the
   *  result to the student's issued-certificates list. Unlike the old client-rendered PNG this
   *  replaces, the PDF itself is built entirely server-side — genuine tamper-resistance requires
   *  that, since a browser canvas is always under the certificate holder's own control. Silently
   *  skipped for a course with no offeringId (legacy, title-only course records predating the
   *  offering/course link this route is keyed on) — the next progress sync will retry. */
  private issueCourseCompletionCertificate(offeringId: string | undefined) {
    if (!offeringId || !this.readSessionOwnStudentId()) {
      return;
    }

    const alreadyExists = this.issuedCertificatesSignal().some((record) => record.offeringId === offeringId);
    if (alreadyExists) {
      return;
    }

    const studentId = this.currentSessionStudentId();
    this.backend.issueCourseCompletionCertificate(offeringId, studentId).subscribe({
      next: (response) => {
        this.issuedCertificatesSignal.update((records) =>
          records.some((entry) => entry.id === response.certificate.id)
            ? records
            : [response.certificate, ...records],
        );
      },
      error: () => {
        // Best-effort — the next time this course's progress syncs (e.g. a page refresh),
        // issuedCertificates still won't have an entry for this offeringId, so this is retried.
      },
    });
  }

  private refreshStudentSnapshot(force = false) {
    if (this.refreshInFlight || (!force && this.pendingSnapshotWriteCount > 0)) {
      return;
    }

    // Same "never touch the shared default student" rule persistStudentSnapshot already applies
    // to writes, now applied to this read/poll path too. This service is an app-lifetime root
    // singleton — its constructor starts this 10s poll once and it never stops, including after
    // switching away to the admin/training-manager view, which has no own linked student profile
    // of its own to poll for and never reads from this service at all. Without this guard, every
    // such session polled /students/student-1/snapshot (the hardcoded fallback default id)
    // forever, 404ing on any company whose roster doesn't happen to have that literal id, or —
    // worse — silently loading a completely unrelated company's same-named default student into
    // this session's signals on one that does.
    if (!this.readSessionOwnStudentId()) {
      return;
    }

    const studentId = this.currentSessionStudentId();
    // studentId alone isn't a safe staleness key across a same-tab company switch: ids are
    // generated from name/surname/email (createUniqueStudentId in
    // training-manager-data.service.ts), unique only within ONE company's own roster — two
    // different companies can easily mint the identical id for two unrelated people sharing a
    // common name (e.g. two different "John Smith"s both becoming "john-smith-john"). Without
    // also pinning the companyId this request was issued under, a slow response for the student
    // who used to be logged in at Company A could pass this check and overwrite Company B's
    // real student's profile/courses/certificates purely by slug coincidence.
    const requestCompanyId = getCurrentCompanyId();
    this.refreshInFlight = true;
    this.backend.getStudentSnapshot(studentId).subscribe({
      next: (snapshot) => {
        const localProfile = this.profileSignal();
        const mergedProfile: StudentProfileData = {
          ...snapshot.profile,
          // Local profile image (URL or legacy base64) is always authoritative —
          // the backend stores profileImageUrl but clears profileImageDataUrl on write.
          profileImageDataUrl: localProfile.profileImageDataUrl || snapshot.profile.profileImageDataUrl,
          profileImageUrl: localProfile.profileImageUrl || snapshot.profile.profileImageUrl || null,
        };

        // Merge unread state: local is authoritative for read state.
        // If local entry exists, always use its unread value (prevents server stale data
        // from either re-showing dismissed notifications or hiding unread ones on refresh).
        // If no local entry (new notification from server), use server value as-is.
        const localNotificationsById = new Map(this.notificationsSignal().map((n) => [n.id, n]));
        const mergedNotifications = this.dedupeNotifications(snapshot.notifications).map((serverNotif) => {
          const local = localNotificationsById.get(serverNotif.id);
          if (!local) return serverNotif;
          // Preserve local unread AND dismissed state — local is always authoritative for both.
          return { ...serverNotif, unread: local.unread, dismissed: local.dismissed };
        });

        const localMessagesById = new Map(this.messagesSignal().map((m) => [m.id, m]));
        const mergedMessages = snapshot.messages.map((serverMsg) => {
          const local = localMessagesById.get(serverMsg.id);
          if (!local) return serverMsg; // brand-new thread from manager — keep server's unread: true
          // Preserve local unread state and any local replies not yet reflected on the server.
          const serverReplyIds = new Set(serverMsg.replies.map((r) => r.id));
          const localPendingReplies = (local.replies ?? []).filter((r) => !serverReplyIds.has(r.id));
          // Re-mark as unread if the manager added new replies that the student hasn't seen locally yet.
          const localReplyIds = new Set((local.replies ?? []).map((r) => r.id));
          const hasNewIncomingReplies = serverMsg.replies.some(
            (r) => !localReplyIds.has(r.id) && r.authorType === 'contact',
          );
          const unread = hasNewIncomingReplies || local.unread;
          return { ...serverMsg, unread, replies: [...serverMsg.replies, ...localPendingReplies] };
        });

        // Retain local messages not yet reflected in the server snapshot (e.g., sent but not yet
        // persisted). Without this, locally-added messages get wiped on the next poll cycle.
        const mergedMessageIds = new Set(mergedMessages.map((m) => m.id));
        const localPendingMessages = this.messagesSignal().filter((m) => !mergedMessageIds.has(m.id));
        const allMergedMessages = [...mergedMessages, ...localPendingMessages];

        // Merge course progress: local is authoritative if it is equal or ahead of the server.
        // This prevents the 10-second polling refresh from overwriting progress the student
        // just made before the backend write has been reflected in a subsequent read.
        const localCoursesById = new Map(
          this.coursesSignal().map((c) => [c.offeringId ?? c.name, c]),
        );
        const mergedCourses = this.filterLegacySeedCourses(snapshot.courses).map((serverCourse) => {
          const key = serverCourse.offeringId ?? serverCourse.name;
          const local = localCoursesById.get(key);
          if (!local) return serverCourse;
          const localProgress = local.progress ?? 0;
          const serverProgress = serverCourse.progress ?? 0;
          // Keep local state when local is at least as far ahead (or completed)
          if (local.completed || localProgress >= serverProgress) {
            return { ...serverCourse, progress: local.progress, completed: local.completed, completedAt: local.completedAt };
          }
          return serverCourse;
        });

        // Retain local courses not yet reflected in the server snapshot (e.g., added by the
        // offering-sync effect but whose persistStudentSnapshot write is still in-flight).
        // Without this, courses flicker: added locally → refresh drops them → effect re-adds them.
        const mergedCourseKeys = new Set(mergedCourses.map((c) => c.offeringId ?? c.name));
        const localPendingCourses = this.filterLegacySeedCourses(this.coursesSignal())
          .filter((c) => !mergedCourseKeys.has(c.offeringId ?? c.name));
        const allMergedCourses = [...mergedCourses, ...localPendingCourses];

        // Merge notifiedOfferingIds as a union so that locally-tracked offerings are not
        // overwritten by a stale server value, which would re-trigger course notifications.
        const localNotifiedIds = this.notifiedOfferingIdsSignal();
        const serverNotifiedIds = snapshot.notifiedOfferingIds ?? [];
        const mergedNotifiedIds = [...new Set([...localNotifiedIds, ...serverNotifiedIds])];

        const localCertificates = this.certificatesAndLicencesSignal();
        const localCertificateIds = new Set(localCertificates.map((record) => record.id));
        const mergedCertificates = [
          ...localCertificates,
          ...(snapshot.certificatesAndLicences ?? []).filter((record) => !localCertificateIds.has(record.id)),
        ];

        const nextSnapshot: PersistedStudentSnapshot = {
          studentId,
          profile: mergedProfile,
          badgeState: { earnedBadgeIds: snapshot.badgeState.earnedBadgeIds },
          certificatesAndLicences: mergedCertificates,
          // No local-optimistic merge needed here (unlike mergedCertificates above): this field
          // is only ever updated locally AFTER the issuance call it came from has already
          // succeeded server-side, so the server's own copy is always at least as current.
          issuedCertificates: snapshot.issuedCertificates ?? [],
          settings: snapshot.settings,
          mentorshipProfile: snapshot.mentorshipProfile,
          mentorshipObjectives: snapshot.mentorshipObjectives,
          mentorshipProgressReport: snapshot.mentorshipProgressReport,
          courses: allMergedCourses,
          notifications: mergedNotifications,
          messages: allMergedMessages,
          notifiedOfferingIds: mergedNotifiedIds,
          assessmentAttempts: snapshot.assessmentAttempts ?? {},
          // Local engagement state is always authoritative — never let a backend refresh overwrite it.
          engagementState: this.engagementSignal(),
          // Server-computed and read-only — no local merge needed, unlike notifications/messages.
          successionStatus: snapshot.successionStatus ?? null,
        };

        // Discard stale response if the session switched while this request was in-flight.
        // Without this guard, Student A's backend response can overwrite Student B's signals
        // when accounts are switched before the HTTP request completes — checked by companyId
        // as well as studentId, since the id alone can coincide across two different companies
        // (see the comment where requestCompanyId is captured above).
        if (studentId !== this.currentSessionStudentId() || requestCompanyId !== getCurrentCompanyId()) {
          this.refreshInFlight = false;
          return;
        }

        this.applyPersistedStudentState(nextSnapshot);
        this.studentStateHydrated = true;

        this.backendHydrated = true;
        this.backendHydratedSignal.set(true);
        this.refreshInFlight = false;

        if (nextSnapshot.notifications.length !== snapshot.notifications.length) {
          this.persistStudentSnapshot();
        }
      },
      error: () => {
        // Discard stale error if the session switched while this request was in-flight (same
        // companyId + studentId check as the success handler above).
        if (studentId !== this.currentSessionStudentId() || requestCompanyId !== getCurrentCompanyId()) {
          this.refreshInFlight = false;
          return;
        }

        if (!this.studentStateHydrated) {
          this.resetStudentStateForCurrentSession();
        }

        this.studentStateHydrated = true;
        this.savePersistedStudentSnapshot(this.buildPersistedStudentSnapshot(studentId));
        this.backendHydrated = true;
        this.backendHydratedSignal.set(true);
        this.refreshInFlight = false;
      },
    });
  }

  private currentSessionStudentId() {
    return this.readSessionOwnStudentId() ?? this.backend.defaultStudentId;
  }

  /** The session's own real studentId, or null if it doesn't have one yet (e.g. a stale
   *  session issued before an elevated account was linked to its own student profile).
   *  Distinct from currentSessionStudentId(), which falls back to the shared default
   *  student for *reads* — that fallback must never be used as a target for *writes*,
   *  or a session with no real studentId would silently overwrite a real student's data. */
  private readSessionOwnStudentId(): string | null {
    try {
      const session = JSON.parse(localStorage.getItem('lms-session') || '{}') as { studentId?: string | null };
      if (typeof session.studentId === 'string' && session.studentId.trim()) {
        return session.studentId.trim();
      }
    } catch {
      // Ignore malformed session state.
    }

    return null;
  }

  private applyPersistedStudentStateForCurrentSession() {
    this.pendingCourseRemovalKeys.clear();
    const persistedSnapshot = this.loadPersistedStudentSnapshot();

    if (persistedSnapshot) {
      this.applyPersistedStudentState(persistedSnapshot);
      this.studentStateHydrated = true;
      return;
    }

    this.resetStudentStateForCurrentSession();
    this.studentStateHydrated = false;
  }

  private applyPersistedStudentState(snapshot: PersistedStudentSnapshot) {
    this.profileSignal.set(snapshot.profile);
    this.settingsSignal.set(snapshot.settings);
    this.mentorshipProfileSignal.set(snapshot.mentorshipProfile);
    this.mentorshipObjectivesSignal.set(snapshot.mentorshipObjectives);
    this.mentorshipProgressReportSignal.set(snapshot.mentorshipProgressReport);
    this.coursesSignal.set(this.filterLegacySeedCourses(snapshot.courses));
    this.certificatesAndLicencesSignal.set(snapshot.certificatesAndLicences);
    this.issuedCertificatesSignal.set(snapshot.issuedCertificates ?? []);
    this.assessmentAttemptsSignal.set(snapshot.assessmentAttempts);
    this.notificationsSignal.set(snapshot.notifications);
    this.messagesSignal.set(snapshot.messages);
    this.persistedEarnedBadgeIdsSignal.set(snapshot.badgeState.earnedBadgeIds);
    this.notifiedOfferingIdsSignal.set(snapshot.notifiedOfferingIds);
    this.engagementSignal.set(snapshot.engagementState ?? { streakDays: 0, lastEngagedDate: '' });
    this.successionStatusSignal.set(snapshot.successionStatus ?? null);

    this.saveMentorshipProfile(snapshot.mentorshipProfile);
    this.saveMentorshipObjectives(snapshot.mentorshipObjectives);
    this.saveMentorshipProgressReport(snapshot.mentorshipProgressReport);
    this.savePersistedBadgeIds(snapshot.badgeState.earnedBadgeIds);
    this.saveNotifiedOfferingIds(snapshot.notifiedOfferingIds);
    this.savePersistedStudentSnapshot(snapshot);
  }

  private resetStudentStateForCurrentSession() {
    this.profileSignal.set(this.createInitialProfile());
    this.settingsSignal.set(this.createInitialSettings());
    this.mentorshipProfileSignal.set(this.createInitialMentorshipProfile());
    this.mentorshipObjectivesSignal.set(this.createInitialMentorshipObjectives());
    this.mentorshipProgressReportSignal.set(this.createInitialMentorshipProgressReport());
    this.coursesSignal.set([]);
    this.certificatesAndLicencesSignal.set([]);
    this.issuedCertificatesSignal.set([]);
    this.assessmentAttemptsSignal.set({});
    this.notificationsSignal.set(this.createInitialNotifications());
    this.messagesSignal.set(this.createInitialMessages());
    this.persistedEarnedBadgeIdsSignal.set(this.loadPersistedBadgeIds());
    this.notifiedOfferingIdsSignal.set(this.loadNotifiedOfferingIds(this.managerData.offerings()));
    this.engagementSignal.set({ streakDays: 0, lastEngagedDate: '' });
    this.successionStatusSignal.set(null);
  }

  private buildPersistedStudentSnapshot(studentId = this.currentSessionStudentId()): PersistedStudentSnapshot {
    return {
      studentId,
      profile: this.profileSignal(),
      badgeState: { earnedBadgeIds: this.persistedEarnedBadgeIdsSignal() },
      certificatesAndLicences: this.certificatesAndLicencesSignal(),
      issuedCertificates: this.issuedCertificatesSignal(),
      settings: this.settingsSignal(),
      mentorshipProfile: this.mentorshipProfileSignal(),
      mentorshipObjectives: this.mentorshipObjectivesSignal(),
      mentorshipProgressReport: this.mentorshipProgressReportSignal(),
      courses: this.coursesSignal(),
      notifications: this.notificationsSignal(),
      messages: this.messagesSignal(),
      notifiedOfferingIds: this.notifiedOfferingIdsSignal(),
      assessmentAttempts: this.assessmentAttemptsSignal(),
      engagementState: this.engagementSignal(),
      successionStatus: this.successionStatusSignal(),
    };
  }

  // Local calendar date (not UTC) — using toISOString() here would shift the "day" for any
  // student whose local timezone isn't UTC, silently breaking the streak around midnight.
  private toLocalDateString(date: Date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  private todayDateString() {
    return this.toLocalDateString(new Date());
  }

  private yesterdayDateString() {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return this.toLocalDateString(d);
  }

  /**
   * Records that the student has engaged with a course today.
   * Increments the streak if they engaged yesterday as well, otherwise starts a new streak of 1.
   * Calling this multiple times on the same calendar day is a no-op after the first call.
   */
  private recordCourseEngagement() {
    const today = this.todayDateString();
    this.engagementSignal.update((state) => {
      if (state.lastEngagedDate === today) return state; // already counted today
      const yesterday = this.yesterdayDateString();
      const newStreak = state.lastEngagedDate === yesterday ? state.streakDays + 1 : 1;
      return { streakDays: newStreak, lastEngagedDate: today };
    });
  }

  private learningStreakDays() {
    return this.currentEngagementStreak();
  }

  private isBadgeEarnedByRules(
    badgeId: string,
    completedCourses: StudentCourse[],
    learningStreakDays: number,
    fastFinisherEarnedOn: string | null,
  ) {
    if (badgeId === 'fast-finisher') {
      return fastFinisherEarnedOn !== null;
    }

    if (badgeId === 'consistency-star') {
      return learningStreakDays >= 7;
    }

    if (badgeId === 'induction-complete') {
      return completedCourses.length >= 1;
    }

    if (badgeId === 'respect-at-work') {
      return completedCourses.length >= 3;
    }

    return false;
  }

  private resolveEarnedDate(badgeId: string, completedCourses: StudentCourse[], fastFinisherEarnedOn: string | null) {
    if (badgeId === 'induction-complete') {
      return this.milestoneCourseEarnedOn(completedCourses, 1) ?? 'Recently earned';
    }

    if (badgeId === 'fast-finisher') {
      return fastFinisherEarnedOn ?? 'Recently earned';
    }

    if (badgeId === 'respect-at-work') {
      return this.milestoneCourseEarnedOn(completedCourses, 3) ?? 'Recently earned';
    }

    return 'Recently earned';
  }

  /** The month the student's Nth completed course finished, sorted chronologically —
   *  used to show a real earn date for course-count milestone badges. */
  private milestoneCourseEarnedOn(completedCourses: StudentCourse[], count: number): string | null {
    const sortedDates = completedCourses
      .map((course) => this.parseCalendarDate(course.completedAt ?? ''))
      .filter((date): date is Date => date !== null)
      .sort((left, right) => left.getTime() - right.getTime());

    const milestoneDate = sortedDates[count - 1];
    return milestoneDate ? this.formatBadgeEarnedMonth(milestoneDate) : null;
  }

  private fastFinisherEarnedOn() {
    const currentStudentId = this.currentSessionStudentId();
    const deadlineByOfferingId = new Map(
      this.managerData.offerings().map((offering) => [offering.id, this.parseCalendarDate(offering.completionDeadline)]),
    );

    const submissions = this.managerData.assignmentSubmissions()
      .filter((submission) => submission.studentId === currentStudentId)
      .map((submission) => ({
        submittedAt: this.parseCalendarDate(submission.submittedAt),
        deadline: deadlineByOfferingId.get(submission.offeringId) ?? null,
      }))
      .filter((submission): submission is { submittedAt: Date; deadline: Date } => submission.submittedAt !== null && submission.deadline !== null)
      .sort((left, right) => left.submittedAt.getTime() - right.submittedAt.getTime());

    let earlyCompletionStreak = 0;

    for (const submission of submissions) {
      if (submission.submittedAt.getTime() <= submission.deadline.getTime()) {
        earlyCompletionStreak += 1;

        if (earlyCompletionStreak >= 3) {
          return this.formatBadgeEarnedMonth(submission.submittedAt);
        }

        continue;
      }

      earlyCompletionStreak = 0;
    }

    return null;
  }

  private formatBadgeEarnedMonth(date: Date) {
    return new Intl.DateTimeFormat('en-ZA', {
      month: 'long',
      year: 'numeric',
    }).format(date);
  }

  private async persistBadgeUnlock(badgeId: string) {
    const current = this.persistedEarnedBadgeIdsSignal();
    if (current.includes(badgeId)) {
      return;
    }

    const next = [...current, badgeId];
    this.persistedEarnedBadgeIdsSignal.set(next);
    this.savePersistedBadgeIds(next);

    const saved = await this.persistStudentSnapshot();
    if (!saved) {
      // Roll back so the badges computed sees this id as not-yet-persisted again and
      // retries on its next recompute, instead of treating a failed write as done —
      // which would let the next poll-refresh silently revert an earned badge.
      this.persistedEarnedBadgeIdsSignal.set(current);
      this.savePersistedBadgeIds(current);
    }
  }

  private syncPublishedOfferingsToLearnerCourses(publishedOfferings: TrainingOffering[]) {
    this.coursesSignal.update((courses) => {
      const publishedOfferingIds = new Set(publishedOfferings.map((offering) => offering.id));
      const publishedOfferingTitles = new Set(publishedOfferings.map((offering) => offering.title));
      const stillSeenKeys = new Set<string>();
      const retainedCourses = courses.filter((course) => {
        const isStillValid = course.offeringId
          ? publishedOfferingIds.has(course.offeringId)
          : publishedOfferingTitles.has(course.name);
        const key = course.offeringId ?? `title:${course.name}`;

        if (isStillValid) {
          stillSeenKeys.add(key);
          return true;
        }

        // First time this course looks unassigned/unpublished — hold off on removing it in case
        // this is just poll timing skew, and check again on the next sync.
        if (!this.pendingCourseRemovalKeys.has(key)) {
          this.pendingCourseRemovalKeys.add(key);
          return true;
        }

        // Confirmed missing on two consecutive syncs — treat as a genuine removal.
        return false;
      });

      // Clear pending-removal marks for anything that came back as valid this cycle.
      for (const key of stillSeenKeys) {
        this.pendingCourseRemovalKeys.delete(key);
      }
      const courseByOfferingId = new Map(retainedCourses.filter((course) => course.offeringId).map((course) => [course.offeringId!, course]));
      // Only match by title for LEGACY course records that have no offeringId of their own — once
      // a record carries a real offeringId, ITS identity is that id, never its title. Two distinct
      // offerings can legitimately share a title (a course re-run for a new cohort, a copy-pasted
      // name), and matching by title regardless of offeringId meant a student newly assigned to
      // such a same-titled offering would never get a course card for it at all: this loop saw the
      // OLD offering's card (matched by title) and treated the new offering as already accounted
      // for, permanently — assignedOfferingIds correctly included it, but nothing ever rendered it.
      const legacyCourseByName = new Map(retainedCourses.filter((course) => !course.offeringId).map((course) => [course.name, course]));
      const newCourses: StudentCourse[] = [];
      let hasExistingUpdates = retainedCourses.length !== courses.length;

      const updatedExistingCourses = retainedCourses.map((course) => {
        const matchedOffering = course.offeringId
          ? publishedOfferings.find((offering) => offering.id === course.offeringId)
          : publishedOfferings.find((offering) => offering.title === course.name);

        if (!matchedOffering) {
          return course;
        }

        const nextImage = matchedOffering.thumbnailDataUrl || course.image || this.defaultCourseImage();
        const nextDescription = matchedOffering.description || course.description;

        if (course.offeringId === matchedOffering.id && course.name === matchedOffering.title && course.image === nextImage && course.description === nextDescription) {
          return course;
        }

        hasExistingUpdates = true;
        return {
          ...course,
          offeringId: matchedOffering.id,
          name: matchedOffering.title,
          image: nextImage,
          description: nextDescription,
        };
      });

      for (const offering of publishedOfferings) {
        if (courseByOfferingId.has(offering.id) || legacyCourseByName.has(offering.title)) {
          continue;
        }

        newCourses.push({
          offeringId: offering.id,
          name: offering.title,
          progress: 0,
          image: offering.thumbnailDataUrl || this.defaultCourseImage(),
          completed: false,
          description: offering.description,
        });
      }

      if (!newCourses.length && !hasExistingUpdates) {
        return courses;
      }

      return [...newCourses, ...updatedExistingCourses];
    });
  }

  private pruneRemovedOfferingNotifications(publishedOfferingIds: string[]) {
    // Skip pruning when the list is empty — this is almost always a race condition where
    // student assignment data hasn't loaded yet, not a genuine removal of all offerings.
    if (!publishedOfferingIds.length) {
      return;
    }

    const activeOfferingIds = new Set(publishedOfferingIds);

    this.notificationsSignal.update((items) => {
      const nextItems = items.filter(
        (item) =>
          item.dismissed || // Never remove dismissed notifications — they guard against re-creation
          !item.id.startsWith('course-') ||
          activeOfferingIds.has(item.id.slice('course-'.length)),
      );
      return nextItems.length === items.length ? items : nextItems;
    });
  }

  private pruneRemovedOfferingAssessmentAttempts(publishedOfferings: TrainingOffering[]) {
    const validOfferingKeys = new Set(publishedOfferings.flatMap((offering) => [offering.id, offering.title]));

    this.assessmentAttemptsSignal.update((attempts) => {
      const nextEntries = Object.entries(attempts).filter(([assessmentKey]) => {
        const [offeringKey] = assessmentKey.split('::');
        return validOfferingKeys.has(offeringKey);
      });

      return nextEntries.length === Object.keys(attempts).length ? attempts : Object.fromEntries(nextEntries);
    });
  }

  private filterLegacySeedCourses(courses: StudentCourse[]) {
    return courses.filter((course) => !StudentDataService.legacySeedCourseTitles.has(course.name));
  }

  private addNotificationsForNewOfferings(publishedOfferings: TrainingOffering[], knownNotifiedIds: string[]) {
    const newOfferings = publishedOfferings.filter((offering) => !knownNotifiedIds.includes(offering.id));

    if (!newOfferings.length) {
      return;
    }

    this.notificationsSignal.update((items) => {
      const existingNotificationIds = new Set(items.map((item) => item.id));
      const dismissedNotificationIds = new Set(items.filter((n) => n.dismissed).map((n) => n.id));
      const nextNotifications = newOfferings
        .filter((offering) => !existingNotificationIds.has(`course-${offering.id}`) && !dismissedNotificationIds.has(`course-${offering.id}`))
        .map((offering) => ({
          id: `course-${offering.id}`,
          badge: 'Course',
          title: 'New course available',
          body: `${offering.title} has been loaded to your learner profile and is ready to open.`,
          dateLabel: 'Just now',
          createdAt: new Date().toISOString(),
          unread: true,
        } satisfies StudentNotification));

      if (!nextNotifications.length) {
        return items;
      }

      return [...nextNotifications, ...items];
    });
  }

  private dedupeNotifications(notifications: StudentNotification[]) {
    const seenIds = new Set<string>();

    return notifications.filter((notification) => {
      if (seenIds.has(notification.id)) {
        return false;
      }

      seenIds.add(notification.id);
      return true;
    });
  }

  private haveOfferingIdsChanged(currentIds: string[], nextIds: string[]) {
    if (currentIds.length !== nextIds.length) {
      return true;
    }

    return currentIds.some((id, index) => id !== nextIds[index]);
  }

  // South Africa's Public Holidays Act, 1994: twelve fixed-date-or-Easter-derived holidays, plus
  // (Section 2(1)) whenever one of them falls on a Sunday, the following Monday becomes an
  // additional public holiday — the Sunday date itself doesn't move, a second holiday is created,
  // same as official government calendars list it.
  private buildSouthAfricanHolidayEvents(years: number[]): StudentCalendarEvent[] {
    return years.flatMap((year) => {
      const easterSunday = this.calculateEasterSunday(year);
      const goodFriday = this.addDays(easterSunday, -2);
      const familyDay = this.addDays(easterSunday, 1);

      const holidays: { date: Date; title: string }[] = [
        { date: new Date(year, 0, 1), title: "New Year's Day" },
        { date: new Date(year, 2, 21), title: 'Human Rights Day' },
        { date: goodFriday, title: 'Good Friday' },
        { date: familyDay, title: 'Family Day' },
        { date: new Date(year, 3, 27), title: 'Freedom Day' },
        { date: new Date(year, 4, 1), title: "Workers' Day" },
        { date: new Date(year, 5, 16), title: 'Youth Day' },
        { date: new Date(year, 7, 9), title: "National Women's Day" },
        { date: new Date(year, 8, 24), title: 'Heritage Day' },
        { date: new Date(year, 11, 16), title: 'Day of Reconciliation' },
        { date: new Date(year, 11, 25), title: 'Christmas Day' },
        { date: new Date(year, 11, 26), title: 'Day of Goodwill' },
      ];

      return holidays.flatMap(({ date, title }) => {
        const event: StudentCalendarEvent = {
          id: `holiday-${year}-${title}`,
          date,
          title,
          kind: 'holiday',
        };

        if (date.getDay() !== 0) {
          return [event];
        }

        const observed: StudentCalendarEvent = {
          id: `holiday-${year}-${title}-observed`,
          date: this.addDays(date, 1),
          title: `${title} (observed)`,
          kind: 'holiday',
        };
        return [event, observed];
      });
    });
  }

  // An admin-authored calendar event (see LibraryCalendarEventRecord's own comment server-side) —
  // same non-clickable rendering as a holiday event (no courseName/actionLabel), but carries its
  // own free-text description instead, since there's nothing to navigate to.
  private buildLibraryCalendarEvents(): StudentCalendarEvent[] {
    return this.managerData.libraryCalendarEvents().flatMap((entry) => {
      const date = this.parseCalendarDate(entry.date);
      if (!date) {
        return [];
      }

      return [{
        id: entry.id,
        date,
        title: entry.title,
        kind: 'library',
        description: entry.description || undefined,
      } satisfies StudentCalendarEvent];
    });
  }

  // Meeus/Jones/Butcher Gregorian Easter algorithm — Good Friday and Family Day are both defined
  // relative to Easter Sunday, not a fixed calendar date.
  private calculateEasterSunday(year: number): Date {
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return new Date(year, month - 1, day);
  }

  private addDays(date: Date, days: number): Date {
    const result = new Date(date);
    result.setDate(result.getDate() + days);
    return result;
  }

  private buildCalendarEvents(courses: StudentCourse[], offerings: TrainingOffering[]) {
    const events = courses.flatMap((course) => {
      // A finished course's deadline is no longer something the student needs to act on —
      // skip it so the calendar only surfaces work that's actually still due.
      if (course.completed) {
        return [];
      }

      // status === 'Published' for the same reason student-courses.component.ts's
      // resolveCourseOffering/mergeManagerAssessmentWorkspace check it — the server sends every
      // offering (Draft included) to every student session, so without this a course the admin
      // just unpublished could still surface a live deadline event on the calendar.
      const offering = course.offeringId
        ? offerings.find((candidate) => candidate.status === 'Published' && candidate.id === course.offeringId)
        : offerings.find((candidate) => candidate.status === 'Published' && candidate.title === course.name);

      if (!offering) {
        return [];
      }

      const deadline = this.parseCalendarDate(offering.completionDeadline);
      if (!deadline) {
        return [];
      }

      // The course itself always gets a due-date event, even when it has no Assignment-type
      // step (e.g. a video/quiz-only course) — previously only courses containing at least one
      // Assignment produced any calendar entry at all.
      const courseEvent: StudentCalendarEvent = {
        id: `${offering.id}-course-deadline`,
        date: deadline,
        title: offering.title,
        kind: 'course',
        courseName: course.name,
        offeringId: offering.id,
        actionLabel: 'Open in Courses',
      };

      const assignmentEvents = offering.contentItems.flatMap((item, itemIndex) => {
        if (item.kind !== 'Assessment' || item.assessmentType !== 'Assignment') {
          return [];
        }

        const title = item.title?.trim() || `${offering.title} assignment`;
        return [{
          id: `${offering.id}-${item.id || `assignment-${itemIndex + 1}`}-deadline`,
          date: deadline,
          title,
          kind: 'assignment',
          courseName: course.name,
          offeringId: offering.id,
          stepId: item.id || `${offering.id}-assessment-${itemIndex + 1}`,
          actionLabel: 'Open in Courses',
        } satisfies StudentCalendarEvent];
      });

      return [courseEvent, ...assignmentEvents];
    });

    return events.sort((left, right) => left.date.getTime() - right.date.getTime());
  }

  private calculateCourseMinutesSpent(course: StudentCourse, offerings: TrainingOffering[]) {
    const estimatedCourseMinutes = this.estimateCourseDurationMinutes(course, offerings);
    const progressRatio = Math.max(0, Math.min(100, course.completed ? 100 : (course.progress ?? 0))) / 100;

    return Math.round(estimatedCourseMinutes * progressRatio);
  }

  private estimateCourseDurationMinutes(course: StudentCourse, offerings: TrainingOffering[]) {
    const matchedOffering = course.offeringId
      ? offerings.find((offering) => offering.id === course.offeringId)
      : offerings.find((offering) => offering.title === course.name);

    if (!matchedOffering?.contentItems.length) {
      return 20;
    }

    return matchedOffering.contentItems.reduce(
      (totalMinutes, item) => totalMinutes + this.estimateContentItemMinutes(item),
      0,
    );
  }

  private estimateContentItemMinutes(item: TrainingOffering['contentItems'][number]) {
    if (item.kind === 'Video') {
      // Use the video's real captured length when known, so "Total Hours Spent" reflects
      // this course's actual content instead of a flat guess for every video.
      if (typeof item.durationSeconds === 'number' && item.durationSeconds > 0) {
        return Math.max(1, Math.round(item.durationSeconds / 60));
      }
      return 20;
    }

    if (item.kind === 'Document') {
      return item.requiresAcknowledgement ? 10 : 8;
    }

    if (item.kind === 'Scorm') {
      return 20;
    }

    switch (item.assessmentType) {
      case 'Assignment':
        return 30;
      case 'Mentorship':
        return 25;
      case 'Read and Acknowledge':
        return 10;
      case 'Quiz':
      default:
        return 15;
    }
  }

  private formatTrainingHours(totalMinutes: number) {
    const hours = totalMinutes / 60;
    return hours >= 10 ? Math.round(hours) : Number(hours.toFixed(1));
  }

  private formatTrainingMinutes(totalMinutes: number) {
    if (totalMinutes < 60) {
      return `${totalMinutes} min`;
    }

    const hours = totalMinutes / 60;
    return `${hours >= 10 ? Math.round(hours) : hours.toFixed(1)} hour${hours === 1 ? '' : 's'}`;
  }

  private parseCalendarDate(value: string) {
    const normalized = value.trim();
    if (!normalized) {
      return null;
    }

    const isoDateMatch = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (isoDateMatch) {
      const [, year, month, day] = isoDateMatch;
      return new Date(Number(year), Number(month) - 1, Number(day));
    }

    const parsed = new Date(normalized);
    if (Number.isNaN(parsed.getTime())) {
      return null;
    }

    return new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
  }

  private loadPersistedBadgeIds() {
    if (typeof localStorage === 'undefined') {
      return [];
    }

    try {
      const parsed = readCompanyScopedCache(this.studentScopedStorageKey(StudentDataService.badgesStorageKey)) as StudentBadgeState | null;
      if (!parsed) {
        return [];
      }

      return Array.isArray(parsed.earnedBadgeIds) ? parsed.earnedBadgeIds : [];
    } catch {
      return [];
    }
  }

  private savePersistedBadgeIds(earnedBadgeIds: string[]) {
    if (typeof localStorage === 'undefined') {
      return;
    }

    const payload: StudentBadgeState = { earnedBadgeIds };
    writeCompanyScopedCache(this.studentScopedStorageKey(StudentDataService.badgesStorageKey), payload);
  }

  private loadNotifiedOfferingIds(currentOfferings: TrainingOffering[]) {
    if (typeof localStorage === 'undefined') {
      return currentOfferings.filter((offering) => offering.status === 'Published').map((offering) => offering.id);
    }

    try {
      const parsed = readCompanyScopedCache(this.studentScopedStorageKey(StudentDataService.notifiedOfferingIdsStorageKey)) as { offeringIds?: string[] } | null;
      if (!parsed) {
        return currentOfferings.filter((offering) => offering.status === 'Published').map((offering) => offering.id);
      }

      return Array.isArray(parsed.offeringIds) ? parsed.offeringIds : [];
    } catch {
      return currentOfferings.filter((offering) => offering.status === 'Published').map((offering) => offering.id);
    }
  }

  private saveNotifiedOfferingIds(offeringIds: string[]) {
    if (typeof localStorage === 'undefined') {
      return;
    }

    writeCompanyScopedCache(this.studentScopedStorageKey(StudentDataService.notifiedOfferingIdsStorageKey), { offeringIds });
  }

  private createInitialProfile(studentId = this.currentSessionStudentId()): StudentProfileData {
    const student = this.managerData.students().find((item) => item.id === studentId);
    // Never fall back to a real seeded person's name/email here — if this placeholder is ever
    // persisted before the real snapshot loads (e.g. a hydration race), it must not overwrite
    // someone else's actual identity on the server.
    const defaultProfile: StudentProfileData = {
      name: '',
      email: '',
      idNumber: '',
      age: 19,
      contactNumber: '+27 71 555 0134',
      address: '24 Cedar Avenue, Johannesburg',
      department: 'General',
      jobTitle: 'Not set',
      joined: 'January 2026',
      learningStreak: '8 days',
      profileImageDataUrl: null,
      profileImageUrl: null,
      passwordUpdatedAt: 'Not updated yet',
    };

    if (!student) {
      return defaultProfile;
    }

    return {
      ...defaultProfile,
      name: `${student.name} ${student.surname}`,
      email: student.email,
      idNumber: student.idNumber || defaultProfile.idNumber,
      department: student.department || defaultProfile.department,
      jobTitle: student.jobTitle || defaultProfile.jobTitle,
      joined: student.dateEnrolled || defaultProfile.joined,
    };
  }

  private createInitialSettings(): StudentSettingsData {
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

  private createInitialNotifications(): StudentNotification[] {
    return [
      {
        id: 'notification-welcome',
        badge: 'New',
        title: 'Welcome to SkillsConnect',
        body: 'Start your learning journey by exploring your assigned courses and upcoming milestones.',
        dateLabel: 'Just now',
        createdAt: new Date().toISOString(),
        unread: true,
      },
    ];
  }

  private createInitialMessages(): StudentMessage[] {
    return [];
  }

  private createInitialMentorshipProfile(): StudentMentorshipProfile {
    const { firstName, surname } = this.splitName(this.profileSignal().name);

    return {
      menteeName: firstName,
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

  private createInitialMentorshipObjectives(): StudentMentorshipObjectives {
    return {
      mentorshipGoals: [this.createEmptyMentorshipObjectiveEntry()],
      objectives: [this.createEmptyMentorshipObjectiveEntry()],
    };
  }

  private createEmptyMentorshipObjectiveEntry(): StudentMentorshipObjectiveEntry {
    return {
      title: '',
      date: '',
      achievementDate: '',
    };
  }

  private createInitialMentorshipProgressReport(): StudentMentorshipProgressReport {
    return {
      dateOfMeeting: '',
      objectivesAchieved: [
        {
          objectiveAchieved: '',
          dateAchieved: '',
        },
      ],
      mentorComments: '',
    };
  }

  private loadMentorshipProfile() {
    const fallbackProfile = this.createInitialMentorshipProfile();
    if (typeof localStorage === 'undefined') {
      return fallbackProfile;
    }

    try {
      const parsed = readCompanyScopedCache(this.studentScopedStorageKey(StudentDataService.mentorshipProfileStorageKey)) as Partial<StudentMentorshipProfile> | null;
      if (!parsed) {
        return fallbackProfile;
      }

      return {
        menteeName: parsed.menteeName?.trim() || fallbackProfile.menteeName,
        menteeSurname: parsed.menteeSurname?.trim() || fallbackProfile.menteeSurname,
        menteeJobTitle: parsed.menteeJobTitle?.trim() || '',
        menteeQualification: parsed.menteeQualification?.trim() || '',
        menteeExperience: parsed.menteeExperience?.trim() || '',
        mentorName: parsed.mentorName?.trim() || '',
        mentorSurname: parsed.mentorSurname?.trim() || '',
        mentorJobTitle: parsed.mentorJobTitle?.trim() || '',
        mentorQualification: parsed.mentorQualification?.trim() || '',
        mentorExperience: parsed.mentorExperience?.trim() || '',
      };
    } catch {
      return fallbackProfile;
    }
  }

  private saveMentorshipProfile(profile: StudentMentorshipProfile) {
    if (typeof localStorage === 'undefined') {
      return;
    }

    writeCompanyScopedCache(this.studentScopedStorageKey(StudentDataService.mentorshipProfileStorageKey), profile);
  }

  private loadMentorshipObjectives() {
    const fallbackObjectives = this.createInitialMentorshipObjectives();
    if (typeof localStorage === 'undefined') {
      return fallbackObjectives;
    }

    try {
      const parsed = readCompanyScopedCache(this.studentScopedStorageKey(StudentDataService.mentorshipObjectivesStorageKey)) as Partial<StudentMentorshipObjectives> | null;
      if (!parsed) {
        return fallbackObjectives;
      }

      return {
        mentorshipGoals: Array.isArray(parsed.mentorshipGoals)
          ? parsed.mentorshipGoals
              .map((goal) => ({
                title: goal.title?.trim() || '',
                date: goal.date || '',
                achievementDate: goal.achievementDate || '',
              }))
              .filter((goal) => goal.title || goal.date || goal.achievementDate)
          : fallbackObjectives.mentorshipGoals,
        objectives: Array.isArray(parsed.objectives)
          ? parsed.objectives
              .map((objective) => ({
                title: objective.title?.trim() || '',
                date: objective.date || '',
                achievementDate: objective.achievementDate || '',
              }))
              .filter((objective) => objective.title || objective.date || objective.achievementDate)
          : fallbackObjectives.objectives,
      };
    } catch {
      return fallbackObjectives;
    }
  }

  private saveMentorshipObjectives(objectives: StudentMentorshipObjectives) {
    if (typeof localStorage === 'undefined') {
      return;
    }

    writeCompanyScopedCache(this.studentScopedStorageKey(StudentDataService.mentorshipObjectivesStorageKey), objectives);
  }

  private loadMentorshipProgressReport() {
    const fallbackReport = this.createInitialMentorshipProgressReport();
    if (typeof localStorage === 'undefined') {
      return fallbackReport;
    }

    try {
      const parsed = readCompanyScopedCache(this.studentScopedStorageKey(StudentDataService.mentorshipProgressReportStorageKey)) as Partial<StudentMentorshipProgressReport> | null;
      if (!parsed) {
        return fallbackReport;
      }

      return {
        dateOfMeeting: parsed.dateOfMeeting || '',
        objectivesAchieved: Array.isArray(parsed.objectivesAchieved)
          ? parsed.objectivesAchieved
              .map((entry) => ({
                objectiveAchieved: entry.objectiveAchieved?.trim() || '',
                dateAchieved: entry.dateAchieved || '',
              }))
              .filter((entry) => entry.objectiveAchieved || entry.dateAchieved)
          : fallbackReport.objectivesAchieved,
        mentorComments: parsed.mentorComments?.trim() || '',
      };
    } catch {
      return fallbackReport;
    }
  }

  private saveMentorshipProgressReport(report: StudentMentorshipProgressReport) {
    if (typeof localStorage === 'undefined') {
      return;
    }

    writeCompanyScopedCache(this.studentScopedStorageKey(StudentDataService.mentorshipProgressReportStorageKey), report);
  }

  private loadPersistedStudentSnapshot(studentId = this.currentSessionStudentId()) {
    if (typeof localStorage === 'undefined') {
      return null;
    }

    try {
      const parsed = readCompanyScopedCache(this.studentSnapshotStorageKey(studentId)) as Partial<PersistedStudentSnapshot> | null;
      if (!parsed) {
        return null;
      }

      if (!parsed.profile || !parsed.settings || !parsed.mentorshipProfile || !parsed.mentorshipObjectives || !parsed.mentorshipProgressReport) {
        return null;
      }

      if (!Array.isArray(parsed.courses) || !Array.isArray(parsed.notifications) || !Array.isArray(parsed.messages) || !Array.isArray(parsed.notifiedOfferingIds)) {
        return null;
      }

      return {
        studentId,
        profile: {
          ...(parsed.profile as StudentProfileData),
          // Normalize fields added after initial release so old localStorage snapshots
          // load cleanly without undefined values.
          profileImageUrl: (parsed.profile as StudentProfileData).profileImageUrl ?? null,
        },
        badgeState: {
          earnedBadgeIds: Array.isArray(parsed.badgeState?.earnedBadgeIds)
            ? parsed.badgeState.earnedBadgeIds.filter((badgeId): badgeId is string => typeof badgeId === 'string')
            : [],
        },
        certificatesAndLicences: Array.isArray(parsed.certificatesAndLicences)
          ? parsed.certificatesAndLicences.filter((record): record is StudentCertificateLicence =>
            typeof record?.id === 'string'
            && typeof record?.certificationName === 'string'
            && typeof record?.completionDate === 'string'
            && typeof record?.expiryDate === 'string'
            && typeof record?.fileName === 'string'
            && typeof record?.fileDataUrl === 'string'
            && (record?.status === 'Active' || record?.status === 'Expired' || record?.status === 'Pending Renewal')
            && (record?.renewalRequired === 'Yes' || record?.renewalRequired === 'No')
            && (record?.reminderNotification === 'Yes' || record?.reminderNotification === 'No')
            && typeof record?.reminderDaysBeforeExpiry === 'number'
          )
          : [],
        issuedCertificates: Array.isArray(parsed.issuedCertificates)
          ? parsed.issuedCertificates.filter((record): record is IssuedCertificate =>
            typeof record?.id === 'string'
            && typeof record?.serialNumber === 'string'
            && typeof record?.offeringId === 'string'
            && typeof record?.courseName === 'string'
            && typeof record?.studentName === 'string'
            && typeof record?.completionDate === 'string'
            && typeof record?.issuedAt === 'string'
            && typeof record?.fileUrl === 'string'
          )
          : [],
        settings: parsed.settings as StudentSettingsData,
        mentorshipProfile: parsed.mentorshipProfile as StudentMentorshipProfile,
        mentorshipObjectives: parsed.mentorshipObjectives as StudentMentorshipObjectives,
        mentorshipProgressReport: parsed.mentorshipProgressReport as StudentMentorshipProgressReport,
        courses: this.filterLegacySeedCourses(parsed.courses as StudentCourse[]),
        notifications: this.dedupeNotifications(parsed.notifications as StudentNotification[]),
        messages: parsed.messages as StudentMessage[],
        notifiedOfferingIds: parsed.notifiedOfferingIds.filter((offeringId): offeringId is string => typeof offeringId === 'string'),
        assessmentAttempts: parsed.assessmentAttempts && typeof parsed.assessmentAttempts === 'object'
          ? parsed.assessmentAttempts as Record<string, StudentAssessmentAttempt>
          : {},
        engagementState: parsed.engagementState && typeof parsed.engagementState === 'object'
          ? parsed.engagementState as StudentEngagementState
          : { streakDays: 0, lastEngagedDate: '' },
        successionStatus: parsed.successionStatus ?? null,
      };
    } catch {
      return null;
    }
  }

  private savePersistedStudentSnapshot(snapshot: PersistedStudentSnapshot) {
    if (typeof localStorage === 'undefined') {
      return;
    }

    try {
      writeCompanyScopedCache(this.studentSnapshotStorageKey(snapshot.studentId), snapshot);
    } catch {
      // Ignore storage write failures (for example quota limits) so backend sync can continue.
    }
  }

  private studentScopedStorageKey(baseKey: string, studentId = this.currentSessionStudentId()) {
    return `${baseKey}.${studentId}`;
  }

  private studentSnapshotStorageKey(studentId = this.currentSessionStudentId()) {
    return `${StudentDataService.studentSnapshotStorageKeyPrefix}.${studentId}`;
  }

  private splitName(fullName: string) {
    const parts = fullName.trim().split(/\s+/).filter(Boolean);

    return {
      firstName: parts[0] ?? '',
      surname: parts.slice(1).join(' '),
    };
  }

  private startOfToday() {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  // A self-contained inline SVG (same indigo-to-sky-blue gradient already used as the offering
  // card's own no-thumbnail fallback in published-offering-card.component.ts) rather than an
  // external images.unsplash.com URL — that external dependency is exactly what made "some
  // courses just don't load their thumbnail" reproducible for any course without its own uploaded
  // image whenever that third-party host was unreachable (a network/firewall block, an outage) for
  // a given user, while courses with a real uploaded thumbnail loaded fine right next to them. A
  // data: URI needs no network request at all, so it can't fail to load this way.
  private defaultCourseImage() {
    // Base64 (rather than a percent-encoded plain data: URI) specifically because this value gets
    // concatenated into an *unquoted* CSS url(...) token in the template
    // ([style.background-image]="'url(' + course.image + ')'") — an unquoted url() token breaks on
    // a literal '(', ')', or whitespace, which the raw SVG markup (e.g. `fill='url(#g)'`) contains.
    // Base64 output is alphanumeric plus +/=, none of which are special to url(), so it can't run
    // into that regardless of what the SVG source itself contains.
    return 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0naHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmcnIHdpZHRoPSc0MDAnIGhlaWdodD0nMjI1Jz48ZGVmcz48bGluZWFyR3JhZGllbnQgaWQ9J2cnIHgxPScwJyB5MT0nMCcgeDI9JzEnIHkyPScxJz48c3RvcCBvZmZzZXQ9JzAnIHN0b3AtY29sb3I9JyM2MzY2ZjEnLz48c3RvcCBvZmZzZXQ9JzEnIHN0b3AtY29sb3I9JyMzOGJkZjgnLz48L2xpbmVhckdyYWRpZW50PjwvZGVmcz48cmVjdCB3aWR0aD0nNDAwJyBoZWlnaHQ9JzIyNScgZmlsbD0ndXJsKCNnKScvPjwvc3ZnPg==';
  }
}
