---
'tripsheet': patch
---

🐛 Every change now lands in the activity log with who made it. Editing or removing a trip participant, changing who is on an item, filling in an item's time zones from its location, and re-running a document parse wrote no audit row; adding a participant wrote one outside the transaction. Setting an item's participants also no longer fails with a server error on a repeated id or an unknown one: repeats are collapsed, and an id that is not on the item's trip (which was attached silently before) is refused with a 400.
