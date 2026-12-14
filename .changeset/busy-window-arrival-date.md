---
'tripsheet': patch
---

🐛 Research & suggest now tells Claude the right end day for a trip leg. The "do-not-schedule" windows only looked at an older day-offset field and the clock, so a flight whose arrival date was a day or more after its departure, but at a later clock time, was listed as ending on its departure day, and the day it actually lands looked free. The windows now use the leg's departure and arrival dates, the same way the timeline counts "+Nd". This applies to every existing trip the next time suggestions run.
