import { describe, expect, it } from 'vitest';
import { INDIAN_NSE_RBI_HOLIDAYS } from '../../src/core/calendar.js';
import { DAY_COUNT_CONVENTIONS } from '../../src/core/daycount.js';
import { pricePortfolio } from '../../src/engine/batch.js';
import { type PortfolioBondInput } from '../../src/engine/batch.js';

function buildStressPortfolio(count: number): PortfolioBondInput[] {
  const frequencies = [0, 1, 2, 4, 12] as const;
  const rolls = [
    'UNADJUSTED',
    'FOLLOWING',
    'MODIFIED_FOLLOWING',
    'PRECEDING',
  ] as const;

  const bonds: PortfolioBondInput[] = [];
  for (let i = 0; i < count; i++) {
    const freq = frequencies[i % frequencies.length]!;
    const dcc = DAY_COUNT_CONVENTIONS[i % DAY_COUNT_CONVENTIONS.length]!;
    const roll = rolls[i % rolls.length]!;
    const maturityYear = 2026 + (i % 10);
    const couponRate =
      freq === 0 ? '0' : ((500 + (i % 600)) / 10000).toFixed(4);
    const faceValue = String(1000 + (i % 20) * 500);

    bonds.push({
      id: `BOND-${String(i + 1).padStart(4, '0')}`,
      issueDate: '2024-01-15',
      maturityDate: `${maturityYear}-01-15`,
      faceValue,
      couponRate,
      frequency: freq,
      dayCountConvention: dcc,
      rollConvention: roll,
      creditSpread: ((i % 250) / 10000).toFixed(4),
    });
  }
  return bonds;
}

describe('stress/throughput (5,000-bond portfolio benchmark)', () => {
  it(
    'prices 5,000 heterogeneous bonds with zero failures and deterministic parity',
    { timeout: 60_000 },
    () => {
      const portfolio = buildStressPortfolio(5000);
      const marketData = {
        settlementDate: '2025-03-10',
        spotCurve: [
          { tenorYears: '0.25', zeroRate: '0.058' },
          { tenorYears: '1', zeroRate: '0.062' },
          { tenorYears: '3', zeroRate: '0.066' },
          { tenorYears: '5', zeroRate: '0.069' },
          { tenorYears: '10', zeroRate: '0.072' },
        ],
        holidays: INDIAN_NSE_RBI_HOLIDAYS,
      };

      const run1 = pricePortfolio(portfolio, marketData);
      const run2 = pricePortfolio(portfolio, marketData);

      // Zero failures & complete coverage
      expect(run1.results).toHaveLength(5000);
      expect(run1.metrics.count).toBe(5000);
      expect(run1.metrics.totalDurationMs).toBeGreaterThan(0);
      expect(run1.metrics.throughputPerSec).toBeGreaterThan(0);
      expect(run1.metrics.p50).toBeGreaterThanOrEqual(0);
      expect(run1.metrics.p95).toBeGreaterThanOrEqual(run1.metrics.p50);
      expect(run1.metrics.p99).toBeGreaterThanOrEqual(run1.metrics.p95);

      // Deterministic parity across repeated valuations
      expect(run1.totalDirtyPrice.eq(run2.totalDirtyPrice)).toBe(true);
      expect(run1.totalCleanPrice.eq(run2.totalCleanPrice)).toBe(true);
      expect(run1.totalAccruedInterest.eq(run2.totalAccruedInterest)).toBe(true);

      for (let i = 0; i < portfolio.length; i++) {
        const a = run1.results[i]!.result;
        const b = run2.results[i]!.result;
        expect(a.dirtyPrice.isFinite()).toBe(true);
        expect(a.dirtyPrice.gt(0)).toBe(true);
        expect(a.dirtyPrice.eq(b.dirtyPrice)).toBe(true);
        expect(a.cleanPrice.eq(b.cleanPrice)).toBe(true);
        expect(a.accruedInterest.eq(b.accruedInterest)).toBe(true);
      }
    }
  );
});
