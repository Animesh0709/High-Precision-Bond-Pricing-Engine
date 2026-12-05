import { Decimal } from './decimal.js';
import { type BondPricingResult, type PricingRequest } from './pricer.js';
import { type BondScheduleInput, type CashFlowSchedule } from './schedule.js';
export declare const STANDARD_SHOCK_BPS: readonly number[];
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
/**
 * Computes exact Macaulay Duration, Modified Duration, Convexity, DV01,
 * Point Elasticity, and a full repricing + Taylor approximation shock table
 * with Arc Elasticity across yield shifts.
 */
export declare function computeRiskMetrics(bond: BondScheduleInput | CashFlowSchedule, request: PricingRequest, options?: RiskOptions): RiskMetricsResult;
//# sourceMappingURL=risk.d.ts.map