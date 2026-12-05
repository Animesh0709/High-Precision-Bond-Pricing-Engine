# Fixed-Income Bond Pricing, Yield Solver & Elasticity Engine

A deterministic, institutional-grade fixed-income valuation, risk sensitivity, and portfolio analytics engine built with strict TypeScript, Node.js 20+, and 50-digit arbitrary-precision `decimal.js` arithmetic (`ROUND_HALF_EVEN`).

---

## System Architecture Flow

```
Term Sheet JSON / API Input
   │
   ▼
[1. Core Precision & Calendar] ── src/core/decimal.ts, src/core/calendar.ts
   │  • 50-digit Decimal (ROUND_HALF_EVEN)
   │  • Pure UTC dates, Indian NSE/RBI holidays, Roll conventions
   ▼
[2. Day-Count Engine] ────────── src/core/daycount.ts
   │  • 30/360 (US NASD), 30E/360, ACT/360, ACT/365F, ACT/ACT_ISDA
   ▼
[3. Cash-Flow Schedule] ──────── src/core/schedule.ts
   │  • Backward unadjusted accrual grid, roll-adjusted paymentDate
   │  • Front/back stubs, step-up coupons, principal amortization
   ▼
[4. Pricing & Hybrid Solver] ─── src/core/pricer.ts
   │  • Accrued Interest (AI), Flat Yield, Log-Linear Spot Curve + Z-Spread
   │  • Hybrid YTM Solver: Analytical Newton-Raphson + Brent [-0.50, 5.00]
   ▼
[5. Risk & Elasticity] ───────── src/core/risk.ts
   │  • Macaulay/Modified Duration, Convexity, DV01
   │  • Point & Arc Elasticity, 10-point Taylor vs. Exact Repricing table
   ▼
[6. Execution Surfaces]
   ├── Batch Engine (src/engine/batch.ts) ── p50/p95/p99 latency & throughput
   ├── CLI Runner (src/cli.ts) ───────────── 12-bond report, invariants, 5k bench
   └── Fastify Server + UI (src/server/app.ts, public/index.html)
```

---

## Mathematical Formulations

### 1. Day-Count Year Fractions ($\alpha_i$)
- **30/360 (US NASD)** and **30E/360 (Eurobond)**:
  $$\alpha = \frac{360(Y_2 - Y_1) + 30(M_2 - M_1) + (D_2 - D_1)}{360}$$
- **ACT/360**: $\alpha = \frac{\Delta \text{days}}{360}$
- **ACT/365F**: $\alpha = \frac{\Delta \text{days}}{365}$
- **ACT/ACT (ISDA)**:
  $$\alpha = \sum_{y=Y_1}^{Y_2} \frac{\text{days}_y}{\text{daysInYear}(y)}, \quad \text{daysInYear}(y) \in \{365, 366\}$$

### 2. Cash Flows & Accrued Interest ($AI$)
For period $i$ with unadjusted accrual boundaries $[\text{start}_i, \text{end}_i]$, opening notional $N_i$, and effective annual coupon rate $c_i$:
$$CF_i = N_i \cdot c_i \cdot \alpha_i + \text{PrincipalRedemption}_i$$
At settlement date $t_s \in (\text{start}_i, \text{end}_i)$ with $f > 0$:
$$AI = N_i \cdot c_i \cdot \alpha(\text{start}_i, t_s)$$
($AI = 0$ on coupon boundary dates and for zero-coupon bonds $f = 0$.)

### 3. Valuation Modes
- **Flat Yield (YTM) Mode** (compounding frequency $f$, time to payment $t_i$):
  $$P_{\text{dirty}}(y) = \sum_{t_i > 0} CF_i \cdot \left(1 + \frac{y}{f}\right)^{-t_i \cdot f}, \qquad P_{\text{clean}} = P_{\text{dirty}} - AI$$
- **Spot Zero-Coupon Curve + Z-Spread ($s$) Mode**:
  Log-linear discount factor interpolation on $(T_k, r_k)$ with flat zero-rate endpoint extrapolation:
  $$r(t) \cdot t = (1 - w)\, r_k T_k + w\, r_{k+1} T_{k+1}, \quad w = \frac{t - T_k}{T_{k+1} - T_k}$$
  $$DF(t_i) = e^{-(r(t_i) + s)\cdot t_i}, \qquad P_{\text{dirty}} = \sum_{t_i > 0} CF_i \cdot DF(t_i)$$

### 4. Hybrid YTM Solver
Solves $P_{\text{dirty}}(y) - P_{\text{target}} = 0$ to tolerance $< 10^{-14}$ using analytical Newton-Raphson:
$$\frac{dP}{dy} = -\sum_{t_i > 0} CF_i \cdot t_i \cdot \left(1 + \frac{y}{f}\right)^{-(t_i \cdot f + 1)}$$
guarded by a Brent's method bracketed fallback on $[-0.50, 5.00]$ (expanded automatically if required).

### 5. Duration, Convexity, DV01 & Price Elasticity of Demand
- **Macaulay Duration**: $D_{\text{mac}} = \dfrac{\sum_i t_i \cdot PV(CF_i)}{P_{\text{dirty}}}$
- **Modified Duration**: $D_{\text{mod}} = \dfrac{D_{\text{mac}}}{1 + y/f}$
- **Convexity**: $C = \dfrac{1}{P_{\text{dirty}}}\dfrac{d^2 P_{\text{dirty}}}{dy^2} = \dfrac{\sum_i t_i (t_i + 1/f) PV(CF_i)}{P_{\text{dirty}}(1 + y/f)^2}$
- **DV01**: $\text{DV01} = P_{\text{dirty}}(y) - P_{\text{dirty}}(y + 0.0001)$
- **Point Elasticity of Demand**: $\varepsilon_y = \dfrac{\partial P / P}{\partial y / y} = -D_{\text{mod}} \cdot y$
- **Arc Elasticity** across yield shock $\Delta y = y_1 - y_0$:
  $$\varepsilon_{\text{arc}} = \frac{P_1 - P_0}{P_1 + P_0} \cdot \frac{y_1 + y_0}{y_1 - y_0}$$
- **1st & 2nd-Order Taylor Approximations**:
  $$\Delta P_{\text{1st}} = -D_{\text{mod}}\, P_{\text{dirty}}\, \Delta y, \qquad \Delta P_{\text{2nd}} = \left(-D_{\text{mod}}\,\Delta y + \frac{1}{2} C\, (\Delta y)^2\right) P_{\text{dirty}}$$

---

## Directory Layout

```
yubi-challenge-bond-pricing/
├── Dockerfile
├── Makefile
├── README.md
├── package.json
├── package-lock.json
├── tsconfig.json
├── tsconfig.test.json
├── SUBMISSION.md
├── data/
│   └── sample_bonds.json          # 12 Indian G-Secs, NCDs, ZCB, Step-Up, Amortizing, Stub, Spot+Z-Spread
├── public/
│   └── index.html                 # Interactive Fixed-Income Workbench UI
├── src/
│   ├── cli.ts                     # CLI valuation, 5-invariant verifier & 5,000-bond benchmark
│   ├── core/
│   │   ├── decimal.ts             # 50-digit Decimal (ROUND_HALF_EVEN), pow, exp, ln
│   │   ├── calendar.ts            # Pure UTC dates, NSE/RBI holidays, roll conventions
│   │   ├── daycount.ts            # 30/360, 30E/360, ACT/360, ACT/365F, ACT/ACT_ISDA
│   │   ├── schedule.ts            # Deterministic schedule generator + domain validation
│   │   ├── pricer.ts              # AI, Flat Yield, Spot Curve + Z-Spread, Newton+Brent YTM
│   │   └── risk.ts                # D_mac, D_mod, Convexity, DV01, Point/Arc Elasticity, shocks
│   ├── engine/
│   │   └── batch.ts               # High-throughput pricePortfolio with p50/p95/p99 metrics
│   └── server/
│       └── app.ts                 # Fastify REST API + static UI server
└── tests/
    ├── unit/                      # daycount, schedule, pricer, risk, server unit tests
    ├── invariants/                # fast-check property tests (>=200 randomized bonds)
    └── stress/                    # 5,000-bond deterministic parity & throughput benchmark
```

---

## Quick Start

### One-Command Docker Execution
```bash
make run
```
Runs `docker build -t yubi-bond-pricer . && docker run --rm yubi-bond-pricer`, executing `npm ci`, TypeScript compilation, the full test suite during build, and the CLI portfolio/invariant/5,000-bond benchmark.

### Launch Interactive Web UI & REST API
```bash
# Local Node.js (http://localhost:3000)
make serve

# Or via Docker
docker run --rm -p 3000:3000 yubi-bond-pricer node dist/server/app.js
```

### Local Development Commands
```bash
npm ci
npm run typecheck
npm test
npm run build
node dist/cli.js
```

---

## REST API Examples

### Health Check
```bash
curl -s http://localhost:3000/health
```

### Price Bond & Compute Risk / Elasticity (`POST /api/price`)
```bash
curl -s -X POST http://localhost:3000/api/price \
  -H "Content-Type: application/json" \
  -d '{
    "issueDate": "2023-08-14",
    "maturityDate": "2033-08-14",
    "settlementDate": "2026-12-07",
    "faceValue": "100",
    "couponRate": "0.0718",
    "frequency": 2,
    "dayCountConvention": "30/360",
    "rollConvention": "FOLLOWING",
    "useIndianHolidays": true,
    "mode": "FLAT_YIELD",
    "ytm": "0.0695"
  }'
```

### Solve YTM from Target Price (`POST /api/ytm`)
```bash
curl -s -X POST http://localhost:3000/api/ytm \
  -H "Content-Type: application/json" \
  -d '{
    "issueDate": "2023-08-14",
    "maturityDate": "2033-08-14",
    "settlementDate": "2026-12-07",
    "faceValue": "100",
    "couponRate": "0.0718",
    "frequency": 2,
    "dayCountConvention": "30/360",
    "rollConvention": "FOLLOWING",
    "cleanPrice": "101.1829"
  }'
```

### Batch Portfolio Valuation (`POST /api/batch`)
```bash
curl -s -X POST http://localhost:3000/api/batch \
  -H "Content-Type: application/json" \
  -d '{
    "bonds": [
      {
        "id": "GSEC-2033",
        "issueDate": "2023-08-14",
        "maturityDate": "2033-08-14",
        "faceValue": "100",
        "couponRate": "0.0718",
        "frequency": 2,
        "dayCountConvention": "30/360",
        "rollConvention": "FOLLOWING"
      }
    ],
    "marketData": {
      "settlementDate": "2026-12-07",
      "flatYield": "0.0695",
      "useIndianHolidays": true
    }
  }'
```
