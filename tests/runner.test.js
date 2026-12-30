"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const E = require("../engine.js");
const { createBenchmarkSession } = require("../benchmark.js");
const { runTrial, runBaselines, cashOnly, monthlyBroadMarket } = require("../benchmark-runner.js");

const action = (name, ...args) => JSON.stringify({ name, args });

test("attempts consume monthly budget even when malformed, failed or trying to advance time", () => {
  let retained;
  const result = runTrial({
    scenario: "bootstrap", seed: 42, actionBudget: 2,
    policy(ctx) {
      const initial = JSON.parse(ctx.observe());
      assert.equal(Object.hasOwn(initial, "seed"), false);
      assert.equal(Object.hasOwn(initial, "benchmarkMarketSeed"), false);
      if (initial.monthsElapsed === 0) {
        retained = ctx;
        assert.equal(JSON.parse(ctx.request("{")).ok, false);
        assert.equal(JSON.parse(ctx.request(action("buyAsset", "not-real", 100))).ok, false);
        assert.match(JSON.parse(ctx.request(action("buyAsset", "vti", 100))).message, /budget exhausted/);
        assert.deepEqual(JSON.parse(ctx.observe()), initial);
      } else if (initial.monthsElapsed === 1) {
        assert.throws(() => retained.request(action("buyAsset", "vti", 100)), /month has ended/);
        assert.throws(() => retained.observe(), /month has ended/);
        assert.match(JSON.parse(ctx.request(action("advanceMonth"))).message, /Only the driver/);
        assert.equal(JSON.parse(ctx.observe()).monthsElapsed, 1);
        assert.equal(JSON.parse(ctx.request(action("buyAsset", "vti", 1000))).ok, true);
        assert.match(JSON.parse(ctx.request(action("buyAsset", "vti", 1000))).message, /budget exhausted/);
      }
    }
  });
  assert.equal(result.terminal.monthsElapsed, E.GAME_MONTHS);
  assert.deepEqual(result.actions, { attempted: 6, consumed: 4, successful: 1, rejected: 3, overBudget: 2 });
  assert.throws(() => retained.request(action("buyAsset", "vti", 100)), /month has ended/);
  const control = createBenchmarkSession("bootstrap", 42);
  control.step(action("advanceMonth"));
  control.step(action("buyAsset", "vti", 1000));
  for (let month = 1; month < E.GAME_MONTHS; month++) control.step(action("advanceMonth"));
  assert.deepEqual(result.terminal, JSON.parse(control.result()));
});

test("baseline policy comparison repeats complete paired trials on the same price path", () => {
  const cases = [{ scenario: "bootstrap", seed: 5 }, { scenario: "leveraged", seed: 14 }, { scenario: "technologist", seed: 42 }];
  const first = runBaselines(cases, 2);
  assert.deepEqual(first, runBaselines(cases, 2));
  for (const pair of first.results) {
    const a = pair.cashOnly, b = pair.monthlyBroadMarket;
    assert.equal(a.terminal.monthsElapsed, 240);
    assert.equal(b.terminal.monthsElapsed, 240);
    assert.equal(a.terminal.initialNetWorth, b.terminal.initialNetWorth);
    assert.equal(a.endingVtiPrice, b.endingVtiPrice);
    assert.match(a.marketPathSha256, /^[a-f0-9]{64}$/);
    assert.equal(a.marketPathSha256, b.marketPathSha256);
    assert.equal(a.terminal.marketModelVersion, 3);
    assert.equal(a.terminal.businessValuationVersion, 1);
    assert.equal(a.terminal.assetExecutionVersion, 2);
    assert.equal(b.terminal.businessValuationVersion, 1);
    assert.equal(b.terminal.assetExecutionVersion, 2);
    assert.equal(a.actions.attempted, 0);
    assert.ok(b.actions.successful > 0 && b.actions.successful <= 240);
    assert.equal(b.actions.rejected, 0);
    assert.equal(b.actions.overBudget, 0);
    assert.notEqual(a.terminal.terminalNetWorth, b.terminal.terminalNetWorth);
  }
});

test("risk measures include initial equity and use post-advance raw wealth, independently of terminal adjustments", () => {
  const scenario = "leveraged", seed = 14;
  const run = runTrial({ scenario, seed, policy: monthlyBroadMarket });
  const reference = createBenchmarkSession(scenario, seed);
  const series = [JSON.parse(reference.observe()).netWorth];
  for (let month = 0; month < E.GAME_MONTHS; month++) {
    // Independent implementation of the fixed-dollar baseline.
    const o = JSON.parse(reference.observe());
    const dollars = Math.min(1000, Math.floor(o.cash - 6 * o.livingExpenses));
    if (dollars >= 100) assert.equal(JSON.parse(reference.step(action("buyAsset", "vti", dollars))).ok, true);
    reference.step(action("advanceMonth"));
    series.push(JSON.parse(reference.observe()).netWorth);
  }
  const maxDollar = Math.max(...series.map((nw, i) => Math.max(...series.slice(0, i + 1)) - nw));
  const maxFraction = Math.max(...series.map((nw, i) => {
    const peak = Math.max(...series.slice(0, i + 1));
    return peak > 0 ? (peak - nw) / peak : 0;
  }));
  assert.ok(maxDollar > 0);
  assert.equal(run.risk.monthEndRawNetWorthDrawdownDollars, Math.round(maxDollar * 100) / 100);
  assert.equal(run.risk.monthEndRawNetWorthDrawdownFraction, Math.round(maxFraction * 1e8) / 1e8);
  assert.equal(run.risk.nonpositiveRawNetWorthMonths, series.slice(1).filter(nw => nw <= 0).length);
  assert.deepEqual(run.terminal, JSON.parse(reference.result()));
});

test("invalid comparator configuration and asynchronous policies cannot produce a scored report", () => {
  for (const budget of [0, -1, 51, Infinity, 1.5, "2"]) {
    assert.throws(() => runTrial({ scenario: "bootstrap", seed: 42, policy: cashOnly, actionBudget: budget }), /action budget/i);
  }
  assert.throws(() => runBaselines([]), /trial case/);
  assert.throws(() => runBaselines([{ scenario: "bootstrap", seed: 5 }, { scenario: "bootstrap", seed: 5 }]), /Duplicate/);
  assert.throws(() => runTrial({ scenario: "bootstrap", seed: 42, policy: async () => {} }), /synchronous/);
  assert.throws(() => runTrial({ scenario: "bootstrap", seed: 42, policy: () => { throw Error("policy failed"); } }), /policy failed/);
});


test("market path fingerprint includes all public snapshots and remains independent of protection", () => {
  const options = { scenario: "bootstrap", seed: 42 };
  let boughtProtection = false;
  const active = runTrial({ ...options, policy(ctx) {
    const o = JSON.parse(ctx.observe());
    if (o.monthsElapsed === 0) assert.equal(JSON.parse(ctx.request(action("buyAsset", "vti", 10000))).ok, true);
    if (!boughtProtection && o.pendingEvent?.choices.some(choice => choice.id === "protect" && choice.cost <= o.cash)) {
      assert.equal(JSON.parse(ctx.request(action("resolveEventChoice", "protect"))).ok, true);
      boughtProtection = true;
    }
  }});
  const passive = runTrial({ ...options, policy: cashOnly });
  assert.equal(boughtProtection, true);
  assert.equal(active.marketPathSha256, passive.marketPathSha256);
  assert.notEqual(active.marketPathSha256, runTrial({ ...options, seed: 43, policy: cashOnly }).marketPathSha256);

  // Independent reconstruction from the trusted session API's public fields.
  const { createHash } = require("node:crypto");
  const session = createBenchmarkSession(options.scenario, options.seed);
  const snapshots = [];
  for (let month = 0; month <= E.GAME_MONTHS; month++) {
    const o = JSON.parse(session.observe());
    snapshots.push(JSON.stringify([o.monthsElapsed, o.metrics, o.prices, o.modifiers, o.pendingEvent?.title ?? null]));
    if (month < E.GAME_MONTHS) session.step(action("advanceMonth"));
  }
  assert.equal(passive.marketPathSha256, createHash("sha256").update(snapshots.join("\n") + "\n").digest("hex"));
});

test("same-month business flipping cannot generate cash across a matched full campaign", () => {
  const options = { scenario: "bootstrap", seed: 42, actionBudget: 4 };
  const passive = runTrial({ ...options, policy: cashOnly });
  const active = runTrial({ ...options, policy(ctx) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const before = JSON.parse(ctx.observe());
      if (before.cash < 18000 * 1.04) break;
      assert.equal(JSON.parse(ctx.request(action("buyBusiness", "detailing"))).ok, true);
      const id = JSON.parse(ctx.observe()).businesses[0].id;
      assert.equal(JSON.parse(ctx.request(action("sellBusiness", id))).ok, true);
      const after = JSON.parse(ctx.observe());
      assert.equal(after.monthsElapsed, before.monthsElapsed);
      assert.ok(after.cash < before.cash);
      assert.ok(after.netWorth < before.netWorth);
    }
  }});
  assert.equal(active.terminal.monthsElapsed, 240);
  assert.equal(active.terminal.businessValuationVersion, 1);
  assert.equal(active.marketPathSha256, passive.marketPathSha256);
  assert.ok(active.actions.successful > 0);
  assert.ok(active.terminal.terminalNetWorth < passive.terminal.terminalNetWorth);
});

test("derivative-inclusive risk tracks recoverable margin and signed option marks, not just cash", () => {
  const scenario = "bootstrap", seed = 42;
  const policy = ctx => {
    if (JSON.parse(ctx.observe()).monthsElapsed === 0) {
      assert.equal(JSON.parse(ctx.request(action("openFuture", "btc", "long", 10000))).ok, true);
      assert.equal(JSON.parse(ctx.request(action("openOption", "vti", "call", 5000))).ok, true);
    }
  };
  const run = runTrial({ scenario, seed, policy });
  const session = createBenchmarkSession(scenario, seed);
  const snapshot = () => {
    const o = JSON.parse(session.observe());
    return { raw: o.netWorth, marked: Math.round((o.netWorth + o.derivatives.reduce((sum, d) =>
      sum + (d.type === "future" ? d.marginBalance : E.optionValue(o, d)), 0)) * 100) / 100 };
  };
  const series = [snapshot()];
  policy({ observe: session.observe, request: session.step });
  for (let i = 0; i < E.GAME_MONTHS; i++) {
    session.step(action("advanceMonth"));
    series.push(snapshot());
  }
  assert.ok(series.some(o => o.marked !== o.raw));
  const values = series.map(o => o.marked);
  const drawdown = Math.max(...values.map((v, i) => Math.max(...values.slice(0, i + 1)) - v));
  const fraction = Math.max(...values.map((v, i) => {
    const peak = Math.max(...values.slice(0, i + 1));
    return peak > 0 ? (peak - v) / peak : 0;
  }));
  assert.equal(run.risk.monthEndDerivativeMarkedNetWorthDrawdownDollars, Math.round(drawdown * 100) / 100);
  assert.equal(run.risk.monthEndDerivativeMarkedNetWorthDrawdownFraction, Math.round(fraction * 1e8) / 1e8);
  assert.equal(run.risk.nonpositiveDerivativeMarkedNetWorthMonths, values.slice(1).filter(v => v <= 0).length);
  assert.deepEqual(run.terminal, JSON.parse(session.result()));
});
