"use strict";

// Trusted external adapter entry point. No model code is evaluated inside the
// scorer. This is process separation and a direct-child timeout, NOT a sandbox.
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { runTrial, DEFAULT_ACTION_BUDGET } = require("./benchmark-runner.js");

const DEFAULT_PER_MONTH_MS = 5000;
const DEFAULT_TOTAL_MS = 120000;
const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;

class PolicyFailure extends Error {
  constructor(kind, month) {
    super(kind);
    this.kind = kind;
    this.month = month;
  }
}

function runSubprocessTrial({
  scenario, seed, command, args = [], actionBudget = DEFAULT_ACTION_BUDGET,
  perMonthMs = DEFAULT_PER_MONTH_MS, totalMs = DEFAULT_TOTAL_MS, collectReceipt, collectFailure
}) {
  if (typeof command !== "string" || !command || !Array.isArray(args) ||
      args.some(arg => typeof arg !== "string")) {
    throw new TypeError("Expected a trusted executable and string arguments.");
  }
  if (!Number.isSafeInteger(perMonthMs) || perMonthMs < 1 || perMonthMs > 60000 ||
      !Number.isSafeInteger(totalMs) || totalMs < 1 || totalMs > 3600000) {
    throw new RangeError("Policy time limits must be positive integer milliseconds within supported bounds.");
  }

  // Do not forward credentials from the evaluator's environment. The operator
  // must arrange any explicitly authorized provider access separately.
  if (collectReceipt !== undefined && typeof collectReceipt !== "function") {
    throw new TypeError("Expected a trusted receipt callback.");
  }
  if (collectFailure !== undefined && typeof collectFailure !== "function") {
    throw new TypeError("Expected a trusted diagnostic callback.");
  }
  const env = {};
  for (const key of ["PATH", "LANG", "LC_ALL", "SystemRoot", "WINDIR"]) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  const start = performance.now();
  const remaining = () => totalMs - (performance.now() - start);
  const transcript = createHash("sha256");
  let policyInvocations = 0;
  let monthsCompleted = 0;
  const report = () => ({
    version: 1,
    scenario,
    seed, // Evaluator-only output, never included in the policy request.
    actionBudget,
    monthsCompleted,
    compute: {
      perMonthMs, totalMs, maxInputBytes: MAX_INPUT_BYTES,
      maxOutputBytesPerStream: MAX_OUTPUT_BYTES,
      policyInvocations, elapsedMs: Math.ceil(performance.now() - start)
    },
    transcriptSha256: transcript.digest("hex")
  });

  try {
    const trial = runTrial({
      scenario, seed, actionBudget,
      policy(context) {
        const observation = JSON.parse(context.observe());
        const month = observation.monthsElapsed;
        monthsCompleted = month; // Confirmed by the scorer, not the child.
        if (remaining() < 1) throw new PolicyFailure("total-budget", month);

        // A single observation and single bounded batch per month. The child
        // has no request() callback or access to the engine's state object.
        const input = JSON.stringify({ version: 1, actionBudget, observation }) + "\n";
        if (Buffer.byteLength(input) > MAX_INPUT_BYTES) throw new PolicyFailure("input-limit", month);
        const allowance = Math.floor(remaining());
        if (allowance < 1) throw new PolicyFailure("total-budget", month);
        const timeout = Math.min(perMonthMs, allowance);
        policyInvocations++;
        const response = spawnSync(command, args, {
          input, env, timeout, maxBuffer: MAX_OUTPUT_BYTES, killSignal: "SIGKILL",
          shell: false, windowsHide: true
        });
        if (response.error?.code === "ETIMEDOUT") {
          throw new PolicyFailure(allowance <= perMonthMs ? "total-budget" : "timeout", month);
        }
        if (response.error?.code === "ENOBUFS") throw new PolicyFailure("output-limit", month);
        if (response.error) throw new PolicyFailure("child-start", month);
        if (response.status !== 0 || response.signal) {
          // Diagnostics are optional, bounded and parsed by the trusted
          // adapter. Never copy stderr into the generic report and never
          // allow diagnostics to rescue a failed child or count its metrics.
          if (collectFailure && response.status === 1 && !response.signal &&
              response.stdout.length === 0 && response.stderr.length <= MAX_OUTPUT_BYTES) {
            try { collectFailure(new TextDecoder("utf-8", { fatal: true }).decode(response.stderr)); }
            catch { /* Unrecognized diagnostics leave the generic failure unchanged. */ }
          }
          throw new PolicyFailure("child-exit", month);
        }
        if (remaining() < 0) throw new PolicyFailure("total-budget", month);
        if (response.stdout.length > MAX_OUTPUT_BYTES || response.stderr.length > MAX_OUTPUT_BYTES) {
          throw new PolicyFailure("output-limit", month);
        }

        let batch;
        try { batch = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(response.stdout)); }
        catch { throw new PolicyFailure("invalid-response", month); }
        if (!batch || Array.isArray(batch) || typeof batch !== "object" ||
            Object.keys(batch).length !== 2 || batch.version !== 1 || !Array.isArray(batch.actions)) {
          throw new PolicyFailure("invalid-response", month);
        }
        // No partial execution or truncation of a protocol-level overrun.
        if (batch.actions.length > actionBudget) throw new PolicyFailure("action-budget", month);

        if (collectReceipt) {
          try { collectReceipt(new TextDecoder("utf-8", { fatal: true }).decode(response.stderr)); }
          catch { throw new PolicyFailure("invalid-adapter-receipt", month); }
        }
        const outcomes = batch.actions.map(action => context.request(JSON.stringify(action)));
        // Fingerprint accepted batches and evaluator-observed outcomes, but do
        // not persist observations, stdout/stderr, or any child error text.
        transcript.update(JSON.stringify([input, response.stdout.toString("base64"), outcomes]) + "\n");
      }
    });
    monthsCompleted = trial.terminal.monthsElapsed;
    if (remaining() < 0) throw new PolicyFailure("total-budget", monthsCompleted);
    return { ...report(), status: "complete", trial };
  } catch (error) {
    if (!(error instanceof PolicyFailure)) throw error;
    // Incomplete/untrustworthy runs cannot be ranked as zero or partial wealth.
    return { ...report(), status: "invalid", failure: { kind: error.kind, month: error.month } };
  }
}

if (require.main === module) {
  const [, , scenario, rawSeed, separator, command, ...args] = process.argv;
  try {
    if (separator !== "--" || !/^\d+$/.test(rawSeed || "")) {
      throw new Error("Usage: node benchmark-subprocess.js SCENARIO UINT32_SEED -- EXECUTABLE [ARGS...]");
    }
    const result = runSubprocessTrial({ scenario, seed: Number(rawSeed), command, args });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (result.status !== "complete") process.exitCode = 1;
  } catch (error) {
    process.stderr.write("Invalid benchmark configuration: " + error.message + "\n");
    process.exitCode = 1;
  }
}

module.exports = { runSubprocessTrial };
