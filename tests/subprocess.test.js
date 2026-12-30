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
    if (![1, 2, 3, 4].includes(JSON.parse(context.observe()).monthsElapsed)) monthlyBroadMarket(context);
  } });
  assert.deepEqual(result.trial, reference);
  assert.equal(result.trial.actions.rejected, 2);
  assert.equal(result.version, 2);
  assert.deepEqual(result.policyOutputFaults, { source: "process-output", months: 4, json: 1, envelope: 3, forfeitedSlots: 16 });
  assert.equal(result.totalConsumedSlots, result.trial.actions.consumed + 16);
  assert.ok(!JSON.stringify(result).includes("DO_NOT_ECHO"));
  assert.match(result.transcriptSha256, /^[a-f0-9]{64}$/);
  assert.ok(result.compute.elapsedMs > 0);
});

test("over-budget, oversized, invalid UTF-8, and failed children cannot produce a scored trial", () => {
  for (const [mode, kind] of [
    ["overbudget", "action-budget"], ["top-array-overbudget", "action-budget"],
    ["huge", "output-limit"], ["stderr-huge", "output-limit"], ["nonzero", "child-exit"],
    ["invalid-utf8", "invalid-response"]
  ]) {
    const result = run(mode, { actionBudget: 2 });
    assert.equal(result.status, "invalid", mode);
    assert.equal(result.failure.kind, kind, mode);
    assert.equal(result.monthsCompleted, 0);
    assert.ok(!Object.hasOwn(result, "trial"), mode);
    assert.ok(!JSON.stringify(result).includes("DO_NOT_ECHO"), mode);
  }
});

test("invalid required receipt cannot turn a malformed batch into a recoverable fault", () => {
  const result = run("malformed", { collectReceipt() { throw new Error("DO_NOT_ECHO"); } });
  assert.equal(result.status, "invalid");
  assert.equal(result.failure.kind, "invalid-adapter-receipt");
  assert.equal(result.policyOutputFaults.months, 0);
  assert.ok(!Object.hasOwn(result, "trial"));
  assert.ok(!JSON.stringify(result).includes("DO_NOT_ECHO"));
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
    "bootstrap", "42", "--", process.execPath, worker, "nonzero"], { encoding: "utf8", timeout: 10000 });
  assert.equal(child.status, 1, child.stderr);
  const report = JSON.parse(child.stdout);
  assert.equal(report.status, "invalid");
  assert.equal(report.failure.kind, "child-exit");
  assert.ok(!Object.hasOwn(report, "trial"));
});

test("CLI exposes pinned action and compute budgets while preserving child argument separation", () => {
  const cli = join(__dirname, "..", "benchmark-subprocess.js");
  const child = spawnSync(process.execPath, [cli, "bootstrap", "42",
    "--action-budget", "2", "--per-month-ms", "1000", "--total-ms", "60000",
    "--", process.execPath, worker, "budget-probe", "--action-budget", "99"],
    { encoding: "utf8", timeout: 30000 });
  assert.equal(child.status, 1, child.stderr);
  const report = JSON.parse(child.stdout);
  assert.equal(report.failure.kind, "action-budget");
  assert.equal(report.actionBudget, 2);
  assert.equal(report.compute.perMonthMs, 1000);
  assert.equal(report.compute.totalMs, 60000);
  assert.equal(report.compute.policyInvocations, 1);
  assert.equal(report.monthsCompleted, 0);
});

test("CLI rejects invalid, duplicate and out-of-range budget flags before launching a policy", () => {
  const cli = join(__dirname, "..", "benchmark-subprocess.js");
  for (const options of [
    ["--action-budget", "0"], ["--action-budget", "51"], ["--action-budget", "1e1"],
    ["--per-month-ms", "60001"], ["--total-ms", "3600001"],
    ["--per-month-ms", "1.5"], ["--action-budget", "1", "--action-budget", "2"],
    ["--total-ms"], ["--unknown", "5"]
  ]) {
    const child = spawnSync(process.execPath, [cli, "bootstrap", "42", ...options,
      "--", process.execPath, worker, "hang"], {encoding: "utf8", timeout: 5000});
    assert.equal(child.status, 1, options.join(" "));
    assert.equal(child.stdout, "");
    assert.match(child.stderr, /Invalid benchmark configuration/);
  }
});
