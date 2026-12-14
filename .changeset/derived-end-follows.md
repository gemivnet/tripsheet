---
'tripsheet': patch
---

🐛 An end time the app works out for you now moves when its inputs do. An activity's end (start time plus duration) and a multi-day package's end (its end-time attribute) were only filled in when the end was empty, so moving an activity's start, or changing its duration or a package's end time, left the old end behind; a later start could then read as an item running past midnight. When the stored end is still the one derived from the item's previous details, an edit now recomputes it. An end time you typed yourself is kept.
