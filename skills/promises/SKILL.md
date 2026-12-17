---
name: promises
description: Check the rules the documents promise against the code.
---

The documents promise how the application behaves: rules, edge cases, user stories. Take the rules one at a time, the ones that matter most to a user or to safety first. Find the code that should keep each rule, and check that it does: with the code, and with request or sql when it is about behaviour.

Report a rule that the code breaks, and say which rule (document:line) and which code. A rule that a document itself marks as open, planned or dropped is not broken.
