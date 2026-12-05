import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { addDaysUtc, toIsoDateString, toUtcTimestamp } from '../../src/core/calendar.js';
import { DAY_COUNT_CONVENTIONS } from '../../src/core/daycount.js';
import { ZERO, toDecimal } from '../../src/core/decimal.js';
import { priceBond, solveYTM } from '../../src/core/pricer.js';
import { computeRiskMetrics } from '../../src/core/risk.js';
import { type BondScheduleInput, generateSchedule } from '../../src/core/schedule.js';

const COUPON_FREQUENCIES = [1, 2, 4, 12] as const;
const ROLL_CONVENTIONS = [
  'UNADJUSTED',
  'FOLLOWING',
  'MODIFIED_FOLLOWING',
  'PRECEDING',
] as const;

const arbitraryBondConfig = fc
  .record({
    issueOffsetDays: fc.integer({ min: 0, max: 365 * 4 }),
    termYears: fc.integer({ min: 1, max: 15 }),
    settleFraction: fc.double({ min: 0, max: 0.9, noNaN: true }),
    faceValueCents: fc.integer({ min: 100_00, max: 1_000_000_00 }),
    couponBps: fc.integer({ min: 0, max: 1800 }),
    frequency: fc.constantFrom(...COUPON_FREQUENCIES),
    dayCountConvention: fc.constantFrom(...DAY_COUNT_CONVENTIONS),
    rollConvention: fc.constantFrom(...ROLL_CONVENTIONS),
    ytmBps: fc.integer({ min: -2500, max: 4000 }),
    isZeroCouponFreq: fc.boolean(),
  })
  .map((cfg) => {
    const baseEpoch = toUtcTimestamp('2022-01-01');
    const issueDate = toIsoDateString(baseEpoch + cfg.issueOffsetDays * 86_400_000);
    const totalDays = cfg.termYears * 365;
    const maturityDate = addDaysUtc(issueDate, totalDays);
    const settleDays = Math.floor(totalDays * cfg.settleFraction);
    const settlementDate = addDaysUtc(issueDate, settleDays);

    const frequency = cfg.isZeroCouponFreq ? (0 as const) : cfg.frequency;
    const couponRate =
      frequency === 0 ? '0' : toDecimal(cfg.couponBps).div(10000).toString();

    const bond: BondScheduleInput = {
      issueDate,
      maturityDate,
      settlementDate,
      faceValue: toDecimal(cfg.faceValueCents).div(100).toString(),
      couponRate,
      frequency,
      dayCountConvention: cfg.dayCountConvention,
      rollConvention: cfg.rollConvention,
    };

    const ytm = toDecimal(cfg.ytmBps).div(10000);
    return { bond, ytm };
  });

describe('invariants (property-based fixed-income laws across >= 200 configurations)', () => {
  it(
    'enforces dirty = clean + AI, YTM round-trip accuracy, yield monotonicity, and convexity bound',
    { timeout: 30_000 },
    () => {
      fc.assert(
        fc.property(arbitraryBondConfig, ({ bond, ytm }) => {
          const priced = priceBond(bond, { mode: 'FLAT_YIELD', ytm });

          // Ensure there is at least one future cash flow with positive time to payment
          fc.pre(priced.cashFlows.length > 0 && priced.dirtyPrice.gt(ZERO));

          // 1. |P_dirty - (P_clean + AI)| < 1e-12
          const diffDirtyCleanAi = priced.dirtyPrice
            .sub(priced.cleanPrice.add(priced.accruedInterest))
            .abs();
          expect(diffDirtyCleanAi.lt('1e-12')).toBe(true);

          // 2. Round-trip |Price(YTM(P)) - P| < 1e-10
          const solved = solveYTM(bond, { cleanPrice: priced.cleanPrice });
          const repriced = priceBond(bond, { mode: 'FLAT_YIELD', ytm: solved.ytm });
          expect(repriced.dirtyPrice.sub(priced.dirtyPrice).abs().lt('1e-10')).toBe(
            true
          );

          // 3. Strict yield monotonicity: y2 > y1 => P(y2) < P(y1)
          const delta = toDecimal('0.01'); // +100 bps
          const higherYieldPrice = priceBond(bond, {
            mode: 'FLAT_YIELD',
            ytm: ytm.add(delta),
          });
          expect(higherYieldPrice.dirtyPrice.lt(priced.dirtyPrice)).toBe(true);

          // 4. Convexity bound: P(y + dy) > P(y) * (1 - D_mod * dy) for non-zero dy
          const risk = computeRiskMetrics(bond, { mode: 'FLAT_YIELD', ytm });
          const linearBound = priced.dirtyPrice.mul(
            toDecimal(1).sub(risk.modifiedDuration.mul(delta))
          );
          expect(higherYieldPrice.dirtyPrice.gt(linearBound)).toBe(true);
        }),
        { numRuns: 220 }
      );
    }
  );

  it(
    'proves par bond identity: on a regular coupon date with y = c, P_clean = P_dirty = FaceValue',
    { timeout: 15_000 },
    () => {
      // Day 1..27 avoids Feb 28 EOM mutation under US NASD 30/360 so every period has alpha_i === 1/f
      const parBondArb = fc.record({
        year: fc.integer({ min: 2022, max: 2028 }),
        month: fc.integer({ min: 1, max: 12 }),
        day: fc.integer({ min: 1, max: 27 }),
        termYears: fc.integer({ min: 1, max: 10 }),
        frequency: fc.constantFrom(1 as const, 2 as const, 4 as const, 12 as const),
        couponBps: fc.integer({ min: 50, max: 1500 }),
        faceValue: fc.integer({ min: 100, max: 100_000 }),
        dayCountConvention: fc.constantFrom('30/360' as const, '30E/360' as const),
      });

      fc.assert(
        fc.property(parBondArb, (cfg) => {
          const yStr = String(cfg.year).padStart(4, '0');
          const mStr = String(cfg.month).padStart(2, '0');
          const dStr = String(cfg.day).padStart(2, '0');
          const issueDate = `${yStr}-${mStr}-${dStr}`;
          const matYearStr = String(cfg.year + cfg.termYears).padStart(4, '0');
          const maturityDate = `${matYearStr}-${mStr}-${dStr}`;

          const couponRate = toDecimal(cfg.couponBps).div(10000);
          const initialSchedule = generateSchedule({
            issueDate,
            maturityDate,
            settlementDate: issueDate,
            faceValue: cfg.faceValue,
            couponRate,
            frequency: cfg.frequency,
            dayCountConvention: cfg.dayCountConvention,
            rollConvention: 'UNADJUSTED',
          });

          // Pick any coupon boundary date before maturity (including issueDate)
          const periodIdx = cfg.termYears % initialSchedule.periods.length;
          const settlementDate = initialSchedule.periods[periodIdx]!.accrualStart;

          const priced = priceBond(
            {
              issueDate,
              maturityDate,
              settlementDate,
              faceValue: cfg.faceValue,
              couponRate,
              frequency: cfg.frequency,
              dayCountConvention: cfg.dayCountConvention,
              rollConvention: 'UNADJUSTED',
            },
            { mode: 'FLAT_YIELD', ytm: couponRate }
          );

          const face = toDecimal(cfg.faceValue);
          expect(priced.accruedInterest.eq(ZERO)).toBe(true);
          expect(priced.cleanPrice.sub(face).abs().lt('1e-12')).toBe(true);
          expect(priced.dirtyPrice.sub(face).abs().lt('1e-12')).toBe(true);
        }),
        { numRuns: 200 }
      );
    }
  );

  it(
    'proves zero-coupon limit: c = 0 implies D_mac === T',
    { timeout: 15_000 },
    () => {
    const zcbArb = fc.record({
      issueOffsetDays: fc.integer({ min: 0, max: 1000 }),
      maturityDays: fc.integer({ min: 30, max: 3650 }),
      settleOffsetRatio: fc.double({ min: 0, max: 0.85, noNaN: true }),
      faceValue: fc.integer({ min: 100, max: 100_000 }),
      frequency: fc.constantFrom(0 as const, 1 as const, 2 as const, 4 as const),
      dayCountConvention: fc.constantFrom(...DAY_COUNT_CONVENTIONS),
      ytmBps: fc.integer({ min: -2000, max: 3000 }),
    });

    fc.assert(
      fc.property(zcbArb, (cfg) => {
        const baseEpoch = toUtcTimestamp('2023-01-01');
        const issueDate = toIsoDateString(
          baseEpoch + cfg.issueOffsetDays * 86_400_000
        );
        const maturityDate = addDaysUtc(issueDate, cfg.maturityDays);
        const settlementDate = addDaysUtc(
          issueDate,
          Math.floor(cfg.maturityDays * cfg.settleOffsetRatio)
        );
        const ytm = toDecimal(cfg.ytmBps).div(10000);

        const risk = computeRiskMetrics(
          {
            issueDate,
            maturityDate,
            settlementDate,
            faceValue: cfg.faceValue,
            couponRate: '0',
            frequency: cfg.frequency,
            dayCountConvention: cfg.dayCountConvention,
            rollConvention: 'UNADJUSTED',
          },
          { mode: 'FLAT_YIELD', ytm }
        );

        // Exact maturity cash flow time T
        const lastFlow = risk.pricing.cashFlows[risk.pricing.cashFlows.length - 1]!;
        const T = lastFlow.timeToPaymentYears;
        expect(risk.macaulayDuration.sub(T).abs().lt('1e-12')).toBe(true);
      }),
      { numRuns: 200 }
    );
  }
  );
});
