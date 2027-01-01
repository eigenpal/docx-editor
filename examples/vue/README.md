# Vue DOCX editor example

This Vue 3 and Vite app uses the Vue adapter and the shared editor engine.

The demo combines `packagedFonts()` with `googleFonts()`. Packaged substitutes load first. A document can cause CDN requests for other declared font families.

## Run the example

From the repository root, run:

```bash
bun install
bun run dev:vue
```

Open `http://localhost:5174`.

`src/main.ts` starts the app and loads `src/ComposedEditorDemo.vue`. `src/styles.css` imports the editor stylesheet and adds demo styles.

## Edit with other people

The collaboration view uses the server from the [Hocuspocus example](../collaboration-hocuspocus/README.md). That server needs Node.js 22.18 or later. Start it in a second terminal:

```bash
bun run build:packages
bun run dev:collaboration-hocuspocus:server
```

1. Open `http://localhost:5174/?collaboration=1`, and choose a person.
2. Copy the page address, and open it in another browser.
3. Choose a different person, and edit in both windows.

To join the same room from the React app, open `http://localhost:5176/?room=ROOM_ID`. Replace `ROOM_ID` with the `room` value from the page address.

`src/CollaborationDemo.vue` connects with `useHocuspocusCollaboration`. Its `identify` function names people from a directory instead of the names that they publish.

## Add the editor to Vue

Install the adapter and its engine peer:

```bash
npm install @docx-editor.dev/vue @docx-editor.dev/core
```

Import the stylesheet once. Then pass `"blank"` to create an empty document:

```vue
<script setup lang="ts">
import { DocxEditor } from '@docx-editor.dev/vue';
import '@docx-editor.dev/vue/styles.css';
</script>

<template>
  <DocxEditor document="blank" />
</template>
```

To open a real file, read it as an `ArrayBuffer` or `Uint8Array` and pass it as `:document`.

Pass usable font bytes for accurate measurement. Without them, fallback measurement does not guarantee faithful DOCX layout. Use `packagedFonts()` for local substitutes. `googleFonts()` opts your application into CDN requests.

For more information, see the [Vue adapter guide](https://www.docx-editor.dev/docs/2.x/vue).
