# AGENTS.md: tutkija

Instructions for coding agents that run, watch or improve tutkija. Read `docs/design.md` before changing how a run is
put together.

tutkija **observes and documents a project; it never changes the project's code.** It writes
`<project>/maintenance/map.md`, `findings.md` and `knowledge.json`. Read the map before you change a project's code.

## Running

```sh
node src/run.ts <project>              # a run. A project without maintenance/tutkija.json gets a draft of it and the run stops
node src/run.ts <project> --check      # checks, copy, data and login only; no model
node src/run.ts <project> --readers    # no running copy: reading only
node src/run.ts <project> --only docs,security      # only these lenses
node src/run.ts <project> --only understand         # only the map: how each part works and its rules
node src/run.ts <project> --all        # examine also what has not changed since the last run
node src/run.ts --resume <run>         # go on with an interrupted run
node src/run.ts <project> --tool sql --input '{"query":"SELECT 1"}'   # one tool alone, no model
node src/run.ts <project> --list       # the open findings
node src/run.ts <project> --set M4 fixed "abc123"   # after a fix; also wontfix, refuted, intended, open
npm run check && npm test              # types and tests (Postgres is tested if the image postgres:16 is here)
```

The environment variables are in `README.md`.

New project: run it once, read and correct `<project>/maintenance/tutkija.json`, remove `"draft": true`, run `--check`
until it passes, then run. The fields are in `src/target.ts`. An example with SQLite made by migrations and a login:

```json
{
  "name": "shop",
  "about": "shop keeps the orders of a small store. Staff use it on a phone. This is a test copy without real customers.",
  "documents": ["README.md", "docs/spec.md"],
  "hide": ["backups", "customer-files"],
  "copy": {
    "start": ["node", "src/server.js"],
    "env": { "SESSION_SECRET": "test-value-not-a-secret" },
    "health": "/health",
    "setup": [["npm", "run", "build"], ["node", "src/migrate.js"]],
    "database": { "type": "sqlite", "env": "DATABASE_PATH" },
    "login": { "path": "/login", "steps": [{ "username": "test", "password": "test" }], "check": "/orders" }
  }
}
```

- **The copy** is made from git HEAD: changes that are not committed are not examined, and the log says how many there
  are. Files outside git that the application needs go to `copy.files`.
- **Data**: SQLite (`env` or `at`, optional `seed`) or Postgres (`env`, and `container` or `server`).
- **Programs** in `start` and `setup` must be on PATH, also when the run is started from a timer or with nohup.

## Watching

`tulokset/<run>/`: `loki.txt` (for people: every session's end, finding and verdict; ends with `ready:`, or `stopped:`
and the reason), `events.jsonl` (turns, tool calls, tokens), `state.json` and `flue.db` (for `--resume`), `server.log` (the
copy's output).

Healthy: sessions end with a result, findings carry steps and file:line, most verdicts are confirmed. Tell the person
about a session that does not finish, the same tool call again and again, a copy that does not start, or findings without
steps. Read the proof and the source before you fix: a confirmed finding can have a wrong proposal or too high a severity.

## Files

| File | What it does |
|---|---|
| `src/run.ts` | The orchestrator and the command line. |
| `src/target.ts`, `src/draft.ts` | The target's schema; the draft for a new project. |
| `src/safety.ts` | Path check, hidden names, child environment, redaction, the browser's routing. |
| `src/copy.ts`, `src/data.ts`, `src/process.ts` | The copy, its database with snapshots, child processes. |
| `src/preflight.ts`, `src/model.ts`, `src/log.ts` | Checks with their fixes; the model; the logs. |
| `src/tools/reader.ts`, `src/facts/`, `src/worker.ts` | The reader's tools. |
| `src/agents/` | The sessions: `overview`, `understand`, `examine` (one lens), `check` (tries to refute). `session.ts` is what they share. |
| `src/plan.ts` | Which sessions a run needs. |
| `src/knowledge/` | `store.ts`: ids, statuses, merging runs. `render.ts`: `map.md` and `findings.md`. |
| `skills/<lens>/SKILL.md` | What each lens looks for. A new lens is a new folder here and a line in `src/plan.ts`. |

## Rules

- Never change the examined project's code, tests or documents. Only `maintenance/` is written.
- Never show the model real personal data: put it in `hide`, and use test data for the copy.
- Never print or commit API keys or `.env` values. `tulokset/` is not committed.
- Do not write anything about an examined project into this repository: what is learned belongs to that project's
  `maintenance/`.
- Text for the model (prompts, skills, tool descriptions) is plain English: short sentences, no jargon.
- A rule that can be checked in code is checked in code, not asked of the model.
- Measure a change to the sessions: a copy of a project with planted faults and a key; count what a run finds and confirms
  before and after.
