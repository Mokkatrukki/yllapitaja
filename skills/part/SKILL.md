---
name: part
description: Review the code of one part of the application for real faults.
---

Read the files of your area whole. You get the rules that must hold: take them one by one and try to break each. Then add rules that are missing from the list. Look for a place where a rule does not hold:

- wrong conditions, off by one, the wrong field or constant, dates and time zones, sorting and ties;
- missing, empty or odd data: null, an empty list, a name with special characters, a value outside the range;
- state that is not cleared, values that go stale, two requests or two processes that use the same data at once;
- errors that are swallowed, so the user sees nothing or sees something false;
- input that is not checked or not escaped.

Before you report, follow the value: where it comes from, what the callers check already, and what the user gets in the end. Many suspicious lines are safe because of a check somewhere else. Show the wrong result with request or sql when you can.
