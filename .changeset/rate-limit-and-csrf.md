---
'tripsheet': minor
---

Add rate limiting and CSRF protection.

Every request is now limited per client address, with a much tighter limit on
failed sign-in and sign-up attempts. State-changing API calls must send the
session's token in an `x-csrf-token` header; the web app does so automatically,
but scripts that call the API directly need updating, and a browser tab left open
across the upgrade needs one reload. Behind a reverse proxy, set the new
`trust_proxy` option in `config.yaml`.
