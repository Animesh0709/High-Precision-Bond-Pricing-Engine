import { Decimal, ONE, ZERO, toDecimal } from './decimal.js';
import {
  type BondPricingResult,
  type CompoundingFrequency,
  PricingError,
  type PricingRequest,
  priceBond,
  pricePrecomputedFlatYield,
  resolveSchedule,
} from './pricer.js';
import {
  type BondScheduleInput,
  type CashFlowSchedule,
} from './schedule.js';

export const STANDARD_SHOCK_BPS: readonly number[] = [
  -200,
  -100,
  -50,
  -25,
  -10,
  10,
  25,
  50,
  100,
  200,
] as const;

export interface YieldShockRow {
  readonly shockBps: number;
  readonly deltaY: Decimal;
  readonly shockedYield: Decimal;
  readonly repricedDirtyPrice: Decimal;
  readonly repricedCleanPrice: Decimal;
  readonly exactDeltaP: Decimal;
  readonly exactDeltaPct: Decimal;
  readonly firstOrderDeltaP: Decimal;
  readonly secondOrderDeltaP: Decimal;
  readonly firstOrderError: Decimal;
  readonly secondOrderError: Decimal;
  readonly arcElasticity: Decimal | null;
}

export interface RiskMetricsResult {
  readonly pricing: BondPricingResult;
  readonly yieldOrSpread: Decimal;
  readonly compoundingFrequency: Decimal | null;
  readonly macaulayDuration: Decimal;
  readonly modifiedDuration: Decimal;
  readonly convexity: Decimal;
  readonly dv01: Decimal;
  readonly signedPriceChange1bp: Decimal;
  readonly pointElasticity: Decimal;
  readonly shockTable: readonly YieldShockRow[];
}

export interface RiskOptions {
  readonly shockBps?: readonly number[];
}

const HUNDRED = toDecimal(100);
const BPS_DIVISOR = toDecimal(10000);
const ONE_BP = toDecimal('0.0001');
const HALF = toDecimal('0.5');

function resolveCompoundingFreq(
  schedule: CashFlowSchedule,
  override?: CompoundingFrequency
): Decimal {
  if (override !== undefined) {
    return toDecimal(override);
  }
  return toDecimal(schedule.frequency === 0 ? 1 : schedule.frequency);
}

/**
 * Computes exact Macaulay Duration, Modified Duration, Convexity, DV01,
 * Point Elasticity, and a full repricing + Taylor approximation shock table
 * with Arc Elasticity across yield shifts.
 */
export function computeRiskMetrics(
  bond: BondScheduleInput | CashFlowSchedule,
  request: PricingRequest,
  options: RiskOptions = {}
): RiskMetricsResult {
  const schedule = resolveSchedule(bond);
  const pricing = priceBond(schedule, request);

  if (pricing.dirtyPrice.lte(ZERO) || pricing.cashFlows.length === 0) {
    throw new PricingError(
      'NO_FUTURE_CASH_FLOWS',
      'Cannot compute duration/convexity when dirtyPrice <= 0 or no future cash flows exist'
    );
  }

  const shockBpsList = options.shockBps ?? STANDARD_SHOCK_BPS;

  if (request.mode === 'FLAT_YIELD') {
    const y = toDecimal(request.ytm);
    const f = resolveCompoundingFreq(schedule, request.compoundingFrequency);
    const onePlusYOverF = ONE.add(y.div(f));
    const oneOverF = ONE.div(f);

    let weightedTimePv = ZERO;
    let secondMomentPv = ZERO;

    for (const cf of pricing.cashFlows) {
      const t = cf.timeToPaymentYears;
      const pv = cf.presentValue;
      weightedTimePv = weightedTimePv.add(t.mul(pv));
      secondMomentPv = secondMomentPv.add(t.mul(t.add(oneOverF)).mul(pv));
    }

    // D_mac = sum(t_i * PV_i) / P_dirty
    const macaulayDuration = weightedTimePv.div(pricing.dirtyPrice);
    // D_mod = D_mac / (1 + y/f) = -(1/P_dirty) * dP/dy
    const modifiedDuration = macaulayDuration.div(onePlusYOverF);
    // C = (1 / P_dirty) * d^2P/dy^2 = sum(t_i*(t_i + 1/f)*PV_i) / (P_dirty * (1 + y/f)^2)
    const convexity = secondMomentPv.div(
      pricing.dirtyPrice.mul(onePlusYOverF).mul(onePlusYOverF)
    );

    // Exact DV01: price drop for a +1bp (+0.0001) yield shift
    const repriced1bpDirty = pricePrecomputedFlatYield(
      pricing.cashFlows,
      y.add(ONE_BP),
      f
    );
    const signedPriceChange1bp = repriced1bpDirty.sub(pricing.dirtyPrice);
    const dv01 = pricing.dirtyPrice.sub(repriced1bpDirty);

    // Point elasticity: epsilon_y = -D_mod * y
    const pointElasticity = modifiedDuration.neg().mul(y);

    const shockTable: YieldShockRow[] = [];
    for (const bps of shockBpsList) {
      const deltaY = toDecimal(bps).div(BPS_DIVISOR);
      const shockedYield = y.add(deltaY);
      const repricedDirtyPrice = pricePrecomputedFlatYield(
        pricing.cashFlows,
        shockedYield,
        f
      );
      const repricedCleanPrice = repricedDirtyPrice.sub(pricing.accruedInterest);

      const exactDeltaP = repricedDirtyPrice.sub(pricing.dirtyPrice);
      const exactDeltaPct = exactDeltaP.div(pricing.dirtyPrice).mul(HUNDRED);

      // 1st-order: -D_mod * P * deltaY
      const firstOrderDeltaP = modifiedDuration
        .neg()
        .mul(pricing.dirtyPrice)
        .mul(deltaY);

      // 2nd-order: (-D_mod * deltaY + 0.5 * C * deltaY^2) * P
      const secondOrderDeltaP = firstOrderDeltaP.add(
        HALF.mul(convexity).mul(deltaY).mul(deltaY).mul(pricing.dirtyPrice)
      );

      const firstOrderError = firstOrderDeltaP.sub(exactDeltaP);
      const secondOrderError = secondOrderDeltaP.sub(exactDeltaP);

      // Arc elasticity: ((P1 - P0) / (P1 + P0)) * ((y1 + y0) / (y1 - y0))
      let arcElasticity: Decimal | null = null;
      const ySum = shockedYield.add(y);
      const pSum = repricedDirtyPrice.add(pricing.dirtyPrice);
      if (!deltaY.eq(ZERO) && !ySum.eq(ZERO) && !pSum.eq(ZERO)) {
        arcElasticity = exactDeltaP.div(pSum).mul(ySum.div(deltaY));
      }

      shockTable.push({
        shockBps: bps,
        deltaY,
        shockedYield,
        repricedDirtyPrice,
        repricedCleanPrice,
        exactDeltaP,
        exactDeltaPct,
        firstOrderDeltaP,
        secondOrderDeltaP,
        firstOrderError,
        secondOrderError,
        arcElasticity,
      });
    }

    return {
      pricing,
      yieldOrSpread: y,
      compoundingFrequency: f,
      macaulayDuration,
      modifiedDuration,
      convexity,
      dv01,
      signedPriceChange1bp,
      pointElasticity,
      shockTable,
    };
  }

  // SPOT_CURVE mode: continuous compounding sensitivities w.r.t. parallel z-spread shift
  const baseSpread =
    request.creditSpread !== undefined ? toDecimal(request.creditSpread) : ZERO;

  let weightedTimePv = ZERO;
  let weightedTimeSqPv = ZERO;
  let weightedDiscountRatePv = ZERO;

  for (const cf of pricing.cashFlows) {
    const t = cf.timeToPaymentYears;
    const pv = cf.presentValue;
    weightedTimePv = weightedTimePv.add(t.mul(pv));
    weightedTimeSqPv = weightedTimeSqPv.add(t.mul(t).mul(pv));
    weightedDiscountRatePv = weightedDiscountRatePv.add(
      cf.discountRate.mul(pv)
    );
  }

  const macaulayDuration = weightedTimePv.div(pricing.dirtyPrice);
  // Under continuous discounting DF(t) = exp(-(r(t) + s) * t), D_mod = D_mac
  const modifiedDuration = macaulayDuration;
  const convexity = weightedTimeSqPv.div(pricing.dirtyPrice);
  const effectiveYield = weightedDiscountRatePv.div(pricing.dirtyPrice);

  const repriced1bp = priceBond(schedule, {
    mode: 'SPOT_CURVE',
    spotCurve: request.spotCurve,
    creditSpread: baseSpread.add(ONE_BP),
  });
  const signedPriceChange1bp = repriced1bp.dirtyPrice.sub(pricing.dirtyPrice);
  const dv01 = pricing.dirtyPrice.sub(repriced1bp.dirtyPrice);
  const pointElasticity = modifiedDuration.neg().mul(effectiveYield);

  const shockTable: YieldShockRow[] = [];
  for (const bps of shockBpsList) {
    const deltaY = toDecimal(bps).div(BPS_DIVISOR);
    const shockedSpread = baseSpread.add(deltaY);
    const shockedYield = effectiveYield.add(deltaY);
    const shocked = priceBond(schedule, {
      mode: 'SPOT_CURVE',
      spotCurve: request.spotCurve,
      creditSpread: shockedSpread,
    });

    const exactDeltaP = shocked.dirtyPrice.sub(pricing.dirtyPrice);
    const exactDeltaPct = exactDeltaP.div(pricing.dirtyPrice).mul(HUNDRED);
    const firstOrderDeltaP = modifiedDuration
      .neg()
      .mul(pricing.dirtyPrice)
      .mul(deltaY);
    const secondOrderDeltaP = firstOrderDeltaP.add(
      HALF.mul(convexity).mul(deltaY).mul(deltaY).mul(pricing.dirtyPrice)
    );

    const ySum = shockedYield.add(effectiveYield);
    const pSum = shocked.dirtyPrice.add(pricing.dirtyPrice);
    let arcElasticity: Decimal | null = null;
    if (!deltaY.eq(ZERO) && !ySum.eq(ZERO) && !pSum.eq(ZERO)) {
      arcElasticity = exactDeltaP.div(pSum).mul(ySum.div(deltaY));
    }

    shockTable.push({
      shockBps: bps,
      deltaY,
      shockedYield,
      repricedDirtyPrice: shocked.dirtyPrice,
      repricedCleanPrice: shocked.cleanPrice,
      exactDeltaP,
      exactDeltaPct,
      firstOrderDeltaP,
      secondOrderDeltaP,
      firstOrderError: firstOrderDeltaP.sub(exactDeltaP),
      secondOrderError: secondOrderDeltaP.sub(exactDeltaP),
      arcElasticity,
    });
  }

  return {
    pricing,
    yieldOrSpread: baseSpread,
    compoundingFrequency: null,
    macaulayDuration,
    modifiedDuration,
    convexity,
    dv01,
    signedPriceChange1bp,
    pointElasticity,
    shockTable,
  };
}
