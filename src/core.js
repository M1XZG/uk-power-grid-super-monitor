/* Shared normalisation rules. Also loaded by the Node tests without a browser. */
(function (root) {
  "use strict";
  const FUEL = {
    CCGT: ["Combined-cycle gas", "#dc9245", "fossil"],
    OCGT: ["Open-cycle gas", "#b46525", "fossil"],
    COAL: ["Coal", "#7b8191", "fossil"],
    OIL: ["Oil", "#986f59", "fossil"],
    WIND: ["Metered wind", "#36a89a", "renewable"],
    NUCLEAR: ["Nuclear", "#a38ae3", "lowcarbon"],
    BIOMASS: ["Biomass", "#83a44c", "renewable"],
    NPSHYD: ["Hydro", "#49a5d6", "renewable"],
    PS: ["Pumped storage (signed)", "#6f8ed9", "storage"],
    OTHER: ["Other (includes batteries)", "#9b97aa", "other"]
  };
  const LINKS = {
    INTFR: ["IFA", "France"], INTIFA2: ["IFA2", "France"],
    INTELEC: ["ElecLink", "France"], INTNED: ["BritNed", "Netherlands"],
    INTNEM: ["Nemo Link", "Belgium"], INTNSL: ["North Sea Link", "Norway"],
    INTVKL: ["Viking Link", "Denmark"], INTIRL: ["Moyle", "Northern Ireland"],
    INTEW: ["East-West", "Republic of Ireland"], INTGRNL: ["Greenlink", "Republic of Ireland"]
  };
  function number(value) {
    return (typeof value === "number" || (typeof value === "string" && value.trim() !== "")) &&
      Number.isFinite(Number(value)) ? Number(value) : null;
  }
  function scale(value, divisor = 1000) {
    const parsed = number(value);
    return parsed === null ? null : parsed / divisor;
  }
  function rows(payload) {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.data)) return payload.data;
    throw new Error("Unrecognised response: expected an array of observations.");
  }
  function instant(value) {
    if (typeof value !== "string") return NaN;
    return Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`);
  }
  function latest(values, timeKey = "startTime") {
    return values.filter(r => Number.isFinite(instant(r[timeKey])))
      .sort((a, b) => instant(b[timeKey]) - instant(a[timeKey]) ||
        (instant(b.publishTime) || 0) - (instant(a.publishTime) || 0))[0] || null;
  }
  function dedupe(values, keys) {
    const found = new Map();
    for (const row of values) {
      const key = keys.map(k => row[k]).join("\u0000");
      const previous = found.get(key);
      if (!previous || (instant(row.publishTime) || 0) >= (instant(previous.publishTime) || 0)) {
        found.set(key, row);
      }
    }
    return [...found.values()];
  }
  function fuelSnapshot(payload) {
    const values = dedupe(rows(payload), ["startTime", "fuelType"]);
    const last = latest(values);
    if (!last) throw new Error("No timed generation observations.");
    const current = values.filter(r => r.startTime === last.startTime);
    const fuels = [], links = [], unknown = [];
    for (const row of current) {
      const mw = number(row.generation);
      if (mw === null) continue;
      if (LINKS[row.fuelType]) {
        links.push({ code: row.fuelType, name: LINKS[row.fuelType][0], country: LINKS[row.fuelType][1], mw });
      } else if (row.fuelType.startsWith("INT")) {
        links.push({ code: row.fuelType, name: row.fuelType, country: "Unmapped interconnector", mw });
        unknown.push(row.fuelType);
      } else {
        const info = FUEL[row.fuelType] || [row.fuelType, "#9b97aa", "other"];
        fuels.push({ code: row.fuelType, name: info[0], colour: info[1], group: info[2], mw });
        if (!FUEL[row.fuelType]) unknown.push(row.fuelType);
      }
    }
    const reportedGeneration = fuels.length ? fuels.reduce((sum, f) => sum + f.mw, 0) : null;
    const reportedImports = links.length ? links.reduce((sum, f) => sum + f.mw, 0) : null;
    const missingFuels = Object.keys(FUEL).filter(code => !fuels.some(f => f.code === code));
    const missingLinks = Object.keys(LINKS).filter(code => !links.some(l => l.code === code));
    return {
      time: last.startTime, fuels, links, unknown,
      generation: missingFuels.length ? null : reportedGeneration,
      imports: missingLinks.length ? null : reportedImports,
      reportedGeneration, reportedImports, missingFuels, missingLinks,
      series: values
    };
  }
  function marketSeries(payload) {
    const values = dedupe(rows(payload), ["startTime", "dataProvider"]);
    const times = [...new Set(values.map(r => r.startTime))];
    return times.sort().flatMap(time => {
      const observations = values.filter(r => r.startTime === time && number(r.price) !== null);
      const preferred = observations.find(r => r.dataProvider === "APXMIDP" && number(r.volume) > 0) ||
        observations.find(r => number(r.volume) > 0);
      return preferred ? [{ time, value: Number(preferred.price), provider: preferred.dataProvider }] : [];
    });
  }
  function gasSnapshot(payload) {
    const data = payload?.data;
    if (!data || !Array.isArray(data.timeHeaders?.data) || !data.publishedDate) {
      throw new Error("Unrecognised National Gas response.");
    }
    const time = data.timeHeaders.data.at(-1);
    const group = name => (data[name]?.data || []).map(row => ({
      name: row["SYSTEM ENTRY NAME"] || row["TERMINAL TOTALS"] ||
        row["TOTAL DEMAND DATA"] || row["TOTAL SUPPLY SYSTEM"] || "Unknown",
      value: number(row[time]), quality: row.qualityIndicator || ""
    }));
    return {
      time, published: data.publishedDate, supply: group("Total supply")[0]?.value ?? null,
      demand: group("Total demand")[0]?.value ?? null,
      linepack: group("Actual linepack")[0]?.value ?? null,
      groups: ["Supply from terminals", "Supply from entry points", "Demand by category",
        "Demand from interconnectors"].map(name => ({ name, rows: group(name) })),
      history: data.timeHeaders.data.map(t => ({
        time: t, supply: number(data["Total supply"]?.data[0]?.[t]),
        demand: number(data["Total demand"]?.data[0]?.[t])
      }))
    };
  }
  function nesoRows(payload) {
    if (payload?.success !== true || !Array.isArray(payload.result?.records)) {
      throw new Error("NESO did not return records.");
    }
    return payload.result.records;
  }
  function historicalRows(payload) {
    return dedupe(nesoRows(payload), ["DATETIME"]).sort((a, b) =>
      instant(a.DATETIME) - instant(b.DATETIME));
  }
  function calendarDate(value) {
    if (typeof value !== "string" || !/^\d{4}-\d\d-\d\d$/.test(value)) return null;
    const time = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : null;
  }
  function renewableForecast(payload) {
    const intervals = nesoRows(payload).flatMap(row => {
      const date = typeof row?.DATE_GMT === "string" && calendarDate(row.DATE_GMT.slice(0, 10));
      const time = row?.TIME_GMT;
      if (!date || !/^(?:[01]\d|2[0-3]):(?:00|30)$/.test(time)) return [];
      return [{ time: `${date}T${time}:00Z`, wind: scale(row.EMBEDDED_WIND_FORECAST), solar: scale(row.EMBEDDED_SOLAR_FORECAST) }];
    });
    const values = dedupe(intervals, ["time"]).sort((a, b) => instant(a.time) - instant(b.time));
    if (!values.some(r => r.wind !== null || r.solar !== null)) throw new Error("No embedded renewables forecast values.");
    return values;
  }
  function reserveOutlook(payload) {
    const records = nesoRows(payload).filter(row => calendarDate(row?.["Publish Date"]) && calendarDate(row.Date));
    const published = records.map(row => row["Publish Date"]).sort().at(-1);
    const days = dedupe(records.filter(row => row["Publish Date"] === published)
      .map(row => ({ date: row.Date, peak: scale(row["Peak Demand Forecast"]),
        reserve: scale(row["OPMR total"]), surplus: scale(row["National Surplus"]) })), ["date"])
      .sort((a, b) => a.date.localeCompare(b.date));
    if (!days.some(row => row.reserve !== null || row.surplus !== null)) throw new Error("No reserve outlook values.");
    return { published, days };
  }
  function imbalanceSeries(payload) {
    const observations = rows(payload).filter(row => Number.isFinite(instant(row?.startTime)))
      .map(row => ({ time: new Date(instant(row.startTime)).toISOString(), publishTime: row.createdDateTime,
        buy: number(row.systemBuyPrice), sell: number(row.systemSellPrice), volume: number(row.netImbalanceVolume) }));
    return dedupe(observations, ["time"]).filter(row => [row.buy, row.sell, row.volume].some(value => value !== null))
      .sort((a, b) => instant(a.time) - instant(b.time));
  }
  function describeAge(time, now = Date.now(), limitMinutes = 20) {
    const value = instant(time);
    if (!Number.isFinite(value)) return "Observation time unavailable";
    const minutes = Math.floor((now - value) / 60000);
    if (minutes < -5) return "Forecast";
    return `${minutes > limitMinutes ? "Delayed: " : ""}${Math.max(0, minutes)} min old`;
  }
  function summary(values) {
    const nums = values.map(number).filter(v => v !== null);
    return nums.length ? { min: Math.min(...nums), max: Math.max(...nums),
      mean: nums.reduce((a, b) => a + b, 0) / nums.length } : null;
  }
  const api = { FUEL, LINKS, number, scale, rows, instant, latest, dedupe, fuelSnapshot,
    marketSeries, gasSnapshot, historicalRows, calendarDate, renewableForecast, reserveOutlook,
    imbalanceSeries, describeAge, summary };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GridCore = api;
})(globalThis);
