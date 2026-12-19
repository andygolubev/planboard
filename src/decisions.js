// Interactive choices are independent of the indexed architecture records in
// specs.decisions. Only the current answer and a definition fingerprint live in
// state. History and undelivered feedback come from the same journal events.
import { digest, fail, requireString } from "./workflow-schema.js";

const values = map => Object.values(map || {});
const list = array => Array.isArray(array) ? array : [];
const own = (map, id) => Object.hasOwn(map || {}, id) ? map[id] : null;

export function definitionChanges(s, model) {
  if (!model) return [];
  const definitions = new Map((model.decisions || []).map(({ line, ...d }) => [d.id, digest(d)]));
  const changes = [];
  for (const id of new Set([...definitions.keys(), ...Object.keys(s.choices || {})])) {
    const old = own(s.choices, id);
    const hash = definitions.get(id) || null;
    if (old?.hash === hash) continue;
    const status = !hash || old?.status === "selected" ? "superseded" : "proposed";
    changes.push({ id, hash, revision: (old?.revision || 0) + 1, status, selected_option: null, instructions: "" });
  }
  return changes;
}

export function branch(s, id) {
  const task = own(s.config?.tasks, id);
  if (!task || !Object.hasOwn(task, "when")) return "active";
  const when = task.when;
  const choice = own(s.choices, when?.decision);
  if (choice?.status !== "selected" || s.specs.issues.some(i => i.task === id && ["UNKNOWN_CONDITION", "INVALID_CONDITION"].includes(i.code))) return "waiting";
  return choice.selected_option === when.equals ? "active" : "excluded";
}

export function dependencies(s, task, field = "depends_on") {
  return list(task[field]).filter(id => branch(s, id) !== "excluded");
}

// Bind every consumer to the decisions on its active paths, including joins.
// A cycle is reported by spec linting and must not hang state projection.
export function taskChoices(s, id) {
  if (!s.choices) return [];
  const seen = new Set(), choices = new Map();
  function visit(key) {
    const task = own(s.config?.tasks, key);
    if (!task || seen.has(key)) return;
    seen.add(key);
    const choice = own(s.choices, task.when?.decision);
    if (task.when && choice) choices.set(choice.id, choice);
    // The choice that excludes an input also belongs to the join's contract,
    // but decisions further upstream of that inactive input do not.
    if (branch(s, key) !== "excluded") for (const dep of list(task.depends_on)) visit(dep);
  }
  visit(id);
  return [...choices.values()].map(({ id, revision, selected_option, instructions }) => ({ decision_id: id, revision, selected_option, instructions }));
}

function affectedTasks(s, id) {
  const affected = new Set(), consumers = new Map();
  for (const [key, task] of Object.entries(s.config?.tasks || {})) {
    if (task?.when?.decision === id) affected.add(key);
    if (branch(s, key) === "excluded") continue;
    for (const dependency of list(task?.depends_on)) {
      if (!consumers.has(dependency)) consumers.set(dependency, []);
      consumers.get(dependency).push(key);
    }
  }
  // Set iteration visits newly added consumers and terminates even on cycles.
  for (const key of affected) for (const consumer of consumers.get(key) || []) affected.add(consumer);
  return affected;
}

function completed(s, model, id) {
  const affected = affectedTasks(s, id);
  const linked = model.decisions.find(d => d.id === id)?.item;
  return model.items.filter(i => (affected.has(i.id) || linked === i.id) &&
    (i.status === "done" || values(s.artifacts).some(a => a.task === i.id && !a.stale))).map(i => i.id);
}

export function applyChoice(s, choice, at, label) {
  const previous = own(s.choices, choice.id);
  s.choices ||= {};
  s.choices[choice.id] = choice;
  const affected = affectedTasks(s, choice.id);
  const stale = [];
  // Fence work in the same commit as the answer, even across an A → B → A
  // change. No file or checkbox is rewritten.
  for (const artifact of values(s.artifacts)) {
    if (!affected.has(artifact.task) || artifact.stale) continue;
    artifact.stale = true;
    artifact.stale_at = at;
    stale.push(artifact.id);
  }
  for (const run of values(s.runs)) {
    if (!affected.has(run.task) || ["candidate", "cancelled"].includes(run.phase)) continue;
    run.phase = "cancelled";
    run.superseded_by = { decision: choice.id, revision: choice.revision };
    run.reason = `Decision ${choice.id} changed`;
    for (const attempt of values(s.attempts)) {
      if (attempt.run === run.id && ["claimed", "running"].includes(attempt.phase)) {
        attempt.phase = "cancelled";
        attempt.reason = run.reason;
        attempt.ended_at = at;
      }
    }
  }
  for (const job of values(s.jobs)) {
    if (stale.includes(job.artifact) && ["queued", "running"].includes(job.phase)) {
      job.phase = "cancelled";
      job.ended_at = at;
    }
  }
  return { type: `decision_${choice.status}`, decision_id: choice.id, revision: choice.revision,
    status: choice.status, selected_option: choice.selected_option, option_title: label || null,
    instructions: choice.instructions, previous_option: previous?.selected_option || null, stale_artifacts: stale };
}

export function selectChoice(store, model, id, data) {
  const key = requireString(data.idempotency_key, "idempotency_key");
  const request = { id, data };
  return store.transaction({ key: `decision:${key}`, request, type: "decision.selected", actor: "user" }, (s, at) => {
    const definition = model.decisions.find(d => d.id === id);
    const current = own(s.choices, id);
    if (!definition || !current?.hash) fail(`Unknown decision: ${id}`, "NOT_FOUND", 404);
    if (data.expected_revision !== current.revision) fail("Decision changed. Review the current options and retry.", "REVISION_CONFLICT", 409);
    const option = definition.options.find(o => o.id === data.selected_option);
    if (!option) fail(`Unknown option for ${id}`);
    const instructions = data.instructions ?? "";
    if (typeof instructions !== "string" || instructions.length > 10000) fail("Instructions must be text up to 10000 characters");
    if (current.selected_option === option.id && current.instructions === instructions) fail("Selection and instructions are unchanged", "UNCHANGED", 409);
    const work = completed(s, model, id);
    if (work.length && data.confirm_change !== true) {
      fail(`Review completed work (${work.join(", ")}). Evidence may become stale. Confirm the change to continue.`, "CONFIRM_CHANGE", 409);
    }
    return applyChoice(s, { ...current, revision: current.revision + 1, status: "selected", selected_option: option.id, instructions }, at, option.title);
  });
}

const feedbackEvent = e => ["decision.selected", "decision.superseded"].includes(e.type);
const entry = e => ({ ...e.detail, event_id: e.id, sequence: e.sequence, at: e.at });

export function pendingDecisions(store) {
  const cursor = store.state.decision_cursor || 0;
  return store.events.slice(cursor).filter(feedbackEvent).map(entry);
}

export function acknowledgeDecisions(store, events) {
  const cursor = events?.at(-1)?.sequence;
  if (!cursor || cursor <= (store.state.decision_cursor || 0)) return;
  store.transaction({ type: "feedback.delivered" }, s => {
    s.decision_cursor = cursor;
    return { decision_cursor: cursor };
  });
}

export function decisionView(s, model, events) {
  const definitions = new Map((model?.decisions || []).map(d => [d.id, d]));
  const ids = new Set([...definitions.keys(), ...Object.keys(s.choices || {})]);
  return [...ids].map(id => {
    const definition = definitions.get(id);
    const choice = own(s.choices, id);
    const history = events.filter(e => e.type.startsWith("decision.") && e.detail.decision_id === id).map(entry);
    return { ...definition, id, removed: !definition, revision: choice?.revision ?? 0, status: choice?.status || "proposed",
      selected_option: choice?.selected_option ?? null, instructions: choice?.instructions ?? "", history,
      completed_tasks: definition ? completed(s, model, id) : [] };
  });
}
