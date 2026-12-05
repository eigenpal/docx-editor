---
'@docx-editor.dev/pro': minor
---

Breaking collaboration upgrade (format `docx-collaboration:1.6.6.1`): when one participant deletes a comment while another resolves it or adds its first reply, no thread entry stays behind for the deleted comment, in any order of reconnection. A reply added at the same time stays as a comment of its own, with a thread entry that still names the deleted comment, and comments on one anchor no longer form a thread loop that stops resolving. A new comment or a resolve no longer reuses a paragraph id that a visible thread entry names, and comment replies show the same thread that resolving uses. Export saved rooms with your current release and reseed them, as described in [Upgrade rooms to format 1.6.6.1](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1661).
