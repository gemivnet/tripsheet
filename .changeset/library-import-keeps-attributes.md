---
'tripsheet': patch
---

🐛 Importing an itinerary PDF into the library (which builds a new trip from it) now keeps the kind-specific details the parser extracted: airline, flight number and airports, property name and check-in time, venue. They were dropped, so titles, locations, times and time zones derived from them were missing on every trip built this way, while uploads inside a trip and trip re-import kept them. Saving a parsed document is also one transaction now: if any item fails, no half-built trip is left behind, the document shows the error, and a reparse starts clean. Trips already built this way can pick up the details with the trip's re-import action.
