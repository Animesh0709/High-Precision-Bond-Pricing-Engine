import { type DateInput, type HolidaySet } from '../core/calendar.js';
import { type Decimal, type DecimalInput } from '../core/decimal.js';
import { type BondPricingResult, type CompoundingFrequency, type SpotCurvePoint } from '../core/pricer.js';
import { type BondScheduleInput } from '../core/schedule.js';
export interface PortfolioBondInput extends Omit<BondScheduleInput, 'settlementDate'> {
    readonly id?: string;
    readonly settlementDate?: DateInput;
    readonly ytm?: DecimalInput;
    readonly creditSpread?: DecimalInput;
    readonly compoundingFrequency?: CompoundingFrequency;
}
export interface PortfolioMarketData {
    readonly settlementDate?: DateInput;
    readonly flatYield?: DecimalInput;
    readonly spotCurve?: ReadonlyArray<SpotCurvePoint>;
    readonly creditSpread?: DecimalInput;
    readonly holidays?: HolidaySet;
    readonly compoundingFrequency?: CompoundingFrequency;
}
export interface PortfolioBondValuation {
    readonly id: string;
    readonly index: number;
    readonly result: BondPricingResult;
    readonly durationMs: number;
}
export interface BatchTimingMetrics {
    readonly count: number;
    readonly totalDurationMs: number;
    readonly p50: number;
    readonly p95: number;
    readonly p99: number;
    readonly throughputPerSec: number;
}
export interface PortfolioValuationResult {
    readonly results: readonly PortfolioBondValuation[];
    readonly totalDirtyPrice: Decimal;
    readonly totalCleanPrice: Decimal;
    readonly totalAccruedInterest: Decimal;
    readonly metrics: BatchTimingMetrics;
}
/**
 * High-throughput batch portfolio pricing engine with nanosecond-resolution
 * latency percentile (p50, p95, p99) and throughput instrumentation.
 */
export declare function pricePortfolio(bonds: ReadonlyArray<PortfolioBondInput>, marketData: PortfolioMarketData): PortfolioValuationResult;
//# sourceMappingURL=batch.d.ts.map