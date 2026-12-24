"use strict";

const path = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");

let browser;

(async () => {
  const outputDir = path.join(__dirname, "screenshots");
  fs.mkdirSync(outputDir, { recursive: true });
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || "/usr/bin/google-chrome",
    headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--mute-audio"]
  });
  // Reproduce fractional orders using normal user controls, both desktop and
  // actual touch input. An exact full sell cannot leave stranded broker dust.
  for (const touch of [false, true]) {
    const context = await browser.newContext({ viewport: touch
      ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
      hasTouch: touch, isMobile: touch });
    await context.addInitScript(() => localStorage.setItem("capital-frontier-sound", "off"));
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", error => pageErrors.push(error.message));
    const click = (selector) => touch ? page.locator(selector).tap() : page.locator(selector).click();
    const persisted = () => page.evaluate(() => JSON.parse(localStorage.getItem("capital-frontier-save-v1")));
    await page.goto("http://127.0.0.1:4173", { waitUntil: "networkidle" });
    await click("#start-game");
    await click('[data-action="begin-plan"]');
    const trade = async () => click('[data-action="open-trade"][data-asset="vti"]');
    const order = async (amount) => {
      await page.locator("#trade-amount").fill(amount);
      await click('[data-action="submit-trade"]');
    };
    await trade(); await order("1234.56");
    await trade(); await click('[data-trade-side="sell"]');
    const max = page.locator('[data-quick-amount="max"]');
    await click('[data-quick-amount="max"]');
    assert.equal(await max.textContent(), "Sell all");
    assert.equal(await max.getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator("#trade-amount").inputValue(), "1233.56");
    await click('[data-action="submit-trade"]');
    assert.equal((await persisted()).portfolio.vti, undefined);
    await trade(); await order("1234.56");
    await trade(); await click('[data-trade-side="sell"]');
    await click('[data-quick-amount="max"]');
    await page.locator("#trade-amount").fill("1233");
    assert.equal(await max.getAttribute("aria-pressed"), "false");
    await click('[data-action="submit-trade"]');
    const partial = await persisted();
    assert.ok(partial.portfolio.vti.units > 0, "editing Sell all makes it an ordinary partial order");
    await trade(); await click('[data-trade-side="sell"]');
    await click('[data-quick-amount="max"]');
    await click('[data-action="submit-trade"]');
    const dustExit = await persisted();
    assert.equal(dustExit.portfolio.vti, undefined);
    assert.equal(dustExit.cash, partial.cash, "sub-dollar fee never creates negative proceeds");
    await page.reload({ waitUntil: "networkidle" });
    await click("#continue-game");
    assert.equal((await persisted()).portfolio.vti, undefined);
    assert.deepEqual(pageErrors, []);
    await context.close();
  }

  // A focused native button must receive Space, rather than advancing the
  // economy behind the user's back. The turn shortcut still works on the game.
  const keyboardContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const keyboardPage = await keyboardContext.newPage();
  await keyboardPage.goto("http://127.0.0.1:4173", { waitUntil: "networkidle" });
  await keyboardPage.locator("#start-game").click();
  const keyboardDate = () => keyboardPage.locator("#date-label").textContent();
  const firstMonth = await keyboardDate();
  await keyboardPage.evaluate(() => document.activeElement.blur());
  await keyboardPage.keyboard.press("Space");
  assert.equal(await keyboardDate(), firstMonth, "Space must not advance behind onboarding");
  assert.equal(await keyboardPage.locator("#onboarding-modal").isVisible(), true);
  await keyboardPage.locator('[data-action="begin-plan"]').focus();
  await keyboardPage.keyboard.press("Space");
  assert.equal(await keyboardPage.locator("#onboarding-modal").isVisible(), false, "Space activates the tutorial button");
  assert.equal(await keyboardPage.locator("#section-markets").evaluate(el => el.classList.contains("active")), true);
  assert.equal(await keyboardDate(), firstMonth, "Tutorial completion must not advance the economy");
  await keyboardPage.locator("#sound-toggle").focus();
  await keyboardPage.keyboard.press("Space");
  assert.equal(await keyboardPage.locator("#sound-toggle").getAttribute("aria-pressed"), "false", "Space activates sound toggle");
  assert.equal(await keyboardDate(), firstMonth, "Sound toggle must not advance the economy");
  const overviewButton = keyboardPage.locator('.section-tabs [data-tab-target="overview"]');
  await overviewButton.focus();
  await keyboardPage.keyboard.press("Space");
  assert.equal(await keyboardPage.locator("#section-overview").evaluate(el => el.classList.contains("active")), true);
  assert.equal(await keyboardDate(), firstMonth, "Keyboard navigation must not advance the economy");
  await keyboardPage.evaluate(() => document.activeElement.blur());
  await keyboardPage.keyboard.press("Shift+Space");
  assert.equal(await keyboardDate(), firstMonth, "Modified Space preserves ordinary browser behavior");
  await keyboardPage.keyboard.press("Space");
  assert.equal(await keyboardDate(), "Aug 2026", "Bare Space advances one month from the game background");
  await keyboardContext.close();

  const errors = [];
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => { if (message.type() === "error") errors.push(`console: ${message.text()}`); });
  await page.goto("http://127.0.0.1:4173", { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Capital Frontier", exact: true }).last().waitFor();
  await page.locator('[data-scenario="technologist"]').click();
  await page.getByRole("button", { name: "Begin in July 2026" }).click();
  await page.locator("#start-modal").waitFor({ state: "hidden" });
  await page.locator("#onboarding-modal").waitFor({ state: "visible" });
  if (await page.locator(".onboarding-steps li").count() !== 3) errors.push("onboarding does not show three concrete first steps");
  await page.locator('[data-action="begin-plan"]').click();
  await page.locator("#onboarding-modal").waitFor({ state: "hidden" });

  await page.locator('[data-action="open-trade"][data-asset="vti"]').click();
  await page.locator("#trade-amount").fill("1000");
  await page.locator('[data-action="submit-trade"]').click();
  await page.locator("#holdings-list .position-row b", { hasText: "VTI" }).waitFor();
  if (!await page.locator("#header-cash").isVisible()) errors.push("desktop cash header is not visible on Markets");
  if (await page.locator("#sound-toggle").getAttribute("aria-pressed") !== "true") errors.push("audio is not enabled by default");

  await page.locator('.section-tabs [data-tab-target="businesses"]').click();
  if (!await page.locator("#header-cash").isVisible()) errors.push("desktop cash header is not visible on Ventures");
  await page.locator('[data-action="buy-business"][data-business="detailing"]').click();
  await page.getByText("Operating company").waitFor();
  await page.locator('[data-action="advance"][data-months="3"]').click();
  if (await page.locator("#event-modal").isVisible()) await page.locator('[data-action="event-choice"][data-choice="hold"]').click();
  await page.locator('.section-tabs [data-tab-target="overview"]').click();
  if (!await page.locator("#objective-list").isVisible()) errors.push("dynamic objective list is not visible on Overview");

  let eventAudited = false;
  for (let index = 0; index < 7 && !eventAudited; index += 1) {
    await page.locator('[data-action="advance"][data-months="1"]').click();
    if (await page.locator("#event-modal").isVisible()) {
      if (!await page.locator("#event-context").textContent()) errors.push("event has no economic context");
      if (await page.locator("#event-effects-list .effect-chip").count() < 1) errors.push("event has no quantified effect chips");
      if (await page.locator("#event-financial-impact .impact-line").count() < 1) errors.push("event has no player-specific financial impact");
      const eventBox = await page.locator("#event-modal .event-panel").boundingBox();
      if (eventBox && eventBox.height > 970) errors.push(`event dialog exceeds desktop viewport (${eventBox.height}px)`);
      await page.screenshot({ path: path.join(outputDir, "event.png"), fullPage: false });
      eventAudited = true;
      await page.locator('[data-action="event-choice"][data-choice="pilot"]').click();
      if (!await page.locator("#project-panel").isVisible()) errors.push("funded event project is not visible on Overview");
    }
  }
  if (!eventAudited) errors.push("no event appeared by the scheduled March 2027 milestone");

  let outcomeAudited = false;
  for (let index = 0; index < 10 && !outcomeAudited; index += 1) {
    if (await page.locator("#outcome-modal").isVisible()) {
      if (!await page.locator("#outcome-profit").textContent()) errors.push("project outcome has no net result");
      await page.screenshot({ path: path.join(outputDir, "outcome.png"), fullPage: false });
      outcomeAudited = true;
      const outcomeMonth = await page.locator("#date-label").textContent();
      await page.evaluate(() => document.activeElement.blur());
      await page.keyboard.press("Space");
      assert.equal(await page.locator("#date-label").textContent(), outcomeMonth, "Space must not skip a project result");
      assert.equal(await page.locator("#outcome-modal").isVisible(), true);
      await page.locator('[data-action="dismiss-outcome"]').focus();
      await page.keyboard.press("Space");
      assert.equal(await page.locator("#outcome-modal").isVisible(), false, "Space activates the result dismissal button");
      assert.equal(await page.locator("#date-label").textContent(), outcomeMonth);
      break;
    }
    if (await page.locator("#event-modal").isVisible()) {
      await page.locator('[data-action="event-choice"][data-choice="hold"]').click();
    } else {
      await page.locator('[data-action="advance"][data-months="1"]').click();
    }
  }
  if (!outcomeAudited) errors.push("funded event project did not produce a visible outcome");
  if (await page.locator("#deal-grid .deal-card").count() !== 3) errors.push("quarterly Deal Board does not show three opportunities");
  const availableDeal = page.locator('#deal-grid [data-action="take-deal"]:not([disabled])').first();
  if (await availableDeal.count()) {
    await availableDeal.click();
    if (!await page.locator("#project-panel").isVisible()) errors.push("accepted Deal Board project is not visible in active projects");
  } else {
    errors.push("Deal Board has no affordable opportunity during smoke scenario");
  }

  const canvasPixels = await page.locator("#wealth-chart").evaluate((canvas) => {
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    let colored = 0;
    for (let i = 0; i < pixels.length; i += 16) if (pixels[i + 3] > 0) colored += 1;
    return colored;
  });
  if (canvasPixels < 100) errors.push(`wealth canvas is nearly blank (${canvasPixels} sampled pixels)`);
  const desktopOverflow = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  if (desktopOverflow.scroll > desktopOverflow.client + 1) errors.push(`desktop horizontal overflow ${desktopOverflow.scroll}/${desktopOverflow.client}`);
  await page.screenshot({ path: path.join(outputDir, "desktop.png"), fullPage: true });

  const mobile = await context.newPage();
  await mobile.setViewportSize({ width: 390, height: 844 });
  mobile.on("pageerror", (error) => errors.push(`mobile pageerror: ${error.message}`));
  await mobile.goto("http://127.0.0.1:4173", { waitUntil: "networkidle" });
  await mobile.getByRole("button", { name: "Continue saved game" }).click();
  await mobile.locator("#start-modal").waitFor({ state: "hidden" });
  await mobile.locator('.mobile-nav [data-tab-target="markets"]').click();
  await mobile.locator("#asset-table").waitFor();
  if (!await mobile.locator("#header-cash").isVisible()) errors.push("mobile cash header is not visible on Markets");
  if (!await mobile.locator("#mission-strip").isVisible()) errors.push("mobile current objective is not visible on Markets");
  const mobileOverflow = await mobile.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
  if (mobileOverflow.scroll > mobileOverflow.client + 1) errors.push(`mobile horizontal overflow ${mobileOverflow.scroll}/${mobileOverflow.client}`);
  await mobile.screenshot({ path: path.join(outputDir, "mobile.png"), fullPage: true });

  await browser.close();
  browser = null;
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify({ ok: true, canvasPixels, desktopOverflow, mobileOverflow, screenshots: outputDir }, null, 2));
  }
})().catch(async (error) => {
  if (browser) await browser.close();
  console.error(error);
  process.exitCode = 1;
});
