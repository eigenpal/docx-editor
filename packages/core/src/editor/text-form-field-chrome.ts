import type { ContentControlWidgetSession, InvalidTextFormFieldSession } from './popup-sessions.ts';
import type { TextFormFieldDialogSession } from './text-form-field-session.ts';
import { createBookmarkChrome, type BookmarkChromeHost } from './bookmark-chrome.ts';
import type { EquationChromeHandlers, HyperlinkChromeHandlers } from './docx-editor-types.ts';
import { bindLinkRequests, createLinkChrome, type LinkRequests } from './link-chrome.ts';
import { createChromeHandlerStack } from './chrome-handler-stack.ts';
import { createSessionChrome } from './session-chrome.ts';
import { createTableMenuChrome } from './table-menu-chrome.ts';
import {
  bindCommentDraftRequests,
  createCommentDraftChrome,
  type CommentDraftRequests,
} from './comment-draft-chrome.ts';

export { createSessionChrome } from './session-chrome.ts';
/** Own Field Options sessions independently of surface replacement. */
export const createTextFormFieldChrome = () => createSessionChrome<TextFormFieldDialogSession>();

/**
 * Facade wiring for host chrome: the three core-owned popup session families, and the
 * hyperlink, equation, bookmark and comment draft handlers.
 *
 * The handlers are read through their holders rather than captured: chrome mounts AFTER the
 * editor exists (the provider-first shape), and a document that reloads must not leave the
 * host's chrome wired to the surface it replaced.
 */
export function createEditorPopupChrome(host: BookmarkChromeHost = {}) {
  const hyperlink = createLinkChrome(host.changed);
  const equation = createChromeHandlerStack<EquationChromeHandlers>({});
  const bookmark = createBookmarkChrome(host);
  const commentDraft = createCommentDraftChrome(host);
  const text = createTextFormFieldChrome();
  // Checkbox and picture presses reach only renderers that ask for them: a pop-up renderer
  // written before those sessions existed keeps working, and the engine toggles the box or
  // opens its own file picker itself. A gallery session is list-shaped, so it joins the list.
  const widget = createSessionChrome<ContentControlWidgetSession>([
    'dropdown',
    'comboBox',
    'date',
    'buildingBlockGallery',
  ]);
  const invalid = createSessionChrome<InvalidTextFormFieldSession>();
  const tableMenu = createTableMenuChrome();
  return {
    surfaceOptions: {
      onRequestTextFormField: text.request,
      onRequestContentControlWidget: widget.request,
      onRequestInvalidTextFormField: invalid.request,
      onHyperlinkPopover: (
        activation: Parameters<NonNullable<HyperlinkChromeHandlers['onPopover']>>[0]
      ) => hyperlink.current().onPopover?.(activation),
      onRequestHyperlink: (): boolean => hyperlink.open(),
      onEquationPopover: (
        activation: Parameters<NonNullable<EquationChromeHandlers['onPopover']>>[0]
      ) => equation.current().onPopover?.(activation),
      ...bookmark.surfaceOptions,
      tableMenus: tableMenu.requests,
    },
    bookmarkDialog: bookmark.bookmarkDialog,
    goTo: bookmark.goTo,
    /** What the `review.addComment` control asks of the registered comment draft chrome. */
    commentDraft: commentDraft.requests,
    /** What the `text.link` control asks of the registered link chrome. */
    link: hyperlink.requests,
    setters: {
      setTextFormFieldChrome: text.register,
      setContentControlWidgetChrome: widget.register,
      setInvalidTextFormFieldChrome: invalid.register,
      setHyperlinkChrome: hyperlink.register,
      setEquationChrome: equation.push,
      setTableMenuChrome: tableMenu.setTableMenuChrome,
      ...bookmark.setters,
      ...commentDraft.setters,
    },
  };
}

/** Make a facade's comment draft and link requests reachable from the toolbar commands. */
export function bindPopupChromeRequests(
  editor: object,
  chrome: { readonly commentDraft: CommentDraftRequests; readonly link: LinkRequests }
): void {
  bindCommentDraftRequests(editor, chrome.commentDraft);
  bindLinkRequests(editor, chrome.link);
}
