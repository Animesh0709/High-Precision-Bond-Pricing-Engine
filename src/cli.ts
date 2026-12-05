import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { INDIAN_NSE_RBI_HOLIDAYS, type RollConvention } from './core/calendar.js';
import { type DayCountConvention } from './core/daycount.js';
import { Decimal, ZERO, toDecimal } from './core/decimal.js';
import {
  type SpotCurvePoint,
  priceBond,
  solveYTM,
} from './core/pricer.js';
import { computeRiskMetrics } from './core/risk.js';
import {
  type BondScheduleInput,
  type CouponFrequency,
  generateSchedule,
} from './core/schedule.js';
import { type PortfolioBondInput, pricePortfolio } from './engine/batch.js';

interface SampleInstrument {
  readonly id: string;
  readonly name: string;
  readonly category: string;
  readonly issueDate: string;
  readonly maturityDate: string;
  readonly firstCouponDate?: string;
  readonly penultimateCouponDate?: string;
  readonly faceValue: string;
  readonly couponRate: string;
  readonly frequency: CouponFrequency;
  readonly dayCountConvention: DayCountConvention;
  readonly rollConvention: RollConvention;
  readonly stepUpSchedule?: Record<string, string>;
  readonly amortizationSchedule?: string[];
  readonly pricingMode: 'FLAT_YIELD' | 'SPOT_CURVE';
  readonly ytm?: string;
  readonly creditSpread?: string;
}

interface SampleDataset {
  readonly settlementDate: string;
  readonly spotCurve: ReadonlyArray<SpotCurvePoint>;
  readonly instruments: ReadonlyArray<SampleInstrument>;
}

interface InvariantCheckReport {
  readonly name: string;
  readonly checks: number;
  readonly maxError: string;
  readonly passed: boolean;
}

function resolveDataPath(relativeFromRoot: string): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(thisDir, '..', relativeFromRoot),
    path.resolve(thisDir, '../..', relativeFromRoot),
    path.resolve(process.cwd(), relativeFromRoot),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Could not locate ${relativeFromRoot}`);
}

function renderAsciiTable(
  title: string,
  headers: readonly string[],
  rows: ReadonlyArray<readonly string[]>,
  rightAlignCols: ReadonlySet<number> = new Set()
): string {
  const widths = headers.map((h, idx) => {
    let maxW = h.length;
    for (const row of rows) {
      const cell = row[idx] ?? '';
      if (cell.length > maxW) maxW = cell.length;
    }
    return maxW;
  });

  const divider = `+${widths.map((w) => '-'.repeat(w + 2)).join('+')}+`;
  const formatRow = (cells: readonly string[]) =>
    `| ${cells
      .map((cell, i) =>
        rightAlignCols.has(i)
          ? cell.padStart(widths[i]!)
          : cell.padEnd(widths[i]!)
      )
      .join(' | ')} |`;

  const lines = [
    '',
    `=== ${title} ===`,
    divider,
    formatRow(headers),
    divider,
    ...rows.map((r) => formatRow(r)),
    divider,
  ];
  return lines.join('\n');
}

function toBondScheduleInput(
  inst: SampleInstrument,
  settlementDate: string
): BondScheduleInput {
  return {
    issueDate: inst.issueDate,
    maturityDate: inst.maturityDate,
    settlementDate,
    faceValue: inst.faceValue,
    couponRate: inst.couponRate,
    frequency: inst.frequency,
    dayCountConvention: inst.dayCountConvention,
    rollConvention: inst.rollConvention,
    holidays: INDIAN_NSE_RBI_HOLIDAYS,
    ...(inst.firstCouponDate !== undefined
      ? { firstCouponDate: inst.firstCouponDate }
      : {}),
    ...(inst.penultimateCouponDate !== undefined
      ? { penultimateCouponDate: inst.penultimateCouponDate }
      : {}),
    ...(inst.stepUpSchedule !== undefined
      ? { stepUpSchedule: inst.stepUpSchedule }
      : {}),
    ...(inst.amortizationSchedule !== undefined
      ? { amortizationSchedule: inst.amortizationSchedule }
      : {}),
  };
}

function runInvariantSuite(
  dataset: SampleDataset
): InvariantCheckReport[] {
  const tolDirtyClean = toDecimal('1e-12');
  const tolRoundTrip = toDecimal('1e-10');
  const tolPar = toDecimal('1e-12');
  const tolZcb = toDecimal('1e-12');

  let maxDirtyCleanErr = ZERO;
  let dirtyCleanPassed = true;

  let maxRoundTripErr = ZERO;
  let roundTripPassed = true;

  let maxMonoViolation = ZERO;
  let monoPassed = true;
  let monoChecks = 0;

  for (const inst of dataset.instruments) {
    const bond = toBondScheduleInput(inst, dataset.settlementDate);
    const priced =
      inst.pricingMode === 'SPOT_CURVE'
        ? priceBond(bond, {
            mode: 'SPOT_CURVE',
            spotCurve: dataset.spotCurve,
            creditSpread: inst.creditSpread ?? '0',
          })
        : priceBond(bond, {
            mode: 'FLAT_YIELD',
            ytm: inst.ytm ?? inst.couponRate,
          });

    // 1. |P_dirty - (P_clean + AI)| < 1e-12
    const dcErr = priced.dirtyPrice
      .sub(priced.cleanPrice.add(priced.accruedInterest))
      .abs();
    if (dcErr.gt(maxDirtyCleanErr)) maxDirtyCleanErr = dcErr;
    if (dcErr.gte(tolDirtyClean)) dirtyCleanPassed = false;

    // 2. Round-trip |Price(YTM(P)) - P| < 1e-10
    const solved = solveYTM(bond, { cleanPrice: priced.cleanPrice });
    const repriced = priceBond(bond, { mode: 'FLAT_YIELD', ytm: solved.ytm });
    const rtErr = repriced.dirtyPrice.sub(priced.dirtyPrice).abs();
    if (rtErr.gt(maxRoundTripErr)) maxRoundTripErr = rtErr;
    if (rtErr.gte(tolRoundTrip)) roundTripPassed = false;

    // 4. Strict yield monotonicity & convexity bound
    const yBase = solved.ytm;
    const dy = toDecimal('0.01');
    const pBase = priceBond(bond, { mode: 'FLAT_YIELD', ytm: yBase });
    const pUp = priceBond(bond, { mode: 'FLAT_YIELD', ytm: yBase.add(dy) });
    const risk = computeRiskMetrics(bond, { mode: 'FLAT_YIELD', ytm: yBase });

    monoChecks += 1;
    if (!pUp.dirtyPrice.lt(pBase.dirtyPrice)) {
      monoPassed = false;
      const viol = pUp.dirtyPrice.sub(pBase.dirtyPrice);
      if (viol.gt(maxMonoViolation)) maxMonoViolation = viol;
    }

    const linearBound = pBase.dirtyPrice.mul(
      toDecimal(1).sub(risk.modifiedDuration.mul(dy))
    );
    if (!pUp.dirtyPrice.gt(linearBound)) {
      monoPassed = false;
      const viol = linearBound.sub(pUp.dirtyPrice);
      if (viol.gt(maxMonoViolation)) maxMonoViolation = viol;
    }
  }

  // 3. Par bond identity across frequencies 1, 2, 4, 12
  let maxParErr = ZERO;
  let parPassed = true;
  let parChecks = 0;
  for (const freq of [1, 2, 4, 12] as const) {
    for (const rate of ['0.045', '0.0725', '0.095']) {
      parChecks += 1;
      const parBond: BondScheduleInput = {
        issueDate: '2025-05-15',
        maturityDate: '2030-05-15',
        settlementDate: '2026-05-15',
        faceValue: '1000',
        couponRate: rate,
        frequency: freq,
        dayCountConvention: '30/360',
        rollConvention: 'UNADJUSTED',
      };
      const priced = priceBond(parBond, { mode: 'FLAT_YIELD', ytm: rate });
      const errClean = priced.cleanPrice.sub(1000).abs();
      const errDirty = priced.dirtyPrice.sub(1000).abs();
      const err = Decimal.max(errClean, errDirty);
      if (err.gt(maxParErr)) maxParErr = err;
      if (err.gte(tolPar) || !priced.accruedInterest.eq(ZERO)) {
        parPassed = false;
      }
    }
  }

  // 5. Zero-coupon limit: c = 0 => D_mac === T
  let maxZcbErr = ZERO;
  let zcbPassed = true;
  let zcbChecks = 0;
  for (const inst of dataset.instruments) {
    zcbChecks += 1;
    const zcbBond: BondScheduleInput = {
      issueDate: inst.issueDate,
      maturityDate: inst.maturityDate,
      settlementDate: dataset.settlementDate,
      faceValue: inst.faceValue,
      couponRate: '0',
      frequency: 0,
      dayCountConvention: inst.dayCountConvention,
      rollConvention: inst.rollConvention,
      holidays: INDIAN_NSE_RBI_HOLIDAYS,
    };
    const risk = computeRiskMetrics(zcbBond, {
      mode: 'FLAT_YIELD',
      ytm: inst.ytm ?? '0.07',
    });
    const T = risk.pricing.cashFlows[0]!.timeToPaymentYears;
    const err = risk.macaulayDuration.sub(T).abs();
    if (err.gt(maxZcbErr)) maxZcbErr = err;
    if (err.gte(tolZcb)) zcbPassed = false;
  }

  return [
    {
      name: '1. Dirty = Clean + Accrued Interest',
      checks: dataset.instruments.length,
      maxError: maxDirtyCleanErr.toExponential(3),
      passed: dirtyCleanPassed,
    },
    {
      name: '2. YTM Solver Round-Trip |P(YTM(P)) - P|',
      checks: dataset.instruments.length,
      maxError: maxRoundTripErr.toExponential(3),
      passed: roundTripPassed,
    },
    {
      name: '3. Par Bond Identity (y = c on coupon date)',
      checks: parChecks,
      maxError: maxParErr.toExponential(3),
      passed: parPassed,
    },
    {
      name: '4. Strict Yield Monotonicity & Convexity Bound',
      checks: monoChecks,
      maxError: maxMonoViolation.toExponential(3),
      passed: monoPassed,
    },
    {
      name: '5. Zero-Coupon Limit (c = 0 => D_mac = T)',
      checks: zcbChecks,
      maxError: maxZcbErr.toExponential(3),
      passed: zcbPassed,
    },
  ];
}

function runThroughputBenchmark(dataset: SampleDataset) {
  const portfolio: PortfolioBondInput[] = [];
  for (let i = 0; i < 5000; i++) {
    const template = dataset.instruments[i % dataset.instruments.length]!;
    // Keep benchmark focused on realistic fixed/amort/step-up/stub term sheets
    portfolio.push({
      id: `${template.id}-${i}`,
      issueDate: template.issueDate,
      maturityDate: template.maturityDate,
      faceValue: template.faceValue,
      couponRate: template.couponRate,
      frequency: template.frequency,
      dayCountConvention: template.dayCountConvention,
      rollConvention: template.rollConvention,
      ...(template.firstCouponDate !== undefined
        ? { firstCouponDate: template.firstCouponDate }
        : {}),
      ...(template.stepUpSchedule !== undefined
        ? { stepUpSchedule: template.stepUpSchedule }
        : {}),
      ...(template.amortizationSchedule !== undefined
        ? { amortizationSchedule: template.amortizationSchedule }
        : {}),
      creditSpread: template.creditSpread ?? '0.0050',
    });
  }

  return pricePortfolio(portfolio, {
    settlementDate: dataset.settlementDate,
    spotCurve: dataset.spotCurve,
    holidays: INDIAN_NSE_RBI_HOLIDAYS,
  });
}

function main(): void {
  const dataPath = resolveDataPath('data/sample_bonds.json');
  const dataset = JSON.parse(readFileSync(dataPath, 'utf8')) as SampleDataset;

  // 1. Portfolio Valuation
  const valuationRows: string[][] = [];
  for (const inst of dataset.instruments) {
    const bond = toBondScheduleInput(inst, dataset.settlementDate);
    // Validate schedule generation explicitly
    generateSchedule(bond);

    const priced =
      inst.pricingMode === 'SPOT_CURVE'
        ? priceBond(bond, {
            mode: 'SPOT_CURVE',
            spotCurve: dataset.spotCurve,
            creditSpread: inst.creditSpread ?? '0',
          })
        : priceBond(bond, {
            mode: 'FLAT_YIELD',
            ytm: inst.ytm ?? inst.couponRate,
          });

    const impliedYtm =
      inst.pricingMode === 'SPOT_CURVE'
        ? solveYTM(bond, { cleanPrice: priced.cleanPrice }).ytm
        : toDecimal(inst.ytm ?? inst.couponRate);

    const risk =
      inst.pricingMode === 'SPOT_CURVE'
        ? computeRiskMetrics(bond, {
            mode: 'SPOT_CURVE',
            spotCurve: dataset.spotCurve,
            creditSpread: inst.creditSpread ?? '0',
          })
        : computeRiskMetrics(bond, {
            mode: 'FLAT_YIELD',
            ytm: impliedYtm,
          });

    valuationRows.push([
      inst.id,
      inst.name.slice(0, 42),
      priced.cleanPrice.toFixed(4),
      priced.dirtyPrice.toFixed(4),
      priced.accruedInterest.toFixed(4),
      `${impliedYtm.mul(100).toFixed(3)}%`,
      risk.modifiedDuration.toFixed(4),
      risk.convexity.toFixed(4),
      risk.pointElasticity.toFixed(4),
    ]);
  }

  console.log(
    `Valuation Date (UTC): ${dataset.settlementDate} | Precision: ${Decimal.precision} digits (ROUND_HALF_EVEN)`
  );
  console.log(
    renderAsciiTable(
      'Portfolio Valuation (12 Sample Instruments)',
      [
        'ID',
        'Instrument',
        'Clean Price',
        'Dirty Price',
        'Accrued Int',
        'YTM',
        'Mod Dur',
        'Convexity',
        'Elasticity (ε_y)',
      ],
      valuationRows,
      new Set([2, 3, 4, 5, 6, 7, 8])
    )
  );

  // 2. Invariant Verification Report
  const invariants = runInvariantSuite(dataset);
  const invariantRows = invariants.map((inv) => [
    inv.name,
    String(inv.checks),
    inv.maxError,
    inv.passed ? 'PASS' : 'FAIL',
  ]);
  console.log(
    renderAsciiTable(
      'Mathematical Invariant Verification Report',
      ['Invariant', 'Checks', 'Max Numerical Error', 'Status'],
      invariantRows,
      new Set([1, 2])
    )
  );

  const anyFailed = invariants.some((inv) => !inv.passed);

  // 3. 5,000-Bond Throughput Benchmark
  const bench = runThroughputBenchmark(dataset);
  console.log(
    renderAsciiTable(
      'Batch Latency & Throughput Benchmark (5,000 Bonds)',
      ['Bonds', 'Total Time (ms)', 'p50 (ms)', 'p95 (ms)', 'p99 (ms)', 'Throughput (bonds/s)'],
      [
        [
          String(bench.metrics.count),
          bench.metrics.totalDurationMs.toFixed(2),
          bench.metrics.p50.toFixed(4),
          bench.metrics.p95.toFixed(4),
          bench.metrics.p99.toFixed(4),
          bench.metrics.throughputPerSec.toFixed(1),
        ],
      ],
      new Set([0, 1, 2, 3, 4, 5])
    )
  );

  if (anyFailed) {
    console.error('\nERROR: One or more mathematical invariants failed!');
    process.exit(1);
  }
}

main();
