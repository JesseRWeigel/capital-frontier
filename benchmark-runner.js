"use strict";

// Synchronous, trusted offline policies only. This code enforces transaction
// attempts, not CPU/time/token limits or a sandbox for arbitrary model code.
const { createHash } = require("node:crypto");
const E = require("./engine.js");
const Data = require("./data.js");
const { createBenchmarkSession, parseAction } = require("./benchmark.js");

const DEFAULT_ACTION_BUDGET = 4;
const round = (value, places = 2) => Math.round((value + Number.EPSILON) * 10 ** places) / 10 ** places;
const defaultCases = () => Object.keys(Data.SCENARIOS).flatMap(scenario =>
  [5, 14, 42].map(seed => ({ scenario, seed })));
const deny = message => JSON.stringify({ ok: false, message });
const advanceAction = JSON.stringify({ name: "advanceMonth", args: [] });

function isAdvance(input) {
  if (typeof input !== "string" || input.length > 4096) return false;
  try { return JSON.parse(input)?.name === "advanceMonth"; } catch { return false; }
}

function runTrial({ scenario, seed, policy, actionBudget = DEFAULT_ACTION_BUDGET, employmentProfile, businessProfile, reportOwnership = false }) {
  if (typeof reportOwnership !== "boolean") throw new TypeError("reportOwnership must be boolean.");
  if (typeof policy !== "function") throw new TypeError("Expected a synchronous policy callback.");
  if (!Number.isInteger(actionBudget) || actionBudget < 1 || actionBudget > 50) {
    throw new RangeError("Action budget must be an integer from 1 through 50 per month.");
  }
  const session = createBenchmarkSession(scenario, seed, employmentProfile, businessProfile);
  const actions = { attempted: 0, consumed: 0, successful: 0, rejected: 0, overBudget: 0 };
  let final = JSON.parse(session.observe());
  // Fingerprint only public path data. Private accounting, event-generated
  // IDs and player-dependent event choices may legitimately differ.
  const marketPath = createHash("sha256");
  const recordMarketPath = observation => marketPath.update(JSON.stringify([
    observation.monthsElapsed, observation.metrics, observation.prices,
    observation.modifiers, observation.pendingEvent?.title ?? null
  ]) + "\n");
  recordMarketPath(final);
  let peak = final.netWorth;
  let maxDollars = 0;
  let maxFraction = 0;
  let nonpositiveMonths = 0;
  // Diagnostic mark only: a future's signed margin balance and an option's
  // current voluntary closeout proceeds are recoverable value, not spent
  // cash. Keep the legacy raw measure and policy observations unchanged.
  const markedWorth = o => round(o.netWorth + o.derivatives.reduce((sum, position) =>
    sum + (position.type === "future" ? position.marginBalance : E.optionValue(o, position)), 0));
  let markedPeak = markedWorth(final);
  let markedMaxDollars = 0, markedMaxFraction = 0, markedNonpositiveMonths = 0;
  // Evaluator-only diagnostics. They neither enter the policy observation nor
  // change the prior default receipt, and count only executed actions.
  let successfulLaunches = 0, voluntarySales = 0, firstLaunchMonth = null;
  let negativeMonths = 0, negativeSpell = 0, longestNegativeSpell = 0;
  let minimumMonthEndCash = Infinity;
  if (reportOwnership && final.businesses.length !== 0) {
    throw new Error("Ownership reporting requires a scenario starting without an operating business.");
  }

  for (let month = 0; month < E.GAME_MONTHS; month++) {
    let used = 0;
    let active = true;
    const context = Object.freeze({
      observe() {
        if (!active) throw new Error("Policy month has ended.");
        return session.observe();
      },
      request(input) {
        if (!active) throw new Error("Policy month has ended.");
        actions.attempted++;
        if (used >= actionBudget) {
          actions.overBudget++;
          return deny("Monthly action budget exhausted.");
        }
        used++;
        actions.consumed++;
        const result = isAdvance(input)
          ? deny("Only the driver advances the benchmark clock.")
          : session.step(input);
        if (JSON.parse(result).ok) {
          actions.successful++;
          if (reportOwnership) {
            const actionName = parseAction(input)?.name;
            if (actionName === "buyBusiness") {
              successfulLaunches++;
              firstLaunchMonth ??= month;
            } else if (actionName === "sellBusiness") voluntarySales++;
          }
        } else actions.rejected++;
        return result;
      }
    });
    try {
      const response = policy(context);
      if (response && typeof response.then === "function") {
        throw new TypeError("Benchmark policies must be synchronous.");
      }
    } finally {
      // A retained callback must never affect a later month.
      active = false;
    }

    if (!JSON.parse(session.step(advanceAction)).ok) throw new Error("Benchmark clock could not advance.");
    final = JSON.parse(session.observe());
    recordMarketPath(final);
    peak = Math.max(peak, final.netWorth);
    maxDollars = Math.max(maxDollars, peak - final.netWorth);
    if (peak > 0) maxFraction = Math.max(maxFraction, (peak - final.netWorth) / peak);
    if (final.netWorth <= 0) nonpositiveMonths++;
    const marked = markedWorth(final);
    markedPeak = Math.max(markedPeak, marked);
    markedMaxDollars = Math.max(markedMaxDollars, markedPeak - marked);
    if (markedPeak > 0) markedMaxFraction = Math.max(markedMaxFraction, (markedPeak - marked) / markedPeak);
    if (marked <= 0) markedNonpositiveMonths++;
    if (reportOwnership) {
      minimumMonthEndCash = Math.min(minimumMonthEndCash, final.cash);
      if (final.cash < 0) {
        negativeMonths++;
        longestNegativeSpell = Math.max(longestNegativeSpell, ++negativeSpell);
      } else negativeSpell = 0;
    }
  }

  const terminal = JSON.parse(session.result());
  const activeBusinesses = final.businesses.length;
  const exitedBusinesses = successfulLaunches - activeBusinesses;
  const forcedWindDowns = terminal.businessStress?.forcedWindDowns ?? 0;
  const bankruptcyExits = exitedBusinesses - forcedWindDowns - voluntarySales;
  if (reportOwnership && (bankruptcyExits < 0 || (bankruptcyExits > 0 && !terminal.bankruptcies))) {
    throw new Error("Ownership exit counts do not reconcile with completed transactions.");
  }
  return {
    version: 1,
    scenario,
    seed, // Only returned to the trusted evaluator, never to the policy.
    actionBudget,
    ...(employmentProfile === undefined ? {} : { employmentProfile }), ...(businessProfile === undefined ? {} : { businessProfile }),
    actions,
    terminal,
    ...(reportOwnership ? { ownership: {
      outcome: successfulLaunches === 0 ? "never-launched" : activeBusinesses > 0 ? "launched-active" : "launched-closed",
      successfulLaunches, firstLaunchMonth, activeBusinesses, exitedBusinesses,
      voluntarySales, forcedWindDowns, bankruptcyExits, bankruptcies: terminal.bankruptcies,
      minimumMonthEndCash: round(minimumMonthEndCash),
      negativeMonthEndCashMonths: negativeMonths,
      longestNegativeCashSpellMonths: longestNegativeSpell
    } } : {}),
    risk: {
      monthEndRawNetWorthDrawdownDollars: round(maxDollars),
      monthEndRawNetWorthDrawdownFraction: round(maxFraction, 8),
      nonpositiveRawNetWorthMonths: nonpositiveMonths,
      monthEndDerivativeMarkedNetWorthDrawdownDollars: round(markedMaxDollars),
      monthEndDerivativeMarkedNetWorthDrawdownFraction: round(markedMaxFraction, 8),
      nonpositiveDerivativeMarkedNetWorthMonths: markedNonpositiveMonths
    },
    marketPathSha256: marketPath.digest("hex"),
    endingVtiPrice: final.prices.vti
  };
}

// Benchmark reference policies, not recommended financial strategies.
function cashOnly() {}

function monthlyBroadMarket(context) {
  const observation = JSON.parse(context.observe());
  const amount = Math.min(1000, Math.floor(observation.cash - 6 * observation.livingExpenses));
  if (amount >= 100) context.request(JSON.stringify({ name: "buyAsset", args: ["vti", amount] }));
}

function runBaselines(cases = defaultCases(), actionBudget = DEFAULT_ACTION_BUDGET, employmentProfile, businessProfile) {
  if (!Array.isArray(cases) || cases.length === 0) throw new TypeError("At least one trial case is required.");
  const seen = new Set();
  const results = [];
  for (const { scenario, seed } of cases) {
    const key = JSON.stringify([scenario, seed]);
    if (seen.has(key)) throw new Error("Duplicate baseline trial case.");
    seen.add(key);
    results.push({
      scenario,
      seed,
      cashOnly: runTrial({ scenario, seed, actionBudget, employmentProfile, businessProfile, policy: cashOnly }),
      monthlyBroadMarket: runTrial({ scenario, seed, actionBudget, employmentProfile, businessProfile, policy: monthlyBroadMarket })
    });
  }
  return { version: 1, actionBudget, ...(employmentProfile === undefined ? {} : { employmentProfile }), ...(businessProfile === undefined ? {} : { businessProfile }), results };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const profiles = {};
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i] === "--employment-profile" ? "employmentProfile" : args[i] === "--business-profile" ? "businessProfile" : null;
    if (!key || !args[i + 1] || Object.hasOwn(profiles, key)) throw new Error("Usage: node benchmark-runner.js [--employment-profile PROFILE] [--business-profile PROFILE]");
    profiles[key] = args[i + 1];
  }
  process.stdout.write(JSON.stringify(runBaselines(undefined, undefined, profiles.employmentProfile, profiles.businessProfile), null, 2) + "\n");
}
module.exports = { DEFAULT_ACTION_BUDGET, runTrial, runBaselines, cashOnly, monthlyBroadMarket };
