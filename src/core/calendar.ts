/**
 * Pure UTC date handling and business day roll conventions.
 * Never uses local timezone Date getters or setters.
 */

export type RollConvention =
  | 'UNADJUSTED'
  | 'FOLLOWING'
  | 'MODIFIED_FOLLOWING'
  | 'PRECEDING';

export const ROLL_CONVENTIONS: readonly RollConvention[] = [
  'UNADJUSTED',
  'FOLLOWING',
  'MODIFIED_FOLLOWING',
  'PRECEDING',
] as const;

export interface UtcDateParts {
  readonly year: number;
  readonly month: number; // 1..12
  readonly day: number; // 1..31
}

export type DateInput = string | number | UtcDateParts;
export type HolidaySet = ReadonlySet<string>;

const MS_PER_DAY = 86_400_000;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MAX_ROLL_STEPS = 3660;

/**
 * Sample Indian NSE / RBI fixed-income market holidays (YYYY-MM-DD, UTC).
 * Includes major national and exchange/money-market holidays for 2024–2026.
 */
export const INDIAN_NSE_RBI_HOLIDAYS: HolidaySet = new Set<string>([
  // 2024
  '2024-01-26', // Republic Day
  '2024-03-08', // Mahashivratri
  '2024-03-25', // Holi
  '2024-03-29', // Good Friday
  '2024-04-01', // Annual Closing of Banks (RBI)
  '2024-04-11', // Id-ul-Fitr (Ramzan Id)
  '2024-04-17', // Ram Navami
  '2024-05-01', // Maharashtra Day
  '2024-06-17', // Bakri Id
  '2024-07-17', // Muharram
  '2024-08-15', // Independence Day
  '2024-10-02', // Mahatma Gandhi Jayanti
  '2024-11-01', // Diwali Laxmi Pujan
  '2024-11-15', // Guru Nanak Jayanti
  '2024-12-25', // Christmas
  // 2025
  '2025-01-26', // Republic Day
  '2025-02-26', // Mahashivratri
  '2025-03-14', // Holi
  '2025-03-31', // Id-ul-Fitr
  '2025-04-01', // Annual Closing of Banks (RBI)
  '2025-04-10', // Mahavir Jayanti
  '2025-04-14', // Dr. Babasaheb Ambedkar Jayanti
  '2025-04-18', // Good Friday
  '2025-05-01', // Maharashtra Day
  '2025-08-15', // Independence Day
  '2025-08-27', // Ganesh Chaturthi
  '2025-10-02', // Mahatma Gandhi Jayanti / Dussehra
  '2025-10-21', // Diwali Laxmi Pujan
  '2025-10-22', // Diwali Balipratipada
  '2025-11-05', // Guru Nanak Jayanti
  '2025-12-25', // Christmas
  // 2026
  '2026-01-26', // Republic Day
  '2026-03-03', // Holi
  '2026-03-26', // Ram Navami
  '2026-04-01', // Annual Closing of Banks (RBI)
  '2026-04-03', // Good Friday
  '2026-04-14', // Dr. Babasaheb Ambedkar Jayanti
  '2026-05-01', // Maharashtra Day
  '2026-08-15', // Independence Day
  '2026-10-02', // Mahatma Gandhi Jayanti
  '2026-11-08', // Diwali Laxmi Pujan
  '2026-11-24', // Guru Nanak Jayanti
  '2026-12-25', // Christmas
]);

export function isLeapYear(year: number): boolean {
  if (!Number.isInteger(year)) {
    throw new RangeError(`Year must be an integer, received: ${year}`);
  }
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function daysInMonth(year: number, month: number): number {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`Month must be an integer in 1..12, received: ${month}`);
  }
  switch (month) {
    case 2:
      return isLeapYear(year) ? 29 : 28;
    case 4:
    case 6:
    case 9:
    case 11:
      return 30;
    default:
      return 31;
  }
}

export function daysInYear(year: number): number {
  return isLeapYear(year) ? 366 : 365;
}

export function isLastDayOfFebruary(parts: UtcDateParts): boolean {
  return parts.month === 2 && parts.day === daysInMonth(parts.year, 2);
}

/**
 * Parses a YYYY-MM-DD string, UTC timestamp (ms), or UtcDateParts into validated UTC date parts.
 */
export function parseUtcDate(input: DateInput): UtcDateParts {
  if (typeof input === 'string') {
    const match = ISO_DATE_RE.exec(input);
    if (!match) {
      throw new RangeError(`Invalid YYYY-MM-DD UTC date string: "${input}"`);
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    validateDateParts(year, month, day);
    return { year, month, day };
  }

  if (typeof input === 'number') {
    if (!Number.isFinite(input)) {
      throw new RangeError(`Invalid UTC timestamp: ${input}`);
    }
    const d = new Date(input);
    const year = d.getUTCFullYear();
    const month = d.getUTCMonth() + 1;
    const day = d.getUTCDate();
    validateDateParts(year, month, day);
    return { year, month, day };
  }

  validateDateParts(input.year, input.month, input.day);
  return { year: input.year, month: input.month, day: input.day };
}

function validateDateParts(year: number, month: number, day: number): void {
  if (!Number.isInteger(year) || year < 1 || year > 9999) {
    throw new RangeError(`Year out of supported range 1..9999: ${year}`);
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new RangeError(`Invalid month: ${month}`);
  }
  const maxDay = daysInMonth(year, month);
  if (!Number.isInteger(day) || day < 1 || day > maxDay) {
    throw new RangeError(
      `Invalid day ${day} for ${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`
    );
  }
}

export function formatUtcDate(parts: UtcDateParts): string {
  validateDateParts(parts.year, parts.month, parts.day);
  const y = String(parts.year).padStart(4, '0');
  const m = String(parts.month).padStart(2, '0');
  const d = String(parts.day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function toIsoDateString(input: DateInput): string {
  return formatUtcDate(parseUtcDate(input));
}

/**
 * Returns the UTC midnight timestamp in milliseconds for the given date.
 */
export function toUtcTimestamp(input: DateInput): number {
  const { year, month, day } = parseUtcDate(input);
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}

/**
 * Creates a normalized HolidaySet from an iterable of date inputs.
 */
export function createHolidaySet(dates: Iterable<DateInput>): HolidaySet {
  const set = new Set<string>();
  for (const date of dates) {
    set.add(toIsoDateString(date));
  }
  return set;
}

/**
 * Returns UTC day of week: 0 = Sunday, 1 = Monday, ..., 6 = Saturday.
 */
export function dayOfWeekUtc(input: DateInput): number {
  const ts = toUtcTimestamp(input);
  return new Date(ts).getUTCDay();
}

export function isWeekend(input: DateInput): boolean {
  const dow = dayOfWeekUtc(input);
  return dow === 0 || dow === 6;
}

export function isHoliday(input: DateInput, holidays?: HolidaySet): boolean {
  if (!holidays || holidays.size === 0) {
    return false;
  }
  return holidays.has(toIsoDateString(input));
}

export function isBusinessDay(input: DateInput, holidays?: HolidaySet): boolean {
  return !isWeekend(input) && !isHoliday(input, holidays);
}

/**
 * Adds an integer number of UTC calendar days and returns a YYYY-MM-DD string.
 */
export function addDaysUtc(input: DateInput, days: number): string {
  if (!Number.isInteger(days)) {
    throw new RangeError(`Days offset must be an integer, received: ${days}`);
  }
  const ts = toUtcTimestamp(input);
  return toIsoDateString(ts + days * MS_PER_DAY);
}

/**
 * Exact integer calendar day difference (end - start) in UTC.
 */
export function diffDaysUtc(start: DateInput, end: DateInput): number {
  const startTs = toUtcTimestamp(start);
  const endTs = toUtcTimestamp(end);
  return (endTs - startTs) / MS_PER_DAY;
}

export function compareUtcDates(a: DateInput, b: DateInput): -1 | 0 | 1 {
  const tsA = toUtcTimestamp(a);
  const tsB = toUtcTimestamp(b);
  if (tsA < tsB) return -1;
  if (tsA > tsB) return 1;
  return 0;
}

function stepToBusinessDay(
  startIso: string,
  direction: 1 | -1,
  holidays?: HolidaySet
): string {
  let current = startIso;
  for (let steps = 0; steps < MAX_ROLL_STEPS; steps++) {
    if (isBusinessDay(current, holidays)) {
      return current;
    }
    current = addDaysUtc(current, direction);
  }
  throw new Error(
    `Could not find a business day within ${MAX_ROLL_STEPS} days from ${startIso}`
  );
}

/**
 * Adjusts a UTC date according to the specified business day roll convention.
 */
export function adjustDate(
  input: DateInput,
  convention: RollConvention,
  holidays?: HolidaySet
): string {
  const parts = parseUtcDate(input);
  const iso = formatUtcDate(parts);

  switch (convention) {
    case 'UNADJUSTED':
      return iso;
    case 'FOLLOWING':
      return stepToBusinessDay(iso, 1, holidays);
    case 'PRECEDING':
      return stepToBusinessDay(iso, -1, holidays);
    case 'MODIFIED_FOLLOWING': {
      const forward = stepToBusinessDay(iso, 1, holidays);
      const forwardParts = parseUtcDate(forward);
      if (
        forwardParts.year !== parts.year ||
        forwardParts.month !== parts.month
      ) {
        return stepToBusinessDay(iso, -1, holidays);
      }
      return forward;
    }
  }
}
