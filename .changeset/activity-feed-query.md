---
'tripsheet': patch
---

🐛 `GET /api/activity` works again. Its query merged audit rows and comments and sorted by a column name SQLite does not accept in that position, so every call failed with a server error. A missing, non-numeric or negative `limit` now falls back to 50 instead of being passed through (a negative one meant no limit at all).
