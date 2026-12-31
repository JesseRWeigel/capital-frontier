"use strict";

// Fixed, published simulation scenarios, not forecasts or investment advice.
// All policies use the normal trusted evaluator and only current observations.
const assert = require("node:assert/strict");
const Data = require("./data.js");
const { runTrial, cashOnly } = require("./benchmark-runner.js");

const treatments = [
  { id: "ordinary" },
  { id: "control", employmentProfile: "employment-control-v1", businessProfile: "business-control-v1" },
  { id: "gap6", employmentProfile: "employment-gap-6-v1" },
  { id: "gap12", employmentProfile: "employment-gap-12-v1" },
  { id: "demand", businessProfile: "business-demand-stress-v1" },
  { id: "gap6-demand", employmentProfile: "employment-gap-6-v1", businessProfile: "business-demand-stress-v1" },
  { id: "gap12-demand", employmentProfile: "employment-gap-12-v1", businessProfile: "business-demand-stress-v1" }
];
const defaults = () => Object.keys(Data.SCENARIOS).flatMap(scenario =>
  [113, 229, 701].map(seed => ({ scenario, seed })));
const round = value => Math.round((value + Number.EPSILON) * 100) / 100;

function oneBusiness(type, guard = false) {
  let launched = false, observedHealthyMonths = 0;
  return context => {
    const o = JSON.parse(context.observe());
    const spec = o.businessTypes.find(b => b.id === type);
    const healthy = o.employment?.status !== "unemployed" && (o.businessConditions?.demandMultiplier ?? 1) >= 0.90;
    observedHealthyMonths = healthy ? observedHealthyMonths + 1 : 0;
    if (!launched && spec && (!guard || observedHealthyMonths >= 2) &&
        o.cash - spec.cost * 1.04 >= 6 * o.livingExpenses) {
      launched = JSON.parse(context.request(JSON.stringify({ name: "buyBusiness", args: [type] }))).ok;
    }
  };
}

const policies = [
  { id: "cash-only", build: () => cashOnly },
  { id: "detailing", build: () => oneBusiness("detailing") },
  { id: "saas", build: () => oneBusiness("saas") },
  { id: "saas-observed-guard", build: () => oneBusiness("saas", true) }
];

// Compare complete evaluator receipts, not simply the rounded summary. Profile
// labels and their own optional metadata are the only ignored fields.
function normalized(trial, omitEmployment = false) {
  const { businessProfile, terminal: { businessStress, ...terminal }, ...rest } = trial;
  if (omitEmployment) {
    delete rest.employmentProfile;
    delete terminal.employmentStress;
  }
  return { ...rest, terminal };
}

function runOwnershipGrid(cases = defaults()) {
  if (!Array.isArray(cases) || cases.length === 0) throw new TypeError("At least one case is required.");
  const seen = new Set();
  const joined = [];
  for (const { scenario, seed } of cases) {
    const key = JSON.stringify([scenario, seed]);
    if (seen.has(key)) throw new Error("Duplicate ownership trial case.");
    seen.add(key);
    const all = new Map();
    const lookup = (treatment, policy) => all.get(`${treatment}:${policy}`);
    for (const { id: treatment, employmentProfile, businessProfile } of treatments) {
      for (const { id: policy, build } of policies) {
        all.set(`${treatment}:${policy}`, runTrial({ scenario, seed, employmentProfile, businessProfile,
          policy: build(), reportOwnership: true }));
      }
    }
    const marketPathSha256 = lookup("ordinary", "cash-only").marketPathSha256;
    for (const trial of all.values()) assert.equal(trial.marketPathSha256, marketPathSha256, "Market path mismatch.");
    for (const { id: policy } of policies) {
      assert.deepEqual(normalized(lookup("control", policy), true), normalized(lookup("ordinary", policy), true),
        "Combined no-op controls must preserve all outcomes.");
    }
    for (const [base, stressed] of [["ordinary", "demand"], ["gap6", "gap6-demand"], ["gap12", "gap12-demand"]]) {
      assert.deepEqual(normalized(lookup(base, "cash-only")), normalized(lookup(stressed, "cash-only")),
        "Demand-only stress affected a policy with no business.");
    }
    for (const [base, stressed] of [["gap6", "gap6-demand"], ["gap12", "gap12-demand"]]) {
      const wages = lookup(base, "cash-only").terminal.employmentStress.grossWages;
      for (const { id: policy } of policies) {
        for (const group of [base, stressed]) {
          assert.equal(lookup(group, policy).terminal.employmentStress.grossWages, wages, "Gross wages changed with policy or demand.");
        }
      }
    }
    const rows = [...all.entries()].map(([label, trial]) => {
      const [treatment, policy] = label.split(":");
      return { treatment, policy, marketPathSha256: trial.marketPathSha256,
        terminalNetWorth: trial.terminal.terminalNetWorth, ownership: trial.ownership };
    });
    joined.push({ scenario, seed, rows });
  }

  const summaries = [];
  for (const { id: treatment } of treatments) {
    for (const { id: policy } of policies) {
      const rows = joined.map(c => c.rows.find(r => r.treatment === treatment && r.policy === policy));
      const outcomes = { neverLaunched: 0, launchedActive: 0, launchedClosed: 0 };
      for (const { ownership } of rows) {
        if (ownership.outcome === "never-launched") outcomes.neverLaunched++;
        else if (ownership.outcome === "launched-active") outcomes.launchedActive++;
        else outcomes.launchedClosed++;
      }
      const launchedTrials = outcomes.launchedActive + outcomes.launchedClosed;
      summaries.push({ treatment, policy, trials: rows.length, launchedTrials, outcomes,
        bankruptTrials: rows.filter(r => r.ownership.bankruptcies > 0).length,
        totalNegativeCashMonths: rows.reduce((sum, r) => sum + r.ownership.negativeMonthEndCashMonths, 0),
        minimumMonthEndCash: Math.min(...rows.map(r => r.ownership.minimumMonthEndCash)),
        longestNegativeCashSpellMonths: Math.max(...rows.map(r => r.ownership.longestNegativeCashSpellMonths)),
        meanTerminalNetWorth: round(rows.reduce((sum, r) => sum + r.terminalNetWorth, 0) / rows.length) });
    }
  }
  // A within-simulation difference of differences, paired within each
  // scenario/seed. Do not interpret this as an empirical causal estimate.
  const pairedInteractions = [];
  for (const gap of ["gap6", "gap12"]) {
    for (const { id: policy } of policies) {
      const wealthEffects = joined.map(({ rows }) => {
        const wealth = treatment => rows.find(r => r.treatment === treatment && r.policy === policy).terminalNetWorth;
        return wealth(`${gap}-demand`) - wealth(gap) - wealth("demand") + wealth("ordinary");
      });
      pairedInteractions.push({ employmentTreatment: gap, policy, matchedCases: wealthEffects.length,
        meanTerminalNetWorthDifferenceOfDifferences: round(wealthEffects.reduce((sum, x) => sum + x, 0) / wealthEffects.length) });
    }
  }
  return { version: 1, accountingVersion: 3, marketModelVersion: 4, capitalTaxVersion: 3, trialCount: joined.length * treatments.length * policies.length,
    treatments, policies: policies.map(p => p.id), cases: joined, summaries, pairedInteractions };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  try {
    let cases;
    if (args.length) {
      if (args.length !== 4 || args[0] !== "--scenario" || args[2] !== "--seed" || !/^\d+$/.test(args[3])) {
        throw new Error("Usage: node benchmark-ownership.js [--scenario SCENARIO --seed UINT32_SEED]");
      }
      cases = [{ scenario: args[1], seed: Number(args[3]) }];
    }
    process.stdout.write(JSON.stringify(runOwnershipGrid(cases), null, 2) + "\n");
  } catch (error) {
    process.stderr.write("Ownership comparison failed: " + error.message + "\n");
    process.exitCode = 1;
  }
}
module.exports = { runOwnershipGrid };
