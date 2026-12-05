import { describe, expect, it } from 'vitest';
import { toDecimal } from '../../src/core/decimal.js';
import { priceBond } from '../../src/core/pricer.js';
import { STANDARD_SHOCK_BPS, computeRiskMetrics } from '../../src/core/risk.js';
import { type BondScheduleInput } from '../../src/core/schedule.js';

const BENCHMARK_BOND: BondScheduleInput = {
  issueDate: '2024-01-15',
  maturityDate: '2029-01-15',
  settlementDate: '2024-01-15',
  faceValue: '1000',
  couponRate: '0.075',
  frequency: 2,
  dayCountConvention: '30/360',
  rollConvention: 'UNADJUSTED',
};

describe('core/risk (duration, convexity, DV01, elasticity)', () => {
  it('computes exact Macaulay duration, Modified duration, Convexity, and DV01', () => {
    const ytm = toDecimal('0.08');
    const risk = computeRiskMetrics(BENCHMARK_BOND, {
      mode: 'FLAT_YIELD',
      ytm,
    });

    // Verify D_mod = D_mac / (1 + y/f)
    expect(
      risk.modifiedDuration
        .sub(risk.macaulayDuration.div(toDecimal('1.04')))
        .abs()
        .lt('1e-45')
    ).toBe(true);

    // Cross-check Modified Duration and Convexity against ultra-fine central finite differences
    const h = toDecimal('1e-7');
    const p0 = risk.pricing.dirtyPrice;
    const pUp = priceBond(BENCHMARK_BOND, {
      mode: 'FLAT_YIELD',
      ytm: ytm.add(h),
    }).dirtyPrice;
    const pDown = priceBond(BENCHMARK_BOND, {
      mode: 'FLAT_YIELD',
      ytm: ytm.sub(h),
    }).dirtyPrice;

    const fdModDur = pDown.sub(pUp).div(p0.mul(h).mul(2));
    const fdConvexity = pUp.add(pDown).sub(p0.mul(2)).div(p0.mul(h).mul(h));

    expect(risk.modifiedDuration.sub(fdModDur).abs().lt('1e-10')).toBe(true);
    expect(risk.convexity.sub(fdConvexity).abs().lt('1e-8')).toBe(true);

    // DV01 = exact P(y) - P(y + 1bp), positive and close to D_mod * P * 0.0001
    expect(risk.dv01.gt(0)).toBe(true);
    expect(risk.signedPriceChange1bp.eq(risk.dv01.neg())).toBe(true);
    const approxDv01 = risk.modifiedDuration.mul(p0).mul('0.0001');
    expect(risk.dv01.sub(approxDv01).abs().div(risk.dv01).lt('0.001')).toBe(
      true
    );
  });

  it('computes point elasticity and 10-point shock table with arc elasticity and Taylor error reduction', () => {
    const risk = computeRiskMetrics(BENCHMARK_BOND, {
      mode: 'FLAT_YIELD',
      ytm: '0.08',
    });

    // Point elasticity: -D_mod * y
    const expectedPoint = risk.modifiedDuration.neg().mul('0.08');
    expect(risk.pointElasticity.sub(expectedPoint).abs().lt('1e-45')).toBe(true);
    expect(risk.pointElasticity.lt(0)).toBe(true);

    expect(risk.shockTable).toHaveLength(STANDARD_SHOCK_BPS.length);
    expect(risk.shockTable.map((r) => r.shockBps)).toEqual([
      -200, -100, -50, -25, -10, 10, 25, 50, 100, 200,
    ]);

    for (const row of risk.shockTable) {
      // Positive convexity guarantees 1st-order Taylor underestimates exact price (approx < exact -> error < 0)
      expect(row.firstOrderError.lt(0)).toBe(true);
      // 2nd-order Duration + Convexity approximation is dramatically closer than 1st-order
      expect(row.secondOrderError.abs().lt(row.firstOrderError.abs())).toBe(true);
      expect(row.arcElasticity).not.toBeNull();
      // For small shocks (+/-10bps), arc elasticity is very close to point elasticity
      if (Math.abs(row.shockBps) === 10) {
        expect(
          row.arcElasticity!.sub(risk.pointElasticity).abs().lt('0.02')
        ).toBe(true);
      }
    }
  });

  it('satisfies Macaulay duration === T for zero-coupon bonds', () => {
    const zcb: BondScheduleInput = {
      issueDate: '2024-01-15',
      maturityDate: '2031-01-15',
      settlementDate: '2024-01-15',
      faceValue: '1000',
      couponRate: '0',
      frequency: 0,
      dayCountConvention: '30/360',
      rollConvention: 'UNADJUSTED',
    };

    const risk = computeRiskMetrics(zcb, { mode: 'FLAT_YIELD', ytm: '0.065' });
    expect(risk.macaulayDuration.sub(toDecimal(7)).abs().lt('1e-45')).toBe(true);
    expect(
      risk.modifiedDuration
        .sub(toDecimal(7).div('1.065'))
        .abs()
        .lt('1e-45')
    ).toBe(true);
  });

  it('supports Spot Curve + Z-Spread sensitivity analysis', () => {
    const curve = [
      { tenorYears: '1', zeroRate: '0.05' },
      { tenorYears: '5', zeroRate: '0.065' },
    ];
    const risk = computeRiskMetrics(BENCHMARK_BOND, {
      mode: 'SPOT_CURVE',
      spotCurve: curve,
      creditSpread: '0.01',
    });

    expect(risk.macaulayDuration.gt(0)).toBe(true);
    expect(risk.modifiedDuration.eq(risk.macaulayDuration)).toBe(true);
    expect(risk.convexity.gt(0)).toBe(true);
    expect(risk.dv01.gt(0)).toBe(true);
    expect(risk.shockTable).toHaveLength(10);
  });
});
