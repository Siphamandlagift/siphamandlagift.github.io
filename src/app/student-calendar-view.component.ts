import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { StudentCalendarEvent, StudentDataService } from './student-data.service';

type CalendarDay = {
  date: Date;
  inCurrentMonth: boolean;
};

@Component({
  selector: 'student-calendar',
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="calendar-shell" aria-label="Calendar">
      <div class="calendar-layout">
        <section class="calendar-panel" aria-label="Monthly calendar">
          <div class="calendar-toolbar calendar-toolbar-primary">
            <div class="calendar-toolbar-group">
              <button type="button" class="calendar-link-btn" (click)="goToToday()">Today</button>
              <div class="calendar-nav-btns">
                <button
                  type="button"
                  class="calendar-icon-btn"
                  (click)="prevMonth()"
                  aria-label="Go to previous month"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m14.5 6.5-5 5 5 5" />
                  </svg>
                </button>
                <button
                  type="button"
                  class="calendar-icon-btn"
                  (click)="nextMonth()"
                  aria-label="Go to next month"
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m9.5 6.5 5 5-5 5" />
                  </svg>
                </button>
              </div>
            </div>

            <div class="calendar-month-label">{{ visibleMonthLabel() }}</div>
          </div>

          <div class="calendar-grid" role="grid">
            @for (dayName of weekDays; track dayName) {
              <div class="calendar-day calendar-day-header" role="columnheader">{{ dayName }}</div>
            }

            @for (day of calendarDays(); track $index) {
              <button
                type="button"
                class="calendar-day"
                [class.calendar-day-other-month]="!day.inCurrentMonth"
                [class.calendar-day-today]="isToday(day)"
                [class.calendar-day-selected]="isSelected(day)"
                [attr.aria-pressed]="isSelected(day)"
                (click)="selectDay(day)"
              >
                <span class="calendar-day-number">{{ day.date | date:'dd' }}</span>
                @if (dayEventInfo(day.date); as info) {
                  @if (info.count > 1) {
                    <span
                      class="event-indicator event-indicator-count"
                      [class.event-indicator-today]="info.urgency === 'today'"
                      [class.event-indicator-soon]="info.urgency === 'soon'"
                      [class.event-indicator-past]="info.urgency === 'past'"
                      [attr.aria-label]="info.count + ' events'">{{ info.count }}</span>
                  } @else {
                    <span
                      class="event-indicator"
                      [class.event-indicator-today]="info.urgency === 'today'"
                      [class.event-indicator-soon]="info.urgency === 'soon'"
                      [class.event-indicator-past]="info.urgency === 'past'"
                      aria-hidden="true"></span>
                  }
                }
              </button>
            }
          </div>
        </section>

        <aside class="calendar-sidebar" aria-label="Calendar details">
          <section class="calendar-side-card">
            <div class="calendar-side-title">Selected Day</div>
            <div class="calendar-selected-date">{{ selectedDay() | date:'EEEE, MMM d, y' }}</div>

            @if (selectedDayEvents().length) {
              <ul class="event-list">
                @for (event of selectedDayEvents(); track event.id) {
                  <li class="event-item" [class]="'event-item-' + eventUrgency(event)" [class.event-item-clickable]="!!event.actionLabel" [title]="eventTooltip(event)">
                    <span class="event-icon" [class.event-icon-assignment]="event.kind === 'assignment'" [class.event-icon-holiday]="event.kind === 'holiday'" [class.event-icon-library]="event.kind === 'library'" aria-hidden="true">
                      @if (event.kind === 'assignment') {
                        <svg viewBox="0 0 24 24"><path d="M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></svg>
                      } @else if (event.kind === 'holiday') {
                        <svg viewBox="0 0 24 24"><path d="M5 21V3M5 4h14l-3 4 3 4H5" /></svg>
                      } @else if (event.kind === 'library') {
                        <svg viewBox="0 0 24 24"><path d="M3 11l18-5v12L3 14v-3Z" /><path d="M7 15v4a2 2 0 0 0 2 2h1" /></svg>
                      } @else {
                        <svg viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M4 19.5A2.5 2.5 0 0 0 6.5 22H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15Z" /></svg>
                      }
                    </span>
                    <div class="event-copy">
                      @if (event.actionLabel) {
                        <button type="button" class="event-title-link" (click)="openEvent(event)">{{ event.title }}</button>
                      } @else {
                        <span class="event-title">{{ event.title }}</span>
                      }
                      @if (event.kind === 'assignment' && event.courseName) {
                        <span class="event-course">{{ event.courseName }}</span>
                      }
                    </div>
                  </li>
                }
              </ul>
            } @else {
              <p class="calendar-empty-copy">No events for this day.</p>
            }
          </section>

          <section class="calendar-side-card">
            <div class="calendar-side-title">Upcoming Events</div>

            @if (upcomingEvents().length) {
              <ul class="event-list">
                @for (event of upcomingEvents(); track event.id) {
                  <li class="event-item" [class]="'event-item-' + eventUrgency(event)" [class.event-item-clickable]="!!event.actionLabel" [title]="eventTooltip(event)">
                    <span class="event-icon" [class.event-icon-assignment]="event.kind === 'assignment'" [class.event-icon-holiday]="event.kind === 'holiday'" [class.event-icon-library]="event.kind === 'library'" aria-hidden="true">
                      @if (event.kind === 'assignment') {
                        <svg viewBox="0 0 24 24"><path d="M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" /></svg>
                      } @else if (event.kind === 'holiday') {
                        <svg viewBox="0 0 24 24"><path d="M5 21V3M5 4h14l-3 4 3 4H5" /></svg>
                      } @else if (event.kind === 'library') {
                        <svg viewBox="0 0 24 24"><path d="M3 11l18-5v12L3 14v-3Z" /><path d="M7 15v4a2 2 0 0 0 2 2h1" /></svg>
                      } @else {
                        <svg viewBox="0 0 24 24"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20M4 19.5A2.5 2.5 0 0 0 6.5 22H20V2H6.5A2.5 2.5 0 0 0 4 4.5v15Z" /></svg>
                      }
                    </span>
                    <div class="event-copy">
                      @if (event.actionLabel) {
                        <button type="button" class="event-title-link" (click)="openEvent(event)">{{ event.title }}</button>
                      } @else {
                        <span class="event-title">{{ event.title }}</span>
                      }
                      @if (event.kind === 'assignment' && event.courseName) {
                        <span class="event-course">{{ event.courseName }}</span>
                      }
                    </div>
                    <span class="event-due-badge" [class.event-due-badge-overdue]="eventUrgency(event) === 'past'" [class.event-due-badge-today]="eventUrgency(event) === 'today'" [class.event-due-badge-soon]="eventUrgency(event) === 'soon'">
                      {{ dueLabel(event) }}
                    </span>
                  </li>
                }
              </ul>
            } @else {
              <p class="calendar-empty-copy">No upcoming events.</p>
            }
          </section>
        </aside>
      </div>
    </section>
  `,
  styles: [`
    :host {
      display: block;
      width: 100%;
      margin: 0;
      flex: 1;
    }

    .calendar-shell {
      background: #f8fbff;
      border-radius: 28px;
      padding: 1.2rem;
      color: #14213d;
      width: 100%;
      min-height: 100%;
      box-sizing: border-box;
    }

    .calendar-layout {
      display: grid;
      grid-template-columns: minmax(0, 1.9fr) minmax(18rem, 19rem);
      gap: 1.25rem;
      align-items: start;
    }

    .calendar-panel,
    .calendar-side-card {
      background: #fff;
      border: 1px solid #dbe5f0;
      border-radius: 20px;
      box-shadow: 0 18px 38px rgba(15, 23, 42, 0.05);
    }

    .calendar-panel {
      padding: 1.05rem;
      min-width: 0;
    }

    .calendar-sidebar {
      display: grid;
      gap: 1rem;
      min-width: 0;
    }

    .calendar-side-card {
      padding: 1rem;
    }

    .calendar-sidebar .calendar-side-card:last-child {
      max-height: 21rem;
      overflow: hidden;
    }

    .calendar-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1.1rem;
      margin-bottom: 1rem;
    }

    .calendar-toolbar-primary {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
      align-items: center;
    }

    .calendar-toolbar-group {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      min-width: 0;
    }

    .calendar-nav-btns {
      display: flex;
      align-items: center;
      gap: 0.35rem;
    }

    .calendar-link-btn,
    .calendar-icon-btn {
      min-height: 2.5rem;
      border-radius: 10px;
      font-size: 0.88rem;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.18s ease, border-color 0.18s ease, color 0.18s ease, box-shadow 0.18s ease;
    }

    .calendar-link-btn {
      padding: 0;
      border: 0;
      background: transparent;
      color: #2563eb;
      min-height: auto;
    }

    .calendar-icon-btn svg {
      width: 1rem;
      height: 1rem;
      stroke: currentColor;
      stroke-width: 2;
      fill: none;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    .calendar-icon-btn {
      width: 2.2rem;
      min-width: 2.2rem;
      padding: 0;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 0;
      background: transparent;
      color: #2563eb;
    }

    .calendar-link-btn:hover,
    .calendar-link-btn:focus-visible,
    .calendar-icon-btn:hover,
    .calendar-icon-btn:focus-visible {
      background: #eff6ff;
      outline: none;
    }

    .calendar-link-btn:focus-visible,
    .calendar-icon-btn:focus-visible,
    .calendar-day:focus-visible {
      box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.16);
      outline: none;
    }

    .calendar-month-label {
      justify-self: center;
      font-size: 1.1rem;
      font-weight: 700;
      color: #111827;
    }

    .calendar-grid {
      display: grid;
      grid-template-columns: repeat(7, 1fr);
      gap: 0;
      border: 1px solid #d5deea;
      border-radius: 0;
      overflow: hidden;
    }

    .calendar-day {
      aspect-ratio: auto;
      width: 100%;
      display: flex;
      align-items: flex-start;
      justify-content: flex-end;
      position: relative;
      min-height: 5rem;
      padding: 0.45rem 0.5rem;
      border-radius: 0;
      border: 0;
      border-right: 1px solid #d5deea;
      border-bottom: 1px solid #d5deea;
      background: #fff;
      color: #1f2937;
      font-size: 0.9rem;
      font-weight: 500;
      transition: background 0.18s ease, color 0.18s ease, border-color 0.18s ease, transform 0.18s ease;
    }

    .calendar-day:nth-child(7n) {
      border-right: 0;
    }

    .calendar-day-header {
      min-height: 2.25rem;
      padding: 0.5rem 0.65rem;
      justify-content: center;
      align-items: center;
      border-radius: 0;
      background: #fff;
      color: #111827;
      font-size: 0.8rem;
      font-weight: 700;
      text-align: center;
    }

    .calendar-day-other-month {
      color: #6b7280;
      background: #eef2f7;
    }

    .calendar-day-today {
      background: #eaf1ff;
      color: #1d4ed8;
      font-weight: 700;
    }

    .calendar-day-selected {
      background: #cfe0ff;
      color: #0f172a;
      box-shadow: inset 0 0 0 1px #93c5fd;
    }

    .calendar-day:not(.calendar-day-header):hover {
      background: #f8fbff;
    }

    .calendar-day-selected:hover {
      background: #c7dbff;
    }

    .calendar-day-number {
      line-height: 1;
    }

    /* Plain dot by default; grows into a numbered badge when a day has more than one event
       (see event-indicator-count), and both are tinted by how soon the day is — muted grey once
       it's passed, brand blue for today, amber inside the coming week, default blue beyond that —
       the same urgency language the Upcoming Events list uses. */
    .event-indicator {
      position: absolute;
      bottom: 0.5rem;
      left: 0.5rem;
      width: 0.4rem;
      height: 0.4rem;
      border-radius: 999px;
      background: #2563eb;
    }

    .event-indicator-count {
      width: auto;
      min-width: 1.05rem;
      height: 1.05rem;
      padding: 0 0.2rem;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      color: #fff;
      font-size: 0.62rem;
      font-weight: 800;
      line-height: 1;
    }

    .event-indicator-today {
      background: #4f46e5;
    }

    .event-indicator-soon {
      background: #d97706;
    }

    .event-indicator-past {
      background: #94a3b8;
    }

    .calendar-side-title {
      margin-bottom: 0.55rem;
      color: #14213d;
      font-size: 0.95rem;
      font-weight: 700;
    }

    .calendar-selected-date {
      margin-bottom: 1rem;
      color: #546276;
      font-size: 0.92rem;
    }

    .event-list {
      width: 100%;
      display: grid;
      gap: 0.55rem;
      list-style: none;
      padding: 0;
      margin: 0;
    }

    .calendar-sidebar .calendar-side-card:last-child .event-list {
      max-height: 14.5rem;
      overflow-y: auto;
      padding-right: 0.35rem;
    }

    .calendar-sidebar .calendar-side-card:last-child .event-list::-webkit-scrollbar {
      width: 0.45rem;
    }

    .calendar-sidebar .calendar-side-card:last-child .event-list::-webkit-scrollbar-thumb {
      background: #cbd5e1;
      border-radius: 999px;
    }

    .calendar-sidebar .calendar-side-card:last-child .event-list::-webkit-scrollbar-track {
      background: #f8fafc;
      border-radius: 999px;
    }

    /* A slim urgency-coloured left edge plus a matching soft-tint background is the main "slick"
       cue here — it reads at a glance without adding any width, which matters since this list has
       to stay compact in an 18-19rem sidebar. Same urgency palette as the calendar-grid dots
       (event-indicator-*) so the grid and this list always agree. */
    .event-item {
      display: flex;
      align-items: center;
      gap: 0.55rem;
      padding: 0.5rem 0.65rem;
      background: #f8fafc;
      border: 1px solid #ecf0f7;
      border-left: 3px solid #cbd5e1;
      border-radius: 10px;
      transition: transform 0.15s ease, box-shadow 0.15s ease, border-color 0.15s ease;
    }

    .event-item-clickable:hover {
      transform: translateY(-1px);
      box-shadow: 0 4px 12px rgba(15, 23, 42, 0.08);
    }

    .event-item-today { border-left-color: #4f46e5; background: #eef2ff; }
    .event-item-soon { border-left-color: #d97706; background: #fffbeb; }
    .event-item-past { border-left-color: #94a3b8; background: #f4f5f7; }
    .event-item-normal { border-left-color: #2563eb; background: #f8fafc; }

    .event-icon {
      flex: 0 0 auto;
      width: 1.65rem;
      height: 1.65rem;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: rgba(37, 99, 235, 0.12);
      color: #2563eb;
    }

    .event-icon-assignment {
      background: rgba(217, 119, 6, 0.14);
      color: #b45309;
    }

    .event-icon-holiday {
      background: rgba(21, 128, 61, 0.14);
      color: #15803d;
    }

    .event-icon-library {
      background: rgba(79, 70, 229, 0.14);
      color: #4338ca;
    }

    .event-icon svg {
      width: 0.85rem;
      height: 0.85rem;
      stroke: currentColor;
      stroke-width: 2;
      fill: none;
      stroke-linecap: round;
      stroke-linejoin: round;
    }

    /* Single-line, ellipsis-truncated — the full title/course still reaches the student via the
       native title-attribute tooltip on the row (see eventTooltip()), so a long name can't grow a
       card past this compact height. */
    .event-title,
    .event-course {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 100%;
    }

    .event-title {
      color: #14213d;
      font-weight: 700;
      font-size: 0.86rem;
    }

    .event-course {
      color: #64748b;
      font-size: 0.74rem;
    }

    .event-copy {
      display: flex;
      flex-direction: column;
      gap: 0.1rem;
      min-width: 0;
      flex: 1 1 auto;
    }

    .event-due-badge {
      flex: 0 0 auto;
      align-self: center;
      padding: 0.22rem 0.55rem;
      border-radius: 999px;
      background: #eff6ff;
      color: #1d4ed8;
      font-size: 0.68rem;
      font-weight: 700;
      white-space: nowrap;
    }

    .event-due-badge-today {
      background: #e0e7ff;
      color: #4338ca;
    }

    .event-due-badge-soon {
      background: #fef3c7;
      color: #b45309;
    }

    .event-due-badge-overdue {
      background: #fee2e2;
      color: #b91c1c;
    }

    .event-title-link {
      align-self: flex-start;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      padding: 0;
      border: 0;
      background: transparent;
      color: #3730a3;
      font-size: 0.86rem;
      font-weight: 700;
      text-align: left;
      cursor: pointer;
      text-decoration: underline;
      text-underline-offset: 0.16em;
    }

    .event-title-link:hover,
    .event-title-link:focus-visible {
      color: #4f46e5;
    }

    .calendar-empty-copy {
      margin: 0;
      color: #7b8798;
      font-size: 0.88rem;
    }

    @media (max-width: 980px) {
      .calendar-layout {
        grid-template-columns: 1fr;
      }

      .calendar-toolbar-primary {
        grid-template-columns: 1fr;
        justify-items: stretch;
      }

      .calendar-month-label {
        justify-self: flex-start;
      }
    }

    @media (max-width: 720px) {
      .calendar-shell {
        padding: 1rem;
        border-radius: 22px;
      }

      .calendar-toolbar {
        flex-direction: column;
        align-items: stretch;
      }

      .calendar-panel,
      .calendar-side-card {
        padding: 1rem;
        border-radius: 20px;
      }

      .calendar-day {
        min-height: 3.6rem;
        font-size: 0.92rem;
      }

      .event-item {
        flex-wrap: wrap;
      }
    }
  `],
})
export class StudentCalendarComponent {
  readonly studentData = inject(StudentDataService);
  readonly events = this.studentData.calendarEvents;

  readonly weekDays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  readonly monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  // Only for seeding the initial view (this month, today selected) when the component is first
  // constructed — "now" at that moment is exactly what's wanted there. Everywhere else that needs
  // the actual current date (isToday, goToToday, daysUntil, upcomingEvents) calls now() instead,
  // since this component can stay mounted for a while and a date captured once at construction
  // would otherwise silently go stale if a student leaves the tab open across midnight.
  readonly today = new Date();
  readonly currentMonth = signal(this.today.getMonth());
  readonly currentYear = signal(this.today.getFullYear());
  readonly selectedDay = signal(new Date(this.today));
  readonly calendarDays = signal<CalendarDay[]>([]);
  readonly visibleMonthLabel = computed(
    () => `${this.monthNames[this.currentMonth()]} ${this.currentYear()}`
  );
  readonly selectedDayEvents = computed(() =>
    this.events().filter((event) => this.isSameDay(event.date, this.selectedDay()))
  );
  readonly upcomingEvents = computed(() =>
    [...this.events()]
      .filter((event) => event.date >= this.stripTime(this.now()))
      .sort((left, right) => left.date.getTime() - right.date.getTime())
      .slice(0, 5)
  );

  constructor() {
    this.generateCalendar();
  }

  generateCalendar() {
    const days: CalendarDay[] = [];
    const firstDayOfMonth = new Date(this.currentYear(), this.currentMonth(), 1);
    const lastDayOfMonth = new Date(this.currentYear(), this.currentMonth() + 1, 0);
    const startDay = firstDayOfMonth.getDay();
    const previousMonthLastDay = new Date(this.currentYear(), this.currentMonth(), 0);

    for (let index = 0; index < startDay; index += 1) {
      days.push({
        date: new Date(
          this.currentYear(),
          this.currentMonth() - 1,
          previousMonthLastDay.getDate() - startDay + index + 1,
        ),
        inCurrentMonth: false,
      });
    }

    for (let dayNumber = 1; dayNumber <= lastDayOfMonth.getDate(); dayNumber += 1) {
      days.push({
        date: new Date(this.currentYear(), this.currentMonth(), dayNumber),
        inCurrentMonth: true,
      });
    }

    let nextMonthDay = 1;
    while (days.length % 7 !== 0) {
      days.push({
        date: new Date(this.currentYear(), this.currentMonth() + 1, nextMonthDay),
        inCurrentMonth: false,
      });
      nextMonthDay += 1;
    }

    this.calendarDays.set(days);
  }

  prevMonth() {
    if (this.currentMonth() === 0) {
      this.currentMonth.set(11);
      this.currentYear.update((year) => year - 1);
    } else {
      this.currentMonth.update((month) => month - 1);
    }

    this.generateCalendar();
  }

  nextMonth() {
    if (this.currentMonth() === 11) {
      this.currentMonth.set(0);
      this.currentYear.update((year) => year + 1);
    } else {
      this.currentMonth.update((month) => month + 1);
    }

    this.generateCalendar();
  }

  goToToday() {
    const now = this.now();
    this.currentMonth.set(now.getMonth());
    this.currentYear.set(now.getFullYear());
    this.selectedDay.set(now);
    this.generateCalendar();
  }

  isToday(day: CalendarDay) {
    return !!day.date && day.inCurrentMonth && this.isSameDay(day.date, this.now());
  }

  isSelected(day: CalendarDay) {
    return !!day.date && day.inCurrentMonth && this.isSameDay(day.date, this.selectedDay());
  }

  selectDay(day: CalendarDay) {
    if (!day.inCurrentMonth) {
      this.currentMonth.set(day.date.getMonth());
      this.currentYear.set(day.date.getFullYear());
      this.generateCalendar();
    }

    this.selectedDay.set(new Date(day.date));
  }

  // Drives the calendar-grid dot/badge for a day: how many events land on it, and how urgent the
  // day is relative to today, so the grid itself gives the same at-a-glance signal as the
  // Upcoming Events list rather than just a plain "something's here" dot.
  dayEventInfo(date: Date): { count: number; urgency: 'past' | 'today' | 'soon' | 'normal' } | null {
    const count = this.events().filter((event) => this.isSameDay(event.date, date)).length;
    if (!count) {
      return null;
    }

    return { count, urgency: this.urgencyForDaysUntil(this.daysUntil(date)) };
  }

  eventUrgency(event: StudentCalendarEvent): 'past' | 'today' | 'soon' | 'normal' {
    return this.urgencyForDaysUntil(this.daysUntil(event.date));
  }

  // Just the calendar date the card is due — no "Due in N days"/"Overdue by N days" phrasing, the
  // badge's colour (see eventUrgency/event-due-badge-*) already carries the urgency signal.
  dueLabel(event: StudentCalendarEvent): string {
    return this.formatShortDate(event.date);
  }

  openEvent(event: StudentCalendarEvent) {
    this.studentData.openCalendarEvent(event);
  }

  // The card itself only shows a single-line, ellipsis-truncated title/course so a long name
  // can't push a row (or the whole compact sidebar list) taller — this is where the untruncated
  // text actually lives, surfaced as a native tooltip on hover/focus instead.
  eventTooltip(event: StudentCalendarEvent): string {
    if (event.kind === 'assignment' && event.courseName) {
      return `${event.title} — ${event.courseName}`;
    }
    if (event.kind === 'library' && event.description) {
      return `${event.title} — ${event.description}`;
    }
    return event.title;
  }

  private urgencyForDaysUntil(days: number): 'past' | 'today' | 'soon' | 'normal' {
    if (days < 0) {
      return 'past';
    }

    if (days === 0) {
      return 'today';
    }

    return days <= 7 ? 'soon' : 'normal';
  }

  private daysUntil(date: Date): number {
    const diff = this.stripTime(date).getTime() - this.stripTime(this.now()).getTime();
    return Math.round(diff / 86_400_000);
  }

  private now(): Date {
    return new Date();
  }

  private formatShortDate(date: Date): string {
    return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  }

  private isSameDay(left: Date, right: Date) {
    return left.getDate() === right.getDate()
      && left.getMonth() === right.getMonth()
      && left.getFullYear() === right.getFullYear();
  }

  private stripTime(date: Date) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate());
  }
}
