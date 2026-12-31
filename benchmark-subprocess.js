"use strict";

// Trusted external adapter entry point. No model code is evaluated inside the
// scorer. This is process separation and a direct-child timeout, NOT a sandbox.
const { spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { performance } = require("node:perf_hooks");
const { runTrial, DEFAULT_ACTION_BUDGET } = require("./benchmark-runner.js");

const DEFAULT_PER_MONTH_MS = 5000;
const DEFAULT_TOTAL_MS = 120000;
const MAX_PER_MONTH_MS = 60000;
const MAX_TOTAL_MS = 3600000;
const validTimeLimits = (perMonthMs, totalMs) =>
  Number.isSafeInteger(perMonthMs) && perMonthMs >= 1 && perMonthMs <= MAX_PER_MONTH_MS &&
  Number.isSafeInteger(totalMs) && totalMs >= 1 && totalMs <= MAX_TOTAL_MS;
const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;
const validStreamLimits = (inputBytes, outputBytesPerStream) =>
  inputBytes === MAX_INPUT_BYTES && outputBytesPerStream === MAX_OUTPUT_BYTES;

// Parse evaluator controls before "--"; never interpret child arguments as
// evaluator flags. Both CLI adapters use identical names and validation.
function parseTrialOptions(args) {
  const profiles = { "--employment-profile": "employmentProfile", "--business-profile": "businessProfile" };
  const budgets = {
    "--action-budget": ["actionBudget", 50],
    "--per-month-ms": ["perMonthMs", MAX_PER_MONTH_MS],
    "--total-ms": ["totalMs", MAX_TOTAL_MS]
  };
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i], raw = args[i + 1];
    const budget = Object.hasOwn(budgets, flag) ? budgets[flag] : undefined;
    const key = budget?.[0] ?? (Object.hasOwn(profiles, flag) ? profiles[flag] : undefined);
    if (!key || !raw || raw.startsWith("--") || Object.hasOwn(options, key)) throw new Error("Invalid trial options.");
    if (budget) {
      const value = /^[0-9]+$/.test(raw) ? Number(raw) : NaN;
      if (!Number.isSafeInteger(value) || value < 1 || value > budget[1]) throw new RangeError("Invalid trial budget.");
      options[key] = value;
    } else options[key] = raw;
  }
  return options;
}

class PolicyFailure extends Error {
  constructor(kind, month) {
    super(kind);
    this.kind = kind;
    this.month = month;
  }
}

function runSubprocessTrial({
  scenario, seed, command, args = [], actionBudget = DEFAULT_ACTION_BUDGET, employmentProfile, businessProfile,
  perMonthMs = DEFAULT_PER_MONTH_MS, totalMs = DEFAULT_TOTAL_MS, collectReceipt, collectFailure, trustedModelOutput = false
}) {
  if (typeof command !== "string" || !command || !Array.isArray(args) ||
      args.some(arg => typeof arg !== "string")) {
    throw new TypeError("Expected a trusted executable and string arguments.");
  }
  if (!validTimeLimits(perMonthMs, totalMs)) {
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
  if (typeof trustedModelOutput !== "boolean" || (trustedModelOutput && !collectReceipt)) {
    throw new TypeError("Trusted model output requires a verified receipt callback.");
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
  const policyOutputFaults = { source: trustedModelOutput ? "verified-model-reply" : "process-output",
    months: 0, json: 0, envelope: 0, forfeitedSlots: 0 };
  const report = (elapsedMs = Math.ceil(performance.now() - start)) => ({
    version: 2,
    policyOutputFaults: { ...policyOutputFaults },
    scenario,
    seed, // Evaluator-only output, never included in the policy request.
    actionBudget,
    ...(employmentProfile === undefined ? {} : { employmentProfile }),
    ...(businessProfile === undefined ? {} : { businessProfile }),
    monthsCompleted,
    compute: {
      perMonthMs, totalMs, maxInputBytes: MAX_INPUT_BYTES,
      maxOutputBytesPerStream: MAX_OUTPUT_BYTES,
      policyInvocations, elapsedMs
    },
    transcriptSha256: transcript.digest("hex")
  });

  try {
    const trial = runTrial({
      scenario, seed, actionBudget, employmentProfile, businessProfile,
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

        let decoded;
        try { decoded = new TextDecoder("utf-8", { fatal: true }).decode(response.stdout); }
        catch { throw new PolicyFailure("invalid-response", month); }
        let batch, fault;
        try { batch = JSON.parse(decoded); } catch { fault = "json"; }
        const record = batch && !Array.isArray(batch) && typeof batch === "object";
        // A parsed excessive action array is never a recoverable output fault,
        // even if another field of the envelope is also malformed.
        if ((Array.isArray(batch) && batch.length > actionBudget) ||
            (record && Array.isArray(batch.actions) && batch.actions.length > actionBudget)) {
          throw new PolicyFailure("action-budget", month);
        }
        const valid = record && Object.keys(batch).length === 2 && batch.version === 1 &&
          Array.isArray(batch.actions);
        if (!valid) {
          if (trustedModelOutput) {
            // Only the operator-selected verified adapter can emit this marker.
            // A generic process cannot choose the trusted reason.
            if (!record || Object.keys(batch).length !== 3 || batch.version !== 2 ||
                batch.kind !== "policy-output-fault" || !["json", "envelope"].includes(batch.reason)) {
              throw new PolicyFailure("invalid-response", month);
            }
            fault = batch.reason;
          } else if (!fault) fault = "envelope";
        }
        if (collectReceipt) {
          try { collectReceipt(new TextDecoder("utf-8", { fatal: true }).decode(response.stderr)); }
          catch { throw new PolicyFailure("invalid-adapter-receipt", month); }
        }
        if (fault) {
          // No proposals from this reply are executed or retried. The driver
          // advances the clock exactly once after the policy callback returns.
          policyOutputFaults.months++;
          policyOutputFaults[fault]++;
          policyOutputFaults.forfeitedSlots += actionBudget;
          transcript.update(JSON.stringify([input, { kind: "policy-output-fault", reason: fault,
            forfeitedSlots: actionBudget }, []]) + "\n");
          return;
        }
        const outcomes = batch.actions.map(action => context.request(JSON.stringify(action)));
        // Fingerprint accepted batches and evaluator-observed outcomes, but do
        // not persist observations, stdout/stderr, or any child error text.
        transcript.update(JSON.stringify([input, response.stdout.toString("base64"), outcomes]) + "\n");
      }
    });
    monthsCompleted = trial.terminal.monthsElapsed;
    // Use the same measured, rounded elapsed time for the final budget gate
    // and receipt: a later clock read must not turn a valid completion into
    // a receipt that claims to exceed its own limit.
    const elapsedMs = Math.ceil(performance.now() - start);
    if (elapsedMs > totalMs) throw new PolicyFailure("total-budget", monthsCompleted);
    return { ...report(elapsedMs), status: "complete", trial,
      totalConsumedSlots: trial.actions.consumed + policyOutputFaults.forfeitedSlots };
  } catch (error) {
    if (!(error instanceof PolicyFailure)) throw error;
    // Incomplete/untrustworthy runs cannot be ranked as zero or partial wealth.
    return { ...report(), status: "invalid", failure: { kind: error.kind, month: error.month } };
  }
}

if (require.main === module) {
  const [, , scenario, rawSeed, ...rest] = process.argv;
  try {
    const i = rest.indexOf("--");
    if (i < 0 || !rest[i + 1] || !/^\d+$/.test(rawSeed || "")) {
      throw new Error("Usage: node benchmark-subprocess.js SCENARIO UINT32_SEED [--employment-profile PROFILE] [--business-profile PROFILE] [--action-budget N] [--per-month-ms MS] [--total-ms MS] -- EXECUTABLE [ARGS...]");
    }
    const options = parseTrialOptions(rest.slice(0, i));
    const [command, ...args] = rest.slice(i + 1);
    const result = runSubprocessTrial({ scenario, seed: Number(rawSeed), ...options, command, args });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (result.status !== "complete") process.exitCode = 1;
  } catch (error) {
    process.stderr.write("Invalid benchmark configuration: " + error.message + "\n");
    process.exitCode = 1;
  }
}

module.exports = { runSubprocessTrial, parseTrialOptions, validTimeLimits, validStreamLimits };
