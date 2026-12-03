---
'@docx-editor.dev/core': minor
---

The link panel says why it refuses a target: an empty target, a `#` without a valid bookmark name, or an address without an allowed scheme. `hyperlinkTargetProblem()` and the popup state's `errorReason` give the same reason to custom chrome. Fixes #2427.
