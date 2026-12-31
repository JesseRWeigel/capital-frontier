"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const E = require("../engine.js");
const { createBenchmarkSession } = require("../benchmark.js");
const { runTrial, cashOnly } = require("../benchmark-runner.js");
const control = "business-control-v1";
const demand = "business-demand-stress-v1";
const read = session => JSON.parse(session.observe());
const step = (session, name, ...args) => JSON.parse(session.step(JSON.stringify({ name, args })));

function oneBusiness(id) {
  let launched = false;
  return ctx => {
    const o = JSON.parse(ctx.observe()), spec = o.businessTypes.find(b => b.id === id);
    if (!launched && spec && o.cash - spec.cost * 1.04 >= 6 * o.livingExpenses) {
      launched = JSON.parse(ctx.request(JSON.stringify({ name: "buyBusiness", args: [id] }))).ok;
    }
  };
}

test("opt-in no-op business control preserves every prior receipt including employment profile", () => {
  for (const employmentProfile of [undefined, "employment-gap-6-v1"]) {
    const base = runTrial({ scenario:"leveraged", seed:113, policy:oneBusiness("detailing"), employmentProfile });
    const paired = runTrial({ scenario:"leveraged", seed:113, policy:oneBusiness("detailing"), employmentProfile, businessProfile:control });
    assert.equal(paired.businessProfile,control);
    assert.equal(paired.terminal.businessStress.totalOperatingLoss,0);
    assert.equal(paired.terminal.businessStress.forcedWindDowns,0);
    delete paired.businessProfile;
    delete paired.terminal.businessStress;
    assert.deepEqual(paired,base);
  }
});

test("current-only demand, operating losses and carrying marks; no-op with no business", () => {
  const stressed = createBenchmarkSession("bootstrap", 229, undefined, demand);
  const ordinary = createBenchmarkSession("bootstrap", 229);
  assert.equal(step(stressed,"buyBusiness","detailing").ok,true);
  assert.equal(step(ordinary,"buyBusiness","detailing").ok,true);
  for(let month=0;month<36;month++){
    const before=read(stressed);
    const expected=month<12?1:month<24?0.45:0.45+(month-24)*0.55/12;
    assert.deepEqual(before.businessConditions,{demandMultiplier:expected});
    for(const key of ["businessProfile","benchmarkBusinessProfile","benchmarkBusinessStats","businessStress","seed"])assert.equal(Object.hasOwn(before,key),false);
    step(stressed,"advanceMonth");step(ordinary,"advanceMonth");
    const after=read(stressed), plain=read(ordinary);
    if(month===0){
      assert.equal(after.businesses[0].utilization,0.35);
      assert.ok(after.businesses[0].lastProfit<0);
      assert.ok(after.businesses[0].markedValue<plain.businesses[0].markedValue);
      assert.equal(after.stats.businessProfit,after.businesses[0].lastProfit);
    }
    assert.deepEqual(after.metrics,plain.metrics);
    assert.deepEqual(after.prices,plain.prices);
    assert.equal(after.pendingEvent?.title,plain.pendingEvent?.title);
  }
  const noBiz=runTrial({scenario:"bootstrap",seed:229,policy:cashOnly,businessProfile:demand});
  const base=runTrial({scenario:"bootstrap",seed:229,policy:cashOnly});
  delete noBiz.businessProfile; delete noBiz.terminal.businessStress;
  assert.deepEqual(noBiz,base);
});

test("closure requires losses and negative funding, charges a real cost, and removes future earnings",()=>{
  const s=E.createBenchmarkGame("bootstrap",113,undefined,demand);
  for(let m=0;m<12;m++)E.advanceMonth(s);
  assert.ok(E.buyBusiness(s,"detailing").ok);
  // Force an underfunded test fixture only; policy cannot directly mutate state.
  s.cash=-25000;
  for(let m=0;m<6;m++)E.advanceMonth(s);
  assert.equal(s.businesses.length,0);
  assert.equal(s.benchmarkBusinessStats.forcedWindDowns,1);
  assert.ok(s.benchmarkBusinessStats.windDownCosts>0);
  assert.equal(s.benchmarkBusinessStats.operatingLossMonths,6);
  const profit=s.stats.businessProfit;
  E.advanceMonth(s);
  assert.equal(s.stats.businessProfit,profit);
  assert.equal(s.benchmarkBusinessStats.forcedWindDowns,1);
});

test("holdout paired ownership policies face the same exogenous market yet reveal operating losses",()=>{
  for(const seed of [113,229,701]){
    const base=runTrial({scenario:"leveraged",seed,policy:oneBusiness("saas"),businessProfile:control});
    const stress=runTrial({scenario:"leveraged",seed,policy:oneBusiness("saas"),businessProfile:demand});
    const detail=runTrial({scenario:"leveraged",seed,policy:oneBusiness("detailing"),businessProfile:demand});
    assert.equal(stress.marketPathSha256,base.marketPathSha256);
    assert.equal(detail.marketPathSha256,base.marketPathSha256);
    assert.ok(stress.terminal.businessStress.totalOperatingLoss>0);
    assert.ok(detail.terminal.businessStress.totalOperatingLoss>0);
    assert.ok(stress.terminal.businessStress.worstMonthEndCash<base.terminal.businessStress.worstMonthEndCash);
  }
});

test("invalid profile rejected and external CLI transports both profiles, not their selectors",()=>{
  for(const profile of [null,"","constructor","__proto__","business-stress-v2",{}]){
    assert.throws(()=>createBenchmarkSession("bootstrap",113,undefined,profile),/Unknown benchmark business profile/);
  }
  const child=spawnSync(process.execPath,[join(__dirname,"..","benchmark-subprocess.js"),"bootstrap","113","--business-profile",demand,"--employment-profile","employment-control-v1","--",process.execPath,"-e",
  'const x=JSON.parse(require("node:fs").readFileSync(0,"utf8"));if(!x.observation.businessConditions||!x.observation.employment||JSON.stringify(x).includes("business-demand-stress-v1"))process.exit(1);process.stdout.write(JSON.stringify({version:1,actions:[]}));'],{encoding:"utf8",timeout:120000});
  assert.equal(child.status,0,child.stderr||child.stdout);
  const result=JSON.parse(child.stdout);
  assert.equal(result.businessProfile,demand);
  assert.deepEqual(result.trial,runTrial({scenario:"bootstrap",seed:113,policy:cashOnly,businessProfile:demand,employmentProfile:"employment-control-v1"}));
});

test("operating setbacks reduce actual taxable distributions, reinvestment and loss diagnostics", () => {
  for (const profile of [undefined, demand]) {
    const s = E.createBenchmarkGame("bootstrap", 250, undefined, profile);
    assert.equal(E.buyBusiness(s, "detailing").ok, true);
    const owned = s.businesses[0];
    const beforeBasis = owned.basis;
    const beforeCash = s.cash;
    const baseline = E.createBenchmarkGame("bootstrap", 250, undefined, profile);
    // Benchmark separates the market path from player-specific business random draws.
    E.advanceMonth(baseline);
    E.advanceMonth(s);
    const setback = s.log.find(l => l.title.includes("operating setback"));
    assert.ok(setback && setback.amount < -4000);
    const actualDistribution = s.cash - beforeCash - (baseline.cash - E.createBenchmarkGame("bootstrap", 250, undefined, profile).cash);
    assert.ok(actualDistribution < -2500);
    assert.ok(Math.abs(owned.lastProfit - actualDistribution) < 0.01);
    assert.ok(Math.abs(owned.lifetimeProfit - actualDistribution) < 0.01);
    assert.ok(Math.abs(s.stats.businessProfit - actualDistribution) < 0.01);
    assert.ok(Math.abs(s.taxes[2026].business - actualDistribution) < 0.01);
    assert.equal(owned.basis, beforeBasis, "a loss month cannot reinvest nonexistent profits");
    if (profile === demand) {
      assert.equal(owned.lossStreak, 1);
      assert.equal(s.benchmarkBusinessStats.operatingLossMonths, 1);
      assert.ok(Math.abs(s.benchmarkBusinessStats.totalOperatingLoss + actualDistribution) < 0.01);
    }
  }
});
