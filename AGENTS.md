# AGENTS.md: tutkija

Instructions for coding agents that run, watch or improve tutkija. Read `docs/design.md` before changing how a run is
put together.

tutkija **observes and documents a project; it never changes the project's code.** It writes
`<project>/maintenance/map.md`, `findings.md` and `knowledge.json`. Read the map before you change a project's code.

## Start here: getting tutkija to work on a project

You have been asked to use tutkija on somebody's project. Do these in order. Each step says what must be true before the
next one; every problem that tutkija prints has a line `fix:` under it.

### 1. What the machine must have

| Needed | When | How to see it |
|---|---|---|
| Node 22.19 or newer | always | `node --version` |
| `npm install` done in this folder | always | `npm run check` passes |
| git and tar; the project is in git and has a commit | always | `git -C <project> log -1` |
| An OpenAI-compatible model that can call tools, context window about 131,000 tokens | runs; not for `--check`, `--tool` or `--list` | `TUTKIJA_LLM` and `TUTKIJA_MODEL` are set, also `TUTKIJA_API_KEY` for a hosted model. A smaller window: set `TUTKIJA_CONTEXT` |
| Chromium: `npx playwright install chromium` | the application is started | `--check` says `ok chromium` |
| Linux with `unshare` and `ip`, user namespaces allowed | the application is started | `--check` says `ok network` |
| Docker with the image `postgres:16`, or a server that may create databases | the project uses Postgres | `docker image inspect postgres:16` |

If the last three cannot be had, use `--readers`: tutkija then only reads, and most of its work still gets done.

### 2. What to ask the person

Ask these before the first run with a model. Do not guess them:

- May the code and documents of this project be sent to this model? At work this is the employer's decision.
- Which files hold real data (customers, exports, backups)? They go to `hide`.
- Is there a test login? Never use a real person's account.
- Is a long run fine? The first whole run can take hours and tens of millions of input tokens, and there is no cost limit.

Never ask for the API key in the chat, and never print it: the person sets it in the shell.

### 3. The target, `<project>/maintenance/tutkija.json`

`node src/run.ts <project>` writes a draft and stops. Correct it from the project's own files (README, package.json, the
code that starts the server), not from memory:

| Field | What it must be |
|---|---|
| `about` | Two or three sentences: what the application is for, who uses it, that this is a test copy. Every session reads it. |
| `documents` | Documents that say what the application should do. Rules come from them. Not old plans or change logs. |
| `hide` | Everything with real data. |
| `copy.start` | The command that starts the server, as a list. It must obey the port variable (`copy.port`, default `PORT`). |
| `copy.setup` | Commands before the start: build, migrate, seed test data. They have no network, so nothing can be downloaded; `node_modules` is copied from the project. |
| `copy.env` | Test values only. This file may end up in git: no real secrets. The project's `.env` is not used. |
| `copy.health` | A page that answers without a login. |
| `copy.database` | SQLite: `env` (the variable with the path) or `at` (a fixed path). Postgres: `env`, and `container` or `server`. |
| `copy.login` | `path`, the fields of each form by their `name`, and `check`: a page that answers 200 only after the login. |
| `copy.roles` | Test accounts of the other roles, each with a `role` name. Give `copy.login` a `role` too: the one who sees the most. |

**To have the running application examined too, and not only the code, read [docs/running-copy.md](docs/running-copy.md)**:
what tutkija does by itself, SQLite and Postgres, applications that run in Docker, and test data.

Leave `copy` out when the project has nothing to start, such as a library. An unknown field is an error. When there is no
`TODO` left, remove `"draft": true`.

### 4. Try it without the model

`node src/run.ts <project> --check` until it ends with `checks passed: the project is ready for a run` and exit code 0.

| It says | Usually |
|---|---|
| `port: 8151 is in use` | Another run is going on. Do not stop a program you did not start: set `TUTKIJA_PORT` to a free port. |
| `the copy does not start` | A missing variable in `copy.env`, a build step missing from `copy.setup`, or a server that ignores the port variable. The end of the copy's output is printed below. |
| `another database open` | The application does not read its path from `copy.database.env`. Correct the target. |
| `the copy cannot be shut off from the network` | Not Linux, or namespaces are not allowed (often so in a container). Use `--readers`. Set `copy.network` to `"open"` only when the person confirms that the test settings send nothing to anybody. |
| `there is no field "..."` | `copy.login.steps` needs the `name` attributes of the form's inputs. |

Correct the target or the machine. Never change the project's code to make the check pass.

### 5. Run

When there is a copy, begin with `--only pages`: it needs no model and shows at once whether the pages are there.

Then a small run with the model, `--only docs`. Read the result together with the person, and then do the whole run in the
background. What
is ready can be read from `tulokset/<run>/loki.txt`; an interrupted run goes on with `--resume <run>`.

It works when `loki.txt` ends with `ready:` and `<project>/maintenance/` has `map.md` and `findings.md`. Then tell the
person the most important findings in your own words, **after you have opened the source of each**: a confirmed finding can
still be wrong. Do not fix anything before the person asks. After a fix: `--set M4 fixed "<commit>"`.

## Running

```sh
node src/run.ts <project>              # a run. A project without maintenance/tutkija.json gets a draft of it and the run stops
node src/run.ts <project> --check      # checks, copy, data and login only; no model
node src/run.ts <project> --readers    # no running copy: reading only
node src/run.ts <project> --only docs,security      # only these lenses
node src/run.ts <project> --only understand         # only the map: how each part works and its rules
node src/run.ts <project> --only pages       # what code sees on the pages in a browser: axe, errors, access by role; no model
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
- **Network**: the copy runs in its own network namespace and reaches only its own database (`src/net.ts`, `src/gate.ts`).
  Where that is not possible (not Linux, no `unshare` or `ip`) the run is refused, unless `copy.network` is `"open"`.
- **Programs** in `start` and `setup` must be on PATH, also when the run is started from a timer or with nohup.

## Watching

`tulokset/<run>/`: `loki.txt` (for people: every session's end, finding and verdict; ends with `ready:`, or `stopped:`
and the reason), `events.jsonl` (turns, tool calls, tokens), `state.json` and `flue.db` (for `--resume`), `server.log` (the
copy's output). A finished run removes its copy, data and `flue.db`, and only the five newest runs of a project are kept: an
interrupted run older than those cannot be resumed.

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
| `src/net.ts`, `src/gate.ts` | The closed network of the copy. |
| `src/preflight.ts`, `src/model.ts`, `src/log.ts` | Checks with their fixes; the model; the logs. |
| `src/tools/reader.ts`, `src/facts/`, `src/worker.ts` | The reader's tools. |
| `src/agents/` | The sessions: `overview`, `understand`, `examine` (one lens), `check` (tries to refute). `session.ts` is what they share. |
| `src/pages.ts` | What code sees on the pages: axe, console, access by role. |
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
