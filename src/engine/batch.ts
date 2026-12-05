import { type DateInput, type HolidaySet } from '../core/calendar.js';
import { type Decimal, type DecimalInput, ZERO, toDecimal } from '../core/decimal.js';
import {
  type BondPricingResult,
  type CompoundingFrequency,
  PricingError,
  type PricingRequest,
  type SpotCurvePoint,
  normalizeSpotCurve,
  priceBond,
} from '../core/pricer.js';
import { type BondScheduleInput } from '../core/schedule.js';

export interface PortfolioBondInput
  extends Omit<BondScheduleInput, 'settlementDate'> {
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

function computePercentile(sortedAsc: readonly number[], q: number): number {
  if (sortedAsc.length === 0) {
    return 0;
  }
  if (sortedAsc.length === 1) {
    return sortedAsc[0]!;
  }
  const idx = q * (sortedAsc.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) {
    return sortedAsc[lo]!;
  }
  const weight = idx - lo;
  return sortedAsc[lo]! * (1 - weight) + sortedAsc[hi]! * weight;
}

/**
 * High-throughput batch portfolio pricing engine with nanosecond-resolution
 * latency percentile (p50, p95, p99) and throughput instrumentation.
 */
export function pricePortfolio(
  bonds: ReadonlyArray<PortfolioBondInput>,
  marketData: PortfolioMarketData
): PortfolioValuationResult {
  const preNormalizedCurve = marketData.spotCurve
    ? normalizeSpotCurve(marketData.spotCurve)
    : undefined;

  const batchStartNs = process.hrtime.bigint();

  const results: PortfolioBondValuation[] = [];
  const latenciesMs: number[] = [];

  let totalDirtyPrice = ZERO;
  let totalCleanPrice = ZERO;
  let totalAccruedInterest = ZERO;

  for (let i = 0; i < bonds.length; i++) {
    const bond = bonds[i]!;
    const itemStartNs = process.hrtime.bigint();

    const settlementDate = bond.settlementDate ?? marketData.settlementDate;
    if (settlementDate === undefined) {
      throw new PricingError(
        'INVALID_TARGET_PRICE',
        `Bond at index ${i} (${bond.id ?? 'unnamed'}) has no settlementDate and marketData.settlementDate is undefined`
      );
    }

    const holidays = bond.holidays ?? marketData.holidays;
    const scheduleInput: BondScheduleInput = {
      ...bond,
      settlementDate,
      ...(holidays !== undefined ? { holidays } : {}),
    };

    let request: PricingRequest;
    if (preNormalizedCurve) {
      const spread =
        bond.creditSpread ?? marketData.creditSpread ?? ZERO;
      request = {
        mode: 'SPOT_CURVE',
        spotCurve: preNormalizedCurve,
        creditSpread: toDecimal(spread),
      };
    } else {
      const ytm = bond.ytm ?? marketData.flatYield;
      if (ytm === undefined) {
        throw new PricingError(
          'INVALID_YIELD',
          `Bond at index ${i} (${bond.id ?? 'unnamed'}) requires ytm or marketData.flatYield when spotCurve is not provided`
        );
      }
      const compoundingFrequency =
        bond.compoundingFrequency ?? marketData.compoundingFrequency;
      request = {
        mode: 'FLAT_YIELD',
        ytm: toDecimal(ytm),
        ...(compoundingFrequency !== undefined ? { compoundingFrequency } : {}),
      };
    }

    const priced = priceBond(scheduleInput, request);
    const itemEndNs = process.hrtime.bigint();
    const durationMs = Number(itemEndNs - itemStartNs) / 1_000_000;

    latenciesMs.push(durationMs);
    totalDirtyPrice = totalDirtyPrice.add(priced.dirtyPrice);
    totalCleanPrice = totalCleanPrice.add(priced.cleanPrice);
    totalAccruedInterest = totalAccruedInterest.add(priced.accruedInterest);

    results.push({
      id: bond.id ?? `bond-${i}`,
      index: i,
      result: priced,
      durationMs,
    });
  }

  const batchEndNs = process.hrtime.bigint();
  const totalDurationMs = Number(batchEndNs - batchStartNs) / 1_000_000;

  const sortedLatencies = [...latenciesMs].sort((a, b) => a - b);
  const p50 = computePercentile(sortedLatencies, 0.5);
  const p95 = computePercentile(sortedLatencies, 0.95);
  const p99 = computePercentile(sortedLatencies, 0.99);
  const throughputPerSec =
    totalDurationMs > 0 ? bonds.length / (totalDurationMs / 1000) : 0;

  return {
    results,
    totalDirtyPrice,
    totalCleanPrice,
    totalAccruedInterest,
    metrics: {
      count: bonds.length,
      totalDurationMs,
      p50,
      p95,
      p99,
      throughputPerSec,
    },
  };
}
