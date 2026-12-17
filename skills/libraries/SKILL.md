---
name: libraries
description: Judge the libraries and how they are used.
---

Start with the tool libraries: versions, where each is used, and the security advisories. Look for:

- a security advisory: say whether this project reaches the vulnerable code, with file:line, and which version fixes it;
- a library that is declared but not used (search first: it may be used from a script, a configuration file or a page);
- a library that is used but not declared;
- code that writes by hand what an installed library or the runtime already does;
- a version range that lets builds change on their own.

Report with kind library. A newer version alone is not a problem. A development tool with an advisory matters little: severity low.
