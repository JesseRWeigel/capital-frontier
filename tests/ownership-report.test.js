"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const { runTrial, cashOnly } = require("../benchmark-runner.js");
const { createBenchmarkSession } = require("../benchmark.js");
const action = (name, ...args) => JSON.stringify({ name, args });

test("opt-in ownership receipt counts only successful entries and separates exits, not mere attempts", () => {
  let firstMonth = true;
  const trial = runTrial({ scenario: "bootstrap", seed: 113, reportOwnership: true, policy(ctx) {
    if (!firstMonth) return;
    firstMonth = false;
    assert.equal(JSON.parse(ctx.request(action("buyBusiness", "absent"))).ok, false);
    assert.equal(JSON.parse(ctx.request(action("buyBusiness", "detailing"))).ok, true);
    const id = JSON.parse(ctx.observe()).businesses[0].id;
    assert.equal(JSON.parse(ctx.request(action("sellBusiness", id))).ok, true);
  }});
  assert.equal(trial.ownership.outcome, "launched-closed");
  assert.equal(trial.ownership.successfulLaunches, 1);
  assert.equal(trial.ownership.firstLaunchMonth, 0);
  assert.equal(trial.ownership.activeBusinesses, 0);
  assert.equal(trial.ownership.exitedBusinesses, 1);
  assert.equal(trial.ownership.voluntarySales, 1);
  assert.equal(trial.ownership.forcedWindDowns, 0);
  assert.equal(trial.ownership.bankruptcyExits, 0);
  assert.equal(trial.ownership.bankruptcies, 0);
  const ordinary = runTrial({ scenario: "bootstrap", seed: 113, policy: cashOnly });
  const noLaunch = runTrial({ scenario: "bootstrap", seed: 113, policy: cashOnly, reportOwnership: true });
  assert.equal(noLaunch.ownership.outcome, "never-launched");
  assert.equal(noLaunch.ownership.firstLaunchMonth, null);
  assert.equal(noLaunch.ownership.exitedBusinesses, 0);
  // Independently sample completed months, excluding the opening balance.
  const session = createBenchmarkSession("bootstrap", 113);
  const initial = JSON.parse(session.observe()).cash;
  const months = [];
  for (let m = 0; m < 240; m++) {
    assert.ok(JSON.parse(session.step(action("advanceMonth"))).ok);
    months.push(JSON.parse(session.observe()).cash);
  }
  const min = Math.min(...months);
  assert.ok(min > initial);
  assert.equal(noLaunch.ownership.minimumMonthEndCash, Math.round((min + Number.EPSILON) * 100) / 100);
  assert.equal(noLaunch.ownership.longestNegativeCashSpellMonths, 0);
  assert.throws(() => runTrial({ scenario: "bootstrap", seed: 113, policy: cashOnly,
    reportOwnership: "yes" }), /must be boolean/);
  delete noLaunch.ownership;
  assert.deepEqual(noLaunch, ordinary);
});

test("CLI matched grid distinguishes the leveraged SaaS blocked launch from an active operation", () => {
  const output = spawnSync(process.execPath, [join(__dirname, "..", "benchmark-ownership.js"), "--scenario", "leveraged", "--seed", "701"], {encoding: "utf8", timeout: 120000});
  assert.equal(output.status, 0, output.stderr);
  const result = JSON.parse(output.stdout);
  assert.equal(result.version, 1);
  assert.equal(result.accountingVersion, 3);
  assert.equal(result.marketModelVersion, 6);
  assert.equal(result.capitalTaxVersion, 3);
  assert.equal(result.trialCount, 28);
  assert.equal(result.cases.length, 1);
  const rows = result.cases[0].rows;
  assert.equal(rows.length, 28);
  const match = (profile, policy) => rows.find(r => r.treatment === profile && r.policy === policy);
  const joint = match("gap12-demand", "saas");
  const demand = match("demand", "saas");
  const jointDetailing = match("gap12-demand", "detailing");
  assert.equal(joint.ownership.outcome, "never-launched");
  assert.equal(joint.ownership.longestNegativeCashSpellMonths, 204);
  assert.equal(joint.ownership.negativeMonthEndCashMonths, 204);
  assert.equal(joint.ownership.successfulLaunches, 0);
  assert.equal(demand.ownership.outcome, "launched-closed");
  assert.equal(demand.ownership.forcedWindDowns, 1);
  assert.equal(jointDetailing.ownership.outcome, "launched-closed");
  assert.equal(jointDetailing.ownership.forcedWindDowns, 1);
  assert.ok(joint.ownership.minimumMonthEndCash < 0);
  const summary = result.summaries.find(s => s.treatment === "gap12-demand" && s.policy === "saas");
  assert.deepEqual(summary.outcomes, { neverLaunched: 1, launchedActive: 0, launchedClosed: 0 });
  assert.equal(summary.trials, 1);
  assert.equal(summary.launchedTrials, 0);
  assert.equal(summary.bankruptTrials, 0);
  assert.equal(summary.longestNegativeCashSpellMonths, 204);
  const interaction = result.pairedInteractions.find(s => s.employmentTreatment === "gap12" && s.policy === "detailing");
  assert.equal(interaction.matchedCases, 1);
  const diff = jointDetailing.terminalNetWorth - match("gap12", "detailing").terminalNetWorth
    - match("demand", "detailing").terminalNetWorth + match("ordinary", "detailing").terminalNetWorth;
  assert.equal(interaction.meanTerminalNetWorthDifferenceOfDifferences, Math.round((diff + Number.EPSILON) * 100) / 100);
  // Exact market-model-v5 interaction outcome, including realized loss offsets.
  assert.equal(interaction.meanTerminalNetWorthDifferenceOfDifferences, -443680.14);
  assert.equal(new Set(rows.map(r => r.marketPathSha256)).size, 1);
  assert.deepEqual(match("control", "saas").ownership, match("ordinary", "saas").ownership);
  for (const [plain, shocked] of [["ordinary", "demand"], ["gap6", "gap6-demand"], ["gap12", "gap12-demand"]]) {
    assert.deepEqual(match(plain, "cash-only").ownership, match(shocked, "cash-only").ownership);
  }
});

test("bankruptcy surrender counts separately from voluntary sales and forced wind-downs", () => {
  // Public synthetic scenario only: launch, exhaust cash on a simulated
  // futures position, then request the simplified discharge after the loss.
  const result = runTrial({ scenario: "leveraged", seed: 1, reportOwnership: true, policy(ctx) {
    const read = () => JSON.parse(ctx.observe());
    const request = (...args) => JSON.parse(ctx.request(action(...args)));
    if (read().monthsElapsed === 0) {
      assert.equal(request("buyBusiness", "detailing").ok, true);
      assert.equal(request("openFuture", "btc", "long", read().cash).ok, true);
    } else if (read().monthsElapsed === 1) {
      assert.ok(read().cash <= -10000);
      assert.equal(request("fileBankruptcy").ok, true);
    }
  }});
  assert.equal(result.ownership.outcome, "launched-closed");
  assert.equal(result.ownership.successfulLaunches, 1);
  assert.equal(result.ownership.exitedBusinesses, 1);
  assert.equal(result.ownership.voluntarySales, 0);
  assert.equal(result.ownership.forcedWindDowns, 0);
  assert.equal(result.ownership.bankruptcyExits, 1);
  assert.equal(result.ownership.bankruptcies, 1);
  assert.equal(result.terminal.bankruptcies, 1);
  // Market-model-v4 and capital-loss carryforward determine the cash recovery timeline.
  assert.equal(result.ownership.negativeMonthEndCashMonths, 106);
  assert.equal(result.ownership.longestNegativeCashSpellMonths, 105);
});
