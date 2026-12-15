const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../src/core.js");

test("latest observation wins regardless of response order; revisions replace duplicates", () => {
  const common = { fuelType: "CCGT", startTime: "2026-03-29T01:00:00Z" };
  const snapshot = C.fuelSnapshot({ data: [
    { ...common, publishTime: "2026-03-29T01:10:00Z", generation: 200 },
    { ...common, publishTime: "2026-03-29T01:05:00Z", generation: 100 },
    { fuelType: "WIND", startTime: "2026-03-29T00:55:00Z", generation: 900 }
  ] });
  assert.equal(snapshot.reportedGeneration, 200);
  assert.equal(snapshot.generation, null);
  assert.equal(snapshot.fuels.length, 1);
});

test("interconnector signs are retained and storage is not duplicated as battery output", () => {
  const snapshot = C.fuelSnapshot([
    ...[["CCGT", 100], ["OTHER", 50], ["PS", 10], ["INTFR", 80], ["INTGRNL", -20]]
      .map(([fuelType, generation]) => ({ fuelType, generation, startTime: "2026-01-01T00:00:00Z" }))
  ]);
  assert.equal(snapshot.reportedGeneration, 160);
  assert.equal(snapshot.reportedImports, 60);
  assert.equal(snapshot.imports, null);
  assert.equal(snapshot.links.find(l => l.code === "INTGRNL").mw, -20);
  assert.equal(snapshot.fuels.find(f => f.code === "OTHER").mw, 50);
  assert.equal(snapshot.fuels.some(f => f.code === "BATTERY"), false);
});

test("totals require complete categories, with explicit zeroes valid", () => {
  const data = Object.keys({ ...C.FUEL, ...C.LINKS }).map(fuelType => ({
    fuelType, startTime: "2026-01-01T00:00:00Z", generation: fuelType === "CCGT" ? 100 : 0
  }));
  const result = C.fuelSnapshot(data);
  assert.equal(result.generation, 100);
  assert.equal(result.imports, 0);
  data.find(r => r.fuelType === "INTFR").generation = null;
  assert.equal(C.fuelSnapshot(data).imports, null);
});

test("missing is not zero; unknown codes are retained visibly", () => {
  assert.equal(C.number(null), null);
  assert.equal(C.number(""), null);
  assert.equal(C.number("  "), null);
  assert.equal(C.number(false), null);
  assert.equal(C.number(undefined), null);
  assert.equal(C.number(NaN), null);
  assert.equal(C.number(0), 0);
  assert.equal(C.scale(null), null);
  assert.equal(C.scale(1000), 1);
  const data = C.fuelSnapshot([
    { fuelType: "NEW_FUEL", startTime: "2026-01-01T00:00:00Z", generation: 3 },
    { fuelType: "CCGT", startTime: "2026-01-01T00:00:00Z", generation: null }
  ]);
  assert.deepEqual(data.unknown, ["NEW_FUEL"]);
  assert.equal(data.fuels.length, 1);
  assert.equal(data.imports, null);
  assert.throws(() => C.fuelSnapshot({ message: "provider down" }));
});

test("market prices choose one traded provider, retaining valid zero and negative prices", () => {
  const values = C.marketSeries({ data: [
    { startTime: "2026-01-01T00:00Z", dataProvider: "N2EXMIDP", price: 99, volume: 0 },
    { startTime: "2026-01-01T00:00Z", dataProvider: "APXMIDP", price: -10, volume: 10 },
    { startTime: "2026-01-01T00:30Z", dataProvider: "N2EXMIDP", price: 0, volume: 12 },
    { startTime: "2026-01-01T01:00Z", dataProvider: "APXMIDP", price: 0, volume: 0 }
  ] });
  assert.deepEqual(values.map(v => v.value), [-10, 0]);
});

test("NESO numeric strings stay separate; naive timestamps are interpreted as dataset UTC", () => {
  const values = C.historicalRows({ success: true, result: { records: [
    { DATETIME: "2026-10-25T01:30:00", WIND: "100", WIND_EMB: "30", SOLAR: null },
    { DATETIME: "2026-10-25T00:30:00", WIND: "50" }
  ] } });
  assert.equal(C.instant(values[1].DATETIME), Date.parse("2026-10-25T01:30:00Z"));
  assert.equal(values[1].WIND, "100");
  assert.equal(values[1].WIND_EMB, "30");
  assert.equal(C.number(values[1].SOLAR), null);
  assert.throws(() => C.historicalRows({ success: false }));
});

test("indicative settlement keeps the latest revision and both clock-change intervals", () => {
  const data = C.imbalanceSeries({ data: [
    { startTime: "2026-10-25T01:00+01:00", createdDateTime: "2026-10-25T02:05Z",
      systemBuyPrice: -22, systemSellPrice: -22, netImbalanceVolume: -250 },
    { startTime: "2026-10-25T00:00Z", createdDateTime: "2026-10-25T02:00Z", systemBuyPrice: 42 },
    { startTime: "2026-10-25T01:00Z", createdDateTime: "2026-10-25T02:00Z",
      systemBuyPrice: 0, systemSellPrice: null, netImbalanceVolume: 0 }
  ] });
  assert.deepEqual(data.map(row => [row.time, row.buy, row.sell, row.volume]), [
    ["2026-10-25T00:00:00.000Z", -22, -22, -250],
    ["2026-10-25T01:00:00.000Z", 0, null, 0]
  ]);
});

test("embedded forecasts join GMT fields, preserve gaps and replay historic snapshots", () => {
  const records = [
    { DATE_GMT: "2020-06-02T00:00:00", TIME_GMT: "00:30", EMBEDDED_WIND_FORECAST: "3200", EMBEDDED_SOLAR_FORECAST: 0 },
    { DATE_GMT: "2020-06-01T00:00:00", TIME_GMT: "23:30", EMBEDDED_WIND_FORECAST: "3000", EMBEDDED_SOLAR_FORECAST: "" },
    { DATE_GMT: "2020-06-31T00:00:00", TIME_GMT: "00:30", EMBEDDED_WIND_FORECAST: "3200" }
  ];
  assert.deepEqual(C.renewableForecast({ success: true, result: { records } }), [
    { time: "2020-06-01T23:30:00Z", wind: 3, solar: null },
    { time: "2020-06-02T00:30:00Z", wind: 3.2, solar: 0 }
  ]);
});

test("reserve outlook uses one publication without backfilling its missing values", () => {
  const records = [
    { "Publish Date": "2026-06-02", Date: "2026-06-03", "Peak Demand Forecast": 30000, "OPMR total": 5000, "National Surplus": -125 },
    { "Publish Date": "2026-06-01", Date: "2026-06-03", "OPMR total": 6000, "National Surplus": 7000 },
    { "Publish Date": "2026-06-02", Date: "2026-06-04", "OPMR total": 0, "National Surplus": null },
    { "Publish Date": "2026-06-01", Date: "2026-06-05", "OPMR total": 5000 }
  ];
  assert.deepEqual(C.reserveOutlook({ success: true, result: { records } }), {
    published: "2026-06-02", days: [
      { date: "2026-06-03", peak: 30, reserve: 5, surplus: -0.125 },
      { date: "2026-06-04", peak: null, reserve: 0, surplus: null }
    ]
  });
});

test("gas selects the latest column, preserves quality, nulls and distinct flow/linepack units", () => {
  const data = {
    publishedDate: "25/10/2026 01:32", timeHeaders: { data: ["01:28", "01:30"] },
    "Total supply": { data: [{ "TOTAL SUPPLY SYSTEM": "TOTAL SUPPLY", "01:28": 100, "01:30": 120 }] },
    "Total demand": { data: [{ "TOTAL DEMAND DATA": "NTS Demand Flow", "01:30": 110 }] },
    "Actual linepack": { data: [{ "TOTAL DEMAND DATA": "NTS Actual Linepack", "01:30": 350 }] },
    "Supply from terminals": { data: [{ "TERMINAL TOTALS": "LNG", "01:30": null, qualityIndicator: "E" }] }
  };
  const gas = C.gasSnapshot({ data });
  assert.equal(gas.supply, 120);
  assert.equal(gas.demand, 110);
  assert.equal(gas.linepack, 350);
  assert.equal(gas.groups[0].rows[0].value, null);
  assert.equal(gas.groups[0].rows[0].quality, "E");
  assert.equal(gas.published, "25/10/2026 01:32");
  assert.throws(() => C.gasSnapshot({ data: {} }));
});

test("age labels distinguish stale data and future forecasts", () => {
  const now = Date.parse("2026-06-01T12:00Z");
  assert.match(C.describeAge("2026-06-01T11:00Z", now), /^Delayed/);
  assert.equal(C.describeAge("2026-06-01T13:00Z", now), "Forecast");
  assert.match(C.describeAge(null, now), /unavailable/);
});
