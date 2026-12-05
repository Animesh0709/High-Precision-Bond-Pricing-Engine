import {
  type DateInput,
  daysInYear,
  diffDaysUtc,
  formatUtcDate,
  isLastDayOfFebruary,
  parseUtcDate,
} from './calendar.js';
import { Decimal, ZERO, toDecimal } from './decimal.js';

export type DayCountConvention =
  | '30/360'
  | '30E/360'
  | 'ACT/360'
  | 'ACT/365F'
  | 'ACT/ACT_ISDA';

export const DAY_COUNT_CONVENTIONS: readonly DayCountConvention[] = [
  '30/360',
  '30E/360',
  'ACT/360',
  'ACT/365F',
  'ACT/ACT_ISDA',
] as const;

const D_30 = toDecimal(30);
const D_360 = toDecimal(360);
const D_365 = toDecimal(365);

/**
 * Computes the exact day count numerator for 30/360-family conventions as a Decimal.
 */
function thirty360Days(
  start: DateInput,
  end: DateInput,
  variant: 'US_NASD' | 'EUROBOND'
): Decimal {
  const s = parseUtcDate(start);
  const e = parseUtcDate(end);

  let d1 = s.day;
  const m1 = s.month;
  const y1 = s.year;

  let d2 = e.day;
  const m2 = e.month;
  const y2 = e.year;

  if (variant === 'US_NASD') {
    // US NASD 30/360 (Bond Basis with February EOM rules):
    // 1. If both start and end are the last day of February, set D2 = 30.
    // 2. If start is the last day of February, set D1 = 30.
    // 3. If D2 is 31 and D1 is 30 or 31, set D2 = 30.
    // 4. If D1 is 31, set D1 = 30.
    const sLastFeb = isLastDayOfFebruary(s);
    const eLastFeb = isLastDayOfFebruary(e);

    if (sLastFeb && eLastFeb) {
      d2 = 30;
    }
    if (sLastFeb) {
      d1 = 30;
    }
    if (d2 === 31 && (d1 === 30 || d1 === 31)) {
      d2 = 30;
    }
    if (d1 === 31) {
      d1 = 30;
    }
  } else {
    // 30E/360 (Eurobond Basis):
    // 1. If D1 is 31, set D1 = 30.
    // 2. If D2 is 31, set D2 = 30.
    if (d1 === 31) {
      d1 = 30;
    }
    if (d2 === 31) {
      d2 = 30;
    }
  }

  const yearDiff = toDecimal(y2).sub(toDecimal(y1));
  const monthDiff = toDecimal(m2).sub(toDecimal(m1));
  const dayDiff = toDecimal(d2).sub(toDecimal(d1));

  return D_360.mul(yearDiff).add(D_30.mul(monthDiff)).add(dayDiff);
}

/**
 * Computes ACT/ACT (ISDA) year fraction by splitting day counts across
 * leap years (/366) and non-leap years (/365).
 */
function actActIsdaFraction(start: DateInput, end: DateInput): Decimal {
  const s = parseUtcDate(start);
  const e = parseUtcDate(end);

  if (s.year === e.year) {
    const days = toDecimal(diffDaysUtc(s, e));
    return days.div(toDecimal(daysInYear(s.year)));
  }

  let total = ZERO;

  // Remaining days in start year: [start, (y1 + 1)-01-01)
  const firstBoundary = formatUtcDate({ year: s.year + 1, month: 1, day: 1 });
  const daysInStartYear = toDecimal(diffDaysUtc(s, firstBoundary));
  total = total.add(daysInStartYear.div(toDecimal(daysInYear(s.year))));

  // Full intermediate calendar years each contribute exactly 1
  const fullYearsCount = e.year - s.year - 1;
  if (fullYearsCount > 0) {
    total = total.add(toDecimal(fullYearsCount));
  }

  // Elapsed days in end year: [y2-01-01, end)
  const lastBoundary = formatUtcDate({ year: e.year, month: 1, day: 1 });
  const daysInEndYear = toDecimal(diffDaysUtc(lastBoundary, e));
  total = total.add(daysInEndYear.div(toDecimal(daysInYear(e.year))));

  return total;
}

/**
 * Computes the exact day-count year fraction between `start` and `end`
 * using 50-digit Decimal arithmetic.
 *
 * Returns 0 when start === end, and is antisymmetric (negates when start > end).
 */
export function yearFraction(
  start: DateInput,
  end: DateInput,
  convention: DayCountConvention
): Decimal {
  const rawDays = diffDaysUtc(start, end);
  if (rawDays === 0) {
    return ZERO;
  }
  if (rawDays < 0) {
    return yearFraction(end, start, convention).neg();
  }

  switch (convention) {
    case '30/360':
      return thirty360Days(start, end, 'US_NASD').div(D_360);
    case '30E/360':
      return thirty360Days(start, end, 'EUROBOND').div(D_360);
    case 'ACT/360':
      return toDecimal(rawDays).div(D_360);
    case 'ACT/365F':
      return toDecimal(rawDays).div(D_365);
    case 'ACT/ACT_ISDA':
      return actActIsdaFraction(start, end);
  }
}

/**
 * Returns the day-count numerator in days as a Decimal (where applicable, or actual days
 * for ACT/* conventions).
 */
export function dayCount(
  start: DateInput,
  end: DateInput,
  convention: DayCountConvention
): Decimal {
  const rawDays = diffDaysUtc(start, end);
  if (rawDays === 0) {
    return ZERO;
  }
  if (rawDays < 0) {
    return dayCount(end, start, convention).neg();
  }

  switch (convention) {
    case '30/360':
      return thirty360Days(start, end, 'US_NASD');
    case '30E/360':
      return thirty360Days(start, end, 'EUROBOND');
    case 'ACT/360':
    case 'ACT/365F':
    case 'ACT/ACT_ISDA':
      return toDecimal(rawDays);
  }
}
