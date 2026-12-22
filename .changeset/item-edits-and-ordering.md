---
'tripsheet': patch
---

Item edits and ordering:

- Moving a flight or tour to another day, retiming a flight or check-in, or deleting an earlier day now updates the dates and times stored in the item's details. They used to stay behind, and the next restart moved the item back.
- A flight's time zones follow a changed airport, and hours and cost follow the details they came from. Values typed by hand are kept. Clearing a check-in time clears it on the timeline.
- Untimed items sort after timed ones, and dragging moves the item that was dragged to where it was dropped, also on days that show an arrival marker.
- A check-in or meal that arrives with only a title keeps it; duplicating an item copies its details.
- The day of a hotel change shows the new hotel whichever item was entered first.
- The preview and PDF show the route of trains and drives, and the preview shows confirmation numbers.
- The only day of a trip can be emptied without ending the trip before it starts, and reversed trip dates are refused.
- Uploads keep non-ASCII file names, and an upload to a trip that no longer exists is refused without leaving the file behind.
- A start time that is not HH:MM no longer produces an end time of NaN:NaN. Ones already stored are cleared on the next start.
- Changing an item's type replaces a title the old type had produced, and accepting a card that changes one detail keeps the others.
- A day or time on a card that also changes a detail is applied; a check-in time set after the item was created can be cleared; deleting a day keeps a flight over the date line whole.
