import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  Decimal,
  ONE,
  ZERO,
  exp,
  ln,
  pow,
  toDecimal,
} from '../../src/core/decimal.js';
import {
  INDIAN_NSE_RBI_HOLIDAYS,
  addDaysUtc,
  adjustDate,
  compareUtcDates,
  createHolidaySet,
  dayOfWeekUtc,
  daysInMonth,
  daysInYear,
  diffDaysUtc,
  isBusinessDay,
  isHoliday,
  isLeapYear,
  isWeekend,
  parseUtcDate,
  toIsoDateString,
  toUtcTimestamp,
} from '../../src/core/calendar.js';
import {
  DAY_COUNT_CONVENTIONS,
  dayCount,
  yearFraction,
} from '../../src/core/daycount.js';

describe('core/decimal', () => {
  it('configures 50-digit precision and ROUND_HALF_EVEN', () => {
    expect(Decimal.precision).toBe(50);
    expect(Decimal.rounding).toBe(Decimal.ROUND_HALF_EVEN);

    // Exact decimal arithmetic avoids IEEE-754 binary float drift
    expect(toDecimal('0.1').add(toDecimal('0.2')).eq(toDecimal('0.3'))).toBe(true);

    // Banker's rounding (half-to-even)
    expect(toDecimal('2.5').toFixed(0)).toBe('2');
    expect(toDecimal('3.5').toFixed(0)).toBe('4');
    expect(toDecimal('-2.5').toFixed(0)).toBe('-2');
    expect(toDecimal('-3.5').toFixed(0)).toBe('-4');

    // 50 significant digits preserved
    const oneThird = ONE.div(toDecimal(3));
    expect(oneThird.toSignificantDigits(50).toString()).toBe(
      '0.' + '3'.repeat(50)
    );
  });

  it('supports pow, exp, ln and rejects invalid inputs', () => {
    expect(pow('2', '10').toString()).toBe('1024');
    expect(exp(0).eq(ONE)).toBe(true);
    expect(ln(1).eq(ZERO)).toBe(true);
    expect(ln(exp('1.25')).sub(toDecimal('1.25')).abs().lt('1e-48')).toBe(true);

    expect(() => toDecimal(Number.NaN)).toThrow(RangeError);
    expect(() => toDecimal(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => ln(0)).toThrow(RangeError);
    expect(() => ln('-5')).toThrow(RangeError);
  });
});

describe('core/calendar (pure UTC & business day roll conventions)', () => {
  it('parses YYYY-MM-DD and UTC timestamps strictly in UTC', () => {
    expect(parseUtcDate('2024-02-29')).toEqual({
      year: 2024,
      month: 2,
      day: 29,
    });

    // Late UTC timestamp on Feb 29 2024 stays 2024-02-29 regardless of host timezone
    const lateUtc = Date.UTC(2024, 1, 29, 23, 59, 59, 999);
    expect(toIsoDateString(lateUtc)).toBe('2024-02-29');

    const earlyUtc = Date.UTC(2024, 2, 1, 0, 0, 0, 1);
    expect(toIsoDateString(earlyUtc)).toBe('2024-03-01');

    expect(toUtcTimestamp('2024-03-01')).toBe(Date.UTC(2024, 2, 1, 0, 0, 0, 0));
  });

  it('validates leap years and invalid calendar dates', () => {
    expect(isLeapYear(2024)).toBe(true);
    expect(isLeapYear(2000)).toBe(true);
    expect(isLeapYear(1900)).toBe(false);
    expect(isLeapYear(2100)).toBe(false);
    expect(isLeapYear(2023)).toBe(false);

    expect(daysInMonth(2024, 2)).toBe(29);
    expect(daysInMonth(2023, 2)).toBe(28);
    expect(daysInYear(2024)).toBe(366);
    expect(daysInYear(2023)).toBe(365);

    expect(() => parseUtcDate('2023-02-29')).toThrow(RangeError);
    expect(() => parseUtcDate('2024-04-31')).toThrow(RangeError);
    expect(() => parseUtcDate('2024-13-01')).toThrow(RangeError);
    expect(() => parseUtcDate('2024/01/01')).toThrow(RangeError);
  });

  it('handles UTC day arithmetic, weekends, and Indian NSE/RBI holidays', () => {
    // 2024-02-28 -> +1 -> 2024-02-29 -> +1 -> 2024-03-01
    expect(addDaysUtc('2024-02-28', 1)).toBe('2024-02-29');
    expect(addDaysUtc('2024-02-28', 2)).toBe('2024-03-01');
    expect(diffDaysUtc('2024-02-28', '2024-03-01')).toBe(2);
    expect(diffDaysUtc('2023-02-28', '2023-03-01')).toBe(1);
    expect(compareUtcDates('2024-02-29', '2024-03-01')).toBe(-1);

    // 2024-03-30 is Saturday, 2024-03-31 is Sunday
    expect(dayOfWeekUtc('2024-03-30')).toBe(6);
    expect(isWeekend('2024-03-30')).toBe(true);
    expect(isWeekend('2024-03-31')).toBe(true);
    expect(isWeekend('2024-04-01')).toBe(false);

    // Indian NSE/RBI holidays: 2024-03-29 Good Friday, 2024-04-01 RBI Bank Closing
    expect(isHoliday('2024-03-29', INDIAN_NSE_RBI_HOLIDAYS)).toBe(true);
    expect(isHoliday('2024-04-01', INDIAN_NSE_RBI_HOLIDAYS)).toBe(true);
    expect(isBusinessDay('2024-03-29', INDIAN_NSE_RBI_HOLIDAYS)).toBe(false);
    expect(isBusinessDay('2024-04-01', INDIAN_NSE_RBI_HOLIDAYS)).toBe(false);
    expect(isBusinessDay('2024-04-02', INDIAN_NSE_RBI_HOLIDAYS)).toBe(true);
  });

  it('applies UNADJUSTED, FOLLOWING, PRECEDING, and MODIFIED_FOLLOWING with month-end rollbacks', () => {
    const customHolidays = createHolidaySet(['2025-05-30']);

    // UNADJUSTED leaves weekends and holidays untouched
    expect(adjustDate('2024-08-31', 'UNADJUSTED', INDIAN_NSE_RBI_HOLIDAYS)).toBe(
      '2024-08-31'
    );
    expect(adjustDate('2024-03-29', 'UNADJUSTED', INDIAN_NSE_RBI_HOLIDAYS)).toBe(
      '2024-03-29'
    );

    // FOLLOWING crosses month boundary if needed (2024-08-31 Sat -> 2024-09-02 Mon)
    expect(adjustDate('2024-08-31', 'FOLLOWING')).toBe('2024-09-02');
    // Good Friday 2024-03-29 -> Sat 30 -> Sun 31 -> RBI Holiday Mon 04-01 -> Tue 04-02
    expect(adjustDate('2024-03-29', 'FOLLOWING', INDIAN_NSE_RBI_HOLIDAYS)).toBe(
      '2024-04-02'
    );

    // PRECEDING moves backward
    expect(adjustDate('2024-09-01', 'PRECEDING')).toBe('2024-08-30');
    expect(adjustDate('2024-04-01', 'PRECEDING', INDIAN_NSE_RBI_HOLIDAYS)).toBe(
      '2024-03-28'
    );

    // MODIFIED_FOLLOWING mid-month rolls forward
    expect(
      adjustDate('2024-08-15', 'MODIFIED_FOLLOWING', INDIAN_NSE_RBI_HOLIDAYS)
    ).toBe('2024-08-16');

    // MODIFIED_FOLLOWING month-end rollbacks:
    // 1. Standard weekend on month-end (2024-08-31 Sat -> rolls back to 2024-08-30 Fri)
    expect(adjustDate('2024-08-31', 'MODIFIED_FOLLOWING')).toBe('2024-08-30');
    // 2. Leap-year Feb 29 on Saturday (2020-02-29 Sat -> rolls back to 2020-02-28 Fri)
    expect(adjustDate('2020-02-29', 'MODIFIED_FOLLOWING')).toBe('2020-02-28');
    // 3. Month-end weekend preceded by Good Friday holiday (2024-03-30 Sat -> rolls back past 03-29 to 2024-03-28)
    expect(
      adjustDate('2024-03-30', 'MODIFIED_FOLLOWING', INDIAN_NSE_RBI_HOLIDAYS)
    ).toBe('2024-03-28');
    // 4. Month-end Saturday preceded by custom Friday holiday (2025-05-31 Sat -> rolls back past 05-30 to 2025-05-29)
    expect(
      adjustDate('2025-05-31', 'MODIFIED_FOLLOWING', customHolidays)
    ).toBe('2025-05-29');
    // 5. Business day on month-end stays put (2024-02-29 Thu)
    expect(adjustDate('2024-02-29', 'MODIFIED_FOLLOWING')).toBe('2024-02-29');
  });
});

describe('core/daycount', () => {
  it('returns ZERO for equal dates and negates when start > end', () => {
    for (const conv of DAY_COUNT_CONVENTIONS) {
      expect(yearFraction('2024-05-15', '2024-05-15', conv).eq(ZERO)).toBe(true);
      const forward = yearFraction('2024-01-31', '2024-07-15', conv);
      const backward = yearFraction('2024-07-15', '2024-01-31', conv);
      expect(forward.add(backward).eq(ZERO)).toBe(true);
    }
  });

  describe('30/360 (US NASD rules)', () => {
    it('handles 31st-day rollovers accurately', () => {
      // D1=31->30, D2=31 (since D1 was 31/30) -> 30 => 60/360
      expect(
        yearFraction('2023-01-31', '2023-03-31', '30/360').eq(
          toDecimal(60).div(360)
        )
      ).toBe(true);

      // D1=30, D2=31 -> D2 becomes 30 => 60/360
      expect(
        yearFraction('2023-01-30', '2023-03-31', '30/360').eq(
          toDecimal(60).div(360)
        )
      ).toBe(true);

      // D1=29, D2=31 -> D2 remains 31! => 30*(3-1) + (31-29) = 62/360
      expect(dayCount('2023-01-29', '2023-03-31', '30/360').toString()).toBe('62');
      expect(
        yearFraction('2023-01-29', '2023-03-31', '30/360').eq(
          toDecimal(62).div(360)
        )
      ).toBe(true);

      // D1=31->30, D2=30 => 30/360
      expect(dayCount('2023-03-31', '2023-04-30', '30/360').toString()).toBe('30');
      // D1=31->30, D2=1 => 1/360
      expect(dayCount('2023-03-31', '2023-04-01', '30/360').toString()).toBe('1');
    });

    it('handles Feb 28/29 leap-year EOM rules', () => {
      // Non-leap 2023-02-28 (EOM) -> D1 becomes 30 => 2023-03-01 is 1 day
      expect(dayCount('2023-02-28', '2023-03-01', '30/360').toString()).toBe('1');

      // Leap 2024-02-28 (NOT EOM) -> D1 stays 28 => 2024-03-01 is 3 days
      expect(dayCount('2024-02-28', '2024-03-01', '30/360').toString()).toBe('3');

      // Leap 2024-02-29 (EOM) -> D1 becomes 30 => 2024-03-01 is 1 day
      expect(dayCount('2024-02-29', '2024-03-01', '30/360').toString()).toBe('1');

      // Leap 2024-02-29 (EOM) -> D1 becomes 30, so 2024-03-31 D2 becomes 30 => 30 days
      expect(dayCount('2024-02-29', '2024-03-31', '30/360').toString()).toBe('30');

      // Both Feb EOM across leap boundary => exactly 360 days = 1.0
      expect(yearFraction('2024-02-29', '2025-02-28', '30/360').eq(ONE)).toBe(true);
      expect(yearFraction('2023-02-28', '2024-02-29', '30/360').eq(ONE)).toBe(true);

      // Start is Feb EOM (2023-02-28 -> 30), end is NOT Feb EOM (2024-02-28 -> 28) => 358 days
      expect(dayCount('2023-02-28', '2024-02-28', '30/360').toString()).toBe('358');
    });
  });

  describe('30E/360 (Eurobond rules)', () => {
    it('always caps D1=31 and D2=31 to 30 and omits Feb EOM adjustments', () => {
      // D1=29, D2=31 -> D2 becomes 30 => 61 days (differs from US 30/360's 62 days)
      expect(dayCount('2023-01-29', '2023-03-31', '30E/360').toString()).toBe('61');
      expect(dayCount('2023-01-31', '2023-03-31', '30E/360').toString()).toBe('60');

      // Feb 28/29 not adjusted to 30 in Eurobond 30E/360
      expect(dayCount('2023-02-28', '2023-03-01', '30E/360').toString()).toBe('3');
      expect(dayCount('2024-02-29', '2024-03-01', '30E/360').toString()).toBe('2');
      expect(dayCount('2024-02-29', '2024-03-31', '30E/360').toString()).toBe('31');
      expect(dayCount('2024-02-29', '2025-02-28', '30E/360').toString()).toBe('359');
    });
  });

  describe('ACT/360 and ACT/365F', () => {
    it('computes exact actual day fractions over fixed 360 and 365 denominators', () => {
      // Non-leap full year (365 days)
      expect(
        yearFraction('2023-01-01', '2024-01-01', 'ACT/360').eq(
          toDecimal(365).div(360)
        )
      ).toBe(true);
      expect(yearFraction('2023-01-01', '2024-01-01', 'ACT/365F').eq(ONE)).toBe(
        true
      );

      // Leap full year (366 days)
      expect(
        yearFraction('2024-01-01', '2025-01-01', 'ACT/360').eq(
          toDecimal(366).div(360)
        )
      ).toBe(true);
      expect(
        yearFraction('2024-01-01', '2025-01-01', 'ACT/365F').eq(
          toDecimal(366).div(365)
        )
      ).toBe(true);

      // Feb 28 -> Mar 1 across leap vs non-leap
      expect(
        yearFraction('2024-02-28', '2024-03-01', 'ACT/365F').eq(
          toDecimal(2).div(365)
        )
      ).toBe(true);
      expect(
        yearFraction('2023-02-28', '2023-03-01', 'ACT/365F').eq(
          toDecimal(1).div(365)
        )
      ).toBe(true);
    });
  });

  describe('ACT/ACT_ISDA', () => {
    it('splits day counts across leap years (/366) and non-leap years (/365)', () => {
      // Full non-leap year -> 365/365 = 1
      expect(yearFraction('2023-01-01', '2024-01-01', 'ACT/ACT_ISDA').eq(ONE)).toBe(
        true
      );
      // Full leap year -> 366/366 = 1
      expect(yearFraction('2024-01-01', '2025-01-01', 'ACT/ACT_ISDA').eq(ONE)).toBe(
        true
      );

      // Within leap year
      expect(
        yearFraction('2024-02-28', '2024-03-01', 'ACT/ACT_ISDA').eq(
          toDecimal(2).div(366)
        )
      ).toBe(true);

      // Cross year boundary 2023-12-31 to 2024-01-02: 1/365 + 1/366
      const crossNewYear = toDecimal(1).div(365).add(toDecimal(1).div(366));
      expect(
        yearFraction('2023-12-31', '2024-01-02', 'ACT/ACT_ISDA').eq(crossNewYear)
      ).toBe(true);

      // Cross leap to non-leap: 2024-07-01 to 2025-07-01 (184 days in 2024, 181 in 2025)
      const expectedHalf = toDecimal(184).div(366).add(toDecimal(181).div(365));
      expect(
        yearFraction('2024-07-01', '2025-07-01', 'ACT/ACT_ISDA').eq(expectedHalf)
      ).toBe(true);

      // Multi-year span: 2023-06-15 to 2026-03-10
      // 2023: Jun 15..Dec 31 = 200 days / 365
      // 2024: full leap year = 1
      // 2025: full non-leap year = 1
      // 2026: Jan 1..Mar 10 = 31 + 28 + 9 = 68 days / 365
      const multiYear = toDecimal(200)
        .div(365)
        .add(2)
        .add(toDecimal(68).div(365));
      expect(
        yearFraction('2023-06-15', '2026-03-10', 'ACT/ACT_ISDA').eq(multiYear)
      ).toBe(true);
    });

    it('satisfies exact additivity across arbitrary intermediate dates', () => {
      const dateArb = fc
        .integer({
          min: toUtcTimestamp('2018-01-01'),
          max: toUtcTimestamp('2030-12-31'),
        })
        .map((ts) => toIsoDateString(ts));

      fc.assert(
        fc.property(dateArb, dateArb, dateArb, (d1, d2, d3) => {
          const sorted = [d1, d2, d3].sort((a, b) => compareUtcDates(a, b));
          const a = sorted[0]!;
          const b = sorted[1]!;
          const c = sorted[2]!;

          for (const conv of ['ACT/360', 'ACT/365F', 'ACT/ACT_ISDA'] as const) {
            const left = yearFraction(a, b, conv).add(yearFraction(b, c, conv));
            const right = yearFraction(a, c, conv);
            expect(left.sub(right).abs().lt('1e-45')).toBe(true);
          }
        }),
        { numRuns: 100 }
      );
    });
  });
});
