# tutkija

*[Suomeksi](README.md)*

Reads a project, uses a running copy of it, and writes what it learns into the project itself:

- `<project>/maintenance/map.md`: what the application is for, its parts, how each part works and the rules that must
  hold. For people and for coding agents to read before they change the code.
- `<project>/maintenance/findings.md`: findings with ids. A second, fresh session has tried to refute each one.
- `<project>/maintenance/knowledge.json`: the same as data. The two documents are made from it.

It observes and documents. It never changes the project's code.

## Start

Node 22.19 or newer, and any model with an OpenAI-compatible API.

```sh
npm install
npx playwright install chromium        # only for a project that is started and has a login

export TUTKIJA_LLM=https://<service>/v1
export TUTKIJA_MODEL=<model>
read -rs TUTKIJA_API_KEY && export TUTKIJA_API_KEY     # does not stay in the shell's history

node src/run.ts <project>              # first time: writes a draft of <project>/maintenance/tutkija.json and stops
node src/run.ts <project> --check      # after you have corrected the draft: the copy, its data and the login. No model
node src/run.ts <project> --only docs  # a small first run
node src/run.ts <project>              # the whole run
node src/run.ts <project> --list       # the open findings
node src/run.ts <project> --set M4 fixed "<commit>"
```

`--only pages` goes through the pages in a browser without a model: accessibility (axe-core), console errors, pages wider
than a phone, and which role opens what.

The first run examines everything: it can take hours and tens of millions of input tokens, most of them repeated from
turn to turn. There is no cost limit: start with `--only`. Later runs examine only what has changed.

**The code and documents of the project are sent to the model you choose.** Check that you may do that. Put real data,
backups and customer material in `hide`.

**The running copy is in a closed network**: it reaches only its own database. This needs Linux with `unshare` and `ip`;
elsewhere the copy is not started unless the target says `"network": "open"` in `copy`. It is not a sandbox: the copy runs
with your own user rights, so examine only projects whose code you would run anyway.

| Variable | |
|---|---|
| `TUTKIJA_LLM` | The address of an OpenAI-compatible API, ends with `/v1`. Required. |
| `TUTKIJA_MODEL` | The name of the model. Required. |
| `TUTKIJA_API_KEY` | The key. Not needed for a server in a private network. |
| `TUTKIJA_CONTEXT` | The model's context window in tokens, default 131072. |
| `TUTKIJA_PORT` | The port of the running copy, default 8151. |

More: [AGENTS.md](AGENTS.md) (running, watching, files), [docs/running-copy.md](docs/running-copy.md) (the running copy,
databases and Docker), [docs/design.md](docs/design.md) (how it works and why).

License: [MIT](LICENSE)
