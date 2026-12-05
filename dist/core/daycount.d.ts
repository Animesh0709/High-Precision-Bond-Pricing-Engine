import { type DateInput } from './calendar.js';
import { Decimal } from './decimal.js';
export type DayCountConvention = '30/360' | '30E/360' | 'ACT/360' | 'ACT/365F' | 'ACT/ACT_ISDA';
export declare const DAY_COUNT_CONVENTIONS: readonly DayCountConvention[];
/**
 * Computes the exact day-count year fraction between `start` and `end`
 * using 50-digit Decimal arithmetic.
 *
 * Returns 0 when start === end, and is antisymmetric (negates when start > end).
 */
export declare function yearFraction(start: DateInput, end: DateInput, convention: DayCountConvention): Decimal;
/**
 * Returns the day-count numerator in days as a Decimal (where applicable, or actual days
 * for ACT/* conventions).
 */
export declare function dayCount(start: DateInput, end: DateInput, convention: DayCountConvention): Decimal;
//# sourceMappingURL=daycount.d.ts.map