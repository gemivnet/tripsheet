---
'tripsheet': patch
---

🐛 Editing one field of an item no longer blanks its title. Since the move to zod 4, the item edit schema applied its create-time empty-title default to every partial edit, so changing notes, a time, a time zone, the confirmation toggle, or dragging an item to reorder it saved the item with an empty title. Titles that kinds derive from their details (flights with a route, check-ins, meals) were refilled on the next restart; others stayed blank. A boot-time step now restores each still-blank title from the activity log's record of the edit that cleared it, and leaves alone any item that has been retitled since.
