// The browser's own context menu on the painted pages, which holds its spelling suggestions.
// The editor's context menu replaces it; Shift+right-click keeps it.

/**
 * Whether a `contextmenu` event asks for the browser's own menu, which holds the browser's
 * spelling suggestions: Shift is down, and the press is on pages that the browser
 * spellchecks. An editor context menu returns without `preventDefault()` for it.
 *
 * @public
 */
export function opensBrowserContextMenu(event: MouseEvent): boolean {
  if (!event.shiftKey) return false;
  const target = event.target as { closest?: (selector: string) => Element | null } | null;
  const pages = target?.closest?.('.docx-pages') as HTMLElement | null | undefined;
  return pages?.spellcheck === true;
}
