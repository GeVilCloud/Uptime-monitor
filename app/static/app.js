"use strict";

const $ = (id) => document.getElementById(id);
const show = (value, unit) => (value === null ? "–" : `${value.toLocaleString("en")}${unit}`);
const ms = (value) => show(value, " ms");
const percent = (value) => show(value, "%");

// ---------- Helpers ----------

// Call the backend; throw an Error with a readable message if it fails.
async function api(path, options) {
  const response = await fetch(path, options);
  if (response.ok) return response.status === 204 ? null : response.json();
  const body = await response.json().catch(() => ({}));
  const detail = Array.isArray(body.detail) ? body.detail.map((d) => d.msg).join(", ") : body.detail;
  throw new Error(detail || `Request failed (${response.status})`);
}

// textContent (not innerHTML) shows user input as plain text, which prevents XSS.
function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function svg(tag, attributes = {}, text = "") {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.textContent = text;
  return node;
}

function table(headers, rows) {
  const result = element("table");
  const line = (tag, cells) => {
    const tr = element("tr");
    tr.append(...cells.map((cell) => element(tag, cell)));
    return tr;
  };
  result.append(line("th", headers), ...rows.map((cells) => line("td", cells)));
  return result;
}

function timeLabel(timestamp, report) {
  const date = new Date(timestamp * 1000);
  const time = { hour: "2-digit", minute: "2-digit" };
  const day = { month: "short", day: "numeric" };
  if (report.range === "1h") return date.toLocaleTimeString([], time);
  return date.toLocaleString([], { ...day, ...time });
}

// Shorter label for the graph axis: a time for short ranges, a date for long ones.
function axisLabel(timestamp, report) {
  const date = new Date(timestamp * 1000);
  return report.range === "1h" || report.range === "24h"
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}

// ---------- Tooltip ----------

// rows: [value, name, color] - the color is optional
function showTooltip(x, y, title, rows) {
  const tip = $("tooltip");
  tip.replaceChildren(element("div", title, "muted"));
  for (const [value, name, color] of rows) {
    const row = element("div");
    if (color) {
      const key = element("span", "", "key");
      key.style.background = color;
      row.append(key);
    }
    row.append(element("strong", value), ` ${name}`);
    tip.append(row);
  }
  tip.hidden = false;
  tip.style.left = `${Math.max(4, Math.min(x + 12, innerWidth - tip.offsetWidth - 4))}px`;
  tip.style.top = `${Math.max(4, Math.min(y + 12, innerHeight - tip.offsetHeight - 4))}px`;
}
const hideTooltip = () => { $("tooltip").hidden = true; };

// ---------- Graphs ----------

// Round axis numbers, for example 0 / 100 / 200 / 300 for a maximum of 274.
function niceTicks(maximum, wholeNumbers) {
  const rough = maximum / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  let step = [1, 2, 5, 10].find((n) => n * power >= rough) * power;
  if (wholeNumbers) step = Math.max(1, step);
  const ticks = [0];
  while (ticks.at(-1) < maximum) ticks.push(ticks.at(-1) + step);
  return ticks;
}

// SVG path through the points. Missing values (null) leave a gap in the line.
function linePath(values, x, y) {
  let path = "";
  values.forEach((value, i) => {
    if (value === null) return;
    const connected = i > 0 && values[i - 1] !== null;
    // "h0" is a line of zero length: it makes a point without neighbours visible.
    path += connected ? `L${x(i)},${y(value)}` : `M${x(i)},${y(value)}h0`;
  });
  return path;
}

/* Draws lines or columns over time.
   series: [{ name, color, values }], one value per time bucket
   small:  true for the graphs on the cards, which have no axes */
function timeGraph(container, report, { key, label, series, format, small = false, columns = false }) {
  const all = series.flatMap((s) => s.values).filter((value) => value !== null);
  if (all.length === 0 || (columns && Math.max(...all) === 0)) {
    const text = element("p", columns && all.length ? "No failed checks in this period." : "No data yet.", "muted");
    if (small) text.style.cssText = "height:48px;margin:0";
    container.replaceChildren(text);
    return;
  }

  const width = container.clientWidth;
  const height = small ? 48 : 220;
  const count = report.bucket_starts.length;
  const ticks = niceTicks(Math.max(...all, 1), columns);
  const box = small
    ? { left: 5, right: width - 5, top: 5, bottom: height - 5 }
    : { left: 52, right: width - (columns ? 4 : 60), top: 12, bottom: height - 26 };
  const slot = (box.right - box.left) / count;
  const x = (i) => box.left + slot * (i + 0.5); // the middle of bucket i
  const y = (value) => box.bottom - (value / ticks.at(-1)) * (box.bottom - box.top);

  const root = svg("svg", {
    viewBox: `0 0 ${width} ${height}`, height, tabindex: 0, role: "img", "data-key": key,
    "aria-label": `${label}. Use the left and right arrow keys to read values.`,
  });

  if (!small) {
    for (const tick of ticks) {
      root.append(
        svg("line", { x1: box.left, x2: box.right, y1: y(tick), y2: y(tick), stroke: tick ? "var(--grid)" : "var(--axis)" }),
        svg("text", { x: box.left - 8, y: y(tick) + 4, "text-anchor": "end" }, tick.toLocaleString("en")),
      );
    }
    const labels = Math.max(2, Math.floor((box.right - box.left) / 90));
    const every = Math.ceil(count / labels);
    for (let i = 0; i < count; i += every) {
      root.append(svg("text", { x: x(i), y: height - 6, "text-anchor": "middle" }, axisLabel(report.bucket_starts[i], report)));
    }
  }

  const crosshair = svg("line", { y1: box.top, y2: box.bottom, stroke: "var(--axis)", visibility: "hidden" });
  root.append(crosshair);

  const endLabels = [];
  for (const { color, values, short } of series) {
    if (columns) {
      const w = Math.min(24, Math.max(1, slot - 2));
      values.forEach((value, i) => {
        if (!value) return;
        const r = Math.min(4, w / 2, box.bottom - y(value));
        const left = x(i) - w / 2;
        root.append(svg("path", { // a column with a rounded top
          fill: color,
          d: `M${left},${box.bottom}V${y(value) + r}q0,${-r} ${r},${-r}h${w - 2 * r}q${r},0 ${r},${r}V${box.bottom}Z`,
        }));
      });
      continue;
    }
    root.append(svg("path", {
      d: linePath(values, x, y), fill: "none", stroke: color,
      "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round",
    }));
    const last = values.findLastIndex((value) => value !== null);
    root.append(svg("circle", { cx: x(last), cy: y(values[last]), r: 4, fill: color, stroke: "var(--surface)", "stroke-width": 2 }));
    if (!small) endLabels.push({ x: x(last) + 8, y: y(values[last]) + 4, text: short });
  }
  // Name the lines at their ends, unless the names would overlap.
  if (endLabels.length < 2 || Math.abs(endLabels[0].y - endLabels[1].y) >= 14) {
    for (const end of endLabels) root.append(svg("text", { x: end.x, y: end.y }, end.text));
  }

  let current = count - 1;
  const select = (i, clientX, clientY) => {
    current = Math.max(0, Math.min(count - 1, i));
    crosshair.setAttribute("x1", x(current));
    crosshair.setAttribute("x2", x(current));
    crosshair.setAttribute("visibility", "visible");
    const area = root.getBoundingClientRect();
    showTooltip(
      clientX ?? area.left + x(current), clientY ?? area.top + box.top,
      timeLabel(report.bucket_starts[current], report),
      series.map((s) => [format(s.values[current]), s.name, s.color]),
    );
  };
  const leave = () => { crosshair.setAttribute("visibility", "hidden"); hideTooltip(); };
  root.onpointermove = (event) => {
    const position = event.clientX - root.getBoundingClientRect().left;
    select(Math.floor((position - box.left) / slot), event.clientX, event.clientY);
  };
  root.onpointerleave = leave;
  root.onfocus = () => { if (root.matches(":focus-visible")) select(current); };
  root.onblur = leave;
  root.onkeydown = (event) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    select(current + step);
  };
  container.replaceChildren(root);
}

function siteBars(container, sites) {
  const sorted = sites.filter((s) => s.median_ms !== null).sort((a, b) => b.median_ms - a.median_ms);
  if (sorted.length === 0) return container.replaceChildren(element("p", "No data yet.", "muted"));
  const maximum = Math.max(1, sorted[0].median_ms);
  container.replaceChildren(...sorted.map((site) => {
    const row = element("div", "", "bar");
    const track = element("div");
    const bar = element("i");
    bar.style.width = `${(site.median_ms / maximum) * 100}%`;
    track.append(bar, element("b", ms(site.median_ms)));
    row.append(element("span", site.name), track);
    row.onpointermove = (event) => showTooltip(event.clientX, event.clientY, site.name, [
      [ms(site.median_ms), "median"], [ms(site.p95_ms), "95th percentile"], [percent(site.uptime), "uptime"],
    ]);
    row.onpointerleave = hideTooltip;
    return row;
  }));
}

// ---------- Page ----------

function deleteButton(monitor) {
  const remove = element("button", "Delete");
  remove.dataset.key = `delete-${monitor.id}`;
  remove.setAttribute("aria-label", `Delete ${monitor.name}`);
  remove.onclick = async () => {
    if (!confirm(`Delete "${monitor.name}" and its history?`)) return;
    try {
      await api(`/api/monitors/${monitor.id}`, { method: "DELETE" });
      await refresh();
    } catch (error) {
      $("message").textContent = error.message;
    }
  };
  return remove;
}

function card(monitor, site, report) {
  const node = element("article", "", "panel card");
  const header = element("header");
  header.append(
    element("h3", monitor.name),
    element("span", monitor.status[0].toUpperCase() + monitor.status.slice(1), `status ${monitor.status}`),
  );
  const chart = element("div", "", "chart");
  const footer = element("footer");
  footer.append(element("span", `${percent(site?.uptime ?? null)} uptime · ${ms(site?.median_ms ?? null)}`, "muted"));
  // Main websites are shared by all users, so they have no delete button.
  if (!monitor.is_main) footer.append(deleteButton(monitor));
  node.append(header, element("div", monitor.error || monitor.url, "muted"), chart, footer);
  // Drawn later, because the graph needs to know how wide the card is.
  node.draw = () => timeGraph(chart, report, {
    key: `card-${monitor.id}`, label: `Response time of ${monitor.name}`, small: true, format: ms,
    series: [{ name: "median response", color: "var(--blue)", values: site?.trend_ms ?? [] }],
  });
  return node;
}

function tile(label, value, note) {
  const node = element("div", "", "panel tile");
  node.append(element("span", label, "muted"), element("strong", value), element("span", note, "muted"));
  return node;
}

function draw(monitors, report) {
  const focused = document.activeElement?.dataset?.key; // restored at the end
  hideTooltip();

  const { overall, timeline, sites } = report;
  const down = monitors.filter((m) => m.status === "down");
  const up = monitors.filter((m) => m.status === "up").length;
  $("tiles").replaceChildren(
    tile("Up now", `${up} of ${monitors.length}`, down.length ? `Down: ${down.map((m) => m.name).join(", ")}` : "None down"),
    tile("Uptime", percent(overall.uptime), "of checks succeeded"),
    tile("Median response", ms(overall.median_ms), "half were faster"),
    tile("Failed checks", overall.failed.toLocaleString("en"), `of ${overall.checks.toLocaleString("en")}`),
  );

  const siteById = new Map(sites.map((site) => [site.id, site]));
  const cards = monitors.map((m) => card(m, siteById.get(m.id), report));
  $("cards").replaceChildren(...cards);
  cards.forEach((node) => node.draw());
  $("empty").hidden = monitors.length > 0;

  timeGraph($("speed-chart"), report, {
    key: "speed", label: "Response time of all websites in milliseconds", format: ms,
    series: [
      { name: "median", short: "Median", color: "var(--blue)", values: timeline.map((b) => b.median_ms) },
      { name: "95th percentile", short: "95th", color: "var(--orange)", values: timeline.map((b) => b.p95_ms) },
    ],
  });
  timeGraph($("failed-chart"), report, {
    key: "failed", label: "Failed checks over time", columns: true, format: (value) => String(value),
    series: [{ name: "failed", color: "var(--bad)", values: timeline.map((b) => (b.checks ? b.failed : null)) }],
  });
  siteBars($("site-chart"), sites);

  $("site-table").replaceChildren(table(
    ["Website", "Uptime", "Checks", "Failed", "Average", "Median", "95th percentile", "Slowest"],
    sites.map((s) => [s.name, percent(s.uptime), s.checks, s.failed, ms(s.average_ms), ms(s.median_ms), ms(s.p95_ms), ms(s.max_ms)]),
  ));
  $("time-table").replaceChildren(table(
    ["Time", "Checks", "Failed", "Median", "95th percentile"],
    timeline
      .map((b, i) => [timeLabel(report.bucket_starts[i], report), b.checks, b.failed, ms(b.median_ms), ms(b.p95_ms)])
      .reverse(), // newest first
  ));

  if (focused) document.querySelector(`[data-key="${focused}"]`)?.focus({ preventScroll: true });
}

let latest = null;
let lastData = "";
let offline = false;
let requestNumber = 0;
let lastRefresh = 0;
const REFRESH_MS = 30000;

async function refresh() {
  const number = ++requestNumber;
  lastRefresh = Date.now();
  try {
    const [monitors, report] = await Promise.all([api("/api/monitors"), api(`/api/report?range=${$("range").value}`)]);
    if (number !== requestNumber) return; // a newer request was started meanwhile
    if (offline) { offline = false; $("message").textContent = ""; }
    // A new website gets its first result within seconds, so look again soon.
    if (monitors.some((m) => m.status === "pending")) lastRefresh = Date.now() - REFRESH_MS + 2000;
    // Redraw only when something changed.
    const data = JSON.stringify([monitors, report]);
    if (data === lastData) return;
    lastData = data;
    latest = [monitors, report];
    draw(...latest);
  } catch (error) {
    offline = true;
    $("message").textContent = `Cannot load data: ${error.message}`;
  }
}

$("range").onchange = refresh;

$("form").onsubmit = async (event) => {
  event.preventDefault();
  const form = event.target;
  const values = new FormData(form);
  $("message").textContent = "";
  try {
    await api("/api/monitors", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: values.get("name"),
        url: values.get("url"),
        interval_seconds: Number(values.get("interval")),
      }),
    });
    form.reset();
    refresh();
  } catch (error) {
    $("message").textContent = error.message;
  }
};

// The graphs are drawn for an exact width, so draw them again after a resize.
let resizeTimer;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => latest && draw(...latest), 150);
});

// Update every 30 seconds. If someone is reading a tooltip, wait until it closes.
setInterval(() => {
  if (Date.now() - lastRefresh >= REFRESH_MS && $("tooltip").hidden) refresh();
}, 1000);
refresh();
