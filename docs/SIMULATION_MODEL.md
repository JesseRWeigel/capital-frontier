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

Each asset has an annual drift, volatility, income yield, and sensitivities to growth, inflation, rates, and risk appetite. Monthly price returns combine price drift and market factors with seeded shocks; income is paid separately. Treasury bills distribute the current modeled annual policy rate minus 0.2 percentage points (floor 0.2%) monthly from the opening holding and price. Their quote has zero annual drift, while retaining low-volatility price and rate/sentiment changes. The browser and benchmark asset catalog display that same variable income yield. The model includes fractional units and execution costs.

This is a stylized factor model. It does not reproduce an exchange order book, intraday trading, issuer-specific fundamentals, or live prices.

## Taxes

The model begins with the 2026 single-filer federal brackets and standard deduction. It includes:

- Progressive ordinary-income tax
- Preferential long-term capital-gain rates stacked above taxable ordinary income, using the remaining standard deduction and the modeled 0%, 15%, and 20% bands
- Payroll tax
- Simplified self-employment tax
- Net investment income tax
- Simplified 4.5% state income tax
- Property depreciation
- Withholding and quarterly estimated payments
- April settlement of the prior tax year

Bracket thresholds and the standard deduction grow by a modeled 2% annually. Monthly federal wage withholding annualizes current gross wages and uses the same indexed deduction as the annual tax assessment. The game omits many deductions, credits, filing statuses, entity elections, basis adjustments, loss limitations, and state-specific rules.

## Businesses

Business revenue is influenced by scale, health, real growth, technology exposure, labor pressure, energy pressure, and operating noise. Ordinary operating setbacks reduce the month’s profit before distributions and voluntary reinvestment, and are included in modeled taxable business cash flow. Profit can be distributed or reinvested. A newly opened company is marked at its startup capital cost, excluding the 4% formation expense. An expansion initially adds only its actual paid capital cost to the carrying mark. Each completed operating month refreshes an appraisal that blends invested capital (excluding formation costs, capped at the mature appraisal) toward the existing annualized modeled operating profit multiple over twelve months. The mature appraisal retains the 35% minimum recovery estimate. This is a stylized recognition of operating history, not a guarantee of a sale price; 6% brokerage and legal costs still reduce sale proceeds. No immediate opening or expansion can create a positive marked-value gain simply by committing cash. Existing saves without a carrying mark use elapsed operating age for their first appraisal; mature holdings retain the previous multiple, and later operations update the mark normally.

## Property

Property combines rent, vacancy, expenses, amortizing debt, depreciation, repairs, appreciation, rate sensitivity, and transaction costs. Residential and commercial properties use different modeled mortgage terms and spreads.

## Margin and derivatives

Eligible public-market collateral supports initial borrowing up to 50% of value. A 30% modeled house-maintenance ratio is used for forced liquidation. If collateral is exhausted, available cash goes toward the remaining margin debt; any unpaid deficiency remains due rather than being forgiven or treated as 100% equity. Real brokers can impose different and changing requirements. Forced sales classify realized gain or loss at the completed settlement month (the same modeled holding period as a voluntary sale after that advance).

Options use a simplified premium, strike, intrinsic value, time value, and six-month expiry. Futures use eight times opening notional exposure, fixing the underlying quantity at entry (notional divided by entry price). Monthly mark-to-market is that quantity times the signed price change, so cumulative gains telescope to the entry-to-current change rather than resetting exposure each month. Maintenance checks and top-ups remain unchanged. Existing saves preserve prior balances and use the corrected rule for future advances. If liquidation exhausts margin and available top-ups, the unpaid deficit remains a negative cash balance.

## Projects and events

Events are gated by compatible conditions such as inflation, growth, rates, risk appetite, credit, technology maturity, and calendar year. Event choices and quarterly deals create projects with:

- Capital committed up front
- A fixed resolution horizon
- A disclosed success probability
- A success payout multiple
- A failure recovery rate

Knowledge and reputation can improve success odds within capped limits. Project profits enter the tax ledger as realized gains.

## Limitations

The future technology events are plausible scenarios, not predictions. Bankruptcy, taxes, securities, derivatives, mortgages, and business operations are simplified substantially. The game should not be used to make real financial decisions. In this simplified bankruptcy model, active illiquid project stakes are surrendered with no liquidation value or later payout; completed past outcomes and taken-deal history are retained.

## Benchmark mode (experimental engine API)

The Node engine exposes `createBenchmarkGame(scenarioId, seed)` with an explicit
starting scenario and unsigned 32-bit seed. It uses the same simulation and
legal action methods as the browser game. It separates macro, public-market
and event random draws from operating-business, property and venture-project
draws. Thus owning an extra business does not silently change the market shocks
or event schedule in a paired run. Ordinary `createGame` campaigns and old
saves retain their original random streams (the market price rule below applies to future advances).

Compare policies on identical sets of scenarios and seeds, including losses.
Private operating risks still share a stream, so acquiring a different number
of businesses, properties or projects can change their private outcomes.
However, benchmark market-model versions 2 and later keep every public quote common
across policies for a given seed, even when one selects event protection.
In ordinary campaigns the original protection mechanic still dampens falling
prices. In benchmarks it instead pays a cash settlement for 35% of observed
monthly spot-price declines for six advances, summed across covered assets
and rounded to cents. Coverage per asset is the lesser of units owned at
purchase and units still held when the month advances; newly acquired assets
and exposure beyond that cap do not receive payments. Coverage is not a
tradable position, has no derivative coverage and is replaced (not stacked)
if protection is purchased again. A sold unit receives no payment unless it
is held again at advance time within the original cap. Payment enters the
simulated short-term gains ledger; the premium is an expense and is not a
separate tax deduction. The displayed event premium is an indicative quote; at purchase the benchmark recalculates 1.2% of current spot holdings (minimum $500, maximum $25,000), requires at least $1,000 in eligible spot holdings, and checks affordability before changing state. This is a game convention, not an insurance product
or tax recommendation. Existing browser games and ordinary saves are unchanged.
Start fresh for scored benchmark trials; pre-version-2 benchmark states with
an active protection but no recorded covered units cannot claim a cash credit.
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
  signed margin balance. The simulated closeouts also book gains/losses, including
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
  beyond the horizon to pick up lucky outcomes. The paired comparator retains
  this diagnostic for each outcome and refuses contradictory counts, committed
  capital, or nonzero credited value; this does not authenticate the receipt.
- Starting net worth, insolvency count and margin-call count are also reported
  to aid interpretation. Use the same starting scenario/seed set for comparisons.

A complete report includes `accountingVersion: 3`: property capital repairs are included in monthly and cumulative rental cash flow, matching actual cash outlays; the modeled tax ledger is unchanged (repairs are not treated as current operating deductions). Version 2 incorporated operating setbacks: operating setbacks are included in monthly business profit, reinvestment eligibility, taxable business cash flow, and stressed loss diagnostics. Version 1 reports omitted operating setbacks from these totals, and version 2 reports omitted repair outlays from rental cash-flow diagnostics; do not compare across versions. The reduced ownership report carries the same accounting marker.

A complete report includes `capitalTaxVersion: 3`: short and long realized gains offset opposing losses before taxation, net losses reduce simulated ordinary income by at most $3,000/year, and unused capital losses carry forward by class (short losses consumed first). Version 2 also stacks long-term gains across the existing modeled preferential tax brackets instead of charging a flat rate determined solely by ordinary income. Version 3 caps the modeled investment surtax at net investment income; wages and operating income alone do not incur it. The simplified ledger treats business and rental operating income together as ordinary operating income. These are simulation thresholds, not current tax-law guidance. The simplified deduction is applied annually without separate taxable-income carryover calculations. Legacy closed years remain settled as before; missing carry fields default to zero. Use freshly seeded runs with matching markers; the reduced ownership comparison report also carries this tax marker.

A complete report includes `derivativeExecutionVersion: 1` for fixed-quantity futures settlement. Older reports lack this marker; compare futures policies only with matching execution versions.

A complete report also includes `marketModelVersion: 6`. Version 6 recalculates event reconfiguration costs against the participating businesses’ current marked value at purchase (2%, minimum $1,500, maximum $50,000). The indicative quote is not a fixed price after acquisitions, expansions or sales; reconfiguration requires at least one currently owned business and sufficient cash at the actual price. Ordinary browser-game responses retain their existing behavior. Version 5 recalculates the protection premium from covered spot exposure at purchase instead of accepting a stale event quote. Version 4 clears temporary event trend residuals after their final active month, rather than freezing them indefinitely. Existing saves with expired residuals clear them on their next advance. Overlapping events retain the existing shared timer and decay rule. Version 2 introduced
common-price protection; version 3 removes duplicate Treasury bill carry from
price appreciation while retaining cash income and the same seeded market shocks.
Existing saves retain past prices and balances, but new monthly advances use
the corrected rule. Start fresh and compare only matching market versions.
The result includes
`businessValuationVersion: 1` for the operating-history appraisal above.
Older reports without the latter field use immediate mature business marks;
do not compare their business allocation results directly with new trials. The
`assetExecutionVersion: 2` field distinguishes FIFO acquisition lots: a sale
consumes the oldest units first, allocates net proceeds proportionately by
units sold, and classifies each lot's gain or loss using its acquisition month
and the game's existing 12-month threshold. Forced margin sales use the
completed settlement month. New buys in the same simulated month coalesce;
legacy saves preserve their aggregate basis and first acquisition date as a
single lot because their separate purchase dates are unavailable. Aggregate
holding fields are retained in observations. Version 1 supported explicit
full liquidations of sub-$25 residual holdings but classified all sales by
the first purchase's age at an averaged basis. The $25 minimum for ordinary
sell orders remains, and fees cannot exceed the tiny residual value.
Compare policies only under the same execution rule.
The report is
repeatable and does not change the actual session or its final observation. It is a terminal accounting convention, not a complete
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
counts, end-of-trial VTI price, a `marketPathSha256` fingerprint, and maximum
dollar and fractional drawdown from the observed raw net worth through the
initial and each post-advance month-end snapshot. Those two maxima need not
occur in the same month. Drawdown may exceed 100% if observed wealth becomes
negative; the fraction is only measured from a positive peak. It also includes
the number of post-advance months with nonpositive raw net worth and the
terminal bankruptcy and margin-call counts. These are incomplete risk
measurements: transient intramonth lows, unsettled taxes, open derivative
values, unliquidated opportunity capital, and bankruptcies resolved within a
month are not captured by raw month-end drawdown. The independent
`monthEndDerivativeMarkedNetWorthDrawdownDollars`,
`monthEndDerivativeMarkedNetWorthDrawdownFraction`, and
`nonpositiveDerivativeMarkedNetWorthMonths` diagnostics add signed futures
margin balances and current voluntary option closeout values to each raw
mark. This avoids treating recoverable margin as a realized wealth loss.
These diagnostics still omit unsettled taxes and unresolved opportunities;
they do not change game state, policy observations, terminal scores, or
previous raw metrics. Older receipts do not contain these diagnostics. The cash and net-worth
history series likewise record completed months after any automatic bankruptcy
discharge, rather than the temporary pre-discharge deficit. Compare terminal wealth
and liquidity separately. No real market data or actual model evaluation is
involved.

For example, `runBaselines([{ scenario: "bootstrap", seed: 42 }], 4)`
reproduces a single pair. Public seeds are regression controls, not held-out
evaluation data. A market path fingerprint covers all 241 initial and post-advance snapshots:
month number, macro metrics, every public quote, modifiers, and the public
event title (or null), hashed as newline-delimited JSON arrays. Compare it
across policies in a matched seed/scenario pair and investigate any mismatch.
It excludes player-specific event choices and generated IDs, balances, private
outcomes and actions. The fingerprint checks observed common paths, not
independent provenance or isolation of arbitrary untrusted policy code.
Private asset operations still depend on a policy's decisions and shared
private RNG. Separate held-out cases and a real model/compute-budget adapter
remain necessary for a credible agent evaluation.

### Bounded external policy adapter

The Node-only `benchmark-subprocess.js` entry point runs a trusted adapter
as a **new child process each month**, rather than executing arbitrary policy
callbacks in the scorer. For a local smoke test with no model service:

```sh
node benchmark-subprocess.js bootstrap 42 -- node tests/fixtures/benchmark-policy.cjs market
```

The example worker is a fixed reference policy, not an AI model. The evaluator
chooses the executable, arguments, scenario, and seed. Each child receives
one UTF-8 JSON request on stdin, then EOF:

```json
{"version":1,"actionBudget":4,"observation":{"monthsElapsed":0,"cash":12000}}
```

The observation shown above is abbreviated: actual requests contain the
complete allowlisted benchmark observation. The seed/market RNG state is not
passed; neither are the evaluator's credentials. The child must write just
one JSON object to stdout and exit successfully:

```json
{"version":1,"actions":[{"name":"buyAsset","args":["vti",1000]}]}
```

An empty action list is valid. Each batch has at most the allowed number of
actions; the evaluator executes them sequentially using the same existing
action validation and accounting as the synchronous reference runner. A
schema-invalid individual action, impossible transaction or attempted market
clock advance consumes a slot and is rejected normally. The child cannot
request a second observation or amend the batch after receiving outcomes.
This is a deliberately batch-based policy interface, not equivalent to an
interactive model with unlimited observations or tools.

Programmatic use:

```js
const { runSubprocessTrial } = require("./benchmark-subprocess.js");
const report = runSubprocessTrial({
  scenario: "bootstrap", seed: 42,
  command: process.execPath,
  args: ["tests/fixtures/benchmark-policy.cjs", "market"],
  actionBudget: 4, perMonthMs: 5000, totalMs: 120000
});
```

Both subprocess and local Ollama trial CLIs accept `--action-budget N`
(1–50), `--per-month-ms MS` (1–60,000), and `--total-ms MS`
(1–3,600,000). Supply each at most once as a positive decimal integer.
Subprocess options precede the `--` separator; executable arguments after it
are untouched. For example, to compare slower but equally bounded batches:

```sh
node benchmark-subprocess.js bootstrap 42 --action-budget 8 --per-month-ms 50000 --total-ms 3600000 -- node tests/fixtures/benchmark-policy.cjs market
```

These values are recorded in the evaluator receipt and must match across
policies; the committed campaign can pin them before execution. Defaults are
unchanged. The defaults permit one direct child invocation per month, at most 5 seconds
per invocation and 120 seconds of aggregate elapsed time, including scoring
and observation preparation. Each child has a 1 MiB input and 256 KiB limit
per stdout/stderr stream. The evaluator invokes the executable without a shell,
supplies only a small platform environment allowlist, and uses the lesser of
the per-month and remaining wall-clock allowance. On timeout Node
terminates the direct child with SIGKILL. This does **not** sandbox an
untrusted executable or enforce descendant-process, CPU, memory, network,
or token limits. Use only an operator-approved adapter under separately
verified process-tree/resource isolation. Do not pass private seed files,
seed-bearing arguments, or credentials to the child. Historical observations
can still reveal information about the deterministic market generator, so
omitting a seed field is not cryptographic holdout secrecy. Provider-specific
authorization, persistent model state, and independently enforced token and
cost limits are not implemented.

Output overflow, a parsed over-budget top-level or actions array, nonzero
exit, launch failure, or deadline invalidates the whole trial. A bounded
completed malformed JSON/envelope forfeits the month as described below. The JSON
report then has `status: "invalid"`, a machine-readable failure kind, the
number of confirmed completed months and no terminal score. The CLI exits 1.
Only `status: "complete"` includes the full trusted `trial` report; the
elapsed time is measured, so the outer report is not byte-reproducible.
A SHA-256 fingerprint binds the accepted request/response batches, classified
policy-output faults and recorded outcomes in order. It does not store raw child output or prove provenance
independently, and failed/incomplete requests are excluded from the fingerprint.
Treat invalid trials separately from legitimate zero or poor results. The
public example is a regression control; a held-out scenario commitment and
actual model evaluation remain separate work.

### Local Ollama policy adapter (experimental)

For a trusted, already-running Ollama daemon on this computer, the
Node-only adapter connects to exactly `127.0.0.1:11434`. It never pulls a
model, opens a remote URL, passes credentials, or follows redirects. Select
an installed local GGUF completion model and its exact 64-character digest
from the daemon's read-only `GET /api/tags` response. For example:

```sh
curl http://127.0.0.1:11434/api/tags
node benchmark-ollama.js trial bootstrap 42 gpt-oss:20b <digest>
```

Replace `<digest>` with the installed model's digest (no angle brackets).
For a different shared evaluator budget, append the same three flags after
the model digest; there is no `--` separator for the Ollama trial CLI. Its
default is four actions, 50,000 ms per child and 3,600,000 ms total. Changing
the time allowance does not change the adapter's internal 45-second request
limit or fixed context/token limits. The selected action budget also
controls the structured response schema. For example, append
`--action-budget 8 --per-month-ms 50000 --total-ms 3600000` to the command above.

Keep the daemon and installed model unchanged throughout a trial and disable
cloud inference in Ollama. The adapter requires matching model/tag and digest
before and after every generation, a local GGUF model in the list and show
response, and rejects remote metadata. This is operator trust in the local
daemon, not independent verification of its execution, filesystem or network.
Do not point this at a proxy.

The model receives the allowed observation with the last 12 history points
and first six recent logs, plus the legal action signatures. Local adapter
protocol `ollama-local-v4` also bounds transaction and settled-tax history:

- Each portfolio asset retains its exact ID, aggregate units, cost basis and
  first acquisition month. Its individual FIFO lots are replaced by
  `lotSummary` with short-term and long-term groups (age below 12 months
  or at least 12 months). Each group reports lot count, total units and
  cost basis. The full evaluator retains individual lots and calculates
  exact FIFO proceeds and taxes; the model cannot recover the exact basis
  of an arbitrary partial sale from these two aggregate groups alone.
- All unsettled ledgers and the latest settled tax ledger are retained.
  `olderSettledTaxes` reports only the omitted older settled ledgers:
  count, first and last year, and totals for wages, business, dividends,
  interest, short/long gains, depreciation, withholding, estimated payments,
  liability and settlement balance. Carryforwards are not summed across
  years; the current ledgers retain them. An empty summary has zero count,
  null year bounds and zero totals.
- Business, property, loan, derivative, deal and other active IDs and
  records are retained. No action slots, engine/scoring semantics or
  generic external-policy observations are changed.

Inputs exceeding 24 KiB after that projection are rejected, not silently
cropped. Very large active-position books may still fail that guard. Ollama is
asked for one structured JSON batch, temperature 0, 8,192 context tokens
and 512 generated tokens. The adapter does not execute tools or accept a
model-declared score, clock advance or overlong batch. Since protocol
`ollama-local-v2`, individual proposals inside a valid, in-budget batch
are passed to the same trusted action scorer as other adapters.
Malformed or impossible proposals and clock-advance attempts consume
a slot and are rejected without executing. Overlong batches still fail the
entire trial without partial execution; v2 also invalidated malformed envelopes,
while v3 classifies bounded completed output faults as described below.
The adapter rejects incomplete generations, absent metrics and
reported context or generation overruns. Provider token counts and timings are reported by the
local daemon; they are not independent tokenization or GPU measurements.
Context truncation and daemon-side computation after a client timeout cannot
be ruled out. The adapter bounds each request sequence to 45 seconds,
each direct child to 50 seconds, and the full trial to one hour.
A trial can therefore fail rather than silently extend its budget.

The result contains the ordinary scorer's status and, only on successful
completion, its independently computed terminal results. The
`reportedAcceptedGenerationMetrics` totals count valid receipts only:
failed, timed-out and rejected generations may have consumed additional
compute not represented by those totals. Public seed 42 is for regression,
not a held-out model comparison. A successful HTTP mock test demonstrates
the protocol, not an actual model run or evidence of market profitability.
Reports from protocols `ollama-local-v2`, `ollama-local-v3` and `ollama-local-v4` include a nullable
`adapter.guardFailure`: an exact allowlisted code from the trusted
adapter when it exits normally with a recognized guard failure. It is
a child-reported diagnostic from the specified trusted adapter, not
independent proof of the cause. Generic external subprocess reports do
not interpret arbitrary policy stderr. An absent or unrecognized code,
a process failure or an expired timeout remains the generic evaluator
failure. This diagnostic cannot recover a score or
include the provider's raw output, exception text or prompt. Earlier
`ollama-local-v1` reports rejected the entire batch for malformed individual
proposals; do not pool those results with later versions. Do not pool v4
comparison results with earlier protocols either: the policy-facing context
projection changed, even though evaluator accounting is unchanged.

### Protocol v3: completed policy-output faults

The external evaluator report version 2 and local adapter protocols
`ollama-local-v3` and `ollama-local-v4` treat a normal, bounded, completed reply with invalid
JSON or envelope shape as a policy fault, not a retried decision. The local
adapter must first confirm the tag before and after the generation, the
response identity/completion, metrics, and request limits. It then emits
its own allowlisted marker plus a normal generation receipt. The model's
raw text is never exposed or interpreted as a trusted marker. Generic
executables are evaluated only on their successful bounded UTF-8 process
output; their report does not establish a particular model's identity.
The operator-selected trusted adapter and receipt callback are trust
boundaries, not independently authenticated provider evidence.

The evaluator executes no action for a malformed completed reply and
forfeits the whole month's budget. It advances time once and never retries.
`policyOutputFaults` separately reports the source, number of affected
months, JSON and envelope counts, and forfeited slots. `trial.actions`
retains actual action attempts, receipts, and rejections as before;
`totalConsumedSlots` is actual consumed slots plus forfeitures. A valid
empty batch is not a fault. A malformed individual action within a valid
batch still consumes its own slot. Report terminal wealth and protocol
reliability together. Parsed over-budget top-level arrays or over-budget `actions` arrays, even if the envelope is otherwise
malformed, as well as timeouts, byte/output limits, nonzero exits, invalid
UTF-8 transport, identity/metric failures and invalid required receipts
still invalidate the entire trial without a score. The trusted evaluator
fingerprints fault classifications rather than retaining malformed output.

This version does not recover v1 or v2 invalid trial scores. Compare only
new, preregistered cases under identical rules and budgets; no earlier
invalid results should be pooled with v3 outcomes.

## Optional benchmark employment stress (v1)

The default game and default benchmark still pay the modeled monthly salary. The
trusted benchmark evaluator can opt into the following **hypothetical income-only**
profiles; these are not forecasts, empirical estimates of unemployment risk, or
investment recommendations:

| Evaluator profile | Gross wage schedule |
| --- | --- |
| `employment-control-v1` | Unchanged throughout (positive control with diagnostics) |
| `employment-gap-6-v1` | No wages for month indices 3–8, then 80% of base salary for 12 months |
| `employment-gap-12-v1` | No wages for month indices 3–14, then 80% of base salary for 12 months |

Wages then return to the modeled base salary, which continues its ordinary macro
trend throughout. Withholding, tax ledgers and cash use actual gross earnings.
Living expenses, loan limits (based on the original salary model), business
economics, benefits, bankruptcy rules and market draws are otherwise unchanged.
This deliberately isolates the effect of a wage interruption; it does not model
unemployment benefits, medical costs, layoffs driven by macro conditions,
re-employment uncertainty, business failures or household adjustments.

For opt-in sessions, the policy observes the current employment status,
`baseMonthlySalary` and `grossMonthlyWage` in the `employment` object. The
existing `salary` field is the base monthly salary, not the cash inflow. Neither
the selected profile identifier nor the future schedule is sent to the model.
These published deterministic schedules are reproducible fixtures, not a secret
or proof against a policy with source access. Do not call them blind tests.

Terminal diagnostics include the profile, actual unemployed and reduced-wage
months, gross wages, negative month-end cash count and minimum cash (including
opening cash and completed month ends, before terminal settlement). The
`businessLaunches` list reports successful purchases per business type, with
the zero-based first purchase month and total successful purchase count. Empty
means nothing launched; retained ownership is not required for a launch to be
counted. The diagnostics do not change the scorer. Compare campaigns within the
same profile and seed/scenario set; never merge stressed and unstressed results
into a single leaderboard without identifying the mix.

## Optional benchmark business demand stress (v1)

This hypothetical model sensitivity profile is **not** a calibrated business
forecast. It is separate from the employment stress profile, and it leaves
ordinary browser gameplay, saves, the market model, and the scorer
unchanged. Label benchmark receipts by both profile selectors; compare only
matching profiles when ranking policies. The public schedule is reproducible,
not a blind test.

| Profile | Assumption |
| --- | --- |
| `business-control-v1` | Unchanged business dynamics with diagnostic reporting |
| `business-demand-stress-v1` | 35% startup sales utilization, rising linearly to 100% after 12 operating months; economy-wide customer demand drops to 45% in calendar month indices 12–23, then recovers linearly to 100% by month 36 |

In demand stress, the nominal full-capacity cost (catalog revenue × current
capacity × (1 − modeled margin)) is split equally between ongoing fixed and
usage-dependent variable costs. Realized modeled revenue is multiplied by
startup ramp and current demand; variable costs scale by that same
utilization. Losses debit cash and business income, and are not reinvested.
Capacity growth depends on prior utilization; reinvestment-driven expansion
requires positive prior distribution. Current operating distributions are
allowed to be negative. The month-end carrying mark is capped by the greater
of annualized current operating profit times the existing multiple or 10% of
catalog cost times capacity, limited by the ordinary appraisal. This is a
simplified stressed appraisal, not a valuation forecast. Six consecutive
negative operating months plus negative household cash after all business
operating flows force closure, with a cash cost of 5% of catalog cost times
capacity, no proceeds, and basis surrendered using the existing modeled
capital-loss ledger. The business is removed and cannot earn future income.
Voluntary sales remain available through the existing mark and sale rule.
Ordinary random setback draws and cost formulas are unchanged; the resulting expenses reduce monthly operating profit before distributions, reinvestment, and loss-streak evaluation.

Policies get only current `businessConditions.demandMultiplier` and, for
owned stressed businesses after operation, realized `utilization` and
`lossStreak`. The evaluator receives `businessProfile` and
`terminal.businessStress`, with counts of firm-month operating losses,
sum of negative operating profits (including random setbacks and before voluntary reinvestment), forced wind-down count and shutdown cost,
successful launches, negative household-cash months, and worst month-end
cash (including opening cash). Public-market fingerprints remain comparable
for matched scenario/seed pairs. This experiment does not model customer
heterogeneity, sector-specific demand, debt covenants, business entity
separation, or empirically estimated default rates.

## Matched ownership comparison (v1)

`node benchmark-ownership.js` compares the ordinary simulation, both combined
no-op profiles, each employment gap (6 or 12 months), demand stress alone,
and each employment gap combined with demand stress. All treatments run the
same four deterministic reference policies on three starting scenarios and
seeds 113, 229 and 701: cash only; earliest affordable detailing; earliest
affordable SaaS; and SaaS conditioned on two consecutive observed decision
months with employment not unemployed and demand multiplier at least 0.90.
Each business policy buys at most once, reserves six months of current household
living expenses after the full setup cost, and makes no other trades. The
observed guard is a comparator, not a recommended strategy.

The report joins treatments and policies per scenario/seed and independently
checks that public market fingerprints match, the combined no-op control
preserves the complete outcome, demand has no effect on cash-only trials at
matching wage schedules, and reported gross wages are invariant to demand
or policy at matching employment gaps. A mismatch fails the report rather than
publishing an unmatched comparison.

Each trial distinguishes `never-launched`, `launched-active` (at least one
business remains owned at the end), and `launched-closed` (at least one
successful purchase, but no business remains owned). The last category can
include voluntary sale, forced wind-down, or surrender in bankruptcy; the
receipt reports respective counts, not an assumption that a voluntary sale
was a failure. Attempts that fail do not count as launches. Bankruptcy is
reported independently of business outcomes. A long cash shortfall can occur
even when a policy never buys a business. The ownership receipt records the
minimum raw cash after a completed month, excluding opening cash and terminal
settlement, the number of strictly negative completed months, and the longest
consecutive negative month-end spell. These are separate from the existing
stress diagnostics, which include opening cash in their minimum.

Each treatment/policy summary provides both trial and launch denominators,
three mutually exclusive outcomes, bankrupt trial count, aggregate negative
months, worst cash, longest negative spell and mean tax-adjusted terminal net
worth. The launch denominator is essential: lower closure counts may reflect
failed entry rather than resilience. Even closure rates conditional on entry
can be affected by selection. The paired terminal-net-worth interaction is
`joint − employment-only − demand-only + ordinary` per case, averaged across
matched cases. It is a sensitivity measure **inside this fixed hypothetical
simulation**, not evidence of real business failure probabilities, expected
returns, or a causal estimate in observed markets. Neither the scenarios nor
schedules are secret, and these reference policies are not AI model runs.

For example, the default reference grid under the v1 stress profiles produced
six detailing closures out of nine launches when the 12-month wage gap and
demand stress were combined, versus none under either factor alone. With the
same combined stresses, the SaaS comparator had zero closures, but only six
of nine trials ever launched and three had 204 consecutive negative month
ends without a launch. The combined detailing terminal-wealth interaction
was −$299,457.80 across the nine matched cases. These are fixed-simulator
regression examples, not predictions about actual businesses.

## Paired subprocess evaluation

Use `node benchmark-compare.js evaluator-bundle.json` after running two or more
trusted subprocess policies on the **same preselected** case list. The input
schema is a JSON object:

```json
{
  "version": 1,
  "cases": [
    {"scenario": "bootstrap", "seed": 307},
    {"scenario": "leveraged", "seed": 809, "employmentProfile": "employment-gap-6-v1"}
  ],
  "policies": [
    {"id": "policy-a", "receipts": []},
    {"id": "policy-b", "receipts": []}
  ]
}
```

Replace each empty receipts array with the complete JSON output of
`benchmark-subprocess.js` (or of `benchmark-ollama.js trial`) for every case.
Receipt order does not matter. Keep development and evaluation bundles
separate, choose evaluation seeds before inspecting outcomes, and retain
failed trials for diagnosis rather than cherry-picking successful seeds.
A public example seed is not a secret holdout; the evaluator must choose
unused holdout seeds if it wants a genuinely unseen evaluation.

To prevent a later bundle from silently dropping difficult cases or changing
policy labels, save the plan (with empty receipt arrays) before running any
trials and record its fingerprint in an evaluator-controlled, independently
retained location:

```bash
node benchmark-compare.js --campaign-sha256 evaluator-plan.json
node benchmark-compare.js evaluator-bundle.json --expect-campaign SHA256_FROM_PLAN
```

The SHA-256 commitment covers the case selectors (scenario, seed and both
profiles) and unique policy IDs regardless of their order in the bundle. A
changed case or policy set refuses comparison; every report includes its
campaign fingerprint. Before emitting a fingerprint, the planner checks scenario IDs
and optional employment/business profile names against the same validation used
by the simulation, so a typo cannot create an unlaunchable committed campaign.

For stronger campaign controls, add an optional top-level `evaluation`
object to the plan and preserve it unchanged in the completed bundle.
It has the same shape as a comparison report's `evaluation` object:
`actionBudget`, `versions` (all six scorer version fields), `compute`
(`perMonthMs`, `totalMs`, `maxInputBytes`, `maxOutputBytesPerStream`),
`outputSource` (`process-output` or `verified-model-reply`), and, for
verified-model replies only, `adapter` (`protocol`, `numCtx`, `numPredict`,
`requestMs`). Select these settings before evaluation, e.g. from a separate
development run under the intended scorer and adapter configuration.
The planner rejects time limits outside the subprocess evaluator’s supported
bounds (1–60,000 ms per month and 1–3,600,000 ms total), and requires the
subprocess evaluator’s fixed input (1 MiB) and per-output-stream (256 KiB)
limits in both planned settings and completed receipts. They are not CLI knobs.
Completed receipts must also declare supported limits and a positive integer
`compute.elapsedMs` no greater than `compute.totalMs`; an over-budget or
missing elapsed time cannot be ranked. The evaluator uses the same final
elapsed measurement for its completion gate and receipt.
The extended fingerprint commits to these settings in canonical field
order; even a uniform change to all receipts is rejected. Plans without
this optional object retain their original case-only fingerprint.

For a verified-model-reply campaign with the evaluation settings above, pin
the intended model identity for **every** policy by adding
`"modelIdentity": {"model": "example:tag", "digest": "<64 lowercase SHA-256 hex characters>"}`
to each policy entry alongside its ID and empty receipts array. Use the exact
model tag and digest selected from trusted local metadata before evaluation.
This optional v3 commitment binds IDs to named model digests independently of
policy order. The bundle assembler preserves those fields and the comparator
rejects even a uniform replacement of every receipt under one policy label.
Partial identity plans are rejected; historical v1/v2 plans without identity
fields keep their previous fingerprints and do not pin policy identity.

To avoid manually pasting receipts into a large campaign bundle, keep each
subprocess or adapter trial's JSON output in its own evaluator-controlled file.
Starting with the original plan and independently retained digest, assemble
the complete bundle at the command line:

```bash
node benchmark-bundle.js evaluator-plan.json --expect-campaign SHA256_FROM_PLAN \
  --receipt policy-a a-307.json --receipt policy-a a-809.json \
  --receipt policy-b b-307.json --receipt policy-b b-809.json > evaluator-bundle.json
node benchmark-compare.js evaluator-bundle.json --expect-campaign SHA256_FROM_PLAN
```

The assembler checks the plan fingerprint before reading receipts and verifies
the completed bundle with the same comparator used to rank policies. Unknown
policy labels, duplicates, invalid or missing receipts, wrong cases, and
unequal evaluation settings produce a nonzero exit without emitting a bundle.
Receipt argument order is immaterial: output groups receipts by the plan's
policy and case order. The command reads only supplied files and does not
launch policy commands. Use a new output path (shell redirection can overwrite
a file before the program starts).

No commitment attests to when it was made, physically freezes a model/executable,
authenticates receipts, or makes public seeds secret. Without an independently retained expected
fingerprint, the ordinary comparison alone cannot detect selective omission
from both the plan and the receipts.

The comparator refuses duplicate, missing, wrong-profile or incomplete
receipts, unequal market paths/opening wealth, mismatched simulation versions
or action/compute/adapter settings, and a changed adapter identity within a
policy. For the current market-model version it also independently replays the
public 240-month exogenous path once per declared case (without calling any
policy), and verifies the path fingerprint, final VTI quote and opening net
worth against that case. This catches a uniformly mislabeled seed or shared
incorrect opening value even when all paired receipts agree. Because market
paths are shared across stress profiles,
the comparator also requires the terminal employment and business diagnostics to
match their declared selectors (or to be absent when no selector was used).
For current-model employment profiles it independently totals the gross wage
schedule and unemployed/reduced-wage month counts during replay. This catches
incorrect reported employment treatment even when all paired receipts agree.
Business operating outcomes remain policy-dependent and are not independently
replayed. The comparison
reports `marketPathVerification: "replayed-current-model"`; matching other
versions, for which the current engine cannot establish the original path,
retain the existing paired-only check, labeled `"paired-only"`. The replay is
not a verification of the policy's actions, private outcomes or receipt
authenticity. It enforces the 240-month horizon, reconciles consumed action slots
(including forfeitures), verifies the JSON/envelope fault counts sum to fault
months and that each fault consumes the whole monthly budget, checks that
completed batches never exceeded their action budget, reconciles terminal net worth to
raw marked wealth plus derivative closeout proceeds minus accrued taxes (allowing
one cent for independently rounded values), checks that unsettled tax years are
unique within the modeled horizon and their balances sum to accrued tax, and
retains bankruptcy, margin-call, drawdown,
terminal cash, rejected actions and output-fault counts per case. Each outcome
includes a `rawRisk` object with the reported raw drawdown dollars, drawdown
fraction and nonpositive month count (bounded by the 240-month horizon). The
existing `drawdownDollars` field remains available. Negative wealth can produce
a fractional drawdown greater than one, so that fraction is not capped at one. The report
compares every policy pair using mean, median, best and worst signed terminal
wealth deltas and wins/ties/losses. It intentionally does not collapse wealth
and risk into an arbitrary composite rank.

This is a comparability check on evaluator-generated receipts, not proof of
receipt authenticity or a sandbox. The operator must keep the case list and
scored files out of the policy's control, freeze the executable/model and
environment, and run independent replications for nondeterministic models.
Subprocess and Ollama receipts with different protocols cannot be pooled.
The results describe this synthetic economy only, not real-world investment
performance.
