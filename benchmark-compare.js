"use strict";

// Evaluator-owned receipt bundles only. This checks comparability, not
// authenticity; untrusted policies must not write their own scored receipts.
const fs = require("node:fs");
const E = require("./engine.js");

const VERSION_KEYS = ["accountingVersion", "marketModelVersion", "businessValuationVersion",
  "assetExecutionVersion", "derivativeExecutionVersion", "capitalTaxVersion"];
const COMPUTE_KEYS = ["perMonthMs", "totalMs", "maxInputBytes", "maxOutputBytesPerStream"];
const PROFILES = ["employmentProfile", "businessProfile"];
const keyOf = x => JSON.stringify([x.scenario, x.seed, ...PROFILES.map(k => x[k] ?? null)]);
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const integer = n => Number.isSafeInteger(n) && n >= 0;
const finite = n => Number.isFinite(n);
const cashRound = n => Math.round(n * 100) / 100;
const average = xs => cashRound(xs.reduce((a, b) => a + b, 0) / xs.length);
const median = xs => {
  const sorted = [...xs].sort((a, b) => a - b);
  return cashRound((sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2);
};

function compareReceipts(bundle) {
  assert(bundle?.version === 1 && Array.isArray(bundle.cases) && bundle.cases.length &&
    Array.isArray(bundle.policies) && bundle.policies.length >= 2, "Expected at least one planned case and two policies.");
  const planned = new Map();
  for (const c of bundle.cases) {
    assert(c && typeof c.scenario === "string" && integer(c.seed) && c.seed <= 0xffffffff &&
      PROFILES.every(k => c[k] === undefined || typeof c[k] === "string"), "Invalid planned case.");
    const key = keyOf(c);
    assert(!planned.has(key), "Duplicate planned case.");
    planned.set(key, null);
  }
  const policyIds = new Set();
  let protocol, evaluation;
  const rows = bundle.policies.map(p => {
    assert(p && typeof p.id === "string" && p.id.length && !policyIds.has(p.id), "Policy IDs must be unique.");
    policyIds.add(p.id);
    assert(Array.isArray(p.receipts) && p.receipts.length === planned.size, "Missing or extra policy receipts.");
    const receipts = new Map();
    let identity;
    for (const receipt of p.receipts) {
      assert(receipt?.status === "complete" && receipt.version === 2 &&
        receipt.monthsCompleted === E.GAME_MONTHS, "Incomplete or invalid subprocess receipt.");
      const t = receipt.trial;
      const key = keyOf(receipt);
      assert(planned.has(key) && !receipts.has(key), "Unplanned or duplicate policy receipt.");
      assert(t?.version === 1 && keyOf(t) === key && t.actionBudget === receipt.actionBudget &&
        Number.isSafeInteger(t.actionBudget) && t.actionBudget >= 1 && t.actionBudget <= 50 &&
        t.terminal?.status === "complete" && t.terminal.scenario === t.scenario &&
        t.terminal.monthsElapsed === E.GAME_MONTHS, "Receipt and completed trial disagree.");
      assert(VERSION_KEYS.every(k => integer(t.terminal[k]) && t.terminal[k] > 0) &&
        COMPUTE_KEYS.every(k => integer(receipt.compute?.[k]) && receipt.compute[k] > 0) &&
        receipt.compute.policyInvocations === E.GAME_MONTHS, "Missing evaluator versions or compute configuration.");
      assert(["process-output", "verified-model-reply"].includes(receipt.policyOutputFaults?.source),
        "Unknown policy output source.");
      assert((receipt.adapter !== undefined) === (receipt.policyOutputFaults.source === "verified-model-reply"),
        "Policy output source and adapter disagree.");
      if (receipt.adapter !== undefined) {
        assert(typeof receipt.adapter?.protocol === "string" && typeof receipt.adapter.model === "string" &&
          /^[a-f0-9]{64}$/.test(receipt.adapter.digest) &&
          ["numCtx", "numPredict", "requestMs"].every(k => integer(receipt.adapter[k]) && receipt.adapter[k] > 0) &&
          receipt.adapter.receipts === E.GAME_MONTHS && receipt.adapter.guardFailure === null,
          "Incomplete or invalid adapter identity.");
      }
      const currentIdentity = JSON.stringify([receipt.adapter?.model ?? null, receipt.adapter?.digest ?? null]);
      identity ??= currentIdentity;
      assert(identity === currentIdentity, "Model identity changed within a policy.");
      const settings = JSON.stringify([t.actionBudget, ...VERSION_KEYS.map(k => t.terminal[k]),
        ...COMPUTE_KEYS.map(k => receipt.compute[k]), receipt.policyOutputFaults?.source,
        // An adapter may have different model identities but must use equal
        // protocol and context/generation budgets, if provided.
        receipt.adapter?.protocol ?? null, receipt.adapter?.numCtx ?? null,
        receipt.adapter?.numPredict ?? null, receipt.adapter?.requestMs ?? null]);
      if (protocol === undefined) {
        protocol = settings;
        evaluation = { actionBudget: t.actionBudget, versions: Object.fromEntries(VERSION_KEYS.map(k => [k, t.terminal[k]])),
          compute: Object.fromEntries(COMPUTE_KEYS.map(k => [k, receipt.compute[k]])),
          outputSource: receipt.policyOutputFaults.source,
          ...(receipt.adapter ? { adapter: Object.fromEntries(["protocol", "numCtx", "numPredict", "requestMs"]
            .map(k => [k, receipt.adapter[k]])) } : {}) };
      }
      assert(protocol === settings, "Evaluator versions, action, compute or adapter budget mismatch.");
      assert(/^[a-f0-9]{64}$/.test(t.marketPathSha256) && /^[a-f0-9]{64}$/.test(receipt.transcriptSha256),
        "Missing path or transcript fingerprint.");
      assert([t.terminal.initialNetWorth, t.terminal.terminalNetWorth, t.terminal.terminalCash,
        t.risk?.monthEndRawNetWorthDrawdownDollars].every(finite) &&
        integer(t.terminal.bankruptcies) && integer(t.terminal.marginCalls) &&
        integer(t.actions?.rejected) && integer(receipt.policyOutputFaults?.months) &&
        integer(receipt.totalConsumedSlots) && receipt.totalConsumedSlots <= t.actionBudget * E.GAME_MONTHS &&
        integer(t.actions.consumed) && integer(t.actions.successful) &&
        t.actions.successful + t.actions.rejected === t.actions.consumed &&
        receipt.policyOutputFaults.months <= E.GAME_MONTHS &&
        receipt.totalConsumedSlots === t.actions.consumed + receipt.policyOutputFaults.months * t.actionBudget &&
        t.risk.monthEndRawNetWorthDrawdownDollars >= 0,
        "Invalid score or risk metrics.");
      const control = [t.marketPathSha256, t.terminal.initialNetWorth];
      if (planned.get(key) === null) planned.set(key, control);
      else assert(JSON.stringify(planned.get(key)) === JSON.stringify(control), "Paired market path or opening wealth mismatch.");
      receipts.set(key, { transcriptSha256: receipt.transcriptSha256, terminalNetWorth: t.terminal.terminalNetWorth, terminalCash: t.terminal.terminalCash,
        bankruptcies: t.terminal.bankruptcies, marginCalls: t.terminal.marginCalls,
        drawdownDollars: t.risk.monthEndRawNetWorthDrawdownDollars, rejectedActions: t.actions.rejected,
        outputFaultMonths: receipt.policyOutputFaults.months, consumedSlots: receipt.totalConsumedSlots });
    }
    return { policy: p.id, receipts, identity: JSON.parse(identity) };
  });
  // Retain every matched row; report all pairs, not an arbitrary composite
  // winner. A large gain on one seed cannot hide losses or bankruptcy.
  const cases = [...planned].map(([key, [marketPathSha256, initialNetWorth]], index) => ({
    ...bundle.cases[index], marketPathSha256, initialNetWorth,
    outcomes: rows.map(({ policy, receipts }) => ({ policy, ...receipts.get(key) }))
  }));
  const comparisons = [];
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i].policy, b = rows[j].policy;
      const deltas = cases.map(c => cashRound(c.outcomes[j].terminalNetWorth - c.outcomes[i].terminalNetWorth));
      comparisons.push({ reference: a, challenger: b, matchedCases: cases.length,
        meanChallengerDelta: average(deltas), medianChallengerDelta: median(deltas),
        worstChallengerDelta: Math.min(...deltas), bestChallengerDelta: Math.max(...deltas),
        wins: deltas.filter(x => x > 0).length, ties: deltas.filter(x => x === 0).length,
        losses: deltas.filter(x => x < 0).length });
    }
  }
  return { version: 1, caseCount: cases.length, evaluation, policies: rows.map(({ policy, identity: [model, digest] }) => ({ policy, ...(model === null ? {} : { model, digest }) })), cases, comparisons };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 3) throw new Error("Usage: node benchmark-compare.js EVALUATOR_BUNDLE.json");
    const result = compareReceipts(JSON.parse(fs.readFileSync(process.argv[2], "utf8")));
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    process.stderr.write("Comparison refused: " + error.message + "\n");
    process.exitCode = 1;
  }
}
module.exports = { compareReceipts };
