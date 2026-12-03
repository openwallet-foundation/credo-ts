---
'@credo-ts/core': patch
---

Fix `Mdoc.verify` ignoring the agent's `validitySkewSeconds` when checking the mdoc validity. It now uses the configured skew, like `MdocDeviceResponse.verify`, instead of the 30 second default of `@owf/mdoc`.
