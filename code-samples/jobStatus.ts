import type { Job, JobStatus } from '../types';

type StatusInputs = Pick<Job, 'completed_at'>;

/**
 * Single source of truth for a job's workflow status — planned until marked
 * done, completed once it is. No mandatory "start" step. Report completion
 * (report_completed_at) and payment (payment_completed) are tracked
 * independently of this status — see JobPrimaryAction/FindingsEditor/
 * JobStatusRow — and never factor into it. Used everywhere a job's status
 * is shown or a status-dependent decision is made (calendar, job page,
 * dashboard).
 */
export function calculateJobStatus(job: StatusInputs): JobStatus {
  return job.completed_at ? 'completed' : 'planned';
}

type AttentionInputs = StatusInputs & Pick<Job,
  'report_completed_at' | 'payment_completed' | 'invoice_issued' | 'payment_required' | 'invoice_required' | 'report_required'
>;

/**
 * The "דורש טיפול" predicate: a completed job whose report hasn't been
 * filled in yet, or whose payment/invoice is still outstanding — but only
 * for whichever of those three a job was actually marked as needing in the
 * first place (report_required/payment_required/invoice_required, set at
 * creation, defaulting to true). A job that never needed a report/invoice
 * (e.g. warranty work) doesn't perpetually show up here just because
 * report_completed_at/invoice_issued is unset — that just means "not
 * applicable", not "still owed".
 */
export function needsAttention(job: AttentionInputs): boolean {
  return calculateJobStatus(job) === 'completed' && (
    (job.report_required && !job.report_completed_at) ||
    (job.payment_required && !job.payment_completed) ||
    (job.invoice_required && !job.invoice_issued)
  );
}

/** Postgres TIME columns round-trip as "HH:mm:ss" — trim to "HH:mm" for
 * display anywhere an appointment time is shown. undefined stays undefined. */
export function formatAppointmentTime(time?: string | null): string | undefined {
  return time ? time.slice(0, 5) : undefined;
}

/** A parsed "" or "HH:mm" time value (see lib/timeInput.ts's parseTypedTime)
 * is never valid input for the appointment_time TIME column as-is —
 * Postgres rejects "" with `invalid input syntax for type time: ""`.
 * Normalize before every write: "" (no time picked) becomes null, a picked
 * "HH:mm" becomes "HH:mm:ss" to match the format the column round-trips as. */
export function normalizeAppointmentTime(value: string): string | null {
  return value ? `${value}:00` : null;
}

type ScheduleInputs = Pick<Job, 'job_date' | 'appointment_time'>;

/**
 * Chronological comparator (ascending: earliest first) — job_date first,
 * then appointment_time within the same date, with an untimed appointment
 * sorting after every timed one that same day. The single source of truth
 * for "put these jobs in order" anywhere a list spans more than one day or
 * more than one job per day (calendar/week views, customer history,
 * attention lists, monthly summary) — every one of those used to sort by
 * job_date alone, or duplicate this exact comparator ad hoc, which is what
 * let same-day jobs render in an arbitrary (query) order instead of by
 * time. For a most-recent-first list, sort with the arguments swapped:
 * `list.sort((a, b) => compareJobsByDateTime(b, a))`.
 */
export function compareJobsByDateTime(a: ScheduleInputs, b: ScheduleInputs): number {
  return `${a.job_date}T${a.appointment_time || '23:59:59'}`.localeCompare(
    `${b.job_date}T${b.appointment_time || '23:59:59'}`
  );
}

/**
 * The moment a planned job was due to start. Without a specific appointment
 * time, the whole scheduled day counts as on-time — overdue only kicks in
 * the day after.
 */
export function getScheduledDateTime(job: ScheduleInputs): Date {
  if (job.appointment_time) {
    return new Date(`${job.job_date}T${job.appointment_time}`);
  }
  const endOfDay = new Date(`${job.job_date}T00:00:00`);
  endOfDay.setDate(endOfDay.getDate() + 1);
  return endOfDay;
}

/**
 * "Overdue" is a derived visual state, not a stored status: a planned job
 * whose scheduled time has already passed without work having started.
 */
export function isJobOverdue(job: StatusInputs & ScheduleInputs): boolean {
  if (calculateJobStatus(job) !== 'planned') return false;
  return getScheduledDateTime(job).getTime() < Date.now();
}

type TodayJob = Job & StatusInputs & ScheduleInputs;

/**
 * The single operationally-relevant job for the Home dashboard's Current/Next
 * card: the earliest overdue planned job, then the earliest upcoming planned
 * job today. Completed jobs are surfaced via "דורש טיפול" instead, not this card.
 */
export function getCurrentOrNextJob<T extends TodayJob>(jobs: T[], now: Date = new Date()): T | null {
  const byScheduledTime = (a: T, b: T) => getScheduledDateTime(a).getTime() - getScheduledDateTime(b).getTime();

  const overdue = jobs
    .filter(job => isJobOverdue(job))
    .sort(byScheduledTime)[0];
  if (overdue) return overdue;

  const upcoming = jobs
    .filter(job => calculateJobStatus(job) === 'planned' && getScheduledDateTime(job).getTime() >= now.getTime())
    .sort(byScheduledTime)[0];
  return upcoming ?? null;
}

/**
 * Today's job list ordering for the Home dashboard: overdue jobs surface
 * first, then planned jobs, then completed jobs sink to the bottom — more
 * useful in the field than a strict chronological list once some of today's
 * jobs are already done. Within each group, earliest appointment first.
 */
export function sortJobsForToday<T extends TodayJob>(jobs: T[]): T[] {
  const rank = (job: T): number => {
    if (isJobOverdue(job)) return 0;
    return calculateJobStatus(job) === 'planned' ? 1 : 2;
  };

  return [...jobs].sort((a, b) => {
    const rankDiff = rank(a) - rank(b);
    if (rankDiff !== 0) return rankDiff;
    return getScheduledDateTime(a).getTime() - getScheduledDateTime(b).getTime();
  });
}
