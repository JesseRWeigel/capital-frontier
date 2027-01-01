"use strict";

const { createHash } = require("node:crypto");
const E = require("./engine.js");

// Public path fields are independent of policy decisions in current benchmark
// campaigns. Exclude private accounting and player-dependent event IDs/choices.
function recordMarketPath(hash, observation) {
  hash.update(JSON.stringify([
    observation.monthsElapsed, observation.metrics, observation.prices,
    observation.modifiers, observation.pendingEvent?.title ?? null
  ]) + "\n");
}

// Replay only the declared exogenous model and opening state. No policy code,
// subprocess, model inference, transcript, or claim of outcome authentication.
function replayMarketPath({ scenario, seed, employmentProfile, businessProfile }) {
  const state = E.createBenchmarkGame(scenario, seed, employmentProfile, businessProfile);
  const initialNetWorth = E.netWorth(state);
  const hash = createHash("sha256");
  recordMarketPath(hash, state);
  for (let month = 0; month < E.GAME_MONTHS; month++) {
    E.advanceMonth(state);
    recordMarketPath(hash, state);
  }
  return { initialNetWorth, marketPathSha256: hash.digest("hex"), endingVtiPrice: state.prices.vti };
}

module.exports = { recordMarketPath, replayMarketPath };
