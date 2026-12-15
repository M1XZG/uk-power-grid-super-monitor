const test = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("node:url");
const path = require("node:path");
const { chromium } = require("playwright");
const C = require("../src/core.js");

const file = pathToFileURL(path.resolve(__dirname, "../index.html")).href;

function fixture(url) {
  const now = new Date(Date.now() - 300000).toISOString();
  const future = new Date(Date.now() + 1800000).toISOString();
  if (url.pathname.endsWith("/FUELINST")) return { data: Object.keys({ ...C.FUEL, ...C.LINKS }).map(fuelType => ({
    fuelType, generation: ({ WIND: 10000, CCGT: 5000, PS: -500, INTFR: -1000 })[fuelType] ?? 0, startTime: now
  })) };
  if (url.pathname.endsWith("/frequency")) return { data: [
    { measurementTime: now, frequency: 49.987 }, { measurementTime: future, frequency: 50.013 }
  ] };
  if (url.pathname.endsWith("/demand/outturn/stream")) return { data: [
    { startTime: now, initialDemandOutturn: 16000, initialTransmissionSystemDemandOutturn: null }
  ] };
  if (url.pathname.endsWith("/day-ahead/latest")) return { data: [
    { startTime: future, publishTime: now, nationalDemand: 17000, boundary: "N" }
  ] };
  if (url.pathname.endsWith("/market-index")) return { data: [
    { startTime: now, dataProvider: "APXMIDP", price: -20, volume: 100 }
  ] };
  if (url.pathname.endsWith("/intensity")) return { data: [
    { from: now, to: future, intensity: { actual: null, forecast: 95, index: "low" } }
  ] };
  if (url.pathname.endsWith("/fw24h")) return { data: [
    { from: now, intensity: { forecast: 95 } }, { from: future, intensity: { forecast: 70 } }
  ] };
  if (url.pathname.endsWith("/regional")) return { data: [
    { from: now, regions: [{ shortname: "North Scotland", intensity: { forecast: 10, index: "very low" } }] }
  ] };
  if (url.hostname === "api.neso.energy") return { success: true, result: { records: [
    { DATETIME: now, GAS: 5000, WIND: 10000, WIND_EMB: 2000, SOLAR: null,
      NUCLEAR: 3000, GENERATION: 20000, HYDRO: 0, BIOMASS: 0, COAL: 0, IMPORTS: 0, STORAGE: 0, OTHER: 0 }
  ] } };
  throw new Error("Unexpected test URL: " + url);
}

test("standalone file mode, partial failure, snapshot replay and narrow-screen access", { timeout: 90000 }, async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    let fail = false, calls = 0;
    await page.route("https://**/*", async route => {
      calls++;
      if (fail) return route.abort("failed");
      await route.fulfill({ json: fixture(new URL(route.request().url())),
        headers: { "Access-Control-Allow-Origin": "*" } });
    });
    await page.goto(file);
    await page.waitForFunction(() => !document.querySelector("#refresh").disabled);
    assert.match(await page.locator("#status").innerText(), /10\/12 feeds/);
    assert.match(await page.locator("#kpis").innerText(), /14\.5 GW/);
    assert.match(await page.locator("#demand").innerText(), /Transmission System Demand: Unavailable/);
    assert.match(await page.locator("#embedded").innerText(), /Unavailable/);
    assert.match(await page.locator("#links").innerText(), /-1\.000/);
    assert.match(await page.locator("#intensity").innerText(), /forecast \(actual not yet published\)/);
    assert.match(await page.locator("#gasSummary").innerText(), /optional local helper/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.equal(await page.locator('.table-wrapper:not([tabindex="0"])').count(), 0);
    assert.ok(await page.locator("svg.chart .chart-area").count() > 0);
    assert.ok(await page.locator("svg.chart .chart-point").count() > 0);
    assert.equal(await page.locator("#frequency svg.chart").getAttribute("role"), "img");
    const frequencyPath = await page.locator("#frequency .chart-line").getAttribute("d");
    assert.equal((frequencyPath.match(/M/g) || []).length, 2, "gaps must not be joined");
    assert.equal(await page.locator("#frequency .chart-point").count(), 2, "isolated observations remain visible");
    await page.locator("#frequency details summary").click();
    assert.match(await page.locator("#frequency table").innerText(), /49\.987/);
    assert.match(await page.locator("#frequency table").innerText(), /50\.013/);
    assert.match(await page.locator("#embedded").innerText(), /Unavailable/);
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await page.locator(".chart-plot").first().evaluate(el => getComputedStyle(el).animationName), "none");
    assert.equal(await page.locator(".bar-fill").first().evaluate(el => getComputedStyle(el).animationName), "none");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    assert.equal(await page.locator(".chart-plot").first().evaluate(el => getComputedStyle(el).animationName), "chart-appear");
    assert.equal(await page.locator(".bar-fill").first().evaluate(el => getComputedStyle(el).animationName), "chart-appear");
    await page.locator("#theme").selectOption("auto");
    await page.emulateMedia({ colorScheme: "dark" });
    const dark = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg"));
    await page.emulateMedia({ colorScheme: "light" });
    const light = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--bg"));
    assert.notEqual(dark, light);
    fail = true;
    await page.locator("#refresh").click();
    await page.waitForFunction(() => !document.querySelector("#refresh").disabled);
    assert.match(await page.locator("#feedHealth").innerText(), /Cached; refresh failed/);
    assert.match(await page.locator("#mix").innerText(), /CACHED RESPONSE/);
    assert.match(await page.locator("#kpis").innerText(), /14\.5 GW/);
    const snapshot = {
      version: 1, range: "1", feeds: {
        intensity: { fetchedAt: "2020-01-01T12:00Z", data: { data: [
          { from: "2020-01-01T11:30Z", intensity: { actual: 123, forecast: 140, index: "<img src=x onerror=alert(1)>" } }
        ] } },
        carbonForecast: { fetchedAt: "2020-01-01T12:00Z", data: { data: [
          { from: "2020-01-01T12:30Z", intensity: { forecast: 140 } }
        ] } }
      }
    };
    const beforeImport = calls;
    await page.locator("#import").setInputFiles({
      name: "test-snapshot.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(snapshot))
    });
    await page.waitForFunction(() => document.querySelector("#status").textContent.includes("IMPORTED SNAPSHOT"));
    assert.match(await page.locator("#intensity").innerText(), /2020/);
    assert.equal(await page.locator("#intensity img").count(), 0);
    assert.match(await page.locator("#carbonForecast").innerText(), /2020/);
    assert.equal(calls, beforeImport);
    assert.equal(await page.locator("#refresh").isDisabled(), true);
    assert.equal(await page.locator("#range").isDisabled(), true);
    const downloadEvent = page.waitForEvent("download");
    await page.locator("#export").click();
    const download = await downloadEvent;
    assert.match(download.suggestedFilename(), /^grid-monitor-/);
    await download.delete();
    await page.locator("#import").setInputFiles({
      name: "empty.json", mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify({ version: 1, feeds: {} }))
    });
    await page.waitForFunction(() => document.querySelector("#status").textContent.includes("Snapshot import failed"));
    assert.doesNotMatch(await page.locator("#kpis").innerText(), /123 gCO₂/);
    assert.match(await page.locator("#kpis").innerText(), /Unavailable/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("live file:// feeds keep browser security enabled", { skip: !process.env.GRID_LIVE, timeout: 150000 }, async () => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || undefined });
  try {
    const page = await browser.newPage();
    await page.goto(file);
    await page.waitForFunction(() => !document.querySelector("#refresh").disabled, null, { timeout: 120000 });
    const status = await page.locator("#status").innerText();
    console.log("Live standalone result:", status);
    console.log(await page.locator("#feedHealth").innerText());
    assert.match(status, /10\/12 feeds retrieved/);
  } finally { await browser.close(); }
});
