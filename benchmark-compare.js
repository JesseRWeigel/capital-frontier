"use strict";

// Evaluator-owned receipt bundles only. This checks comparability, not
// authenticity; untrusted policies must not write their own scored receipts.
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const E = require("./engine.js");
const { MARKET_MODEL_VERSION } = require("./benchmark.js");
const { replayMarketPath } = require("./benchmark-market-path.js");
const { validTimeLimits, validStreamLimits } = require("./benchmark-subprocess.js");

const VERSION_KEYS = ["accountingVersion", "marketModelVersion", "businessValuationVersion",
  "assetExecutionVersion", "derivativeExecutionVersion", "capitalTaxVersion"];
const COMPUTE_KEYS = ["perMonthMs", "totalMs", "maxInputBytes", "maxOutputBytesPerStream"];
const PROFILES = ["employmentProfile", "businessProfile"];
const keyOf = x => JSON.stringify([x.scenario, x.seed, ...PROFILES.map(k => x[k] ?? null)]);
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const integer = n => Number.isSafeInteger(n) && n >= 0;
const finite = n => Number.isFinite(n);
const fingerprint = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const nonblank = value => typeof value === "string" && value.trim().length > 0;
const cashRound = n => Math.round(n * 100) / 100;
const average = xs => cashRound(xs.reduce((a, b) => a + b, 0) / xs.length);
const median = xs => {
  const sorted = [...xs].sort((a, b) => a - b);
  return cashRound((sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2);
};

// All terminal accounting fields are emitted independently rounded to cents.
function moneyCents(value) {
  assert(finite(value), "Invalid terminal accounting amount.");
  const scaled = Math.round(value * 100);
  assert(Number.isSafeInteger(scaled) &&
    cashRound(value) === value, "Invalid terminal accounting amount.");
  return BigInt(scaled);
}

function validateTerminalAccounting(t) {
  const raw = moneyCents(t.rawNetWorth);
  const closeout = moneyCents(t.derivativeCloseoutProceeds);
  const accrued = moneyCents(t.accruedTaxBalance);
  const net = moneyCents(t.terminalNetWorth);
  moneyCents(t.terminalCash);
  const projects = t.unresolvedProjects;
  assert(integer(projects?.count) && projects.count <= E.MAX_ACTIVE_PROJECTS &&
    finite(projects.committedCapital) && projects.committedCapital >= 0 &&
    Number.isSafeInteger(Math.round(projects.committedCapital * 100)) &&
    cashRound(projects.committedCapital) === projects.committedCapital &&
    (projects.count === 0) === (projects.committedCapital === 0) &&
    projects.creditedValue === 0, "Invalid unresolved project accounting.");
  assert(Array.isArray(t.unsettledTaxes), "Invalid terminal accounting tax ledger.");
  const years = new Set();
  let total = 0n;
  for (const row of t.unsettledTaxes) {
    assert(integer(row?.year) && row.year >= E.START_YEAR &&
      row.year <= E.START_YEAR + E.GAME_MONTHS / 12 && !years.has(row.year),
      "Invalid terminal accounting tax year.");
    years.add(row.year);
    total += moneyCents(row.balance);
  }
  assert(total === accrued, "Invalid terminal accounting accrued tax total.");
  // The net worth before and after settlement and the cash closeout are
  // separately rounded, and may differ by a cent when reconciled.
  const difference = net - (raw + closeout - accrued);
  assert(difference >= -1n && difference <= 1n, "Invalid terminal accounting net worth.");
}

// Canonical fields match the same evaluation controls checked across receipts.
function evaluationKey(e) {
  const positive = n => integer(n) && n > 0;
  assert(e && positive(e.actionBudget) && e.actionBudget <= 50 &&
    VERSION_KEYS.every(k => positive(e.versions?.[k])) &&
    COMPUTE_KEYS.every(k => positive(e.compute?.[k])) &&
    validTimeLimits(e.compute.perMonthMs, e.compute.totalMs) &&
    validStreamLimits(e.compute.maxInputBytes, e.compute.maxOutputBytesPerStream) &&
    ["process-output", "verified-model-reply"].includes(e.outputSource) &&
    ((e.adapter !== undefined) === (e.outputSource === "verified-model-reply")) &&
    (e.adapter === undefined || (nonblank(e.adapter?.protocol) && ["numCtx", "numPredict", "requestMs"].every(k => positive(e.adapter[k])))),
    "Invalid planned evaluator settings.");
  return [e.actionBudget, ...VERSION_KEYS.map(k => e.versions[k]), ...COMPUTE_KEYS.map(k => e.compute[k]),
    e.outputSource, e.adapter?.protocol ?? null, e.adapter?.numCtx ?? null, e.adapter?.numPredict ?? null,
    e.adapter?.requestMs ?? null];
}

function campaignPlan(bundle) {
  assert(bundle?.version === 1 && Array.isArray(bundle.cases) && bundle.cases.length &&
    Array.isArray(bundle.policies) && bundle.policies.length >= 2, "Expected at least one planned case and two policies.");
  const planned = new Map();
  for (const c of bundle.cases) {
    assert(c && typeof c.scenario === "string" && integer(c.seed) && c.seed <= 0xffffffff &&
      PROFILES.every(k => c[k] === undefined || typeof c[k] === "string"), "Invalid planned case.");
    // Do not commit a campaign containing cases the current evaluator cannot run.
    E.validateBenchmarkCase(c.scenario, c.seed, c.employmentProfile, c.businessProfile);
    const key = keyOf(c);
    assert(!planned.has(key), "Duplicate planned case.");
    planned.set(key, null);
  }
  const policyIds = new Set();
  const modelIdentities = new Map();
  for (const p of bundle.policies) {
    assert(p && typeof p.id === "string" && p.id.length && !policyIds.has(p.id), "Policy IDs must be unique.");
    policyIds.add(p.id);
    if (Object.hasOwn(p, "modelIdentity")) {
      const m = p.modelIdentity;
      assert(nonblank(m?.model) && fingerprint(m.digest), "Invalid planned model identity.");
      modelIdentities.set(p.id, [m.model, m.digest]);
    }
  }
  // The commitment is order-independent; sort UTF-16 strings rather than
  // using locale-sensitive comparison. Optional preselected evaluator settings
  // extend the commitment without changing existing case-only fingerprints.
  const expectedEvaluation = bundle.evaluation === undefined ? undefined : evaluationKey(bundle.evaluation);
  if (modelIdentities.size) {
    assert(modelIdentities.size === policyIds.size, "Planned model identities must cover every policy.");
    assert(bundle.evaluation?.outputSource === "verified-model-reply", "Planned model identities require verified-model-reply evaluator settings.");
  }
  const digest = createHash("sha256").update(JSON.stringify([
    modelIdentities.size ? "capital-frontier-campaign-v3" : expectedEvaluation === undefined ? "capital-frontier-campaign-v1" : "capital-frontier-campaign-v2",
    [...planned.keys()].sort(), [...policyIds].sort(), ...(expectedEvaluation === undefined ? [] : [expectedEvaluation]),
    ...(modelIdentities.size ? [[...policyIds].sort().map(id => [id, ...modelIdentities.get(id)])] : [])
  ])).digest("hex");
  return { planned, digest, expectedEvaluation, modelIdentities };
}

function campaignSha256(bundle) {
  return campaignPlan(bundle).digest;
}

function compareReceipts(bundle, expectedCampaignSha256) {
  const { planned, digest, expectedEvaluation, modelIdentities } = campaignPlan(bundle);
  if (expectedCampaignSha256 !== undefined) {
    assert(fingerprint(expectedCampaignSha256),
      "Invalid expected campaign fingerprint.");
    assert(expectedCampaignSha256 === digest, "Campaign fingerprint mismatch.");
  }
  let protocol, evaluation;
  const replayedCases = new Map();
  const rows = bundle.policies.map(p => {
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
        assert(nonblank(receipt.adapter?.protocol) && nonblank(receipt.adapter.model) &&
          fingerprint(receipt.adapter.digest) &&
          ["numCtx", "numPredict", "requestMs"].every(k => integer(receipt.adapter[k]) && receipt.adapter[k] > 0) &&
          receipt.adapter.receipts === E.GAME_MONTHS && receipt.adapter.guardFailure === null,
          "Incomplete or invalid adapter identity.");
      }
      const currentIdentity = JSON.stringify([receipt.adapter?.model ?? null, receipt.adapter?.digest ?? null]);
      if (modelIdentities.has(p.id))
        assert(currentIdentity === JSON.stringify(modelIdentities.get(p.id)), "Planned model identity mismatch.");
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
      assert(validTimeLimits(receipt.compute.perMonthMs, receipt.compute.totalMs) &&
        integer(receipt.compute.elapsedMs) && receipt.compute.elapsedMs > 0 &&
        receipt.compute.elapsedMs <= receipt.compute.totalMs,
        "Invalid completed compute elapsed time.");
      assert(validStreamLimits(receipt.compute.maxInputBytes, receipt.compute.maxOutputBytesPerStream),
        "Invalid completed compute stream limits.");
      if (expectedEvaluation !== undefined)
        assert(settings === JSON.stringify(expectedEvaluation), "Planned evaluator settings mismatch.");
      assert(fingerprint(t.marketPathSha256) && fingerprint(receipt.transcriptSha256),
        "Missing path or transcript fingerprint.");
      assert([t.terminal.initialNetWorth, t.terminal.terminalNetWorth, t.terminal.terminalCash,
        t.risk?.monthEndRawNetWorthDrawdownDollars].every(finite) &&
        integer(t.terminal.bankruptcies) && integer(t.terminal.marginCalls) &&
        integer(t.actions?.rejected) && integer(receipt.policyOutputFaults?.months) &&
        integer(receipt.totalConsumedSlots) && receipt.totalConsumedSlots <= t.actionBudget * E.GAME_MONTHS &&
        integer(t.actions.consumed) && integer(t.actions.successful) &&
        t.actions.attempted === t.actions.consumed && t.actions.overBudget === 0 &&
        integer(receipt.policyOutputFaults.json) && integer(receipt.policyOutputFaults.envelope) &&
        receipt.policyOutputFaults.json + receipt.policyOutputFaults.envelope === receipt.policyOutputFaults.months &&
        receipt.policyOutputFaults.forfeitedSlots === receipt.policyOutputFaults.months * t.actionBudget &&
        t.actions.successful + t.actions.rejected === t.actions.consumed &&
        receipt.policyOutputFaults.months <= E.GAME_MONTHS &&
        receipt.totalConsumedSlots === t.actions.consumed + receipt.policyOutputFaults.forfeitedSlots &&
        t.risk.monthEndRawNetWorthDrawdownDollars >= 0,
        "Invalid score or risk metrics.");
      const rawRisk = {
        drawdownDollars: t.risk.monthEndRawNetWorthDrawdownDollars,
        drawdownFraction: t.risk.monthEndRawNetWorthDrawdownFraction,
        nonpositiveMonths: t.risk.nonpositiveRawNetWorthMonths
      };
      assert(finite(rawRisk.drawdownFraction) && rawRisk.drawdownFraction >= 0 &&
        integer(rawRisk.nonpositiveMonths) && rawRisk.nonpositiveMonths <= E.GAME_MONTHS,
        "Invalid raw risk diagnostics.");
      validateTerminalAccounting(t.terminal);
      // Market hashes are deliberately equal across stress treatments. A
      // receipt's terminal diagnostics must independently name the treatment
      // it actually reports, including absence of diagnostics for no profile.
      for (const [selector, diagnostic, label] of [
        ["employmentProfile", "employmentStress", "employment stress"],
        ["businessProfile", "businessStress", "business stress"]
      ]) {
        const selected = t[selector];
        assert(selected === receipt[selector] && (selected === undefined ?
          !Object.hasOwn(t.terminal, diagnostic) :
          typeof selected === "string" && t.terminal[diagnostic]?.profile === selected),
          `Receipt disagrees with declared ${label} profile.`);
      }
      if (t.terminal.marketModelVersion === MARKET_MODEL_VERSION) {
        // Pairwise equality alone misses uniformly mislabeled receipts. The
        // current model's exogenous path can be replayed once per case even
        // when the original policy is unavailable. Historical versions retain
        // paired-only checks because their engine is not available here.
        if (!replayedCases.has(key)) replayedCases.set(key, replayMarketPath(t));
        const expected = replayedCases.get(key);
        assert(t.marketPathSha256 === expected.marketPathSha256, "Receipt disagrees with replayed market path.");
        assert(t.endingVtiPrice === expected.endingVtiPrice, "Receipt disagrees with replayed ending quote.");
        assert(t.terminal.initialNetWorth === expected.initialNetWorth, "Receipt disagrees with replayed opening wealth.");
        if (expected.employment) {
          assert(Object.keys(expected.employment).every(k => t.terminal.employmentStress[k] === expected.employment[k]),
            "Receipt disagrees with replayed employment stress wages or month counts.");
        }
      }
      const control = [t.marketPathSha256, t.terminal.initialNetWorth];
      if (planned.get(key) === null) planned.set(key, control);
      else assert(JSON.stringify(planned.get(key)) === JSON.stringify(control), "Paired market path or opening wealth mismatch.");
      const markedFields = ["monthEndDerivativeMarkedNetWorthDrawdownDollars",
        "monthEndDerivativeMarkedNetWorthDrawdownFraction", "nonpositiveDerivativeMarkedNetWorthMonths"];
      const marked = markedFields.map(k => t.risk[k]);
      const hasMarked = markedFields.some(k => Object.hasOwn(t.risk, k));
      if (hasMarked) assert(marked.slice(0, 2).every(value => finite(value) && value >= 0) &&
        integer(marked[2]) && marked[2] <= E.GAME_MONTHS, "Invalid derivative-marked risk diagnostics.");
      receipts.set(key, { transcriptSha256: receipt.transcriptSha256, terminalNetWorth: t.terminal.terminalNetWorth, terminalCash: t.terminal.terminalCash,
        ...(hasMarked ? { derivativeMarkedRisk: { drawdownDollars: marked[0], drawdownFraction: marked[1], nonpositiveMonths: marked[2] } } : {}),
        unresolvedProjects: { count: t.terminal.unresolvedProjects.count,
          committedCapital: t.terminal.unresolvedProjects.committedCapital, creditedValue: 0 },
        bankruptcies: t.terminal.bankruptcies, marginCalls: t.terminal.marginCalls,
        drawdownDollars: rawRisk.drawdownDollars, rawRisk, rejectedActions: t.actions.rejected,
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
  return { version: 1, campaignSha256: digest, caseCount: cases.length, evaluation,
    marketPathVerification: evaluation.versions.marketModelVersion === MARKET_MODEL_VERSION ? "replayed-current-model" : "paired-only",
    policies: rows.map(({ policy, identity: [model, digest] }) => ({ policy, ...(model === null ? {} : { model, digest }) })), cases, comparisons };
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    const usage = "Usage: node benchmark-compare.js EVALUATOR_BUNDLE.json [--expect-campaign SHA256] | --campaign-sha256 PLAN.json";
    if (args.length === 2 && args[0] === "--campaign-sha256") {
      process.stdout.write(campaignSha256(JSON.parse(fs.readFileSync(args[1], "utf8"))) + "\n");
    } else {
      if (!(args.length === 1 || (args.length === 3 && args[1] === "--expect-campaign"))) throw new Error(usage);
      const result = compareReceipts(JSON.parse(fs.readFileSync(args[0], "utf8")), args[2]);
      process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    }
  } catch (error) {
    process.stderr.write("Comparison refused: " + error.message + "\n");
    process.exitCode = 1;
  }
}
module.exports = { compareReceipts, campaignSha256 };
