"use strict";

// The trusted evaluator owns these files. This assembles receipts; it neither
// runs policy commands nor authenticates receipt contents.
const fs = require("node:fs");
const { campaignSha256, compareReceipts } = require("./benchmark-compare.js");

function validatePlan(plan, expected) {
  if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected))
    throw new Error("Invalid expected campaign fingerprint.");
  if (campaignSha256(plan) !== expected) throw new Error("Campaign fingerprint mismatch.");
  if (!plan.policies.every(p => Array.isArray(p.receipts) && p.receipts.length === 0))
    throw new Error("Start with a plan containing empty receipts arrays.");
}

function assembleBundle(plan, entries, expected) {
  validatePlan(plan, expected);
  const policies = plan.policies.map(p => ({ id: p.id,
    ...(Object.hasOwn(p, "modelIdentity") ? { modelIdentity: { ...p.modelIdentity } } : {}), receipts: [] }));
  const byId = new Map(policies.map(p => [p.id, p]));
  for (const { policy, receipt } of entries) {
    const target = byId.get(policy);
    if (!target) throw new Error("Unknown policy in receipt list.");
    target.receipts.push(receipt);
  }
  const bundle = { ...plan, policies };
  // Run the same complete comparability gate used for ranking before emitting
  // anything. Every planned case must have one complete receipt per policy.
  compareReceipts(bundle, expected);
  const order = new Map(plan.cases.map((c, i) => [JSON.stringify([
    c.scenario, c.seed, c.employmentProfile ?? null, c.businessProfile ?? null
  ]), i]));
  for (const p of policies) p.receipts.sort((a, b) =>
    order.get(JSON.stringify([a.scenario, a.seed, a.employmentProfile ?? null, a.businessProfile ?? null])) -
    order.get(JSON.stringify([b.scenario, b.seed, b.employmentProfile ?? null, b.businessProfile ?? null])));
  return bundle;
}

if (require.main === module) {
  try {
    const [planPath, flag, expected, ...args] = process.argv.slice(2);
    if (!planPath || flag !== "--expect-campaign" || !args.length || args.length % 3 !== 0 ||
        args.some((arg, i) => i % 3 === 0 && arg !== "--receipt"))
      throw new Error("Usage: node benchmark-bundle.js PLAN.json --expect-campaign SHA256 --receipt POLICY RECEIPT.json [--receipt POLICY RECEIPT.json ...]");
    const read = (path, label) => {
      try { return JSON.parse(fs.readFileSync(path, "utf8")); }
      catch { throw new Error("Unable to read valid JSON for " + label + "."); }
    };
    const plan = read(planPath, "plan");
    validatePlan(plan, expected);
    const entries = [];
    for (let i = 0; i < args.length; i += 3) {
      if (!plan.policies.some(p => p.id === args[i + 1])) throw new Error("Unknown policy in receipt list.");
      entries.push({ policy: args[i + 1], receipt: read(args[i + 2], "receipt " + (i / 3 + 1)) });
    }
    process.stdout.write(JSON.stringify(assembleBundle(plan, entries, expected), null, 2) + "\n");
  } catch (error) {
    process.stderr.write("Bundle refused: " + error.message + "\n");
    process.exitCode = 1;
  }
}
module.exports = { assembleBundle };
