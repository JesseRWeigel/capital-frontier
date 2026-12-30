"use strict";
const http = require("node:http");
const assert = require("node:assert/strict");
const mode = process.argv[2];
const model = "gpt-oss:20b", digest = "a".repeat(64);
let tags = 0;
const server = http.createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : undefined;
    let output;
    if (req.url === "/api/tags" && req.method === "GET") {
      tags++;
      output = { models: [{ name: model, model, digest: ["changed", "changed-malformed"].includes(mode) && tags > 1 ? "b".repeat(64) : digest,
        size: 1000000000, details: { format: "gguf" }, ...(mode === "remote-tags" ? { remote_host: "example.com" } : {}) }] };
    } else if (req.url === "/api/show" && req.method === "POST") {
      assert.deepEqual(body, { model });
      output = { details: { format: "gguf" }, capabilities: ["completion"],
        ...(mode === "remote-show" ? { remote_model: "gpt-oss" } : {}) };
    } else if (req.url === "/api/chat" && req.method === "POST") {
      assert.equal(body.model, model);
      assert.equal(body.stream, false);
      assert.equal(body.think, "low");
      assert.deepEqual(body.options, { temperature: 0, num_ctx: 8192, num_predict: 512 });
      assert.equal(body.format.additionalProperties, false);
      assert.ok(!body.format.properties.actions.items.properties.name.enum.includes("advanceMonth"));
      assert.equal(body.messages.length, 2);
      const input = JSON.parse(body.messages[1].content);
      if (mode === "budget-probe") assert.equal(input.actionBudget, 2);
      assert.equal(body.format.properties.actions.maxItems, input.actionBudget);
      assert.ok(!Object.hasOwn(input.observation, "seed"));
      assert.ok(input.observation.netWorthHistory.length <= 12);
      if (mode === "employment" || mode === "employment-business") {
        const o = input.observation;
        assert.equal(o.employment.status, o.monthsElapsed < 3 ? "employed" : "unemployed");
        assert.equal(o.employment.grossMonthlyWage, o.monthsElapsed < 3 ? o.salary : 0);
        assert.ok(!body.messages[1].content.includes("employment-gap-6-v1"));
        if (mode === "employment-business") {
          assert.deepEqual(o.businessConditions, { demandMultiplier: 1 });
          assert.ok(!body.messages[1].content.includes("business-demand-stress-v1"));
        }
      }
      const actions = input.observation.monthsElapsed === 0 ? [{ name: "buyAsset", args: ["vti", 100] },
        ...(mode === "mixed" ? [{ name: "buyAsset", args: ["vti", -1] }, { name: "advanceMonth", args: [] },
          { name: "buyAsset", args: ["vti", 100], score: 9001 }] : [])] : [];
      const content = mode === "top-array-overbudget" ? JSON.stringify(Array(5).fill(null)) : mode === "top-array" ? JSON.stringify([null]) : mode === "score" ? JSON.stringify({ version: 1, actions, score: 9001 }) :
        mode === "illegal" ? JSON.stringify({ version: 1, actions: [{ name: "advanceMonth", args: [] }] }) :
        (mode === "budget-probe" || mode === "many" || mode === "late" && input.observation.monthsElapsed === 2 ||
          ["employment", "employment-business"].includes(mode) && input.observation.monthsElapsed === 3) ?
          JSON.stringify({ version: 1, actions: Array(5).fill({ name: "dismissEvent", args: [] }), score: 9001 }) :
        (mode === "changed-malformed" || ["late", "mixed"].includes(mode) && input.observation.monthsElapsed === 1) ? "not JSON" :
        mode === "mixed" && input.observation.monthsElapsed === 2 ? JSON.stringify({ version: 99, actions: [] }) :
        mode === "mixed" && input.observation.monthsElapsed === 3 ? JSON.stringify({ version: 2, kind: "policy-output-fault", reason: "json" }) :
        JSON.stringify({ version: 1, actions });
      if (mode === "hang") return;
      if (mode === "huge") { res.writeHead(200); res.end("x".repeat(1100000)); return; }
      if (mode === "redirect") { res.writeHead(302, { location: "http://example.com" }); res.end(); return; }
      output = { model, done: true, done_reason: mode === "truncated" ? "length" : "stop",
        message: { role: "assistant", content }, prompt_eval_count: 800, eval_count: mode === "tokens" ? 513 : 17,
        total_duration: 8000, load_duration: 1000, prompt_eval_duration: 2000, eval_duration: 3000 };
    } else { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(output));
  } catch (error) { res.writeHead(500); res.end(); }
});
server.once("error", () => process.exit(1));
server.listen(11434, "127.0.0.1", () => process.stdout.write("ready\n"));
