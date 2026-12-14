---
'tripsheet': patch
---

🐛 _Research & suggest_ and the trip chat no longer fail when the answer cites web search results. The API returns a cited answer as several text blocks split at each citation, often mid-sentence; they were joined with a line break, which put a raw newline inside a JSON string, so the whole suggestion batch failed to parse (or, in chat, its cards were silently dropped). The blocks are now joined as written.
