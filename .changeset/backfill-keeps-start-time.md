---
'tripsheet': patch
---

🐛 The boot-time derivation backfill no longer erases start times. For kinds whose form owns the time (check-in, check-out, transit), it replaced the stored `start_time` with whatever the attributes held, which was nothing when an item came from an AI suggestion or a PDF import that set only the top-level time. Every restart wiped those times. It now falls back to the stored value, the same way creating and editing an item already do. Times already lost to an earlier restart are not recoverable from the database; re-enter them, or re-import the trip from its source document.
