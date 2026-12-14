---
'tripsheet': patch
---

🐛 Uploading a file that is not a PDF, or a PDF over the size limit, now gets a clear error (415 or 413 with a message) instead of a bare server error page, which the upload dialog showed as raw HTML. An upload refused for bad metadata no longer leaves its file behind in `data/uploads/`, where the boot scan would have found it on the next restart and imported it into the library anyway.
