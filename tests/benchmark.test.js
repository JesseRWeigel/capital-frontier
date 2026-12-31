"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const E = require("../engine.js");
const Data = require("../data.js");
const { createBenchmarkSession } = require("../benchmark.js");

test("ordinary campaign preserves the seeded RNG state and market-model-v4 trajectory", () => {
  const state = E.createGame("bootstrap", 42);
  for (let month = 0; month < E.GAME_MONTHS; month++) E.advanceMonth(state);
  assert.equal(state.seed, 904795225);
  assert.equal(state.prices.vti, 608.1994);
  // Temporary trend expiry changes the quotes and wages, not this final RNG state.
  assert.equal(E.netWorth(state), 1052686.94);
  assert.equal(state.benchmarkMarketSeed, undefined);
});

test("benchmark market and event paths do not depend on business, property or project draws", () => {
  const passive = E.createBenchmarkGame("bootstrap", 42);
  const operator = E.createBenchmarkGame("bootstrap", 42);
  assert.equal(E.buyBusiness(operator, "detailing").ok, true);
  // No fabricated cash: after several months the venture funds a deal and property.
  let tookDeal = false;
  let boughtProperty = false;
  for (let month = 0; month < E.GAME_MONTHS; month++) {
    if (!tookDeal) {
      const deal = E.availableDeals(operator).find(item => !item.taken && item.cost < operator.cash);
      if (deal) tookDeal = E.takeDeal(operator, deal.key).ok;
    }
    if (!boughtProperty) boughtProperty = E.buyProperty(operator, "duplex").ok;
    E.advanceMonth(passive);
    E.advanceMonth(operator);
    assert.deepEqual(operator.metrics, passive.metrics, `macro month ${month}`);
    assert.deepEqual(operator.prices, passive.prices, `prices month ${month}`);
    assert.deepEqual(operator.modifiers, passive.modifiers, `modifiers month ${month}`);
    assert.equal(operator.pendingEvent?.title, passive.pendingEvent?.title, `event month ${month}`);
  }
  assert.equal(tookDeal, true);
  assert.equal(boughtProperty, true);
  assert.notEqual(operator.seed, passive.seed);
  assert.notEqual(E.netWorth(operator), E.netWorth(passive));
  assert.equal(passive.finished, true);
  assert.equal(operator.finished, true);
});

test("benchmark market seed survives serialization and each starting scenario is reproducible", () => {
  for (const scenario of Object.keys(Data.SCENARIOS)) {
    const original = E.createBenchmarkGame(scenario, 0);
    for (let i = 0; i < 13; i++) E.advanceMonth(original);
    const restored = E.hydrate(E.serialize(original));
    assert.deepEqual(restored, original);
    for (let i = 13; i < 36; i++) {
      E.advanceMonth(original);
      E.advanceMonth(restored);
    }
    assert.deepEqual(restored, original);
  }
  assert.throws(() => E.createBenchmarkGame("unknown", 42), /scenario/);
  for (const seed of [undefined, -1, 0x100000000, 1.5, NaN, "42"]) {
    assert.throws(() => E.createBenchmarkGame("bootstrap", seed), /uint32/);
  }
});

test("benchmark protection pays only covered spot losses while all market quotes remain common", () => {
  const protectedState = E.createBenchmarkGame("bootstrap", 42);
  const control = E.createBenchmarkGame("bootstrap", 42);
  const both = (fn, ...args) => {
    for (const state of [protectedState, control]) assert.equal(E[fn](state, ...args).ok, true);
  };
  both("buyAsset", "vti", 10000);
  both("buyAsset", "btc", 5000);
  for (let month = 0; month < 9; month++) both("advanceMonth");
  const offer = protectedState.pendingEvent.choices.find(choice => choice.id === "protect");
  assert.ok(offer);
  const coveredUnits = Object.fromEntries(Object.entries(protectedState.portfolio).map(([id, holding]) => [id, holding.units]));
  assert.match(offer.description, /held units/i);
  const before = protectedState.cash;
  assert.equal(E.resolveEventChoice(protectedState, "protect").ok, true);
  E.dismissEvent(control);
  assert.equal(protectedState.cash, before - offer.cost);
  assert.deepEqual(protectedState.shockShield.coveredUnits, coveredUnits);

  // Increasing exposure or buying a newly uninsured asset cannot expand the
  // coverage purchased. Derivatives must use the common underlying quotes.
  both("buyAsset", "vti", 20000);
  both("buyAsset", "eth", 10000);
  both("openOption", "vti", "call", 1000);
  both("openFuture", "btc", "long", 1000);
  let payoutTotal = 0;
  let positiveMonths = 0;
  for (let month = 0; month < E.GAME_MONTHS - 9; month++) {
    if (month === 3) both("sellAsset", "btc", "all");
    const spot = { ...control.prices };
    const units = Object.fromEntries(Object.entries(protectedState.portfolio).map(([id, holding]) => [id, holding.units]));
    const oldGainDifference = protectedState.stats.realizedGains - control.stats.realizedGains;
    both("advanceMonth");
    assert.deepEqual(protectedState.metrics, control.metrics, `macro month ${month}`);
    assert.deepEqual(protectedState.prices, control.prices, `prices month ${month}`);
    assert.deepEqual(protectedState.modifiers, control.modifiers, `modifiers month ${month}`);
    assert.equal(protectedState.pendingEvent?.title, control.pendingEvent?.title, `event month ${month}`);
    const economicTerms = state => state.derivatives.map(({ id, ...terms }) => terms);
    assert.deepEqual(economicTerms(protectedState), economicTerms(control), `derivatives month ${month}`);
    const rawCredit = Object.entries(coveredUnits).reduce((sum, [id, cap]) => sum +
      Math.min(cap, units[id] || 0) * Math.max(0, spot[id] - control.prices[id]) * offer.strength, 0);
    const expected = month < offer.months ? Math.round((rawCredit + Number.EPSILON) * 100) / 100 : 0;
    const gainDifference = protectedState.stats.realizedGains - control.stats.realizedGains;
    assert.ok(Math.abs(gainDifference - oldGainDifference - expected) < 1e-7, `cash credit month ${month}`);
    payoutTotal += expected;
    const cashDifference = protectedState.cash - control.cash;
    const paidTaxDifference = protectedState.stats.taxes - control.stats.taxes;
    assert.ok(Math.abs(cashDifference + paidTaxDifference + offer.cost - payoutTotal) < 1e-6,
      `cash and settled tax reconciliation month ${month}`);
    if (expected > 0) {
      positiveMonths++;
      assert.ok(protectedState.log.some(entry => entry.title === "Protection settlement" && entry.amount === expected));
    }
    assert.equal(protectedState.shockShield.months, Math.max(0, offer.months - month - 1));
    if (month === 2) assert.deepEqual(E.hydrate(E.serialize(protectedState)), protectedState);
  }
  assert.ok(positiveMonths > 1 && payoutTotal > 0);
  assert.equal(protectedState.finished, true);
  assert.equal(control.finished, true);
});

test("ordinary event protection retains the original seeded price trajectory", () => {
  const state = E.createGame("bootstrap", 91);
  assert.equal(E.buyAsset(state, "vti", 10000).ok, true);
  for (let i = 0; i < 9; i++) E.advanceMonth(state);
  assert.equal(E.resolveEventChoice(state, "protect").ok, true);
  for (let i = 0; i < 6; i++) E.advanceMonth(state);
  assert.equal(state.prices.vti, 349.483);
  assert.equal(state.seed, 386956799);
  // Temporary trend expiry changes the quotes and wages, not this final RNG state.
  assert.equal(E.netWorth(state), 131356.44);
  assert.equal(state.shockShield.coveredUnits, undefined);
});

test("choosing protection cannot alter the benchmark world price history", () => {
  const protectedState = E.createBenchmarkGame("bootstrap", 42);
  const control = E.createBenchmarkGame("bootstrap", 42);
  for (const state of [protectedState, control]) {
    assert.equal(E.buyAsset(state, "vti", 10000).ok, true);
    for (let i = 0; i < 9; i++) E.advanceMonth(state);
  }
  assert.equal(E.resolveEventChoice(protectedState, "protect").ok, true);
  E.dismissEvent(control);
  for (let i = 0; i < 6; i++) {
    E.advanceMonth(protectedState);
    E.advanceMonth(control);
    assert.deepEqual(protectedState.priceHistory, control.priceHistory);
  }
});

test("benchmark catalog quotes current bill income yield, including the rate floor", () => {
  const session = createBenchmarkSession("bootstrap", 42);
  for (let month = 0; month < 24; month++) {
    const observation = JSON.parse(session.observe());
    const bill = observation.assets.find(asset => asset.id === "tbill");
    assert.equal(bill.yield, Math.max(0.002, (observation.metrics.fedRate - 0.2) / 100));
    assert.equal(JSON.parse(session.step(JSON.stringify({name: "advanceMonth", args: []}))).ok, true);
  }
});

test("benchmark protection charges the current exposure rather than a stale event quote", () => {
  const { createBenchmarkSession } = require("../benchmark.js");
  const s = createBenchmarkSession("bootstrap", 42);
  const step = (name, ...args) => JSON.parse(s.step(JSON.stringify({name, args})));
  const observe = () => JSON.parse(s.observe());
  assert.ok(step("buyAsset", "vti", 1000).ok);
  for (let i = 0; i < 9; i++) assert.ok(step("advanceMonth").ok);
  const offer = observe().pendingEvent.choices.find(c => c.id === "protect");
  assert.equal(offer.cost, 500);
  assert.ok(step("buyAsset", "btc", 60000).ok);
  const before = observe();
  const value = Object.entries(before.portfolio).reduce((sum, [id, h]) => sum + h.units * before.prices[id], 0);
  const premium = Math.min(25000, Math.max(500, Math.round(value * 0.012 * 100) / 100));
  assert.ok(premium > offer.cost);
  assert.ok(step("resolveEventChoice", "protect").ok);
  const after = observe();
  assert.ok(Math.abs(before.cash - after.cash - premium) < 1e-7, "actual exposure must determine premium");
  assert.deepEqual(after.shockShield.coveredUnits, Object.fromEntries(Object.entries(before.portfolio).map(([id, h]) => [id, h.units])));
});

test("benchmark refuses a stale protection offer after assets are fully sold", () => {
  const { createBenchmarkSession } = require("../benchmark.js");
  const s = createBenchmarkSession("bootstrap", 42);
  const step = (name, ...args) => JSON.parse(s.step(JSON.stringify({name, args})));
  assert.ok(step("buyAsset", "vti", 10000).ok);
  for (let i = 0; i < 9; i++) assert.ok(step("advanceMonth").ok);
  assert.ok(step("sellAsset", "vti", "all").ok);
  const before = s.observe();
  assert.equal(step("resolveEventChoice", "protect").ok, false);
  assert.equal(s.observe(), before);
});

test("benchmark repriced protection checks cash before committing any change", () => {
  const { createBenchmarkSession } = require("../benchmark.js");
  const s = createBenchmarkSession("bootstrap", 42);
  const step = (name, ...args) => JSON.parse(s.step(JSON.stringify({name, args})));
  assert.ok(step("buyAsset", "vti", 1000).ok);
  for (let i = 0; i < 9; i++) assert.ok(step("advanceMonth").ok);
  const quoted = JSON.parse(s.observe());
  assert.equal(quoted.pendingEvent.choices.find(c => c.id === "protect").cost, 500);
  assert.ok(step("buyAsset", "btc", quoted.cash - 500).ok);
  const before = s.observe();
  assert.equal(step("resolveEventChoice", "protect").ok, false);
  assert.equal(s.observe(), before);
});

function operationsOfferSession() {
  const { createBenchmarkSession } = require("../benchmark.js");
  const s = createBenchmarkSession("bootstrap", 42);
  const step = (name, ...args) => JSON.parse(s.step(JSON.stringify({name, args})));
  const observe = () => JSON.parse(s.observe());
  assert.ok(step("buyBusiness", "detailing").ok);
  for (let i = 0; i < 9; i++) assert.ok(step("advanceMonth").ok);
  assert.equal(observe().pendingEvent.choices.find(c => c.id === "operate").cost, 1500);
  return { s, step, observe };
}

test("benchmark reconfiguration charges current business value after new acquisitions", () => {
  const { step, observe } = operationsOfferSession();
  assert.ok(step("buyBusiness", "saas").ok);
  const before = observe();
  const price = Math.round(before.businesses.reduce((total, b) => total + b.markedValue, 0) * 0.02 * 100) / 100;
  assert.ok(price > 1500 && price < 50000);
  const result = step("resolveEventChoice", "operate");
  assert.equal(result.ok, true);
  assert.ok(Math.abs(before.cash - observe().cash - price) < 1e-7);
  assert.match(result.message, new RegExp(price.toFixed(2).replace(".", "\\.")));
  for (const b of observe().businesses) assert.deepEqual(b.eventBoost, { strength: 0.12, months: 6 });
});

test("benchmark rejects a stale operating response after selling every business", () => {
  const { s, step, observe } = operationsOfferSession();
  assert.ok(step("sellBusiness", observe().businesses[0].id).ok);
  const before = s.observe();
  assert.equal(step("resolveEventChoice", "operate").ok, false);
  assert.equal(s.observe(), before);
});

test("benchmark reconfiguration verifies affordability of actual current scope before any effects", () => {
  const { s, step, observe } = operationsOfferSession();
  assert.ok(step("buyBusiness", "saas").ok);
  assert.ok(step("buyAsset", "vti", observe().cash - 1500).ok);
  const before = s.observe();
  assert.equal(step("resolveEventChoice", "operate").ok, false);
  assert.equal(s.observe(), before);
});
