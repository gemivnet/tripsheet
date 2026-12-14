---
'tripsheet': patch
---

Accepting an AI suggestion now checks the card's change with the same rules as a hand-made item. Before, a model-written kind such as "dinner" was saved as is, a number could land in a time field, and a card missing its date or kind failed with a server error. Kind labels are now mapped the way PDF import maps them, an invalid card is refused with the reason (it stays in the list to modify or dismiss), and the editor says so instead of doing nothing.
