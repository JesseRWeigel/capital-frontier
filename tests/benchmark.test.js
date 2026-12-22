"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const E = require("../engine.js");
const Data = require("../data.js");

test("ordinary campaign keeps the historical random trajectory", () => {
  const state = E.createGame("bootstrap", 42);
  for (let month = 0; month < E.GAME_MONTHS; month++) E.advanceMonth(state);
  assert.equal(state.seed, 904795225);
  assert.equal(state.prices.vti, 591.5772);
  assert.equal(E.netWorth(state), 1046801.22);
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
