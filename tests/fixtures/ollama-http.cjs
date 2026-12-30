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
      if (mode === "late-projection") {
        const original = require("./late-portfolio.cjs").lateObservation();
        const projected = input.observation;
        assert.equal(projected.monthsElapsed, 239);
        assert.ok(Buffer.byteLength(body.messages[1].content) <= 24 * 1024);
        assert.deepEqual(Object.keys(projected.portfolio), Object.keys(original.portfolio));
        for (const [id, holding] of Object.entries(original.portfolio)) {
          const { lots, ...aggregate } = holding;
          const { lotSummary, ...projectedAggregate } = projected.portfolio[id];
          assert.deepEqual(projectedAggregate, aggregate);
          for (const [age, eligible] of [
            ["longTerm", lots.filter(lot => original.monthsElapsed - lot.boughtAt >= 12)],
            ["shortTerm", lots.filter(lot => original.monthsElapsed - lot.boughtAt < 12)]
          ]) {
            const sum = field => eligible.reduce((total, lot) => total + lot[field], 0);
            assert.deepEqual(lotSummary[age], { count: eligible.length, units: sum("units"), costBasis: sum("costBasis") });
          }
          assert.equal(lots.length, lotSummary.longTerm.count + lotSummary.shortTerm.count);
        }
        const settled = Object.values(original.taxes).filter(t => t.settled).sort((a, b) => a.year - b.year);
        const retained = Object.values(original.taxes).filter(t => !t.settled || t.year === settled.at(-1).year);
        assert.deepEqual(projected.taxes, Object.fromEntries(retained.map(t => [t.year, t])));
        const older = settled.slice(0, -1);
        assert.equal(projected.olderSettledTaxes.count, older.length);
        assert.equal(projected.olderSettledTaxes.firstYear, older[0].year);
        assert.equal(projected.olderSettledTaxes.lastYear, older.at(-1).year);
        for (const field of ["wages", "business", "dividends", "interest", "shortGains", "longGains", "depreciation",
          "withheld", "estimatedPaid", "liability", "balance"]) {
          assert.equal(projected.olderSettledTaxes.totals[field], older.reduce((total, t) => total + t[field], 0));
        }
        for (const field of ["businesses", "properties", "loans", "derivatives", "opportunities", "availableDeals",
          "netWorth", "cash", "marginLoan", "margin", "stats", "prices", "assets", "pendingEvent", "pendingOutcome"]) {
          assert.deepEqual(projected[field], original[field], field);
        }
      }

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
      const actions = mode === "dca" ? ["vti", "gold", "quality", "tbill"].map(id => ({ name: "buyAsset", args: [id, 100] })) :
        input.observation.monthsElapsed === 0 ? [{ name: "buyAsset", args: ["vti", 100] },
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
