// Demo page wiring: the question form, the /ask stream, the scouting report (player file, notes, research log, stamp)
// and the limit messages.
import {
  TOOL_LABELS, WAKE_TEXT, answerFooter, checkSummary, formatDate, limitMessage, questionProblem, renderBody,
  renderPlayers, renderSources, renderStep, sseParser, stamp, wakeWatch,
} from "./render.mjs";

const $ = (id) => document.getElementById(id);
const page = $("page");
const form = $("ask");
const input = $("question");
const status = $("status");
const players = $("players");
const notes = $("notes");
const answer = $("answer");
const log = $("log");
const steps = $("steps");
const buttons = document.querySelectorAll("button");

let started = 0;
let lastStep = null;

function setStatus(text) {
  status.textContent = text;
}

const wake = wakeWatch(() => setStatus(WAKE_TEXT));

function addParagraph(parent, className, text) {
  const p = document.createElement("p");
  p.className = className;
  p.textContent = text;
  parent.appendChild(p);
  return p;
}

function addStep(step) {
  lastStep = renderStep(document, steps, step);
}

// The file fills in line by line, then the stamp lands (style.css; reduced motion: no movement, no delay)
function fillIn(stampEl) {
  const lines = [...document.querySelectorAll("#players .line, #answer > *, #answer .body > *")];
  lines.forEach((el, i) => {
    el.classList.add("fill");
    el.style.setProperty("--i", Math.min(i, 16));
  });
  stampEl.style.setProperty("--i", Math.min(lines.length, 16) + 3);
}

function showMessage(text, kind) {
  answer.replaceChildren();
  addParagraph(answer, kind, text);
  $("stamp").hidden = true;
  notes.hidden = false;
  $("doc").textContent = "Scouting report";
}

function showAnswer(event) {
  const seconds = (performance.now() - started) / 1000;
  if (event.forecasts?.length) {
    renderPlayers(document, players, event.forecasts);
    players.hidden = false;
    $("ref").textContent = event.forecasts.length === 1
      ? `Player no. ${event.forecasts[0].player_id} · 12-month outlook` : `${event.forecasts.length} players · 12-month outlook`;
  }
  answer.replaceChildren();
  const body = document.createElement("div");
  body.className = "body";
  const count = renderBody(document, body, event.body ?? event.text, new Set(event.verified));
  answer.appendChild(body);
  if (event.sources?.length) {
    addParagraph(answer, "sources-title", "Sources (Wikipedia, public text, not model output)");
    renderSources(document, answer, event.sources);
    addParagraph(answer, "fine", "Wikipedia text is available under CC BY-SA 4.0.");
  }
  if (event.notice) addParagraph(answer, "fine notice", event.notice);
  const summary = checkSummary(count);
  stamp(document, $("stamp"), count);
  $("stamp").hidden = !summary;
  if (!steps.children.length) addStep({ title: "No tools needed", done: true });
  if (summary) addStep({ title: "Checked every number", detail: `${count.verified} of ${count.total} found in the tool results`, done: true });
  $("cost").textContent = answerFooter(event.cost_usd, seconds);
  notes.hidden = false;
  fillIn($("stamp"));
}

function onEvent(event) {
  wake.restart();
  if (event.type === "tool_call") {
    setStatus(TOOL_LABELS[event.name] ?? "Working…");
    addStep({ title: event.name, input: event.input });
  } else if (event.type === "tool_result" || event.type === "tool_error") {
    lastStep?.finish(event.ms, event.type === "tool_error");
    setStatus(event.type === "tool_error" ? "Retrying a lookup…" : "Reading the results…");
  } else if (event.type === "retry") {
    setStatus("Rewriting the notes…");
    addStep({ title: "Draft rejected", detail: "It failed the number or source check, so the agent rewrites it", failed: true });
  } else if (event.type === "answer") {
    showAnswer(event);
  } else if (event.type === "refused" || event.type === "blocked") {
    showMessage(event.text, "declined");
  }
}

async function ask(question) {
  const focused = document.activeElement;  // disabling a focused button drops keyboard focus: put back at the end
  for (const b of buttons) b.disabled = true;
  page.classList.add("asked", "busy");
  $("doc").textContent = "Scouting report";
  $("ref").textContent = "Researching…";
  players.hidden = true;
  notes.hidden = true;
  log.hidden = false;
  steps.replaceChildren();
  $("cost").textContent = "";
  lastStep = null;
  started = performance.now();
  setStatus("Opening the file…");
  wake.restart();
  try {
    const response = await fetch("/ask", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question }),
    });
    if (response.status === 429) return showMessage(limitMessage(response.headers.get("Retry-After")), "error");
    if (response.status === 422) return showMessage("Questions need 3 to 500 characters.", "error");
    if (!response.ok || !response.body) return showMessage("Something went wrong. Please try again.", "error");
    const parse = sseParser(onEvent);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      parse(value);
    }
    if (notes.hidden) showMessage("The connection dropped. Please try again.", "error");
  } catch {
    showMessage("The connection dropped. Please try again.", "error");
  } finally {
    wake.stop();
    setStatus("");
    page.classList.remove("busy");
    if ($("ref").textContent === "Researching…") $("ref").textContent = "12-month outlook";
    for (const b of buttons) b.disabled = false;
    if (document.activeElement === document.body) focused?.focus({ preventScroll: true });
  }
}

function updateCount() {
  $("count").textContent = `${input.value.length}/500`;
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  if ($("send").disabled) return;
  const problem = questionProblem(input.value);
  if (problem) {  // never sent: the API would answer 422
    page.classList.add("asked");
    log.hidden = true;
    players.hidden = true;
    return showMessage(problem, "error");
  }
  ask(input.value.trim());
});

input.addEventListener("input", updateCount);
input.addEventListener("keydown", (e) => {  // Enter sends, Shift+Enter adds a line (isComposing: an IME is open)
  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  form.requestSubmit();
});

for (const example of document.querySelectorAll("[data-example]")) {
  example.closest("button").addEventListener("click", () => {
    input.value = example.textContent;
    updateCount();
    scrollTo({ top: 0 });
    ask(input.value);
  });
}

fetch("/meta")
  .then((r) => (r.ok ? r.json() : Promise.reject()))
  .then((meta) => { $("as-of").textContent = ` · data as of ${formatDate(meta.data_as_of)}`; })
  .catch(() => {});
