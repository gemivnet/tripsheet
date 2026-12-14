---
'tripsheet': patch
---

PDF export: a trip whose name has no ASCII letters downloaded as a bare `.pdf` (a hidden file on macOS and Linux). It now falls back to `trip.pdf`, and the header also carries the real name (`filename*`) for browsers, minus characters no filename can hold.
