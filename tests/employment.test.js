"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const E = require("../engine.js");
const { createBenchmarkSession } = require("../benchmark.js");
const { runTrial, cashOnly, monthlyBroadMarket } = require("../benchmark-runner.js");
const read = session => JSON.parse(session.observe());
const step = (session, name, ...args) => JSON.parse(session.step(JSON.stringify({ name, args })));
const control = "employment-control-v1";
const gap6 = "employment-gap-6-v1";
const gap12 = "employment-gap-12-v1";

test("opt-in employment reporting does not change baseline game or runner receipts", () => {
  // Exact serialized market-model-v3/capital-tax-v2/accounting-v3 fixture. The initial
  // ledger now includes zero carry fields and the trial has a tax marker.
  const baseline = { game: E.serialize(E.createGame("bootstrap", 113)),
    observations: [createBenchmarkSession("bootstrap", 113).observe()], trials: [] };
  for (const scenario of ["bootstrap", "leveraged", "technologist"]) {
    for (const policy of [cashOnly, monthlyBroadMarket]) {
      const trial = runTrial({ scenario, seed: 113, policy });
      // Explicit execution/model markers prevent comparing incompatible receipts.
      assert.equal(trial.terminal.accountingVersion, 3);
      assert.equal(trial.terminal.assetExecutionVersion, 2);
      assert.equal(trial.terminal.marketModelVersion, 3);
      assert.equal(trial.terminal.derivativeExecutionVersion, 1);
      assert.equal(trial.terminal.capitalTaxVersion, 2);
      baseline.trials.push(trial);
      const matched = runTrial({ scenario, seed: 113, policy, employmentProfile: control });
      assert.equal(matched.employmentProfile, control);
      assert.equal(matched.terminal.employmentStress.unemployedMonths, 0);
      assert.equal(matched.terminal.employmentStress.reducedWageMonths, 0);
      delete matched.employmentProfile;
      delete matched.terminal.employmentStress;
      assert.deepEqual(matched, trial);
      // Keep the existing non-derivative fixture convention.
      delete trial.terminal.derivativeExecutionVersion;
      // Legacy receipt fingerprint excludes the new independent diagnostic.
      // Without derivatives the marked and raw measures must be identical.
      assert.equal(trial.risk.monthEndDerivativeMarkedNetWorthDrawdownDollars, trial.risk.monthEndRawNetWorthDrawdownDollars);
      assert.equal(trial.risk.monthEndDerivativeMarkedNetWorthDrawdownFraction, trial.risk.monthEndRawNetWorthDrawdownFraction);
      assert.equal(trial.risk.nonpositiveDerivativeMarkedNetWorthMonths, trial.risk.nonpositiveRawNetWorthMonths);
      delete trial.risk.monthEndDerivativeMarkedNetWorthDrawdownDollars;
      delete trial.risk.monthEndDerivativeMarkedNetWorthDrawdownFraction;
      delete trial.risk.nonpositiveDerivativeMarkedNetWorthMonths;
    }
  }
  assert.equal(createHash("sha256").update(JSON.stringify(baseline)).digest("hex"),
    "03b94bd1e2972ae33f21483160434b9857e87251deaae1e13e2c39e02909d87b");
  // Policies without businesses or properties retain their old receipts except the explicit accounting marker.
  for (const trial of baseline.trials) trial.terminal.accountingVersion = 2;
  assert.equal(createHash("sha256").update(JSON.stringify(baseline)).digest("hex"),
    "51ebfaf227f4c95339b37e15a243e04d5b928c0a41d95f67b4d38eeb96f3ed72");
});

test("both profiles expose only current monthly gross wage and book exactly that wage through year boundaries", () => {
  for (const [profile, gap] of [[gap6, 6], [gap12, 12]]) {
    const session = createBenchmarkSession("bootstrap", 229, profile);
    const baseline = createBenchmarkSession("bootstrap", 229);
    let gross = 0;
    let worst = read(session).cash;
    let negative = 0;
    for (let month = 0; month < E.GAME_MONTHS; month++) {
      const before = read(session), ordinary = read(baseline);
      assert.deepEqual(Object.keys(before.employment).sort(), ["baseMonthlySalary", "grossMonthlyWage", "status"]);
      for (const field of ["benchmarkEmploymentProfile", "employmentProfile", "employmentStress", "seed", "benchmarkMarketSeed"]) {
        assert.equal(Object.hasOwn(before, field), false);
      }
      assert.equal(before.salary, ordinary.salary);
      assert.equal(before.employment.baseMonthlySalary, before.salary);
      const multiplier = month < 3 ? 1 : month < 3 + gap ? 0 : month < 15 + gap ? 0.8 : 1;
      assert.equal(before.employment.status, multiplier === 0 ? "unemployed" : multiplier === 0.8 ? "rehired" : "employed");
      assert.equal(before.employment.grossMonthlyWage, before.salary * multiplier);
      gross += before.employment.grossMonthlyWage;
      assert.equal(step(session, "advanceMonth").ok, true);
      assert.equal(step(baseline, "advanceMonth").ok, true);
      const after = read(session);
      assert.equal(after.taxes[before.date.year].wages,
        before.taxes[before.date.year].wages + before.employment.grossMonthlyWage);
      const baselineAfter = read(baseline);
      for (const field of ["metrics", "prices", "modifiers"]) {
        assert.deepEqual(after[field], baselineAfter[field]);
      }
      // Choice costs can legitimately differ with player funds; compare the
      // exogenous event identity, not player-dependent responses.
      assert.equal(after.pendingEvent?.title, baselineAfter.pendingEvent?.title);
      worst = Math.min(worst, after.cash);
      negative += after.cash < 0 ? 1 : 0;
    }
    const result = JSON.parse(session.result());
    assert.deepEqual(result.employmentStress, {
      profile, unemployedMonths: gap, reducedWageMonths: 12,
      grossWages: Math.round(gross * 100) / 100, negativeCashMonths: negative,
      worstMonthEndCash: Math.round(worst * 100) / 100, businessLaunches: []
    });
    assert.equal(result.accountingVersion, 3);
    assert.equal(result.derivativeExecutionVersion, 1);
    assert.equal(result.marketModelVersion, 3);
  }
});

test("launch reporting counts successful launches, never attempts, and preserves history after sale", () => {
  const session = createBenchmarkSession("bootstrap", 701, gap6);
  assert.equal(step(session, "buyBusiness", "not-valid").ok, false);
  assert.equal(step(session, "buyBusiness", "detailing").ok, true);
  const id = read(session).businesses[0].id;
  assert.equal(step(session, "sellBusiness", id).ok, true);
  assert.equal(step(session, "advanceMonth").ok, true);
  assert.equal(step(session, "buyBusiness", "detailing").ok, true);
  for (let month = 1; month < E.GAME_MONTHS; month++) assert.equal(step(session, "advanceMonth").ok, true);
  assert.deepEqual(JSON.parse(session.result()).employmentStress.businessLaunches,
    [{ type: "detailing", firstLaunchMonth: 0, count: 2 }]);
});

function oneBusiness(id) {
  let launched = false;
  return ctx => {
    const o = JSON.parse(ctx.observe()), spec = o.businessTypes.find(b => b.id === id);
    if (!launched && spec && o.cash - spec.cost * 1.04 >= 6 * o.livingExpenses) {
      launched = JSON.parse(ctx.request(JSON.stringify({ name: "buyBusiness", args: [id] }))).ok;
    }
  };
}

test("holdout leveraged paths distinguish failed launch access and negative cash from terminal wealth", () => {
  for (const seed of [113, 229, 701]) {
    const baseline = runTrial({ scenario: "leveraged", seed, policy: oneBusiness("saas"), employmentProfile: control });
    assert.equal(baseline.terminal.employmentStress.businessLaunches[0].firstLaunchMonth, 6);
    for (const profile of [gap6, gap12]) {
      const stressed = runTrial({ scenario: "leveraged", seed, policy: oneBusiness("saas"), employmentProfile: profile });
      const detailing = runTrial({ scenario: "leveraged", seed, policy: oneBusiness("detailing"), employmentProfile: profile });
      assert.deepEqual(stressed.terminal.employmentStress.businessLaunches, []);
      assert.deepEqual(detailing.terminal.employmentStress.businessLaunches, [{ type: "detailing", firstLaunchMonth: 0, count: 1 }]);
      assert.ok(stressed.terminal.employmentStress.negativeCashMonths > detailing.terminal.employmentStress.negativeCashMonths);
      assert.ok(stressed.terminal.employmentStress.worstMonthEndCash < 0);
      assert.equal(stressed.marketPathSha256, baseline.marketPathSha256);
      assert.equal(detailing.marketPathSha256, baseline.marketPathSha256);
    }
  }
});

test("unknown profile rejected and subprocess CLI transports profile without exposing it to policy", () => {
  for (const profile of [null, "", "constructor", "__proto__", "employment-gap-7-v1", {}]) {
    assert.throws(() => createBenchmarkSession("bootstrap", 113, profile), /Unknown benchmark employment profile/);
  }
  const command = join(__dirname, "..", "benchmark-subprocess.js");
  const child = spawnSync(process.execPath, [command, "bootstrap", "113", "--employment-profile", gap6, "--", process.execPath, "-e",
    'const x=JSON.parse(require("node:fs").readFileSync(0,"utf8")); if(!x.observation.employment || JSON.stringify(x).includes("employment-gap-6-v1")) process.exit(1); process.stdout.write(JSON.stringify({version:1,actions:[]}));'],
    {encoding: "utf8", timeout: 120000});
  assert.equal(child.status, 0, child.stderr || child.stdout);
  const result = JSON.parse(child.stdout);
  assert.equal(result.status, "complete");
  assert.equal(result.employmentProfile, gap6);
  assert.deepEqual(result.trial, runTrial({scenario: "bootstrap", seed: 113, policy: cashOnly, employmentProfile: gap6}));
});
