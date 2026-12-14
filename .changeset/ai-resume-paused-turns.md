---
'tripsheet': patch
---

🐛 Long _Research & suggest_ and chat turns that use web search now finish. When the API's own search loop hits its limit it pauses the turn part-way (`stop_reason: "pause_turn"`); the app took that partial response as the answer, so a research run failed to parse and a chat reply stopped mid-thought. It now resumes the turn, up to five times. _Research & suggest_ also finds its JSON answer when the model narrates between searches before giving it.
