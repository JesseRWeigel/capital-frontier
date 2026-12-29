# Architecture

Capital Frontier is a static application with no production dependencies or build step.

## Files

- `index.html`: application structure, dialogs, navigation, and accessible labels
- `styles.css`: responsive desktop and mobile presentation
- `data.js`: asset, business, property, event, scenario, principle, and deal catalogs
- `engine.js`: deterministic simulation state and financial operations
- `app.js`: rendering, interaction dispatch, audio, charts, autosave, and browser integration
- `public/`: optimized game artwork
- `tests/engine.test.js`: Node-based model and invariant tests
- `tests/browser-smoke.cjs`: Playwright desktop/mobile workflow test

## Module format

`data.js` and `engine.js` use a small UMD wrapper. They attach to `window` in the browser and export through CommonJS under Node, allowing the same engine to run without bundling in production and without a DOM in tests.

## State

`EconEngine.createGame()` creates the authoritative state object. UI rendering reads from that state; actions mutate it through exported engine methods. The browser serializes state to `localStorage` after successful actions.

Seeded randomness is stored in `state.seed`. Every random draw advances the seed through a linear congruential generator.

## Rendering

The UI uses DOM templates and delegated event handling. Charts and sparklines use the Canvas 2D API. Sound effects and ambient music use the Web Audio API and begin after a user interaction to satisfy autoplay policies.

## Deployment

All asset references are relative, so the repository root can be served directly by GitHub Pages. `.nojekyll` prevents Jekyll processing. No secrets or server-side components are required.

## Testing

Run the simulation tests with:

```bash
npm test
```

The browser smoke test expects a server at `http://127.0.0.1:4173` and uses the locally installed Playwright package:

```bash
npm run serve
node tests/browser-smoke.cjs
```

## Running the employment-stress benchmark

The Node benchmark runner accepts an optional profile:

```bash
node benchmark-runner.js --employment-profile employment-gap-6-v1
node benchmark-subprocess.js bootstrap 113 --employment-profile employment-gap-12-v1 -- node tests/fixtures/benchmark-policy.cjs market
```

The trusted APIs also accept this argument:
`createBenchmarkSession(scenario, seed, employmentProfile)`,
`runTrial({scenario, seed, policy, employmentProfile})`,
`runBaselines(cases, actionBudget, employmentProfile)`, and
`runSubprocessTrial({scenario, seed, command, args, employmentProfile})`.
The local Ollama adapter accepts the same optional property, or
`node benchmark-ollama.js trial SCENARIO SEED MODEL DIGEST --employment-profile PROFILE`
for an explicitly pinned, already installed local model.

Omitting the profile preserves the original observation and receipt structures.
The opt-in profile is named in evaluator-side reports, not the policy request.
Compare matching market-path hashes and holdout seeds; source-aware policies
could know the published hypothetical schedules, so this is a paired stress
fixture rather than an adversarially hidden test. See the
[model details](SIMULATION_MODEL.md#optional-benchmark-employment-stress-v1).

The separately versioned demand stress factor uses `--business-profile
business-demand-stress-v1` or `business-control-v1` with the same three
Node CLI entry points and optional existing employment profile.
`createBenchmarkSession` and `runBaselines` accept an optional fourth
`businessProfile` positional parameter; the object-based trial adapters
accept `businessProfile` by name. No flags preserves the previous outputs.
See [business stress model](SIMULATION_MODEL.md#optional-benchmark-business-demand-stress-v1).

## Reproducing the ownership stress comparison

The trusted, offline comparison runner uses the same monthly transaction
scorer (four-action limit), but opts into evaluator-only ownership diagnostics.
Run the full published 252-trial grid, or a single matched 28-trial case:

```bash
node benchmark-ownership.js > ownership-report.json
node benchmark-ownership.js --scenario leveraged --seed 701
```

`runTrial({ scenario, seed, policy, reportOwnership: true })` also reports
ownership and liquidity for other trusted policies. The default trial,
subprocess and local-provider protocols remain unchanged. See [the report
semantics](SIMULATION_MODEL.md#matched-ownership-comparison-v1).
