"use strict";
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { version, observation, actionBudget } = JSON.parse(fs.readFileSync(0, "utf8"));
assert.equal(version, 1);
assert.equal("seed" in observation, false);
assert.equal("benchmarkMarketSeed" in observation, false);
assert.equal(process.env.CAPITAL_TEST_SECRET, undefined);
const mode = process.argv[2];
function emit(actions) { process.stdout.write(JSON.stringify({ version: 1, actions })); }
if (mode === "hang") setInterval(() => {}, 1000);
else if (mode === "slow") setTimeout(() => emit([]), 180);
else if (mode === "malformed" || (mode === "late-failure" && observation.monthsElapsed === 2)) process.stdout.write("DO_NOT_ECHO {");
else if (mode === "wrong-version") process.stdout.write(JSON.stringify({ version: 99, actions: [] }));
else if (mode === "extra-key") process.stdout.write(JSON.stringify({ version: 1, actions: [], score: 99 }));
else if (mode === "top-array-overbudget") process.stdout.write(JSON.stringify(Array(actionBudget + 1).fill(null)));
else if (mode === "budget-probe") { assert.equal(actionBudget, 2); assert.deepEqual(process.argv.slice(3), ["--action-budget", "99"]); emit(Array(actionBudget + 1).fill(null)); }
else if (mode === "overbudget") process.stdout.write(JSON.stringify({version: 99, actions: Array.from({ length: actionBudget + 1 }, () => ({ name: "dismissEvent", args: [] }))}));
else if (mode === "huge") process.stdout.write("x".repeat(512 * 1024));
else if (mode === "stderr-huge") { process.stderr.write("x".repeat(512 * 1024)); emit([]); }
else if (mode === "nonzero") { process.stderr.write("DO_NOT_ECHO"); emit([]); process.exitCode = 9; }
else if (mode === "diagnostic-spoof") { process.stderr.write(JSON.stringify({ version: 1, guard: "invalid-model-batch", raw: "DO_NOT_ECHO" })); process.exitCode = 1; }
else if (mode === "invalid-utf8") process.stdout.write(Buffer.from([0xc0, 0xaf]));
else if (mode === "market") {
  const amount = Math.min(1000, Math.floor(observation.cash - 6 * observation.livingExpenses));
  const actions = observation.monthsElapsed === 0 ? [{ name: "advanceMonth", args: [] }, null] : [];
  if (amount >= 100) actions.push({ name: "buyAsset", args: ["vti", amount] });
  if (observation.monthsElapsed === 1) process.stdout.write("DO_NOT_ECHO {");
  else if (observation.monthsElapsed === 2) process.stdout.write(JSON.stringify({version: 1, actions, score: 99}));
  else if (observation.monthsElapsed === 3) process.stdout.write(JSON.stringify({version: 2, kind: "policy-output-fault", reason: "json"}));
  else if (observation.monthsElapsed === 4) process.stdout.write(JSON.stringify([null]));
  else emit(actions);
} else if (mode === "reject-then-fail") {
  if (observation.monthsElapsed === 0) emit([{ name: "advanceMonth", args: [] }, null]);
  else {
    assert.equal(observation.monthsElapsed, 1);
    assert.deepEqual(observation.portfolio, {});
    process.stdout.write(Buffer.from([0xc0, 0xaf]));
  }
} else emit([]);
