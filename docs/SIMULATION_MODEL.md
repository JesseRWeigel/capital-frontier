# Simulation Model

Capital Frontier is designed to teach relationships and tradeoffs, not forecast exact asset prices. All random behavior is generated from a seed stored in the save file, making a campaign deterministic when replayed from the same state.

## Macro state

The monthly model tracks:

- Federal-funds policy rate
- Inflation
- Real economic growth
- Unemployment
- Ten-year Treasury yield
- Risk appetite
- Credit impulse
- Money growth

Variables mean-revert toward long-run anchors while influencing one another. Policy rates respond quarterly to inflation and growth. Event modifiers decay over subsequent months rather than changing prices permanently in one step.

## Market returns

Each asset has an annual drift, volatility, income yield, and sensitivities to growth, inflation, rates, and risk appetite. Monthly returns combine these factors with seeded shocks. The model includes fractional units and execution costs.

This is a stylized factor model. It does not reproduce an exchange order book, intraday trading, issuer-specific fundamentals, or live prices.

## Taxes

The model begins with the 2026 single-filer federal brackets and standard deduction. It includes:

- Progressive ordinary-income tax
- Preferential long-term capital-gain rates
- Payroll tax
- Simplified self-employment tax
- Net investment income tax
- Simplified 4.5% state income tax
- Property depreciation
- Withholding and quarterly estimated payments
- April settlement of the prior tax year

Bracket thresholds and the standard deduction grow by a modeled 2% annually. The game omits many deductions, credits, filing statuses, entity elections, basis adjustments, loss limitations, and state-specific rules.

## Businesses

Business revenue is influenced by scale, health, real growth, technology exposure, labor pressure, energy pressure, and operating noise. Profit can be distributed or reinvested. Valuation is based on annualized operating profit and a business-specific multiple, subject to a minimum recovery value.

## Property

Property combines rent, vacancy, expenses, amortizing debt, depreciation, repairs, appreciation, rate sensitivity, and transaction costs. Residential and commercial properties use different modeled mortgage terms and spreads.

## Margin and derivatives

Eligible public-market collateral supports initial borrowing up to 50% of value. A 30% modeled house-maintenance ratio is used for forced liquidation. Real brokers can impose different and changing requirements.

Options use a simplified premium, strike, intrinsic value, time value, and six-month expiry. Futures use eight times notional exposure with monthly mark-to-market and maintenance checks.

## Projects and events

Events are gated by compatible conditions such as inflation, growth, rates, risk appetite, credit, technology maturity, and calendar year. Event choices and quarterly deals create projects with:

- Capital committed up front
- A fixed resolution horizon
- A disclosed success probability
- A success payout multiple
- A failure recovery rate

Knowledge and reputation can improve success odds within capped limits. Project profits enter the tax ledger as realized gains.

## Limitations

The future technology events are plausible scenarios, not predictions. Bankruptcy, taxes, securities, derivatives, mortgages, and business operations are simplified substantially. The game should not be used to make real financial decisions.

## Benchmark mode (experimental engine API)

The Node engine exposes `createBenchmarkGame(scenarioId, seed)` with an explicit
starting scenario and unsigned 32-bit seed. It uses the same simulation and
legal action methods as the browser game. It separates macro, public-market
and event random draws from operating-business, property and venture-project
draws. Thus owning an extra business does not silently change the market shocks
or event schedule in a paired run. Ordinary `createGame` campaigns and old
saves retain their original random trajectories.

Compare policies on identical sets of scenarios and seeds, including losses.
There are important limitations: private operating risks still share a stream,
and the existing event-protection mechanic can modify public prices at the
player level even with identical exogenous shocks. Consequently this is only a
reproducibility primitive, not a finalized common-market-price benchmark.
The Node-only `benchmark.js` module exposes
`createBenchmarkSession(scenarioId, seed)` for a trusted driver. For example:

```js
const { createBenchmarkSession } = require("./benchmark.js");
const trial = createBenchmarkSession("bootstrap", 42); // driver-only seed
const observation = JSON.parse(trial.observe());
const result = JSON.parse(trial.step(JSON.stringify({
  name: "buyAsset", args: ["vti", 5000]
})));
```

Pass policies the serialized observation, not the session object, seed, or raw
engine state. The session returns detached JSON, only exposes enumerated
observation fields, rejects unknown actions and wrong argument types without
changing the simulation, and prevents actions after the twentieth year. The
allowed action names and positional arguments mirror the engine's transaction,
event, deal, bankruptcy and month-advance functions. Monetary amounts must be
positive finite JSON numbers (or `"all"` for selling an asset), identifiers
are strings, and business reinvestment rates are numbers between 0 and 0.5.
The return values are JSON with `ok` and `message`; get the next observation
via `observe()`. This is a driver boundary, not a sandbox for arbitrary code
execution or a guarantee that observations cannot reveal statistical clues to
the PRNG. Drivers must isolate policies from engine files, choose held-out
seeds, and impose equal action and compute budgets.

For terminal comparisons, call `JSON.parse(trial.result())` after all 240
months have advanced. Earlier calls return `status: "incomplete"` and the
elapsed month count, not an eligible final score. An accounting-version-1
complete report uses nominal, simulated dollars:

- `rawNetWorth` retains the game's existing balance-sheet valuation.
- `derivativeCloseoutProceeds` credits any open options at the current voluntary
  close value (including remaining time value) and any futures at their remaining
  positive margin. The simulated closeouts also book gains/losses, including
  previous futures maintenance deposits as contributed capital rather than gains.
- `accruedTaxBalance` sums still-unsettled balances, including the modeled
  partial final year and derivative closeout gains/losses. Positive amounts are
  owed; negative amounts are receivable refunds. The engine's tax rules and
  deductions are used as-is, without inventing new tax law or charging taxes on
  unrealized gains in unsold non-derivative property, securities or businesses.
- `terminalNetWorth` is the ordinary marked balance sheet after hypothetical
  derivative closeout, minus accrued tax. `terminalCash` is cash after those
  same adjustments; it is not full liquidation proceeds and does not subtract
  the principal of non-cash debt again.
- `unresolvedProjects` reports count and committed capital but credits zero:
  projects cannot be sold before resolution, so neither expected payouts nor
  post-horizon RNG draws are scored. The driver must not advance the economy
  beyond the horizon to pick up lucky outcomes.
- Starting net worth, insolvency count and margin-call count are also reported
  to aid interpretation. Use the same starting scenario/seed set for comparisons.

The report is repeatable and does not change the actual session or its final
observation. It is a terminal accounting convention, not a complete
liquidation, a risk-adjusted return metric, or a real investment performance
measure. The Node-only trusted baseline driver below explicitly budgets action
attempts; external compute/time limits and comprehensive risk measurements
remain open. No results here establish a model ranking or ability to earn
real-world money.

### Reproducible offline baselines

Run `node benchmark-runner.js` (Node, no packages/model calls needed). The CLI
writes a JSON report comparing the following two intentionally simple policies
on all three starting scenarios and public smoke seeds 5, 14 and 42:

- `cashOnly` accepts the default salary, living expenses, and debt processing,
  without optional transactions.
- `monthlyBroadMarket` buys up to 1,000 nominal simulated dollars of the
  broad-market VTI asset per month, maintaining six months of the currently
  observed living expenses in cash. If less than 100 dollars are available
  above that reserve it skips the purchase. No borrowing, sales, or event
  choices. These are fixed reference policies, not investment advice.

Each run has 240 driver-controlled month advances and four attempted actions
per month by default (configurable from 1 to 50, the same for both policies).
`runTrial({ scenario, seed, policy, actionBudget })` accepts a synchronous
trusted callback that sees only `observe()` and `request(actionJson)` on a
month-scoped object. Every request within its allowance consumes one slot,
including malformed JSON, rejected transactions and attempts to advance time.
Excess requests are rejected without reaching the engine and counted separately.
Unused slots expire each month; retained callbacks cannot affect later months.
Only the driver advances time. A policy exception or asynchronous return fails
the run instead of yielding a final score. Observations themselves do not cost
action slots. This is an offline in-process driver for trusted code, not a
sandbox or a bound on policy execution/token usage.

The report includes the terminal accounting snapshot described above, action
counts, end-of-trial VTI price as a simple cross-policy check, and maximum
dollar and fractional drawdown from the observed raw net worth through the
initial and each post-advance month-end snapshot. Those two maxima need not
occur in the same month. Drawdown may exceed 100% if observed wealth becomes
negative; the fraction is only measured from a positive peak. It also includes
the number of post-advance months with nonpositive raw net worth and the
terminal bankruptcy and margin-call counts. These are incomplete risk
measurements: transient intramonth lows, unsettled taxes, open derivative
values, unliquidated opportunity capital, and bankruptcies resolved within a
month are not captured by raw month-end drawdown. Compare terminal wealth
and liquidity separately. No real market data or actual model evaluation is
involved.

For example, `runBaselines([{ scenario: "bootstrap", seed: 42 }], 4)`
reproduces a single pair. Public seeds are regression controls, not held-out
evaluation data. The two supplied policies never activate event protection,
so their VTI prices can be compared directly, but the wider simulation's
player-specific market protection limitation remains; do not use the driver
alone as evidence of a common market path for arbitrary strategies.
