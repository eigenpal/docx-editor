# DOCX document refresh example

Receive complete DOCX files without replacing the open editor. Preserve scroll position and show temporary highlights with change summaries.

## Run the example

From the repository root, run:

```bash
bun install
bun run build:packages
bun run dev:refresh
```

Open `http://localhost:5177`.

## Try the workflow

1. Scroll the document and select **Simulate server updates**. Two cumulative files update the delivery date and review date. The scroll position stays in place.
2. Inspect **Review changes**. Footer and deletion summaries remain visible without highlight locations. The mock also reports one failed processor operation.
3. Select **Show change** to navigate to an available location. Highlights disappear after five seconds.
4. Select **Undo**. The document returns to the first file. Select **Undo** again to return to the original document, then **Redo** to apply the files again.
5. Request another update. Each request captures a fresh submission and receives two more files.
6. Enable **Deliver an older result after the latest update**. The controller refuses that result with `out-of-order`.
7. Reset the example, request updates, and select **Cancel updates**. Accepted changes remain in the document.
8. Reset again and type during processing. The controller refuses replacement and preserves your edit.

## How it works

`runRefreshJob()` captures the document and submits its bytes. It verifies the response's `documentId` and `submissionId` before applying each cumulative result. It stops after a refusal, except for `out-of-order` results. Its `finally` block finishes the submission after completion or transport failure. Cancellation stops the network request and invalidates pending controller work.

The server generates controlled sample files. It discards uploaded bytes and does not edit arbitrary documents. Reset after manual edits. A production processor must edit the captured file and preserve earlier successful changes.

**Undo** and **Redo** run `exec({ type: 'undo' })` and `exec({ type: 'redo' })` on the editor, and read `canUndo` and `canRedo` from the snapshot. They never restore a saved server version. With **Apply each update as one undoable edit**, each accepted file is one undo step.

The review list includes processor descriptions and location diagnostics. An invalid location does not reject a valid replacement file. Keep unavailable summaries visible. Enable **Show change** only for available locations. These summaries do not create revisions. Highlights remain outside saved content.

**Apply each update as one undoable edit** is on by default. `runRefreshJob()` then passes `mode: 'edit'`, so each accepted file adds one undo step and keeps the caret in paragraphs that survive. If the editor refuses the edit with `edit-unsupported`, the job reloads the same result. Turn the option off to compare with a reload, which resets selection and undo history.

An update with `mode: 'edit'` also works in a collaboration session. A reload refuses collaboration sessions. Use the document API for agent edits that require native suggestions.

For options and failure handling, see [Document refresh API](https://docx-editor.dev/docs/2.x/guides/document-refresh).
