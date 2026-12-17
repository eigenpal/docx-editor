# Next.js DOCX editor example

This Next.js App Router example loads the React DOCX editor in the browser. It includes the packaged toolbar and a review pane.

## Run the example

From the repository root, build the workspace packages before you start Next.js:

```bash
bun install
bun run build:packages
bun run dev:nextjs
```

Open `http://localhost:3000`.

## Load the editor

The App Router page imports `app/components/Editor.tsx` directly. The server sends the toolbar and loading indicator in the HTML. The browser mounts the editor when the scripts arrive. The example loads fonts in the background. Text and page breaks can move when the fonts arrive.

The example uses a Client Component for the title state, font resolvers, and review module. A server page can also import `DocxEditor` directly if you use only serializable props. You need no custom bundler settings.

`app/layout.tsx` imports the editor stylesheet once. The editor fills its parent, so give the parent a height.

## What the page renders

`app/components/Editor.tsx` renders `<DocxEditor>`, which supplies the title bar, menu, toolbar, and navigation pane. The `modules` prop registers comments, tracked changes, and suggesting mode, and `<DocxEditorReview />` mounts the review pane inside the editor.

## Add the editor to Next.js

Install the adapter and its required engine peer:

```bash
npm install @docx-editor.dev/react @docx-editor.dev/core
```

Use a direct import for an editor on the first screen. See the [App Router guide](https://www.docx-editor.dev/docs/2.x/frameworks/nextjs) for an example.

For more information, see the [React adapter guide](https://www.docx-editor.dev/docs/2.x/react).
