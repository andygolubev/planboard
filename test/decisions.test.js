import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { Board } from "../src/board.js";
import { exportMarkdown } from "../src/export.js";
import { lint, parsePlan, setItemStatus } from "../src/plan.js";
import { readWorkflow } from "../src/workflow.js";

const proposal = `:::decision id=db item=deploy
### Choose storage
Keep the data after restart.

#### PostgreSQL {#pg}
Supports multiple writers.
Recommended: true
Rationale: Handles contention.
Advantages:
- Transactions
- Concurrency
Disadvantages:
- Maintenance
Effort: Medium
Risk: Low

#### SQLite {#lite}
Advantages:
- Embedded
Disadvantages:
- One writer
:::`;
const source = `---\ntitle: Example\n---\n# Pilot\n\n${proposal}\n\n- [ ] Deploy {#deploy}\n`;

test("readable decision syntax isolates inner headings, lists, trade-offs and stable references", () => {
  const model = parsePlan(source);
  assert.deepEqual(lint(model), []);
  assert.equal(model.sections.length, 1);
  assert.equal(model.items.length, 1);
  assert.equal(model.counts.total, 1);
  assert.match(model.html, /data-decision="db" data-line="6"/);
  const [d] = model.decisions;
  assert.deepEqual([d.id, d.title, d.item, d.description, d.recommendation, d.rationale],
    ["db", "Choose storage", "deploy", "Keep the data after restart.", "pg", "Handles contention."]);
  assert.deepEqual(d.options[0], { id: "pg", title: "PostgreSQL", description: "Supports multiple writers.",
    advantages: ["Transactions", "Concurrency"], disadvantages: ["Maintenance"], risk: "Low", effort: "Medium" });
  assert.equal(d.options[1].id, "lite");
});

test("decision round trip preserves front matter, CRLF, neighboring task lines and explicit IDs", () => {
  const original = source.replaceAll("\n", "\r\n");
  const changed = setItemStatus(original, "deploy", "done").source;
  assert.equal(changed, original.replace("[ ]", "[x]"));
  assert.deepEqual(parsePlan(original).decisions, parsePlan(changed).decisions);
  assert.equal(setItemStatus(changed, "deploy", "todo").source, original);
  const ordinary = parsePlan(`# Guide\n\n~~~markdown\n${proposal}\n~~~\n\n- [?] Ask {#ask}`);
  assert.deepEqual(ordinary.decisions, []);
  assert.equal(ordinary.counts.question, 1);
  assert.match(ordinary.html, /:::decision/);
  assert.doesNotMatch(ordinary.html, /data-decision=/);
});

test("invalid definitions are visible, escaped and unselectable without swallowing subsequent tasks", () => {
  for (const [input, problem] of [
    [source + "\n" + proposal, /duplicate decision/],
    [source.replace("{#lite}", "{#pg}"), /duplicate option/],
    [source.replace(/#### SQLite[\s\S]+?:::/, ":::"), /at least two/],
    [source.replace("item=deploy", "item=missing"), /unknown explicit item/],
    [source.replace("id=db", "id=bad?"), /expected :::decision/],
    [source.replace("{#lite}", ""), /expected ####/],
    [source.replace("{#lite}", "{#lite}\nRecommended: true"), /one recommendation/],
    [source.replace("\n:::\n", "\n"), /missing closing/],
  ]) {
    const model = parsePlan(input.replace("Choose storage", "<script>alert(1)</script>"));
    assert.deepEqual(model.decisions, []);
    assert.ok(lint(model).some(w => w.level === "error" && problem.test(w.message)));
    assert.match(model.html, /decision-error/);
    assert.ok(model.items.find(i => i.id === "deploy"));
    if (!problem.test("missing closing")) assert.doesNotMatch(model.html, /<script>/);
  }
});

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "planboard-decision-"));
  const file = path.join(dir, "PLAN.md");
  fs.writeFileSync(file, source);
  const open = () => { const b = new Board(file); b.refresh(); return b; };
  let board = open();
  t.after(async () => { await board.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { file, get board() { return board; }, restart: async () => { await board.close(); board = open(); } };
}
const selection = { selected_option: "lite", expected_revision: 1, instructions: "Pin version\nKeep backups", idempotency_key: "select-lite" };

test("plain plan selection, history, receipts and undelivered events survive restart", async t => {
  const f = fixture(t);
  const listener = f.board.waitForNotes({ timeoutMs: 500 });
  const selected = f.board.workflow.selectDecision("db", selection);
  const first = await listener.promise;
  assert.equal(first.status, "feedback");
  assert.equal(first.decisions[0].revision, 2);
  assert.equal(first.decisions[0].instructions, selection.instructions);
  assert.equal(first.decisions[0].type, "decision_selected");
  assert.deepEqual(first.notes, []);
  assert.equal(fs.readFileSync(f.file, "utf8"), source);
  await f.restart();
  assert.deepEqual(f.board.workflow.selectDecision("db", selection), selected);
  const second = await f.board.waitForNotes({ timeoutMs: 250 }).promise;
  assert.deepEqual(second.decisions, first.decisions);
  f.board.markDelivered([], first.decisions);
  const revision = f.board.workflow.state.revision;
  f.board.markDelivered([], second.decisions);
  assert.equal(f.board.workflow.state.revision, revision);
  await f.restart();
  assert.equal((await f.board.waitForNotes({ timeoutMs: 10 }).promise).status, "waiting");
  const workflow = f.board.state().workflow;
  assert.equal(workflow.enabled, false);
  assert.equal(workflow.decisions[0].history.length, 2);
  assert.deepEqual(readWorkflow(f.file, f.board.dir, f.board.model).decisions, workflow.decisions);
  const exported = exportMarkdown({ source, workflow, planPath: f.file, model: f.board.model, store: f.board.store });
  assert.match(exported, /selected lite/);
  assert.match(exported, /Pin version\n>     Keep backups/);
  assert.deepEqual(parsePlan(exported).decisions[0].options, parsePlan(source).decisions[0].options);
});

test("revisions fence stale writers, deduplicate retries and preserve instruction-only changes", t => {
  const { board } = fixture(t);
  const select = data => board.workflow.selectDecision("db", { ...selection, ...data });
  assert.throws(() => select({ selected_option: "unknown" }), /Unknown option/);
  assert.throws(() => select({ instructions: 42 }), /Instructions/);
  select({});
  assert.throws(() => select({ selected_option: "pg" }), { code: "IDEMPOTENCY_CONFLICT" });
  assert.throws(() => select({ idempotency_key: "another" }), { code: "REVISION_CONFLICT" });
  assert.throws(() => select({ expected_revision: 2, idempotency_key: "again" }), { code: "UNCHANGED" });
  select({ expected_revision: 2, instructions: "Revised", idempotency_key: "edit" });
  assert.deepEqual(board.state().workflow.decisions[0].history.map(h => h.instructions), ["", selection.instructions, "Revised"]);
});

test("an unrelated save keeps an answer, while editing or removing the proposal supersedes it", async t => {
  const { board, file } = fixture(t);
  board.workflow.selectDecision("db", selection);
  const first = await board.waitForNotes().promise;
  fs.writeFileSync(file, source.replace("# Pilot", "# Moved\n\nNew paragraph."));
  board.refresh();
  assert.equal(board.state().workflow.decisions[0].revision, 2);
  fs.writeFileSync(file, source.replace("{#lite}", "{#new}"));
  assert.throws(() => board.workflow.selectDecision("db", { ...selection, selected_option: "pg", expected_revision: 2, idempotency_key: "stale" }), { code: "REVISION_CONFLICT" });
  board.markDelivered([], first.decisions);
  const next = await board.waitForNotes({ timeoutMs: 100 }).promise;
  assert.deepEqual(next.decisions.map(e => [e.type, e.revision, e.previous_option]), [["decision_superseded", 3, "lite"]]);
  const d = board.state().workflow.decisions[0];
  assert.equal(d.status, "superseded");
  assert.equal(d.selected_option, null);
  board.workflow.selectDecision("db", { ...selection, selected_option: "pg", expected_revision: 3, idempotency_key: "updated" });
  fs.writeFileSync(file, source.replace(proposal, ""));
  board.refresh();
  const removed = board.state().workflow.decisions[0];
  assert.ok(removed.removed);
  assert.equal(removed.status, "superseded");
  assert.equal(removed.history.at(-2).selected_option, "pg");
  assert.throws(() => board.workflow.selectDecision("db", { ...selection, idempotency_key: "gone" }), /Unknown decision/);
});
