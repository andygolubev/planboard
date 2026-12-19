import { esc } from "./util.js";

function tradeoffs(title, points, sign) {
  if (!points.length) return "";
  return `<span class="dc-list ${sign === "+" ? "dc-pros" : "dc-cons"}"><strong>${title}</strong>${points.map(p =>
    `<span><b aria-hidden="true">${sign}</b>${esc(p)}</span>`).join("")}</span>`;
}

function option(d, o, editing) {
  const selected = d.selected_option === o.id;
  const tag = editing ? "label" : "div";
  const description = [
    d.recommendation === o.id && "Recommended", o.description,
    o.advantages.length && "Advantages. " + o.advantages.join(". "),
    o.disadvantages.length && "Disadvantages. " + o.disadvantages.join(". "),
    o.effort && `Effort ${o.effort}`, o.risk && `Risk ${o.risk}`,
  ].filter(Boolean).join(". ");
  return `<${tag} class="dc-option${selected && !editing ? " dc-selected" : ""}">
    <span class="dc-head"><span class="dc-name">${editing ? `<input type="radio" name="option" value="${esc(o.id)}" aria-label="${esc(o.title)}" aria-description="${esc(description)}" required${selected ? " checked" : ""}>` : ""}
      <strong>${esc(o.title)}</strong></span>
    ${d.recommendation === o.id ? '<span class="dc-recommended">Recommended</span>' : ""}
    ${o.description ? `<span>${esc(o.description)}</span>` : ""}</span>
    ${tradeoffs("Advantages", o.advantages, "+")}
    ${tradeoffs("Disadvantages", o.disadvantages, "−")}
    ${o.effort || o.risk ? `<span class="dc-facts">${o.effort ? `<span>Effort <b>${esc(o.effort)}</b></span>` : ""}
      ${o.risk ? `<span>Risk <b>${esc(o.risk)}</b></span>` : ""}</span>` : ""}
  </${tag}>`;
}

function history(d) {
  return `<div class="dc-history" hidden>${d.history.slice().reverse().map(h => `<div>
    <b>Revision ${h.revision} · ${esc(h.option_title || h.status)}</b>
    <time datetime="${esc(h.at)}">${esc(new Date(h.at).toLocaleString())}</time>
    ${h.instructions ? `<div class="dc-text">${esc(h.instructions)}</div>` : ""}
    ${h.stale_artifacts.length ? `<small>${h.stale_artifacts.length} stale candidate${h.stale_artifacts.length === 1 ? "" : "s"}</small>` : ""}
  </div>`).join("")}</div>`;
}

function render(d, editing) {
  const selected = d.options.find(o => o.id === d.selected_option);
  const recommended = d.options.find(o => o.id === d.recommendation);
  const heading = `dc-title-${esc(d.id)}`;
  const toggle = (name, title) => `<button type="button" class="btn ghost" data-toggle="${name}" aria-expanded="false">${title}</button>`;
  return `<div class="dc-meta"><strong>${selected ? (editing ? "Reconsidering" : "Selected") : d.status === "superseded" ? "Superseded · choose again" : "Proposed"}</strong>
      <span>Revision ${d.revision}${d.item ? ` · <a href="#${encodeURIComponent(d.item)}">${esc(d.item)}</a>` : ""}</span></div>
    <h3 id="${heading}" tabindex="-1">${esc(d.title)}</h3>
    ${d.description ? `<p>${esc(d.description)}</p>` : ""}
    ${editing ? `<form aria-labelledby="${heading}">
      <div class="dc-grid" role="radiogroup" aria-labelledby="${heading}">${d.options.map(o => option(d, o, true)).join("")}</div>
      ${recommended && d.rationale ? `<p class="dc-why"><b>Why ${esc(recommended.title)}?</b> ${esc(d.rationale)}</p>` : ""}
      <label class="dc-instructions">Instructions for the agent <span>(optional)</span>
        <textarea rows="2" maxlength="10000" name="instructions">${esc(d.instructions)}</textarea>
      </label>
      <div class="dc-actions"><button class="btn primary" type="submit" disabled>Confirm selection</button>
        ${selected ? '<button type="button" class="btn ghost" data-cancel>Cancel</button>' : ""}
        ${d.history.length > 1 ? toggle("history", "History") : ""}</div>
      <div role="alert"></div>
    </form>` : `
      <div class="dc-answer"><strong>✓ ${esc(selected.title)}</strong>
        ${d.instructions ? `<div class="dc-text">${esc(d.instructions)}</div>` : ""}</div>
      <div class="dc-actions">
        ${toggle("comparison", "Compare options")}
        ${toggle("history", "History")}
        <button type="button" class="btn ghost" data-edit>Reconsider</button>
      </div>
      <div class="dc-comparison" hidden>
        <div class="dc-grid">${d.options.map(o => option(d, o, false)).join("")}</div>
        ${d.rationale ? `<p class="dc-why"><b>Why ${esc(recommended?.title)}?</b> ${esc(d.rationale)}</p>` : ""}
      </div>`}
    ${history(d)}`;
}

// Reuse unchanged cards across document repaints so unrelated events and
// progress updates don't discard an in-progress choice or its instructions.
export function createDecisions({ board, api, refresh, notify }) {
  const cards = new Map();
  function mount(card, decision) {
    const entry = { card, decision };
    const draw = editing => {
      const d = entry.decision;
      card.innerHTML = render(d, editing);
      card.dataset.status = d.status;
      for (const button of card.querySelectorAll("[data-toggle]")) {
        button.onclick = () => {
          const panel = card.querySelector(`.dc-${button.dataset.toggle}`);
          panel.hidden = !panel.hidden;
          button.setAttribute("aria-expanded", String(!panel.hidden));
        };
      }
      const edit = card.querySelector("[data-edit]");
      if (edit) edit.onclick = () => {
        draw(true);
        card.querySelector("input:checked").focus();
      };
      const cancel = card.querySelector("[data-cancel]");
      if (cancel) cancel.onclick = () => {
        draw(false);
        card.querySelector("[data-edit]").focus();
      };
      const form = card.querySelector("form");
      if (!form) return;
      const submit = form.querySelector("[type=submit]");
      const alert = form.querySelector("[role=alert]");
      let request, sending = false;
      form.oninput = () => {
        request = null;
        alert.textContent = "";
        submit.disabled = sending || !form.elements.option.value ||
          (form.elements.option.value === d.selected_option && form.elements.instructions.value === d.instructions);
      };
      form.onsubmit = async event => {
        event.preventDefault();
        if (sending || submit.disabled) return;
        const affected = entry.decision.completed_tasks;
        if (affected.length && !window.confirm(`This changes work on ${affected.join(", ")}. Existing evidence may become stale and affected runs will stop. Files will stay in place. Confirm selection?`)) return;
        request ||= {
          selected_option: form.elements.option.value, instructions: form.elements.instructions.value,
          expected_revision: d.revision, confirm_change: affected.length > 0,
          idempotency_key: Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-"),
        };
        sending = submit.disabled = true;
        try {
          await api("POST", `/decisions/${encodeURIComponent(d.id)}/select`, request);
          await refresh();
          const next = cards.get(d.id)?.card;
          next?.querySelector("[data-edit]")?.focus({ preventScroll: true });
          next?.scrollIntoView({ block: "nearest" });
          notify("Selection saved");
        } catch (error) {
          await refresh();
          if (form.isConnected) {
            alert.textContent = error.message;
            if (request && !request.confirm_change && entry.decision.completed_tasks.length) request = null;
          } else notify(error.message);
          sending = submit.disabled = false;
        }
      };
    };
    draw(decision.status !== "selected");
    return entry;
  }

  return decisions => {
    const current = new Map(decisions.map(d => [d.id, d]));
    for (const id of cards.keys()) if (!current.has(id) || current.get(id).removed) cards.delete(id);
    for (const card of board.querySelectorAll(".decision[data-decision]")) {
      const d = current.get(card.dataset.decision);
      if (!d || d.removed) continue;
      const existing = cards.get(d.id);
      if (existing?.decision.revision === d.revision) {
        existing.decision = d;
        if (existing.card !== card) card.replaceWith(existing.card);
      } else cards.set(d.id, mount(card, d));
    }
  };
}
