import { Decimal } from './decimal.js';
import { type BondScheduleInput, type CashFlowSchedule, type CouponFrequency } from './schedule.js';
export type PricingErrorCode = 'INVALID_SPOT_CURVE' | 'INVALID_TARGET_PRICE' | 'NO_FUTURE_CASH_FLOWS' | 'YTM_CONVERGENCE_ERROR' | 'INVALID_YIELD';
/**
 * Typed domain error thrown by the pricing engine and YTM solver.
 */
export declare class PricingError extends Error {
    readonly code: PricingErrorCode;
    constructor(code: PricingErrorCode, message: string);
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
export declare function resolveSchedule(bond: BondScheduleInput | CashFlowSchedule): CashFlowSchedule;
/**
 * Computes Accrued Interest (AI) at settlementDate for a generated schedule.
 * AI = openingNotional * couponRate * yearFraction(accrualStart, settlementDate).
 * Returns 0 if frequency === 0 or settlementDate equals a coupon boundary date.
 */
export declare function computeAccruedInterest(schedule: CashFlowSchedule): Decimal;
/**
 * Normalizes and validates a spot zero-coupon curve, sorted ascending by tenorYears.
 */
export declare function normalizeSpotCurve(spotCurve: ReadonlyArray<SpotCurvePoint>): readonly NormalizedSpotCurvePoint[];
/**
 * Interpolates a continuous zero rate at `t` using log-linear discount factor interpolation
 * (linear in r(T) * T = -ln DF(T)) with flat zero-rate extrapolation beyond endpoints.
 */
export declare function interpolateSpotRateLogLinear(curve: readonly NormalizedSpotCurvePoint[], t: Decimal): Decimal;
/**
 * Evaluates a flat-yield price using precomputed cash-flow times and amounts.
 */
export declare function pricePrecomputedFlatYield(futureFlows: ReadonlyArray<{
    readonly timeToPaymentYears: Decimal;
    readonly totalCashFlow: Decimal;
}>, ytm: Decimal, compoundingFreq: Decimal): Decimal;
/**
 * Prices a bond schedule under either Flat Yield (YTM) mode or Spot Zero-Coupon Curve + Z-Spread mode.
 */
export declare function priceBond(bond: BondScheduleInput | CashFlowSchedule, request: PricingRequest): BondPricingResult;
/**
 * Solves for annual Yield-to-Maturity given a target cleanPrice or dirtyPrice.
 * Uses analytical Newton-Raphson guarded by Brent's method fallback on [-0.50, 5.00].
 */
export declare function solveYTM(bond: BondScheduleInput | CashFlowSchedule, target: YtmTarget, options?: SolveYtmOptions): YtmSolveResult;
//# sourceMappingURL=pricer.d.ts.map