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
  const employment = employmentProfile === undefined ? null :
    { unemployedMonths: 0, reducedWageMonths: 0, grossWages: 0 };
  recordMarketPath(hash, state);
  for (let month = 0; month < E.GAME_MONTHS; month++) {
    if (employment) {
      const current = E.benchmarkEmployment(state);
      if (current.status === "unemployed") employment.unemployedMonths++;
      if (current.status === "rehired") employment.reducedWageMonths++;
      employment.grossWages += current.grossMonthlyWage;
    }
    E.advanceMonth(state);
    recordMarketPath(hash, state);
  }
  if (employment) employment.grossWages = Math.round((employment.grossWages + Number.EPSILON) * 100) / 100;
  return { initialNetWorth, marketPathSha256: hash.digest("hex"), endingVtiPrice: state.prices.vti,
    employment };
}

module.exports = { recordMarketPath, replayMarketPath };
