// Demo page wiring: the question form, the /ask stream, the agent's steps, the forecast chart and the limit messages.
import {
  TOOL_LABELS, WAKE_TEXT, answerFooter, checkSummary, formatDate, limitMessage, questionProblem, renderBody,
  renderForecasts, renderSources, renderStep, sseParser, wakeWatch,
} from "./render.mjs";

const $ = (id) => document.getElementById(id);
const page = $("page");
const form = $("ask");
const input = $("question");
const status = $("status");
const forecast = $("forecast");
const answer = $("answer");
const work = $("work");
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
}

function addStep(step) {
  lastStep = renderStep(document, steps, step);
  work.hidden = false;
}

function showMessage(text, kind) {
  answer.replaceChildren();
  answer.className = `card ${kind}`;
  addParagraph(answer, "", text);
  answer.hidden = false;
}

function showAnswer(event) {
  const seconds = (performance.now() - started) / 1000;
  if (event.forecasts?.length) {
    renderForecasts(document, $("players"), event.forecasts);
    forecast.hidden = false;
  }
  answer.replaceChildren();
  answer.className = "card";
  const body = document.createElement("div");
  body.className = "body";
  const count = renderBody(document, body, event.body ?? event.text, new Set(event.verified));
  const summary = checkSummary(count);
  if (summary) addParagraph(answer, "verified", summary);
  answer.appendChild(body);
  if (event.sources?.length) {
    addParagraph(answer, "sources-title", "Sources (Wikipedia, public text, not model output)");
    renderSources(document, answer, event.sources);
    addParagraph(answer, "muted", "Wikipedia text is available under CC BY-SA 4.0.");
  }
  if (event.notice) addParagraph(answer, "notice", event.notice);
  addParagraph(answer, "cost", answerFooter(event.cost_usd, seconds));
  if (!steps.children.length) addStep({ title: "No tools needed", done: true });
  if (summary) addStep({ title: "Checked every number", detail: `${count.verified} of ${count.total} found in the tool results`, done: true });
  answer.hidden = false;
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
    setStatus("Rewriting the answer…");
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
  answer.hidden = true;
  forecast.hidden = true;
  work.hidden = true;
  steps.replaceChildren();
  lastStep = null;
  started = performance.now();
  setStatus("Thinking…");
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
    if (answer.hidden) showMessage("The connection dropped. Please try again.", "error");
  } catch {
    showMessage("The connection dropped. Please try again.", "error");
  } finally {
    wake.stop();
    setStatus("");
    page.classList.remove("busy");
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
  if (problem) return showMessage(problem, "error");  // never sent: the API would answer 422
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
