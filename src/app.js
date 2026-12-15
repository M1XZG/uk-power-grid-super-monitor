(function () {
  "use strict";
  const C = GridCore;
  const $ = id => document.getElementById(id);
  const state = new Map(), health = new Map();
  const helper = /^https?:$/.test(location.protocol) && ["127.0.0.1", "localhost"].includes(location.hostname);
  const RESOURCE = "f93d1835-75bc-43e5-84ad-12472b180a98";
  const RENEWABLE_FORECAST = "db6c038f-98af-4570-ab60-24d71ebd0ae5";
  const RESERVE_OUTLOOK = "0eede912-8820-4c66-a58a-f7436d36b95f";
  const ELEXON = "https://data.elexon.co.uk/bmrs/api/v1/";
  const NESO = "https://api.neso.energy/api/3/action/datastore_search_sql";
  const REPD = "https://www.gov.uk/government/publications/renewable-energy-planning-database-quarterly-extract";
  const blockedFeeds = new Set(["gas", "solar", "repd"]);
  const gbDate = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" });
  const calendarLabel = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "medium" });
  const displayDate = date => calendarLabel.format(Date.parse(`${date}T00:00:00Z`));
  const colours = ["#36a89a", "#dc9245", "#a38ae3", "#e7b73e", "#6f8ed9", "#83a44c"];
  const ageLimits = { fuel: 20, frequency: 5, demand: 90, price: 90, intensity: 90,
    regions: 90, embedded: 240, solar: 90, history: 240, carbonForecast: 90, demandForecast: 120,
    imbalance: 120, renewableForecast: 120 };
  let busy = false, snapshot = false, historyRequest = 0, chartId = 0;
  const fmt = (value, digits = 1) => C.number(value) === null ? "Unavailable" :
    Number(value).toLocaleString("en-GB", { maximumFractionDigits: digits, minimumFractionDigits: digits });
  const ukTime = value => {
    const time = C.instant(value);
    return Number.isFinite(time) ? new Intl.DateTimeFormat("en-GB", {
      dateStyle: "medium", timeStyle: "short", timeZone: "Europe/London"
    }).format(time) + " UK time" : "Time unavailable";
  };
  function node(tag, text, cls) {
    const el = document.createElement(tag);
    if (text !== undefined && text !== null) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  }
  function target(id) { const el = $(id); el.replaceChildren(); return el; }
  function message(id, text) { target(id).append(node("p", text, "unavailable")); }
  function source(id, label, time, url, dateOnly = false) {
    const p = node("p", null, "stamp"), link = node("a", label);
    link.href = url;
    const limit = id === "history" && Number($("range").value) > 7 ? 2880 : ageLimits[id];
    const stamp = dateOnly ? displayDate(time) :
      `${ukTime(time)} · ${C.describeAge(time, Date.now(), limit)}`;
    p.append(link, document.createTextNode(` · ${stamp}`));
    if (snapshot) p.append(" · IMPORTED SNAPSHOT");
    else if (health.get(id)?.cached) p.append(" · CACHED RESPONSE");
    return p;
  }
  function metric(value, unit, digits = 1) {
    const p = node("p", null, "metric");
    p.append(document.createTextNode(fmt(value, digits) + " "), node("small", unit));
    return p;
  }
  function table(title, headings, values) {
    const wrapper = node("div", null, "table-wrapper");
    wrapper.tabIndex = 0; wrapper.setAttribute("role", "region"); wrapper.setAttribute("aria-label", title);
    const t = node("table"), caption = node("caption", title), head = node("thead"), hr = node("tr");
    headings.forEach(h => { const th = node("th", h); th.scope = "col"; hr.append(th); });
    head.append(hr);
    const body = node("tbody");
    values.forEach(row => {
      const tr = node("tr");
      row.forEach((v, i) => { const cell = node(i ? "td" : "th", String(v)); if (!i) cell.scope = "row"; tr.append(cell); });
      body.append(tr);
    });
    t.append(caption, head, body); wrapper.append(t); return wrapper;
  }
  function chart(title, series, unit, options = {}) {
    const area = node("div", null, "chart-container"), svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("viewBox", "0 0 640 220"); svg.classList.add("chart");
    svg.setAttribute("role", "img"); svg.setAttribute("aria-label", title);
    const create = (tag, attrs, text, parent = svg) => {
      const el = document.createElementNS(svgNS, tag);
      Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
      if (text !== undefined) el.textContent = text;
      parent.append(el); return el;
    };
    create("title", {}, title);
    const points = series.flatMap(s => s.points).filter(p => Number.isFinite(p.x) && C.number(p.y) !== null);
    if (!points.length) return node("p", "No observations available for this chart.", "unavailable");
    const xmin = Math.min(...points.map(p => p.x)), xmax = Math.max(...points.map(p => p.x));
    const ys = points.map(p => p.y), ymin = options.zero === false ? Math.min(...ys) : Math.min(0, ...ys);
    const ymax = Math.max(...ys), spread = ymax - ymin || 1;
    const x = t => 55 + (t - xmin) / (xmax - xmin || 1) * 570;
    const y = v => 175 - (v - ymin) / spread * 155;
    for (let i = 0; i <= 4; i++) {
      const value = ymin + spread * i / 4;
      create("line", { x1: 55, x2: 625, y1: y(value), y2: y(value),
        class: Math.abs(value) < spread / 1000 ? "grid-line zero-line" : "grid-line" });
      create("text", { x: 48, y: y(value) + 4, "text-anchor": "end" }, fmt(value, options.digits ?? 1));
    }
    const plot = create("g", { class: "chart-plot" });
    const gradientId = `chart-gradient-${++chartId}`;
    if (series.length === 1) {
      const defs = create("defs", {});
      const gradient = create("linearGradient", { id: gradientId, x1: "0", x2: "0", y1: "0", y2: "1" }, null, defs);
      create("stop", { offset: "0%", "stop-color": series[0].colour || colours[0], "stop-opacity": ".24" }, null, gradient);
      create("stop", { offset: "100%", "stop-color": series[0].colour || colours[0], "stop-opacity": ".01" }, null, gradient);
    }
    series.forEach((s, i) => {
      let segment = [], segments = [];
      for (const p of s.points) {
        if (!Number.isFinite(p.x) || C.number(p.y) === null) {
          if (segment.length) segments.push(segment);
          segment = []; continue;
        }
        if (segment.length && options.gap && p.x - segment.at(-1).x > options.gap) {
          segments.push(segment); segment = [];
        }
        segment.push({ x: p.x, y: Number(p.y) });
      }
      if (segment.length) segments.push(segment);
      const colour = s.colour || colours[i % colours.length];
      const point = p => `${x(p.x).toFixed(2)},${y(p.y).toFixed(2)}`;
      const path = segments.map(part => "M" + part.map(point).join(" L")).join(" ");
      if (series.length === 1) {
        const baseline = y(Math.max(ymin, Math.min(0, ymax))).toFixed(2);
        const fills = segments.filter(part => part.length > 1).map(part =>
          `M${x(part[0].x).toFixed(2)},${baseline} L${part.map(point).join(" L")} L${x(part.at(-1).x).toFixed(2)},${baseline} Z`);
        create("path", { d: fills.join(" "), fill: `url(#${gradientId})`, class: "chart-area" }, null, plot);
      }
      const line = { d: path, fill: "none", stroke: colour, class: "chart-line" };
      if (series.length > 1 && i > 0) line["stroke-dasharray"] = ["", "8 3", "2 3", "10 3 2 3", "5 3", "2 3 8 3"][i % 6];
      create("path", line, null, plot);
      const markers = segments.filter(part => part.length === 1).map(part => part[0]);
      const last = segments.at(-1)?.at(-1);
      if (last && !markers.includes(last)) markers.push(last);
      markers.forEach(p => create("circle", { cx: x(p.x), cy: y(p.y), r: 3.5,
        fill: colour, class: "chart-point" }, null, plot));
    });
    const label = value => options.labels ? options.labels[value] || "" :
      new Intl.DateTimeFormat("en-GB", { day: "2-digit", month: "short",
        hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }).format(value);
    create("text", { x: 55, y: 198 }, label(xmin));
    create("text", { x: 625, y: 198, "text-anchor": "end" }, label(xmax));
    create("text", { x: 55, y: 215 }, unit + (options.labels ? "" : " · UK time"));
    area.append(svg);
    const legend = node("div", null, "chart-legend");
    series.forEach((s, i) => {
      const item = node("span"), swatch = node("span", null, "legend-swatch");
      swatch.style.backgroundColor = s.colour || colours[i % colours.length];
      const last = [...s.points].reverse().find(p => Number.isFinite(p.x) && C.number(p.y) !== null);
      item.append(swatch, s.name, last ? ` · ${fmt(last.y, options.tableDigits ?? options.digits ?? 1)} ${unit}` : " · unavailable");
      legend.append(item);
    });
    area.append(legend);
    const dataRows = series.flatMap(s => s.points.map(p => [
      s.name, Number.isFinite(p.x) ? (options.labels ? options.labels[p.x] || String(p.x) : ukTime(new Date(p.x).toISOString())) : "Time unavailable",
      fmt(p.y, options.tableDigits ?? options.digits ?? 1)
    ]));
    area.append(detailsTable(`View ${title.toLowerCase()} data`, ["Series", options.labels ? "Portal time" : "UK time", unit], dataRows));
    return area;
  }
  function detailsTable(label, headings, values) {
    const details = node("details");
    details.append(node("summary", label), table(label, headings, values));
    return details;
  }
  function updateKpis() {
    const el = target("kpis"), fuel = state.get("fuel")?.normalised;
    const demand = state.get("demand")?.normalised;
    const intensity = state.get("intensity")?.normalised;
    const frequency = state.get("frequency")?.normalised;
    const price = state.get("price")?.normalised?.at(-1);
    const values = [
      ["Net metered generation", C.scale(fuel?.generation), "GW", fuel?.time, "Elexon · excludes embedded output", 1],
      ["National Demand", C.scale(demand?.initialDemandOutturn), "GW", demand?.startTime, "Elexon · national-demand definition", 1],
      ["Net imports", C.scale(fuel?.imports), "GW", fuel?.time, "Elexon · negative means exports", 1],
      ["Carbon intensity", intensity?.intensity.actual ?? intensity?.intensity.forecast, "gCO₂/kWh", intensity?.from,
        intensity?.intensity.actual != null ? "NESO · estimated actual" : "NESO · forecast", 0],
      ["Frequency", frequency?.frequency, "Hz", frequency?.measurementTime, "Elexon · nominal 50 Hz", 3],
      ["Wholesale index", price?.value, "£/MWh", price?.time, `Elexon · ${price?.provider || "no market data"}`, 2]
    ];
    for (const [index, [label, value, unit, time, note, digits]] of values.entries()) {
      const card = node("article", null, "kpi");
      const feed = ["fuel", "demand", "fuel", "intensity", "frequency", "price"][index];
      card.append(node("p", label, "label"), node("strong", C.number(value) === null ? "Unavailable" : `${fmt(value, digits)} ${unit}`),
        node("small", note), node("small", time ? `${ukTime(time)} · ${C.describeAge(time, Date.now(), ageLimits[feed])}` : "No observation"));
      if (snapshot) card.append(node("small", "IMPORTED SNAPSHOT"));
      else if ([...health.values()].some(h => h.cached)) card.append(node("small", "Check feed health for cached sources"));
      el.append(card);
    }
  }
  const renders = {
    fuel(payload) {
      const data = C.fuelSnapshot(payload), mix = target("mix"), links = target("links");
      mix.append(metric(C.scale(data.generation), "GW net metered generation"));
      const denominator = data.fuels.reduce((sum, f) => sum + Math.max(0, f.mw), 0);
      for (const f of [...data.fuels].sort((a, b) => b.mw - a.mw)) {
        const row = node("div", null, "bar-row"), track = node("div", null, "bar-track"), fill = node("div", null, "bar-fill");
        fill.style.width = `${denominator ? Math.max(0, f.mw) / denominator * 100 : 0}%`;
        fill.style.backgroundColor = f.colour;
        track.append(fill); row.append(node("span", f.name), node("strong", `${fmt(f.mw / 1000, 2)} GW`), track); mix.append(row);
      }
      mix.append(source("fuel", "Elexon FUELINST", data.time, ELEXON + "datasets/FUELINST"));
      links.append(metric(C.scale(data.imports), "GW net imports"));
      if (data.missingFuels.length) mix.append(node("p",
        `Total withheld: missing fuel observations (${data.missingFuels.join(", ")}). Reported subset: ${fmt(C.scale(data.reportedGeneration), 2)} GW.`, "unavailable"));
      if (data.missingLinks.length) links.append(node("p",
        `Net total withheld: missing links (${data.missingLinks.map(code => C.LINKS[code][0]).join(", ")}). Reported subset: ${fmt(C.scale(data.reportedImports), 2)} GW.`, "unavailable"));
      links.append(table("Interconnector observations", ["Link", "Neighbour", "GW (+ import)"],
        Object.entries(C.LINKS).map(([code, [name, country]]) => [name, country, fmt(C.scale(data.links.find(l => l.code === code)?.mw), 3)])
          .concat(data.links.filter(l => !C.LINKS[l.code]).map(l => [l.name, l.country, fmt(l.mw / 1000, 3)]))));
      links.append(source("fuel", "Elexon FUELINST", data.time, ELEXON + "datasets/FUELINST"));
      if (data.unknown.length) mix.append(node("p", `New provider codes retained without guessing: ${data.unknown.join(", ")}`, "note"));
      return data;
    },
    frequency(payload) {
      const values = C.rows(payload).filter(r => C.number(r.frequency) !== null &&
        Number.isFinite(C.instant(r.measurementTime))).sort((a, b) => C.instant(a.measurementTime) - C.instant(b.measurementTime));
      const last = C.latest(values, "measurementTime");
      if (!last) throw new Error("No recent frequency observations.");
      const el = target("frequency");
      el.append(metric(last.frequency, "Hz", 3), chart("Recent grid frequency", [{
        name: "Frequency", points: values.map(r => ({ x: C.instant(r.measurementTime), y: r.frequency }))
      }], "Hz", { zero: false, digits: 2, tableDigits: 3, gap: 120000 }),
      source("frequency", "Elexon frequency", last.measurementTime, ELEXON + "system/frequency"));
      const summary = C.summary(values.map(r => r.frequency));
      el.append(node("p", `Observed range ${fmt(summary.min, 3)}–${fmt(summary.max, 3)} Hz.`, "note"));
      return last;
    },
    demand(payload) {
      const values = C.dedupe(C.rows(payload), ["startTime"]).filter(r =>
        C.number(r.initialDemandOutturn) !== null && C.instant(r.startTime) <= Date.now());
      const last = C.latest(values);
      if (!last) throw new Error("No demand outturn observations.");
      const el = target("demand");
      el.append(metric(last.initialDemandOutturn / 1000, "GW National Demand"),
        node("p", `Transmission System Demand: ${fmt(C.scale(last.initialTransmissionSystemDemandOutturn))} GW.`),
        source("demand", "Elexon demand outturn", last.startTime, ELEXON + "demand/outturn/stream"));
      if (state.has("demandForecast")) renders.demandForecast(state.get("demandForecast").data);
      return last;
    },
    demandForecast(payload) {
      const values = C.dedupe(C.rows(payload), ["startTime", "boundary"]).filter(r =>
        C.number(r.nationalDemand) !== null && Number.isFinite(C.instant(r.startTime))).sort((a, b) => C.instant(a.startTime) - C.instant(b.startTime));
      let el = $("demand-forecast-output");
      if (el) el.remove();
      el = node("div"); el.id = "demand-forecast-output"; $("demand").append(el);
      if (!values.length) { el.append(node("p", "No future demand forecast returned.", "note")); return values; }
      el.append(chart("National demand forecast", [{ name: "Forecast National Demand",
        points: values.map(r => ({ x: C.instant(r.startTime), y: r.nationalDemand / 1000 })) }], "GW", { gap: 3600000 }));
      el.append(node("p", `Next published peak: ${fmt(Math.max(...values.map(r => r.nationalDemand)) / 1000)} GW.`, "note"),
        source("demandForecast", "Elexon next-day demand forecast · published", values[0].publishTime,
          ELEXON + "forecast/demand/day-ahead/latest"));
      return values;
    },
    price(payload) {
      const values = C.marketSeries(payload), last = values.at(-1), el = target("price");
      if (!last) throw new Error("No market index with positive traded volume.");
      el.append(metric(last.value, "£/MWh", 2),
        chart("Wholesale market index", [{ name: "Market index", points: values.map(r => ({ x: C.instant(r.time), y: r.value })) }], "£/MWh", { tableDigits: 2, gap: 3600000 }),
        source("price", `Elexon market index · ${last.provider}`, last.time, ELEXON + "balancing/pricing/market-index"),
        detailsTable("Price observations", ["UK observation time", "Provider", "£/MWh"], values.map(r => [ukTime(r.time), r.provider, fmt(r.value, 2)])));
      return values;
    },
    intensity(payload) {
      const item = C.latest(C.rows(payload), "from");
      if (!item?.intensity) throw new Error("No national carbon observation.");
      const el = target("intensity"), actual = C.number(item.intensity.actual);
      el.append(metric(actual ?? item.intensity.forecast, "gCO₂/kWh", 0),
        node("p", `${item.intensity.index || "Unclassified"} · ${actual !== null ? "estimated actual" : "forecast (actual not yet published)"}`),
        source("intensity", "Carbon Intensity API", item.from, "https://api.carbonintensity.org.uk/intensity"));
      return item;
    },
    carbonForecast(payload) {
      const values = C.rows(payload).filter(r => Number.isFinite(C.instant(r.from)) &&
        C.number(r.intensity?.forecast) !== null).sort((a, b) => C.instant(a.from) - C.instant(b.from));
      if (!values.length) throw new Error("No future carbon forecast.");
      const el = target("carbonForecast"), best = values.reduce((a, b) => a.intensity.forecast < b.intensity.forecast ? a : b);
      el.append(chart("National carbon forecast", [{ name: "Forecast carbon intensity",
        points: values.map(r => ({ x: C.instant(r.from), y: r.intensity.forecast })) }], "gCO₂/kWh", { gap: 3600000 }),
      node("p", `Lowest published half-hour: ${ukTime(best.from)}, ${fmt(best.intensity.forecast, 0)} gCO₂/kWh.`),
      source("carbonForecast", "Carbon Intensity forecast · interval starts", values[0].from, "https://carbonintensity.org.uk/"),
      detailsTable("Forecast intervals", ["UK interval start", "Forecast gCO₂/kWh"], values.map(r => [ukTime(r.from), fmt(r.intensity.forecast, 0)])));
      return values;
    },
    regions(payload) {
      const item = C.latest(C.rows(payload), "from");
      if (!Array.isArray(item?.regions)) throw new Error("No regional carbon observations.");
      const el = target("regions"), cards = node("div", null, "regions");
      item.regions.forEach(region => {
        const card = node("div", null, "region");
        card.append(node("span", region.shortname), node("strong", fmt(region.intensity?.forecast, 0)),
          node("small", `gCO₂/kWh · ${region.intensity?.index || "unclassified"}`)); cards.append(card);
      });
      el.append(cards, source("regions", "Carbon Intensity regional forecasts", item.from, "https://api.carbonintensity.org.uk/regional"));
      return item;
    },
    history(payload) {
      const values = C.historicalRows(payload);
      if (!values.length) throw new Error("No historical records for this window.");
      const el = target("historyChart"), long = Number($("range").value) > 7;
      const fields = [["WIND", "Metered wind"], ["WIND_EMB", "Embedded wind"], ["GAS", "Gas"],
        ["NUCLEAR", "Nuclear"], ["SOLAR", "Solar"], ["IMPORTS", "Imports (negative clipped)"]];
      el.append(chart("Historical generation mix", fields.map(([field, name]) => ({ name,
        points: values.map(r => ({ x: C.instant(r.DATETIME), y: C.number(r[field]) === null ? null : Number(r[field]) / 1000 }))
      })), "GW", { tableDigits: 3, gap: long ? 129600000 : 5400000 }));
      const latest = values.at(-1);
      el.append(source("history", "NESO historical generation mix", latest.DATETIME,
        "https://www.neso.energy/data-portal/historic-generation-mix"),
        node("p", `${values.length.toLocaleString("en-GB")} ${long ? "daily mean" : "published"} observations. Six major series shown; the table includes all published categories.`, "note"),
        detailsTable("Historical observations (newest first)", ["UK time", "Total GW", "Gas", "Wind", "Emb. wind", "Solar", "Nuclear", "Hydro", "Biomass", "Imports", "Storage", "Other", "Coal"],
          [...values].reverse().map(r => [ukTime(r.DATETIME), ...["GENERATION", "GAS", "WIND", "WIND_EMB", "SOLAR", "NUCLEAR", "HYDRO", "BIOMASS", "IMPORTS", "STORAGE", "OTHER", "COAL"]
            .map(key => C.number(r[key]) === null ? "Unavailable" : fmt(Number(r[key]) / 1000, 2))])));
      return values;
    },
    embedded(payload) {
      const values = C.historicalRows(payload), row = values.at(-1);
      if (!row) throw new Error("No embedded generation estimates.");
      const el = target("embedded");
      el.append(table("NESO embedded output estimates", ["Category", "GW"], [
        ["Embedded wind", C.number(row.WIND_EMB) === null ? "Unavailable" : fmt(Number(row.WIND_EMB) / 1000, 2)],
        ["Embedded solar", C.number(row.SOLAR) === null ? "Unavailable" : fmt(Number(row.SOLAR) / 1000, 2)]
      ]), source("embedded", "NESO historical mix · estimated", row.DATETIME, "https://www.neso.energy/data-portal/historic-generation-mix"));
      if (state.has("solar")) renders.solar(state.get("solar").data);
      return row;
    },
    solar(payload) {
      if (!Array.isArray(payload?.meta) || !Array.isArray(payload?.data)) throw new Error("Unrecognised PV Live response.");
      const t = payload.meta.indexOf("datetime_gmt"), p = payload.meta.indexOf("generation_mw");
      const row = payload.data[0];
      if (!row || t < 0 || p < 0 || C.number(row[p]) === null) throw new Error("PV Live estimate unavailable.");
      $("solar-estimate")?.remove();
      const el = node("div"); el.id = "solar-estimate";
      el.append(node("p", `PV Live solar: ${fmt(row[p] / 1000, 2)} GW (alternative estimate, not added).`),
        source("solar", "Sheffield Solar PV Live", row[t], "https://www.solar.sheffield.ac.uk/pvlive/"));
      $("embedded").append(el); return row;
    },
    imbalance(payload) {
      const values = C.imbalanceSeries(payload), last = values.at(-1);
      if (!last) throw new Error("No indicative settlement periods published.");
      const el = target("imbalance");
      const samePrice = values.every(row => row.buy === row.sell);
      const series = (samePrice ? [["buy", "Cash-out price"]] : [["buy", "Buy price"], ["sell", "Sell price"]])
        .map(([field, name]) => ({ name, points: values.map(row => ({ x: C.instant(row.time), y: row[field] })) }));
      if (samePrice) el.append(metric(last.buy, "£/MWh", 2));
      else el.append(node("p", `Buy: ${fmt(last.buy, 2)} £/MWh · Sell: ${fmt(last.sell, 2)} £/MWh`));
      el.append(node("p", `Net imbalance: ${fmt(last.volume)} MWh${last.volume > 0 ? " (system short)" : last.volume < 0 ? " (system long)" : ""}.`),
        chart("Indicative GB cash-out prices", series, "£/MWh", { tableDigits: 2, gap: 1800000 }),
        source("imbalance", "Elexon · indicative settlement period start", last.time, "https://bmrs.elexon.co.uk/system-prices"));
      return values;
    },
    renewableForecast(payload) {
      const values = C.renewableForecast(payload);
      const el = target("renewableForecast");
      const series = [["wind", "Embedded wind", colours[0]], ["solar", "Embedded solar", colours[3]]]
        .map(([field, name, colour]) => ({ name, colour, points: values.map(row => ({ x: C.instant(row.time), y: row[field] })) }));
      el.append(chart("Embedded wind and solar forecast", series, "GW", { tableDigits: 3, gap: 1800000 }),
        source("renewableForecast", "NESO · first forecast interval", values[0].time,
          "https://www.neso.energy/data-portal/embedded-wind-and-solar-forecasts"));
      return values;
    },
    reserve(payload) {
      const { published, days } = C.reserveOutlook(payload);
      const el = target("reserve");
      el.append(table("GB daily planning outlook", ["Forecast date", "Peak demand (GW)", "Reserve required (GW)", "National surplus (GW)"],
        days.map(row => [displayDate(row.date), fmt(row.peak, 2), fmt(row.reserve, 2), fmt(row.surplus, 2)])),
        source("reserve", "NESO · outlook publication date", published, "https://www.neso.energy/data-portal/daily-opmr", true));
      return days;
    },
    repd(payload) {
      const published = typeof payload?.published === "string" && C.calendarDate(payload.published.slice(0, 10));
      if (!published || !Array.isArray(payload.groups) || !payload.groups.length) {
        throw new Error("No renewable project summary.");
      }
      const groups = new Map();
      for (const row of payload.groups) {
        const key = `${row.country} · ${row.technology}`;
        if (!groups.has(key)) groups.set(key, new Map());
        groups.get(key).set(row.stage, row);
      }
      const stages = ["Operational", "Under Construction", "Awaiting Construction"];
      const rows = [...groups].map(([label, capacities]) => [label, ...stages.map(stage => {
        const row = capacities.get(stage);
        if (!row) return "No records";
        const capacity = C.number(row.mw) === null ? "Capacity unavailable" : `${fmt(C.scale(row.mw), 3)} GW`;
        return `${capacity} · ${fmt(row.projects, 0)} records${row.missing ? ` (${fmt(row.missing, 0)} without MW)` : ""}`;
      })]);
      const el = target("repd");
      el.append(table("Recorded renewable project capacity by country and stage",
        ["Country and technology", ...stages], rows),
        source("repd", "DESNZ Renewable Energy Planning Database · page updated", published, REPD, true));
      return rows;
    },
    gas(payload) {
      const data = C.gasSnapshot(payload), el = target("gasSummary"), metrics = node("div", null, "gas-metrics");
      [["Supply", data.supply, "mcm/d"], ["Demand", data.demand, "mcm/d"], ["Linepack", data.linepack, "mcm"]].forEach(([name, value, unit]) => {
        const block = node("div"); block.append(node("span", name), metric(value, unit, 2)); metrics.append(block);
      });
      el.append(metrics, node("p", `National Gas portal published ${data.published}; latest flow column ${data.time}. Portal clock shown unchanged; timezone not specified by this feed.`, "stamp"));
      if (snapshot || health.get("gas")?.cached) el.append(node("p", snapshot ? "IMPORTED SNAPSHOT" : "CACHED RESPONSE", "unavailable"));
      el.append(chart("Recent NTS flow rates", ["supply", "demand"].map((key, i) => ({
        name: key === "supply" ? "Supply" : "Demand", colour: colours[i],
        points: data.history.map((r, x) => ({ x, y: r[key] }))
      })), "mcm/d", { tableDigits: 2, labels: Object.fromEntries(data.history.map((r, i) => [i, r.time])) }));
      const tables = target("gasTables");
      data.groups.forEach(group => {
        const card = node("article", null, "panel");
        card.append(node("h3", group.name), table(group.name, ["Entry / category", "mcm/d", "Quality flag"], group.rows.map(r => [r.name, fmt(r.value, 2), r.quality || "Not supplied"])));
        card.append(node("p", "National Gas · same observation column as above. Quality flags are reproduced as supplied; values can be estimated. Terminal and entry-point tables describe overlapping supply, not additional supply.", "note"));
        tables.append(card);
      });
      return data;
    }
  };
  function historySQL(days, embedded = false) {
    const fields = ["GAS", "WIND", "WIND_EMB", "SOLAR", "GENERATION", "NUCLEAR", "HYDRO", "BIOMASS", "COAL", "IMPORTS", "STORAGE", "OTHER", "CARBON_INTENSITY"];
    if (embedded) return `SELECT * FROM "${RESOURCE}" ORDER BY "DATETIME" DESC LIMIT 1`;
    const from = new Date(Date.now() - days * 86400000).toISOString().slice(0, 19);
    const long = days > 7;
    return `SELECT ${long ? 'date_trunc(\'day\', "DATETIME") AS "DATETIME", ' + fields.map(f => `AVG("${f}") AS "${f}"`).join(", ") : '"DATETIME", ' + fields.map(f => `"${f}"`).join(", ")} FROM "${RESOURCE}" WHERE "DATETIME" >= '${from}' ${long ? 'GROUP BY date_trunc(\'day\', "DATETIME") ' : ""}ORDER BY "DATETIME" ASC LIMIT 1500`;
  }
  function urls() {
    const now = new Date(), ago = hours => new Date(now - hours * 3600000).toISOString();
    const query = params => new URLSearchParams(params).toString();
    const range = { from: ago(24), to: now.toISOString(), format: "json" };
    const { year, month, day } = Object.fromEntries(gbDate.formatToParts(now).map(({ type, value }) => [type, value]));
    const today = `${year}-${month}-${day}`;
    // Step back one calendar day, which is not always 24 hours in UK time.
    const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
    const settlementUrls = [today, yesterday].map(date => helper ? `/api/imbalance?date=${date}` :
      `${ELEXON}balancing/settlement/system-prices/${date}?format=json`);
    return {
      fuel: ELEXON + "datasets/FUELINST?" + query(range),
      frequency: ELEXON + "system/frequency?" + query({ ...range, from: ago(2) }),
      demand: ELEXON + "demand/outturn/stream?" + query(range),
      demandForecast: ELEXON + "forecast/demand/day-ahead/latest?" + query({ ...range, from: now.toISOString(), to: new Date(+now + 36 * 3600000).toISOString() }),
      price: ELEXON + "balancing/pricing/market-index?" + query(range),
      intensity: "https://api.carbonintensity.org.uk/intensity",
      carbonForecast: `https://api.carbonintensity.org.uk/intensity/${now.toISOString().slice(0, 16)}Z/fw24h`,
      regions: "https://api.carbonintensity.org.uk/regional",
      embedded: NESO + "?" + query({ sql: historySQL(1, true) }),
      history: NESO + "?" + query({ sql: historySQL(Number($("range").value)) }),
      solar: "https://api0.solar.sheffield.ac.uk/pvlive/api/v4/gsp/0",
      gas: "https://data.nationalgas.com/api/latest-gas-flows",
      imbalance: settlementUrls,
      renewableForecast: NESO + "?" + query({ sql:
        `SELECT "DATE_GMT", "TIME_GMT", "EMBEDDED_WIND_FORECAST", "EMBEDDED_SOLAR_FORECAST" FROM "${RENEWABLE_FORECAST}" ORDER BY "DATE_GMT", "TIME_GMT" LIMIT 48` }),
      reserve: NESO + "?" + query({ sql:
        `SELECT "Publish Date", "Date", "Peak Demand Forecast", "OPMR total", "National Surplus" FROM "${RESERVE_OUTLOOK}" ORDER BY "Publish Date" DESC, "Date" ASC LIMIT 48` }),
      repd: REPD
    };
  }
  const labels = { fuel: "Elexon metered generation & links", demand: "Elexon demand",
    demandForecast: "Elexon demand forecast", frequency: "Elexon frequency", price: "Elexon wholesale index",
    intensity: "NESO national carbon", carbonForecast: "NESO carbon forecast", regions: "NESO regional carbon",
    embedded: "NESO embedded generation", history: "NESO historical mix", solar: "Sheffield Solar PV Live", gas: "National Gas flows",
    imbalance: "Elexon indicative settlement", renewableForecast: "NESO embedded wind and solar forecast",
    reserve: "NESO operational planning margin", repd: "DESNZ renewable planning register" };
  const targets = { fuel: ["mix", "links"], demand: ["demand"], demandForecast: [], frequency: ["frequency"],
    price: ["price"], intensity: ["intensity"], carbonForecast: ["carbonForecast"], regions: ["regions"],
    embedded: ["embedded"], history: ["historyChart"], solar: [], gas: ["gasSummary"],
    imbalance: ["imbalance"], renewableForecast: ["renewableForecast"], reserve: ["reserve"], repd: ["repd"] };
  function feedHealth() {
    target("feedHealth").append(table("Public feed status", ["Feed", "Status", "Last successful retrieval"],
      Object.keys(labels).map(id => [labels[id], health.get(id)?.text || "Not requested",
        state.get(id)?.fetchedAt ? ukTime(state.get(id).fetchedAt) : "Never"])));
  }
  function persist() {
    try {
      localStorage.setItem("grid-monitor-cache-v1", JSON.stringify({ version: 1, range: $("range").value,
        feeds: Object.fromEntries([...state].map(([id, v]) => [id, { data: v.data, fetchedAt: v.fetchedAt }])) }));
    } catch { /* Storage is optional, including under file:// and private browsing. */ }
  }
  async function load(id, url, token) {
    health.set(id, { text: "Fetching", cached: state.has(id) }); feedHealth();
    try {
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 45000);
      let payload;
      try {
        if (!helper && blockedFeeds.has(id)) throw new Error("Browser-blocked feed. Use the optional local helper.");
        const read = async address => {
          const response = await fetch(address, { signal: controller.signal, credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer" });
          if (!response.ok) throw new Error(`Provider returned HTTP ${response.status}`);
          const body = await response.text();
          if (body.length > 12_000_000) throw new Error("Provider response exceeded size limit.");
          return JSON.parse(body);
        };
        if (id === "imbalance") {
          payload = await read(url[0]);
          if (!C.rows(payload).length) payload = await read(url[1]);
        } else {
          payload = await read(helper ? `/api/${id}?${new URLSearchParams({ days: $("range").value })}` : url);
        }
      } finally { clearTimeout(timer); }
      if (snapshot || (id === "history" && token !== historyRequest)) return;
      health.set(id, { text: "Retrieved successfully", cached: false });
      const normalised = renders[id](payload);
      state.set(id, { data: payload, fetchedAt: new Date().toISOString(), normalised });
    } catch (error) {
      if (snapshot || (id === "history" && token !== historyRequest)) return;
      const cached = state.has(id);
      health.set(id, { text: `${cached ? "Cached; refresh failed" : "Unavailable"}: ${error.message}`, cached });
      if (cached) {
        try { renders[id](state.get(id).data); } catch { /* Keep the last successfully rendered panel. */ }
      } else {
        targets[id].forEach(t => message(t, `${labels[id]}: ${error.message}`));
      }
    }
    updateKpis(); feedHealth();
  }
  async function refresh() {
    if (busy || snapshot) return;
    busy = true; $("refresh").disabled = true; $("status").textContent = "Refreshing public feeds...";
    const entries = Object.entries(urls()), token = ++historyRequest;
    // Four workers limit bursts against public providers.
    const workers = Array.from({ length: 4 }, async () => {
      while (entries.length) { const [id, url] = entries.shift(); await load(id, url, token); }
    });
    try { await Promise.all(workers); persist(); }
    finally {
      busy = false; $("refresh").disabled = snapshot;
      if (!snapshot) $("status").textContent = `${[...health.values()].filter(h => !h.cached && h.text === "Retrieved successfully").length}/${Object.keys(labels).length} feeds retrieved · see individual observation times`;
    }
  }
  function restore(value, imported = false) {
    if (value?.version !== 1 || !value.feeds || typeof value.feeds !== "object") throw new Error("Not a supported dashboard snapshot.");
    if (["1", "7", "30", "365"].includes(String(value.range))) $("range").value = String(value.range);
    let restored = 0;
    for (const id of Object.keys(labels)) {
      const feed = value.feeds[id];
      if (!feed?.data || !Number.isFinite(C.instant(feed.fetchedAt))) continue;
      try {
        health.set(id, { text: imported ? "Imported snapshot" : "Cached; awaiting refresh", cached: true });
        const normalised = renders[id](feed.data);
        state.set(id, { data: feed.data, fetchedAt: feed.fetchedAt, normalised }); restored++;
      } catch {
        health.delete(id);
        targets[id].forEach(t => message(t, "Saved data is not compatible with this feed adapter."));
      }
    }
    if (!restored) throw new Error("Snapshot contains no compatible feed data.");
    updateKpis(); feedHealth();
  }
  $("theme").addEventListener("change", () => {
    if ($("theme").value === "auto") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = $("theme").value;
    try { localStorage.setItem("grid-monitor-theme", $("theme").value); } catch { /* Optional preference. */ }
  });
  try {
    const preference = localStorage.getItem("grid-monitor-theme");
    if (["dark", "light"].includes(preference)) { $("theme").value = preference; document.documentElement.dataset.theme = preference; }
    const cached = localStorage.getItem("grid-monitor-cache-v1");
    if (cached) restore(JSON.parse(cached));
  } catch { /* A missing or incompatible local cache must not prevent live requests. */ }
  $("refresh").addEventListener("click", refresh);
  $("range").addEventListener("change", async () => {
    if (snapshot) { $("snapshotStatus").textContent = "Return to live data to change the historical window."; return; }
    const token = ++historyRequest;
    message("historyChart", "Loading selected window...");
    state.delete("history"); await load("history", urls().history, token); persist();
  });
  $("export").addEventListener("click", () => {
    const data = { version: 1, exportedAt: new Date().toISOString(), range: $("range").value,
      feeds: Object.fromEntries([...state].map(([id, v]) => [id, { data: v.data, fetchedAt: v.fetchedAt }])) };
    const blob = new Blob([JSON.stringify(data)], { type: "application/json" }), url = URL.createObjectURL(blob);
    const link = node("a"); link.href = url; link.download = `grid-monitor-${new Date().toISOString().slice(0, 10)}.json`;
    link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    $("snapshotStatus").textContent = "Snapshot exported. Provider data retains its own terms.";
  });
  $("import").addEventListener("change", async event => {
    const file = event.target.files[0]; if (!file) return;
    try {
      if (busy) throw new Error("Wait for the current refresh to finish before importing.");
      if (file.size > 12_000_000) throw new Error("Snapshot is larger than 12 MB.");
      const parsed = JSON.parse(await file.text());
      if (parsed.version !== 1 || !parsed.feeds) throw new Error("Not a supported snapshot.");
      snapshot = true; ++historyRequest; state.clear(); health.clear();
      Object.values(targets).flat().forEach(t => message(t, "No data in this imported snapshot."));
      target("gasTables");
      restore(parsed, true); $("refresh").disabled = true; $("range").disabled = true; $("resume").hidden = false;
      $("snapshotStatus").textContent = "Imported snapshot. Live refresh is paused.";
      $("status").textContent = "IMPORTED SNAPSHOT · not live data";
    } catch (error) {
      $("snapshotStatus").textContent = error.message;
      if (snapshot) {
        updateKpis(); feedHealth();
        $("refresh").disabled = true; $("range").disabled = true; $("resume").hidden = false;
        $("status").textContent = "Snapshot import failed · return to live data";
      }
    } finally { event.target.value = ""; }
  });
  $("resume").addEventListener("click", () => {
    snapshot = false; $("resume").hidden = true; $("range").disabled = false;
    $("snapshotStatus").textContent = ""; refresh();
  });
  setInterval(() => { if ($("autoRefresh").checked && document.visibilityState === "visible") refresh(); }, 300000);
  updateKpis(); refresh();
})();
