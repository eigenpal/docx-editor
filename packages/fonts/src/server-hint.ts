// One console hint for a server that reads the packaged font files with plain `fetch`. Node.js
// `fetch` does not read `file:` URLs, so every packaged face fails the same way; the hint names
// the fix once instead of leaving the reader with one bare failure line per face.

let hinted = false;

/** Whether this runs without a page: a server, a worker thread, or a test runner. */
const onServer = (): boolean =>
  typeof (globalThis as { readonly document?: unknown }).document === 'undefined';

/**
 * Print the server hint once, when a packaged face failed to load without a page. A host that
 * sets its own `fetcher` or `source` does not read the packaged files with plain `fetch`.
 */
export function hintServerFetcher(options: {
  readonly fetcher?: unknown;
  readonly source?: unknown;
}): void {
  if (hinted || options.fetcher || options.source !== undefined || !onServer()) return;
  hinted = true;
  console.warn(
    '[fonts] On a server, Node.js fetch cannot read the packaged font files. Pass ' +
      "`fetcher: createPackagedFileFetch({ trustedRoot: new URL('./', FONT_ASSET_ROOT), " +
      'maxBytes: 16 * 1024 * 1024 })`, from the export entry of the core package. See ' +
      'https://www.docx-editor.dev/docs/2.x/guides/fonts#use-the-same-fonts-in-the-browser-and-on-the-server'
  );
}
