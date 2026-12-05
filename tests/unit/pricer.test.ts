import { describe, expect, it } from 'vitest';
import {
  ONE,
  ZERO,
  exp,
  pow,
  toDecimal,
} from '../../src/core/decimal.js';
import {
  PricingError,
  computeAccruedInterest,
  interpolateSpotRateLogLinear,
  normalizeSpotCurve,
  priceBond,
  solveYTM,
} from '../../src/core/pricer.js';
import { type BondScheduleInput, generateSchedule } from '../../src/core/schedule.js';
import { pricePortfolio } from '../../src/engine/batch.js';

const BASE_SEMI_ANNUAL: BondScheduleInput = {
  issueDate: '2024-01-15',
  maturityDate: '2027-01-15',
  settlementDate: '2024-01-15',
  faceValue: '100',
  couponRate: '0.06',
  frequency: 2,
  dayCountConvention: '30/360',
  rollConvention: 'UNADJUSTED',
};

describe('core/pricer', () => {
  it('prices a par bond at exactly faceValue when ytm === couponRate on issue date', () => {
    const result = priceBond(BASE_SEMI_ANNUAL, {
      mode: 'FLAT_YIELD',
      ytm: '0.06',
    });

    expect(result.accruedInterest.eq(ZERO)).toBe(true);
    expect(result.dirtyPrice.sub(toDecimal('100')).abs().lt('1e-45')).toBe(true);
    expect(result.cleanPrice.sub(toDecimal('100')).abs().lt('1e-45')).toBe(true);
    expect(result.dirtyPricePct.sub(toDecimal('100')).abs().lt('1e-45')).toBe(true);
    expect(result.cleanPricePct.sub(toDecimal('100')).abs().lt('1e-45')).toBe(true);
    expect(result.cashFlows).toHaveLength(6);
  });

  it('matches exact textbook benchmark prices for discount, premium, and mid-period settlement', () => {
    // 3-year 6% semi-annual bond, par 100, priced at 8% YTM (r/2 = 4%):
    // Analytical PV = 100 - (4 - 3) * (1 - 1.04^-6) / 0.04 = 94.757863143284...
    const discount = priceBond(BASE_SEMI_ANNUAL, {
      mode: 'FLAT_YIELD',
      ytm: '0.08',
    });
    const expectedDiscount = toDecimal(100).sub(
      ONE.sub(pow('1.04', -6)).div('0.04')
    );
    expect(discount.dirtyPrice.sub(expectedDiscount).abs().lt('1e-45')).toBe(true);
    expect(discount.cleanPrice.eq(discount.dirtyPrice)).toBe(true);

    // Priced at 4% YTM (r/2 = 2%):
    // Analytical PV = 100 + (3 - 2) * (1 - 1.02^-6) / 0.02 = 105.601430894997...
    const premium = priceBond(BASE_SEMI_ANNUAL, {
      mode: 'FLAT_YIELD',
      ytm: '0.04',
    });
    const expectedPremium = toDecimal(100).add(
      ONE.sub(pow('1.02', -6)).div('0.02')
    );
    expect(premium.dirtyPrice.sub(expectedPremium).abs().lt('1e-45')).toBe(true);

    // Mid-period settlement: 2024-03-15 (60 days into 180-day 30/360 period)
    // AI = 100 * 0.06 * (60 / 360) = 1.00
    // Dirty price = expectedDiscount * 1.04^(1/3)
    const midPeriod = priceBond(
      { ...BASE_SEMI_ANNUAL, settlementDate: '2024-03-15' },
      { mode: 'FLAT_YIELD', ytm: '0.08' }
    );
    expect(midPeriod.accruedInterest.eq(ONE)).toBe(true);
    const expectedMidDirty = expectedDiscount.mul(
      pow('1.04', ONE.div(3))
    );
    expect(midPeriod.dirtyPrice.sub(expectedMidDirty).abs().lt('1e-45')).toBe(
      true
    );
    expect(
      midPeriod.cleanPrice.sub(expectedMidDirty.sub(ONE)).abs().lt('1e-45')
    ).toBe(true);

    // Settlement on coupon date 2024-07-15 -> AI = 0 and 5 remaining cash flows
    const onCoupon = priceBond(
      { ...BASE_SEMI_ANNUAL, settlementDate: '2024-07-15' },
      { mode: 'FLAT_YIELD', ytm: '0.08' }
    );
    expect(onCoupon.accruedInterest.eq(ZERO)).toBe(true);
    expect(onCoupon.cashFlows).toHaveLength(5);
    expect(onCoupon.dirtyPrice.eq(onCoupon.cleanPrice)).toBe(true);
  });

  it('prices zero-coupon bonds with zero accrued interest', () => {
    const zcb: BondScheduleInput = {
      issueDate: '2024-01-01',
      maturityDate: '2029-01-01',
      settlementDate: '2024-01-01',
      faceValue: '1000',
      couponRate: '0',
      frequency: 0,
      dayCountConvention: '30/360',
      rollConvention: 'UNADJUSTED',
    };

    const annualComp = priceBond(zcb, { mode: 'FLAT_YIELD', ytm: '0.06' });
    expect(annualComp.accruedInterest.eq(ZERO)).toBe(true);
    expect(
      annualComp.dirtyPrice
        .sub(toDecimal(1000).mul(pow('1.06', -5)))
        .abs()
        .lt('1e-45')
    ).toBe(true);

    const semiComp = priceBond(zcb, {
      mode: 'FLAT_YIELD',
      ytm: '0.06',
      compoundingFrequency: 2,
    });
    expect(
      semiComp.dirtyPrice
        .sub(toDecimal(1000).mul(pow('1.03', -10)))
        .abs()
        .lt('1e-45')
    ).toBe(true);
  });

  it('computes accrued interest using opening notional for amortizing bonds', () => {
    const amortBond: BondScheduleInput = {
      issueDate: '2024-01-01',
      maturityDate: '2025-01-01',
      settlementDate: '2024-08-15', // Mid-way into period 3 (2024-07-01..2024-10-01)
      faceValue: '1000',
      couponRate: '0.08',
      frequency: 4,
      dayCountConvention: '30/360',
      rollConvention: 'UNADJUSTED',
      amortizationSchedule: ['0.25', '0.25', '0.25', '0.25'],
    };

    const schedule = generateSchedule(amortBond);
    // Period 3 opening notional is 500; 44 days from 2024-07-01 to 2024-08-15
    const ai = computeAccruedInterest(schedule);
    const expectedAi = toDecimal(500).mul('0.08').mul(toDecimal(44).div(360));
    expect(ai.sub(expectedAi).abs().lt('1e-45')).toBe(true);
  });

  it('interpolates spot curves log-linearly on discount factors with flat endpoint extrapolation and z-spread', () => {
    const curve = normalizeSpotCurve([
      { tenorYears: '3', zeroRate: '0.07' },
      { tenorYears: '1', zeroRate: '0.05' },
    ]);

    // Below min tenor (flat extrapolation -> 0.05)
    expect(interpolateSpotRateLogLinear(curve, toDecimal('0.5')).eq(toDecimal('0.05'))).toBe(
      true
    );
    // Above max tenor (flat extrapolation -> 0.07)
    expect(interpolateSpotRateLogLinear(curve, toDecimal('5')).eq(toDecimal('0.07'))).toBe(
      true
    );
    // Midpoint t = 2: r(2)*2 = 0.5*(0.05*1) + 0.5*(0.07*3) = 0.13 => r(2) = 0.065
    expect(
      interpolateSpotRateLogLinear(curve, toDecimal('2')).eq(toDecimal('0.065'))
    ).toBe(true);

    // Price a 2-year annual bond against the curve + 50 bps z-spread
    const bond: BondScheduleInput = {
      issueDate: '2024-01-15',
      maturityDate: '2026-01-15',
      settlementDate: '2024-01-15',
      faceValue: '1000',
      couponRate: '0.06',
      frequency: 1,
      dayCountConvention: '30/360',
      rollConvention: 'UNADJUSTED',
    };

    const priced = priceBond(bond, {
      mode: 'SPOT_CURVE',
      spotCurve: curve,
      creditSpread: '0.005',
    });

    const expectedPv1 = toDecimal(60).mul(exp(toDecimal('-0.055')));
    const expectedPv2 = toDecimal(1060).mul(exp(toDecimal('-0.07').mul(2)));
    const expectedDirty = expectedPv1.add(expectedPv2);

    expect(priced.dirtyPrice.sub(expectedDirty).abs().lt('1e-45')).toBe(true);
    expect(priced.dirtyPricePct.sub(expectedDirty.div(10)).abs().lt('1e-45')).toBe(
      true
    );
  });

  describe('solveYTM (Newton-Raphson + Brent fallback)', () => {
    it('recovers exact YTM for standard, negative-yield, and extreme distressed bonds', () => {
      const midBond: BondScheduleInput = {
        ...BASE_SEMI_ANNUAL,
        faceValue: '1000',
        settlementDate: '2024-04-01',
      };

      const testYields = [
        '-0.35', // Extreme negative yield (-35%)
        '-0.0075', // Negative sovereign yield (-75 bps)
        '0', // Zero yield
        '0.075', // Normal yield
        '0.45', // Distressed yield (45%)
        '2.50', // Extreme distressed yield (250%)
        '4.25', // Near upper bracket (425%)
      ];

      for (const yStr of testYields) {
        const trueYtm = toDecimal(yStr);
        const priced = priceBond(midBond, {
          mode: 'FLAT_YIELD',
          ytm: trueYtm,
        });

        const solvedFromClean = solveYTM(midBond, {
          cleanPrice: priced.cleanPrice,
        });
        expect(solvedFromClean.ytm.sub(trueYtm).abs().lt('1e-12')).toBe(true);
        expect(solvedFromClean.residual.abs().lt('1e-12')).toBe(true);

        const solvedFromDirty = solveYTM(midBond, {
          dirtyPrice: priced.dirtyPrice,
        });
        expect(solvedFromDirty.ytm.sub(trueYtm).abs().lt('1e-12')).toBe(true);
      }
    });

    it('falls back cleanly to Brent method and converges to < 1e-12', () => {
      const bond: BondScheduleInput = {
        ...BASE_SEMI_ANNUAL,
        faceValue: '1000',
        settlementDate: '2024-03-15',
      };

      for (const yStr of ['-0.48', '4.80']) {
        const trueYtm = toDecimal(yStr);
        const priced = priceBond(bond, { mode: 'FLAT_YIELD', ytm: trueYtm });

        // Force Brent fallback immediately by setting maxNewtonIterations: 0
        const solved = solveYTM(
          bond,
          { cleanPrice: priced.cleanPrice },
          { maxNewtonIterations: 0 }
        );
        expect(solved.method).toBe('BRENT');
        expect(solved.ytm.sub(trueYtm).abs().lt('1e-12')).toBe(true);
        expect(solved.residual.abs().lt('1e-12')).toBe(true);
      }
    });

    it('solves YTM for amortizing step-up bonds', () => {
      const complexBond: BondScheduleInput = {
        issueDate: '2024-01-01',
        maturityDate: '2026-01-01',
        settlementDate: '2024-05-10',
        faceValue: '1000',
        couponRate: '0.06',
        frequency: 2,
        dayCountConvention: 'ACT/365F',
        rollConvention: 'MODIFIED_FOLLOWING',
        stepUpSchedule: { '2025-01-01': '0.09' },
        amortizationSchedule: ['0.25', '0.25', '0.25', '0.25'],
      };

      const targetYtm = toDecimal('0.1125');
      const priced = priceBond(complexBond, {
        mode: 'FLAT_YIELD',
        ytm: targetYtm,
      });
      const solved = solveYTM(complexBond, { cleanPrice: priced.cleanPrice });
      expect(solved.ytm.sub(targetYtm).abs().lt('1e-12')).toBe(true);
    });

    it('throws PricingError on invalid target prices or empty future flows', () => {
      expect(() =>
        solveYTM(BASE_SEMI_ANNUAL, { cleanPrice: '-10' })
      ).toThrow(PricingError);

      expect(() =>
        solveYTM(BASE_SEMI_ANNUAL, { cleanPrice: '100', dirtyPrice: '100' })
      ).toThrow(PricingError);

      expect(() =>
        solveYTM(
          { ...BASE_SEMI_ANNUAL, settlementDate: '2027-01-15' },
          { cleanPrice: '100' }
        )
      ).toThrow(PricingError);
    });
  });
});

describe('engine/batch (pricePortfolio)', () => {
  it('valuates heterogeneous portfolios accurately with latency instrumentation', () => {
    const bonds = [
      {
        id: 'bullet-1',
        issueDate: '2024-01-15',
        maturityDate: '2027-01-15',
        faceValue: '1000',
        couponRate: '0.075',
        frequency: 2 as const,
        dayCountConvention: '30/360' as const,
        rollConvention: 'MODIFIED_FOLLOWING' as const,
      },
      {
        id: 'zcb-1',
        issueDate: '2024-01-15',
        maturityDate: '2028-01-15',
        faceValue: '1000',
        couponRate: '0',
        frequency: 0 as const,
        dayCountConvention: 'ACT/365F' as const,
        rollConvention: 'UNADJUSTED' as const,
      },
      {
        id: 'amort-1',
        issueDate: '2024-01-15',
        maturityDate: '2026-01-15',
        faceValue: '2000',
        couponRate: '0.08',
        frequency: 2 as const,
        dayCountConvention: 'ACT/ACT_ISDA' as const,
        rollConvention: 'FOLLOWING' as const,
        amortizationSchedule: ['0.25', '0.25', '0.25', '0.25'],
        creditSpread: '0.01',
      },
    ];

    const spotCurve = [
      { tenorYears: '0.5', zeroRate: '0.055' },
      { tenorYears: '2', zeroRate: '0.065' },
      { tenorYears: '5', zeroRate: '0.072' },
    ];

    const portfolioResult = pricePortfolio(bonds, {
      settlementDate: '2024-06-15',
      spotCurve,
      creditSpread: '0.004',
    });

    expect(portfolioResult.results).toHaveLength(3);
    expect(portfolioResult.metrics.count).toBe(3);
    expect(portfolioResult.metrics.totalDurationMs).toBeGreaterThan(0);
    expect(portfolioResult.metrics.p50).toBeGreaterThanOrEqual(0);
    expect(portfolioResult.metrics.p95).toBeGreaterThanOrEqual(
      portfolioResult.metrics.p50
    );
    expect(portfolioResult.metrics.p99).toBeGreaterThanOrEqual(
      portfolioResult.metrics.p95
    );
    expect(portfolioResult.metrics.throughputPerSec).toBeGreaterThan(0);

    // Cross-check aggregate sums against single-bond priceBond
    const single1 = priceBond(
      { ...bonds[0]!, settlementDate: '2024-06-15' },
      { mode: 'SPOT_CURVE', spotCurve, creditSpread: '0.004' }
    );
    const single2 = priceBond(
      { ...bonds[1]!, settlementDate: '2024-06-15' },
      { mode: 'SPOT_CURVE', spotCurve, creditSpread: '0.004' }
    );
    const single3 = priceBond(
      { ...bonds[2]!, settlementDate: '2024-06-15' },
      { mode: 'SPOT_CURVE', spotCurve, creditSpread: '0.01' }
    );

    const expectedDirtySum = single1.dirtyPrice
      .add(single2.dirtyPrice)
      .add(single3.dirtyPrice);
    expect(portfolioResult.totalDirtyPrice.eq(expectedDirtySum)).toBe(true);
  });
});
