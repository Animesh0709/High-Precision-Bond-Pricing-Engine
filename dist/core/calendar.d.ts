/**
 * Pure UTC date handling and business day roll conventions.
 * Never uses local timezone Date getters or setters.
 */
export type RollConvention = 'UNADJUSTED' | 'FOLLOWING' | 'MODIFIED_FOLLOWING' | 'PRECEDING';
export declare const ROLL_CONVENTIONS: readonly RollConvention[];
export interface UtcDateParts {
    readonly year: number;
    readonly month: number;
    readonly day: number;
}
export type DateInput = string | number | UtcDateParts;
export type HolidaySet = ReadonlySet<string>;
/**
 * Sample Indian NSE / RBI fixed-income market holidays (YYYY-MM-DD, UTC).
 * Includes major national and exchange/money-market holidays for 2024–2026.
 */
export declare const INDIAN_NSE_RBI_HOLIDAYS: HolidaySet;
export declare function isLeapYear(year: number): boolean;
export declare function daysInMonth(year: number, month: number): number;
export declare function daysInYear(year: number): number;
export declare function isLastDayOfFebruary(parts: UtcDateParts): boolean;
/**
 * Parses a YYYY-MM-DD string, UTC timestamp (ms), or UtcDateParts into validated UTC date parts.
 */
export declare function parseUtcDate(input: DateInput): UtcDateParts;
export declare function formatUtcDate(parts: UtcDateParts): string;
export declare function toIsoDateString(input: DateInput): string;
/**
 * Returns the UTC midnight timestamp in milliseconds for the given date.
 */
export declare function toUtcTimestamp(input: DateInput): number;
/**
 * Creates a normalized HolidaySet from an iterable of date inputs.
 */
export declare function createHolidaySet(dates: Iterable<DateInput>): HolidaySet;
/**
 * Returns UTC day of week: 0 = Sunday, 1 = Monday, ..., 6 = Saturday.
 */
export declare function dayOfWeekUtc(input: DateInput): number;
export declare function isWeekend(input: DateInput): boolean;
export declare function isHoliday(input: DateInput, holidays?: HolidaySet): boolean;
export declare function isBusinessDay(input: DateInput, holidays?: HolidaySet): boolean;
/**
 * Adds an integer number of UTC calendar days and returns a YYYY-MM-DD string.
 */
export declare function addDaysUtc(input: DateInput, days: number): string;
/**
 * Exact integer calendar day difference (end - start) in UTC.
 */
export declare function diffDaysUtc(start: DateInput, end: DateInput): number;
export declare function compareUtcDates(a: DateInput, b: DateInput): -1 | 0 | 1;
/**
 * Adjusts a UTC date according to the specified business day roll convention.
 */
export declare function adjustDate(input: DateInput, convention: RollConvention, holidays?: HolidaySet): string;
//# sourceMappingURL=calendar.d.ts.map