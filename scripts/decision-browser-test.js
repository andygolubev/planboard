// A real poll and worker protocol in a disposable copy of the deployment plan.
// The only implementation output is a local text fixture.
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright";
import { serve } from "../src/server.js";

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "planboard-choices-"));
const output = path.resolve(process.env.PLANBOARD_BROWSER_OUTPUT || "test-results/decisions");
fs.mkdirSync(output, { recursive: true });
const plan = path.join(temp, "PLAN.md");
for (const file of ["PLAN.md", "PLAN.workflow.json"]) {
  fs.copyFileSync(new URL(`../examples/deployment/${file}`, import.meta.url), path.join(temp, file));
}
process.env.PLANBOARD_HOME = path.join(temp, "home");
process.env.PLANBOARD_STATE_DIR = path.join(temp, "state");
process.env.PLANBOARD_NO_OPEN = "1";
process.env.PLANBOARD_IDLE_TIMEOUT_MS = "0";
const port = await new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once("error", reject);
  probe.listen(0, "127.0.0.1", () => { const p = probe.address().port; probe.close(() => resolve(p)); });
});
const origin = `http://127.0.0.1:${port}`;
const start = () => serve({ host: "127.0.0.1", port, openPlan: plan });
let server, browser, page, url, owner, sequence = 0;
const errors = [];
async function request(route, data) {
  const response = await fetch(`${url}/api/${route}`, {
    method: data ? "POST" : "GET", headers: { "content-type": "application/json", origin },
    body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(20000),
  });
  const result = await response.json();
  assert.ok(response.ok, `${route}: ${JSON.stringify(result)}`);
  return result;
}
const call = (action, data) => request(`workflow/${action}`, { idempotency_key: `demo-${++sequence}`, ...data });
const poll = () => request(`poll?${new URLSearchParams({ ...owner, timeout: "12", owner: "Demo agent" })}`);
const eligible = async () => (await request("workflow/resume")).next_actions.map(a => a.task);
const capture = async name => {
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(output, name + ".png"), animations: "disabled" });
};
const align = async locator => {
  await locator.evaluate(el => {
    const board = document.querySelector("#board");
    board.scrollTop += el.getBoundingClientRect().top - board.getBoundingClientRect().top - 20;
  });
  await page.evaluate(() => new Promise(requestAnimationFrame));
};

try {
  server = await start();
  url = server.boardFor(plan).url;
  assert.deepEqual((await request("workflow")).specs.issues, []);
  const worker = await call("worker/register", { host: "codex", label: "Demo agent", workspace: temp });
  const identity = { worker: worker.id, worker_token: worker.worker_token };
  const acquire = async () => ({ worker: worker.id, token: (await call("worker/coordinator", identity)).token });
  owner = await acquire();
  assert.deepEqual(await eligible(), ["inventory"]);

  const executablePath = process.env.PLANBOARD_BROWSER || ["/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(p => fs.existsSync(p));
  browser = await chromium.launch(executablePath ? { executablePath } : {});
  const context = await browser.newContext({ viewport: { width: 1550, height: 1000 }, colorScheme: "light" });
  page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(url);
  const db = page.locator('[data-decision="database-engine"]');
  const button = name => db.getByRole("button", { name, exact: true });
  const radio = name => db.getByRole("radio", { name, exact: true });
  const instructions = "Use a persistent volume. Keep one writer.";
  await radio("PostgreSQL").waitFor();
  assert.equal(await db.getByRole("radio").count(), 3);
  assert.match(await db.locator("label.dc-option").filter({ hasText: "Recommended" }).innerText(), /PostgreSQL/);
  await align(db);
  await capture("proposed");
  const feedback = poll();
  await page.locator("#presence").filter({ hasText: "agent is listening" }).waitFor();
  await radio("PostgreSQL").focus();
  await page.keyboard.press("ArrowRight");
  assert.ok(await radio("SQLite").isChecked());
  await page.keyboard.press("Tab");
  assert.ok(await db.locator("textarea").evaluate(el => el === document.activeElement));
  await page.keyboard.type(instructions);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  const received = await feedback;
  assert.equal(received.status, "feedback");
  assert.deepEqual(received.notes, []);
  const [event] = received.decisions;
  assert.equal(event.type, "decision_selected");
  assert.equal(event.decision_id, "database-engine");
  assert.equal(event.selected_option, "sqlite");
  assert.equal(event.instructions, instructions);
  assert.equal(event.revision, 2);
  assert.deepEqual(await eligible(), ["inventory", "sqlite"]);
  await db.locator(".dc-answer").getByText(instructions).waitFor();
  assert.equal(await db.locator(".dc-option:visible").count(), 0);
  await align(db);
  await capture("selected");
  await page.locator("#toast").click();
  await button("Compare options").click();
  assert.equal(await db.locator(".dc-option:visible").count(), 3);
  await page.locator("#themeToggle").click();
  await align(db);
  await capture("comparison-dark");

  const run = await call("run/create", { ...owner, task: "sqlite" });
  const claim = await call("worker/claim", { ...identity, run: run.id });
  assert.equal(claim.packet.choices[0].instructions, instructions);
  await request("status", { item: "sqlite", status: "in_progress" });
  fs.mkdirSync(path.join(temp, "dry-run"));
  fs.writeFileSync(path.join(temp, "dry-run/sqlite.txt"), "volume=local\nwriters=1\n");
  const candidate = await call("run/submit", { attempt: claim.id, token: claim.token, summary: "Local SQLite configuration" });
  const job = candidate.jobs[0].id;
  const check = await call("validate/start", { ...identity, job });
  const result = await call("validate/result", { job, token: check.token, outcome: "passed",
    criteria: [{ id: "ac-sqlite", outcome: "passed" }], evidence: [{ name: "inspection.txt", text: "Local fixture specifies a volume and one writer." }] });
  assert.equal(result.gate.acceptance, "accepted");
  await request("status", { item: "sqlite", status: "done" });
  await page.locator('[data-item="sqlite"][data-status="done"] .wf-accepted').waitFor();
  const implementation = page.locator("#sec-implementation");
  assert.match(await implementation.innerText(), /1\/8 actions/);
  await align(implementation);
  await capture("progress");
  await page.reload();
  await db.locator(".dc-answer").getByText(instructions).waitFor();
  await server.close();
  server = await start();
  owner = await acquire();
  await page.goto(url);
  await db.locator(".dc-answer").getByText(instructions).waitFor();
  assert.match(await db.locator(".dc-answer").innerText(), /SQLite/);
  assert.deepEqual(await eligible(), ["inventory"]);
  await button("Reconsider").click();
  await radio("PostgreSQL").check();
  await db.locator("textarea").fill("Use managed PostgreSQL on AWS");
  let warning;
  page.once("dialog", dialog => { warning = dialog.message(); return dialog.dismiss(); });
  await button("Confirm selection").click();
  assert.match(warning, /sqlite.*stale/i);
  assert.equal((await request("decisions")).find(d => d.id === "database-engine").revision, 2);
  const changed = poll();
  page.once("dialog", dialog => dialog.accept());
  await button("Confirm selection").click();
  const change = (await changed).decisions[0];
  assert.equal(change.revision, 3);
  assert.equal(change.selected_option, "postgres");
  assert.deepEqual(change.stale_artifacts, [candidate.artifact.id]);
  assert.deepEqual(await eligible(), ["inventory", "postgres"]);
  assert.equal((await request("workflow")).results[result.result.id].fresh, false);
  await page.locator('[data-item="sqlite"] .wf-badge').filter({ hasText: "Excluded" }).waitFor();
  assert.match(await implementation.innerText(), /0\/8 actions/);
  await button("History").click();
  await db.getByText(instructions).waitFor();
  await align(db);
  await capture("history-dark");
  await page.locator("#toast").click();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#themeToggle").click();
  await button("Reconsider").click();
  await align(db);
  await capture("mobile");
  assert.ok(await db.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= window.innerWidth));

  // Exercise two and five options, long prose and focus in an ordinary plan.
  const plain = path.join(temp, "plain.md");
  fs.writeFileSync(plain, "# Options\n\n" + [2, 5].map(n => `:::decision id=test-${n}\n### Choose one of ${n}\n` +
    Array.from({ length: n }, (_, i) => `#### Choice ${i} {#id${i}}\n${"description".repeat(24)}\n`).join("") + ":::\n").join("\n"));
  await page.goto(server.boardFor(plain).url);
  for (const n of [2, 5]) {
    const card = page.locator(`[data-decision="test-${n}"]`);
    await card.getByRole("radio").first().waitFor();
    assert.equal(await card.getByRole("radio").count(), n);
    assert.ok(await card.evaluate(el => el.scrollWidth <= el.clientWidth));
  }
  const other = await page.context().newPage();
  other.on("pageerror", error => errors.push(error.message));
  await other.goto(page.url());
  const draft = other.locator('[data-decision="test-5"] textarea');
  await draft.fill("Keep my draft");
  const two = page.locator('[data-decision="test-2"]');
  await two.getByRole("radio").last().check();
  await two.locator("textarea").fill("Use <strong>literal text</strong>");
  await two.getByRole("button", { name: "Confirm selection" }).click();
  await other.locator('[data-decision="test-2"] .dc-answer').getByText("Use <strong>literal text</strong>").waitFor({ timeout: 5000 });
  assert.equal(await draft.inputValue(), "Keep my draft");
  fs.appendFileSync(plain, "\n- [ ] New action {#new}\n");
  await other.locator('[data-item="new"]').waitFor({ timeout: 5000 });
  assert.equal(await draft.inputValue(), "Keep my draft");
  await other.close();
  assert.deepEqual(errors, []);
  console.log(`Decision browser journey passed. Screenshots: ${output}`);
} catch (error) {
  if (page && !page.isClosed()) await capture("failure").catch(() => {});
  console.error("Browser exceptions:", errors);
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  fs.rmSync(temp, { recursive: true, force: true });
}
