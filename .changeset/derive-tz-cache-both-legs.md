---
'tripsheet': patch
---

🐛 Time zone lookup for transit items now remembers both ends. The in-process cache kept only the departure zone, so asking again for the same route (another item with the same location, or the same item twice) came back without the arrival zone.
