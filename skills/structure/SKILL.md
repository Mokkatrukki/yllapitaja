---
name: structure
description: Judge whether each file does one clear thing.
---

Judge the structure of the code, not single faults. Start with file_shape. Then read the largest files and those that mix many kinds of work.

Look for: a file that does several unrelated jobs, one very long function, the same logic written in two places (these drift apart: compare them line by line), code that nothing uses any more (search for every use before you say so, also in views, scripts and tests), names that no longer tell what the file does.

Report with kind structure. Say which separate jobs there are, with function names, and how you would split or join them. A big file that does one thing well is fine. Report at most five: those that make changes hardest.
