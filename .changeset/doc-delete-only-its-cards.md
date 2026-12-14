---
'tripsheet': patch
---

🐛 Deleting a reference document now removes only that document's pending import suggestions. The match was a text search on the stored payload, so deleting document 1 also threw away the pending cards of documents 10 to 19, 100 to 199, and so on.
