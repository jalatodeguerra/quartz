---
status: review
priority: 2
due: 2026-12-10
reviewed: false
---
# Design notes

The UI is a web page; the backend is written in Colibri and talks to it with JSON messages.

```json
{"id": 1, "method": "vault.tree", "params": {}}
```

Keep every path inside the vault relative and use `/` as the separator.
