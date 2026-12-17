// Demo page logic, with node's built-in test runner (no dependencies): node --test tests/js/
import assert from "node:assert/strict";
import { mock, test } from "node:test";

import {
  MAX_LEN, WAKE_MS, WAKE_TEXT, answerFooter, axisTicks, checkSummary, limitMessage, questionProblem, renderBody,
  renderPlayers, renderSources, renderStep, initials, pitchSpot, stamp, safeSourceUrl, sseParser, wakeWatch,
} from "../../scout/api/static/render.mjs";

// A minimal document: elements record their tag, attributes and children; text nodes hold raw strings.
// If anything parsed HTML, a tag outside the expected ones would appear in the tree.
function fakeDocument() {
  const element = (tag) => ({
    tag, attrs: {}, children: [], style: { setProperty(name, value) { this[name] = value; } },
    replaceChildren() { this.children = []; },
    appendChild(child) { this.children.push(child); return child; },
    setAttribute(name, value) { this.attrs[name] = value; },
  });
  return { createElement: element, createElementNS: (ns, tag) => element(tag), createTextNode: (text) => ({ text }) };
}

function tags(node, out = new Set()) {
  if (node.tag) out.add(node.tag);
  for (const child of node.children ?? []) tags(child, out);
  return out;
}

function text(node) {
  return node.text ?? (node.children ?? []).map(text).join("");
}

test("answers render as text: HTML in an answer is never turned into elements", () => {
  const doc = fakeDocument();
  const root = doc.createElement("div");
  const evil = '<img src=x onerror="alert(1)"> <script>alert(2)</script> **<a href="javascript:x">bold</a>**';
  renderBody(doc, root, `Intro ${evil}\n\n- item <b>one</b>\n- **two**\n\n### Heading`);
  assert.deepEqual([...tags(root)].sort(), ["div", "li", "p", "strong", "ul"]);
  assert.ok(text(root).includes('<img src=x onerror="alert(1)">'));
  assert.ok(text(root).includes("<script>alert(2)</script>"));
  assert.ok(text(root).includes("<b>one</b>"));
});

test("bullets and bold use only p, ul, li and strong", () => {
  const doc = fakeDocument();
  const root = doc.createElement("div");
  renderBody(doc, root, "The model forecasts **-18.6%**.\n\n- Value: EUR 100.0m\n- Age: 23.1");
  const [p, ul] = root.children;
  assert.equal(p.tag, "p");
  assert.equal(p.children[1].tag, "strong");
  assert.equal(text(p.children[1]), "-18.6%");
  assert.equal(ul.tag, "ul");
  assert.deepEqual(ul.children.map(text), ["Value: EUR 100.0m", "Age: 23.1"]);
});

function byClass(node, name, out = []) {
  if (node.attrs?.class?.split(" ").includes(name)) out.push(node);
  for (const child of node.children ?? []) byClass(child, name, out);
  return out;
}

test("only numbers the server verified are marked; refs and list markers don't count", () => {
  const doc = fakeDocument();
  const root = doc.createElement("div");
  const body = "Not €300 million.\n\n1. **-18.6%** from EUR 100.0m on 12 June 2026 [wiki 1]";
  const count = renderBody(doc, root, body, new Set(["18.6", "100.0", "12", "2026", "1"]));
  assert.deepEqual(byClass(root, "num").map(text), ["-18.6%", "100.0m", "12 June 2026"]);
  assert.deepEqual(count, { verified: 3, total: 4 });
  assert.equal(text(root), "Not €300 million.1. -18.6% from EUR 100.0m on 12 June 2026 [wiki 1]");  // no text lost
  assert.match(checkSummary(count), /^3 of 4 numbers verified against tool output; the rest/);
  assert.equal(checkSummary({ verified: 0, total: 1 }), "");
  assert.equal(checkSummary({ verified: 3, total: 3 }), "All 3 numbers were verified against tool output");
  assert.equal(answerFooter(0.000818, 5.26), "This answer cost US$0.0008 and took 5.3 s");
});

test("a Markdown table becomes a table whose cells are text", () => {
  const doc = fakeDocument();
  const root = doc.createElement("div");
  const body = "| | Musiala | <b>Wirtz</b> |\n|---|:---:|---|\n| Change | **-32.6%** | -18.6% |\n\nAfter\n- a\n  - b";
  const count = renderBody(doc, root, body, new Set(["32.6", "18.6"]));
  const [table, p, ul] = root.children;
  assert.deepEqual(table.children.map((r) => r.children.map((c) => `${c.tag}:${text(c)}`)),
    [["td:", "th:Musiala", "th:<b>Wirtz</b>"], ["th:Change", "td:-32.6%", "td:-18.6%"]]);
  assert.equal(text(p), "After");
  assert.deepEqual(ul.children.map((li) => li.attrs.class), [undefined, "sub"]);
  assert.equal(count.verified, 2);
  assert.ok(!tags(root).has("b"));
});

test("each player file holds the card, the pitch spot and the valuation on one axis", () => {
  const doc = fakeDocument();
  const root = doc.createElement("div");
  const player = (name, now, predicted, low, high) => ({ player_id: 1, name, club: "C", league: "L", age: 23.1,
    position: "Midfield", detailed_position: "Attacking Midfield", market_value_eur_m: now,
    forecast: { predicted_change_pct: -18.6, implied_value_eur_m: { predicted, low, high } } });
  renderPlayers(doc, root, [player("<b>Florian</b> Wirtz", 100, 81.4, 59.1, 120.5), player("Pedri", 2, 2.5, null, null)]);
  assert.deepEqual(axisTicks(120.5), [0, 25, 50, 75, 100, 125]);
  assert.deepEqual(axisTicks(0.3), [0, 0.1, 0.2, 0.3]);
  const [band, ...others] = byClass(root, "band");
  assert.equal(others.length, 0);  // no interval, no band
  assert.equal(band.style.left, `${(59.1 / 125) * 100}%`);
  assert.equal(byClass(root, "now")[0].style.left, "80%");
  const all = text(root);
  assert.ok(all.includes("€59.1m to €120.5m") && all.includes("−18.6%") && all.includes("<b>Florian</b> Wirtz"));
  assert.ok(all.includes("Attacking Midfield") && all.includes("23.1"));
  assert.deepEqual(byClass(root, "photo").map(text), ["<W", "PE"]);  // initials, as text
  assert.equal(byClass(root, "spot").length, 2);
  assert.deepEqual(pitchSpot("Centre-Forward", "Attack"), [34, 15]);
  assert.deepEqual(pitchSpot(null, "Defender"), [34, 84]);
  assert.equal(pitchSpot(null, null), null);
  assert.equal(initials("Vinicius Junior"), "VJ");
});

test("the stamp says Verified only when every number came from the tools", () => {
  const doc = fakeDocument();
  const el = doc.createElement("p");
  stamp(doc, el, { verified: 17, total: 17 });
  assert.equal(text(el), "Verified17 of 17 numbers found in tool output");
  stamp(doc, el, { verified: 11, total: 12 });
  assert.equal(text(el), "Checked11 of 12 numbers found in tool output");
  stamp(doc, el, { verified: 0, total: 3 });
  assert.equal(text(el), "");
});

test("a step shows the tool, its input as text and its time", () => {
  const doc = fakeDocument();
  const root = doc.createElement("ol");
  const step = renderStep(doc, root, { title: "search_players", input: { name: "<img src=x>", limit: 5 } });
  assert.equal(root.children[0].attrs.class, "pending");
  step.finish(30, false);
  assert.equal(root.children[0].attrs.class, "done");
  assert.equal(text(root), "search_players30 msname: <img src=x> · limit: 5");
});

test("source links: only https Wikipedia language or mobile subdomains", () => {
  for (const ok of ["https://en.wikipedia.org/w/index.php?oldid=1358782593",
                    "https://en.wikipedia.org/w/index.php?title=Jude+Bellingham&action=history",
                    "https://en.m.wikipedia.org/w/index.php?oldid=1", "https://EN.Wikipedia.org/wiki/X"]) {
    assert.ok(safeSourceUrl(ok), ok);
  }
  for (const bad of ["https://wikipedia.org/wiki/X",  // bare domain: the portal only, never a revision (rejected)
                     "javascript:alert(1)", "data:text/html,<b>x</b>", "http://en.wikipedia.org/wiki/X",
                     "https://evil.com/wiki/X", "https://wikipedia.org.evil.com/x", "https://en.wikipedia.org@evil.com/x",
                     "https://user:pw@en.wikipedia.org/x", "https://evil.com/?u=https://en.wikipedia.org",
                     "//en.wikipedia.org/wiki/X", "https://en.wikipedia.org:8443/x", "https://enwikipedia.org/x",
                     "https://en.wikipedia.org.", "", null, undefined]) {
    assert.equal(safeSourceUrl(bad), null, String(bad));
  }
});

test("a rejected source URL renders as plain text, a good one as a link", () => {
  const doc = fakeDocument();
  const root = doc.createElement("div");
  renderSources(doc, root, [
    { ref: 1, player: "Jude Bellingham", revision_date: "2026-06-10",
      revision_url: "https://en.wikipedia.org/w/index.php?oldid=1358782593",
      history_url: "javascript:alert(1)" },
  ]);
  const links = [];
  (function walk(n) { if (n.tag === "a") links.push(n); (n.children ?? []).forEach(walk); })(root);
  assert.equal(links.length, 1);
  assert.equal(links[0].attrs.href, "https://en.wikipedia.org/w/index.php?oldid=1358782593");
  assert.equal(links[0].attrs.rel, "noopener noreferrer");
  assert.ok(text(root).includes("page history (authors)"));  // shown, but not linked
});

test("questions outside 3–500 characters are not sent", () => {
  assert.ok(questionProblem(""));
  assert.ok(questionProblem("  a "));
  assert.ok(questionProblem("x".repeat(MAX_LEN + 1)));
  assert.equal(questionProblem("Who?"), null);
  assert.equal(questionProblem("x".repeat(MAX_LEN)), null);
});

test("server-sent events split across chunks still parse", () => {
  const events = [];
  const feed = sseParser((e) => events.push(e));
  feed('data: {"type": "tool_call", "na');
  feed('me": "search_players"}\n\ndata: {"type": "answer", "body": "a\\n\\nb"}\n');
  assert.equal(events.length, 1);
  feed("\n");
  assert.deepEqual(events.map((e) => e.type), ["tool_call", "answer"]);
  assert.equal(events[1].body, "a\n\nb");
});

test("the waking notice appears after 5 s without an event and the timer restarts on each event", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    let shown = "";
    const wake = wakeWatch(() => { shown = WAKE_TEXT; });  // the page's own timer (app.mjs uses the same helper)
    wake.restart();
    mock.timers.tick(WAKE_MS - 1);
    wake.restart();  // an event arrived
    mock.timers.tick(WAKE_MS - 1);
    assert.equal(shown, "");
    mock.timers.tick(1);
    assert.equal(shown, "Waking up the demo, the first answer can take about 20 s.");
    shown = "";
    wake.restart();
    wake.stop();  // the answer completed
    mock.timers.tick(WAKE_MS * 2);
    assert.equal(shown, "");
  } finally {
    mock.timers.reset();
  }
});

test("429 messages explain the limits and when to retry", () => {
  assert.match(limitMessage("42"), /5 questions a minute and 20 a day.*try again in 42 seconds/);
  assert.match(limitMessage("3600", new Date("2026-10-22T23:00:00Z")), /reset at midnight UTC/);
  assert.match(limitMessage(null), /60 seconds/);
});
