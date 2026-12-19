# Rehearse a booking service deployment

The agent's [proposal](PLAN.md) compares three infrastructure targets, three databases and three rollout strategies. The [workflow](PLAN.workflow.json) gives each alternative its own task. The agent can inventory the image before any decisions. The smoke test requires inventory, one infrastructure task and one storage task. Rollback requires the smoke test and the chosen release strategy.

## Automated rehearsal

From the repository root with Node 22 or newer and Chromium available, run the following commands. If needed, set `PLANBOARD_BROWSER` to the absolute path of an existing Chrome or Chromium executable. Playwright also supports its locally installed Chromium.

```sh
npm ci
node scripts/decision-browser-test.js
```

The script uses a temporary workspace and starts a real local Planboard server. Playwright selects SQLite with the keyboard, enters instructions and confirms. A simulated coordinator receives the event, claims the newly eligible task, writes a text fixture, records manual evidence and updates its checkbox. The browser reloads, the server restarts and the coordinator renews its lease. The script dismisses the completed-work warning once, then confirms PostgreSQL and checks the new eligible path and stale evidence. Screenshots remain in `test-results/decisions/`. The rehearsal uses no cloud account or model API.

## Choose for yourself

Run these commands in Bash from the repository root after `npm ci`. Use an unused local port. This keeps the example plan and server state in a temporary directory.

```sh
demo=$(mktemp -d)
cp examples/deployment/PLAN* "$demo/"
export PLANBOARD_HOME="$demo/home" PLANBOARD_PORT=48761
plan="$demo/PLAN.md"
demo_planboard() { node bin/planboard.js "$@"; }
demo_planboard "$plan" --no-open
demo_planboard decision "$plan" list --pending
demo_planboard resume "$plan"
```

Open the printed URL. Under **Decisions and questions**, select **SQLite**, enter **Keep a single writer** and confirm. Choose **Single VM** and **Blue-green** separately. Observe the task badges and section totals. The selections stay queued even if the agent starts later.

To play the coordinator, the following commands use `jq` to keep temporary credentials in shell variables. They simulate the host locally. Run them in the same shell.

```sh
agent=$(demo_planboard worker "$plan" register --host codex --label "Demo agent" --workspace "$demo" --key demo-register)
worker=$(jq -r .id <<< "$agent")
credential=$(jq -r .worker_token <<< "$agent")
lease=$(demo_planboard worker "$plan" coordinator --worker "$worker" --worker-token "$credential" --key demo-coordinate)
token=$(jq -r .token <<< "$lease")
demo_planboard poll "$plan" --worker "$worker" --token "$token" --timeout 10
demo_planboard resume "$plan" | jq '.next_actions'
demo_planboard decision "$plan" history database-engine
```

The poll includes three decisions. The newly eligible work comprises `vm`, `sqlite` and `blue-green` alongside `inventory`. To try another choice, use **Reconsider**, then poll again while the coordinator lease is active. To inspect the card-only workflow, copy just `PLAN.md` to a new folder, open it and poll without worker credentials.

When finished, stop the demo server and remove the temporary credentials from your shell.

```sh
demo_planboard stop
unset agent credential lease token worker PLANBOARD_HOME PLANBOARD_PORT
unset -f demo_planboard
```

The temporary plan and its private sidecar remain in `$demo` for inspection.
