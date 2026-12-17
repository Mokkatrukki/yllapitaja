---
name: speed
description: Measure what is slow and find the line that causes it.
---

Measure every kind of page with the tool measure: the first request and repeated ones, with different things. Then read the code of the slowest ones and find the reason. Check queries with sql and EXPLAIN QUERY PLAN when there is a database.

Report only what a user would notice or what grows badly with more data, with the milliseconds you measured and the line that causes it. Under 100 ms is fast. Nothing slow is a good result: then report nothing.
