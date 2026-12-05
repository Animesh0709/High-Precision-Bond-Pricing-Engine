import { afterAll, describe, expect, it } from 'vitest';
import { toDecimal } from '../../src/core/decimal.js';
import { buildApp } from '../../src/server/app.js';

describe('server/app (Fastify REST API & UI)', () => {
  const app = buildApp();

  afterAll(async () => {
    await app.close();
  });

  it('serves GET /health and GET / HTML UI', async () => {
    const health = await app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    const body = health.json() as { status: string; precision: number; rounding: string };
    expect(body.status).toBe('ok');
    expect(body.precision).toBe(50);
    expect(body.rounding).toBe('ROUND_HALF_EVEN');

    const home = await app.inject({ method: 'GET', url: '/' });
    expect(home.statusCode).toBe(200);
    expect(home.headers['content-type']).toContain('text/html');
    expect(home.body).toContain('Fixed-Income Bond Pricing');
  });

  it('prices a bond via POST /api/price and solves YTM via POST /api/ytm', async () => {
    const sampleRes = await app.inject({ method: 'GET', url: '/api/sample-bonds' });
    expect(sampleRes.statusCode).toBe(200);
    const sampleData = sampleRes.json() as {
      settlementDate: string;
      spotCurve: Array<{ tenorYears: string; zeroRate: string }>;
      instruments: Array<Record<string, unknown>>;
    };
    expect(sampleData.instruments).toHaveLength(12);

    const priceRes = await app.inject({
      method: 'POST',
      url: '/api/price',
      payload: {
        issueDate: '2024-01-15',
        maturityDate: '2029-01-15',
        settlementDate: '2026-12-07',
        faceValue: '100',
        couponRate: '0.075',
        frequency: 2,
        dayCountConvention: '30/360',
        rollConvention: 'MODIFIED_FOLLOWING',
        useIndianHolidays: true,
        mode: 'FLAT_YIELD',
        ytm: '0.07',
      },
    });
    expect(priceRes.statusCode).toBe(200);
    const priced = priceRes.json() as {
      valuation: { cleanPrice: string; dirtyPrice: string; accruedInterest: string };
      risk: { modifiedDuration: string; convexity: string; pointElasticity: string; shockTable: unknown[] };
      schedule: { periods: unknown[] };
      curvePoints: unknown[];
    };
    expect(toDecimal(priced.valuation.dirtyPrice).gt(toDecimal(priced.valuation.cleanPrice))).toBe(true);
    expect(priced.risk.shockTable).toHaveLength(10);
    expect(priced.schedule.periods).toHaveLength(10);
    expect(priced.curvePoints.length).toBeGreaterThan(5);

    const ytmRes = await app.inject({
      method: 'POST',
      url: '/api/ytm',
      payload: {
        issueDate: '2024-01-15',
        maturityDate: '2029-01-15',
        settlementDate: '2026-12-07',
        faceValue: '100',
        couponRate: '0.075',
        frequency: 2,
        dayCountConvention: '30/360',
        rollConvention: 'MODIFIED_FOLLOWING',
        useIndianHolidays: true,
        cleanPrice: priced.valuation.cleanPrice,
      },
    });
    expect(ytmRes.statusCode).toBe(200);
    const solved = ytmRes.json() as { ytm: string; residual: string };
    expect(toDecimal(solved.ytm).sub('0.07').abs().lt('1e-12')).toBe(true);
  });

  it('prices a portfolio batch via POST /api/batch and returns 400 on invalid term sheets', async () => {
    const batchRes = await app.inject({
      method: 'POST',
      url: '/api/batch',
      payload: {
        bonds: [
          {
            id: 'B1',
            issueDate: '2024-01-15',
            maturityDate: '2028-01-15',
            faceValue: '1000',
            couponRate: '0.075',
            frequency: 2,
            dayCountConvention: '30/360',
            rollConvention: 'FOLLOWING',
          },
          {
            id: 'B2',
            issueDate: '2024-01-15',
            maturityDate: '2029-01-15',
            faceValue: '1000',
            couponRate: '0',
            frequency: 0,
            dayCountConvention: 'ACT/365F',
            rollConvention: 'UNADJUSTED',
          },
        ],
        marketData: {
          settlementDate: '2026-12-07',
          flatYield: '0.07',
          useIndianHolidays: true,
        },
      },
    });
    expect(batchRes.statusCode).toBe(200);
    const batchBody = batchRes.json() as {
      results: unknown[];
      metrics: { count: number; throughputPerSec: number };
    };
    expect(batchBody.results).toHaveLength(2);
    expect(batchBody.metrics.count).toBe(2);
    expect(batchBody.metrics.throughputPerSec).toBeGreaterThan(0);

    const invalidRes = await app.inject({
      method: 'POST',
      url: '/api/price',
      payload: {
        issueDate: '2025-01-15',
        maturityDate: '2026-01-15',
        settlementDate: '2027-01-15',
        faceValue: '100',
        couponRate: '0.07',
        frequency: 2,
        dayCountConvention: '30/360',
        rollConvention: 'UNADJUSTED',
      },
    });
    expect(invalidRes.statusCode).toBe(400);
    const errBody = invalidRes.json() as { error: { code: string } };
    expect(errBody.error.code).toBe('INVALID_DATE_RANGE');
  });
});
