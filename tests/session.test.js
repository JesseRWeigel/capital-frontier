"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const E = require("../engine.js");
const { createBenchmarkSession } = require("../benchmark.js");
const read = session => JSON.parse(session.observe());
const step = (session, name, ...args) => JSON.parse(session.step(JSON.stringify({ name, args })));

test("benchmark JSON session does not disclose seed or mutable engine state", () => {
  const session = createBenchmarkSession("bootstrap", 42);
  assert.deepEqual(Object.keys(session).sort(), ["observe", "result", "step"]);
  assert.equal(Object.isFrozen(session), true);
  const before = session.observe();
  const observed = read(session);
  for (const key of ["seed", "benchmarkMarketSeed", "version", "ids", "seenEvents"]) assert.equal(Object.hasOwn(observed, key), false);
  observed.cash = 1e10; observed.prices.vti = 0; observed.portfolio.vti = { units: 1e12 };
  assert.equal(session.observe(), before);
});
test("malformed or unsupported actions cannot modify the trial", () => {
  const s = createBenchmarkSession("bootstrap", 42);
  assert.equal(step(s, "buyBusiness", "detailing").ok, true);
  const id = read(s).businesses[0].id;
  const before = s.observe();
  for (const input of [
    null, {}, "", "{", " ".repeat(4097), "null", "[]", '{"name":"advanceMonth","args":[],"seed":0}',
    '{"name":"constructor","args":[]}', '{"name":"serialize","args":[]}', '{"name":"hydrate","args":[]}',
    '{"name":"buyAsset","args":["vti","500"]}', '{"name":"buyAsset","args":["vti",1e999]}',
    JSON.stringify({name:"setReinvestment",args:[id,"bad"]}), JSON.stringify({name:"setReinvestment",args:[id,0.6]}),
    JSON.stringify({name:"setReinvestment",args:[id,null]}), '{"name":"advanceMonth","args":[1]}'
  ]) {
    assert.equal(JSON.parse(s.step(input)).ok, false);
    assert.equal(s.observe(), before);
  }
  assert.equal(step(s, "setReinvestment", id, 0.3).ok, true);
  assert.equal(read(s).businesses[0].reinvest, 0.3);
  assert.ok(step(s, "advanceMonth").ok);
  assert.ok(Number.isFinite(read(s).cash));
});
test("valid JSON actions reproduce exact underlying engine outcomes", () => {
  const s = createBenchmarkSession("bootstrap", 42);
  const raw = E.createBenchmarkGame("bootstrap", 42);
  const both = (name, ...args) => {
    const left = step(s, name, ...args);
    const right = E[name](raw, ...args);
    assert.equal(left.ok, right?.ok ?? true);
    const o = read(s);
    assert.equal(o.netWorth, E.netWorth(raw));
    assert.equal(o.cash, raw.cash);
    assert.deepEqual(o.prices, raw.prices);
    assert.deepEqual(o.businesses, raw.businesses);
    assert.deepEqual(o.portfolio, raw.portfolio);
    assert.deepEqual(o.pendingEvent, raw.pendingEvent);
  };
  both("buyBusiness", "detailing");
  both("buyAsset", "vti", 5000);
  both("takeDeal", E.availableDeals(raw)[0].key);
  for (let i = 0; i < E.GAME_MONTHS; i++) {
    both("advanceMonth");
    if (raw.pendingEvent && !raw.finished) both("resolveEventChoice", "hold");
  }
  assert.equal(read(s).finished, true);
});
test("all state-changing actions are rejected once a session ends", () => {
  const s = createBenchmarkSession("bootstrap", 42);
  for (let i = 0; i < E.GAME_MONTHS; i++) assert.equal(step(s, "advanceMonth").ok, true);
  assert.equal(read(s).finished, true);
  const before = s.observe();
  for (const action of [["buyAsset","vti",100], ["takeLoan", 5000], ["advanceMonth"], ["dismissEvent"], ["fileBankruptcy"]]) {
    assert.equal(step(s, ...action).ok, false);
    assert.equal(s.observe(), before);
  }
});

test("a natural margin call in month twelve records long-term rather than short-term loss", () => {
  // Public deterministic regression fixture; no synthetic price/state edits.
  const session = createBenchmarkSession("bootstrap", 318);
  assert.equal(step(session, "buyAsset", "vti", 80000).ok, true);
  assert.equal(step(session, "borrowMargin", 39900).ok, true);
  for (let month = 1; month <= 11; month++) {
    assert.equal(step(session, "advanceMonth").ok, true);
    assert.equal(read(session).stats.marginCalls, 0);
  }
  const before = read(session);
  assert.equal(step(session, "advanceMonth").ok, true);
  const after = read(session);
  assert.equal(after.monthsElapsed, 12);
  assert.equal(after.stats.marginCalls, 1);
  const gain = after.stats.realizedGains - before.stats.realizedGains;
  assert.ok(gain < 0);
  const ledger = after.taxes[after.date.year];
  assert.equal(ledger.shortGains, before.taxes[after.date.year].shortGains);
  assert.equal(ledger.longGains - before.taxes[after.date.year].longGains, gain);
});

test("cash deficits never block no-cost event decisions, but paid choices stay unavailable", () => {
  for (const [name, args, choiceId] of [
    ["buyAsset", ["vti"], "hold"],
    ["openFuture", ["btc", "long"], "economize"]
  ]) {
    const session = createBenchmarkSession("leveraged", 0);
    const read = () => JSON.parse(session.observe());
    const step = (name, ...args) => JSON.parse(session.step(JSON.stringify({ name, args })));
    assert.equal(step(name, ...args, read().cash).ok, true);
    for (let i = 0; i < 9; i++) assert.equal(step("advanceMonth").ok, true);
    const before = read();
    assert.ok(before.cash < 0);
    assert.equal(before.pendingEvent.choices.find(c => c.id === choiceId).cost, 0);
    assert.equal(step("resolveEventChoice", "pilot").ok, false);
    assert.deepEqual(read(), before, "unaffordable paid response has no effects");
    assert.equal(step("resolveEventChoice", choiceId).ok, true);
    const after = read();
    assert.equal(after.cash, before.cash);
    assert.equal(after.pendingEvent, null);
    if (choiceId === "economize") assert.equal(after.livingExpenses, before.livingExpenses * 0.97);
    else assert.equal(after.knowledge, Math.min(100, before.knowledge + 1));
  }
});

test("a benchmark bankruptcy cannot preserve a pre-discharge project for later payout", () => {
  const session = createBenchmarkSession("leveraged", 1);
  const deal = read(session).availableDeals.find(item => item.id === "land-option");
  assert.equal(step(session, "takeDeal", deal.key).ok, true);
  assert.equal(step(session, "openFuture", "btc", "long", read(session).cash).ok, true);
  assert.equal(step(session, "advanceMonth").ok, true);
  assert.ok(read(session).cash <= -10000);
  const project = read(session).opportunities[0];
  assert.equal(step(session, "fileBankruptcy").ok, true);
  assert.deepEqual(read(session).opportunities, []);
  for (let i = 0; i < project.monthsRemaining; i++) assert.equal(step(session, "advanceMonth").ok, true);
  const outcome = read(session);
  assert.ok(!outcome.recentLog.some(entry => entry.title === project.name + " pays off" || entry.title === project.name + " misses its target"));
});

test("month-end benchmark history agrees with observed fresh-start balance after automatic discharge", () => {
  const s = createBenchmarkSession("leveraged", 7);
  const initial = read(s);
  assert.equal(step(s, "openFuture", "btc", "long", initial.cash).ok, true);
  assert.equal(step(s, "advanceMonth").ok, true);
  const after = read(s);
  assert.equal(after.bankruptcies, 1);
  assert.equal(after.monthsElapsed, 1);
  assert.deepEqual(after.netWorthHistory, [initial.netWorth, after.netWorth]);
  assert.deepEqual(after.cashHistory, [initial.cash, after.cash]);
});

test("a benchmark campaign uses the indexed wage deduction at the new year", () => {
  const session = createBenchmarkSession("bootstrap", 42);
  while (read(session).date.year === E.START_YEAR) assert.equal(step(session, "advanceMonth").ok, true);
  const before = read(session);
  const year = before.date.year;
  const gross = before.salary;
  const deduction = 16100 * Math.pow(1.02, year - E.START_YEAR);
  const expected = E.progressiveTax(Math.max(0, gross * 12 - deduction), year) / 12 + gross * (0.0765 + 0.045);
  assert.equal(step(session, "advanceMonth").ok, true);
  const after = read(session);
  assert.equal(after.taxes[year].wages, gross);
  assert.ok(Math.abs(after.taxes[year].withheld - expected) < 1e-8);
});

test("public JSON session classifies mixed-age liquidation using the actual lots and fee", () => {
  const session = createBenchmarkSession("bootstrap", 42);
  assert.equal(step(session, "buyAsset", "vti", 10000).ok, true);
  const oldUnits = read(session).portfolio.vti.units;
  for (let month = 0; month < 12; month++) assert.equal(step(session, "advanceMonth").ok, true);
  assert.equal(step(session, "buyAsset", "vti", 20000).ok, true);
  const before = read(session);
  const marketValue = before.prices.vti * before.portfolio.vti.units;
  const oldGross = before.prices.vti * oldUnits;
  const proceeds = marketValue - Math.max(1, marketValue * 0.0005);
  assert.equal(step(session, "sellAsset", "vti", "all").ok, true);
  const after = read(session);
  const ledger = after.taxes[after.date.year];
  assert.ok(Math.abs(ledger.longGains - (oldGross * proceeds / marketValue - 10000)) < 1e-7);
  assert.ok(Math.abs(ledger.shortGains - ((marketValue - oldGross) * proceeds / marketValue - 20000)) < 1e-7);
  assert.ok(Math.abs(after.cash - before.cash - proceeds) < 1e-7);
  assert.equal(after.portfolio.vti, undefined);
  assert.deepEqual(after.prices, before.prices);
});
