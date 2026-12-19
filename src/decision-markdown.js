// A top-level block rule keeps option headings and bullets out of the outline,
// status log and task model. Examples inside Markdown code fences stay literal.
const OPEN = /^:::decision(?:\s|$)/;
const HEADER = /^:::decision\s+id=([A-Za-z0-9][A-Za-z0-9_.:-]*)(?:\s+item=([A-Za-z0-9][A-Za-z0-9_.:-]*))?$/;
const OPTION = /^####\s+(.+?)\s+\{#([A-Za-z0-9][A-Za-z0-9_.:-]*)\}$/;

export function decisionBlock(state, start, end, silent) {
  if (state.parentType !== "root" || state.sCount[start] >= 4) return false;
  const line = i => state.src.slice(state.bMarks[i] + state.tShift[i], state.eMarks[i]).trimEnd();
  if (!OPEN.test(line(start))) return false;
  if (silent) return true;
  let stop = start + 1;
  while (stop < end && line(stop) !== ":::" && !OPEN.test(line(stop))) stop++;
  const closed = stop < end && line(stop) === ":::";
  // Never swallow the rest of the plan when the closing delimiter is missing.
  state.line = closed ? stop + 1 : start + 1;
  const token = state.push("decision", "", 0);
  token.map = [start, state.line];
  token.content = state.getLines(start, state.line, 0, false).trim();
  token.meta = { closed, header: HEADER.exec(line(start)) };
  return true;
}

function definition(token) {
  const { header, closed } = token.meta;
  if (!closed) throw Error("missing closing :::");
  if (!header) throw Error("expected :::decision id=<id> [item=<item-id>]");
  const [, id, item] = header;
  const lines = token.content.split("\n").slice(1, -1).map(s => s.trim()).filter(Boolean);
  const title = /^###\s+(.+)$/.exec(lines.shift() || "")?.[1];
  if (!title) throw Error("expected a ### title");
  const options = [];
  const context = [];
  let option, field, recommendation = null, rationale = "";
  for (const line of lines) {
    if (line.startsWith("#")) {
      const match = OPTION.exec(line);
      if (!match) throw Error("expected #### Option title {#option-id}");
      if (options.some(o => o.id === match[2])) throw Error(`duplicate option id "${match[2]}"`);
      option = { id: match[2], title: match[1], description: "", advantages: [], disadvantages: [] };
      options.push(option);
      field = null;
      continue;
    }
    if (!option) { context.push(line); continue; }
    const property = /^(Advantages|Disadvantages|Recommended|Rationale|Effort|Risk):\s*(.*)$/i.exec(line);
    if (property) {
      const key = property[1].toLowerCase(), value = property[2];
      field = null;
      if (key === "advantages" || key === "disadvantages") {
        field = key;
        if (value) option[key].push(value);
      } else if (key === "recommended") {
        if (!/^(true|false)$/i.test(value)) throw Error("Recommended must be true or false");
        if (value.toLowerCase() === "true") {
          if (recommendation) throw Error("only one recommendation is allowed");
          recommendation = option.id;
        }
      } else if (key === "rationale") {
        if (recommendation !== option.id) throw Error("put Rationale after Recommended: true");
        rationale = value;
      } else option[key] = value;
    } else if (field && /^[-*+]\s+/.test(line)) {
      option[field].push(line.slice(1).trim());
    } else if (field && option[field].length) {
      option[field][option[field].length - 1] += " " + line;
    } else {
      option.description += (option.description ? " " : "") + line;
    }
  }
  if (options.length < 2) throw Error("provide at least two options");
  return { id, title, description: context.join(" "), item: item || null, options, recommendation, rationale };
}

export function analyzeDecisions(tokens, items, warnings, offset) {
  const blocks = tokens.filter(t => t.type === "decision");
  const ids = new Set(), duplicates = new Set();
  for (const { meta } of blocks) {
    const id = meta.header?.[1];
    if (ids.has(id)) duplicates.add(id);
    ids.add(id);
  }
  const decisions = [];
  for (const token of blocks) {
    const line = token.map[0] + offset + 1;
    try {
      const d = definition(token);
      if (duplicates.has(d.id)) throw Error(`duplicate decision id "${d.id}"`);
      if (d.item && !items.some(i => i.id === d.item && !i.autoId)) throw Error(`unknown explicit item "${d.item}"`);
      token.meta.decision = { ...d, line };
      decisions.push(token.meta.decision);
    } catch (error) {
      token.meta.error = `Invalid decision: ${error.message}`;
      warnings.push({ level: "error", code: "DECISION", line, message: token.meta.error });
    }
  }
  return decisions;
}
