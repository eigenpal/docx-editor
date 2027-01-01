# Office.js patterns for server agents

The public document model follows a documented subset of the Office.js API. Host creation, authentication, collaboration transport, and job lifetime belong outside that model.

Use this API for headless, server, and agent pipelines. To build a review UI in a React or Vue host, use `useReview()` and `DocxEditorReview` from `@docx-editor.dev/pro/react` or `@docx-editor.dev/pro/vue` instead. For the task-by-task choice, see `docs/index.md` in this package.

## A complete server example

This function returns a DOCX containing one pending replacement. Supply the agent's author name. The `finally` block disposes the runtime after the job.

```ts
import { DocxEditor } from '@docx-editor.dev/editor-api';

export async function redlineQuote(
  bytes: Uint8Array,
  quote: string,
  replacement: string,
  author: string
): Promise<Uint8Array> {
  if (typeof replacement !== 'string' || replacement.length === 0) {
    throw new Error('Replacement text is required. Use an explicit deletion to remove the quote.');
  }
  const runtime = await DocxEditor.createServer(bytes, { author });
  try {
    await runtime.run(async (context) => {
      const matches = context.document.body.search(quote, { matchCase: true });
      matches.load('items');
      await context.sync();
      if (matches.items.length !== 1) throw new Error('Choose one unique quote');

      context.document.changeTrackingMode = 'TrackMineOnly';
      matches.items[0]!.insertText(replacement, 'Replace');
      await context.sync();
    });
    return await runtime.save();
  } finally {
    runtime.dispose();
  }
}
```

The same `run()` block works on `DocxEditor.createCollaborative(...)`. Its commits reach connected peers through the collaboration session. See the [complete Hocuspocus worker](https://github.com/eigenpal/docx-editor/blob/main/examples/server-agent-review/README.md#copyable-server-integration) for joining a room, waiting for outbound synchronization, and cleanup.

## Load deliberately and batch reads

Only load properties you will read. Navigation properties and property assignments do not need a preceding load. Use `load('items')` before iterating a collection. Queue member loads together, then sync once:

```ts
const snapshot = await runtime.run(async (context) => {
  const paragraphs = context.document.body.paragraphs;
  paragraphs.load('items');
  await context.sync();

  const page = paragraphs.items.slice(0, 40);
  for (const paragraph of page) paragraph.load('text');
  await context.sync();
  return page.map((paragraph) => paragraph.text);
});
```

This follows the Office.js [split-loop and correlated-objects guidance](https://learn.microsoft.com/en-us/office/dev/add-ins/concepts/correlated-objects-pattern). Bound model input and member-property loads. The collection's `items` load still enumerates its members; slicing the array does not paginate the collection on the server.

To load members and one of their properties in one sync, use an `items/` path and bound the collection with `top`:

```ts
const snapshot = await runtime.run(async (context) => {
  const paragraphs = context.document.body.paragraphs;
  paragraphs.load({ select: 'items/text', top: 40 });
  await context.sync();
  return paragraphs.items.map((paragraph) => paragraph.text);
});
```

`collection.load('text')` means the same as `collection.load('items/text')`. Only one navigation level works: `items/font/bold` and `font/bold` fail with `InvalidArgument`.

Supported read-derived proxies can share one `sync()` with their edits. For example, `body.getRange().insertText(text, 'Replace')` and `table.getCell(0, 0).value = text` resolve their reads before one atomic write transaction. This can use extra read-only transport calls. Every phase uses the same revision; concurrent changes cause `StaleDocument`.

You can load an object that an insertion returns in the same `sync()` as the insertion. The runtime answers that load after the writes commit, so it reports the inserted value:

```ts
await runtime.run(async (context) => {
  const inserted = context.document.body.paragraphs.getFirst().insertText('#', 'End');
  inserted.load('text');
  inserted.font.load('italic');
  await context.sync();
  return { text: inserted.text, italic: inserted.font.italic };
});
```

If that load fails, the writes stay applied and `sync()` rejects with the load's error code and `debugInfo.innerError.code` `edit.read-after-commit`. Read again; do not apply the edit a second time. A write to the returned object, such as `inserted.font.bold = true`, and a navigation read from it, such as `getFirst()`, `getRange()`, `search()`, or `getCell()`, still require a completed `sync()` first; before it they fail with `InvalidObjectPath` and nothing commits. If a prerequisite fails, the runtime commits no queued writes. Completed prerequisite reads can remain loaded after a later command fails.

## Keep writes within one story

A story is the main body, a header, a footer, or another document text container. Text and formatting writes in one `context.sync()` must target one story. Writes to multiple stories fail with `ConflictingChanges`. Reads from different stories can share a sync.

Bookmark removal is an exception: `Document.deleteBookmark()` and `Bookmark.delete()` can share a sync with writes to another story. Inserting a bookmark can also move an existing name from another story in the same transaction.

If the document has a primary header and footer, resolve both objects before formatting them. Then commit each story's writes separately:

```ts
await runtime.run(async (context) => {
  const section = context.document.sections.getFirst();
  await context.sync();
  const stories = [section.getHeader('Primary'), section.getFooter('Primary')];
  await context.sync();

  for (const story of stories) {
    story.font.name = 'Calibri';
    story.font.size = 10;
    await context.sync();
  }
});
```

Each write sync creates a separate transaction. Earlier successful transactions remain if a later transaction fails. Linked headers or footers can share content. Re-read that content before making a dependent edit through another section.

### Search for the complete base of a phonetic guide

Text reads return the base once and omit the pronunciation. Search skips matches that include only part of the base. Replace the whole base only when you intend to remove the guide too.

### Read text boxes before you edit an empty-looking body

A text box is its own story, so `body.text` and `body.search()` do not include its text. Some documents keep all of their visible text in floating text boxes, anchored by empty body paragraphs. If `body.text` is empty or short, read the shapes before you choose an edit target. Text inserted into an empty anchor paragraph usually appears behind the boxes.

```ts
const texts = await runtime.run(async (context) => {
  const shapes = context.document.body.shapes.getByTypes([
    ShapeType.textBox,
    ShapeType.geometricShape,
  ]);
  shapes.load('items/id');
  await context.sync();
  const bodies = shapes.items.map((shape) => {
    shape.body.load('text');
    return shape.body;
  });
  await context.sync();
  return shapes.items.map((shape, index) => ({ id: shape.id, text: bodies[index]!.text }));
});
```

A shape that the file gives no text story reads as empty text. A write to it refuses with `InvalidArgument` and `edit.unsupported-story`. Edit a text box through its own `body` in its own sync, as with any other story.

## Preserve Office.js enum property types

Like Office.js, `Document.changeTrackingMode` and `PageSetup.orientation` use unions of the enum and its string literals for both reads and writes. Enum constants and the corresponding string literals are accepted by the type system. This matches the Office.js [change-tracking declaration](https://learn.microsoft.com/en-us/javascript/api/word/word.document#word-word-document-changetrackingmode-member) and [page-orientation declaration](https://learn.microsoft.com/en-us/javascript/api/word/word.pagesetup#word-word-pagesetup-orientation-member).

Let TypeScript infer a property's type, or use an indexed-access type when saving its value. An enum-only annotation is narrower than the Office.js property type:

```ts
import { ChangeTrackingMode, type Document } from '@docx-editor.dev/editor-api';

const mode = await runtime.run(async (context) => {
  context.document.load('changeTrackingMode');
  await context.sync();
  const current: Document['changeTrackingMode'] = context.document.changeTrackingMode;
  return current;
});
const trackingMine = mode === ChangeTrackingMode.trackMineOnly;
```

For orientation, use `PageSetup['orientation']` in the same way after loading and syncing that property. Type compatibility does not imply support for every enum value: `TrackAll` fails with `NotSupported` at `sync()`.

## Check for extensions before you port code

A member with the `@docxEditorExtension` tag in its TSDoc comment is a DocxEditor addition, such as `Paragraph.readingOrder`. Office.js has no such member, so code that uses it does not run in an Office.js host. If your code must also run in an Office.js host, use only untagged members, or keep the tagged calls behind your own host check.

## Give each sync a purpose

A sync either supplies data for the next decision or commits a complete edit. Batch independent reads and writes. For progressive agent review, one completed suggestion per sync is intentional: peers see each suggestion as it is ready. For independent edits in different paragraphs, multiple edits can share one sync and one transaction. Edits that claim the same paragraph can conflict; reconsider their anchors between commits. A range read before an earlier sync changed text before its end fails with `StaleDocument`, so search again in that paragraph before the next suggestion.

Always await sync. Do not replace sequential syncs with `Promise.all()` or `forEach(async ...)`. Use an explicit final sync when writes remain queued. Do not add an empty sync after a completed read-only batch. These conventions follow the Office.js [application-specific API model](https://learn.microsoft.com/en-us/office/dev/add-ins/develop/application-specific-api-model).

### Make a browser decision one undo step

Each sync that writes is its own undo step. In the browser runtime, a decision that also uses editor methods can be one undo step. Pass an open handle from `editor.beginHistoryGroup()` as run options. Every sync in the run joins the group, and so does each editor write that receives the same handle:

```ts
const decision = editor.beginHistoryGroup();
try {
  // Reply first: the card's key no longer exists after the change is accepted.
  const reply = editor.replyToReviewItem(key, 'Accepted; see the new term.', {
    historyGroup: decision,
  });
  const accepted = editor.acceptReviewItem(key, { historyGroup: decision });
  if (!reply.ok || !accepted.ok) throw new Error('The review card was refused.');
  await runtime.run({ historyGroup: decision }, async (context) => {
    const ranges = context.document.body.search('30 days');
    ranges.load('items');
    await context.sync();
    const target = ranges.items[0];
    if (!target) throw new Error('The document has no "30 days" text.');
    target.insertText('45 days', 'Replace');
    await context.sync();
  });
} finally {
  decision.end();
}
```

This option is DocxEditor infrastructure with no Office.js equivalent. Server and collaborative runtimes refuse it with `NotSupported`. A closed handle, or a handle from another editor, refuses with `InvalidArgument` and target `historyGroup` before the callback runs, and nothing is written. The whole run is one write of the group: after it finishes, `decision.lastOutcome` is `split` if any of its syncs split the group. Do not reuse a handle after `end()`; begin a new one.

### Preview a change before the user accepts it

In the browser runtime, `runtime.preview(callback)` shows the edits of a callback in the page without writing them. The callback uses the same Office.js calls as `run()`. Its reads see the preview, so write the callback as you would write the final edit. Call the model before the preview, not inside it: the editor stays editable while the callback runs.

```ts
const proposal = await model.propose(clauseText);
const preview = await runtime.preview(async (context) => {
  context.document.changeTrackingMode = 'TrackMineOnly';
  const ranges = context.document.body.search(proposal.find, {
    matchCase: true,
  });
  ranges.load('items');
  await context.sync();
  if (ranges.items.length !== 1) throw new Error('Choose one deadline.');
  ranges.items[0]!.insertText(proposal.replace, 'Replace');
  await context.sync();
});
preview.reveal();
// Keep the preview, not its proxies. Decide later:
await preview.commit({ rebase: true }); // or preview.discard()
```

`commit()` replays the recorded batches as one undo step. It never runs the callback again. Every replayed read must match its preview result. If the live document changed, `commit()` refuses with `StaleDocument` and keeps the preview open. That refusal writes nothing.

`commit({ rebase: true })` applies the recorded edits to the current document. Ranges follow their text. A changed read result or replacement target causes a refusal. The live editor can also refuse the commit, for example if permissions change. Commit validates all recorded batches on a fresh document copy before writing. A validation refusal ends the preview without changing live content or undo and redo history.

Editor event listeners and preview status listeners run after replay and its history group finish. They observe the completed edit. Listener edits cannot interrupt a partially committed preview, and listener exceptions do not change the commit result. Unexpected live replay failures undo earlier writes. If undo fails, inspect `GeneralException` with target `preview.rollback` before further writes.

After a replay refusal, read again and build a new preview. Never repeat the model's old edit without reconsidering it. While a preview shows, the editor refuses document writes. Other runs refuse writes with `PreviewActive`. A preview refuses unsupported writes, such as tables and pictures, with `NotSupported`.

Server and collaborative runtimes refuse `preview()` with `NotSupported`. This method is DocxEditor infrastructure with no Office.js equivalent.

## Keep proxy lifetimes clear

Keep document proxies within their `runtime.run()` callback. Return plain text or structured snapshots to the model, not `Range` or `Paragraph` objects. Do not retain a proxy in a job record or reuse it after its run finishes. Explicit tracked-object adoption exists for advanced cases; fresh reads are simpler for background workers.

If model generation happens inside a run, commit against the revision that run read. If it happens outside, keep a validated snapshot and re-anchor in a new run. The example's tool adapter checks both the paragraph snapshot and document digest. On `StaleDocument`, read again and reconsider the proposal. Recheck the target before retrying.

## Use errors to recover deliberately

Use `isDocxEditorError(error)` and branch on `error.code`. `error.target` identifies the failing public member. Do not parse message strings. A failed sync does not apply its queued document edits or tracking-mode changes. Earlier successful syncs remain committed. Failed batches are discarded and are never automatically replayed.

| Code | Next action |
| --- | --- |
| `PropertyNotLoaded` | Load the named property and await sync before reading it. |
| `InvalidObjectPath` | Sync before editing a newly returned proxy, or acquire a fresh proxy in a new run. `debugInfo.innerError.code` `edit.stale-target` means the document no longer holds the object; read again. |
| `StaleDocument` | Search again, reconsider the model proposal, then write. |
| `ConflictingChanges` | Separate edits that claim the same paragraph and reconsider anchors between commits. `debugInfo.innerError.code` is `edit.tracked-paragraph-conflict` for a tracked text edit and `edit.paragraph-conflict` for other paragraph claims. |
| `NotSupported` | The call is outside the supported subset for this host, mode, or content. Don't retry it. Read `debugInfo.innerError.code`, then check the host, tracking mode, author, and operation against the [tracking subset](#tracking-subset). |
| `NotImplemented` | The API does not implement the call for this target, such as a tracked edit beside your own pending change. Don't retry it. Read `debugInfo.innerError.code`, reconsider the target, and do not disable tracking. |
| `InvalidArgument` | Validate the argument and consult the member's JSDoc. |
| `GeneralException` | Act on `error.debugInfo.innerError.code` (see [Diagnostics](https://www.docx-editor.dev/docs/2.x/guides/diagnostics#edit-internal-invariant)). For `edit.internal-invariant`, or when `innerError` is absent, report the failure with the engine version and do not retry the write unchanged. |

### Read why the engine refused

`error.debugInfo` has the shape of Office.js `OfficeExtension.DebugInfo`: `code`, `message`, and `errorLocation`, the path of the refused call. When the engine knows a specific reason, `debugInfo.innerError` holds a stable diagnostic code and a fixed hint. Branch on `error.code`, and give `innerError.message` to the person or model that chose the edit. The hint never contains document content.

```ts
import { isDocxEditorError } from '@docx-editor.dev/editor-api';

try {
  await context.sync();
} catch (error) {
  if (!isDocxEditorError(error)) throw error;
  const reason = error.debugInfo.innerError;
  // For example: { code: 'edit.tracked-operation-unsupported', message: 'This editing API ...' }
  if (reason) feedback.push(`${reason.code}: ${reason.message}`);
}
```

For all codes, see [Diagnostics](https://www.docx-editor.dev/docs/2.x/guides/diagnostics). To record anonymous refusal events, add a telemetry module to `createServer({ modules })`. For more information, see [Server agents](https://www.docx-editor.dev/docs/2.x/telemetry/agents).

### Recover from a stale range

A range addresses text by paragraph identity and offsets. When text before its end changes, including through an earlier sync of the same run, using the range fails with `StaleDocument` and nothing is applied. When `error.expectedRevision` equals `error.actualRevision`, the range moved; when they differ, another writer changed the document. In both cases, search again and reconsider the proposal before writing. Never replay the failed write unchanged. One `StaleDocument` is different: when `debugInfo.innerError.code` is `edit.read-after-commit`, the writes in that sync are applied, and only a load on an object they created failed. Read again, and do not apply the edit a second time.

```ts
import { isDocxEditorError } from '@docx-editor.dev/editor-api';

// `proposals` holds { find, replace } pairs from your model.
// `stillApplies` is your own check of a proposal against the current text.
await runtime.run(async (context) => {
  context.document.changeTrackingMode = 'TrackMineOnly';
  // Read every target in one sync.
  const searches = proposals.map((proposal) => {
    const matches = context.document.body.search(proposal.find, { matchCase: true });
    matches.load('items');
    return matches;
  });
  await context.sync();

  for (const [index, proposal] of proposals.entries()) {
    const range = searches[index]!.items[0];
    if (!range) continue;
    range.insertText(proposal.replace, 'Replace');
    try {
      // One reviewable suggestion per sync, so peers see each one as it lands.
      await context.sync();
    } catch (error) {
      if (!isDocxEditorError(error) || error.code !== 'StaleDocument') throw error;
      // The write is applied, and only a load that followed it failed: never apply it again.
      if (error.debugInfo.innerError?.code === 'edit.read-after-commit') continue;
      // Equal revisions: the range moved, often through an earlier sync of this run.
      // Different revisions: another writer changed the document.
      // Either way, search again and reconsider before you write.
      const fresh = context.document.body.search(proposal.find, { matchCase: true });
      fresh.load('items');
      await context.sync();
      const current = fresh.items[0];
      if (!current || !stillApplies(proposal)) continue;
      current.insertText(proposal.replace, 'Replace');
      await context.sync();
    }
  }
});
```

## Tracking subset

| Intent | Office.js-compatible API |
| --- | --- |
| Track this agent's text edits | `context.document.changeTrackingMode = 'TrackMineOnly'` |
| Insert before or after a range | `range.insertText(text, 'Before')` or `'After'` |
| Replace a range | `range.insertText(text, 'Replace')` |
| Delete range content | `range.delete()` or `range.clear()` |
| Propose removing a paragraph | `paragraph.delete()` |
| Propose a field | `range.insertField('After', 'Ref', '_Ref123456 \\h')` |
| Write a proposed field's result | Sync, then `field.result.insertText('Figure 3', 'Replace')` |
| Propose an equation | `range.insertOoxml(flatOpcWithOneEquation, 'After')` |
| Read the current mode | `document.load('changeTrackingMode')`, then sync and read the property |
| Make an intentional permanent edit | Explicitly set `changeTrackingMode = 'Off'` |

`Off` is the initial runtime mode. `TrackMineOnly` needs a configured author and persists for that runtime. It does not change peers' editing modes or save a document-wide policy. Browser tracked writes require the review module. The tracking property does not change the editor UI mode. `TrackAll` fails with `NotSupported`.

| Tracked edit | Supported behavior |
| --- | --- |
| Range text | Insert, replace, or delete text; deletions can span adjacent sibling paragraphs, and replacements across paragraphs work outside collaboration |
| Paragraph deletion | `paragraph.delete()` records the text and the paragraph mark as deletions, and an inline content control as one deletion; accept removes the paragraph. A control that can't be removed whole refuses with `NotSupported`. In a browser editor in suggesting mode, the same call proposes the deletion as the editor's author, even with `Off` |
| Font and paragraphs | Track font, paragraph-format, and paragraph-style edits as property revisions |
| Paragraph insertion | Track inserted text and paragraph marks |
| Paragraph split | `insertText()` with `\n` and `Paragraph.split()` track each new paragraph mark; reject joins the paragraphs again |
| Breaks | `Range.insertBreak()` tracks line, page, and next-page section breaks; reject removes the break |
| Lists | Track creation, membership, and level changes; configure newly proposed definitions |
| Tables | Track complete insertion and deletion, cell values, row additions and deletions, and cell shading and vertical alignment |
| Content controls | Wrap nonempty ordinary text in `PlainText`, `RichText`, or `DatePicker` controls outside collaboration |
| Fields | Insert an inert field as one complex field in one tracked insertion, and write the cached result of your own pending field into it; reject removes the whole field |
| Equations | `insertOoxml()` with one inline `m:oMath` in a Flat OPC package writes one tracked insertion; reject removes the whole equation |

Tracked range edits refuse table and wrapper boundaries. In collaboration, a tracked replacement must remain within one paragraph. One refusal refuses the whole sync.

### Make several tracked edits

Each tracked text edit claims its whole paragraph for its sync, because a tracked deletion keeps the struck text in the paragraph.

| Edits in one sync | Result |
| --- | --- |
| Tracked edits in different paragraphs | Share a sync and commit together or not at all |
| Two tracked edits in one paragraph, including `insertText(text, 'Replace')` and `delete()` | Refuse with `ConflictingChanges` and `edit.tracked-paragraph-conflict`; nothing commits |
| A tracked edit that spans paragraphs | Claims every paragraph that it covers |
| A tracked text edit and a formatting edit in one paragraph | Refuse with `ConflictingChanges` and `edit.tracked-paragraph-conflict` |
| Untracked edits that do not overlap, in a paragraph of plain text runs | Share a sync; result ranges are rebased |
| Untracked edits in a paragraph that also holds tabs, breaks, fields, links, or bookmarks | Refuse with `ConflictingChanges` and `edit.paragraph-conflict`; use one edit per sync |
| An untracked text edit and a formatting, link, or structural edit in one paragraph | Refuse with `ConflictingChanges` and `edit.paragraph-conflict` |

Sync after each tracked edit, and search again before the next one. A range that you read before an earlier edit in its paragraph fails with `StaleDocument`. Each sync commits one separately reviewable suggestion, and a later refusal keeps the earlier suggestions:

```ts
const edits = [
  ['within 7 days', 'within 30 days'],
  ['Friday', 'Tuesday'],
  ['Supplier', 'Vendor'],
];

await runtime.run(async (context) => {
  context.document.changeTrackingMode = 'TrackMineOnly';
  const body = context.document.body;

  for (const [find, replacement] of edits) {
    // Search after each sync. Earlier ranges in an edited paragraph are stale.
    const matches = body.search(find, { matchCase: true });
    matches.load('items');
    await context.sync();
    if (matches.items.length !== 1) throw new Error(`Expected one "${find}"`);

    matches.items[0]!.insertText(replacement, 'Replace');
    // Commit this suggestion before the next edit, which can be in the same paragraph.
    await context.sync();
  }

  const paragraphs = body.paragraphs;
  paragraphs.load('items');
  await context.sync();
  const proposed = paragraphs.items.map((paragraph) => paragraph.getReviewedText('Current'));
  await context.sync();
  console.log(proposed.map((result) => result.value));
});
```

In the default `allMarkup` view, `text` and search show both your deleted text and your inserted text: a tracked replacement of `Friday` with `Tuesday` reads `FridayTuesday`. `getReviewedText('Current')` reads `Tuesday`. Search for text that your earlier edits did not delete. To replace every match of one phrase, read the matches once and edit them from the last match to the first, one sync each. An edit after a range keeps that range valid. Matches that touch, such as `$50k$50k`, refuse with `NotImplemented` (inner code `edit.tracked-own-pending-change`), because the earlier match borders your own pending deletion; replace them as one range.

A tracked paragraph deletion fails with `NotSupported` for these paragraphs. `debugInfo.innerError.code` names the rule:

- The last paragraph of a story, table cell, or content control (`edit.tracked-structure-unsupported`).
- A paragraph directly before a table or a block content control (`edit.tracked-structure-unsupported`).
- A paragraph whose mark ends a section (`edit.section-mark`).
- A paragraph with an inline content control that the deletion can't remove whole (`edit.tracked-structure-unsupported`).
- A paragraph that holds a complex field boundary whose matching boundary is in another paragraph (`edit.field-structure`).
- A paragraph that nests inline content more than 64 levels deep (`edit.resource-limit`).

A tracked paragraph deletion fails with `NotImplemented` in these cases:

- The paragraph has your own pending change, or another author's pending paragraph mark, formatting, move, or structural change.
- The start of the next paragraph has a pending change.
- A later sync deletes beside your own pending deletion. Delete adjacent paragraphs in one sync instead.
- A tracked deletion or replacement starts a paragraph whose previous paragraph mark you already proposed deleting.

Text that another participant types into struck text joins the proposed deletion. Reject restores it, and accept removes it with no separate revision. When the deletion removes a whole content control, text typed inside that control at the same time also joins the deletion. The control stays one control.

Tracked edits can go inside or beside another author's pending text insertion or deletion. A deletion of their inserted text is recorded inside their insertion. New text lands after any deleted text, and new text inside their insertion splits it into two halves. The returned range names the new text where it lands, and each author's change stays a separate decision. For more information, see [Edit another author's pending text](#edit-another-authors-pending-text). Continuation can extend the runtime author's text and paragraph proposals.

Simple fields with nested fields or other result containers refuse tracked deletion and replacement. Direct result runs remain supported. A tracked deletion or replacement that covers an equation strikes the whole equation: accepting removes it, and rejecting restores it.

An author can configure a complete proposed table while it has no foreign revisions. Existing table properties and columns require permanent edits. Tracked table and cell value replacement refuse in collaboration. Row deletion suggestions must leave a row without a pending deletion. Pending row or cell structure revisions refuse tracked row deletion with `NotImplemented`.

Accept keeps a proposed content control. Reject restores the original formatted text. The author can set the pending control's `tag` and `title`. Empty ranges, existing review markup, and other control structure changes refuse.

Established list definitions and page setup refuse tracked writes. Comments and revision decisions remain available. Never silently fall back to `Off` when an edit cannot be tracked.

When a person adopts an agent's suggestions, attribute them to that person with `revisions.setAuthor(author, revisions)` or `revisions.setAuthor(author, { authors })`. This is a DocxEditor addition; Office.js has no author write. The changes stay pending. Never reject and reinsert suggestions to change their author.

Standard `insertText('', 'Replace')` means deletion, and an empty insertion is a no-op. Agent tools should require nonempty insertion/replacement text and expose deletion as an explicit model decision. The shipped worker does this. The [compatibility manifest](https://github.com/eigenpal/docx-editor/blob/main/packages/editor-api/compat/manifest.json) records measured members and behavioral differences.

### Propose a paragraph split

`insertText()` on a body, paragraph, or range treats `\n`, `\r`, and `\r\n` as paragraph breaks. The text after a break starts a new paragraph with the properties of the paragraph that you wrote into. With `TrackMineOnly`, the inserted text and each new paragraph mark are tracked insertions.

To split between two sentences, replace only the gap between them with `'\n'`:

```ts
await runtime.run(async (context) => {
  context.document.changeTrackingMode = 'TrackMineOnly';
  const body = context.document.body;
  const first = body.search('the goods.').getFirst();
  const second = body.search('The buyer').getFirst();
  const gap = first.getRange('End').expandTo(second.getRange('Start'));
  gap.insertText('\n', 'Replace');
  await context.sync();
});
```

The proposal strikes the one space and adds one paragraph mark. Accept gives two paragraphs with no trailing space. Reject joins the paragraphs again. Don't replace a sentence with the same words and a break: that proposes deleting and inserting those words.

The returned range runs from the first inserted character to the end of the last inserted segment. Text that lands inside an inline content control refuses with `NotSupported` and `edit.indivisible-content`. With `TrackMineOnly`, or in a browser editor in suggesting mode, a `Replace` that strikes a whole control, such as one over all of a prompt, writes after the control, so its breaks are allowed. A write with a break can't share a sync with another edit in the same paragraph. For the batching rules and a refusal table, see [Propose several structural edits in one run](https://www.docx-editor.dev/docs/2.x/editor-api/revisions#propose-several-structural-edits-in-one-run).

### Edit another author's pending text

A counterparty's pending insertion is ordinary text to a tracked edit. Replace it, delete part of it, or write inside it. Your changes record under the runtime author, and each author's change stays a separate decision. New text inside their insertion splits it, so their insertion becomes two revisions, one on each side of your text. To accept or reject all of their insertion, decide both revisions, or pass both to `revisions.resolve(action, [first, second])`. The same edits work in a collaboration session; a participant's concurrent accept or reject of the counterparty's change applies to all of that change and to nothing else. In the following example, the agent replaces a counterparty's proposed term, then rejects only its own revisions:

```ts
// Create runtime with author: 'Avery Chen' before this example.
await runtime.run(async (context) => {
  context.document.changeTrackingMode = 'TrackMineOnly';
  const proposed = context.document.body
    .search('thirty (30) days of receipt', { matchCase: true })
    .getFirst();
  await context.sync();
  proposed.insertText('forty-five (45) days of receipt', 'Replace');
  await context.sync();

  // Load the revisions again after the edit.
  const revisions = context.document.body.revisions;
  revisions.load('items/author');
  await context.sync();

  // Reject only this agent's changes. The counterparty's insertion stays pending.
  for (const revision of revisions.items) {
    if (revision.author === 'Avery Chen') revision.reject();
  }
  await context.sync();
});
```

These tracked edits fail with `NotImplemented`. Read `error.debugInfo.innerError.code` for the rule:

| `innerError.code` | Edit |
| --- | --- |
| `edit.tracked-deleted-text-only` | A deletion or replacement that covers only deleted text and no paragraph mark |
| `edit.tracked-foreign-revision-unsupported` | An edit that touches another author's paragraph mark, formatting, move, or structural change, or new text inside a link or content control within their insertion |
| `edit.tracked-own-pending-change` | An edit that borders your own pending change, covers one that is not your inserted text, or covers your inserted text across paragraphs |
| `edit.revision-unsupported` | A deletion or replacement that removes a whole content control that holds a tracked change, your own included |

A tracked edit of text nested 31 or more inline containers deep, such as links or content controls, fails with `GeneralException` and `edit.resource-limit`. The tracked change would exceed the nesting limit. Leave that text for a person to edit, and do not turn tracking off to make the edit succeed.

The range that a tracked `insertText()` returns names your own pending insertion. With tracking on, replacing or deleting that range, or any of your inserted text in one paragraph, revises your proposal as typing does: those words leave rather than being struck, and the new text joins your insertion. New text stays in a link or content control that holds your insertion, unless your text there is one character, or only an equation or field.

A content control that a tracked deletion removes whole is deleted content. `ContentControl.insertText()` and `setValue()` on it fail with `NotImplemented` and `innerError.code` `edit.revision-unsupported`, with tracking on or off. Insert your text beside the control instead.

### Rewrite a paragraph word by word

To propose a model's rewrite of a paragraph, use `prepareRewrite` from `@docx-editor.dev/editor-api/agent`. It reads the paragraph into text for your model. `draft.apply()` then applies the steps in this section for you, keeps fields, equations, note references, and locked controls whole, and rejects only its own changes if a write fails. You own the prompt and the model call:

```ts
import { prepareRewrite } from '@docx-editor.dev/editor-api/agent';

await runtime.run(async (context) => {
  const paragraph = context.document.body.paragraphs.getFirst();
  const draft = await prepareRewrite(context, paragraph);
  const prompt = ['Make this clause shorter.', draft.legend, draft.text].join('\n\n');
  await draft.apply(await callModel(prompt));
});
```

`draft.text` holds the paragraph with numbered placeholders, and `draft.legend` states the placeholder rules. To check model text without writing, call `draft.check(modelText)`. For several paragraphs, prepare them all, call the model for every draft at once, and then apply the drafts one after another. For its guarantees and error codes, see [Propose an AI rewrite as tracked changes](https://www.docx-editor.dev/docs/2.x/recipes/propose-rewrite). The rest of this section shows the calls it makes.

Split a paragraph into word ranges with `paragraph.getTextRanges([' '])`. Each range keeps its trailing space, so a deleted word takes its space with it, and a replacement for a range ends with a space too. Address a run of words with `first.expandTo(last)`. After tracked edits, `paragraph.text` reads the deleted and the inserted words together. `getReviewedText('Current')` reads the text as if you accepted every change, and `'Original'` reads it as if you rejected every change.

Each word range is a snapshot. An edit before a range in its paragraph makes the range fail with `StaleDocument`, and an edit after it keeps it valid. Read the ranges once, before you edit. Pass the range texts to the model and plan the edits by range index, because a paragraph can repeat a word. Then apply the edits from the last index to the first, one sync per edit:

```ts
await runtime.run(async (context) => {
  context.document.changeTrackingMode = 'TrackMineOnly';
  const paragraph = context.document.body.paragraphs.getFirst();
  const words = paragraph.getTextRanges([' ']);
  words.load('items/text');
  await context.sync();

  // Pass plain text to the model; keep the ranges in this run.
  // ['The ', 'fee ', 'is ', 'due ', 'per ', 'unit ', 'and ', 'the ', 'buyer ', ...]
  const tokens = words.items.map((range) => range.text);

  // Edits by index, applied from the last index to the first.
  words.items[7]!.delete();
  await context.sync();
  words.items[4]!.insertText('net ', 'After');
  await context.sync();
  words.items[0]!.expandTo(words.items[1]!).insertText('Each charge ', 'Replace');
  await context.sync();

  const proposed = paragraph.getReviewedText('Current');
  await context.sync();
  console.log(tokens.length, proposed.value);
});
```

A field, an equation, a picture, or a note reference reads as one unit that never splits and joins the word it touches. A field reads as its result, which can contain spaces, such as `Section 4.2`. An equation, a picture, and a note reference read as U+FFFC. A tab ends a range only when you list `'\t'` as a mark. `trimSpacing` removes spaces, tabs, and column breaks from the edges of each range; use it to read words, not to plan deletions. `Range.getRange('Start')` and `'End'` answer an insertion point; `'After'` fails with `NotSupported`. Ranges in different stories make `expandTo()` fail with `InvalidArgument`.

In a read-only document, limit text edits to a single paragraph inside a range for everyone.
An author label does not authenticate a named user. Do not turn off tracking or protection after a refusal.
Check `debugInfo.innerError.code` for `edit.protected-content` and reconsider the edit.

A tracked deletion or replacement that covers an equation strikes the whole equation. Accept removes it, and reject restores it.

Within one paragraph, a tracked deletion past both ends of an inline content control proposes removing the control. An unlocked control that holds one end of a bookmark, comment, permission, or move range directly, not inside a link, and holds no other control, is struck from inside instead, so accept keeps the control and both ends of the range. Any other control that holds one end of such a range refuses with `GeneralException` and `edit.unsupported-content`. A control that holds an `sdtLocked` or `sdtContentLocked` control refuses with `GeneralException` and `edit.protected-content`; an untracked deletion refuses it with `InvalidArgument`.

Load `placeholderShown` with `text` to distinguish a shared prompt from a value. With `w:formsDesign` enabled, opening a document updates matching glossary entries from edited plain-text prompts. Empty controls can then use those prompts. Complex or conflicting prompts keep their saved entries.

The words of an inline content control join the ranges around it. `paragraph.contentControls` and `range.contentControls` list the controls that the paragraph or range overlaps, including a control that holds the whole range. Before you plan edits, load them with `cannotEdit`, `tag`, and `text`, for each word range in one sync, and keep each locked control as one unit. A replacement or deletion of part of a content-locked control fails, and `error.debugInfo.innerError.code` is `edit.protected-content`. The outer code is `GeneralException` with `TrackMineOnly` and `InvalidArgument` without it, so branch on the inner code. With tracking on, a deletion or replacement that covers the whole control proposes removing the control as one deletion. If the control holds a tracked change, the edit fails with `NotImplemented` and `edit.revision-unsupported`; leave the control for a person to review. Without tracking, a replacement of text inside a tracked deletion, such as a content control that another author deleted, fails with `NotImplemented` and `edit.revision-unsupported`. An insertion inside a placeholder prompt, or a replacement of part of it, fails with `NotSupported` and `edit.indivisible-content`; insert at the start of the prompt, or replace the whole prompt.

Map each difference between the old and the new words to one call. The last range of a paragraph has no space after it:

| Difference | Call |
| --- | --- |
| Replace one or more words | `first.expandTo(last).insertText(text, 'Replace')` |
| Delete one or more words | `first.expandTo(last).delete()` |
| Insert before the first word | `words[0].insertText(text, 'Before')` |
| Insert after a word | `word.insertText(text, 'After')` |
| Insert after the last word | `last.insertText(' ' + text, 'After')`, because the last word has no space after it |

Without change tracking, a deletion across paragraphs keeps the first and last paragraphs, each with its own formatting, when it starts inside a paragraph. A deletion from the start of a paragraph removes every paragraph before the last one, and a deletion from the end of a paragraph into the next one joins them. A replacement across paragraphs joins the first and last paragraphs. See [Clear or delete content](https://www.docx-editor.dev/docs/2.x/editor-api/text-and-ranges#clear-or-delete-content).

Ranges follow the runtime's `revisionTextView`. Text that the view hides, such as a pending insertion in the `original` view, holds no ending mark, and a range starts and ends at characters that the view shows. Hidden text between two shown characters of one range stays inside the range, so an edit through that range also changes the hidden text.

Do not split the paragraph again after tracked edits to plan more edits. A range over pending revisions can join deleted and inserted text, such as `two2` after you replace `two` with `2`. An edit that borders your own pending change, or covers one that is not your inserted text, fails with `NotImplemented`, and `error.debugInfo.innerError.code` is `edit.tracked-own-pending-change`. Read the proposed text with `getReviewedText('Current')`, then edit a range outside that change. Your own inserted text can be replaced or deleted in place, one paragraph at a time.

Catch a refused word-range edit and read its rule from `debugInfo`:

```ts
import { DocxEditor, isDocxEditorError } from '@docx-editor.dev/editor-api';

const runtime = await DocxEditor.createServer(bytes, { author: 'Review agent' });
await runtime.run(async (context) => {
  context.document.changeTrackingMode = 'TrackMineOnly';
  const words = context.document.body.paragraphs.getFirst().getTextRanges([' ']);
  words.load('items');
  await context.sync();
  try {
    words.items[0]!.insertText('Each ', 'Replace');
    await context.sync();
  } catch (error) {
    if (!isDocxEditorError(error)) throw error;
    // For example, 'edit.protected-content' inside a content-locked control.
    console.log(error.code, error.debugInfo.innerError?.code);
  }
});
```

## Edit comment content

Set `Comment.content` or `CommentReply.content`, then call `context.sync()`. The runtime author must exactly match the stored author name. These names are host metadata, not authenticated identities. Load `content` before reading it, including after a write.

```ts
await runtime.run(async (context) => {
  const comment = context.document.comments.getFirst();
  comment.load('content');
  await context.sync();
  const replacement = reviseComment(comment.content);
  comment.content = replacement;
  comment.load('content');
  await context.sync();
  console.log(comment.content);
});
```

Batch independent comment and reply content edits in one sync. Keep other mutations in a separate sync. Main-body comments support plain-text replacement; empty text and unsupported body structures refuse. A replacement removes body formatting and preserves author, date, anchors, replies, and resolved state. Browser edits require the review module and an editable document. On `StaleDocument`, read the current content and reconsider the replacement. Never replay an old draft without checking it.

## Mark proofing issues

A checker marks issues with `Paragraph.insertAnnotations()` and applies a fix with `CritiqueAnnotation.accept()`. Read paragraph text and ids in one sync. Pass plain data to your checker, then reload paragraphs before inserting annotations. Apply a result only when its paragraph id and text still match. Check changed paragraphs again. Cancel pending checks when you load or replace the document.

```ts
const snapshot = await runtime.run(async (context) => {
  const paragraphs = context.document.body.paragraphs;
  paragraphs.load('items/uniqueLocalId,items/text');
  await context.sync();
  return paragraphs.items.map((paragraph) => ({
    id: paragraph.uniqueLocalId,
    text: paragraph.text,
  }));
});

// Your checker takes plain strings and returns issues per paragraph. Limit its concurrency.
const issues = await checkAll(snapshot.map((paragraph) => paragraph.text));
const byId = new Map(
  snapshot.map((paragraph, index) => [paragraph.id, { ...paragraph, issues: issues[index]! }])
);

const ids = await runtime.run(async (context) => {
  const paragraphs = context.document.body.paragraphs;
  paragraphs.load('items/uniqueLocalId,items/text');
  await context.sync();

  const inserted = [];
  for (const paragraph of paragraphs.items) {
    const result = byId.get(paragraph.uniqueLocalId);
    // Skip a paragraph whose text changed during the check; check it again instead.
    if (!result || result.text !== paragraph.text || result.issues.length === 0) continue;
    inserted.push(
      paragraph.insertAnnotations({
        critiques: result.issues.map((issue) => ({
          colorScheme: 'Red',
          start: issue.start,
          length: issue.length,
          popupOptions: {
            brandingTextResourceId: '',
            subtitleResourceId: '',
            titleResourceId: '',
            suggestions: issue.suggestions,
          },
        })),
      })
    );
  }
  await context.sync();
  return inserted.flatMap((result) => result.value);
});
```

For more information, see [Proofing annotations](https://www.docx-editor.dev/docs/2.x/editor-api/proofing-annotations).

Offsets count UTF-16 code units of `Paragraph.text` in the runtime's revision view. The three resource ids must be empty strings; any other value fails with `NotSupported`. Annotations are runtime view state: they are not saved, not shared with collaborators, and the browser runtime paints them as editor highlights. Pass ids, not proxies, to later runs and use `document.getAnnotationById(id)` there.

`accept()` replaces the critiqued text with the first suggestion and edits only the characters that differ; with `TrackMineOnly` the fix is a tracked change. An edit that changed the critiqued text removes the annotation, and a held annotation then fails with `InvalidObjectPath` (`edit.stale-target`). Check the paragraph again instead of replaying an old fix. The runtime raises no annotation or paragraph events.

## Review changes in a range

Use `range.revisions` to reach the tracked changes inside a search result, a comment range, or any other range. The collection lists the changes the range overlaps in its own story, including a nested change or another author's change beside it. A partly covered change is listed whole, and a replacement lists its deletion and insertion separately. Load the members and decide on each one:

```ts
await runtime.run(async (context) => {
  const matches = context.document.body.search('within 30 days');
  matches.load('items');
  await context.sync();

  const revisions = matches.items.map((match) => match.revisions);
  for (const collection of revisions) collection.load('items');
  await context.sync();

  for (const collection of revisions) {
    for (const revision of collection.items) revision.load('author');
  }
  await context.sync();

  for (const collection of revisions) {
    for (const revision of collection.items) {
      if (revision.author === 'Agent') revision.accept();
    }
  }
  await context.sync();
});
```

`acceptAll()` and `rejectAll()` on a range collection resolve every change the range overlaps, whole, including history that `items` omits. They fail with `NotImplemented` when one of those changes is read-only. When the range overlaps only part of a group of nested changes, only the overlapped changes resolve; the others stay pending. Two decisions in one sync that reach one change resolve it once; contrary decisions fail with `ConflictingChanges`. A change inside text that a decision in the same sync removes, such as a rejected insertion or an accepted deletion, goes with that text, so any decision on it in that sync is skipped. This also applies to `accept()` and `reject()` on single revisions. `resolve()` and `setAuthor()` refuse with `NotSupported` on a range collection. Use the story's `body.revisions` for them.

A browser review panel identifies cards by `key`. Pass the key to the DocxEditor function `getReviewItemRevisions(context, key)` to decide the card's own change, or the two halves of a paired replacement. `getReviewItemRange(context, key)` returns the range that a card covers; use `getReviewItemRangeOrNullObject(context, key)` when another reviewer can resolve the change first. Do not match cards to revisions by text.

## Set paragraph direction

Office.js has no paragraph direction member. Use the DocxEditor addition `Paragraph.readingOrder` to write right-to-left paragraphs, such as Arabic or Hebrew text. Queue the direction writes for several paragraphs in one sync, then read them back in the next sync:

```ts
await runtime.run(async (context) => {
  const paragraphs = context.document.body.paragraphs;
  paragraphs.load({ select: 'items', top: 2 });
  await context.sync();

  const targets = paragraphs.items;
  for (const paragraph of targets) paragraph.readingOrder = 'RightToLeft';
  await context.sync();

  for (const paragraph of targets) paragraph.load('readingOrder');
  await context.sync();
  return targets.map((paragraph) => paragraph.readingOrder);
});
```

A read returns the direction that the paragraph reads in, after its style. Writes accept only `LeftToRight` and `RightToLeft`; other values fail with `InvalidArgument`. A write of the direction that the paragraph already has changes nothing, so you can write back what you read. The write keeps `alignment` as authored: in a right-to-left paragraph, `Left` names the leading edge at the right margin. With `TrackMineOnly`, the write records a paragraph property revision.

## Apply a style the document defines

A style setter refuses a name that the document does not define. List the defined styles first, then pass plain names to the model. Load the item properties in the same sync as the collection:

```ts
await runtime.run(async (context) => {
  const styles = context.document.getStyles();
  styles.load('items/nameLocal,items/type,items/visibility,items/unhideWhenUsed,items/priority');
  const paragraph = context.document.body.paragraphs.getFirst();
  await context.sync();

  // Offer an agent the paragraph styles a reader would see, in gallery order.
  // Keep hidden styles that unhide once used, such as heading 2, so they can be applied too.
  // Many styles share priority 99, so sort by name next for a stable order.
  const names = styles.items
    .filter((style) => style.type === 'Paragraph' && (style.visibility || style.unhideWhenUsed))
    .sort((a, b) => a.priority - b.priority || a.nameLocal.localeCompare(b.nameLocal))
    .map((style) => style.nameLocal);
  const chosen = names.find((name) => name.toLowerCase() === 'quote');
  if (chosen === undefined) return;
  paragraph.style = chosen;
  await context.sync();
});
```

The list includes character, table, and list styles too. The `style` setters accept paragraph style names only and refuse the others, so filter on `type` first. Every listed paragraph style applies through `style`, including linked styles such as headings. A built-in name is accepted as listed, such as `heading 1`. `styles.load()` with no arguments reads every property of each style. To check one name, call `styles.getByNameOrNullObject(name)` and read `isNullObject` after a sync; it needs no property load. Names compare without case, so `Heading 1` finds `heading 1`; compare names the same way rather than with `===`. If a `style` write still fails, the sync rejects with `InvalidArgument` and `debugInfo.innerError.code` is `edit.style-not-defined`, or `edit.no-styles-defined` when the document has no styles part. This subset has no `styleBuiltIn`; find a built-in style's name with `getStyles()` and assign it to `style`. Style definitions are read-only.

## Go to a bookmark

Go to a bookmark with the standard calls: `getBookmarkRangeOrNullObject(name)`, then `range.select()`. Check `isNullObject` after a sync instead of catching `ItemNotFound`. Selection needs a browser host (`runtime.capabilities.selection`). It opens the header, footer or note that holds the bookmark. A read-only editor refuses a selection outside the main text with `NotSupported`.

```ts
await runtime.run(async (context) => {
  const range = context.document.getBookmarkRangeOrNullObject('Intro');
  await context.sync();
  if (range.isNullObject) return;
  range.select();
  await context.sync();
});
```

## Insert a table

Use `Body.insertTable`, `Paragraph.insertTable`, or `Range.insertTable`.
Sync the insertion before you change the returned table.
The document can supply a default table style and an automatic caption above or below the table.
To override the style, set `Table.style` to an existing table style name.
With `TrackMineOnly`, the caption and its paragraph mark are insertions.

## Insert table rows

`TableRow.insertRows('Before', count, values)` and `'After'` support ordinary source rows beside unrelated merged headers. Merged source rows and crossing vertical merges refuse. Keep each row insertion as the only write in its sync. Sync before editing returned rows. For more information, see [Tables and cells](https://docx-editor.dev/docs/2.x/editor-api/tables).

## Merge and split cells

`Table.mergeCells(topRow, firstCell, bottomRow, lastCell)` merges a rectangle and returns the merged cell. Its `value`, `shadingColor`, and `verticalAlignment` can share the sync. Sync before you edit text in the table, or the edit refuses with `ConflictingChanges`. `TableCell.split(rowCount, columnCount)` splits one cell. A ragged rectangle refuses with `InvalidArgument` and `innerError.code` `edit.table-merge-not-rectangle`. A split the cell cannot take refuses with `InvalidArgument` and `edit.table-split-unsupported`. With `TrackMineOnly`, both work inside your own proposed table, and the new shape joins that proposal: reject removes the whole table. Any other table refuses with `NotSupported`. Do not turn tracking off to make them succeed. Insert a table at the edge of the body with `body.insertTable(rows, columns, 'Start' | 'End', values)`, or beside a paragraph with `paragraph.insertTable(rows, columns, 'Before' | 'After', values)`.

```ts
import { DocxEditor, isDocxEditorError } from '@docx-editor.dev/editor-api';

const runtime = await DocxEditor.createServer(bytes);
await runtime.run(async (context) => {
  const table = context.document.body.tables.getFirst();
  const header = table.mergeCells(0, 0, 0, 2);
  header.value = 'Quarterly results';
  try {
    await context.sync();
  } catch (error) {
    if (!isDocxEditorError(error)) throw error;
    // A merged cell crosses the rectangle: read the table again and pick its real corners.
    const reason = error.debugInfo.innerError;
    if (reason?.code !== 'edit.table-merge-not-rectangle') throw error;
    feedback.push(reason.message);
  }
});
```

## Pictures and fields

Insert a manual line break with `range.insertBreak('Line', 'After')` or `\v` in inserted text. Call `await context.sync()` after queuing the write. Manual line breaks support `TrackMineOnly` and text edits in the same sync. Page and next-page section breaks also support `TrackMineOnly`; each runs alone in its sync. Single-line content controls refuse manual line breaks. Reads report manual line breaks as `\v`, column breaks as U+000E, and paragraph separators as `\r`. Text writes refuse U+000E. `insertText()` on a body, paragraph, or range writes `\n`, `\r`, and `\r\n` as paragraph breaks. Other paragraph separators refuse. Do not flatten these characters before sending read text back to the document.

Insert PNG or JPEG images with `range.insertInlinePictureFromBase64(data, 'After')`. Sync before setting properties on the returned picture. Width and height use points. New pictures lock the aspect ratio. Set `lockAspectRatio = false` before setting independent dimensions. Set `altTextDescription` to describe the image. Deletion preserves shared media relationships.

Insert an inert field with `range.insertField(location, type, text)`. The runtime inserts `Page`, `NumPages`, `Ref`, `PageRef`, `NoteRef`, `Seq`, `StyleRef`, `Date`, `Time`, `MergeField`, and `TOC`. `text` holds the arguments, such as a bookmark name and switches: `range.insertField('After', 'Ref', '_Ref123456 \\h')`. With `Empty`, `text` holds the whole instruction. Insertion stores the instruction with an empty cached result.

Untracked `Page`, `NumPages`, and `TOC` fields are simple fields. Other fields, and every tracked field, are complex fields. Their runs take the formatting of the text before the insertion point. New `Ref`, `PageRef`, `NoteRef`, `Seq`, `StyleRef`, `Date`, `Time`, and `MergeField` fields carry `w:dirty="true"`, so a reader can identify results that need a refresh.

Write the cached result with `field.result.insertText(text, 'Replace')` after a sync, and read it with `field.load('result')`. The result range supports only `text` and that `insertText()` call. Its other members refuse with `NotImplemented` and `edit.field-result-unsupported`. With `TrackMineOnly`, the write works only on your own pending field and joins its insertion. If the write fails, `field.delete()` takes your own pending field back outright.

Read fields with `body.fields` or `range.fields`: load `items/code` once and sync once. The collections list fields that start and end in one paragraph and hold no other field, in document order. In a table of contents, the `TOC` field spans its rows and is not listed, but each row's `PAGEREF` field is listed, including the first row. A `w:hyperlink` element is a link, not a `HYPERLINK` field.

Field types that fetch, embed, link, run, or prompt, such as `DDE`, `IncludeText`, `IncludePicture`, `Link`, and `MacroButton`, fail with `InvalidArgument` and `edit.field-unsupported`. With `TrackMineOnly`, the field is one complex field inside one tracked insertion. Accept keeps it, and reject removes all of it. Tracked TOC creation refuses. For the refusal tables, see [Fields and pagination](https://www.docx-editor.dev/docs/2.x/editor-api/fields).

Insert one equation with `range.insertOoxml(ooxml, location)`. `ooxml` is a Flat OPC package (`pkg:package`) whose document part holds one paragraph with exactly one inline `m:oMath` and optional plain runs. The equation reads as U+FFFC. With `TrackMineOnly`, it is one tracked insertion, and reject removes it whole. Every other OOXML shape refuses and inserts nothing: other parts, relationships, images, fields, paragraph properties, display equations, and unknown elements fail with `NotSupported` and `edit.ooxml-unsupported`. Malformed XML, DTDs, and entities fail with `InvalidArgument` and `edit.invalid-argument`. For the accepted shape and every refusal, see [Insert an equation](https://www.docx-editor.dev/docs/2.x/editor-api/text-and-ranges#insert-an-equation).

Use `range.insertField('Before', 'TOC', '\\o "1-3" \\h')` to insert an inert TOC instruction. This call saves no calculated entries. TOC evaluation and code writes refuse.

Read the tables of contents of the main body with `context.document.tablesOfContents`. Load `items` with the switch properties you need, such as `items/upperHeadingLevel`. `table.updatePageNumbers()` rewrites the page number of each row from measured pagination and keeps the rows. A server runtime needs `pagination`. Sync other edits first, because the update cannot share a sync with them. `table.delete()` removes the field and its rows, and the headings stay. Property writes, `set()`, `add()`, and `markTocEntry()` fail with `NotSupported`, because the runtime does not build rows. A `TOC` field with `\a` or `\c` is a table of figures and is not listed.

Insert a page field with `range.insertField('After', 'Page')` or `'NumPages'`. Sync before using the returned field. `field.code = 'NUMPAGES'` changes its instruction; `field.updateResult()` computes and stores its result. These calls use separate syncs. Field updates can share a sync with other field updates. They cannot share a sync with layout-changing writes.

Headless field calculation requires an explicit `pagination.measurer` when creating the server runtime. Use measurements from the document's fonts. Browser runtimes use the editor's measured layout. Without pagination, `updateResult()` fails with `NotSupported`. Other field instructions remain inert. The authoring subset refuses unsupported field codes and page-field switches. A field inside a pending tracked insertion refuses `updateResult()` and code writes until a reviewer accepts it.

Character formatting also supports underline, strikethrough, exact highlight-palette highlighting, subscript, and superscript. `font.underline = 'None'` removes an underline. Setting one script mode to `true` clears the other mode. The highlight setter keeps the pinned Office.js `string` type, although the Office.js documentation gives runtime `null` for clearing. The runtime accepts this clearing value. The runtime rejects unsupported highlight colors.

The repository's tests run these workflows on both hosts and through save and reopen, including primary footer creation and a saved `NUMPAGES` result.

## Hyphenate text in its language

Automatic hyphenation breaks a word at a line end in the language of its text. A document from another country often states a different language than the text an agent adds. Set the language of new text, or the new text does not hyphenate with the correct patterns.

Load `document.autoHyphenation` to see whether the document hyphenates. Assign it to turn hyphenation on or off. `hyphenateCaps`, `hyphenationZone` (points), and `consecutiveHyphensLimit` (0 is no limit) set the other document hyphenation settings. Assignments in one sync are one settings write.

`range.languageId` takes a `Word.LanguageId` name, such as `'German'`, `'Danish'`, or `'NorwegianBokmol'`. A read resolves the language through the styles. It answers `null` where the text mixes languages, states none, or states a tag that no name has. A language write joins the font assignments of the same sync.

```ts
await runtime.run(async (context) => {
  const doc = context.document;
  doc.load('autoHyphenation');
  await context.sync();

  if (!doc.autoHyphenation) doc.autoHyphenation = true;
  const clause = doc.body.insertParagraph(
    'Die Vertragsparteien verpflichten sich zur Geheimhaltung.',
    'End'
  );
  // A write on a paragraph that an edit creates needs the sync that creates it.
  await context.sync();

  clause.getRange().languageId = 'German';
  await context.sync();
});
```

The first sync is a read. The second sync creates the paragraph, so the last sync can address it. Settings writes have no tracked form: with `TrackMineOnly`, they refuse with `NotSupported`. Do not switch tracking off to make them pass. A `languageId` write is a tracked formatting change. `LanguageNone` and `NoProofing` refuse with `NotSupported`. In collaboration, a settings write needs an existing settings part.

## Set document metadata

Use `context.document.properties` for core metadata. The supported string properties are `author`, `title`, `subject`, `keywords`, `comments`, and `category`. Batch independent assignments, then call `context.sync()`. Load explicit property names before reading them. Metadata writes require tracking mode `Off`.

Do not substitute revision author settings for document author metadata. Other document information and custom properties remain unchanged.

Collaborative writes require an existing core-properties part. If the input omits this part, set properties before joining collaboration. Concurrent creation of this package part cannot merge safely.

Load `properties.lastAuthor` to read the last saved author. This property has no setter. To remove all standard property parts, call `document.removeDocumentInformation('DocumentProperties')`, then `context.sync()`. Run this command alone. It removes core, extended, and custom properties, including the last author. It preserves document text, comments, revisions, and media. It does not anonymize their content. Other removal modes, tracked removal, and removal during collaboration refuse with `NotSupported`.

## Compare two documents

To record the differences between the open document and a revised copy as tracked changes, call `document.compareFromBase64(base64File, options)`. The open document is the original. This method requires `reviewModule()` from `@docx-editor.dev/pro` in the runtime `modules` list. Without it, the call refuses with `NotSupported`. Run the call alone in its sync.

```ts
const runtime = await DocxEditor.createServer(originalBytes, {
  modules: [reviewModule()],
});
await runtime.run(async (context) => {
  context.document.compareFromBase64(revisedBase64, { authorName: 'Legal' });
  await context.sync();
});
```

Only `CompareTargetCurrent` is supported. `CompareTargetNew`, `CompareTargetSelected`, `removePersonalInformation: true`, `document.compare(filePath)`, and collaborative sessions refuse with `NotSupported`. Invalid base64 and unreadable packages refuse with `InvalidArgument`. Pass the revised document as plain base64 data; do not pass proxies to a job queue.

Without `authorName`, the revisions carry the revised document's last author, then its creator, then `Comparison`. To count the main-body result, load `document.revisions` with `'items'` after the compare's `context.sync()`.

A refused compare writes nothing. Handle `error.code` first. If `debugInfo.innerError` exists, its `code` names the cause: `edit.review-module-required`, `edit.resource-limit`, `edit.invalid-argument`, `edit.protected-content`, or `edit.unsupported-content`. Do not retry the same pair; report the cause instead.

## Replace the whole document

To install a document that a template engine or a server tool produced, call `document.body.insertFileFromBase64(base64File, 'Replace')`. The file replaces the whole document as one edit. A browser editor undoes it in one step, and a collaboration session, including a server agent's, shares it as an ordinary edit. Run the call alone in its sync.

```ts
await runtime.run(async (context) => {
  const range = context.document.body.insertFileFromBase64(renderedBase64, 'Replace');
  range.load('text');
  await context.sync();
  return range.text;
});
```

Only `Replace` on the main body is supported. `Start`, `End`, and other stories refuse with `NotSupported`; ranges, paragraphs, and content controls have no `insertFileFromBase64`. So does `TrackMineOnly`, because the replacement records no tracked changes; never turn tracking off to make it pass. A document that holds a locked or data-bound content control refuses with `NotImplemented` (`edit.protected-content`). Invalid base64 and unreadable packages refuse with `InvalidArgument`.

Proxies you held before the sync can name content that is gone. Re-read the document after the replacement instead of replaying earlier edits.
