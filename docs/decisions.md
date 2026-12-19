# Interactive decisions

An agent writes a choice into the plan, then reads the answer through the same poll it uses for discussion. A human can choose directly in the document. Both steps work with a single Markdown file.

## Author the proposal

Use a top-level block with a unique ID, one `###` title, optional context and at least two `####` option headings. Each option needs an explicit ID unique within that decision. Use letters, digits, `_`, `.`, `:` or `-`, starting with a letter or digit.

```markdown
:::decision id=database-engine item=verify
### Where should we store reservations?

A room can only be booked once per night.

#### PostgreSQL {#postgres}

Recommended: true

Rationale: A unique constraint works across multiple writers.

Advantages:
- Concurrent transactions
- SQL reporting

Disadvantages:
- Needs a database service

Effort: Medium

Risk: Low

#### SQLite {#sqlite}

Keep the pilot on one machine.

Advantages:
- Embedded database

Disadvantages:
- One writer at a time

Effort: Low

Risk: Medium
:::

- [ ] Check for duplicate bookings {#verify}
```

- The optional `item=verify` links to a plan item with an explicit anchor. It adds context and a completed-work warning. Use `when` separately to control execution.
- Use plain text inside the block. Start benefits and drawbacks with `Advantages:` and `Disadvantages:` and write each point as a bullet. Effort and risk are optional free text. One option may have `Recommended: true` followed by an optional `Rationale:` line. The user still chooses explicitly.
- Keep the IDs when moving blocks or editing surrounding prose. Option headings and bullets stay out of the outline, task counts and status history. Code fences can show literal examples.
- Run `planboard lint PLAN.md` to check the syntax. Malformed blocks show a diagnostic. Duplicate IDs disable both blocks. A missing closing delimiter leaves the following document readable. Workflow reference errors block the affected task.

## Review in the board

Click a card option or use Tab and the arrow keys. Add instructions if needed, then press **Confirm selection**. This immediately queues feedback. The normal note composer and **Send** button are independent.

**Compare options** shows the alternatives again. **History** shows previous choices, times and instructions. **Reconsider** opens an editable draft. Confirming a different option or different instructions advances the decision revision. The board requests confirmation if completed items or candidates are affected. Cancelling leaves the existing answer in place.

A new proposal starts at revision 1. Its first answer is revision 2. An edit that changes the parsed proposal, including option order or rationale, supersedes an existing answer. A missing or invalid definition also supersedes the choice. Review and confirm the updated proposal before continuing its path. Removed blocks remain available through history. Only changes observed by the server can be recorded.

## CLI and polling

```sh
planboard decision PLAN.md list --pending
planboard decision PLAN.md show database-engine
planboard decision PLAN.md select database-engine sqlite \
  --instructions "Keep a single writer" --expected-revision 1 --key pilot-choice-1
planboard decision PLAN.md history database-engine
planboard poll PLAN.md --timeout 30 --owner "Review agent"
```

These commands print JSON. `list` includes removed decisions, while `--pending` restricts the result to live proposals awaiting an answer. `select` is a human alternative to the card. Agents should select only on explicit user instruction. Omitting `--instructions` supplies empty instructions.

For a one-off selection the CLI reads the current decision revision and generates a key. For repeatable retries, pass both `--expected-revision` and `--key` and reuse the exact request. The revision belongs to the decision. A stale revision, conflicting key or missing completed-work acknowledgement returns exit code 3. Inspect the choice first, then use `--confirm-change` if the human accepts the impact.

A response can contain both `notes` and `decisions`. A selection alone produces an empty note list. An example with some metadata omitted follows.

```json
{
  "status": "feedback",
  "notes": [],
  "decisions": [{
    "type": "decision_selected",
    "event_id": "event_example",
    "decision_id": "database-engine",
    "selected_option": "sqlite",
    "instructions": "Keep a single writer",
    "revision": 2,
    "previous_option": null,
    "stale_artifacts": []
  }]
}
```

On reconnect, inspect `decision PLAN.md list` and `history` before acting. Deduplicate by `event_id`. Several answers may arrive together. Use `show` to verify the latest revision, follow the current instructions, and stop outdated work. A `decision_superseded` event has a null selection. A replacement answer sends `decision_selected` with the previous option. Only notes need replies.

The server acknowledges delivery after writing the HTTP response. Interruption before acknowledgement can cause a retry. If the client loses output after acknowledgement, recover from current state and history. The existing single-listener and coordinator rules apply.

## Optional workflow conditions

In `PLAN.workflow.json` add `when` to an existing task contract. The following excerpt omits the requirements, scope, outputs, criteria and checks required by the workflow schema.

```json
{
  "tasks": {
    "pg": { "when": { "decision": "database-engine", "equals": "postgres" } },
    "file": { "when": { "decision": "database-engine", "equals": "sqlite" } },
    "verify": { "depends_on": ["pg", "file"] }
  }
}
```

Before selection, `pg` and `file` wait, so `verify` waits too. After selecting SQLite, `file` follows its ordinary requirements and `pg` is excluded. Validation of `file` unblocks `verify`. The same filtering applies to `integration_of`. Give each branch-specific task its own condition. An unconditional consumer is shared. Each task supports one equality test.

The **Execution** and **Resume** views show eligibility and blockers. `planboard resume PLAN.md` includes `interactive_decisions` and `next_actions`. Claim packets include the applicable `choices`. Source-backed architectural records in `specs.decisions` retain their existing meaning. Workflow boards require an active coordinator on `poll`.

Plan progress excludes unchosen alternatives. Unresolved paths still count until the user chooses. Checkboxes show reported progress independently of validation. Changing a decision preserves the files and checkbox characters, cancels affected assignments and validation leases, and marks affected evidence stale, including downstream evidence. Review any earlier work and submit fresh candidates. Planboard cannot terminate an external process or undo its edits.

## Storage and sharing

Definitions travel with the Markdown file. The existing private `PLAN.board/workflow/journal.jsonl` records current choices, history, retry receipts and a delivery cursor even without workflow JSON. The snapshot is a cache. Planboard uses the same board directory override as notes. Keep the journal local because workflow receipts may contain credentials. Use `planboard export PLAN.md` or `--json` for a reviewable record. Exports include user instructions, so check their contents before sharing.

See the [deployment rehearsal](../examples/deployment/README.md) for a complete plan and workflow.
