Read AGENTS.md first: "Start here" takes you from nothing to a first run, and the rest says what tutkija does, how to run and watch it, and the rules.

In short: tutkija observes and documents a project and never changes the project's code; real data stays hidden
from the model (`hide` in the target); API keys and `.env` values are never printed or committed; prompts and
tool descriptions are plain English. After a change run `npm run check` and `npm test`.
