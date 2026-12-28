<p align="center">
  <a href="https://www.docx-editor.dev/">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-dark.svg" />
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-light.svg" />
      <img src="https://raw.githubusercontent.com/eigenpal/docx-editor/main/.github/assets/readme-logo-light.svg" alt="DOCX Editor by EigenPal" width="320" height="90" />
    </picture>
  </a>
</p>

# @docx-editor.dev/vue

An open-source DOCX editor SDK for Vue 3. Embed a WYSIWYG `.docx` editor in your application. Use components and composables to open, edit, and save DOCX files.

The shared engine handles document state, editing, layout, and rendering.

## Features

- [Open, edit, and save documents](https://www.docx-editor.dev/docs/2.x/vue/props).
- [Compose your editor interface](https://www.docx-editor.dev/docs/2.x/vue/composition).
- [Connect controls through composables](https://www.docx-editor.dev/docs/2.x/vue/composables).
- [Translate editor controls](https://www.docx-editor.dev/docs/2.x/i18n).

## Install

Install the adapter, its required engine peer, and the font package:

```bash
npm install @docx-editor.dev/vue @docx-editor.dev/core @docx-editor.dev/fonts
```

## Quick start

Import the stylesheet once and give the editor a container with a defined height. `@docx-editor.dev/vue/styles.css` imports the core stylesheet and adds no rules. The `fonts` option supplies font files for accurate line and page breaks. Omitted, the editor prints a setup error to the console; pass `:fonts="[]"` to use no font files on purpose. See the [recommended font setup](https://www.docx-editor.dev/docs/2.x/guides/fonts#recommended-setup). `googleFonts()` downloads missing faces from the Google Fonts network, which receives the requested family names. Leave it out to use only the packaged files.

```vue
<script setup lang="ts">
import { packagedFonts } from '@docx-editor.dev/fonts';
import { googleFonts } from '@docx-editor.dev/fonts/google';
import { DocxEditor, useFonts } from '@docx-editor.dev/vue';
import '@docx-editor.dev/vue/styles.css';

const fonts = useFonts(packagedFonts(), googleFonts());
</script>

<template>
  <div style="height: 100vh">
    <DocxEditor document="blank" :fonts="fonts" />
  </div>
</template>
```

To open a file, pass its `ArrayBuffer` or `Uint8Array` as `:document`.

## Composition API

Compose the editor root, viewport, and content when you need your own interface. Put custom controls inside the root:

```vue
<script setup lang="ts">
import { packagedFonts } from '@docx-editor.dev/fonts';
import {
  DocxEditorRoot,
  DocxEditorViewport,
  DocxEditorContent,
  useFonts,
} from '@docx-editor.dev/vue';
import '@docx-editor.dev/vue/styles.css';
import BoldButton from './BoldButton.vue';

const fonts = useFonts(packagedFonts());
</script>

<template>
  <DocxEditorRoot document="blank" :fonts="fonts">
    <BoldButton />
    <DocxEditorViewport style="height: 80vh">
      <DocxEditorContent />
    </DocxEditorViewport>
  </DocxEditorRoot>
</template>
```

Define the button in `BoldButton.vue`. Composables must run in a descendant of `DocxEditorRoot` to access its editor. Destructure computed refs so Vue unwraps them in the template:

```vue
<script setup lang="ts">
import { useEditorCommand } from '@docx-editor.dev/vue';

const { execute, isEnabled, isActive } = useEditorCommand('text.bold');
</script>

<template>
  <button @mousedown.prevent :disabled="!isEnabled" :aria-pressed="isActive" @click="execute()">
    Bold
  </button>
</template>
```

The package also exports `useDocxEditor`, `useEditorState`, `useEditorEvent`, and `useFontFamily`.

## SSR and Nuxt

The editor requires browser APIs. For Nuxt, mount it inside `<ClientOnly>` and use a `.client.vue` component for its imports. For other server-rendered applications, import and mount the editor in the browser.

The Nuxt module remains a private workspace package. External applications should follow the [Nuxt guide](https://www.docx-editor.dev/docs/2.x/frameworks/nuxt).

## Which API for which job

Use the React or Vue adapter hooks, the review hooks, and `DocxEditorReview` from `@docx-editor.dev/pro/react` or `@docx-editor.dev/pro/vue` to build browser review controls. Use the editing API in `@docx-editor.dev/editor-api` for document automation. It follows the Office.js object model and runs in browser and server hosts.

| Task | Browser controls (React or Vue) | Document automation |
| --- | --- | --- |
| [Comment on found text](https://www.docx-editor.dev/docs/2.x/recipes/comment-on-found-text) | `editor.findMatches`, `editor.selectMatch`, then `useReview().comment` | `body.search`, then `Range.insertComment` |
| [Reply to a thread](https://www.docx-editor.dev/docs/2.x/pro/comments) | `useReview().reply(item, text)` | `Comment.reply(text)` |
| [Record a tracked replacement](https://www.docx-editor.dev/docs/2.x/recipes/tracked-replacement) | Suggesting mode, then `editor.exec({ type: 'replaceMatch', match, text })` | `document.changeTrackingMode = 'TrackMineOnly'`, then `Range.insertText(text, 'Replace')` |
| [Propose an AI rewrite as tracked changes](https://www.docx-editor.dev/docs/2.x/recipes/propose-rewrite) | `prepareRewrite` through `DocxEditor.createBrowser` | `prepareRewrite` from `@docx-editor.dev/editor-api/agent` |
| [Accept or reject a change](https://www.docx-editor.dev/docs/2.x/recipes/accept-reject-without-scrolling) | `useReview().accept(item)` or `useReview().reject(item)` | `Revision.accept()` or `Revision.reject()` |
| [Open a change without scrolling](https://www.docx-editor.dev/docs/2.x/recipes/accept-reject-without-scrolling) | `useReview().setActive(key, { reveal: false })` | Not applicable: no viewport |
| [Highlight ranges](https://www.docx-editor.dev/docs/2.x/recipes/highlight-ranges) | `useHighlights(name, source, options)` | Not applicable |
| [Custom review rail cards](https://www.docx-editor.dev/docs/2.x/recipes/custom-review-cards) | `DocxEditorReview` with `preset` set to `false`, `useReviewCardHeights`, `useStackedReviewPositions`, and `useReviewRailMetrics` | Not applicable |
| Comment-on-selection button | `DocxEditorReview.AddComment` as a direct child of `DocxEditorReview`, or `useEditorCommand('review.addComment')` | Not applicable |
| [Supply fonts and font substitutes](https://www.docx-editor.dev/docs/2.x/recipes/configure-fonts) | `useFonts(customFonts({ sources, substitute }), packagedFonts(), googleFonts())` | `exportPdf` and `exportMarkdown` with the same `fonts` |
| [Page setup and paragraph dialogs](https://www.docx-editor.dev/docs/2.x/customization/dialogs) | `DocxEditor.PageSetupDialog` or `DocxEditor.ParagraphDialog` | `Section.pageSetup`, and `Paragraph` properties such as `alignment` |

For a Hocuspocus server, [store collaboration rooms](https://www.docx-editor.dev/docs/2.x/recipes/collaboration-storage) with `CollaborationRoomStorage`. Check the installed format and bridge support before deployment.

This package ships the task recipes in [`docs/index.md`](./docs/index.md). They are also on the site: [Task recipes](https://www.docx-editor.dev/docs/2.x/recipes).

## Docs and demo

- [Vue adapter docs](https://www.docx-editor.dev/docs/2.x/vue)
- [Composition guide](https://www.docx-editor.dev/docs/2.x/vue/composition)
- [Composables reference](https://www.docx-editor.dev/docs/2.x/vue/composables)
- [Export Markdown and PDF](https://www.docx-editor.dev/docs/2.x/guides/export)
- [Print documents](https://www.docx-editor.dev/docs/2.x/guides/print)
- Live demo: `bun run dev:vue` in the monorepo (`examples/vue`)

## License

Apache-2.0

### Custom unsupported content

Register components under `DocxEditor` or `DocxEditor.Root`. Each declaration handles matching unsupported content, including opaque inline and block elements.

```vue
<DocxEditor :document="bytes">
  <DocxEditor.UnsupportedElement
    :match="(element) => element.namespaceUri === 'urn:my-widgets'"
    :layout="{ width: 180, height: 48 }"
  >
    <template #default="{ element }">
      <MyWidget :element="element" />
    </template>
  </DocxEditor.UnsupportedElement>
  <DocxEditor.UnsupportedElement>
    <template #default="{ element }">
      <MyPlaceholder :label="element.label" />
    </template>
  </DocxEditor.UnsupportedElement>
</DocxEditor>
```

The first mounted matching declaration wins. Prop updates retain its priority. Removing and mounting a declaration again gives it a later priority. To disable a specific renderer temporarily, keep it mounted and change `match`, or use matchers that do not overlap. Omit `match` for a catch-all. Use source metadata in predicates; geometry is not available before pagination. Return empty slot content to keep the default placeholder. An empty result does not select the next declaration.

`UnsupportedElement` exposes `nodeId`, `ownerPartName`, `namespaceUri`, `localName`, `source`, `placement`, and `label`. `bounds` describes the reserved box after layout. Optional `drawing` and `equation` records provide specialized metadata. Treat source content as read-only and untrusted.

`layout` reserves width and height in document points for opaque elements. Source placement determines inline or block flow. Without `layout`, opaque inline elements reserve 120 × 24 points; blocks reserve 240 × 96 points. Dimensions must be positive, finite, and at most 100,000 points. Drawing and equation fallbacks retain their existing geometry. Unmatched opaque content retains its existing invisible behavior. Properties, metadata, and nested payloads inside unsupported elements are not independent content occurrences.

Components retain framework context and local state across same-page repaints. They can remount when pagination, virtualization, or document changes remove an occurrence. Keep durable application data outside the component. Prop updates and declaration removal preserve document edits and undo history. Custom rendering does not change saved DOCX content.
