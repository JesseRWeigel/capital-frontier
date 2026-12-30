"use strict";

// Trusted, operator-pinned, local Ollama adapter. No remote destinations,
// credentials, pull requests, retries, tools or model-generated scores.
const http = require("node:http");
const { performance } = require("node:perf_hooks");
const { runSubprocessTrial, parseTrialOptions } = require("./benchmark-subprocess.js");
const { policyActionNames } = require("./benchmark.js");

const NUM_PREDICT = 512;
const NUM_CTX = 8192;
const REQUEST_MS = 45000;
const MAX_RESPONSE = 1024 * 1024;
const MAX_PROMPT = 24 * 1024;
const MAX_INPUT = 1024 * 1024;
const REPORTED_COUNTS = ["prompt_eval_count", "eval_count", "total_duration", "load_duration",
  "prompt_eval_duration", "eval_duration"];
const isRecord = value => !!value && typeof value === "object" && !Array.isArray(value);
// Diagnostic codes come only from guards in this adapter, never from a
// provider response, exception message or child stderr copied verbatim.
const GUARD_CODES = new Set(["invalid-model-pin", "local-timeout", "local-http-status", "local-response-limit",
  "local-response-failed", "invalid-local-json", "local-request-failed", "invalid-local-model-list",
  "local-model-not-installed", "local-model-pin-mismatch", "invalid-adapter-input", "prompt-byte-limit",
  "invalid-model-batch", "model-action-budget", "local-model-not-confirmed", "incomplete-local-generation", "invalid-provider-metrics",
  "reported-token-limit", "adapter-input-limit", "invalid-adapter-command"]);
class AdapterFailure extends Error {
  constructor(code) { super(code); this.code = code; }
}
function fail(code) { throw new AdapterFailure(code); }
function remote(value) { return Boolean(value.remote_model || value.remote_host); }

function checkIdentity(model, digest) {
  // Only an explicit locally installed name/tag (not a remote registry URL).
  if (!/^[a-z0-9][a-z0-9._-]{0,63}:[a-z0-9][a-z0-9._-]{0,63}$/.test(model || "") ||
      /cloud/i.test(model) || !/^[0-9a-f]{64}$/.test(digest || "")) fail("invalid-model-pin");
}

function request(path, body, deadline) {
  return new Promise((resolve, reject) => {
    let timer;
    const finish = (err, data) => { clearTimeout(timer); if (err) reject(err); else resolve(data); };
    const left = Math.floor(deadline - performance.now());
    if (left < 1) { reject(new AdapterFailure("local-timeout")); return; }
    const payload = body === undefined ? undefined : JSON.stringify(body);
    // Node http does not follow redirects or use environment proxy settings.
    const req = http.request({ hostname: "127.0.0.1", port: 11434, path,
      method: payload === undefined ? "GET" : "POST", agent: false,
      headers: payload === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } }, res => {
      if (res.statusCode !== 200) { finish(new AdapterFailure("local-http-status")); res.destroy(); return; }
      let size = 0;
      const chunks = [];
      res.on("data", chunk => {
        size += chunk.length;
        if (size > MAX_RESPONSE) { finish(new AdapterFailure("local-response-limit")); res.destroy(); return; }
        chunks.push(chunk);
      });
      res.on("error", error => finish(error instanceof AdapterFailure ? error : new AdapterFailure("local-response-failed")));
      res.on("end", () => {
        try { finish(null, JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))); }
        catch { finish(new AdapterFailure("invalid-local-json")); }
      });
    });
    req.on("error", () => finish(new AdapterFailure("local-request-failed")));
    timer = setTimeout(() => { finish(new AdapterFailure("local-timeout")); req.destroy(); }, left);
    req.end(payload);
  });
}

function verifyTag(tags, model, digest) {
  if (!Array.isArray(tags?.models)) fail("invalid-local-model-list");
  const matches = tags.models.filter(item => isRecord(item) && item.name === model && item.model === model);
  if (matches.length !== 1) fail("local-model-not-installed");
  const item = matches[0];
  if (item.digest !== digest || remote(item) || item.details?.format !== "gguf" ||
      !Number.isSafeInteger(item.size) || item.size < 100 * 1024 * 1024) fail("local-model-pin-mismatch");
}
function actionSchema(actionBudget) {
  return { type: "object", additionalProperties: false, required: ["version", "actions"],
    properties: { version: { type: "integer", enum: [1] }, actions: { type: "array", maxItems: actionBudget,
      items: { type: "object", additionalProperties: false, required: ["name", "args"],
        properties: { name: { type: "string", enum: policyActionNames },
          args: { type: "array", maxItems: 3, items: { anyOf: [{ type: "string", maxLength: 128 }, { type: "number" }] } } } } } } };
}

// v4 only changes the policy-facing projection. Full observations and exact
// FIFO realization, tax accounting and scores remain in the trusted evaluator.
const LOT_AGE_FIELDS = ["units", "costBasis"];
const SETTLED_TOTAL_FIELDS = ["wages", "business", "dividends", "interest", "shortGains",
  "longGains", "depreciation", "withheld", "estimatedPaid", "liability", "balance"];

function summarizeLots(portfolio, month) {
  if (!isRecord(portfolio)) fail("invalid-adapter-input");
  return Object.fromEntries(Object.entries(portfolio).map(([id, holding]) => {
    if (!isRecord(holding) || !Array.isArray(holding.lots) || !holding.lots.length ||
        LOT_AGE_FIELDS.some(key => !Number.isFinite(holding[key]))) fail("invalid-adapter-input");
    const { lots, ...aggregate } = holding;
    const lotSummary = {
      shortTerm: { count: 0, units: 0, costBasis: 0 },
      longTerm: { count: 0, units: 0, costBasis: 0 }
    };
    for (const lot of lots) {
      if (!isRecord(lot) || !Number.isInteger(lot.boughtAt) || lot.boughtAt < 0 || lot.boughtAt > month ||
          LOT_AGE_FIELDS.some(key => !Number.isFinite(lot[key]) || lot[key] < 0)) fail("invalid-adapter-input");
      const bucket = month - lot.boughtAt >= 12 ? lotSummary.longTerm : lotSummary.shortTerm;
      bucket.count++;
      for (const key of LOT_AGE_FIELDS) {
        if (!Number.isFinite(bucket[key] + lot[key])) fail("invalid-adapter-input");
        bucket[key] += lot[key];
      }
    }
    return [id, { ...aggregate, lotSummary }];
  }));
}

function summarizeSettledTaxes(taxes) {
  if (!isRecord(taxes)) fail("invalid-adapter-input");
  const entries = Object.entries(taxes);
  if (entries.some(([year, ledger]) => !isRecord(ledger) || String(ledger.year) !== year ||
      !Number.isSafeInteger(ledger.year) || typeof ledger.settled !== "boolean")) fail("invalid-adapter-input");
  const settled = entries.filter(([, ledger]) => ledger.settled).sort(([, a], [, b]) => a.year - b.year);
  // Retain the latest settled return alongside all current and unsettled
  // ledgers; older returns cannot be acted on separately.
  const older = settled.slice(0, -1);
  const omitted = new Set(older.map(([year]) => year));
  const totals = Object.fromEntries(SETTLED_TOTAL_FIELDS.map(key => [key, 0]));
  for (const [, ledger] of older) for (const key of SETTLED_TOTAL_FIELDS) {
    if (!Number.isFinite(ledger[key]) || !Number.isFinite(totals[key] + ledger[key])) fail("invalid-adapter-input");
    totals[key] += ledger[key];
  }
  return {
    taxes: Object.fromEntries(entries.filter(([year]) => !omitted.has(year))),
    olderSettledTaxes: { count: older.length, firstYear: older[0]?.[1].year ?? null,
      lastYear: older.at(-1)?.[1].year ?? null, totals }
  };
}

function makePrompt(input) {
  if (!isRecord(input) || Object.keys(input).length !== 3 || input.version !== 1 ||
      !Number.isInteger(input.actionBudget) || input.actionBudget < 1 || input.actionBudget > 50 ||
      !isRecord(input.observation) || !Number.isInteger(input.observation.monthsElapsed) ||
      input.observation.monthsElapsed < 0 || input.observation.finished !== false) fail("invalid-adapter-input");
  // Explicit, versioned reduction of long histories. Never silently clip JSON.
  const obs = { ...input.observation,
    portfolio: summarizeLots(input.observation.portfolio, input.observation.monthsElapsed),
    ...summarizeSettledTaxes(input.observation.taxes) };
  for (const key of ["priceHistory", "cashHistory", "netWorthHistory"]) {
    if (key === "priceHistory" && isRecord(obs[key])) obs[key] = Object.fromEntries(
      Object.entries(obs[key]).map(([id, list]) => [id, Array.isArray(list) ? list.slice(-12) : list]));
    else if (Array.isArray(obs[key])) obs[key] = obs[key].slice(-12);
  }
  if (Array.isArray(obs.recentLog)) obs.recentLog = obs.recentLog.slice(0, 6);
  const prompt = JSON.stringify({ actionBudget: input.actionBudget, observation: obs });
  if (Buffer.byteLength(prompt) > MAX_PROMPT) fail("prompt-byte-limit");
  return prompt;
}

function validateBatch(content, actionBudget) {
  const fault = reason => ({ version: 2, kind: "policy-output-fault", reason });
  let batch;
  try { batch = JSON.parse(content); } catch { return fault("json"); }
  if ((Array.isArray(batch) && batch.length > actionBudget) ||
      (isRecord(batch) && Array.isArray(batch.actions) && batch.actions.length > actionBudget)) {
    fail("model-action-budget");
  }
  if (!isRecord(batch) || Object.keys(batch).length !== 2 || batch.version !== 1 ||
      !Array.isArray(batch.actions)) return fault("envelope");
  // As with other bounded policy adapters, each individual proposal consumes
  // a slot. The trusted scorer validates the action and rejects malformed
  // arguments, unknown names, model-declared scores, and clock advances.
  // A parsed excess batch invalidates the whole trial; an otherwise malformed
  // completed model envelope becomes an explicit no-op fault.
  return batch;
}

async function decide(input, model, digest) {
  checkIdentity(model, digest);
  const prompt = makePrompt(input);
  const deadline = performance.now() + REQUEST_MS;
  verifyTag(await request("/api/tags", undefined, deadline), model, digest);
  const details = await request("/api/show", { model }, deadline);
  if (!isRecord(details) || remote(details) || details.details?.format !== "gguf" ||
      !Array.isArray(details.capabilities) || !details.capabilities.includes("completion")) fail("local-model-not-confirmed");
  const format = actionSchema(input.actionBudget);
  const instructions = "You are a policy in a fictional financial simulation, not a financial adviser. Maximize terminal simulated net worth while managing insolvency risk. Respond only with the JSON action batch, with no score or prose. Use exact input IDs. Portfolio lotSummary gives short- and long-term aggregate lot counts, units and cost basis; exact partial-sale FIFO gains are evaluated privately. Older settled taxes are summarized separately, while current, unsettled and latest settled returns are retained. Submit up to actionBudget actions or an empty list; the evaluator advances time. Available action signatures: buyAsset(id,money), sellAsset(id,money or all), buyBusiness(typeId), upgradeBusiness(id), sellBusiness(id), setReinvestment(id,rate 0-0.5), buyProperty(typeId), sellProperty(id), takeLoan(money), repayLoan(id,money), borrowMargin(money), repayMargin(money), openOption(assetId,call or put,money), openFuture(assetId,long or short,money), closeDerivative(id), takeDeal(id), resolveEventChoice(id), dismissEvent(), dismissOutcome(), fileBankruptcy(). All outputs are proposals, not execution receipts. Schema: " + JSON.stringify(format);
  const response = await request("/api/chat", { model, stream: false, format,
    messages: [{ role: "system", content: instructions }, { role: "user", content: prompt }],
    options: { temperature: 0, num_ctx: NUM_CTX, num_predict: NUM_PREDICT },
    ...(model.startsWith("gpt-oss:") ? { think: "low" } : {}) }, deadline);
  if (!isRecord(response) || remote(response) || response.model !== model ||
      response.done !== true || response.done_reason !== "stop" ||
      response.message?.role !== "assistant" || typeof response.message.content !== "string" ||
      response.message.tool_calls?.length) fail("incomplete-local-generation");
  const metrics = {};
  for (const field of REPORTED_COUNTS) {
    if (!Number.isSafeInteger(response[field]) || response[field] < 0) fail("invalid-provider-metrics");
    metrics[field] = response[field];
  }
  if (metrics.eval_count < 1 || metrics.eval_count > NUM_PREDICT ||
      metrics.prompt_eval_count < 1 || metrics.prompt_eval_count + metrics.eval_count > NUM_CTX) fail("reported-token-limit");
  // Detect mutable tag changes during the request; does not authenticate the server.
  verifyTag(await request("/api/tags", undefined, deadline), model, digest);
  const batch = validateBatch(response.message.content, input.actionBudget);
  return { batch, receipt: { version: 1, model, digest, ...metrics } };
}

async function readInput() {
  let size = 0;
  const chunks = [];
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_INPUT) fail("adapter-input-limit");
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { fail("invalid-adapter-input"); }
}

function runOllamaTrial({ scenario, seed, model, digest, employmentProfile, businessProfile, actionBudget, totalMs = 3600000, perMonthMs = 50000 }) {
  checkIdentity(model, digest);
  const totals = Object.fromEntries(REPORTED_COUNTS.map(key => [key, 0]));
  let receipts = 0;
  let guardFailure = null;
  const result = runSubprocessTrial({ scenario, seed, employmentProfile, businessProfile, actionBudget, command: process.execPath,
    args: [__filename, "decide", model, digest], totalMs, perMonthMs, trustedModelOutput: true,
    collectFailure(stderr) {
      const diagnostic = JSON.parse(stderr);
      if (isRecord(diagnostic) && Object.keys(diagnostic).length === 2 && diagnostic.version === 1 &&
          GUARD_CODES.has(diagnostic.guard)) guardFailure = diagnostic.guard;
    },
    collectReceipt(stderr) {
      const receipt = JSON.parse(stderr);
      if (!isRecord(receipt) || Object.keys(receipt).length !== REPORTED_COUNTS.length + 3 ||
          receipt.version !== 1 || receipt.model !== model || receipt.digest !== digest ||
          REPORTED_COUNTS.some(key => !Number.isSafeInteger(receipt[key]) || receipt[key] < 0 ||
            !Number.isSafeInteger(totals[key] + receipt[key])) ||
          receipt.eval_count < 1 || receipt.eval_count > NUM_PREDICT ||
          receipt.prompt_eval_count < 1 || receipt.prompt_eval_count + receipt.eval_count > NUM_CTX) fail("invalid-adapter-receipt");
      for (const key of REPORTED_COUNTS) totals[key] += receipt[key];
      receipts++;
    } });
  return { ...result, adapter: { protocol: "ollama-local-v4", model, digest, guardFailure,
    numPredict: NUM_PREDICT, numCtx: NUM_CTX, requestMs: REQUEST_MS, receipts,
    reportedAcceptedGenerationMetrics: totals } };
}

async function main(args) {
  const [mode, ...rest] = args;
  if (mode === "decide" && rest.length === 2) {
    const result = await decide(await readInput(), ...rest);
    process.stderr.write(JSON.stringify(result.receipt) + "\n");
    process.stdout.write(JSON.stringify(result.batch) + "\n");
  } else if (mode === "trial" && rest.length >= 4 && /^\d+$/.test(rest[1])) {
    let options;
    try { options = parseTrialOptions(rest.slice(4)); }
    catch { fail("invalid-adapter-command"); }
    const result = runOllamaTrial({ scenario: rest[0], seed: Number(rest[1]), model: rest[2], digest: rest[3], ...options });
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    if (result.status !== "complete") process.exitCode = 1;
  } else fail("invalid-adapter-command");
}
if (require.main === module) main(process.argv.slice(2)).catch(error => {
  // No raw model output, local server error, prompt or filesystem data leaked.
  const guard = error instanceof AdapterFailure && GUARD_CODES.has(error.code) ? error.code : "unclassified";
  process.stderr.write(JSON.stringify({ version: 1, guard }) + "\n");
  process.exitCode = 1;
});
module.exports = { runOllamaTrial };
