// Pure functions for the demo page (no globals: the document is passed in, so node --test can run them).
// Model output is only ever put into the page as text nodes; the only elements built from it are p, ul, li, strong,
// span (verified numbers) and table, tr, th, td.

export const MIN_LEN = 3;
export const MAX_LEN = 500;
export const WAKE_MS = 5000;
export const WAKE_TEXT = "Waking up the demo, the first answer can take about 20 s.";
export const TOOL_LABELS = {
  search_players: "Searching players…",
  get_player: "Looking up the player…",
  predict_value_change: "Reading the model's forecast…",
  compare_players: "Comparing players…",
  search_text: "Searching Wikipedia…",
};

// Calls onWake after WAKE_MS without an event; restart() on every event, stop() when the answer is complete
export function wakeWatch(onWake, ms = WAKE_MS) {
  let timer = null;
  return {
    restart() { clearTimeout(timer); timer = setTimeout(onWake, ms); },
    stop() { clearTimeout(timer); },
  };
}

// null if the question can be sent, else why not (the API enforces the same 3–500 characters)
export function questionProblem(question) {
  if (question.trim().length < MIN_LEN) return `Questions need at least ${MIN_LEN} characters.`;
  if (question.length > MAX_LEN) return `Questions can be at most ${MAX_LEN} characters.`;
  return null;
}

// Server-sent events arrive in arbitrary chunks: buffer until a blank line, then hand over each event's data
export function sseParser(onEvent) {
  let buffer = "";
  return (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = block.split("\n").filter((l) => l.startsWith("data: ")).map((l) => l.slice(6)).join("\n");
      if (data) onEvent(JSON.parse(data));
    }
  };
}

// A source link is built only from the structured `sources` field and only to a Wikipedia language or mobile
// subdomain over https (en.wikipedia.org, en.m.wikipedia.org). The bare wikipedia.org is rejected: it hosts only the
// portal, never a revision, and requiring a subdomain keeps the rule a plain suffix check. Anything else: no link.
export function safeSourceUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  if (!url.hostname.endsWith(".wikipedia.org")) return null;
  return url.href;
}

// The server's number pattern (scout/agent/numbers.py NUMBER), plus a sign and a unit so "-18.6%" is marked whole
const NUMBER = /(?<![\w.])([+\-−]?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(%|m\b)?/g;

// "12 June 2026" gets one mark, not two
const DATE = /(\d{1,2} (?:January|February|March|April|May|June|July|August|September|October|November|December) \d{4})/;

// Text with the verified numbers in <span class="num">; [wiki n] refs aren't claims, so their digits don't count
function appendText(doc, parent, text, verified, count) {
  const add = (t) => t && parent.appendChild(doc.createTextNode(t));
  const mark = (t) => {
    const span = parent.appendChild(doc.createElement("span"));
    span.setAttribute("class", "num");
    span.appendChild(doc.createTextNode(t));
  };
  for (const part of text.split(DATE).flatMap((t) => t.split(/(\[wiki \d+\]|^\d+[.)]\s)/))) {
    if (/^(\[wiki|\d+[.)]\s$)/.test(part)) {
      add(part);
      continue;
    }
    if (DATE.test(part) && part.match(/\d+/g).every((n) => verified.has(n))) {
      count.total += 1;
      count.verified += 1;
      mark(part);
      continue;
    }
    let from = 0;
    for (const m of part.matchAll(NUMBER)) {
      count.total += 1;
      if (!verified.has(m[2])) continue;
      count.verified += 1;
      add(part.slice(from, m.index));
      mark(m[0]);
      from = m.index + m[0].length;
    }
    add(part.slice(from));
  }
}

// **bold** becomes strong; everything else stays text
function appendInline(doc, parent, line, verified, count) {
  line.split(/\*\*(.+?)\*\*/).forEach((part, i) => {
    if (part) appendText(doc, i % 2 ? parent.appendChild(doc.createElement("strong")) : parent, part, verified, count);
  });
}

// The answer body as paragraphs, bullet lists and simple tables. Never parses HTML: "<b>" in an answer stays the text "<b>".
// `verified`: the numbers the server found in this turn's tool results. Returns how many numbers were marked.
export function renderBody(doc, container, body, verified = new Set()) {
  const count = { verified: 0, total: 0 };
  let list = null;
  let table = null;
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!/^\|.*\|$/.test(line)) table = null;
    if (!line) {
      list = null;
      continue;
    }
    if (/^\|.*\|$/.test(line)) {  // "| a | b |"; the first row is the header, "|---|---|" is skipped
      list = null;
      if (/^[|\s:-]+$/.test(line)) continue;
      const header = !table;
      table ??= container.appendChild(doc.createElement("table"));
      const row = table.appendChild(doc.createElement("tr"));
      line.slice(1, -1).split("|").forEach((cell, i) => {
        const heading = cell.trim() && (header || i === 0);
        const el = row.appendChild(doc.createElement(heading ? "th" : "td"));
        if (heading) el.setAttribute("scope", header ? "col" : "row");
        appendInline(doc, el, cell.trim(), verified, count);
      });
      continue;
    }
    const bullet = line.match(/^[-*•]\s+(.*)$/);
    if (bullet) {
      if (!list) list = container.appendChild(doc.createElement("ul"));
      const item = list.appendChild(doc.createElement("li"));
      if (/^\s{2}/.test(raw)) item.setAttribute("class", "sub");  // a nested bullet
      appendInline(doc, item, bullet[1], verified, count);
    } else {
      list = null;
      appendInline(doc, container.appendChild(doc.createElement("p")), line.replace(/^#+\s*/, ""), verified, count);
    }
  }
  return count;
}

// "found in", not "true": the check matches numbers, not what the sentence says about them (SECURITY.md)
export function checkSummary({ verified, total }) {
  if (!verified) return "";
  if (verified === total) return `${total === 1 ? "The number was" : `All ${total} numbers were`} verified against tool output`;
  return `${verified} of ${total} numbers verified against tool output; the rest come from your question or Scout's fixed facts`;
}

export function answerFooter(costUsd, seconds) {
  return `This answer cost US$${(costUsd ?? 0).toFixed(4)} and took ${seconds.toFixed(1)} s`;
}

export function formatDate(iso) {
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function element(doc, parent, tag, className, text) {
  const el = parent.appendChild(doc.createElement(tag));
  if (className) el.setAttribute("class", className);
  if (text) el.appendChild(doc.createTextNode(text));
  return el;
}

// One row of the research log. A tool row starts pending; finish(ms, failed) adds its time.
export function renderStep(doc, container, { title, input, detail, done, failed }) {
  const item = element(doc, container, "li", failed ? "failed" : done ? "done" : "pending");
  element(doc, item, "span", input ? "step-title tool" : "step-title", title);
  const time = element(doc, item, "span", "step-time");
  const args = Object.entries(input ?? {}).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`).join(" · ");
  if (detail || args) element(doc, item, "span", "step-detail", (detail ?? args).slice(0, 160));
  return {
    finish(ms, error) {
      item.setAttribute("class", error ? "failed" : "done");
      time.appendChild(doc.createTextNode(error ? "invalid call" : ms < 1 ? "<1 ms" : `${ms} ms`));
    },
  };
}

// The stamp on the notes: VERIFIED when every number was found in the tool results, CHECKED when some came from the
// question or Scout's fixed facts. Empty when the answer has no number from a tool.
export function stamp(doc, el, { verified, total }) {
  el.replaceChildren();
  if (!verified) return;
  element(doc, el, "b", "", verified === total ? "Verified" : "Checked");
  element(doc, el, "span", "", `${verified} of ${total} ${total === 1 ? "number" : "numbers"} found in tool output`);
}

// Axis ticks from 0 to just above `max`, at a 1, 2, 2.5 or 5 × 10^n step (at most 5 intervals)
export function axisTicks(max) {
  const power = 10 ** Math.floor(Math.log10(max / 5));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * power).find((s) => s * 5 >= max);
  return Array.from({ length: Math.ceil(max / step - 1e-9) + 1 }, (_, i) => Number((i * step).toPrecision(6)));
}

const euros = (m) => `€${m.toFixed(1)}m`;

export function initials(name) {
  const words = name.split(/\s+/).filter(Boolean);
  return (words.length > 1 ? words[0][0] + words.at(-1)[0] : (words[0] ?? "?").slice(0, 2)).toUpperCase();
}

// Where a detailed position sits on a pitch 68 wide and 105 long, attacking upwards; the broad position otherwise
const SPOTS = {
  Goalkeeper: [34, 98], "Centre-Back": [34, 86], "Left-Back": [9, 80], "Right-Back": [59, 80],
  "Defensive Midfield": [34, 69], "Central Midfield": [34, 57], "Left Midfield": [9, 54], "Right Midfield": [59, 54],
  "Attacking Midfield": [34, 41], "Left Winger": [11, 30], "Right Winger": [57, 30], "Second Striker": [34, 26],
  "Centre-Forward": [34, 15], Defender: [34, 84], Midfield: [34, 55], Attack: [34, 20],
};
export const pitchSpot = (detailed, broad) => SPOTS[detailed] ?? SPOTS[broad] ?? null;

const SVG = "http://www.w3.org/2000/svg";
const PITCH = "M0 52.5H68M13.84 0V16.5H54.16V0M24.84 0V5.5H43.16V0M13.84 105V88.5H54.16V105M24.84 105V99.5H43.16V105"
  + "M26.7 16.5a9.15 9.15 0 0 0 14.6 0M26.7 88.5a9.15 9.15 0 0 1 14.6 0";

function svg(doc, parent, tag, attrs) {
  const el = parent.appendChild(doc.createElementNS(SVG, tag));
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function miniPitch(doc, parent, spot) {
  const root = svg(doc, parent, "svg", { class: "pitch", viewBox: "-2 -2 72 109", "aria-hidden": "true" });
  const g = svg(doc, root, "g", { fill: "none", stroke: "currentColor", "stroke-width": ".8" });
  svg(doc, g, "rect", { width: 68, height: 105 });
  svg(doc, g, "path", { d: PITCH });
  svg(doc, g, "circle", { cx: 34, cy: 52.5, r: 9.15 });
  if (spot) svg(doc, root, "circle", { class: "spot", cx: spot[0], cy: spot[1], r: 4.6 });
}

// One player file per forecast: the card (initials, name, position on a pitch, age, club, league) and the valuation
// (today, the forecast as a tag, the 80% interval as a band on an axis shared by every player). All figures are the
// API's `forecasts` (read from the database), never parsed from the answer. Plot marks are hidden from screen readers
// because every value in them is also text.
export function renderPlayers(doc, container, forecasts) {
  container.replaceChildren();
  const values = forecasts.map((p) => ({ now: p.market_value_eur_m, ...p.forecast.implied_value_eur_m }));
  const ticks = axisTicks(Math.max(...values.flatMap((v) => [v.now, v.predicted, v.high ?? 0]), 0.1));
  const at = (v) => (v / ticks.at(-1)) * 100;
  forecasts.forEach((p, i) => {
    const { now, predicted, low, high } = values[i];
    const pct = p.forecast.predicted_change_pct;
    const entry = element(doc, container, "article", "entry");
    const card = element(doc, entry, "div", "card");
    const photo = element(doc, card, "div", "photo line");
    photo.setAttribute("aria-hidden", "true");
    element(doc, photo, "b", "", initials(p.name));
    element(doc, card, "h2", "line", p.name);
    const fields = element(doc, card, "dl", "fields");
    for (const [label, value] of [["Position", p.detailed_position ?? p.position], ["Age", String(p.age)],
      ["Club", p.club], ["League", p.league]]) {
      const row = element(doc, fields, "div", "line");
      element(doc, row, "dt", "", label);
      element(doc, row, "dd", "", value ?? "unknown");
    }
    miniPitch(doc, element(doc, card, "div", "where line"), pitchSpot(p.detailed_position, p.position));
    const value = element(doc, entry, "div", "valuation");
    element(doc, value, "h3", "line", "Valuation");
    const facts = element(doc, value, "dl", "facts");
    const fact = (className, label, text, extra) => {
      const group = element(doc, facts, "div", `${className} line`);
      element(doc, group, "dt", "", label);
      const dd = element(doc, group, "dd", "", text);
      if (extra) element(doc, dd, "span", "change", extra);
    };
    fact("is-now", "Value today", euros(now));
    fact("is-next", "In 12 months (model)", euros(predicted), `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${Math.abs(pct).toFixed(1)}%`);
    if (low != null) fact("is-range", "80% interval", `${euros(low)} to ${euros(high)}`);
    const plot = element(doc, value, "div", "plot line");
    plot.setAttribute("aria-hidden", "true");
    for (const t of ticks) element(doc, plot, "i", "tick").style.left = `${at(t)}%`;
    if (low != null) {
      const band = element(doc, plot, "i", "band");
      band.style.left = `${at(low)}%`;
      band.style.width = `${at(high) - at(low)}%`;
    }
    element(doc, plot, "i", "now").style.left = `${at(now)}%`;
    const next = element(doc, plot, "i", "next");
    next.style.left = `${at(predicted)}%`;
    next.style.setProperty("--travel", `${at(now) - at(predicted)}`);  // the marker starts at today's value
    const axis = element(doc, value, "div", "axis line");
    axis.setAttribute("aria-hidden", "true");
    for (const t of ticks) element(doc, axis, "span", "", `€${t}m`).style.left = `${at(t)}%`;
  });
  element(doc, container, "p", "fine line", "Model output. Today's values are Transfermarkt crowd estimates, not transfer fees.");
}

// Sources from structured fields: "[wiki n] Player, Wikipedia revision of DATE · page history"
export function renderSources(doc, container, sources) {
  const list = doc.createElement("ul");
  for (const src of sources) {
    const item = list.appendChild(doc.createElement("li"));
    item.appendChild(doc.createTextNode(`[wiki ${Number(src.ref)}] `));
    appendLink(doc, item, src.revision_url, `${src.player}, Wikipedia revision of ${src.revision_date}`);
    item.appendChild(doc.createTextNode(" · "));
    appendLink(doc, item, src.history_url, "page history (authors)");
  }
  container.appendChild(list);
}

function appendLink(doc, parent, rawUrl, label) {
  const href = safeSourceUrl(rawUrl);
  if (!href) {
    parent.appendChild(doc.createTextNode(label));
    return;
  }
  const a = doc.createElement("a");
  a.setAttribute("href", href);
  a.setAttribute("rel", "noopener noreferrer");
  a.appendChild(doc.createTextNode(label));
  parent.appendChild(a);
}

// HTTP 429: the limits in plain words, and when to retry (Retry-After in seconds)
export function limitMessage(retryAfter, now = new Date()) {
  const seconds = Math.max(1, Number.parseInt(retryAfter, 10) || 60);
  const rule = "The demo allows 5 questions a minute and 20 a day per connection.";
  if (seconds <= 120) return `${rule} Please try again in ${seconds} seconds.`;
  const at = new Date(now.getTime() + seconds * 1000);
  const local = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return `${rule} Today's questions are used up; they reset at midnight UTC (${local} your time).`;
}
