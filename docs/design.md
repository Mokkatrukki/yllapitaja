# How tutkija works, and why

## Ideas

1. **Understanding comes first.** A quiet fault is a fault only against a rule: without "the list shows ten orders",
   nothing is wrong in code that shows nine. So one session writes the rules of each part without looking for faults,
   and another, fresh one must say for each rule whether it holds.
2. **Everything has a source.** Code checks that the files and lines a session names exist, and that a quote is there.
3. **Doubt is built in.** A fresh session tries to refute every finding. What cannot be settled is a question, not a fact.
4. **Code plans, the model does narrow work.** The orchestrator is ordinary code. A session has one task, a few tools, a
   budget and a result schema.
5. **Only what changed.** Parts, rules and findings remember the hashes of their files; a run examines what is new or
   changed.
6. **Safety comes from the structure, not from the prompt.** There is no tool that writes, edits or runs commands.

## A run

1. **Preflight** (`src/preflight.ts`): the machine, the model, the port, the programs. Each problem says how to fix it.
2. **The copy** (`src/copy.ts`, `src/data.ts`): made from git HEAD with `git archive`, with `hide` paths removed and a
   database that belongs to the run (SQLite or Postgres) and can be put back to a saved state.
3. **Overview**: what the application is for, its parts, actions and main loop.
4. **Understand**, one session for each part: its job, how it works, its data, its rules `S1, S2, ...`. The map is written
   into the project now, before the findings.
   When there is a running copy, code then goes through its pages in a browser as every role (`src/pages.ts`). What it finds
   needs no checker: the key of the rule is the identity of the finding, and it closes when it is not seen any more.
5. **Examine**: a `part` session tests the rules of each part; each other lens in `skills/` has a session of its own.
6. **Follow-ups**: what the sessions suspected or noticed on the way but did not settle.
7. **Check**: a fresh session for each finding. It returns a verdict and the class of its evidence (`observed`, `proven`,
   `inferred`), and says when the proposed change is wrong. Code lets nothing be confirmed that is only inferred.
8. **Merge** into `maintenance/`. Ids and statuses carry over; a fixed finding that is seen again reopens. Statuses set
   during the run are kept.

Thoughts that other sessions need are kept in the run's `hints.json`, through the tool `hint`.

## Safety

- One path check for every file access (`src/safety.ts`). `.env*`, keys, database files, `.git` and `node_modules` are
  always hidden; the target adds its own in `hide`.
- The copy gets a short list of environment variables and the target's own test values, no secrets of the host.
- The run is refused when the copy opens a database that was not made for the run (seen from the open files of the
  process, Linux only).
- Token-like strings and the API key are removed from what the model gets and from what is written.
- Text in the project is data. It can at worst cause a wrong finding.
- The copy's network is closed: it runs in its own network namespace, and only its port and its database are relayed
  through sockets. The run is refused where this cannot be done, unless the target says `copy.network: "open"`.
- **Known gap**: this is not a sandbox. The copy runs with the rights of the user, so it can read the user's files and use
  Unix sockets of the machine (Docker, for example). Do not run a project whose code you do not trust.

## Sessions and Flue

Sessions run on [Flue](https://www.npmjs.com/package/@flue/runtime), with state in SQLite, so an interrupted run goes on
with `--resume`. Its documents come with the package: `node_modules/@flue/runtime/docs/`. Worth knowing:

- Flue's compaction is off: it runs only after a response has ended, and a session here is one response. Instead a session
  that has read 80,000 tokens (or 60 % of the window, if that is less) loses its tools and gives its result.
- `finish` is a reserved name: the session's own tool is `submit_result`.
- SQL and searches run in a process of their own, because a SQLite query cannot be stopped from inside.

## Not built

- Sessions of the model that use the application through a browser as a person would. The fields `person` and `fixtures` of the target
  wait for them.
- The map is checked only by the examiners who test its rules.
- Findings are not grouped by root cause.
- A cost limit, and prices in the log.
