"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { compareReceipts } = require("../benchmark-compare.js");
const { runTrial, cashOnly, monthlyBroadMarket } = require("../benchmark-runner.js");

const cases = [{ scenario: "bootstrap", seed: 307 },
  { scenario: "leveraged", seed: 809, employmentProfile: "employment-gap-6-v1" }];
// Build deterministic completed trial fixtures with the real scorer. The
// separate CLI integration uses actual subprocess receipts.
const envelope = trial => ({
  version: 2, status: "complete", scenario: trial.scenario, seed: trial.seed,
  employmentProfile: trial.employmentProfile, businessProfile: trial.businessProfile,
  actionBudget: trial.actionBudget, monthsCompleted: 240,
  compute: { perMonthMs: 5000, totalMs: 120000, maxInputBytes: 1048576,
    maxOutputBytesPerStream: 262144, policyInvocations: 240, elapsedMs: 10000 },
  transcriptSha256: "a".repeat(64), policyOutputFaults: { source: "process-output", months: 0, json: 0, envelope: 0, forfeitedSlots: 0 },
  totalConsumedSlots: trial.actions.consumed, trial
});
const fixture = {
  version: 1, cases, policies: [
    { id: "cash", receipts: cases.map(c => envelope(runTrial({ ...c, policy: cashOnly }))) },
    { id: "market", receipts: cases.map(c => envelope(runTrial({ ...c, policy: monthlyBroadMarket }))).reverse() }
  ]
};

test("pairs by case instead of receipt order and retains risks and signed deltas", () => {
  const result = compareReceipts(fixture);
  assert.equal(result.caseCount, 2);
  assert.deepEqual(result, compareReceipts(fixture));
  for (const c of result.cases) {
    assert.equal(c.outcomes.length, 2);
    assert.equal(c.outcomes[0].consumedSlots, 0);
    assert.ok(c.outcomes[1].consumedSlots > 0);
  }
  const deltas = result.cases.map(c => c.outcomes[1].terminalNetWorth - c.outcomes[0].terminalNetWorth);
  const p = result.comparisons[0];
  assert.equal(p.wins + p.ties + p.losses, 2);
  assert.equal(p.worstChallengerDelta, Math.round(Math.min(...deltas) * 100) / 100);
  assert.equal(p.meanChallengerDelta, Math.round((deltas[0] + deltas[1]) * 50) / 100);
});

test("refuses missing, incomplete, duplicate and unplanned runs", () => {
  const mutations = [
    [b => b.policies[0].receipts.pop(), /Missing or extra/],
    [b => b.policies[0].receipts[0].status = "invalid", /Incomplete/],
    [b => b.policies[0].receipts[0].monthsCompleted = 239, /Incomplete/],
    [b => b.policies[0].receipts[1] = b.policies[0].receipts[0], /duplicate policy receipt/],
    [b => b.policies[0].receipts[0].seed = 99, /Unplanned/],
    [b => b.policies[0].receipts[0].trial.seed = 99, /disagree/],
    [b => b.cases[1] = b.cases[0], /Duplicate planned/]
  ];
  for (const [mutate, message] of mutations) {
    const b = structuredClone(fixture); mutate(b); assert.throws(() => compareReceipts(b), message);
  }
});

test("refuses market-path, opening wealth, versions, budget and corrupt score mismatches", () => {
  const mutations = [
    [r => r.trial.marketPathSha256 = "0".repeat(64), /market path/],
    [r => r.trial.terminal.initialNetWorth += 1, /opening wealth/],
    [r => r.trial.terminal.capitalTaxVersion++, /budget mismatch/],
    [r => r.compute.perMonthMs++, /budget mismatch/],
    [r => { r.actionBudget++; r.trial.actionBudget++; }, /budget mismatch/],
    [r => r.policyOutputFaults.source = "verified-model-reply", /source and adapter disagree/],
    [r => r.trial.terminal.terminalNetWorth = Infinity, /Invalid score/],
    [r => r.trial.terminal.terminalCash = null, /Invalid score/]
  ];
  for (const [mutate, message] of mutations) {
    const b = structuredClone(fixture); mutate(b.policies[1].receipts[0]); assert.throws(() => compareReceipts(b), message);
  }
});

test("rejects mixed model digests within a labeled policy and unequal adapter settings", () => {
  const b = structuredClone(fixture);
  for (const p of b.policies) for (const r of p.receipts) {
    r.policyOutputFaults.source = "verified-model-reply";
    r.adapter = { protocol: "ollama-local-v3", model: p.id, digest: (p.id === "cash" ? "a" : "b").repeat(64),
      guardFailure: null, numCtx: 8192, numPredict: 512, requestMs: 45000, receipts: 240 };
  }
  assert.equal(compareReceipts(b).caseCount, 2);
  const changed = structuredClone(b);
  changed.policies[0].receipts[1].adapter.digest = "c".repeat(64);
  assert.throws(() => compareReceipts(changed), /Model identity changed/);
  const changedProtocol = structuredClone(b);
  changedProtocol.policies[1].receipts[0].adapter.protocol = "ollama-local-v4";
  assert.throws(() => compareReceipts(changedProtocol), /budget mismatch/);
  b.policies[1].receipts[0].adapter.numPredict++;
  assert.throws(() => compareReceipts(b), /budget mismatch/);
});

test("rejects unreconciled output fault slots", () => {
  const b = structuredClone(fixture);
  b.policies[0].receipts[0].policyOutputFaults.months = 1;
  assert.throws(() => compareReceipts(b), /Invalid score/);
  b.policies[0].receipts[0].totalConsumedSlots = 4;
  b.policies[0].receipts[0].policyOutputFaults.json = 1;
  b.policies[0].receipts[0].policyOutputFaults.forfeitedSlots = 4;
  assert.equal(compareReceipts(b).cases[0].outcomes[0].outputFaultMonths, 1);
});

test("a precommitted campaign fingerprint detects selective case removal and policy relabeling", () => {
  const { campaignSha256 } = require("../benchmark-compare.js");
  const digest = campaignSha256(fixture);
  assert.match(digest, /^[a-f0-9]{64}$/);
  const reorder = structuredClone(fixture);
  reorder.cases.reverse();
  reorder.policies.reverse();
  assert.equal(campaignSha256(reorder), digest);
  assert.equal(compareReceipts(reorder, digest).campaignSha256, digest);

  const subset = structuredClone(fixture);
  subset.cases.pop();
  for (const p of subset.policies) p.receipts = p.receipts.filter(r => r.seed === 307);
  assert.equal(compareReceipts(subset).caseCount, 1);
  assert.throws(() => compareReceipts(subset, digest), /Campaign fingerprint mismatch/);
  const relabeled = structuredClone(fixture);
  relabeled.policies[0].id = "different";
  assert.throws(() => compareReceipts(relabeled, digest), /Campaign fingerprint mismatch/);
  assert.throws(() => compareReceipts(fixture, "bad"), /Invalid expected campaign fingerprint/);
  assert.throws(() => campaignSha256({ ...fixture, cases: [...cases, cases[0]] }), /Duplicate planned case/);
});

test("an evaluator commitment also pins equal budgets and scorer versions across the entire campaign", () => {
  const { campaignSha256 } = require("../benchmark-compare.js");
  const evaluation = compareReceipts(fixture).evaluation;
  const planned = { ...structuredClone(fixture), evaluation };
  const digest = campaignSha256(planned);
  assert.notEqual(digest, campaignSha256(fixture));
  assert.equal(compareReceipts(planned, digest).campaignSha256, digest);

  // Changing every receipt keeps the comparison internally matched, but no
  // longer satisfies the independently selected evaluator settings.
  const changed = structuredClone(planned);
  for (const p of changed.policies) for (const r of p.receipts) r.compute.perMonthMs++;
  assert.throws(() => compareReceipts(changed, digest), /Planned evaluator settings mismatch/);
  changed.evaluation.compute.perMonthMs++;
  assert.throws(() => compareReceipts(changed, digest), /Campaign fingerprint mismatch/);
  assert.equal(compareReceipts(changed).evaluation.compute.perMonthMs, 5001);

  const reordered = structuredClone(planned);
  reordered.evaluation.compute = Object.fromEntries(Object.entries(evaluation.compute).reverse());
  assert.equal(campaignSha256(reordered), digest);
  const bad = structuredClone(planned);
  delete bad.evaluation.versions.capitalTaxVersion;
  assert.throws(() => campaignSha256(bad), /Invalid planned evaluator settings/);
});

test("assembles a committed plan from separately stored receipts without manual copying", () => {
  const { assembleBundle } = require("../benchmark-bundle.js");
  const { campaignSha256 } = require("../benchmark-compare.js");
  const plan = { version: 1, cases: fixture.cases, policies: fixture.policies.map(p => ({ id: p.id, receipts: [] })),
    evaluation: compareReceipts(fixture).evaluation };
  const expected = campaignSha256(plan);
  const entries = fixture.policies.flatMap(p => p.receipts.map(receipt => ({ policy: p.id, receipt }))).reverse();
  const bundle = assembleBundle(plan, entries, expected);
  assert.deepEqual(compareReceipts(bundle, expected), compareReceipts({ ...fixture, evaluation: plan.evaluation }, expected));
  assert.ok(plan.policies.every(p => p.receipts.length === 0));
  assert.throws(() => assembleBundle(plan, entries.slice(1), expected), /Missing or extra/);
  assert.throws(() => assembleBundle(plan, [...entries, entries[0]], expected), /Missing or extra|duplicate/);
  assert.throws(() => assembleBundle(plan, [{ policy: "unknown", receipt: entries[0].receipt }, ...entries.slice(1)], expected), /Unknown policy/);
  assert.throws(() => assembleBundle(plan, entries, "b".repeat(64)), /Campaign fingerprint mismatch/);
  assert.throws(() => assembleBundle({ ...plan, policies: fixture.policies }, entries, expected), /empty receipts/);
});

test("comparison retains derivative-marked diagnostics without inventing them for historical receipts", () => {
  const b = structuredClone(fixture);
  for (const p of b.policies) for (const r of p.receipts) {
    delete r.trial.risk.monthEndDerivativeMarkedNetWorthDrawdownDollars;
    delete r.trial.risk.monthEndDerivativeMarkedNetWorthDrawdownFraction;
    delete r.trial.risk.nonpositiveDerivativeMarkedNetWorthMonths;
  }
  const risk = b.policies[1].receipts[0].trial.risk;
  Object.assign(risk, {
    monthEndDerivativeMarkedNetWorthDrawdownDollars: 999,
    monthEndDerivativeMarkedNetWorthDrawdownFraction: 0.1,
    nonpositiveDerivativeMarkedNetWorthMonths: 0
  });
  const result = compareReceipts(b);
  const observed = result.cases.flatMap(c => c.outcomes).find(o => o.derivativeMarkedRisk);
  assert.deepEqual(observed.derivativeMarkedRisk, { drawdownDollars: 999, drawdownFraction: 0.1, nonpositiveMonths: 0 });
  assert.equal(result.cases.flatMap(c => c.outcomes).filter(o => o.derivativeMarkedRisk).length, 1);
  delete risk.monthEndDerivativeMarkedNetWorthDrawdownFraction;
  assert.throws(() => compareReceipts(b), /Invalid derivative-marked risk/);
});

test("model campaign commitments reject a uniform replacement under an unchanged policy label", () => {
  const { campaignSha256 } = require("../benchmark-compare.js");
  const { assembleBundle } = require("../benchmark-bundle.js");
  const b = structuredClone(fixture);
  for (const p of b.policies) for (const r of p.receipts) {
    r.policyOutputFaults.source = "verified-model-reply";
    r.adapter = { protocol: "ollama-local-v4", model: p.id + ":local", digest: (p.id === "cash" ? "a" : "b").repeat(64),
      guardFailure: null, numCtx: 8192, numPredict: 512, requestMs: 45000, receipts: 240 };
  }
  b.evaluation = compareReceipts(b).evaluation;
  const legacy = campaignSha256(b);
  const plan = { ...b, policies: b.policies.map(p => ({
    id: p.id, modelIdentity: { model: p.receipts[0].adapter.model, digest: p.receipts[0].adapter.digest }, receipts: []
  })) };
  const committed = campaignSha256(plan);
  assert.notEqual(committed, legacy);
  const entries = b.policies.flatMap(p => p.receipts.map(receipt => ({ policy: p.id, receipt }))).reverse();
  const bundle = assembleBundle(plan, entries, committed);
  assert.deepEqual(bundle.policies.map(p => p.modelIdentity), plan.policies.map(p => p.modelIdentity));
  assert.equal(compareReceipts(bundle, committed).caseCount, 2);
  assert.equal(campaignSha256({ ...plan, policies: [...plan.policies].reverse() }), committed);
  const replacement = structuredClone(bundle);
  for (const r of replacement.policies[0].receipts) r.adapter.digest = "c".repeat(64);
  assert.throws(() => compareReceipts(replacement, committed), /Planned model identity mismatch/);
  replacement.policies[0].modelIdentity.digest = "c".repeat(64);
  assert.throws(() => compareReceipts(replacement, committed), /Campaign fingerprint mismatch/);
  const partial = structuredClone(plan);
  delete partial.policies[0].modelIdentity;
  assert.throws(() => campaignSha256(partial), /model identities/);
  const invalid = structuredClone(plan);
  invalid.policies[0].modelIdentity.digest = "INVALID";
  assert.throws(() => campaignSha256(invalid), /model identity/);
  assert.throws(() => campaignSha256({ ...plan, evaluation: undefined }), /verified-model-reply/);
});

test("real plan, bundle and compare CLIs preserve pinned model identities and reject substitution", () => {
  const fs = require("node:fs");
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "cf-model-plan-"));
  const write = (name, value) => {
    const target = path.join(temp, name);
    fs.writeFileSync(target, JSON.stringify(value));
    return target;
  };
  const cli = (file, ...args) => spawnSync(process.execPath, [path.join(__dirname, "..", file), ...args],
    { encoding: "utf8" });
  try {
    const b = structuredClone(fixture);
    for (const p of b.policies) for (const r of p.receipts) {
      r.policyOutputFaults.source = "verified-model-reply";
      r.adapter = { protocol: "ollama-local-v4", model: p.id + ":local", digest: (p.id === "cash" ? "a" : "b").repeat(64),
        guardFailure: null, numCtx: 8192, numPredict: 512, requestMs: 45000, receipts: 240 };
    }
    const plan = { version: 1, cases, evaluation: compareReceipts(b).evaluation,
      policies: b.policies.map(p => ({ id: p.id, modelIdentity: { model: p.receipts[0].adapter.model,
        digest: p.receipts[0].adapter.digest }, receipts: [] })) };
    const planPath = write("plan.json", plan);
    const fingerprint = cli("benchmark-compare.js", "--campaign-sha256", planPath);
    assert.equal(fingerprint.status, 0, fingerprint.stderr);
    const expected = fingerprint.stdout.trim();
    const entries = b.policies.flatMap(p => p.receipts.map((r, i) =>
      ["--receipt", p.id, write(p.id + i + ".json", r)])).flat();
    const assembled = cli("benchmark-bundle.js", planPath, "--expect-campaign", expected, ...entries);
    assert.equal(assembled.status, 0, assembled.stderr);
    const compared = cli("benchmark-compare.js", write("bundle.json", JSON.parse(assembled.stdout)), "--expect-campaign", expected);
    assert.equal(compared.status, 0, compared.stderr);
    assert.deepEqual(JSON.parse(compared.stdout).policies, plan.policies.map(p => ({ policy: p.id, ...p.modelIdentity })));
    for (const [i, r] of b.policies[1].receipts.entries()) {
      r.adapter.digest = "c".repeat(64);
      write("market" + i + ".json", r);
    }
    const substituted = cli("benchmark-bundle.js", planPath, "--expect-campaign", expected, ...entries);
    assert.equal(substituted.status, 1);
    assert.equal(substituted.stdout, "");
    assert.match(substituted.stderr, /Planned model identity mismatch/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("campaign preflight refuses cases the actual benchmark CLI cannot launch", () => {
  const fs = require("node:fs");
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const { campaignSha256 } = require("../benchmark-compare.js");
  const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "cf-case-preflight-"));
  const plan = { version: 1, cases: [{ scenario: "bootstrap", seed: 42 }],
    policies: [{ id: "cash", receipts: [] }, { id: "market", receipts: [] }] };
  const planPath = path.join(temp, "plan.json");
  const cli = (file, ...args) => spawnSync(process.execPath, [path.join(__dirname, "..", file), ...args], { encoding: "utf8" });
  try {
    for (const [field, value, message] of [
      ["scenario", "not-a-scenario", /Unknown benchmark scenario/],
      ["scenario", "constructor", /Unknown benchmark scenario/],
      ["employmentProfile", "employment-gap-60-v1", /Unknown benchmark employment profile/],
      ["employmentProfile", "__proto__", /Unknown benchmark employment profile/],
      ["businessProfile", "business-demand-stress-v2", /Unknown benchmark business profile/]
    ]) {
      const invalid = structuredClone(plan);
      invalid.cases[0][field] = value;
      fs.writeFileSync(planPath, JSON.stringify(invalid));
      const before = cli("benchmark-compare.js", "--campaign-sha256", planPath);
      const launch = cli("benchmark-subprocess.js", invalid.cases[0].scenario, "42",
        ...(field === "employmentProfile" ? ["--employment-profile", value] : []),
        ...(field === "businessProfile" ? ["--business-profile", value] : []),
        "--", process.execPath, "-e", "throw new Error('policy must not launch')");
      assert.equal(launch.status, 1);
      assert.match(launch.stderr, message);
      assert.equal(before.status, 1, `preflight accepted invalid ${field}=${value}`);
      assert.equal(before.stdout, "");
      assert.match(before.stderr, message);
    }
    const valid = structuredClone(plan);
    valid.cases[0].employmentProfile = "employment-gap-6-v1";
    valid.cases[0].businessProfile = "business-demand-stress-v1";
    fs.writeFileSync(planPath, JSON.stringify(valid));
    const fingerprint = cli("benchmark-compare.js", "--campaign-sha256", planPath);
    assert.equal(fingerprint.status, 0, fingerprint.stderr);
    assert.equal(fingerprint.stdout.trim(), campaignSha256(valid));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("campaign preflight rejects time budgets the subprocess evaluator cannot launch", () => {
  const fs = require("node:fs");
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "cf-time-preflight-"));
  const plan = { version: 1, cases: [{ scenario: "bootstrap", seed: 42 }],
    policies: [{ id: "cash", receipts: [] }, { id: "market", receipts: [] }],
    evaluation: compareReceipts(fixture).evaluation };
  const planPath = path.join(temp, "plan.json");
  const cli = (file, ...args) => spawnSync(process.execPath, [path.join(__dirname, "..", file), ...args], { encoding: "utf8" });
  try {
    for (const [field, flag, value] of [
      ["perMonthMs", "--per-month-ms", 60001],
      ["totalMs", "--total-ms", 3600001]
    ]) {
      const invalid = structuredClone(plan);
      invalid.evaluation.compute[field] = value;
      fs.writeFileSync(planPath, JSON.stringify(invalid));
      const launch = cli("benchmark-subprocess.js", "bootstrap", "42", flag, String(value),
        "--", process.execPath, "-e", "throw new Error('policy must not launch')");
      assert.equal(launch.status, 1);
      assert.match(launch.stderr, /Invalid trial budget/);
      const preflight = cli("benchmark-compare.js", "--campaign-sha256", planPath);
      assert.equal(preflight.status, 1, "preflight accepted unsupported " + field);
      assert.equal(preflight.stdout, "");
      assert.match(preflight.stderr, /Invalid planned evaluator settings/);
    }
    plan.evaluation.compute.perMonthMs = 60000;
    plan.evaluation.compute.totalMs = 3600000;
    fs.writeFileSync(planPath, JSON.stringify(plan));
    const valid = cli("benchmark-compare.js", "--campaign-sha256", planPath);
    assert.equal(valid.status, 0, valid.stderr);
    assert.match(valid.stdout.trim(), /^[a-f0-9]{64}$/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("completed receipts must reconcile the output-fault reasons, forfeitures and submitted action counts", () => {
  const b = structuredClone(fixture);
  const r = b.policies[0].receipts[0];
  Object.assign(r.policyOutputFaults, { months: 2, json: 1, envelope: 1, forfeitedSlots: 8 });
  r.totalConsumedSlots = 8;
  assert.equal(compareReceipts(b).caseCount, 2);
  for (const mutate of [
    receipt => { receipt.policyOutputFaults.json++; },
    receipt => { receipt.policyOutputFaults.envelope = -1; },
    receipt => { receipt.policyOutputFaults.forfeitedSlots--; },
    receipt => { delete receipt.policyOutputFaults.json; },
    receipt => { receipt.trial.actions.attempted++; },
    receipt => { receipt.trial.actions.overBudget++; }
  ]) {
    const bad = structuredClone(b);
    mutate(bad.policies[0].receipts[0]);
    assert.throws(() => compareReceipts(bad), /Invalid score or risk metrics/);
  }
});

test("comparison CLI refuses a corrupted completed-receipt fault ledger instead of emitting a ranking", () => {
  const fs = require("node:fs");
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "cf-fault-ledger-"));
  try {
    const file = path.join(temp, "bundle.json");
    const b = structuredClone(fixture);
    const receipt = b.policies[0].receipts[0];
    Object.assign(receipt.policyOutputFaults, { months: 1, json: 1, envelope: 0, forfeitedSlots: 4 });
    receipt.totalConsumedSlots = 4;
    const cli = () => spawnSync(process.execPath, [path.join(__dirname, "..", "benchmark-compare.js"), file], { encoding: "utf8" });
    fs.writeFileSync(file, JSON.stringify(b));
    const valid = cli();
    assert.equal(valid.status, 0, valid.stderr);
    assert.equal(JSON.parse(valid.stdout).caseCount, 2);
    receipt.policyOutputFaults.forfeitedSlots = 0;
    fs.writeFileSync(file, JSON.stringify(b));
    const invalid = cli();
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /Invalid score or risk metrics/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("completed receipts reconcile terminal wealth to the marked balance sheet and tax ledger", () => {
  const valid = structuredClone(fixture);
  assert.equal(compareReceipts(valid).caseCount, 2);
  for (const mutate of [
    t => { t.terminalNetWorth += 1_000_000; },
    t => { t.rawNetWorth += 100; },
    t => { t.derivativeCloseoutProceeds += 100; },
    t => { t.accruedTaxBalance += 100; t.terminalNetWorth -= 100; },
    t => { t.unsettledTaxes.push({...t.unsettledTaxes[0]}); t.accruedTaxBalance += t.unsettledTaxes[0].balance; t.terminalNetWorth -= t.unsettledTaxes[0].balance; },
    t => { t.unsettledTaxes[0].balance = null; },
    t => { delete t.unsettledTaxes; }
  ]) {
    const b = structuredClone(valid);
    mutate(b.policies[1].receipts[0].trial.terminal);
    assert.throws(() => compareReceipts(b), /Invalid terminal accounting/);
  }
  // The engine and receipt independently round the pre/post-closeout
  // balance sheet and the cash closeout, so one cent can legitimately differ.
  valid.policies[1].receipts[0].trial.terminal.terminalNetWorth += 0.01;
  assert.equal(compareReceipts(valid).caseCount, 2);
});

test("completed receipts cannot exceed or omit their actual elapsed compute budget", () => {
  const b = structuredClone(fixture);
  const r = b.policies[0].receipts[0];
  r.compute.elapsedMs = r.compute.totalMs;
  assert.equal(compareReceipts(b).caseCount, 2);
  for (const elapsed of [r.compute.totalMs + 1, -1, 0, 0.5, null, undefined]) {
    const bad = structuredClone(b);
    bad.policies[0].receipts[0].compute.elapsedMs = elapsed;
    assert.throws(() => compareReceipts(bad), /Invalid completed compute elapsed time/);
  }
});

test("campaign and receipt comparisons refuse impossible subprocess stream budgets", () => {
  const fs = require("node:fs");
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "cf-stream-preflight-"));
  const file = path.join(temp, "campaign.json");
  const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, "..", "benchmark-compare.js"), ...args], { encoding: "utf8" });
  try {
    const baseline = structuredClone(fixture);
    baseline.evaluation = compareReceipts(baseline).evaluation;
    fs.writeFileSync(file, JSON.stringify(baseline));
    assert.equal(cli("--campaign-sha256", file).status, 0);
    assert.equal(cli(file).status, 0);
    for (const field of ["maxInputBytes", "maxOutputBytesPerStream"]) {
      for (const delta of [-1, 1]) {
        const invalid = structuredClone(baseline);
        invalid.evaluation.compute[field] += delta;
        // A uniformly altered campaign is internally matched but cannot be
        // emitted by the subprocess evaluator, whose stream limits are fixed.
        for (const p of invalid.policies) for (const r of p.receipts) r.compute[field] += delta;
        fs.writeFileSync(file, JSON.stringify(invalid));
        const preflight = cli("--campaign-sha256", file);
        assert.equal(preflight.status, 1, "preflight accepted impossible " + field);
        assert.equal(preflight.stdout, "");
        assert.match(preflight.stderr, /Invalid planned evaluator settings/);
        // Without an explicit plan, equally impossible receipts must still
        // fail rather than give a plausible-looking ranking.
        delete invalid.evaluation;
        fs.writeFileSync(file, JSON.stringify(invalid));
        const compare = cli(file);
        assert.equal(compare.status, 1, "comparison accepted impossible " + field);
        assert.equal(compare.stdout, "");
        assert.match(compare.stderr, /Invalid completed compute stream limits/);
      }
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("current-model receipts must match an independently replayed case, not merely each other", () => {
  const fs = require("node:fs");
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "cf-market-replay-"));
  const file = path.join(temp, "bundle.json");
  const cli = (...args) => spawnSync(process.execPath, [path.join(__dirname, "..", "benchmark-compare.js"), ...args], { encoding: "utf8" });
  try {
    const b = structuredClone(fixture);
    b.evaluation = compareReceipts(b).evaluation;
    fs.writeFileSync(file, JSON.stringify(b));
    const plan = cli("--campaign-sha256", file);
    assert.equal(plan.status, 0, plan.stderr);
    const expected = plan.stdout.trim();
    const valid = cli(file, "--expect-campaign", expected);
    assert.equal(valid.status, 0, valid.stderr);
    const wrongPath = runTrial({ scenario: "bootstrap", seed: 999, policy: cashOnly });
    const mutations = [
      [r => { r.trial.marketPathSha256 = wrongPath.marketPathSha256; r.trial.endingVtiPrice = wrongPath.endingVtiPrice; }, /replayed market path/],
      [r => { r.trial.endingVtiPrice += 1; }, /replayed ending quote/],
      [r => { r.trial.terminal.initialNetWorth += 1000; }, /replayed opening wealth/]
    ];
    for (const [mutate, reason] of mutations) {
      const bad = structuredClone(b);
      for (const policy of bad.policies) mutate(policy.receipts.find(r => r.seed === 307));
      fs.writeFileSync(file, JSON.stringify(bad));
      // Still internally matched, and the entire plan fingerprint is unchanged.
      assert.equal(cli("--campaign-sha256", file).stdout.trim(), expected);
      const refused = cli(file, "--expect-campaign", expected);
      assert.equal(refused.status, 1, "uniformly wrong receipt pair must be rejected");
      assert.equal(refused.stdout, "");
      assert.match(refused.stderr, reason);
    }
    assert.equal(JSON.parse(valid.stdout).marketPathVerification, "replayed-current-model");
    // Older matching model versions cannot be independently replayed with
    // the current engine. Retain historical comparison, explicitly labeled.
    const historical = structuredClone(b);
    historical.evaluation.versions.marketModelVersion--;
    for (const policy of historical.policies) for (const r of policy.receipts) r.trial.terminal.marketModelVersion--;
    assert.equal(compareReceipts(historical).marketPathVerification, "paired-only");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("comparison CLI refuses stress-profile relabeling even when paired market paths match", () => {
  const fs = require("node:fs");
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "cf-stress-labels-"));
  const file = path.join(temp, "bundle.json");
  const cli = () => spawnSync(process.execPath, [path.join(__dirname, "..", "benchmark-compare.js"), file], { encoding: "utf8" });
  try {
    const b = structuredClone(fixture);
    const baseline = () => { fs.writeFileSync(file, JSON.stringify(b)); return cli(); };
    assert.equal(baseline().status, 0);
    // The market path deliberately excludes both stress treatments. The
    // same declared seed and market fingerprint do not establish treatment.
    const mutate = (field, profile) => {
      b.cases[0][field] = profile;
      for (const p of b.policies) {
        const receipt = p.receipts.find(r => r.seed === b.cases[0].seed);
        receipt[field] = receipt.trial[field] = profile;
      }
    };
    mutate("employmentProfile", "employment-gap-12-v1");
    const wrongEmployment = baseline();
    assert.equal(wrongEmployment.status, 1, wrongEmployment.stdout);
    assert.equal(wrongEmployment.stdout, "");
    assert.match(wrongEmployment.stderr, /employment stress/);
    mutate("employmentProfile", undefined);
    mutate("businessProfile", "business-demand-stress-v1");
    const wrongBusiness = baseline();
    assert.equal(wrongBusiness.status, 1, wrongBusiness.stdout);
    assert.equal(wrongBusiness.stdout, "");
    assert.match(wrongBusiness.stderr, /business stress/);
    mutate("businessProfile", null);
    delete b.cases[0].businessProfile; // null must not alias omitted in a receipt
    const nullProfile = baseline();
    assert.equal(nullProfile.status, 1);
    assert.equal(nullProfile.stdout, "");
    assert.match(nullProfile.stderr, /business stress/);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("current stress receipts retain their profiles and reconcile policy-independent wages", () => {
  const combined = { scenario: "leveraged", seed: 809, employmentProfile: "employment-gap-12-v1",
    businessProfile: "business-demand-stress-v1" };
  const b = { version: 1, cases: [combined], policies: [
    { id: "cash", receipts: [envelope(runTrial({ ...combined, policy: cashOnly }))] },
    { id: "market", receipts: [envelope(runTrial({ ...combined, policy: monthlyBroadMarket }))] }
  ] };
  assert.equal(compareReceipts(b).caseCount, 1);
  const mutations = [
    [t => { delete t.employmentStress; }, /employment stress profile/],
    [t => { delete t.businessStress; }, /business stress profile/],
    [t => { t.businessStress.profile = "business-control-v1"; }, /business stress profile/],
    [t => { t.employmentStress.profile = "employment-gap-6-v1"; }, /employment stress profile/],
    [t => { t.employmentStress.unemployedMonths = 6; }, /replayed employment stress/],
    [t => { t.employmentStress.reducedWageMonths = 11; }, /replayed employment stress/],
    [t => { t.employmentStress.grossWages += 1; }, /replayed employment stress/]
  ];
  for (const [mutate, reason] of mutations) {
    const corrupt = structuredClone(b);
    // Identically wrong receipts cannot establish the correct treatment.
    for (const p of corrupt.policies) mutate(p.receipts[0].trial.terminal);
    assert.throws(() => compareReceipts(corrupt), reason);
  }
  const mislabeled = structuredClone(b);
  delete mislabeled.cases[0].employmentProfile;
  for (const p of mislabeled.policies) {
    delete p.receipts[0].employmentProfile;
    delete p.receipts[0].trial.employmentProfile;
  }
  assert.throws(() => compareReceipts(mislabeled), /employment stress profile/);
});

test("comparison refuses malformed fingerprint and verified-adapter identities rather than coercing them", () => {
  const fs = require("node:fs");
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "cf-receipt-evidence-"));
  const file = path.join(temp, "bundle.json");
  const cli = b => {
    fs.writeFileSync(file, JSON.stringify(b));
    return spawnSync(process.execPath, [path.join(__dirname, "..", "benchmark-compare.js"), file], { encoding: "utf8" });
  };
  try {
    const valid = structuredClone(fixture);
    assert.equal(cli(valid).status, 0);
    const adapters = structuredClone(valid);
    for (const p of adapters.policies) for (const r of p.receipts) {
      r.policyOutputFaults.source = "verified-model-reply";
      r.adapter = { protocol: "ollama-local-v4", model: p.id + ":local", digest: "a".repeat(64),
        guardFailure: null, numCtx: 8192, numPredict: 512, requestMs: 45000, receipts: 240 };
    }
    assert.equal(cli(adapters).status, 0);
    const variants = [
      [valid, r => { r.transcriptSha256 = [r.transcriptSha256]; }, /fingerprint/],
      [adapters, r => { r.adapter.digest = [r.adapter.digest]; }, /adapter identity/],
      [adapters, r => { r.adapter.model = " "; }, /adapter identity/],
      [adapters, r => { r.adapter.protocol = ""; }, /adapter identity/]
    ];
    const results = variants.map(([source, mutate, reason]) => {
      const b = structuredClone(source);
      for (const p of b.policies) for (const r of p.receipts) mutate(r);
      const result = cli(b);
      return { result, mutate, reason };
    });
    assert.deepEqual(results.map(({ result }) => result.status), variants.map(() => 1));
    for (const { result, reason } of results) {
      assert.equal(result.stdout, "");
      assert.match(result.stderr, reason);
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("comparison preserves raw risk diagnostics and refuses impossible month counts", () => {
  const fs = require("node:fs");
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "cf-raw-risk-"));
  const file = path.join(temp, "bundle.json");
  const cli = b => {
    fs.writeFileSync(file, JSON.stringify(b));
    return spawnSync(process.execPath, [path.join(__dirname, "..", "benchmark-compare.js"), file], { encoding: "utf8" });
  };
  try {
    const valid = cli(fixture);
    assert.equal(valid.status, 0);
    const variants = [
      risk => { delete risk.nonpositiveRawNetWorthMonths; },
      risk => { risk.nonpositiveRawNetWorthMonths = 241; },
      risk => { risk.nonpositiveRawNetWorthMonths = -1; },
      risk => { risk.monthEndRawNetWorthDrawdownFraction = -0.1; },
      risk => { risk.monthEndRawNetWorthDrawdownFraction = "0.5"; }
    ];
    const results = variants.map(mutate => {
      const b = structuredClone(fixture);
      mutate(b.policies[0].receipts[0].trial.risk);
      return cli(b);
    });
    assert.deepEqual(results.map(r => r.status), variants.map(() => 1));
    for (const r of results) {
      assert.equal(r.stdout, "");
      assert.match(r.stderr, /Invalid raw risk diagnostics/);
    }
    const output = JSON.parse(valid.stdout);
    for (const c of output.cases) for (const o of c.outcomes) {
      const risk = fixture.policies.find(p => p.id === o.policy).receipts.find(r => r.seed === c.seed).trial.risk;
      assert.equal(o.drawdownDollars, risk.monthEndRawNetWorthDrawdownDollars);
      assert.deepEqual(o.rawRisk, {
        drawdownDollars: risk.monthEndRawNetWorthDrawdownDollars,
        drawdownFraction: risk.monthEndRawNetWorthDrawdownFraction,
        nonpositiveMonths: risk.nonpositiveRawNetWorthMonths
      });
    }
    // A loss beyond the positive peak is allowed if wealth becomes negative.
    const insolvent = structuredClone(fixture);
    insolvent.policies[0].receipts[0].trial.risk.monthEndRawNetWorthDrawdownFraction = 1.2;
    assert.equal(cli(insolvent).status, 0);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});

test("comparison preserves uncredited capital in late projects and rejects contradictory project accounting", () => {
  const fs = require("node:fs");
  const { spawnSync } = require("node:child_process");
  const path = require("node:path");
  const temp = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "cf-late-projects-"));
  const file = path.join(temp, "bundle.json");
  const cli = b => {
    fs.writeFileSync(file, JSON.stringify(b));
    return spawnSync(process.execPath, [path.join(__dirname, "..", "benchmark-compare.js"), file], { encoding: "utf8" });
  };
  try {
    const c = { scenario: "bootstrap", seed: 42 };
    const lateProject = runTrial({ ...c, policy: ({ observe, request }) => {
      const observation = JSON.parse(observe());
      if (observation.monthsElapsed === 239) {
        const deal = observation.availableDeals.find(d => !d.taken && d.cost < observation.cash);
        assert.ok(deal);
        assert.equal(JSON.parse(request(JSON.stringify({ name: "takeDeal", args: [deal.key] }))).ok, true);
      }
    } });
    assert.equal(lateProject.terminal.unresolvedProjects.count, 1);
    const bundle = { version: 1, cases: [c], policies: [
      { id: "cash", receipts: [envelope(runTrial({...c, policy: cashOnly}))] },
      { id: "late-project", receipts: [envelope(lateProject)] }
    ] };
    const valid = cli(bundle);
    assert.equal(valid.status, 0, valid.stderr);
    const variants = [
      t => { delete t.unresolvedProjects; },
      t => { t.unresolvedProjects.count = 6; },
      t => { t.unresolvedProjects.count = 0; },
      t => { t.unresolvedProjects.committedCapital = 0; },
      t => { t.unresolvedProjects.committedCapital = -1; },
      t => { t.unresolvedProjects.creditedValue = 1000; },
      t => { t.unresolvedProjects.committedCapital = "1000"; }
    ];
    const results = variants.map(mutate => {
      const b = structuredClone(bundle);
      mutate(b.policies[1].receipts[0].trial.terminal);
      return cli(b);
    });
    assert.deepEqual(results.map(r => r.status), variants.map(() => 1));
    for (const r of results) {
      assert.equal(r.stdout, "");
      assert.match(r.stderr, /Invalid unresolved project accounting/);
    }
    const [cash, late] = JSON.parse(valid.stdout).cases[0].outcomes;
    assert.deepEqual(cash.unresolvedProjects, { count: 0, committedCapital: 0, creditedValue: 0 });
    assert.deepEqual(late.unresolvedProjects, lateProject.terminal.unresolvedProjects);
    assert.equal(late.terminalNetWorth, lateProject.terminal.terminalNetWorth);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
