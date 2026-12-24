"use strict";

// Trusted Node runner only. Give policies JSON observations, not engine state.
// This interface is not a sandbox for executing arbitrary untrusted code.
const E = require("./engine.js");
const Data = require("./data.js");

const schemas = Object.freeze({
  advanceMonth: [],
  buyAsset: ["id", "money"],
  sellAsset: ["id", "sell"],
  buyBusiness: ["id"],
  upgradeBusiness: ["id"],
  sellBusiness: ["id"],
  setReinvestment: ["id", "rate"],
  buyProperty: ["id"],
  sellProperty: ["id"],
  takeLoan: ["money"],
  repayLoan: ["id", "money"],
  borrowMargin: ["money"],
  repayMargin: ["money"],
  openOption: ["id", "option", "money"],
  openFuture: ["id", "future", "money"],
  closeDerivative: ["id"],
  takeDeal: ["id"],
  resolveEventChoice: ["id"],
  dismissEvent: [],
  dismissOutcome: [],
  fileBankruptcy: []
});

function valid(kind, value) {
  if (kind === "id") return typeof value === "string" && value.length > 0 && value.length <= 128;
  if (kind === "rate") return Number.isFinite(value) && value >= 0 && value <= 0.5;
  if (kind === "sell" && value === "all") return true;
  if (kind === "money" || kind === "sell") return Number.isFinite(value) && value > 0;
  if (kind === "option") return value === "call" || value === "put";
  if (kind === "future") return value === "long" || value === "short";
  return false;
}

function parseAction(input) {
  if (typeof input !== "string" || input.length > 4096) return null;
  let action;
  try { action = JSON.parse(input); } catch { return null; }
  if (!action || typeof action !== "object" || Array.isArray(action) ||
      Object.keys(action).length !== 2 || !Object.hasOwn(action, "name") ||
      !Object.hasOwn(action, "args") || typeof action.name !== "string" ||
      !Object.hasOwn(schemas, action.name) || !Array.isArray(action.args)) return null;
  const schema = schemas[action.name];
  if (action.args.length !== schema.length || !schema.every((kind, i) => valid(kind, action.args[i]))) return null;
  return action;
}

function cents(value) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function createBenchmarkSession(scenarioId, seed) {
  const state = E.createBenchmarkGame(scenarioId, seed);
  const initialNetWorth = E.netWorth(state);

  function observe() {
    // Allowlist, not a state spread with a seed blacklist.
    const {
      scenario, monthsElapsed, finished, bankruptcies, cash, salary, livingExpenses,
      consumerDebt, consumerDebtRate, marginLoan, portfolio, prices, priceHistory,
      businesses, properties, loans, derivatives, opportunities, shockShield, metrics,
      modifiers, knowledge, reputation, resilience, taxes, pendingEvent, pendingOutcome,
      log, stats, netWorthHistory, cashHistory
    } = state;
    return JSON.stringify({
      scenario, monthsElapsed, finished, date: E.currentDate(state), bankruptcies,
      cash, salary, livingExpenses, consumerDebt, consumerDebtRate, marginLoan,
      portfolio, prices, priceHistory, businesses, properties, loans, derivatives,
      opportunities, shockShield, metrics, modifiers, knowledge, reputation, resilience,
      taxes, pendingEvent, pendingOutcome, recentLog: log.slice(0, 20), stats,
      netWorthHistory, cashHistory, availableDeals: E.availableDeals(state),
      margin: E.marginStatus(state), signals: E.opportunitySignals(state),
      assets: Data.ASSETS.filter(asset => state.year >= (asset.unlockYear || E.START_YEAR)),
      businessTypes: Data.BUSINESSES.filter(spec => state.year >= spec.unlockYear),
      propertyTypes: Data.PROPERTIES.filter(spec => state.year >= (spec.unlockYear || E.START_YEAR)),
      netWorth: E.netWorth(state), gameScore: E.score(state)
    });
  }

  function step(input) {
    if (state.finished) return JSON.stringify({ ok: false, message: "The 20-year scenario is complete." });
    const action = parseAction(input);
    if (!action) return JSON.stringify({ ok: false, message: "Invalid benchmark action." });
    const result = E[action.name](state, ...action.args);
    // Events or other engine objects are never returned as mutable references.
    return JSON.stringify(result
      ? { ok: result.ok, message: result.message }
      : { ok: true, message: "Dismissed." });
  }

  function result() {
    if (!state.finished) return JSON.stringify({ status: "incomplete", monthsElapsed: state.monthsElapsed });

    // Apply the ordinary voluntary derivative settlement rules to a copy.
    // This credits current option value and remaining future margin, with
    // corresponding realized gains/losses, but never advances time or draws
    // an additional private-project outcome.
    const terminal = E.deepClone(state);
    for (const position of state.derivatives) E.closeDerivative(terminal, position.id);

    const unsettledTaxes = Object.values(terminal.taxes)
      .filter(ledger => !ledger.settled)
      .map(ledger => ({
        year: ledger.year,
        balance: ledger.balance ?? cents(E.calculateTax(ledger).total - ledger.withheld - ledger.estimatedPaid)
      }));
    const accruedTaxBalance = cents(unsettledTaxes.reduce((sum, tax) => sum + tax.balance, 0));

    return JSON.stringify({
      status: "complete",
      accountingVersion: 1,
      marketModelVersion: 2,
      businessValuationVersion: 1,
      assetExecutionVersion: 1,
      scenario: state.scenario,
      monthsElapsed: state.monthsElapsed,
      initialNetWorth,
      rawNetWorth: E.netWorth(state),
      derivativeCloseoutProceeds: cents(terminal.cash - state.cash),
      unsettledTaxes,
      accruedTaxBalance,
      terminalNetWorth: cents(E.netWorth(terminal) - accruedTaxBalance),
      terminalCash: cents(terminal.cash - accruedTaxBalance),
      // Projects have no early sale method in the simulation. Report the
      // money committed, but credit no hypothetical future payout.
      unresolvedProjects: {
        count: state.opportunities.length,
        committedCapital: cents(state.opportunities.reduce((sum, project) => sum + project.stake, 0)),
        creditedValue: 0
      },
      bankruptcies: state.bankruptcies,
      marginCalls: state.stats.marginCalls
    });
  }

  return Object.freeze({ observe, step, result });
}

const policyActionNames = Object.freeze(Object.keys(schemas).filter(name => name !== "advanceMonth"));
module.exports = { createBenchmarkSession, parseAction, policyActionNames };
