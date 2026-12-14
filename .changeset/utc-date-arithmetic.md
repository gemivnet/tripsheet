---
'tripsheet': patch
---

🐛 Day arithmetic no longer slips a day in time zones at UTC+13 or beyond (for example, the southern summer in parts of the Pacific). Dates were built at local noon and read back in UTC, which at those offsets is already the previous day. On the server that moved items and trip end dates two days instead of one when deleting a day, and placed imported items a day early. In the browser the trip's day list started a day before the trip and dropped its last day, and adding or deleting a day showed the wrong dates until reload. All calendar-date arithmetic is now done in UTC.
