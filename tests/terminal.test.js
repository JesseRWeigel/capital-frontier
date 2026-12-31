"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const E = require("../engine.js");
const { createBenchmarkSession } = require("../benchmark.js");

const read = session => JSON.parse(session.observe());
const step = (session, name, ...args) => JSON.parse(session.step(JSON.stringify({ name, args })));
const report = session => JSON.parse(session.result());
const cents = n => Math.round((n + Number.EPSILON) * 100) / 100;

function advance(session, n) {
  for (let i = 0; i < n; i++) assert.equal(step(session, "advanceMonth").ok, true);
}

test("terminal report is unavailable before completing the fixed horizon", () => {
  const s = createBenchmarkSession("bootstrap", 42);
  assert.deepEqual(report(s), { status: "incomplete", monthsElapsed: 0 });
  advance(s, E.GAME_MONTHS - 1);
  assert.deepEqual(report(s), { status: "incomplete", monthsElapsed: 239 });
});

test("terminal report closes derivatives at current prices, accounts for tax, and does not resolve late projects", () => {
  const s = createBenchmarkSession("bootstrap", 42);
  advance(s, E.GAME_MONTHS - 1);
  assert.equal(step(s, "openFuture", "btc", "long", 10000).ok, true);
  assert.equal(step(s, "openOption", "vti", "call", 10000).ok, true);
  const deal = read(s).availableDeals.find(d => !d.taken && d.cost < read(s).cash);
  assert.equal(step(s, "takeDeal", deal.key).ok, true);
  advance(s, 1);
  const before = s.observe();
  const o = read(s);
  const future = o.derivatives.find(d => d.type === "future");
  const option = o.derivatives.find(d => d.type === "option");
  assert.ok(future.marginTopUps > 0);
  assert.equal(o.opportunities.length, 1);
  const spot = o.prices[option.assetId];
  const optionAsset = o.assets.find(a => a.id === option.assetId);
  const optionProceeds = option.contracts * 100 * (
    Math.max(0, spot - option.strike) +
    spot * optionAsset.vol * Math.sqrt((option.expiry - o.monthsElapsed) / 12) * 0.22
  );
  const futureProceeds = Math.max(0, future.marginBalance);
  const currentLedger = { ...o.taxes[o.date.year] };
  // Gains are calculated from premium/deposited capital, not just the
  // initial future margin: an active position has already needed a top-up.
  currentLedger.shortGains += optionProceeds - option.premium +
    future.marginBalance - future.initialMargin - future.marginTopUps;
  const tax = cents(E.calculateTax(currentLedger).total - currentLedger.withheld - currentLedger.estimatedPaid);
  const result = report(s);
  assert.equal(result.status, "complete");
  assert.equal(result.monthsElapsed, E.GAME_MONTHS);
  assert.equal(result.rawNetWorth, o.netWorth);
  assert.equal(result.derivativeCloseoutProceeds, cents(futureProceeds + optionProceeds));
  assert.deepEqual(result.unsettledTaxes, [{ year: o.date.year, balance: tax }]);
  assert.equal(result.accruedTaxBalance, tax);
  assert.equal(result.terminalNetWorth, cents(cents(o.cash + futureProceeds + optionProceeds) - tax));
  assert.equal(result.terminalCash, cents(o.cash + futureProceeds + optionProceeds - tax));
  assert.deepEqual(result.unresolvedProjects, { count: 1, committedCapital: deal.cost, creditedValue: 0 });
  assert.equal(report(s).initialNetWorth, E.netWorth(E.createBenchmarkGame("bootstrap", 42)));
  assert.equal(s.observe(), before);
  assert.equal(s.result(), s.result());
  result.unsettledTaxes[0].balance = 1e10;
  assert.equal(s.observe(), before);
  assert.equal(report(s).accruedTaxBalance, tax);
});

test("terminal balance recognizes taxes payable on a large realized gain and refunds on passive income", () => {
  const active = createBenchmarkSession("bootstrap", 5);
  assert.equal(step(active, "buyAsset", "vti", 50000).ok, true);
  advance(active, E.GAME_MONTHS - 1);
  assert.equal(step(active, "sellAsset", "vti", "all").ok, true);
  advance(active, 1);
  const ledger = read(active).taxes[2046];
  assert.ok(ledger.longGains > 150000);
  const due = cents(E.calculateTax(ledger).total - ledger.withheld - ledger.estimatedPaid);
  assert.ok(due > 0);
  assert.equal(report(active).accruedTaxBalance, due);
  assert.equal(report(active).terminalNetWorth, cents(read(active).netWorth - due));

  const passive = createBenchmarkSession("bootstrap", 42);
  advance(passive, E.GAME_MONTHS);
  const o = read(passive);
  const refund = cents(E.calculateTax(o.taxes[2046]).total - o.taxes[2046].withheld - o.taxes[2046].estimatedPaid);
  assert.ok(refund < 0);
  const result = report(passive);
  assert.equal(result.derivativeCloseoutProceeds, 0);
  assert.equal(result.accruedTaxBalance, refund);
  assert.equal(result.terminalNetWorth, cents(o.netWorth - refund));
  assert.deepEqual(result.unresolvedProjects, { count: 0, committedCapital: 0, creditedValue: 0 });
});

test("terminal wealth retains the ordinary marked assets and liabilities, separate from cash", () => {
  const s = createBenchmarkSession("bootstrap", 42);
  advance(s, E.GAME_MONTHS - 2);
  assert.equal(step(s, "buyAsset", "vti", 10000).ok, true);
  assert.equal(step(s, "buyBusiness", "detailing").ok, true);
  assert.equal(step(s, "buyProperty", "duplex").ok, true);
  assert.equal(step(s, "takeLoan", 10000).ok, true);
  advance(s, 2);
  const o = read(s);
  const stock = o.portfolio.vti.units * o.prices.vti;
  const business = o.businesses.reduce((total, owned) => {
    const spec = o.businessTypes.find(spec => spec.id === owned.type);
    const mature = Math.max(spec.cost * 0.35, spec.monthlyRevenue * 12 * spec.margin * owned.scale * owned.health * spec.multiple);
    const invested = Math.min(mature, owned.basis - spec.cost * 0.04);
    const maturity = Math.min(1, (o.monthsElapsed - owned.boughtAt) / 12);
    const marked = invested + (mature - invested) * maturity;
    assert.ok(Math.abs(owned.markedValue - marked) < 1e-7);
    return total + marked;
  }, 0);
  const property = o.properties.reduce((total, item) => total + item.value - item.mortgage, 0);
  const debt = o.loans.reduce((total, loan) => total + loan.principal, 0) + o.consumerDebt + o.marginLoan;
  const r = report(s);
  assert.ok(debt > 0);
  assert.equal(r.derivativeCloseoutProceeds, 0);
  assert.equal(r.terminalNetWorth, cents(cents(o.cash + stock + business + property - debt) - r.accruedTaxBalance));
  assert.equal(r.terminalCash, cents(o.cash - r.accruedTaxBalance));
  assert.notEqual(r.terminalCash, r.terminalNetWorth);
  assert.equal(r.bankruptcies, o.bankruptcies);
  assert.equal(r.marginCalls, o.stats.marginCalls);
});

test("large realized gain crosses preferential bands even when wages alone are below them", () => {
  const s = createBenchmarkSession("bootstrap", 1);
  assert.equal(step(s, "buyAsset", "btc", 50000).ok, true);
  advance(s, E.GAME_MONTHS - 1);
  assert.equal(step(s, "sellAsset", "btc", "all").ok, true);
  advance(s, 1);
  const o = read(s);
  const ledger = o.taxes[o.date.year];
  const factor = 1.02 ** (o.date.year - 2026);
  const ordinary = ledger.wages + ledger.dividends + ledger.interest - 16100 * factor;
  assert.ok(ordinary < 50400 * factor);
  assert.ok(ordinary + ledger.longGains > 50400 * factor);
  assert.ok(ordinary + ledger.longGains < 640600 * factor);
  const capitalTax = cents((ordinary + ledger.longGains - 50400 * factor) * 0.15);
  assert.ok(capitalTax > 50000);
  assert.equal(E.calculateTax(ledger).capitalGains, capitalTax);
  const r = report(s);
  assert.equal(r.capitalTaxVersion, 3);
  assert.equal(r.terminalNetWorth, cents(o.netWorth - r.accruedTaxBalance));
});
