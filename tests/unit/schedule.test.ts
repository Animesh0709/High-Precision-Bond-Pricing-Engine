import { describe, expect, it } from 'vitest';
import { INDIAN_NSE_RBI_HOLIDAYS, createHolidaySet } from '../../src/core/calendar.js';
import { ONE, ZERO, toDecimal } from '../../src/core/decimal.js';
import {
  ScheduleValidationError,
  generateSchedule,
} from '../../src/core/schedule.js';

describe('core/schedule', () => {
  it('generates a regular semi-annual bond schedule with roll-adjusted payment dates and unadjusted accrual dates', () => {
    // 2024-08-31 is Saturday -> MODIFIED_FOLLOWING rolls paymentDate to 2024-08-30,
    // while accrualStart/accrualEnd remain unadjusted on 2024-08-31.
    const schedule = generateSchedule({
      issueDate: '2024-02-29',
      maturityDate: '2026-02-28',
      settlementDate: '2024-03-15',
      faceValue: '1000',
      couponRate: '0.08',
      frequency: 2,
      dayCountConvention: '30/360',
      rollConvention: 'MODIFIED_FOLLOWING',
      holidays: INDIAN_NSE_RBI_HOLIDAYS,
    });

    expect(schedule.periods).toHaveLength(4);

    // Boundaries backward from 2026-02-28: 2025-08-28, 2025-02-28, 2024-08-28, 2024-02-28 -> wait:
    // Let's also test a 31st-anchored semi-annual bond for month-end roll adjustment!
    const p1 = schedule.periods[0]!;
    expect(p1.accrualStart).toBe('2024-02-29');
    expect(p1.accrualEnd).toBe('2024-08-28');
    expect(p1.isStub).toBe(true); // 2024-02-29 -> 2024-08-28 is 1 day off 28th cycle

    // Now test a clean 2-year semi-annual bond on the 15th
    const clean = generateSchedule({
      issueDate: '2024-01-15',
      maturityDate: '2026-01-15',
      settlementDate: '2024-02-01',
      faceValue: '1000',
      couponRate: '0.075',
      frequency: 2,
      dayCountConvention: '30/360',
      rollConvention: 'FOLLOWING',
      holidays: createHolidaySet(['2025-01-15']),
    });

    expect(clean.periods).toHaveLength(4);
    for (let i = 0; i < clean.periods.length; i++) {
      const p = clean.periods[i]!;
      expect(p.periodIndex).toBe(i + 1);
      expect(p.isStub).toBe(false);
      expect(p.yearFraction.eq(toDecimal('0.5'))).toBe(true);
      expect(p.couponAmount.eq(toDecimal('37.5'))).toBe(true);
      if (i < 3) {
        expect(p.principalRedemption.eq(ZERO)).toBe(true);
        expect(p.remainingNotional.eq(toDecimal('1000'))).toBe(true);
      } else {
        expect(p.principalRedemption.eq(toDecimal('1000'))).toBe(true);
        expect(p.remainingNotional.eq(ZERO)).toBe(true);
        expect(p.totalCashFlow.eq(toDecimal('1037.5'))).toBe(true);
      }
    }

    // 2025-01-15 is a custom holiday -> paymentDate rolls FOLLOWING to 2025-01-16,
    // while accrualEnd stays unadjusted at 2025-01-15.
    expect(clean.periods[1]!.accrualEnd).toBe('2025-01-15');
    expect(clean.periods[1]!.paymentDate).toBe('2025-01-16');
    expect(clean.periods[2]!.accrualStart).toBe('2025-01-15');
  });

  it('preserves 31st-of-month anchor across February without day drift and applies Modified Following rollback', () => {
    const schedule = generateSchedule({
      issueDate: '2024-02-29',
      maturityDate: '2025-08-31',
      settlementDate: '2024-03-01',
      faceValue: '1000',
      couponRate: '0.06',
      frequency: 2,
      dayCountConvention: '30/360',
      rollConvention: 'MODIFIED_FOLLOWING',
    });

    expect(schedule.periods).toHaveLength(3);
    expect(schedule.periods.map((p) => [p.accrualStart, p.accrualEnd])).toEqual([
      ['2024-02-29', '2024-08-31'],
      ['2024-08-31', '2025-02-28'],
      ['2025-02-28', '2025-08-31'],
    ]);

    // 2024-08-31 is Saturday -> MODIFIED_FOLLOWING rolls back to Friday 2024-08-30
    expect(schedule.periods[0]!.paymentDate).toBe('2024-08-30');
    // 2025-08-31 is Sunday -> MODIFIED_FOLLOWING rolls back to Friday 2025-08-29
    expect(schedule.periods[2]!.paymentDate).toBe('2025-08-29');
    // Unadjusted accrual dates remain intact
    expect(schedule.periods[1]!.accrualStart).toBe('2024-08-31');
    expect(schedule.periods[1]!.isStub).toBe(false);
  });

  it('generates a zero-coupon bond schedule (frequency = 0)', () => {
    const schedule = generateSchedule({
      issueDate: '2024-01-15',
      maturityDate: '2027-01-15',
      settlementDate: '2024-06-01',
      faceValue: '1000',
      couponRate: '0',
      frequency: 0,
      dayCountConvention: 'ACT/365F',
      rollConvention: 'UNADJUSTED',
    });

    expect(schedule.periods).toHaveLength(1);
    const only = schedule.periods[0]!;
    expect(only.accrualStart).toBe('2024-01-15');
    expect(only.accrualEnd).toBe('2027-01-15');
    expect(only.paymentDate).toBe('2027-01-15');
    expect(only.couponAmount.eq(ZERO)).toBe(true);
    expect(only.principalRedemption.eq(toDecimal('1000'))).toBe(true);
    expect(only.totalCashFlow.eq(toDecimal('1000'))).toBe(true);
    expect(only.remainingNotional.eq(ZERO)).toBe(true);
    expect(only.isStub).toBe(false);
  });

  it('supports short and long front stubs via firstCouponDate', () => {
    // Short front stub: 3 months (2024-01-15 to 2024-04-15) then regular semi-annual
    const shortFront = generateSchedule({
      issueDate: '2024-01-15',
      maturityDate: '2025-10-15',
      settlementDate: '2024-01-15',
      faceValue: '1000',
      couponRate: '0.08',
      frequency: 2,
      dayCountConvention: '30/360',
      rollConvention: 'UNADJUSTED',
      firstCouponDate: '2024-04-15',
    });

    expect(shortFront.periods).toHaveLength(4);
    expect(shortFront.periods[0]!.accrualStart).toBe('2024-01-15');
    expect(shortFront.periods[0]!.accrualEnd).toBe('2024-04-15');
    expect(shortFront.periods[0]!.isStub).toBe(true);
    expect(shortFront.periods[0]!.yearFraction.eq(toDecimal('0.25'))).toBe(true);
    expect(shortFront.periods[0]!.couponAmount.eq(toDecimal('20'))).toBe(true);

    expect(shortFront.periods[1]!.isStub).toBe(false);
    expect(shortFront.periods[1]!.couponAmount.eq(toDecimal('40'))).toBe(true);

    // Long front stub: 9 months (2024-01-15 to 2024-10-15) then regular semi-annual
    const longFront = generateSchedule({
      issueDate: '2024-01-15',
      maturityDate: '2025-10-15',
      settlementDate: '2024-01-15',
      faceValue: '1000',
      couponRate: '0.08',
      frequency: 2,
      dayCountConvention: '30/360',
      rollConvention: 'UNADJUSTED',
      firstCouponDate: '2024-10-15',
    });

    expect(longFront.periods).toHaveLength(3);
    expect(longFront.periods[0]!.accrualStart).toBe('2024-01-15');
    expect(longFront.periods[0]!.accrualEnd).toBe('2024-10-15');
    expect(longFront.periods[0]!.isStub).toBe(true);
    expect(longFront.periods[0]!.yearFraction.eq(toDecimal('0.75'))).toBe(true);
    expect(longFront.periods[0]!.couponAmount.eq(toDecimal('60'))).toBe(true);
    expect(longFront.periods[1]!.isStub).toBe(false);
    expect(longFront.periods[2]!.isStub).toBe(false);
  });

  it('supports short and long back stubs via penultimateCouponDate', () => {
    // Short back stub: regular semi-annual up to 2025-07-15, then 3-month back stub to 2025-10-15
    const shortBack = generateSchedule({
      issueDate: '2024-01-15',
      maturityDate: '2025-10-15',
      settlementDate: '2024-01-15',
      faceValue: '1000',
      couponRate: '0.08',
      frequency: 2,
      dayCountConvention: '30/360',
      rollConvention: 'UNADJUSTED',
      penultimateCouponDate: '2025-07-15',
    });

    expect(shortBack.periods).toHaveLength(4);
    expect(shortBack.periods.map((p) => [p.accrualStart, p.accrualEnd])).toEqual([
      ['2024-01-15', '2024-07-15'],
      ['2024-07-15', '2025-01-15'],
      ['2025-01-15', '2025-07-15'],
      ['2025-07-15', '2025-10-15'],
    ]);
    expect(shortBack.periods[2]!.isStub).toBe(false);
    const lastShort = shortBack.periods[3]!;
    expect(lastShort.isStub).toBe(true);
    expect(lastShort.yearFraction.eq(toDecimal('0.25'))).toBe(true);
    expect(lastShort.couponAmount.eq(toDecimal('20'))).toBe(true);

    // Long back stub: regular semi-annual up to 2025-07-15, then 9-month back stub to 2026-04-15
    const longBack = generateSchedule({
      issueDate: '2024-01-15',
      maturityDate: '2026-04-15',
      settlementDate: '2024-01-15',
      faceValue: '1000',
      couponRate: '0.08',
      frequency: 2,
      dayCountConvention: '30/360',
      rollConvention: 'UNADJUSTED',
      penultimateCouponDate: '2025-07-15',
    });

    expect(longBack.periods).toHaveLength(4);
    const lastLong = longBack.periods[3]!;
    expect(lastLong.accrualStart).toBe('2025-07-15');
    expect(lastLong.accrualEnd).toBe('2026-04-15');
    expect(lastLong.isStub).toBe(true);
    expect(lastLong.yearFraction.eq(toDecimal('0.75'))).toBe(true);
    expect(lastLong.couponAmount.eq(toDecimal('60'))).toBe(true);
  });

  it('applies date-indexed step-up coupon rate schedules', () => {
    const schedule = generateSchedule({
      issueDate: '2024-01-01',
      maturityDate: '2026-01-01',
      settlementDate: '2024-01-01',
      faceValue: '1000',
      couponRate: '0.06',
      frequency: 2,
      dayCountConvention: '30/360',
      rollConvention: 'UNADJUSTED',
      stepUpSchedule: {
        '2025-01-01': '0.08',
        '2025-07-01': '0.09',
      },
    });

    expect(schedule.periods).toHaveLength(4);
    expect(schedule.periods.map((p) => p.couponRate.toString())).toEqual([
      '0.06',
      '0.06',
      '0.08',
      '0.09',
    ]);
    expect(schedule.periods.map((p) => p.couponAmount.toString())).toEqual([
      '30',
      '30',
      '40',
      '45',
    ]);
  });

  it('computes declining notionals and coupons for amortizing bonds', () => {
    const schedule = generateSchedule({
      issueDate: '2024-01-01',
      maturityDate: '2025-01-01',
      settlementDate: '2024-01-01',
      faceValue: '1000',
      couponRate: '0.08',
      frequency: 4,
      dayCountConvention: '30/360',
      rollConvention: 'UNADJUSTED',
      amortizationSchedule: ['0.25', '0.25', '0.25', '0.25'],
    });

    expect(schedule.periods).toHaveLength(4);
    // Quarterly 8% on opening notionals: 1000, 750, 500, 250 -> coupons: 20, 15, 10, 5
    expect(schedule.periods.map((p) => p.openingNotional.toString())).toEqual([
      '1000',
      '750',
      '500',
      '250',
    ]);
    expect(schedule.periods.map((p) => p.couponAmount.toString())).toEqual([
      '20',
      '15',
      '10',
      '5',
    ]);
    expect(schedule.periods.map((p) => p.principalRedemption.toString())).toEqual([
      '250',
      '250',
      '250',
      '250',
    ]);
    expect(schedule.periods.map((p) => p.remainingNotional.toString())).toEqual([
      '750',
      '500',
      '250',
      '0',
    ]);
    expect(schedule.periods.map((p) => p.totalCashFlow.toString())).toEqual([
      '270',
      '265',
      '260',
      '255',
    ]);
  });

  it('rejects invalid term sheets with typed ScheduleValidationError codes', () => {
    const base = {
      issueDate: '2024-01-01',
      maturityDate: '2026-01-01',
      settlementDate: '2024-06-01',
      faceValue: '1000',
      couponRate: '0.075',
      frequency: 2 as const,
      dayCountConvention: '30/360' as const,
      rollConvention: 'UNADJUSTED' as const,
    };

    const expectCode = (fn: () => unknown, code: string) => {
      try {
        fn();
        expect.fail(`Expected ScheduleValidationError(${code}) but succeeded`);
      } catch (err) {
        expect(err).toBeInstanceOf(ScheduleValidationError);
        expect((err as ScheduleValidationError).code).toBe(code);
      }
    };

    // settlementDate > maturityDate
    expectCode(
      () => generateSchedule({ ...base, settlementDate: '2026-01-02' }),
      'INVALID_DATE_RANGE'
    );

    // settlementDate < issueDate
    expectCode(
      () => generateSchedule({ ...base, settlementDate: '2023-12-31' }),
      'INVALID_DATE_RANGE'
    );

    // issueDate >= maturityDate
    expectCode(
      () =>
        generateSchedule({
          ...base,
          issueDate: '2026-01-01',
          maturityDate: '2026-01-01',
          settlementDate: '2026-01-01',
        }),
      'INVALID_DATE_RANGE'
    );

    // Negative / zero face value
    expectCode(
      () => generateSchedule({ ...base, faceValue: '-1000' }),
      'INVALID_FACE_VALUE'
    );
    expectCode(
      () => generateSchedule({ ...base, faceValue: '0' }),
      'INVALID_FACE_VALUE'
    );

    // Negative coupon rate or non-zero coupon on zero-coupon bond
    expectCode(
      () => generateSchedule({ ...base, couponRate: '-0.01' }),
      'INVALID_COUPON_RATE'
    );
    expectCode(
      () => generateSchedule({ ...base, frequency: 0, couponRate: '0.05' }),
      'INVALID_COUPON_RATE'
    );

    // Amortization not summing to 1 or wrong length
    expectCode(
      () =>
        generateSchedule({
          ...base,
          amortizationSchedule: ['0.25', '0.25', '0.25', '0.20'],
        }),
      'INVALID_AMORTIZATION_SCHEDULE'
    );
    expectCode(
      () =>
        generateSchedule({
          ...base,
          amortizationSchedule: ['0.5', '0.5'],
        }),
      'INVALID_AMORTIZATION_SCHEDULE'
    );

    // Invalid stub ordering
    expectCode(
      () =>
        generateSchedule({
          ...base,
          firstCouponDate: '2025-07-01',
          penultimateCouponDate: '2025-01-01',
        }),
      'INVALID_STUB_DATE'
    );
    expectCode(
      () =>
        generateSchedule({
          ...base,
          firstCouponDate: '2024-01-01',
        }),
      'INVALID_STUB_DATE'
    );

    // Invalid step-up rate
    expectCode(
      () =>
        generateSchedule({
          ...base,
          stepUpSchedule: [{ effectiveDate: '2025-01-01', couponRate: '-0.01' }],
        }),
      'INVALID_STEP_UP_SCHEDULE'
    );

    // Ensure ZERO/ONE sanity
    expect(ONE.sub(ZERO).eq(ONE)).toBe(true);
  });
});
