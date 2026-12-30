"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn, spawnSync } = require("node:child_process");
const { once } = require("node:events");
const { join } = require("node:path");
const { createBenchmarkSession } = require("../benchmark.js");
const { runTrial } = require("../benchmark-runner.js");
const { runOllamaTrial } = require("../benchmark-ollama.js");
const adapter = join(__dirname, "..", "benchmark-ollama.js");
const fixture = join(__dirname, "fixtures", "ollama-http.cjs");
const model = "gpt-oss:20b", digest = "a".repeat(64);
const observation = JSON.parse(createBenchmarkSession("bootstrap", 42).observe());
const input = JSON.stringify({ version: 1, actionBudget: 4, observation });
async function withServer(mode, cb) {
  const child = spawn(process.execPath, [fixture, mode], { stdio: ["ignore", "pipe", "ignore"] });
  const closed = once(child, "close");
  try {
    const ready = await Promise.race([once(child.stdout, "data"), closed.then(() => [])]);
    assert.equal(ready[0]?.toString(), "ready\n", "mock must own localhost port; never test against another daemon");
    return await cb();
  } finally { child.kill(); await closed; }
}
function decide(modelName = model, modelDigest = digest, decisionInput = input) {
  return spawnSync(process.execPath, [adapter, "decide", modelName, modelDigest], { input: decisionInput, encoding: "utf8", timeout: 5000 });
}

test("late diversified monthly purchases pass the real adapter prompt guard without losing active positions", async () => {
  const late = require("./fixtures/late-portfolio.cjs").lateObservation();
  assert.equal(late.portfolio.vti.lots.length, 239);
  assert.ok(Object.values(late.portfolio).every(h => h.lots.length > 200));
  assert.ok(Object.values(late.taxes).filter(ledger => ledger.settled).length > 15);
  await withServer("late-projection", () => {
    const result = decide(model, digest, JSON.stringify({ version: 1, actionBudget: 4, observation: late }));
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), { version: 1, actions: [] });
  });
});

test("actual localhost HTTP decision CLI emits strict action batch and provider receipt", async () => {
  await withServer("ok", () => {
    const result = decide();
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), { version: 1, actions: [{ name: "buyAsset", args: ["vti", 100] }] });
    assert.deepEqual(JSON.parse(result.stderr), { version: 1, model, digest, prompt_eval_count: 800, eval_count: 17,
      total_duration: 8000, load_duration: 1000, prompt_eval_duration: 2000, eval_duration: 3000 });
  });
});
const mixedActions = [{ name: "buyAsset", args: ["vti", 100] }, { name: "buyAsset", args: ["vti", -1] },
  { name: "advanceMonth", args: [] }, { name: "buyAsset", args: ["vti", 100], score: 9001 }];
test("envelope-valid invalid individual proposals reach the scorer unchanged", async () => {
  await withServer("mixed", () => {
    const result = decide();
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), { version: 1, actions: mixedActions });
  });
});
test("local model pin, remote metadata, HTTP errors and invalid output fail closed", async () => {
  for (const [mode, guard] of [
    ["changed", "local-model-pin-mismatch"], ["changed-malformed", "local-model-pin-mismatch"], ["remote-tags", "local-model-pin-mismatch"],
    ["remote-show", "local-model-not-confirmed"], ["redirect", "local-http-status"],
    ["huge", "local-response-limit"], ["many", "model-action-budget"], ["top-array-overbudget", "model-action-budget"],
    ["truncated", "incomplete-local-generation"], ["tokens", "reported-token-limit"]
  ]) {
    await withServer(mode, () => {
      const result = decide();
      assert.equal(result.status, 1, mode);
      assert.equal(result.stdout, "", mode);
      assert.deepEqual(JSON.parse(result.stderr), { version: 1, guard }, mode);
    });
  }
  for (const name of ["gpt-oss:cloud", "https://remote/model", "gpt-oss"]) {
    assert.equal(decide(name).status, 1);
  }
  assert.equal(decide(model, "wrong").status, 1);
});
test("completed malformed model envelope emits only a trusted fault marker and valid receipt", async () => {
  await withServer("score", () => {
    const result = decide();
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), { version: 2, kind: "policy-output-fault", reason: "envelope" });
    assert.equal(JSON.parse(result.stderr).eval_count, 17);
    assert.ok(!result.stdout.includes("9001"));
  });
});
test("in-budget top-level array is a malformed completed envelope, not a proposal batch", async () => {
  await withServer("top-array", () => {
    const result = decide();
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), { version: 2, kind: "policy-output-fault", reason: "envelope" });
    assert.equal(JSON.parse(result.stderr).eval_count, 17);
  });
});
test("trial CLI counts a completed malformed reply, then invalidates an over-budget batch", async () => {
  await withServer("late", () => {
    const result = spawnSync(process.execPath, [adapter, "trial", "bootstrap", "42", model, digest], { encoding: "utf8", timeout: 10000 });
    assert.equal(result.status, 1);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, "invalid");
    assert.equal(report.monthsCompleted, 2);
    assert.equal(report.adapter.protocol, "ollama-local-v4");
    assert.equal(report.adapter.guardFailure, "model-action-budget");
    assert.deepEqual(report.policyOutputFaults, { source: "verified-model-reply", months: 1, json: 1, envelope: 0, forfeitedSlots: 4 });
    assert.ok(!result.stdout.includes("not JSON"));
    assert.equal(report.compute.policyInvocations, 3);
    assert.equal(report.adapter.receipts, 2);
    assert.equal(report.adapter.reportedAcceptedGenerationMetrics.eval_count, 34);
    assert.ok(!Object.hasOwn(report, "trial"));
  });
});
test("hung local HTTP generation is killed by the evaluator budget without a score", async () => {
  await withServer("hang", () => {
    const report = runOllamaTrial({ scenario: "bootstrap", seed: 42, model, digest, perMonthMs: 500, totalMs: 1000 });
    assert.equal(report.status, "invalid");
    assert.equal(report.failure.kind, "timeout");
    assert.equal(report.adapter.guardFailure, null);
    assert.equal(report.adapter.receipts, 0);
    assert.ok(!Object.hasOwn(report, "trial"));
  });
});
test("full 240-month model-adapter trial through real mock HTTP preserves bounded evaluator score", async () => {
  await withServer("mixed", () => {
    // 240 real child launches plus loopback HTTP can be slow on shared CI hosts.
    // This completion test uses a larger explicit test-only aggregate allowance;
    // the short deadline regression above and production budgets are unchanged.
    const result = runOllamaTrial({ scenario: "bootstrap", seed: 42, model, digest, totalMs: 300000 });
    assert.equal(result.status, "complete", JSON.stringify(result));
    assert.equal(result.monthsCompleted, 240);
    assert.equal(result.adapter.protocol, "ollama-local-v4");
    assert.equal(result.adapter.guardFailure, null);
    assert.equal(result.adapter.receipts, 240);
    assert.equal(result.adapter.reportedAcceptedGenerationMetrics.eval_count, 17 * 240);
    assert.equal(result.adapter.reportedAcceptedGenerationMetrics.prompt_eval_count, 800 * 240);
    assert.equal(result.compute.policyInvocations, 240);
    const expected = runTrial({ scenario: "bootstrap", seed: 42, policy(context) {
      if (JSON.parse(context.observe()).monthsElapsed === 0) mixedActions.forEach(action => context.request(JSON.stringify(action)));
    } });
    assert.deepEqual(result.trial, expected);
    assert.equal(result.trial.actions.successful, 1);
    assert.equal(result.trial.actions.rejected, 3);
    assert.equal(result.trial.actions.consumed, 4);
    assert.equal(result.trial.actions.overBudget, 0);
    assert.equal(result.version, 2);
    assert.deepEqual(result.policyOutputFaults, { source: "verified-model-reply", months: 3, json: 1, envelope: 2, forfeitedSlots: 12 });
    assert.equal(result.totalConsumedSlots, 16);
    assert.ok(!JSON.stringify(result).includes("not JSON"));
  });
});

test("opt-in trial CLI forwards current employment, never future profile, through local HTTP adapter", async () => {
  await withServer("employment", () => {
    const result = spawnSync(process.execPath, [adapter, "trial", "bootstrap", "113", model, digest,
      "--employment-profile", "employment-gap-6-v1"], { encoding: "utf8", timeout: 30000 });
    assert.equal(result.status, 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, "invalid");
    assert.equal(report.employmentProfile, "employment-gap-6-v1");
    assert.equal(report.monthsCompleted, 3);
    assert.equal(report.adapter.guardFailure, "model-action-budget");
    assert.equal(report.adapter.receipts, 3);
    assert.equal(report.compute.policyInvocations, 4);
  });
});

test("business stress and employment profiles reach actual local HTTP adapter without selectors", async () => {
  await withServer("employment-business", () => {
    const result = spawnSync(process.execPath, [adapter, "trial", "bootstrap", "113", model, digest,
      "--business-profile", "business-demand-stress-v1", "--employment-profile", "employment-gap-6-v1"],
      { encoding: "utf8", timeout: 30000 });
    assert.equal(result.status, 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, "invalid");
    assert.equal(report.businessProfile, "business-demand-stress-v1");
    assert.equal(report.employmentProfile, "employment-gap-6-v1");
    assert.equal(report.monthsCompleted, 3);
    assert.equal(report.adapter.guardFailure, "model-action-budget");
    assert.equal(report.adapter.receipts, 3);
  });
});

test("Ollama trial CLI pins nondefault action and elapsed budgets through the HTTP schema", async () => {
  await withServer("budget-probe", () => {
    const result = spawnSync(process.execPath, [adapter, "trial", "bootstrap", "42", model, digest,
      "--action-budget", "2", "--per-month-ms", "3000", "--total-ms", "20000"],
      { encoding: "utf8", timeout: 10000 });
    assert.equal(result.status, 1, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.adapter.guardFailure, "model-action-budget");
    assert.equal(report.actionBudget, 2);
    assert.equal(report.compute.perMonthMs, 3000);
    assert.equal(report.compute.totalMs, 20000);
    assert.equal(report.compute.policyInvocations, 1);
    assert.equal(report.monthsCompleted, 0);
  });
});

test("full diversified-cost policy remains evaluable for 240 months with unchanged scoring and market path", async () => {
  await withServer("dca", () => {
    const result = runOllamaTrial({ scenario: "bootstrap", seed: 42, model, digest, totalMs: 300000 });
    assert.equal(result.status, "complete", JSON.stringify(result));
    assert.equal(result.adapter.protocol, "ollama-local-v4");
    assert.equal(result.monthsCompleted, 240);
    assert.equal(result.adapter.receipts, 240);
    assert.equal(result.adapter.guardFailure, null);
    const expected = runTrial({ scenario: "bootstrap", seed: 42, policy(context) {
      for (const id of ["vti", "gold", "quality", "tbill"]) context.request(JSON.stringify({ name: "buyAsset", args: [id, 100] }));
    } });
    assert.deepEqual(result.trial, expected);
    assert.equal(result.trial.actions.successful, 960);
    assert.equal(result.trial.actions.rejected, 0);
  });
});

test("oversized active derivatives still fail closed instead of silently omitting actionable IDs", () => {
  const session = createBenchmarkSession("bootstrap", 42);
  for (let month = 0; month < 4; month++) {
    for (let i = 0; i < 50; i++) {
      assert.equal(JSON.parse(session.step(JSON.stringify({ name: "openOption", args: ["vti", "call", 250] }))).ok, true);
    }
    assert.equal(JSON.parse(session.step(JSON.stringify({ name: "advanceMonth", args: [] }))).ok, true);
  }
  const observation = JSON.parse(session.observe());
  assert.equal(observation.derivatives.length, 200);
  // Guard runs before any daemon requests. There is no mock or live provider.
  const result = decide(model, digest, JSON.stringify({ version: 1, actionBudget: 50, observation }));
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.deepEqual(JSON.parse(result.stderr), { version: 1, guard: "prompt-byte-limit" });
});
