---
name: security
description: Look for ways to see or change what one should not.
---

Think as someone who wants to see or change what they should not. Look at: pages and actions without a login or role check; forms without protection against forged requests; text from a user or an outside source put on a page without escaping; redirects to an address from the request; file paths and queries built from input; secrets in the code; personal data in logs, addresses, error messages or kept longer than the documents promise.

First find what the application already does against each of these (middleware, template escaping, headers): most suspicions end there. Report with kind security only a concrete way in: who does what, and what they get. A public page that shows public data needs no login. Severity high only when a stranger or an ordinary user can really do harm.
