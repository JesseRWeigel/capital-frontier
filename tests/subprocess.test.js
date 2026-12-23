"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const { runSubprocessTrial } = require("../benchmark-subprocess.js");
const { runTrial, monthlyBroadMarket } = require("../benchmark-runner.js");

const worker = join(__dirname, "fixtures", "benchmark-policy.cjs");
const run = (mode, options = {}) => runSubprocessTrial({
  scenario: "bootstrap", seed: 42,
  command: process.execPath, args: [worker, mode],
  ...options
});

test("external policy completes all months with the same score as its in-process equivalent", () => {
  const previousSecret = process.env.CAPITAL_TEST_SECRET;
  let result;
  process.env.CAPITAL_TEST_SECRET = "DO_NOT_ECHO";
  try { result = run("market"); }
  finally {
    if (previousSecret === undefined) delete process.env.CAPITAL_TEST_SECRET;
    else process.env.CAPITAL_TEST_SECRET = previousSecret;
  }
  assert.equal(result.status, "complete");
  assert.equal(result.monthsCompleted, 240);
  assert.equal(result.compute.policyInvocations, 240);
  const reference = runTrial({ scenario: "bootstrap", seed: 42, policy(context) {
    if (JSON.parse(context.observe()).monthsElapsed === 0) {
      context.request(JSON.stringify({ name: "advanceMonth", args: [] }));
      context.request("null");
    }
    monthlyBroadMarket(context);
  } });
  assert.deepEqual(result.trial, reference);
  assert.equal(result.trial.actions.rejected, 2);
  assert.match(result.transcriptSha256, /^[a-f0-9]{64}$/);
  assert.ok(result.compute.elapsedMs > 0);
});

test("malformed, over-budget and oversized responses cannot produce a scored trial", () => {
  for (const [mode, kind] of [
    ["malformed", "invalid-response"], ["wrong-version", "invalid-response"],
    ["extra-key", "invalid-response"], ["overbudget", "action-budget"],
    ["huge", "output-limit"], ["stderr-huge", "output-limit"], ["nonzero", "child-exit"],
    ["invalid-utf8", "invalid-response"], ["late-failure", "invalid-response"]
  ]) {
    const result = run(mode, { actionBudget: 2 });
    assert.equal(result.status, "invalid", mode);
    assert.equal(result.failure.kind, kind, mode);
    assert.equal(result.monthsCompleted, mode === "late-failure" ? 2 : 0);
    assert.ok(!Object.hasOwn(result, "trial"), mode);
    assert.ok(!JSON.stringify(result).includes("DO_NOT_ECHO"), mode);
  }
});

test("arbitrary child diagnostics do not appear in generic failed reports or recover scores", () => {
  for (const options of [{}, { collectFailure() { throw new Error("DO_NOT_ECHO"); } }]) {
    const result = run("diagnostic-spoof", options);
    assert.equal(result.status, "invalid");
    assert.deepEqual(result.failure, { kind: "child-exit", month: 0 });
    assert.ok(!Object.hasOwn(result, "trial"));
    assert.ok(!JSON.stringify(result).includes("DO_NOT_ECHO"));
  }
});
test("actual child process times out and aggregate budget makes a partial run invalid", () => {
  const hung = run("hang", { perMonthMs: 250, totalMs: 2000 });
  assert.equal(hung.status, "invalid");
  assert.equal(hung.failure.kind, "timeout");
  assert.equal(hung.monthsCompleted, 0);
  assert.ok(!Object.hasOwn(hung, "trial"));
  const aggregate = run("slow", { perMonthMs: 1200, totalMs: 450 });
  assert.equal(aggregate.status, "invalid");
  assert.equal(aggregate.failure.kind, "total-budget");
  assert.ok(aggregate.monthsCompleted >= 0 && aggregate.monthsCompleted < 240);
  assert.ok(!Object.hasOwn(aggregate, "trial"));
});

test("normal rejected actions still consume allowance; child cannot advance the clock", () => {
  const result = run("reject-then-fail", { actionBudget: 2 });
  assert.equal(result.status, "invalid");
  assert.equal(result.failure.kind, "invalid-response");
  assert.equal(result.monthsCompleted, 1);
  assert.ok(!Object.hasOwn(result, "trial"));
  // In month 1 the child checks the state and fails intentionally.
  assert.equal(result.compute.policyInvocations, 2);
});

test("CLI error returns nonzero, machine-readable invalid report with no score", () => {
  const child = spawnSync(process.execPath, [join(__dirname, "..", "benchmark-subprocess.js"),
    "bootstrap", "42", "--", process.execPath, worker, "malformed"], { encoding: "utf8", timeout: 10000 });
  assert.equal(child.status, 1, child.stderr);
  const report = JSON.parse(child.stdout);
  assert.equal(report.status, "invalid");
  assert.equal(report.failure.kind, "invalid-response");
  assert.ok(!Object.hasOwn(report, "trial"));
});
