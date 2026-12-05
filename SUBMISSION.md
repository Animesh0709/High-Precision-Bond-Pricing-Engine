Submission Header: Problem 1 - High-Precision Bond Pricing Engine
Candidate Name: Animesh Tiwari
Institution & Roll Identifier: Vellore Institute of Technology (VIT-AP) | 23BCB7145
GitHub Repository Link: https://github.com/Animesh0709/High-Precision-Bond-Pricing-Engine
Target Commit Hash: 1f8d7211639394989853b8b9a70792d928effb96

## 1. Problem Definition
Institutional fixed-income platforms require deterministic, audit-grade bond valuation across heterogeneous debt instruments—including sovereign G-Secs, corporate NCDs, zero-coupon bonds, step-up coupons, amortizing schedules, and stub-period structures. Standard floating-point arithmetic introduces cumulative rounding drift across multi-year discount factors, while naive day-count and root-finding routines break on leap-year boundaries or distressed yields. The objective is to engineer a reproducible, high-throughput pricing engine that computes clean/dirty prices, accrued interest, Yield-to-Maturity (YTM), duration, convexity, and price elasticity of demand while enforcing strict mathematical invariants.

## 2. Solution Approach with Use Case
**User Workflow (Treasury & Desk Valuation):**
1. **Instrument & Market Ingestion:** Users submit bond term sheets (face value, coupon schedule, day-count, business-day roll convention, stub dates, amortization) alongside a flat yield or zero-coupon spot curve with credit spread via CLI batch files or REST API (`POST /api/price`, `POST /api/batch`).
2. **Schedule & Accrual Resolution:** The engine constructs unadjusted accrual periods backward from maturity, applies business-day roll rules to payment dates, and computes exact accrued interest.
3. **Valuation & Elasticity Analytics:** Cash flows are discounted to output Dirty Price, Clean Price, YTM, Macaulay/Modified Duration, Convexity, DV01, and point/arc Price Elasticity of Demand across yield shocks ($\pm 10\text{bps}$ to $\pm 200\text{bps}$).

**Key Trade-Off & Rationale:** We prioritized **50-digit arbitrary-precision decimal arithmetic (`decimal.js`, `ROUND_HALF_EVEN`)** over native IEEE-754 `number` operations. While native floats execute ~4x faster, IEEE-754 representation errors violate accounting identities ($P_{\text{dirty}} = P_{\text{clean}} + AI$) and destabilize Newton-Raphson derivatives on long-dated instruments.

## 3. User Interface Design
A lightweight interactive single-page web UI (`public/index.html`, served via Fastify at `GET /`) enables live term-sheet editing, cash-flow schedule inspection, and real-time visualization of Price-vs-Yield convexity and Price Elasticity curves without external frontend build overhead.

## 4. System Architecture & Technical Approach
* **Decimal & Calendar Core (`src/core/decimal.ts`, `calendar.ts`, `daycount.ts`):** Pure UTC date arithmetic eliminates timezone drift. Exact industry formulas implement `30/360` (US), `30E/360`, `ACT/360`, `ACT/365F`, and `ACT/ACT ISDA` (splitting leap `/366` and non-leap `/365` days), paired with `UNADJUSTED`, `FOLLOWING`, `MODIFIED_FOLLOWING`, and `PRECEDING` roll rules.
* **Cash-Flow & Pricing Engine (`schedule.ts`, `pricer.ts`):** Supports flat YTM discounting $PV_i = CF_i (1 + y/f)^{-t_i f}$ and log-linear discount factor interpolation over spot zero curves with $z$-spread $DF(t_i) = e^{-(r(t_i)+s)t_i}$. YTM inversion pairs analytical-derivative **Newton-Raphson** with a bracketed **Brent's method fallback** (`[-0.50, 5.00]`) for guaranteed convergence.
* **Risk & Elasticity (`risk.ts`):** Computes $D_{\text{mac}}$, $D_{\text{mod}}$, second-order Convexity, DV01, and yield price elasticity $\varepsilon_y = \frac{\partial P/P}{\partial y/y} = -D_{\text{mod}} \cdot y$.

## 5. Invariants, Concurrency & Edge Conditions
Using `fast-check` property-based fuzzing across 200+ randomized bonds and deterministic CLI checks, the engine enforces five invariants:
1. **Accounting Identity:** $|P_{\text{dirty}} - (P_{\text{clean}} + AI)| = 0$ (`0.000e+0` max error).
2. **YTM Round-Trip Parity:** $|P(\text{YTM}(P)) - P| \le 4.478 \times 10^{-16}$.
3. **Par Bond Theorem:** On coupon dates with $y = c$, $P_{\text{clean}} = P_{\text{dirty}} = \text{FaceValue}$ (`1.340e-45` max error).
4. **Monotonicity & Convexity Bound:** $y_2 > y_1 \implies P(y_2) < P(y_1)$ and $P(y+\Delta y) > P(y)(1 - D_{\text{mod}}\Delta y)$.
5. **Zero-Coupon Limit:** $c = 0 \implies D_{\text{mac}} = T$ (`1.000e-49` max error).

Edge cases tested include Feb 28/29 leap-year rollovers, 31st-day EOM adjustments, short/long front and back stubs, step-up coupons, and amortizing principals.

## 6. Empirical Benchmarks & Performance Metrics
Benchmarked inside the pinned `node:20-alpine` Docker container (`make run`) on Apple Silicon (MacBook Air, 5,000 heterogeneous bonds, valuation date `2026-12-07` UTC, 50-digit precision):
* **Total Batch Execution Time:** `10,806.85 ms` (`6,597.46 ms` native host)
* **Latency Percentiles:** `p50 = 1.8626 ms` (`1.2147 ms` native), `p95 = 4.5381 ms`, `p99 = 5.5557 ms`
* **Sustained Throughput:** `462.7 bonds/sec` containerized (`757.9 bonds/sec` native) with 42/42 automated tests passing.

## 7. Trade-Off Analysis & Scalability Limits
* **Trade-Off:** Arbitrary-precision `Decimal` objects allocate heap memory per operation, trading raw V8 float speed for exact numerical determinism.
* **10x Scale Bottleneck & Remediation:** At 50,000+ bonds/sec, single-threaded Node.js event-loop execution saturates one CPU core and GC pressure rises from short-lived `Decimal` allocations. Remediation involves partitioning batches across a `worker_threads` pool, caching identical date/day-count schedule keys via LRU memoization, and offloading hot inner loops to a Rust/WASM fixed-point decimal module.

## 8. AI Assistance Audit Log (Mandatory)
* **Tools Used:** Gemini (architectural decomposition and verification) and Antigravity (code generation).
* **Defect Diagnosis & Fix:** During initial `30/360` US day-count implementation, the AI assistant applied the `D2 = 30` adjustment whenever `D2 === 31` unconditionally, omitting the standard NASD rule requiring `D1` to be `30` or `31` first (causing off-by-one accrual errors on periods starting mid-month and ending on the 31st, such as Mar 15 to Mar 31). Diagnosed via targeted unit tests in `tests/unit/daycount.test.ts` and fixed by enforcing `if (d2 === 31 && (d1 === 30 || d1 === 31)) d2 = 30`.
