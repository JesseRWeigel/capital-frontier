"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const E = require("../engine.js");

test("2026 single-filer brackets calculate progressively", () => {
  assert.equal(E.progressiveTax(12400, 2026), 1240);
  assert.equal(E.progressiveTax(50400, 2026), 5800);
  assert.equal(E.progressiveTax(105700, 2026), 17966);
});

test("fixed-rate payment amortizes a loan", () => {
  const payment = E.amortizedPayment(300000, 0.06, 360);
  assert.ok(payment > 1798 && payment < 1799);
});

test("buy and sell preserve balance-sheet value apart from execution costs", () => {
  const state = E.createGame("bootstrap", 9);
  const before = E.netWorth(state);
  assert.equal(E.buyAsset(state, "vti", 10000).ok, true);
  const afterBuy = E.netWorth(state);
  assert.ok(before - afterBuy >= 4.9 && before - afterBuy <= 5.1);
  assert.equal(E.sellAsset(state, "vti", "all").ok, true);
  assert.ok(E.netWorth(state) < afterBuy);
  assert.equal(Object.keys(state.portfolio).length, 0);
});

test("explicit full liquidation closes dust without negative proceeds", () => {
  for (const create of [E.createGame, E.createBenchmarkGame]) {
    const state = create("bootstrap", 42);
    assert.equal(E.buyAsset(state, "vti", 1234.56).ok, true);
    assert.equal(E.sellAsset(state, "vti", 1233).ok, true);
    const before = state.cash;
    const residualBasis = state.portfolio.vti.costBasis;
    assert.equal(E.sellAsset(state, "vti", 0.1).ok, false, "ordinary partial order remains below minimum");
    assert.equal(E.sellAsset(state, "vti", "all").ok, true);
    assert.equal(state.portfolio.vti, undefined);
    assert.equal(state.cash, before, "fee capped at tiny gross");
    assert.ok(Math.abs(state.taxes[state.year].shortGains -
      ((1233 - 1) - (1234.56 - residualBasis) - residualBasis)) < 1e-6);
  }
});

test("explicit full liquidation retains normal fees and cash proceeds", () => {
  const state = E.createGame("bootstrap", 42);
  assert.equal(E.buyAsset(state, "vti", 100).ok, true);
  assert.equal(E.sellAsset(state, "vti", 90).ok, true);
  const before = state.cash;
  assert.equal(E.sellAsset(state, "vti", "all").ok, true);
  assert.equal(state.portfolio.vti, undefined);
  assert.ok(Math.abs(state.cash - before - 8) < 1e-6);
});

test("initial margin capacity is limited to half eligible collateral", () => {
  const state = E.createGame("bootstrap", 11);
  E.buyAsset(state, "vti", 50000);
  const status = E.marginStatus(state);
  assert.ok(status.initialCapacity > 24970 && status.initialCapacity < 25010);
  assert.equal(E.borrowMargin(state, 26000).ok, false);
  assert.equal(E.borrowMargin(state, 20000).ok, true);
  assert.equal(state.marginLoan, 20000);
});

test("forced liquidation restores maintenance ratio after a crash", () => {
  const state = E.createGame("bootstrap", 12);
  E.buyAsset(state, "vti", 80000);
  E.borrowMargin(state, 39000);
  state.prices.vti *= 0.6;
  E.advanceMonth(state);
  const status = E.marginStatus(state);
  assert.ok(state.stats.marginCalls >= 1);
  assert.ok(status.ratio >= 0.299 || status.collateral === 0);
});

test("opening and closing a business before any operations cannot mint cash", () => {
  for (const create of [E.createGame, E.createBenchmarkGame]) {
    const state = create("bootstrap", 42);
    const initialCash = state.cash;
    const initialWorth = E.netWorth(state);
    assert.equal(E.buyBusiness(state, "detailing").ok, true);
    const spec = E.getBusiness("detailing");
    assert.equal(E.businessValue(state), spec.cost);
    assert.equal(E.netWorth(state), initialWorth - spec.cost * 0.04);
    assert.equal(E.sellBusiness(state, state.businesses[0].id).ok, true);
    assert.equal(state.monthsElapsed, 0);
    assert.ok(Math.abs(state.cash - (initialCash - spec.cost * 0.10)) < 1e-7);
    assert.ok(state.cash < initialCash);
  }
});

test("each business type has no opening, expansion or sale arbitrage", () => {
  const D = require("../data.js");
  for (const spec of D.BUSINESSES) {
    const state = E.createGame("bootstrap", 42);
    state.year = spec.unlockYear;
    state.cash = spec.cost * 20; // independent high-capital fixture for every unlocked company
    const initialCash = state.cash;
    assert.equal(E.buyBusiness(state, spec.id).ok, true);
    const owned = state.businesses[0];
    const postBuy = E.netWorth(state);
    for (let i = 0; i < 3; i++) {
      assert.equal(E.upgradeBusiness(state, owned.id).ok, true);
      assert.equal(E.netWorth(state), postBuy, spec.id);
    }
    assert.equal(E.sellBusiness(state, owned.id).ok, true);
    assert.ok(state.cash < initialCash, spec.id);
  }
});

test("operating months establish earnings-based valuations and expansion cannot instantly increase net worth", () => {
  const state = E.createGame("bootstrap", 42);
  const spec = E.getBusiness("detailing");
  assert.equal(E.buyBusiness(state, spec.id).ok, true);
  const owned = state.businesses[0];
  E.advanceMonth(state);
  const mature = () => Math.max(spec.cost * 0.35, spec.monthlyRevenue * 12 * spec.margin * owned.scale * owned.health * spec.multiple);
  const book = () => Math.min(mature(), owned.basis - spec.cost * 0.04);
  assert.ok(Math.abs(E.businessValue(state) - (book() + (mature() - book()) / 12)) < 1e-7);
  assert.ok(E.businessValue(state) < mature());
  for (let i = 1; i < 12; i++) E.advanceMonth(state);
  assert.equal(state.monthsElapsed, 12);
  assert.equal(E.businessValue(state), mature());
  const before = E.netWorth(state);
  // Prior operating losses must not make an expansion an immediate wealth or cash source.
  owned.lastProfit = -2000;
  const directSale = E.deepClone(state);
  assert.equal(E.sellBusiness(directSale, owned.id).ok, true);
  assert.equal(E.upgradeBusiness(state, owned.id).ok, true);
  assert.equal(E.netWorth(state), before);
  const expansionSale = E.deepClone(state);
  assert.equal(E.sellBusiness(expansionSale, owned.id).ok, true);
  assert.ok(expansionSale.cash < directSale.cash);
  const mark = E.businessValue(state);
  E.advanceMonth(state);
  assert.equal(E.businessValue(state), mature());
  assert.notEqual(E.businessValue(state), mark);
});

test("legacy business saves adopt age-aware marks and mature businesses retain the earnings multiple", () => {
  const s = E.createGame("bootstrap", 42);
  const spec = E.getBusiness("detailing");
  assert.equal(E.buyBusiness(s, spec.id).ok, true);
  delete s.businesses[0].markedValue; // emulate the existing v1 save schema
  const initial = E.hydrate(E.serialize(s));
  assert.equal(E.businessValue(initial), spec.cost);
  const mature = E.hydrate(E.serialize(s));
  mature.monthsElapsed = mature.businesses[0].boughtAt + 12;
  const business = mature.businesses[0];
  const oldValue = Math.max(spec.cost * 0.35, spec.monthlyRevenue * 12 * spec.margin * business.scale * business.health * spec.multiple);
  assert.equal(E.businessValue(mature), oldValue);
  const before = E.netWorth(mature);
  assert.equal(E.upgradeBusiness(mature, business.id).ok, true);
  assert.equal(E.netWorth(mature), before);
  const copy = E.hydrate(E.serialize(mature));
  assert.equal(E.businessValue(copy), E.businessValue(mature));
});

test("businesses and property generate operating records", () => {
  const state = E.createGame("bootstrap", 21);
  state.cash = 1000000;
  assert.equal(E.buyBusiness(state, "detailing").ok, true);
  assert.equal(E.buyProperty(state, "duplex").ok, true);
  E.advanceMonth(state);
  assert.equal(state.businesses.length, 1);
  assert.equal(state.properties.length, 1);
  assert.notEqual(state.businesses[0].lastProfit, 0);
  assert.notEqual(state.properties[0].lastCashFlow, 0);
  assert.ok(state.taxes[2026].business !== 0);
  assert.ok(state.taxes[2026].depreciation > 0);
});

test("option loss is capped at premium", () => {
  const state = E.createGame("bootstrap", 31);
  const cashBefore = state.cash;
  assert.equal(E.openOption(state, "vti", "call", 1000).ok, true);
  const option = state.derivatives[0];
  state.prices.vti = option.strike * 0.5;
  state.monthsElapsed = option.expiry;
  E.advanceMonth(state);
  assert.ok(state.derivatives.length === 0);
  assert.ok(state.stats.realizedGains >= -1000.01);
  assert.ok(cashBefore - state.cash < 10000);
});

test("twenty-year campaign reaches a scored finish deterministically", () => {
  const first = E.createGame("technologist", 400);
  const second = E.createGame("technologist", 400);
  for (let index = 0; index < E.GAME_MONTHS; index += 1) {
    E.advanceMonth(first);
    E.advanceMonth(second);
  }
  assert.equal(first.finished, true);
  assert.equal(first.year, 2046);
  assert.equal(E.netWorth(first), E.netWorth(second));
  assert.deepEqual(E.score(first), E.score(second));
  assert.ok(Number.isFinite(E.netWorth(first)));
});

test("bankruptcy discharges debt but leaves a playable fresh start", () => {
  const state = E.createGame("leveraged", 50);
  state.cash = -50000;
  state.loans[0].principal = 200000;
  const result = E.fileBankruptcy(state);
  assert.equal(result.ok, true);
  assert.ok(state.cash >= 8000);
  assert.equal(E.loanBalance(state), 0);
  assert.equal(state.bankruptcies, 1);
  assert.equal(state.finished, false);
});

test("random events are gated by compatible economic conditions", () => {
  const state = E.createGame("bootstrap", 61);
  const speculative = require("../data.js").RANDOM_EVENTS.find((event) => event.condition === "risk_euphoria");
  state.metrics.riskAppetite = -0.2;
  state.metrics.creditImpulse = -0.1;
  assert.equal(E.randomEventEligible(state, speculative), false);
  state.metrics.creditImpulse = 0.25;
  assert.equal(E.randomEventEligible(state, speculative), true);
});

test("scheduled events preserve context and quantified effects", () => {
  const state = E.createGame("bootstrap", 71);
  for (let index = 0; index < 9; index += 1) E.advanceMonth(state);
  assert.equal(state.pendingEvent.id, "agents");
  assert.match(state.pendingEvent.context, /Inflation is/);
  assert.ok(state.pendingEvent.effectSummary.some((effect) => effect.includes("AI trend")));
  assert.match(state.log[0].detail, /Modeled effect:/);
});

test("event pilot creates a delayed capital-at-risk project and resolves it", () => {
  const state = E.createGame("technologist", 81);
  state.cash = 200000;
  for (let index = 0; index < 9; index += 1) E.advanceMonth(state);
  const pilot = state.pendingEvent.choices.find((choice) => choice.kind === "pilot");
  const cashBefore = state.cash;
  assert.equal(E.resolveEventChoice(state, pilot.id).ok, true);
  assert.equal(state.opportunities.length, 1);
  assert.equal(state.cash, cashBefore - pilot.cost);
  for (let index = 0; index < pilot.months; index += 1) E.advanceMonth(state);
  assert.equal(state.opportunities.length, 0);
  assert.ok(state.pendingOutcome);
  assert.ok(Number.isFinite(state.pendingOutcome.profit));
  assert.ok(state.pendingOutcome.payout >= 0);
});

test("event protection and operating responses create visible temporary advantages", () => {
  const protectedState = E.createGame("bootstrap", 91);
  E.buyAsset(protectedState, "vti", 10000);
  for (let index = 0; index < 9; index += 1) E.advanceMonth(protectedState);
  const protection = protectedState.pendingEvent.choices.find((choice) => choice.kind === "protect");
  assert.ok(protection);
  assert.equal(E.resolveEventChoice(protectedState, protection.id).ok, true);
  assert.equal(protectedState.shockShield.months, 6);

  const operator = E.createGame("bootstrap", 92);
  operator.cash = 500000;
  E.buyBusiness(operator, "detailing");
  for (let index = 0; index < 9; index += 1) E.advanceMonth(operator);
  const operations = operator.pendingEvent.choices.find((choice) => choice.kind === "operate");
  assert.ok(operations);
  assert.equal(E.resolveEventChoice(operator, operations.id).ok, true);
  assert.equal(operator.businesses[0].eventBoost.months, 6);
});

test("quarterly deal board enforces commitment limits and produces an outcome", () => {
  const state = E.createGame("bootstrap", 101);
  state.cash = 250000;
  const deals = E.availableDeals(state);
  assert.equal(deals.length, 3);
  const deal = deals[0];
  assert.equal(E.takeDeal(state, deal.key).ok, true);
  assert.equal(E.takeDeal(state, deal.key).ok, false);
  assert.equal(state.opportunities.length, 1);
  assert.equal(E.availableDeals(state).find((candidate) => candidate.key === deal.key).taken, true);
  for (let index = 0; index < deal.months; index += 1) E.advanceMonth(state);
  assert.equal(state.opportunities.length, 0);
  assert.ok(state.pendingOutcome);
  assert.equal(state.pendingOutcome.stake, deal.cost);
});

test("cash-limited prepayment preserves a sub-dollar loan balance until paid", () => {
  const state = E.createGame("bootstrap", 89);
  assert.equal(E.takeLoan(state, 5000).ok, true);
  const loanId = state.loans[0].id;
  state.cash = 4999.50;
  const netWorthBefore = E.netWorth(state);

  assert.equal(E.repayLoan(state, loanId, 5000).ok, true);
  assert.equal(state.cash, 0);
  assert.equal(state.loans[0]?.id, loanId);
  assert.equal(E.loanBalance(state), 0.5);
  assert.equal(E.netWorth(state), netWorthBefore);

  state.cash = 10;
  assert.equal(E.repayLoan(state, loanId, 5000).ok, true);
  assert.equal(state.cash, 9.5);
  assert.equal(E.loanBalance(state), 0);
  assert.equal(state.loans.length, 0);
});

test("six-month options and futures settle on the sixth advance after opening", () => {
  const state = E.createGame("bootstrap", 1);
  E.advanceMonth(state); // Asset opened after the start of the campaign.
  assert.equal(E.openOption(state, "vti", "call", 1000).ok, true);
  assert.equal(E.openFuture(state, "energy", "long", 1000).ok, true);
  const [option, future] = state.derivatives;

  for (let month = 1; month <= 5; month += 1) {
    assert.equal(E.advanceMonth(state).ok, true);
    assert.deepEqual(state.derivatives.map((position) => position.id), [option.id, future.id]);
  }
  const priorMargin = future.marginBalance;
  const priorPrice = future.lastPrice;

  assert.equal(E.advanceMonth(state).ok, true);
  assert.equal(state.monthsElapsed, option.expiry);
  assert.equal(state.monthsElapsed, future.expiry);
  assert.deepEqual(state.derivatives, []);

  const expiration = state.log.find((entry) => entry.title === "VTI option expired");
  const settlement = state.log.find((entry) => entry.title === "NRG future closed");
  assert.ok(expiration);
  assert.ok(settlement);
  const expectedOption = option.contracts * 100 * Math.max(0, state.prices.vti - option.strike);
  const expectedFuture = priorMargin + future.notional * ((state.prices.energy - priorPrice) / future.entry);
  assert.ok(Math.abs(expectedOption - expiration.amount) < 0.01);
  assert.ok(Math.abs(expectedFuture - settlement.amount) < 0.01);

  assert.equal(E.advanceMonth(state).ok, true);
  assert.equal(state.log.filter((entry) => entry.title === expiration.title).length, 1);
  assert.equal(state.log.filter((entry) => entry.title === settlement.title).length, 1);
});

test("property operating cash flow stops charging a paid-off mortgage after reload", () => {
  const state = E.createGame("bootstrap", 101);
  state.cash = 1000000;
  assert.equal(E.buyProperty(state, "retail").ok, true);
  const property = state.properties[0];
  property.mortgage = 0;
  property.monthsRemaining = 0;

  const resumed = E.hydrate(E.serialize(state));
  const owned = resumed.properties[0];
  const spec = E.getProperty(owned.type);
  E.advanceMonth(resumed);
  assert.equal(owned.mortgage, 0);
  assert.equal(owned.monthsRemaining, 0);
  assert.equal(owned.lastCashFlow, (owned.occupied ? spec.rent : 0) - spec.rent * spec.expenses);
  assert.equal(resumed.stats.rentProfit, owned.lastCashFlow);
});

test("a final mortgage installment charges only remaining principal and interest", () => {
  const state = E.createGame("bootstrap", 102);
  state.cash = 1000000;
  assert.equal(E.buyProperty(state, "retail").ok, true);
  const owned = state.properties[0];
  const spec = E.getProperty(owned.type);
  owned.mortgage = 100;
  owned.monthsRemaining = 1;
  const interest = owned.mortgage * owned.rate / 12;
  E.advanceMonth(state);

  assert.equal(owned.mortgage, 0);
  assert.equal(owned.monthsRemaining, 0);
  const operatingIncome = (owned.occupied ? spec.rent : 0) - spec.rent * spec.expenses;
  assert.equal(owned.lastCashFlow, operatingIncome - (100 + interest));
  assert.equal(state.stats.interest, interest);
  assert.equal(state.taxes[2026].business, operatingIncome - interest);
});

test("closing a future after a saved maintenance top-up records the trading loss", () => {
  const state = E.createGame("bootstrap", 1);
  assert.equal(E.openFuture(state, "energy", "long", 1000).ok, true);
  const future = state.derivatives[0];
  const startPrice = future.lastPrice;

  E.advanceMonth(state);
  const expectedGain = future.notional * (future.lastPrice / startPrice - 1);
  assert.ok(expectedGain < -550);
  assert.equal(future.marginBalance, 1000); // Maintenance restored the account.

  const resumed = E.hydrate(E.serialize(state));
  assert.equal(E.closeDerivative(resumed, future.id).ok, true);
  assert.ok(Math.abs(resumed.stats.realizedGains - expectedGain) < 0.01);
  assert.ok(Math.abs(resumed.taxes[2026].shortGains - expectedGain) < 0.01);
});

test("future expiry accounts for multiple top-ups, including from a legacy save", () => {
  let state = E.createGame("bootstrap", 2);
  assert.equal(E.openFuture(state, "energy", "long", 1000).ok, true);
  delete state.derivatives[0].marginTopUps; // Older saves have no recorded top-ups.
  state = E.hydrate(E.serialize(state));
  const future = state.derivatives[0];

  let expectedGain = 0;
  let topUps = 0;
  for (let month = 0; month < 6; month += 1) {
    const priorBalance = future.marginBalance;
    const priorPrice = future.lastPrice;
    E.advanceMonth(state);
    const pnl = future.notional * ((future.lastPrice - priorPrice) / future.entry);
    expectedGain += pnl;
    if (future.marginBalance - priorBalance - pnl > 0.01) topUps += 1;
  }
  assert.ok(topUps > 1);
  assert.deepEqual(state.derivatives, []);
  assert.ok(Math.abs(state.stats.realizedGains - expectedGain) < 0.01);
  assert.ok(Math.abs(state.taxes[2026].shortGains - expectedGain) < 0.01);
});

test("future liquidation counts both earlier top-ups and the last partial deposit", () => {
  const state = E.createGame("bootstrap", 38);
  assert.equal(E.openFuture(state, "energy", "long", 1000).ok, true);
  const future = state.derivatives[0];

  let expectedGain = 0;
  let previousTopUps = 0;
  for (let month = 0; month < 3; month += 1) {
    const priorPrice = future.lastPrice;
    if (month === 2) {
      state.cash = 50;
      state.salary = 0;
      state.livingExpenses = 0;
    }
    E.advanceMonth(state);
    expectedGain += future.notional * ((future.lastPrice - priorPrice) / future.entry);
    if (month === 1) {
      assert.equal(future.marginBalance, 1000);
      previousTopUps = future.marginTopUps;
      assert.ok(previousTopUps > 0);
    }
  }
  assert.deepEqual(state.derivatives, []);
  assert.ok(Math.abs(future.marginTopUps - previousTopUps - 50) < 0.01);
  assert.ok(future.marginBalance > 50 && future.marginBalance < 450);
  assert.ok(state.log.some((entry) => entry.title === "Futures position liquidated"));
  assert.ok(Math.abs(state.stats.realizedGains - expectedGain) < 0.01);
  assert.ok(Math.abs(state.taxes[2026].shortGains - expectedGain) < 0.01);
});

for (const [dealId, months, category, otherCategory] of [
  ["satellite-data", 11, "shortGains", "longGains"],
  ["orbital-manifest", 12, "longGains", "shortGains"]
]) {
  test(`Deal Board classifies a ${months}-month project at maturity`, () => {
    const state = E.createGame("bootstrap", 102);
    let deal;
    for (let index = 0; index < E.GAME_MONTHS; index += 1) {
      deal = E.availableDeals(state).find((candidate) => candidate.id === dealId);
      if (deal) break;
      E.advanceMonth(state);
    }
    assert.ok(deal, `Expected ${dealId} on the Deal Board`);
    assert.equal(deal.months, months);

    state.cash = 1000000;
    assert.equal(E.takeDeal(state, deal.key).ok, true);
    const [project] = state.opportunities;
    for (let index = 1; index < months; index += 1) E.advanceMonth(state);
    assert.equal(state.opportunities[0]?.monthsRemaining, 1);
    assert.equal(state.stats.realizedGains, 0);

    const settlementYear = state.year;
    E.advanceMonth(state);
    assert.equal(state.opportunities.length, 0);
    assert.equal(state.monthsElapsed - project.startedAt, months);
    assert.equal(state.pendingOutcome?.id, project.id);
    const profit = state.pendingOutcome.profit;
    assert.notEqual(profit, 0);
    assert.equal(state.taxes[settlementYear][category], profit);
    assert.equal(state.taxes[settlementYear][otherCategory], 0);

    E.advanceMonth(state);
    assert.equal(state.stats.realizedGains, profit);
  });
}

test("a scheduled event pilot shares the Deal Board's five-project cap", () => {
  const state = E.createGame("technologist", 81);
  state.cash = 2000000;
  for (let month = 0; month < 9; month += 1) {
    for (const deal of E.availableDeals(state)) E.takeDeal(state, deal.key);
    E.advanceMonth(state);
  }
  assert.equal(state.pendingEvent.id, "agents");
  const pilot = state.pendingEvent.choices.find((choice) => choice.kind === "pilot");
  assert.ok(state.cash > pilot.cost);
  assert.equal(state.opportunities.length, 5);
  const before = E.serialize(state);

  const result = E.resolveEventChoice(state, pilot.id);

  assert.equal(result.ok, false);
  assert.match(result.message, /at most five active projects/);
  assert.equal(E.serialize(state), before);
  assert.equal(E.resolveEventChoice(state, "hold").ok, true);
  assert.equal(state.pendingEvent, null);
  assert.equal(state.opportunities.length, 5);
});

test("selling all collateral cannot leave an apparently healthy margin loan", () => {
  const state = E.createBenchmarkGame("bootstrap", 42);
  assert.equal(E.buyAsset(state, "vti", 50000).ok, true);
  assert.equal(E.borrowMargin(state, 20000).ok, true);
  assert.equal(E.sellAsset(state, "vti", "all").ok, true);
  assert.equal(E.marginStatus(state).collateral, 0);
  assert.equal(E.marginStatus(state).ratio, 0);
  assert.equal(E.advanceMonth(state).ok, true);
  assert.equal(state.marginLoan, 0);
  assert.equal(E.marginStatus(state).ratio, 1);
  assert.equal(state.stats.marginCalls, 1);
});

test("uncovered margin deficiency collects available cash but never erases unpaid principal", () => {
  const state = E.createGame("bootstrap", 42);
  assert.equal(E.buyAsset(state, "vti", 50000).ok, true);
  assert.equal(E.borrowMargin(state, 20000).ok, true);
  assert.equal(E.sellAsset(state, "vti", "all").ok, true);
  // A player can spend sale proceeds on non-collateral assets before settlement.
  assert.equal(E.buyAsset(state, "btc", state.cash - 1000).ok, true);
  const control = E.deepClone(state);
  // A same-seed control with no margin debt isolates the cash available
  // after ordinary monthly flows, less the actual margin interest.
  const interest = state.marginLoan * E.marginStatus(state).rate / 12;
  control.marginLoan = 0;
  E.advanceMonth(control);
  const available = Math.max(0, control.cash - interest);
  assert.ok(available > 0 && available < state.marginLoan);
  const original = state.marginLoan;
  assert.equal(E.advanceMonth(state).ok, true);
  assert.ok(Math.abs(state.marginLoan - (original - available)) < 0.01);
  assert.ok(Math.abs(state.cash) < 0.01);
  assert.equal(E.marginStatus(state).ratio, 0);
  assert.equal(state.stats.marginCalls, 1);
});

test("futures liquidation retains losses beyond posted margin and available cash", () => {
  const state = E.createBenchmarkGame("bootstrap", 1);
  const control = E.createBenchmarkGame("bootstrap", 1);
  assert.equal(E.openFuture(state, "btc", "long", state.cash).ok, true);
  const [future] = state.derivatives;
  assert.equal(E.advanceMonth(control).ok, true);
  assert.equal(E.advanceMonth(state).ok, true);
  const loss = future.notional * (future.lastPrice / future.entry - 1);
  assert.equal(state.prices.btc, control.prices.btc);
  assert.equal(state.derivatives.length, 0);
  assert.ok(future.marginBalance < 0);
  assert.ok(Math.abs(state.stats.realizedGains - loss) < 0.01);
  assert.ok(Math.abs(state.cash - (control.cash + loss)) < 0.01, `Expected signed loss settlement, got ${state.cash}`);
  assert.ok(Math.abs(E.netWorth(state) - (control.cash + loss)) < 0.01);
  assert.ok(state.log.some((entry) => entry.title === "Futures position liquidated" && entry.amount < 0));
  assert.equal(state.bankruptcies, 0);
});

test("simultaneously matured deals retain every result in chronological dismissal order", () => {
  for (const create of [E.createGame, E.createBenchmarkGame]) {
    let state = create("bootstrap", 42);
    const fleet = E.availableDeals(state).find(deal => deal.id === "fleet-contract");
    assert.equal(E.takeDeal(state, fleet.key).ok, true);
    const fleetId = state.opportunities[0].id;
    E.advanceMonth(state);
    const inventory = E.availableDeals(state).find(deal => deal.id === "inventory-lot");
    assert.equal(E.takeDeal(state, inventory.key).ok, true);
    const inventoryId = state.opportunities[1].id;
    for (let i = 0; i < 3; i++) E.advanceMonth(state);
    assert.equal(state.opportunities.length, 0);
    if (create === E.createBenchmarkGame) {
      assert.equal(state.pendingOutcome.id, inventoryId);
      assert.equal(Object.hasOwn(state, "queuedOutcomes"), false);
      E.dismissOutcome(state);
      assert.equal(state.pendingOutcome, null);
      continue;
    }
    assert.equal(state.pendingOutcome.id, fleetId);
    assert.equal(state.queuedOutcomes.length, 1);
    const cash = state.cash;
    state = E.hydrate(E.serialize(state));
    E.dismissOutcome(state);
    assert.equal(state.pendingOutcome.id, inventoryId);
    E.dismissOutcome(state);
    assert.equal(state.pendingOutcome, null);
    assert.equal(state.cash, cash);
  }
});

test("legacy browser save with one pending outcome hydrates and dismisses normally", () => {
  const state = E.createGame("bootstrap", 42);
  state.pendingOutcome = { id: "legacy" };
  delete state.queuedOutcomes;
  const restored = E.hydrate(E.serialize(state));
  assert.deepEqual(restored.queuedOutcomes, []);
  assert.equal(restored.pendingOutcome.id, "legacy");
  E.dismissOutcome(restored);
  assert.equal(restored.pendingOutcome, null);
});

test("margin liquidation uses the completed settlement month for the holding period", () => {
  for (const create of [E.createGame, E.createBenchmarkGame]) {
    for (const monthsHeld of [11, 12]) {
      const state = create("bootstrap", 12);
      assert.equal(E.buyAsset(state, "vti", 50000).ok, true);
      for (let month = 1; month < monthsHeld; month++) E.advanceMonth(state);
      const available = E.marginStatus(state).initialCapacity;
      assert.equal(E.borrowMargin(state, Math.floor(available)).ok, true);
      state.prices.vti *= 0.4; // Controlled collateral crash before monthly settlement.
      const ledger = state.taxes[state.year];
      const beforeShort = ledger.shortGains;
      const beforeLong = ledger.longGains;
      const beforeRealized = state.stats.realizedGains;
      const beforeCalls = state.stats.marginCalls;
      E.advanceMonth(state);
      assert.equal(state.stats.marginCalls, beforeCalls + 1);
      const gain = state.stats.realizedGains - beforeRealized;
      assert.notEqual(gain, 0);
      assert.equal(ledger.shortGains - beforeShort, monthsHeld < 12 ? gain : 0);
      assert.equal(ledger.longGains - beforeLong, monthsHeld >= 12 ? gain : 0);
    }
  }
});

test("ordinary campaign keeps the zero-cost event response selectable during a deficit", () => {
  const state = E.createGame("leveraged", 0);
  assert.equal(E.buyAsset(state, "vti", state.cash).ok, true);
  for (let i = 0; i < 9; i++) E.advanceMonth(state);
  assert.ok(state.cash < 0);
  const hold = state.pendingEvent.choices.find(choice => choice.id === "hold");
  const pilot = state.pendingEvent.choices.find(choice => choice.id === "pilot");
  assert.equal(E.canAffordEventChoice(state, hold), true);
  assert.equal(E.canAffordEventChoice(state, pilot), false);
  const before = E.serialize(state);
  assert.equal(E.resolveEventChoice(state, pilot.id).ok, false);
  assert.equal(E.serialize(state), before);
  const cash = state.cash;
  assert.equal(E.resolveEventChoice(state, hold.id).ok, true);
  assert.equal(state.cash, cash);
  assert.equal(state.pendingEvent, null);
});

test("bankruptcy surrenders pending project stakes rather than paying them to the fresh-start estate", () => {
  for (const [create, seed, months] of [[E.createGame, 15, 1], [E.createBenchmarkGame, 1, 1]]) {
    const state = create("leveraged", seed);
    const deal = E.availableDeals(state).find(item => item.id === "land-option");
    assert.equal(E.takeDeal(state, deal.key).ok, true);
    assert.equal(E.openFuture(state, "btc", "long", state.cash).ok, true);
    for (let i = 0; i < months; i++) assert.equal(E.advanceMonth(state).ok, true);
    assert.ok(state.cash <= -10000);
    assert.equal(state.opportunities.length, 1);
    const project = state.opportunities[0];
    assert.equal(E.fileBankruptcy(state).ok, true);
    assert.equal(state.opportunities.length, 0);
    assert.ok(state.takenDeals.includes(deal.key), "a discharge does not erase a prior commitment");
    const restored = E.hydrate(E.serialize(state));
    for (let i = 0; i < project.monthsRemaining; i++) E.advanceMonth(restored);
    assert.ok(!restored.log.some(entry => entry.title === project.name + " pays off" || entry.title === project.name + " misses its target"));
  }
});

test("automatic bankruptcy records the actual completed month in account history", () => {
  for (const [create, seed] of [[E.createGame, 3], [E.createBenchmarkGame, 7]]) {
    const state = create("leveraged", seed);
    const initialWorth = E.netWorth(state);
    const initialCash = state.cash;
    assert.equal(E.openFuture(state, "btc", "long", initialCash).ok, true);
    assert.equal(E.advanceMonth(state).ok, true);
    assert.equal(state.bankruptcies, 1);
    assert.equal(state.monthsElapsed, 1);
    assert.deepEqual(state.netWorthHistory, [initialWorth, E.netWorth(state)]);
    assert.deepEqual(state.cashHistory, [initialCash, state.cash]);
    assert.ok(state.log.some(entry => entry.title === "Simplified Chapter 7 discharge"));
    assert.equal(E.advanceMonth(state).ok, true);
    assert.equal(state.cashHistory.length, 3);
    assert.equal(state.netWorthHistory.at(-1), E.netWorth(state));
  }
});

test("monthly wage withholding uses the same indexed deduction as tax assessment", () => {
  for (const create of [E.createGame, E.createBenchmarkGame]) {
    const state = create("bootstrap", 42);
    while (state.year < E.START_YEAR + 1) assert.equal(E.advanceMonth(state).ok, true);
    const gross = state.salary;
    const year = state.year;
    const annualFederal = E.progressiveTax(Math.max(0, gross * 12 - 16100 * 1.02), year);
    const expected = annualFederal / 12 + gross * (0.0765 + 0.045);
    assert.equal(E.advanceMonth(state).ok, true);
    assert.ok(Math.abs(state.taxes[year].withheld - expected) < 1e-8);
  }
});

test("repeat purchases retain their own acquisition month and FIFO basis across partial sales and saves", () => {
  for (const create of [E.createGame, E.createBenchmarkGame]) {
    let state = create("bootstrap", 42);
    assert.equal(E.buyAsset(state, "vti", 10000).ok, true);
    const older = { ...state.portfolio.vti };
    for (let i = 0; i < 12; i++) E.advanceMonth(state);
    state.prices.vti *= 1.3;
    assert.equal(E.buyAsset(state, "vti", 5000).ok, true);
    const recentUnits = state.portfolio.vti.units - older.units;
    state = E.hydrate(E.serialize(state));
    const gross = older.units * state.prices.vti;
    const fee = Math.max(1, gross * 0.0005);
    const ledger = state.taxes[state.year];
    const preSaleCash = state.cash;
    assert.equal(E.sellAsset(state, "vti", gross / 2).ok, true);
    assert.ok(Math.abs(state.portfolio.vti.costBasis - 10000) < 1e-7);
    assert.equal(state.portfolio.vti.firstBought, 0);
    assert.equal(E.sellAsset(state, "vti", gross / 2).ok, true);
    assert.ok(Math.abs(state.portfolio.vti.costBasis - 5000) < 1e-7);
    assert.equal(state.portfolio.vti.firstBought, 12);
    assert.ok(Math.abs(state.portfolio.vti.units - recentUnits) < 1e-7);
    assert.ok(Math.abs(state.cash - preSaleCash - gross + fee) < 1e-7);
    assert.ok(Math.abs(ledger.longGains - (gross - fee - 10000)) < 1e-7);
    assert.equal(ledger.shortGains, 0);
    const recentGross = recentUnits * state.prices.vti;
    assert.equal(E.sellAsset(state, "vti", "all").ok, true);
    assert.ok(Math.abs(ledger.shortGains - (recentGross - Math.max(1, recentGross * 0.0005) - 5000)) < 1e-7);
    assert.equal(state.portfolio.vti, undefined);
    assert.ok(Math.abs(state.stats.realizedGains - ledger.longGains - ledger.shortGains) < 1e-7);
  }
});

test("forced margin sales allocate gains to old and new lots at the completed month", () => {
  const state = E.createBenchmarkGame("bootstrap", 42);
  assert.equal(E.buyAsset(state, "vti", 10000).ok, true);
  const oldUnits = state.portfolio.vti.units;
  for (let month = 0; month < 11; month++) E.advanceMonth(state);
  assert.equal(E.buyAsset(state, "vti", 30000).ok, true);
  const newUnits = state.portfolio.vti.units - oldUnits;
  assert.equal(E.borrowMargin(state, Math.floor(E.marginStatus(state).initialCapacity)).ok, true);
  // A severe deterministic collateral shock exhausts both lots.
  state.prices.vti *= 0.1;
  E.advanceMonth(state);
  const price = state.prices.vti;
  const ledger = state.taxes[state.year];
  assert.equal(state.monthsElapsed, 12);
  assert.equal(state.stats.marginCalls, 1);
  assert.equal(state.portfolio.vti, undefined);
  assert.ok(Math.abs(ledger.longGains - (oldUnits * price - 10000)) < 1e-7);
  assert.ok(Math.abs(ledger.shortGains - (newUnits * price - 30000)) < 1e-7);
  assert.ok(Math.abs(state.stats.realizedGains - ledger.longGains - ledger.shortGains) < 1e-7);
});

test("legacy aggregate holding is preserved, new lots are tracked and same-month buys coalesce", () => {
  let state = E.createGame("bootstrap", 42);
  assert.equal(E.buyAsset(state, "vti", 10000).ok, true);
  delete state.portfolio.vti.lots;
  const old = { ...state.portfolio.vti };
  for (let month = 0; month < 12; month++) E.advanceMonth(state);
  state = E.hydrate(E.serialize(state));
  assert.equal(E.buyAsset(state, "vti", 1000).ok, true);
  assert.equal(E.buyAsset(state, "vti", 2000).ok, true);
  assert.deepEqual(state.portfolio.vti.lots[0], { units: old.units, costBasis: old.costBasis, boughtAt: old.firstBought });
  assert.equal(state.portfolio.vti.lots.length, 2);
  assert.equal(state.portfolio.vti.lots[1].costBasis, 3000);
  assert.equal(state.portfolio.vti.lots[1].boughtAt, 12);
  const gross = state.portfolio.vti.units * state.prices.vti;
  const fee = Math.max(1, gross * 0.0005);
  const oldGross = old.units * state.prices.vti;
  assert.equal(E.sellAsset(state, "vti", "all").ok, true);
  const ledger = state.taxes[state.year];
  assert.ok(Math.abs(ledger.longGains - (oldGross * (gross - fee) / gross - 10000)) < 1e-7);
  assert.ok(Math.abs(ledger.shortGains - ((gross - oldGross) * (gross - fee) / gross - 3000)) < 1e-7);
});

test("a partial sale spanning two lots preserves the unsold basis of the newer lot", () => {
  const state = E.createGame("bootstrap", 42);
  assert.equal(E.buyAsset(state, "vti", 10000).ok, true);
  const oldUnits = state.portfolio.vti.units;
  for (let i = 0; i < 12; i++) E.advanceMonth(state);
  assert.equal(E.buyAsset(state, "vti", 20000).ok, true);
  const newUnits = state.portfolio.vti.units - oldUnits;
  state.prices.vti *= 1.2;
  const gross = state.prices.vti * (oldUnits + newUnits / 2);
  const proceeds = gross - Math.max(1, gross * 0.0005);
  const oldProceeds = proceeds * oldUnits / (oldUnits + newUnits / 2);
  const ledger = state.taxes[state.year];
  assert.equal(E.sellAsset(state, "vti", gross).ok, true);
  assert.ok(Math.abs(ledger.longGains - (oldProceeds - 10000)) < 1e-7);
  assert.ok(Math.abs(ledger.shortGains - (proceeds - oldProceeds - 10000)) < 1e-7);
  assert.equal(state.portfolio.vti.firstBought, 12);
  assert.ok(Math.abs(state.portfolio.vti.units - newUnits / 2) < 1e-7);
  assert.ok(Math.abs(state.portfolio.vti.costBasis - 10000) < 1e-7);
  assert.equal(state.portfolio.vti.lots.length, 1);
});

test("Treasury bill carry is paid once as cash income, not also as price appreciation", () => {
  for (const [create, expectedPrice] of [[E.createGame, 99.9391], [E.createBenchmarkGame, 100.294]]) {
    const state = create("bootstrap", 42);
    assert.equal(E.buyAsset(state, "tbill", 10000).ok, true);
    const openingValue = state.prices.tbill * state.portfolio.tbill.units;
    const expectedInterest = openingValue * Math.max(0.002, (state.metrics.fedRate - 0.2) / 100) / 12;
    assert.equal(E.advanceMonth(state).ok, true);
    assert.ok(Math.abs(state.taxes[2026].interest - expectedInterest) < 1e-9);
    // Seed 42's opening-month non-carry rate sensitivity, risk sentiment
    // and seeded price shocks, rounded to four places.
    assert.ok(state.prices.tbill === expectedPrice,
      `price ${state.prices.tbill} must not include a second policy-rate yield`);
  }
});

test("fixed futures exposure settles to the same cumulative price change over consecutive months", () => {
  for (const direction of ["long", "short"]) {
    const state = E.createBenchmarkGame("bootstrap", 42);
    const initialMargin = 10000;
    state.cash = 1000000;
    assert.equal(E.openFuture(state, "btc", direction, initialMargin).ok, true);
    const future = state.derivatives[0];
    const sign = direction === "long" ? 1 : -1;
    for (let month = 1; month <= 6; month++) {
      E.advanceMonth(state);
      const expectedGain = future.notional * sign * ((future.lastPrice - future.entry) / future.entry);
      const actualGain = future.marginBalance - initialMargin - (future.marginTopUps ?? 0);
      assert.ok(Math.abs(actualGain - expectedGain) < 1e-8, `${direction} month ${month}: actual ${actualGain}, expected ${expectedGain}`);
    }
    assert.equal(state.derivatives.length, 0);
    assert.ok(Math.abs(state.stats.realizedGains - future.notional * sign * ((future.lastPrice - future.entry) / future.entry)) < 1e-8);
  }
});

test("opposite realized capital gains net before tax and net losses have bounded ordinary deduction", () => {
  const state = E.createGame("bootstrap", 42);
  const ledger = { ...state.taxes[state.year], wages: 120000 };
  const mixed = E.calculateTax({ ...ledger, shortGains: -20000, longGains: 30000 });
  assert.deepEqual(mixed, E.calculateTax({ ...ledger, longGains: 10000 }));
  assert.deepEqual(
    E.calculateTax({ ...ledger, shortGains: 30000, longGains: -20000 }),
    E.calculateTax({ ...ledger, shortGains: 10000 })
  );
  const loss = E.calculateTax({ ...ledger, shortGains: -100000 });
  assert.equal(loss.federal, E.progressiveTax(120000 - 16100 - 3000, 2026));
  assert.equal(loss.federal, E.calculateTax({ ...ledger, longGains: -100000 }).federal);
});

test("unused capital loss persists across year-close and save reload, and future gains consume it", () => {
  const state = E.createGame("bootstrap", 42);
  const first = state.taxes[2026];
  first.shortGains = -10000;
  first.longGains = -5000;
  while (state.year === 2026) E.advanceMonth(state);
  const resumed = JSON.parse(JSON.stringify(state));
  const second = resumed.taxes[2027];
  assert.equal(second.shortLossCarry, 7000);
  assert.equal(second.longLossCarry, 5000);
  second.longGains = 9000;
  second.wages = 120000;
  const baseline = E.calculateTax({ ...second, shortGains: 0, longGains: -3000, shortLossCarry: 0, longLossCarry: 0 });
  assert.deepEqual(E.calculateTax(second), baseline);
  while (resumed.year === 2027) E.advanceMonth(resumed);
  assert.equal(resumed.taxes[2028].shortLossCarry, 0);
  assert.equal(resumed.taxes[2028].longLossCarry, 0);
});

test("long-term gains stack above ordinary taxable income across modeled brackets", () => {
  const ledger = {...E.createGame("bootstrap", 42).taxes[2026], wages: 16100 + 40000};
  assert.equal(E.calculateTax({...ledger, longGains: 10400}).capitalGains, 0);
  assert.equal(E.calculateTax({...ledger, longGains: 20400}).capitalGains, 1500);
  assert.equal(E.calculateTax({...ledger, longGains: 610600}).capitalGains, 90530);
  // Below the deduction, long gains consume its unused portion.
  assert.equal(E.calculateTax({...ledger, wages: 6100, longGains: 70400}).capitalGains, 1500);
  // Already in the modeled upper bracket; all additional gains are at 20%.
  assert.equal(E.calculateTax({...ledger, wages: 16100 + 700000, longGains: 10000}).capitalGains, 2000);
  // Indexed thresholds and deduction must also apply to future tax years.
  assert.equal(E.calculateTax({...ledger, year: 2027, wages: (16100 + 40000) * 1.02,
    longGains: 10400 * 1.02 + 10000}).capitalGains, 1500);
});

test("property repair cash outlay is included in reported monthly and lifetime rent cash flow", () => {
  const state = E.createBenchmarkGame("bootstrap", 9);
  const control = E.createBenchmarkGame("bootstrap", 9);
  for (const game of [state, control]) assert.equal(E.takeLoan(game, 30000).ok, true);
  assert.equal(E.buyProperty(state, "duplex").ok, true);
  const owned = state.properties[0];
  const spec = E.getProperty(owned.type);
  const before = state.cash;
  const controlBefore = control.cash;
  const interest = owned.mortgage * owned.rate / 12;
  E.advanceMonth(state);
  E.advanceMonth(control);
  const repair = state.log.find(entry => entry.title.includes("capital repair"));
  assert.ok(repair && repair.amount < -5000);
  const realizedCash = state.cash - before - (control.cash - controlBefore);
  assert.ok(realizedCash < -5000);
  assert.ok(Math.abs(owned.lastCashFlow - realizedCash) < 0.01);
  assert.ok(Math.abs(state.stats.rentProfit - realizedCash) < 0.01);
  // A modeled capital repair outlay is not a current operating deduction.
  const rent = owned.occupied ? spec.rent : 0;
  assert.equal(state.taxes[2026].business, rent - spec.rent * spec.expenses - interest);
  const serialized = E.hydrate(E.serialize(state));
  assert.equal(serialized.properties[0].lastCashFlow, owned.lastCashFlow);
  assert.equal(serialized.stats.rentProfit, state.stats.rentProfit);
});

test("modeled investment surtax cannot tax wages or operating income alone", () => {
  const ledger = { year: 2026, wages: 350000, business: 100000, dividends: 0, interest: 0,
    shortGains: 0, longGains: 0, depreciation: 0 };
  assert.equal(E.calculateTax(ledger).niit, 0);
  assert.equal(E.calculateTax({...ledger, dividends: 1000, interest: 500}).niit, 57);
  assert.equal(E.calculateTax({...ledger, dividends: 1000, shortGains: -3000}).niit, 0);
  assert.equal(E.calculateTax({...ledger, wages: 195000, business: 0, longGains: 10000}).niit, 190);
  assert.equal(E.calculateTax({...ledger, wages: 0, business: 0, longGains: 200000}).niit, 0);
});

test("temporary event trends expire after the last modeled month", () => {
  const s = E.createBenchmarkGame("bootstrap", 1);
  for (let i = 0; i < 9; i++) E.advanceMonth(s);
  assert.equal(s.pendingEvent.id, "agents");
  assert.equal(s.modifiers.months, 12);
  const original = s.modifiers.aiTrend;
  for (let i = 1; i <= 11; i++) {
    E.advanceMonth(s);
    assert.equal(s.pendingEvent, null);
    assert.equal(s.modifiers.months, 12-i);
    assert.ok(Math.abs(s.modifiers.aiTrend - original * 0.94 ** i) < 1e-12);
  }
  E.advanceMonth(s);
  assert.equal(s.pendingEvent, null);
  assert.equal(s.modifiers.months, 0);
  for (const key of ["aiTrend", "spaceTrend", "energyTrend", "cryptoTrend", "property", "wageGrowth"])
    assert.equal(s.modifiers[key], 0, key);
});

test("expired legacy trend residuals cannot affect the next advance", () => {
  const s = E.createBenchmarkGame("bootstrap", 1);
  for (let i = 0; i < 21; i++) E.advanceMonth(s);
  assert.equal(s.modifiers.months, 0);
  const stale = E.hydrate(E.serialize(s));
  stale.modifiers.aiTrend = 0.085;
  stale.modifiers.wageGrowth = -0.0014;
  stale.modifiers.property = 0.08;
  E.advanceMonth(s);
  E.advanceMonth(stale);
  assert.equal(E.serialize(stale), E.serialize(s));
});
