# Vite DOCX editor example

This Vite and React app shows the editor composition API with custom chrome.

The demo uses packaged substitutes first. It loads other fonts from the Google Fonts catalog and emoji from jsDelivr on demand.

## Run the example

From the repository root, run:

```bash
bun install
bun run dev:react
```

Open `http://localhost:5173`.

The default document is `public/sample.docx`. In development, `?fixture=<name>.docx` resolves a file with that name from `e2e/fixtures/`. Production builds include only the fixtures listed in `vite.config.ts`.

## Add the editor to Vite

Install the adapter, engine, and font package:

```bash
npm install @docx-editor.dev/react @docx-editor.dev/core @docx-editor.dev/fonts
```

Import `@docx-editor.dev/core/styles/editor.css` once in your application entry. Then render the editor:

```tsx
import '@docx-editor.dev/core/styles/editor.css';
import { useRef } from 'react';
import { packagedFonts } from '@docx-editor.dev/fonts';
import { emojiFonts } from '@docx-editor.dev/fonts/emoji';
import { googleFonts } from '@docx-editor.dev/fonts/google';
import { DocxEditor, useFonts, type DocxEditorRef } from '@docx-editor.dev/react';

function Editor({ file }: { file: ArrayBuffer }) {
  const fonts = useFonts(packagedFonts(), googleFonts({ cjk: true }), emojiFonts());
  const editorRef = useRef<DocxEditorRef>(null);

  const handleSave = async () => {
    const buffer = await editorRef.current?.save();
    if (buffer) await fetch('/api/documents/1', { method: 'PUT', body: buffer });
  };

  return <DocxEditor ref={editorRef} document={file} fonts={fonts} onSave={handleSave} />;
}
```

`document` takes an `ArrayBuffer`, a `Uint8Array`, or an existing `DocumentHandle`. The editor loads embedded fonts without a resolver.

Include `@docx-editor.dev/fonts/licenses/EMOJI-NOTICES.txt` in your app’s notices. You can also [host both emoji fonts yourself](https://www.docx-editor.dev/docs/2.x/guides/fonts#load-emoji-fonts-on-demand).

## Build custom chrome

`src/ComposedEditorDemo.tsx` uses the editor primitives and hooks directly.

```tsx
<DocxEditor.Root document={bytes}>
  <YourHeader />
  <DocxEditor.Toolbar t={t} />
  <DocxEditor.Viewport>
    <DocxEditor.Content />
  </DocxEditor.Viewport>
</DocxEditor.Root>
```

For more information, see the [React adapter guide](https://www.docx-editor.dev/docs/2.x/react).

## Review changes in batches

Open `http://localhost:5173/?bulkReview=1&fixture=bulk-review.docx` after running `bun run dev:react` from the repository root. Filter by author or select individual changes, then accept or reject them. Check the skipped-change report and try **Undo**, **Redo**, and **Save and reopen**. The main-story API controls use `RevisionCollection.resolve()` without a selection, so they include changes hidden by the editor filter.

Run the browser checks with:

```sh
bunx playwright test --config e2e/editor-smoke.config.ts bulk-review.interaction.spec.ts
```

See [Resolve a batch of changes](../../docs/site/content/editor-api/revisions.mdx) for selection, result handling, and strict batches.

## Edit textboxes

Open `http://localhost:5173/?textboxes=1` to load the anonymous textbox sample. Click inside the box to edit its text. Click its border to select, drag, or resize it. Use **Undo**, **Redo**, and **Save** to inspect the result. Table and header textboxes remain read-only. Use **Insert → Text Box** to add an empty box and start typing.

The demo uses the default `<DocxEditor.Toolbar />` appearance, including the font picker and spacing. Applications do not need demo-specific toolbar CSS.
