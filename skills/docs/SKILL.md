---
name: docs
description: Check that the documents that describe the code are still true.
---

The documents that describe the code must say what the code does now: other people and agents trust them. Start with doc_facts: it lists names, files and routes in the documents that the code no longer has. Then read the describing documents, and check their claims: routes, file roles, tables, commands, numbers, how pages work.

Report a claim that is no longer true, kind docs. One report for one document section, not one for each word. A change log or history that tells how things were is not stale. A file that git leaves out on purpose, or that was hidden from you, is not a fault.
