import { compareUtcDates } from './calendar.js';
import { yearFraction } from './daycount.js';
import {
  Decimal,
  ONE,
  ZERO,
  exp,
  ln,
  toDecimal,
} from './decimal.js';
import {
  type BondScheduleInput,
  type CashFlowSchedule,
  type CouponFrequency,
  type SchedulePeriod,
  generateSchedule,
} from './schedule.js';

export type PricingErrorCode =
  | 'INVALID_SPOT_CURVE'
  | 'INVALID_TARGET_PRICE'
  | 'NO_FUTURE_CASH_FLOWS'
  | 'YTM_CONVERGENCE_ERROR'
  | 'INVALID_YIELD';

/**
 * Typed domain error thrown by the pricing engine and YTM solver.
 */
export class PricingError extends Error {
  public readonly code: PricingErrorCode;

  constructor(code: PricingErrorCode, message: string) {
    super(message);
    this.name = 'PricingError';
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface SpotCurvePoint {
  readonly tenorYears: Decimal | string | number;
  readonly zeroRate: Decimal | string | number;
}

export interface NormalizedSpotCurvePoint {
  readonly tenorYears: Decimal;
  readonly zeroRate: Decimal;
}

export type CompoundingFrequency = Exclude<CouponFrequency, 0>;

export interface FlatYieldPricingRequest {
  readonly mode: 'FLAT_YIELD';
  readonly ytm: Decimal | string | number;
  readonly compoundingFrequency?: CompoundingFrequency;
}

export interface SpotCurvePricingRequest {
  readonly mode: 'SPOT_CURVE';
  readonly spotCurve: ReadonlyArray<SpotCurvePoint>;
  readonly creditSpread?: Decimal | string | number;
}

export type PricingRequest = FlatYieldPricingRequest | SpotCurvePricingRequest;

export interface PricedCashFlow {
  readonly periodIndex: number;
  readonly accrualStart: string;
  readonly accrualEnd: string;
  readonly paymentDate: string;
  readonly timeToPaymentYears: Decimal;
  readonly couponRate: Decimal;
  readonly openingNotional: Decimal;
  readonly couponAmount: Decimal;
  readonly principalRedemption: Decimal;
  readonly totalCashFlow: Decimal;
  readonly remainingNotional: Decimal;
  readonly discountRate: Decimal;
  readonly discountFactor: Decimal;
  readonly presentValue: Decimal;
}

export interface BondPricingResult {
  readonly schedule: CashFlowSchedule;
  readonly dirtyPrice: Decimal;
  readonly cleanPrice: Decimal;
  readonly accruedInterest: Decimal;
  readonly dirtyPricePct: Decimal;
  readonly cleanPricePct: Decimal;
  readonly cashFlows: readonly PricedCashFlow[];
}

export interface YtmTarget {
  readonly cleanPrice?: Decimal | string | number;
  readonly dirtyPrice?: Decimal | string | number;
}

export interface SolveYtmOptions {
  readonly compoundingFrequency?: CompoundingFrequency;
  readonly tolerance?: Decimal | string | number;
  readonly maxNewtonIterations?: number;
  readonly maxBrentIterations?: number;
}

export interface YtmSolveResult {
  readonly ytm: Decimal;
  readonly method: 'NEWTON_RAPHSON' | 'BRENT';
  readonly iterations: number;
  readonly residual: Decimal;
  readonly dirtyPrice: Decimal;
  readonly cleanPrice: Decimal;
  readonly accruedInterest: Decimal;
}

const HUNDRED = toDecimal(100);
const DEFAULT_SOLVER_TOLERANCE = toDecimal('1e-14');
const BRENT_MIN_YIELD = toDecimal('-0.50');
const BRENT_MAX_YIELD = toDecimal('5.00');
const TWO = toDecimal(2);
const THREE = toDecimal(3);

function isCashFlowSchedule(
  bond: BondScheduleInput | CashFlowSchedule
): bond is CashFlowSchedule {
  return 'periods' in bond && Array.isArray(bond.periods);
}

export function resolveSchedule(
  bond: BondScheduleInput | CashFlowSchedule
): CashFlowSchedule {
  return isCashFlowSchedule(bond) ? bond : generateSchedule(bond);
}

/**
 * Computes Accrued Interest (AI) at settlementDate for a generated schedule.
 * AI = openingNotional * couponRate * yearFraction(accrualStart, settlementDate).
 * Returns 0 if frequency === 0 or settlementDate equals a coupon boundary date.
 */
export function computeAccruedInterest(schedule: CashFlowSchedule): Decimal {
  if (schedule.frequency === 0) {
    return ZERO;
  }

  const settlement = schedule.settlementDate;

  for (const period of schedule.periods) {
    if (compareUtcDates(settlement, period.accrualStart) === 0) {
      return ZERO;
    }
    if (compareUtcDates(settlement, period.accrualEnd) === 0) {
      return ZERO;
    }
    if (
      compareUtcDates(settlement, period.accrualStart) > 0 &&
      compareUtcDates(settlement, period.accrualEnd) < 0
    ) {
      const alphaAccrued = yearFraction(
        period.accrualStart,
        settlement,
        schedule.dayCountConvention
      );
      return period.openingNotional.mul(period.couponRate).mul(alphaAccrued);
    }
  }

  return ZERO;
}

/**
 * Normalizes and validates a spot zero-coupon curve, sorted ascending by tenorYears.
 */
export function normalizeSpotCurve(
  spotCurve: ReadonlyArray<SpotCurvePoint>
): readonly NormalizedSpotCurvePoint[] {
  if (spotCurve.length === 0) {
    throw new PricingError(
      'INVALID_SPOT_CURVE',
      'Spot zero-coupon curve must contain at least one point'
    );
  }

  const normalized: NormalizedSpotCurvePoint[] = spotCurve.map((pt, idx) => {
    let tenorYears: Decimal;
    let zeroRate: Decimal;
    try {
      tenorYears = toDecimal(pt.tenorYears);
      zeroRate = toDecimal(pt.zeroRate);
    } catch (err) {
      throw new PricingError(
        'INVALID_SPOT_CURVE',
        `Invalid spot curve entry at index ${idx}: ${err instanceof Error ? err.message : String(err)}`
      );
    }

    if (tenorYears.lte(ZERO)) {
      throw new PricingError(
        'INVALID_SPOT_CURVE',
        `Spot curve tenorYears must be strictly positive at index ${idx}, received: ${tenorYears.toString()}`
      );
    }

    return { tenorYears, zeroRate };
  });

  normalized.sort((a, b) => a.tenorYears.cmp(b.tenorYears));

  for (let i = 1; i < normalized.length; i++) {
    if (normalized[i]!.tenorYears.eq(normalized[i - 1]!.tenorYears)) {
      throw new PricingError(
        'INVALID_SPOT_CURVE',
        `Duplicate tenorYears in spot curve: ${normalized[i]!.tenorYears.toString()}`
      );
    }
  }

  return normalized;
}

/**
 * Interpolates a continuous zero rate at `t` using log-linear discount factor interpolation
 * (linear in r(T) * T = -ln DF(T)) with flat zero-rate extrapolation beyond endpoints.
 */
export function interpolateSpotRateLogLinear(
  curve: readonly NormalizedSpotCurvePoint[],
  t: Decimal
): Decimal {
  if (curve.length === 0) {
    throw new PricingError(
      'INVALID_SPOT_CURVE',
      'Spot curve cannot be empty'
    );
  }

  const first = curve[0]!;
  const last = curve[curve.length - 1]!;

  if (t.lte(ZERO)) {
    return first.zeroRate;
  }
  if (t.lte(first.tenorYears)) {
    return first.zeroRate;
  }
  if (t.gte(last.tenorYears)) {
    return last.zeroRate;
  }

  for (let i = 0; i < curve.length - 1; i++) {
    const p1 = curve[i]!;
    const p2 = curve[i + 1]!;
    if (t.eq(p1.tenorYears)) return p1.zeroRate;
    if (t.eq(p2.tenorYears)) return p2.zeroRate;
    if (t.gt(p1.tenorYears) && t.lt(p2.tenorYears)) {
      const w = t.sub(p1.tenorYears).div(p2.tenorYears.sub(p1.tenorYears));
      const rt1 = p1.zeroRate.mul(p1.tenorYears);
      const rt2 = p2.zeroRate.mul(p2.tenorYears);
      const interpolatedRt = ONE.sub(w).mul(rt1).add(w.mul(rt2));
      return interpolatedRt.div(t);
    }
  }

  return last.zeroRate;
}

function getFuturePeriods(schedule: CashFlowSchedule): readonly SchedulePeriod[] {
  return schedule.periods.filter(
    (p) => compareUtcDates(p.paymentDate, schedule.settlementDate) > 0
  );
}

function getEffectiveCompoundingFrequency(
  schedule: CashFlowSchedule,
  override?: CompoundingFrequency
): Decimal {
  if (override !== undefined) {
    return toDecimal(override);
  }
  return toDecimal(schedule.frequency === 0 ? 1 : schedule.frequency);
}

function evaluateFlatYieldPriceAndDerivative(
  futureFlows: ReadonlyArray<{
    readonly timeToPaymentYears: Decimal;
    readonly totalCashFlow: Decimal;
  }>,
  ytm: Decimal,
  compoundingFreq: Decimal
): { price: Decimal; derivative: Decimal } {
  const onePlusYOverF = ONE.add(ytm.div(compoundingFreq));
  if (onePlusYOverF.lte(ZERO)) {
    throw new PricingError(
      'INVALID_YIELD',
      `Yield ${ytm.toString()} is outside valid compounding domain (1 + y/f <= 0 for f = ${compoundingFreq.toString()})`
    );
  }

  let price = ZERO;
  let derivative = ZERO;

  const negRateFactor = ln(onePlusYOverF).mul(compoundingFreq).neg();
  const stepCache = new Map<string, Decimal>();
  let prevT: Decimal | null = null;
  let prevDf: Decimal | null = null;

  for (const flow of futureFlows) {
    const t = flow.timeToPaymentYears;
    const cf = flow.totalCashFlow;

    let df: Decimal;
    if (prevT !== null && prevDf !== null) {
      const deltaT = t.sub(prevT);
      const key = deltaT.toString();
      let stepDf = stepCache.get(key);
      if (stepDf === undefined) {
        stepDf = exp(negRateFactor.mul(deltaT));
        stepCache.set(key, stepDf);
      }
      df = prevDf.mul(stepDf);
    } else {
      df = exp(negRateFactor.mul(t));
    }

    prevT = t;
    prevDf = df;

    const pv = cf.mul(df);
    price = price.add(pv);

    // d/dy [CF * (1 + y/f)^(-t*f)] = -CF * t * (1 + y/f)^(-t*f - 1)
    const dDfDy = t.neg().mul(df).div(onePlusYOverF);
    derivative = derivative.add(cf.mul(dDfDy));
  }

  return { price, derivative };
}

/**
 * Evaluates a flat-yield price using precomputed cash-flow times and amounts.
 */
export function pricePrecomputedFlatYield(
  futureFlows: ReadonlyArray<{
    readonly timeToPaymentYears: Decimal;
    readonly totalCashFlow: Decimal;
  }>,
  ytm: Decimal,
  compoundingFreq: Decimal
): Decimal {
  return evaluateFlatYieldPriceAndDerivative(futureFlows, ytm, compoundingFreq)
    .price;
}

/**
 * Prices a bond schedule under either Flat Yield (YTM) mode or Spot Zero-Coupon Curve + Z-Spread mode.
 */
export function priceBond(
  bond: BondScheduleInput | CashFlowSchedule,
  request: PricingRequest
): BondPricingResult {
  const schedule = resolveSchedule(bond);
  const accruedInterest = computeAccruedInterest(schedule);
  const futurePeriods = getFuturePeriods(schedule);

  let dirtyPrice = ZERO;
  const cashFlows: PricedCashFlow[] = [];

  if (request.mode === 'FLAT_YIELD') {
    const ytm = toDecimal(request.ytm);
    const f = getEffectiveCompoundingFrequency(
      schedule,
      request.compoundingFrequency
    );
    const onePlusYOverF = ONE.add(ytm.div(f));
    if (onePlusYOverF.lte(ZERO)) {
      throw new PricingError(
        'INVALID_YIELD',
        `Yield ${ytm.toString()} violates 1 + y/f > 0 for compounding frequency ${f.toString()}`
      );
    }

    const negRateFactor = ln(onePlusYOverF).mul(f).neg();
    const stepCache = new Map<string, Decimal>();
    let prevT: Decimal | null = null;
    let prevDf: Decimal | null = null;

    for (const period of futurePeriods) {
      const t = yearFraction(
        schedule.settlementDate,
        period.paymentDate,
        schedule.dayCountConvention
      );
      let df: Decimal;
      if (prevT !== null && prevDf !== null) {
        const deltaT = t.sub(prevT);
        const key = deltaT.toString();
        let stepDf = stepCache.get(key);
        if (stepDf === undefined) {
          stepDf = exp(negRateFactor.mul(deltaT));
          stepCache.set(key, stepDf);
        }
        df = prevDf.mul(stepDf);
      } else {
        df = exp(negRateFactor.mul(t));
      }
      prevT = t;
      prevDf = df;

      const pv = period.totalCashFlow.mul(df);
      dirtyPrice = dirtyPrice.add(pv);

      cashFlows.push({
        periodIndex: period.periodIndex,
        accrualStart: period.accrualStart,
        accrualEnd: period.accrualEnd,
        paymentDate: period.paymentDate,
        timeToPaymentYears: t,
        couponRate: period.couponRate,
        openingNotional: period.openingNotional,
        couponAmount: period.couponAmount,
        principalRedemption: period.principalRedemption,
        totalCashFlow: period.totalCashFlow,
        remainingNotional: period.remainingNotional,
        discountRate: ytm,
        discountFactor: df,
        presentValue: pv,
      });
    }
  } else {
    const curve = normalizeSpotCurve(request.spotCurve);
    const spread =
      request.creditSpread !== undefined ? toDecimal(request.creditSpread) : ZERO;

    // Precompute segment slopes for log-linear DF interpolation:
    // On segment [T_k, T_{k+1}], -(r(t)+s)*t is linear with slope -(slope_k + s),
    // allowing step multiplication across cash flows in the same curve segment.
    const segmentSlopes: Decimal[] = [curve[0]!.zeroRate.add(spread).neg()];
    for (let k = 0; k < curve.length - 1; k++) {
      const p1 = curve[k]!;
      const p2 = curve[k + 1]!;
      const segSlope = p2.zeroRate
        .mul(p2.tenorYears)
        .sub(p1.zeroRate.mul(p1.tenorYears))
        .div(p2.tenorYears.sub(p1.tenorYears));
      segmentSlopes.push(segSlope.add(spread).neg());
    }
    segmentSlopes.push(
      curve[curve.length - 1]!.zeroRate.add(spread).neg()
    );

    const findSegment = (t: Decimal): number => {
      if (t.lte(curve[0]!.tenorYears)) return 0;
      for (let k = 0; k < curve.length - 1; k++) {
        if (t.lte(curve[k + 1]!.tenorYears)) return k + 1;
      }
      return curve.length;
    };

    const stepCache = new Map<string, Decimal>();
    let prevT: Decimal | null = null;
    let prevSeg = -1;
    let prevDf: Decimal | null = null;

    for (const period of futurePeriods) {
      const t = yearFraction(
        schedule.settlementDate,
        period.paymentDate,
        schedule.dayCountConvention
      );
      const seg = findSegment(t);
      const zeroRate = interpolateSpotRateLogLinear(curve, t);
      const effectiveRate = zeroRate.add(spread);

      let df: Decimal;
      if (prevT !== null && prevDf !== null && seg === prevSeg) {
        const deltaT = t.sub(prevT);
        const key = `${seg}:${deltaT.toString()}`;
        let stepDf = stepCache.get(key);
        if (stepDf === undefined) {
          stepDf = exp(segmentSlopes[seg]!.mul(deltaT));
          stepCache.set(key, stepDf);
        }
        df = prevDf.mul(stepDf);
      } else {
        df = exp(effectiveRate.mul(t).neg());
      }
      prevT = t;
      prevSeg = seg;
      prevDf = df;

      const pv = period.totalCashFlow.mul(df);
      dirtyPrice = dirtyPrice.add(pv);

      cashFlows.push({
        periodIndex: period.periodIndex,
        accrualStart: period.accrualStart,
        accrualEnd: period.accrualEnd,
        paymentDate: period.paymentDate,
        timeToPaymentYears: t,
        couponRate: period.couponRate,
        openingNotional: period.openingNotional,
        couponAmount: period.couponAmount,
        principalRedemption: period.principalRedemption,
        totalCashFlow: period.totalCashFlow,
        remainingNotional: period.remainingNotional,
        discountRate: effectiveRate,
        discountFactor: df,
        presentValue: pv,
      });
    }
  }

  const cleanPrice = dirtyPrice.sub(accruedInterest);
  const dirtyPricePct = dirtyPrice.div(schedule.faceValue).mul(HUNDRED);
  const cleanPricePct = cleanPrice.div(schedule.faceValue).mul(HUNDRED);

  return {
    schedule,
    dirtyPrice,
    cleanPrice,
    accruedInterest,
    dirtyPricePct,
    cleanPricePct,
    cashFlows,
  };
}

/**
 * Brent's method root-finder in pure 50-digit Decimal arithmetic.
 */
function brentSolve(
  fn: (y: Decimal) => Decimal,
  lower: Decimal,
  upper: Decimal,
  tol: Decimal,
  maxIterations: number
): { root: Decimal; residual: Decimal; iterations: number } {
  let a = lower;
  let b = upper;
  let fa = fn(a);
  let fb = fn(b);

  if (fa.abs().lte(tol)) {
    return { root: a, residual: fa, iterations: 0 };
  }
  if (fb.abs().lte(tol)) {
    return { root: b, residual: fb, iterations: 0 };
  }

  if (fa.mul(fb).gt(ZERO)) {
    throw new PricingError(
      'YTM_CONVERGENCE_ERROR',
      `Brent bracket [${lower.toString()}, ${upper.toString()}] does not bracket a root (f(a)=${fa.toString()}, f(b)=${fb.toString()})`
    );
  }

  let c = a;
  let fc = fa;
  let d = b.sub(a);
  let e = d;

  for (let iter = 1; iter <= maxIterations; iter++) {
    if (fb.mul(fc).gt(ZERO)) {
      c = a;
      fc = fa;
      d = b.sub(a);
      e = d;
    }

    if (fc.abs().lt(fb.abs())) {
      a = b;
      b = c;
      c = a;
      fa = fb;
      fb = fc;
      fc = fa;
    }

    const tolAct = TWO.mul(toDecimal('1e-45')).mul(b.abs()).add(tol.div(TWO));
    const m = c.sub(b).div(TWO);

    if (m.abs().lte(tolAct) || fb.abs().lte(tol)) {
      return { root: b, residual: fb, iterations: iter };
    }

    if (e.abs().gte(tolAct) && fa.abs().gt(fb.abs())) {
      const s = fb.div(fa);
      let p: Decimal;
      let q: Decimal;

      if (a.eq(c)) {
        // Secant step
        p = TWO.mul(m).mul(s);
        q = ONE.sub(s);
      } else {
        // Inverse quadratic interpolation
        const qVal = fa.div(fc);
        const rVal = fb.div(fc);
        p = s.mul(
          TWO.mul(m).mul(qVal).mul(qVal.sub(rVal)).sub(b.sub(a).mul(rVal.sub(ONE)))
        );
        q = qVal.sub(ONE).mul(rVal.sub(ONE)).mul(s.sub(ONE));
      }

      if (p.gt(ZERO)) {
        q = q.neg();
      } else {
        p = p.neg();
      }

      const cond1 = TWO.mul(p).lt(
        THREE.mul(m).mul(q).sub(tolAct.mul(q).abs())
      );
      const cond2 = p.lt(e.mul(q).div(TWO).abs());

      if (cond1 && cond2) {
        e = d;
        d = p.div(q);
      } else {
        d = m;
        e = m;
      }
    } else {
      d = m;
      e = m;
    }

    a = b;
    fa = fb;

    if (d.abs().gt(tolAct)) {
      b = b.add(d);
    } else {
      b = b.add(m.gte(ZERO) ? tolAct : tolAct.neg());
    }

    fb = fn(b);
  }

  return { root: b, residual: fb, iterations: maxIterations };
}

/**
 * Solves for annual Yield-to-Maturity given a target cleanPrice or dirtyPrice.
 * Uses analytical Newton-Raphson guarded by Brent's method fallback on [-0.50, 5.00].
 */
export function solveYTM(
  bond: BondScheduleInput | CashFlowSchedule,
  target: YtmTarget,
  options: SolveYtmOptions = {}
): YtmSolveResult {
  const hasClean = target.cleanPrice !== undefined;
  const hasDirty = target.dirtyPrice !== undefined;
  if (hasClean === hasDirty) {
    throw new PricingError(
      'INVALID_TARGET_PRICE',
      'Specify exactly one of target.cleanPrice or target.dirtyPrice'
    );
  }

  const schedule = resolveSchedule(bond);
  const accruedInterest = computeAccruedInterest(schedule);
  const futurePeriods = getFuturePeriods(schedule);

  if (futurePeriods.length === 0) {
    throw new PricingError(
      'NO_FUTURE_CASH_FLOWS',
      `No future cash flows remain after settlementDate (${schedule.settlementDate})`
    );
  }

  const targetDirtyPrice = hasDirty
    ? toDecimal(target.dirtyPrice!)
    : toDecimal(target.cleanPrice!).add(accruedInterest);
  const targetCleanPrice = targetDirtyPrice.sub(accruedInterest);

  if (targetDirtyPrice.lte(ZERO)) {
    throw new PricingError(
      'INVALID_TARGET_PRICE',
      `Target dirty price must be strictly positive, received: ${targetDirtyPrice.toString()}`
    );
  }

  const futureFlows = futurePeriods.map((p) => ({
    timeToPaymentYears: yearFraction(
      schedule.settlementDate,
      p.paymentDate,
      schedule.dayCountConvention
    ),
    totalCashFlow: p.totalCashFlow,
  }));

  let totalUndiscounted = ZERO;
  let weightedTimeSum = ZERO;
  for (const flow of futureFlows) {
    totalUndiscounted = totalUndiscounted.add(flow.totalCashFlow);
    weightedTimeSum = weightedTimeSum.add(
      flow.totalCashFlow.mul(flow.timeToPaymentYears)
    );
  }

  if (totalUndiscounted.lte(ZERO)) {
    throw new PricingError(
      'NO_FUTURE_CASH_FLOWS',
      'Total undiscounted future cash flows must be strictly positive'
    );
  }

  const f = getEffectiveCompoundingFrequency(
    schedule,
    options.compoundingFrequency
  );
  const tolerance =
    options.tolerance !== undefined
      ? toDecimal(options.tolerance)
      : DEFAULT_SOLVER_TOLERANCE;
  const maxNewtonIterations = options.maxNewtonIterations ?? 40;
  const maxBrentIterations = options.maxBrentIterations ?? 200;

  // Smart initial guess using weighted average duration proxy:
  // y_0 = f * ((sum(CF) / P_target)^(1 / (t_bar * f)) - 1)
  const avgTime = weightedTimeSum.div(totalUndiscounted);
  let yGuess = schedule.baseCouponRate;
  if (avgTime.gt(ZERO)) {
    const ratio = totalUndiscounted.div(targetDirtyPrice);
    const exponent = ONE.div(avgTime.mul(f));
    const approx = f.mul(exp(ln(ratio).mul(exponent)).sub(ONE));
    if (approx.isFinite()) {
      yGuess = approx;
    }
  }

  // Clamp initial guess strictly inside valid domain and reasonable search window
  const minValidDomain = f.neg().add(toDecimal('1e-6'));
  const newtonMin = Decimal.max(BRENT_MIN_YIELD, minValidDomain);
  if (yGuess.lt(newtonMin)) yGuess = newtonMin.add(toDecimal('0.01'));
  if (yGuess.gt(BRENT_MAX_YIELD)) yGuess = BRENT_MAX_YIELD.sub(toDecimal('0.01'));

  // 1. Try safeguarded Newton-Raphson
  let y = yGuess;
  let convergedNewton = false;
  let newtonIter = 0;
  let lastResidual = ZERO;

  for (let iter = 1; iter <= maxNewtonIterations; iter++) {
    newtonIter = iter;
    const { price, derivative } = evaluateFlatYieldPriceAndDerivative(
      futureFlows,
      y,
      f
    );
    const diff = price.sub(targetDirtyPrice);
    lastResidual = diff;

    if (diff.abs().lte(tolerance)) {
      convergedNewton = true;
      break;
    }

    if (derivative.abs().lte(toDecimal('1e-30'))) {
      break;
    }

    const step = diff.div(derivative);
    const nextY = y.sub(step);

    // Guard against stepping outside [-0.50, 5.00] or invalid domain
    if (
      nextY.lt(BRENT_MIN_YIELD) ||
      nextY.gt(BRENT_MAX_YIELD) ||
      ONE.add(nextY.div(f)).lte(ZERO)
    ) {
      break;
    }

    y = nextY;
    if (step.abs().lte(tolerance)) {
      const check = evaluateFlatYieldPriceAndDerivative(futureFlows, y, f);
      lastResidual = check.price.sub(targetDirtyPrice);
      if (lastResidual.abs().lte(tolerance)) {
        convergedNewton = true;
        break;
      }
    }
  }

  if (convergedNewton) {
    return {
      ytm: y,
      method: 'NEWTON_RAPHSON',
      iterations: newtonIter,
      residual: lastResidual,
      dirtyPrice: targetDirtyPrice,
      cleanPrice: targetCleanPrice,
      accruedInterest,
    };
  }

  // 2. Fallback to Brent's method on [-0.50, 5.00]
  const objective = (candidateY: Decimal): Decimal => {
    const { price } = evaluateFlatYieldPriceAndDerivative(
      futureFlows,
      candidateY,
      f
    );
    return price.sub(targetDirtyPrice);
  };

  let low = BRENT_MIN_YIELD;
  let high = BRENT_MAX_YIELD;

  // Ensure bracket covers root if target yield lies slightly outside default [-0.50, 5.00]
  let fLow = objective(low);
  let fHigh = objective(high);

  if (fLow.mul(fHigh).gt(ZERO)) {
    // Expand upper bound up to 50.0 (5000%) or lower bound near -f if needed
    if (fHigh.gt(ZERO)) {
      for (const candidateHigh of [toDecimal(10), toDecimal(25), toDecimal(50)]) {
        const val = objective(candidateHigh);
        high = candidateHigh;
        fHigh = val;
        if (fLow.mul(fHigh).lte(ZERO)) break;
      }
    } else if (fLow.lt(ZERO)) {
      const domainFloor = f.neg().add(toDecimal('0.001'));
      const candidates = [
        toDecimal('-0.75'),
        toDecimal('-0.90'),
        toDecimal('-0.99'),
        domainFloor,
      ].filter((c) => c.gt(f.neg()) && c.lt(low));
      for (const candidateLow of candidates) {
        const val = objective(candidateLow);
        low = candidateLow;
        fLow = val;
        if (fLow.mul(fHigh).lte(ZERO)) break;
      }
    }
  }

  const brentResult = brentSolve(
    objective,
    low,
    high,
    tolerance,
    maxBrentIterations
  );

  return {
    ytm: brentResult.root,
    method: 'BRENT',
    iterations: brentResult.iterations,
    residual: brentResult.residual,
    dirtyPrice: targetDirtyPrice,
    cleanPrice: targetCleanPrice,
    accruedInterest,
  };
}
