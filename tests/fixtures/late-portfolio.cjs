"use strict";
const assert = require("node:assert/strict");
const { createBenchmarkSession } = require("../../benchmark.js");

function lateObservation() {
  const session = createBenchmarkSession("bootstrap", 42);
  const action = (name, ...args) => {
    const outcome = JSON.parse(session.step(JSON.stringify({ name, args })));
    assert.equal(outcome.ok, true, outcome.message);
  };
  for (let month = 0; month < 239; month++) {
    for (const id of ["vti", "gold", "quality", "tbill"]) action("buyAsset", id, 100);
    action("advanceMonth");
  }
  action("sellAsset", "vti", 25); // A partial FIFO lot, not just equal-sized purchases.
  action("buyBusiness", "detailing");
  action("takeLoan", 5000);
  action("openOption", "vti", "call", 250);
  return JSON.parse(session.observe());
}

module.exports = { lateObservation };
