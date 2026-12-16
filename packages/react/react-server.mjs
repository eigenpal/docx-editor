// Only the packaged component needs a client boundary on a server page.
// Marking the whole barrel would also send the standalone controls to the browser.
export { DocxEditor } from './docx-editor-client.mjs';
export * from './dist/index.mjs';
