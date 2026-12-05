import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  INDIAN_NSE_RBI_HOLIDAYS,
  type RollConvention,
  createHolidaySet,
} from '../core/calendar.js';
import { type DayCountConvention } from '../core/daycount.js';
import { Decimal, ZERO, toDecimal } from '../core/decimal.js';
import {
  type CompoundingFrequency,
  PricingError,
  type PricingRequest,
  type SpotCurvePoint,
  priceBond,
  solveYTM,
} from '../core/pricer.js';
import { computeRiskMetrics } from '../core/risk.js';
import {
  type BondScheduleInput,
  type CouponFrequency,
  ScheduleValidationError,
  type StepUpScheduleInput,
  generateSchedule,
} from '../core/schedule.js';
import {
  type PortfolioBondInput,
  type PortfolioMarketData,
  pricePortfolio,
} from '../engine/batch.js';

interface BondPayload {
  readonly id?: string;
  readonly issueDate: string;
  readonly maturityDate: string;
  readonly settlementDate?: string;
  readonly faceValue: string | number;
  readonly couponRate: string | number;
  readonly frequency: CouponFrequency;
  readonly dayCountConvention: DayCountConvention;
  readonly rollConvention: RollConvention;
  readonly useIndianHolidays?: boolean;
  readonly holidays?: string[];
  readonly firstCouponDate?: string;
  readonly penultimateCouponDate?: string;
  readonly stepUpSchedule?: StepUpScheduleInput;
  readonly amortizationSchedule?: Array<string | number>;
}

interface PriceApiBody extends BondPayload {
  readonly settlementDate: string;
  readonly mode?: 'FLAT_YIELD' | 'SPOT_CURVE';
  readonly ytm?: string | number;
  readonly compoundingFrequency?: CompoundingFrequency;
  readonly spotCurve?: SpotCurvePoint[];
  readonly creditSpread?: string | number;
}

interface YtmApiBody extends BondPayload {
  readonly settlementDate: string;
  readonly cleanPrice?: string | number;
  readonly dirtyPrice?: string | number;
  readonly targetCleanPrice?: string | number;
  readonly targetDirtyPrice?: string | number;
  readonly compoundingFrequency?: CompoundingFrequency;
}

interface BatchApiBody {
  readonly bonds: Array<
    BondPayload & {
      readonly ytm?: string | number;
      readonly creditSpread?: string | number;
      readonly compoundingFrequency?: CompoundingFrequency;
    }
  >;
  readonly marketData: {
    readonly settlementDate?: string;
    readonly flatYield?: string | number;
    readonly spotCurve?: SpotCurvePoint[];
    readonly creditSpread?: string | number;
    readonly useIndianHolidays?: boolean;
    readonly holidays?: string[];
    readonly compoundingFrequency?: CompoundingFrequency;
  };
}

function resolveProjectFile(relativeFromRoot: string): string {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(thisDir, '../..', relativeFromRoot),
    path.resolve(thisDir, '../../..', relativeFromRoot),
    path.resolve(process.cwd(), relativeFromRoot),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`Could not locate file: ${relativeFromRoot}`);
}

function resolveHolidaySet(
  useIndianHolidays?: boolean,
  holidays?: readonly string[]
) {
  if (holidays && holidays.length > 0) {
    const custom = createHolidaySet(holidays);
    if (useIndianHolidays) {
      return new Set([...INDIAN_NSE_RBI_HOLIDAYS, ...custom]);
    }
    return custom;
  }
  return useIndianHolidays ? INDIAN_NSE_RBI_HOLIDAYS : undefined;
}

function toScheduleInput(
  body: BondPayload,
  fallbackSettlementDate?: string
): BondScheduleInput {
  const settlementDate = body.settlementDate ?? fallbackSettlementDate;
  if (!settlementDate) {
    throw new ScheduleValidationError(
      'INVALID_DATE_RANGE',
      'settlementDate is required'
    );
  }
  const holidays = resolveHolidaySet(body.useIndianHolidays, body.holidays);
  return {
    issueDate: body.issueDate,
    maturityDate: body.maturityDate,
    settlementDate,
    faceValue: body.faceValue,
    couponRate: body.couponRate,
    frequency: body.frequency,
    dayCountConvention: body.dayCountConvention,
    rollConvention: body.rollConvention,
    ...(holidays !== undefined ? { holidays } : {}),
    ...(body.firstCouponDate ? { firstCouponDate: body.firstCouponDate } : {}),
    ...(body.penultimateCouponDate
      ? { penultimateCouponDate: body.penultimateCouponDate }
      : {}),
    ...(body.stepUpSchedule ? { stepUpSchedule: body.stepUpSchedule } : {}),
    ...(body.amortizationSchedule
      ? { amortizationSchedule: body.amortizationSchedule }
      : {}),
  };
}

function formatErrorPayload(err: unknown): {
  statusCode: number;
  body: { error: { code: string; message: string } };
} {
  if (err instanceof ScheduleValidationError || err instanceof PricingError) {
    return {
      statusCode: 400,
      body: { error: { code: err.code, message: err.message } },
    };
  }
  if (err instanceof RangeError || err instanceof TypeError) {
    return {
      statusCode: 400,
      body: { error: { code: 'VALIDATION_ERROR', message: err.message } },
    };
  }
  return {
    statusCode: 500,
    body: {
      error: {
        code: 'INTERNAL_ERROR',
        message: err instanceof Error ? err.message : 'Unexpected server error',
      },
    },
  };
}

export function buildApp(): FastifyInstance {
  const app = Fastify({ logger: false });

  app.get('/', async (_request, reply) => {
    const htmlPath = resolveProjectFile('public/index.html');
    const html = readFileSync(htmlPath, 'utf8');
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.get('/health', async () => {
    return {
      status: 'ok',
      precision: Decimal.precision,
      rounding: 'ROUND_HALF_EVEN',
      timestamp: new Date().toISOString(),
    };
  });

  app.get('/api/sample-bonds', async () => {
    const dataPath = resolveProjectFile('data/sample_bonds.json');
    return JSON.parse(readFileSync(dataPath, 'utf8'));
  });

  app.post<{ Body: PriceApiBody }>('/api/price', async (request, reply) => {
    try {
      const body = request.body;
      const bondInput = toScheduleInput(body);
      const schedule = generateSchedule(bondInput);

      const mode = body.mode ?? 'FLAT_YIELD';
      let pricingRequest: PricingRequest;
      if (mode === 'SPOT_CURVE') {
        if (!body.spotCurve || body.spotCurve.length === 0) {
          throw new PricingError(
            'INVALID_SPOT_CURVE',
            'spotCurve must be provided when mode is SPOT_CURVE'
          );
        }
        pricingRequest = {
          mode: 'SPOT_CURVE',
          spotCurve: body.spotCurve,
          creditSpread: body.creditSpread ?? ZERO,
        };
      } else {
        pricingRequest = {
          mode: 'FLAT_YIELD',
          ytm: body.ytm ?? body.couponRate,
          ...(body.compoundingFrequency !== undefined
            ? { compoundingFrequency: body.compoundingFrequency }
            : {}),
        };
      }

      const risk = computeRiskMetrics(schedule, pricingRequest);
      const priced = risk.pricing;

      // Implied YTM for plotting Price-vs-Yield and Elasticity curves
      const baseYield =
        mode === 'FLAT_YIELD'
          ? toDecimal(body.ytm ?? body.couponRate)
          : solveYTM(schedule, { cleanPrice: priced.cleanPrice }).ytm;

      // Build 21-point curve around baseYield (-400bps to +400bps in 40bps steps)
      const curvePoints: Array<{
        ytm: string;
        ytmPct: string;
        dirtyPrice: string;
        cleanPrice: string;
        linearApproxPrice: string;
        pointElasticity: string;
      }> = [];

      const compFreq =
        body.compoundingFrequency ??
        (schedule.frequency === 0 ? 1 : schedule.frequency);
      const baseAtYield = priceBond(schedule, {
        mode: 'FLAT_YIELD',
        ytm: baseYield,
        compoundingFrequency: compFreq,
      });
      const baseRiskAtYield = computeRiskMetrics(schedule, {
        mode: 'FLAT_YIELD',
        ytm: baseYield,
        compoundingFrequency: compFreq,
      });

      for (let step = -10; step <= 10; step++) {
        const dy = toDecimal(step * 40).div(10000);
        const y = baseYield.add(dy);
        if (y.lte(toDecimal(-compFreq).add('0.05'))) {
          continue;
        }
        const ptRisk = computeRiskMetrics(schedule, {
          mode: 'FLAT_YIELD',
          ytm: y,
          compoundingFrequency: compFreq,
        });
        const linearPrice = baseAtYield.dirtyPrice.mul(
          toDecimal(1).sub(baseRiskAtYield.modifiedDuration.mul(dy))
        );
        curvePoints.push({
          ytm: y.toString(),
          ytmPct: y.mul(100).toFixed(2),
          dirtyPrice: ptRisk.pricing.dirtyPrice.toString(),
          cleanPrice: ptRisk.pricing.cleanPrice.toString(),
          linearApproxPrice: linearPrice.toString(),
          pointElasticity: ptRisk.pointElasticity.toString(),
        });
      }

      return {
        mode,
        impliedYtm: baseYield.toString(),
        valuation: {
          dirtyPrice: priced.dirtyPrice.toString(),
          cleanPrice: priced.cleanPrice.toString(),
          accruedInterest: priced.accruedInterest.toString(),
          dirtyPricePct: priced.dirtyPricePct.toString(),
          cleanPricePct: priced.cleanPricePct.toString(),
        },
        risk: {
          macaulayDuration: risk.macaulayDuration.toString(),
          modifiedDuration: risk.modifiedDuration.toString(),
          convexity: risk.convexity.toString(),
          dv01: risk.dv01.toString(),
          signedPriceChange1bp: risk.signedPriceChange1bp.toString(),
          pointElasticity: risk.pointElasticity.toString(),
          shockTable: risk.shockTable.map((row) => ({
            shockBps: row.shockBps,
            deltaY: row.deltaY.toString(),
            shockedYield: row.shockedYield.toString(),
            repricedDirtyPrice: row.repricedDirtyPrice.toString(),
            repricedCleanPrice: row.repricedCleanPrice.toString(),
            exactDeltaP: row.exactDeltaP.toString(),
            exactDeltaPct: row.exactDeltaPct.toString(),
            firstOrderDeltaP: row.firstOrderDeltaP.toString(),
            secondOrderDeltaP: row.secondOrderDeltaP.toString(),
            firstOrderError: row.firstOrderError.toString(),
            secondOrderError: row.secondOrderError.toString(),
            arcElasticity: row.arcElasticity ? row.arcElasticity.toString() : null,
          })),
        },
        schedule: {
          issueDate: schedule.issueDate,
          maturityDate: schedule.maturityDate,
          settlementDate: schedule.settlementDate,
          faceValue: schedule.faceValue.toString(),
          baseCouponRate: schedule.baseCouponRate.toString(),
          frequency: schedule.frequency,
          dayCountConvention: schedule.dayCountConvention,
          rollConvention: schedule.rollConvention,
          periods: schedule.periods.map((p) => ({
            periodIndex: p.periodIndex,
            accrualStart: p.accrualStart,
            accrualEnd: p.accrualEnd,
            paymentDate: p.paymentDate,
            yearFraction: p.yearFraction.toString(),
            couponRate: p.couponRate.toString(),
            openingNotional: p.openingNotional.toString(),
            couponAmount: p.couponAmount.toString(),
            principalRedemption: p.principalRedemption.toString(),
            totalCashFlow: p.totalCashFlow.toString(),
            remainingNotional: p.remainingNotional.toString(),
            isStub: p.isStub,
          })),
        },
        cashFlows: priced.cashFlows.map((cf) => ({
          periodIndex: cf.periodIndex,
          paymentDate: cf.paymentDate,
          timeToPaymentYears: cf.timeToPaymentYears.toString(),
          totalCashFlow: cf.totalCashFlow.toString(),
          discountRate: cf.discountRate.toString(),
          discountFactor: cf.discountFactor.toString(),
          presentValue: cf.presentValue.toString(),
        })),
        curvePoints,
      };
    } catch (err) {
      const formatted = formatErrorPayload(err);
      return reply.code(formatted.statusCode).send(formatted.body);
    }
  });

  app.post<{ Body: YtmApiBody }>('/api/ytm', async (request, reply) => {
    try {
      const body = request.body;
      const bondInput = toScheduleInput(body);
      const cleanPrice = body.cleanPrice ?? body.targetCleanPrice;
      const dirtyPrice = body.dirtyPrice ?? body.targetDirtyPrice;

      const target =
        cleanPrice !== undefined
          ? { cleanPrice }
          : dirtyPrice !== undefined
            ? { dirtyPrice }
            : {};

      const solved = solveYTM(bondInput, target, {
        ...(body.compoundingFrequency !== undefined
          ? { compoundingFrequency: body.compoundingFrequency }
          : {}),
      });

      return {
        ytm: solved.ytm.toString(),
        ytmPct: solved.ytm.mul(100).toString(),
        method: solved.method,
        iterations: solved.iterations,
        residual: solved.residual.toString(),
        dirtyPrice: solved.dirtyPrice.toString(),
        cleanPrice: solved.cleanPrice.toString(),
        accruedInterest: solved.accruedInterest.toString(),
      };
    } catch (err) {
      const formatted = formatErrorPayload(err);
      return reply.code(formatted.statusCode).send(formatted.body);
    }
  });

  app.post<{ Body: BatchApiBody }>('/api/batch', async (request, reply) => {
    try {
      const { bonds, marketData } = request.body;
      if (!Array.isArray(bonds)) {
        return reply.code(400).send({
          error: {
            code: 'INVALID_BATCH',
            message: 'bonds must be an array',
          },
        });
      }

      const globalHolidays = resolveHolidaySet(
        marketData?.useIndianHolidays,
        marketData?.holidays
      );

      const portfolioBonds: PortfolioBondInput[] = bonds.map((b) => {
        const bondHolidays = resolveHolidaySet(b.useIndianHolidays, b.holidays);
        return {
          ...(b.id !== undefined ? { id: b.id } : {}),
          issueDate: b.issueDate,
          maturityDate: b.maturityDate,
          ...(b.settlementDate !== undefined
            ? { settlementDate: b.settlementDate }
            : {}),
          faceValue: b.faceValue,
          couponRate: b.couponRate,
          frequency: b.frequency,
          dayCountConvention: b.dayCountConvention,
          rollConvention: b.rollConvention,
          ...(bondHolidays !== undefined ? { holidays: bondHolidays } : {}),
          ...(b.firstCouponDate !== undefined
            ? { firstCouponDate: b.firstCouponDate }
            : {}),
          ...(b.penultimateCouponDate !== undefined
            ? { penultimateCouponDate: b.penultimateCouponDate }
            : {}),
          ...(b.stepUpSchedule !== undefined
            ? { stepUpSchedule: b.stepUpSchedule }
            : {}),
          ...(b.amortizationSchedule !== undefined
            ? { amortizationSchedule: b.amortizationSchedule }
            : {}),
          ...(b.ytm !== undefined ? { ytm: b.ytm } : {}),
          ...(b.creditSpread !== undefined
            ? { creditSpread: b.creditSpread }
            : {}),
          ...(b.compoundingFrequency !== undefined
            ? { compoundingFrequency: b.compoundingFrequency }
            : {}),
        };
      });

      const market: PortfolioMarketData = {
        ...(marketData?.settlementDate !== undefined
          ? { settlementDate: marketData.settlementDate }
          : {}),
        ...(marketData?.flatYield !== undefined
          ? { flatYield: marketData.flatYield }
          : {}),
        ...(marketData?.spotCurve !== undefined
          ? { spotCurve: marketData.spotCurve }
          : {}),
        ...(marketData?.creditSpread !== undefined
          ? { creditSpread: marketData.creditSpread }
          : {}),
        ...(globalHolidays !== undefined ? { holidays: globalHolidays } : {}),
        ...(marketData?.compoundingFrequency !== undefined
          ? { compoundingFrequency: marketData.compoundingFrequency }
          : {}),
      };

      const batchResult = pricePortfolio(portfolioBonds, market);

      return {
        totalDirtyPrice: batchResult.totalDirtyPrice.toString(),
        totalCleanPrice: batchResult.totalCleanPrice.toString(),
        totalAccruedInterest: batchResult.totalAccruedInterest.toString(),
        metrics: batchResult.metrics,
        results: batchResult.results.map((item) => ({
          id: item.id,
          index: item.index,
          durationMs: item.durationMs,
          dirtyPrice: item.result.dirtyPrice.toString(),
          cleanPrice: item.result.cleanPrice.toString(),
          accruedInterest: item.result.accruedInterest.toString(),
          dirtyPricePct: item.result.dirtyPricePct.toString(),
          cleanPricePct: item.result.cleanPricePct.toString(),
        })),
      };
    } catch (err) {
      const formatted = formatErrorPayload(err);
      return reply.code(formatted.statusCode).send(formatted.body);
    }
  });

  return app;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  const port = Number(process.env['PORT'] ?? 3000);
  const host = process.env['HOST'] ?? '0.0.0.0';
  const app = buildApp();
  app
    .listen({ port, host })
    .then((address) => {
      console.log(`Bond Pricing Workbench running at ${address}`);
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}
