/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Shared checks for the `revisionsIn` and `commentMarkers` viewer preferences. Each adapter
// test mounts the rail and hands in a `change` wrapper that settles its own render cycle.

import { expect } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { moveSelectedText } from '../../../core/src/editor/surface-text-move.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const COMMENTS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
const EXTENDED_REL = 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended';
const DATE = 'w:date="2026-01-02T03:04:05Z"';

function comment(
  id: string,
  author: string,
  paraId: string,
  text: string,
  initials?: string
): string {
  const initialsAttr = initials === undefined ? '' : ` w:initials="${initials}"`;
  return (
    `<w:comment w:id="${id}" w:author="${author}"${initialsAttr} ${DATE}>` +
    `<w:p w14:paraId="${paraId}"><w:r><w:t>${text}</w:t></w:r></w:p></w:comment>`
  );
}

function commented(id: string, text: string): string {
  return (
    `<w:p><w:commentRangeStart w:id="${id}"/><w:r><w:t>${text}</w:t></w:r>` +
    `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r></w:p>`
  );
}

/**
 * One open thread with a reply, one resolved thread, one insertion, and a deletion directly
 * followed by an insertion from the same author (a replacement).
 */
export const BALLOON_SOURCE = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' +
      '<Override PartName="/word/commentsExtended.xml" ContentType="application/vnd.ms-word.commentsExtended+xml"/>' +
      '</Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body>` +
      commented('7', 'Open thread') +
      `<w:p><w:r><w:t xml:space="preserve">Kept </w:t></w:r>` +
      `<w:ins w:id="1" w:author="Ada Lovelace" ${DATE}><w:r><w:t>added</w:t></w:r></w:ins></w:p>` +
      `<w:p><w:r><w:t xml:space="preserve">Say </w:t></w:r>` +
      `<w:del w:id="2" w:author="Grace Hopper" ${DATE}><w:r><w:delText>old</w:delText></w:r></w:del>` +
      `<w:ins w:id="3" w:author="Grace Hopper" ${DATE}><w:r><w:t>new</w:t></w:r></w:ins></w:p>` +
      commented('9', 'Closed thread') +
      '</w:body></w:document>'
  ),
  'word/comments.xml': strToU8(
    `<w:comments xmlns:w="${W}" xmlns:w14="${W14}">` +
      // Ten-character initials from the file: the marker shows only the first three.
      comment('7', 'Ada Lovelace', 'A0000001', 'Check this.', 'ADALOVELAC') +
      comment('8', 'Grace Hopper', 'A0000002', 'Agreed.') +
      comment('9', 'Grace Hopper', 'A0000003', 'Done.') +
      '</w:comments>'
  ),
  'word/commentsExtended.xml': strToU8(
    `<w15:commentsEx xmlns:w15="${W15}">` +
      '<w15:commentEx w15:paraId="A0000001" w15:done="0"/>' +
      '<w15:commentEx w15:paraId="A0000002" w15:paraIdParent="A0000001" w15:done="0"/>' +
      '<w15:commentEx w15:paraId="A0000003" w15:done="1"/>' +
      '</w15:commentsEx>'
  ),
  'word/_rels/document.xml.rels': strToU8(
    `<Relationships xmlns="${REL}">` +
      `<Relationship Id="rIdC" Type="${COMMENTS_REL}" Target="comments.xml"/>` +
      `<Relationship Id="rIdE" Type="${EXTENDED_REL}" Target="commentsExtended.xml"/>` +
      '</Relationships>'
  ),
});

/** A paragraph and a table whose second row is a tracked row insertion. */
export const ROW_SOURCE = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body>` +
      '<w:p><w:r><w:t>Intro</w:t></w:r></w:p>' +
      '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
      '<w:tr><w:tc><w:p><w:r><w:t>Kept row</w:t></w:r></w:p></w:tc></w:tr>' +
      `<w:tr><w:trPr><w:ins w:id="40" w:author="Ada Lovelace" ${DATE}/></w:trPr>` +
      '<w:tc><w:p><w:r><w:t>Added row</w:t></w:r></w:p></w:tc></w:tr>' +
      '</w:tbl><w:p/></w:body></w:document>'
  ),
});

/**
 * A plain comment, a comment over exactly a tracked insertion, and a comment over exactly the
 * text of a tracked row insertion. The last two reply to their changes.
 */
export const REPLY_SOURCE = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>' +
      '</Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body>` +
      commented('7', 'Plain words') +
      `<w:p><w:r><w:t xml:space="preserve">Kept </w:t></w:r><w:commentRangeStart w:id="5"/>` +
      `<w:ins w:id="1" w:author="Ada Lovelace" ${DATE}><w:r><w:t>added</w:t></w:r></w:ins>` +
      '<w:commentRangeEnd w:id="5"/><w:r><w:commentReference w:id="5"/></w:r></w:p>' +
      '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>' +
      '<w:tr><w:tc><w:p><w:r><w:t>Kept row</w:t></w:r></w:p></w:tc></w:tr>' +
      `<w:tr><w:trPr><w:ins w:id="40" w:author="Ada Lovelace" ${DATE}/></w:trPr>` +
      '<w:tc><w:p><w:commentRangeStart w:id="6"/><w:r><w:t>Added row</w:t></w:r>' +
      '<w:commentRangeEnd w:id="6"/><w:r><w:commentReference w:id="6"/></w:r></w:p></w:tc></w:tr>' +
      '</w:tbl><w:p/></w:body></w:document>'
  ),
  'word/comments.xml': strToU8(
    `<w:comments xmlns:w="${W}" xmlns:w14="${W14}">` +
      comment('7', 'Ada Lovelace', 'B0000001', 'Plain note') +
      comment('5', 'Grace Hopper', 'B0000002', 'On insert') +
      comment('6', 'Grace Hopper', 'B0000003', 'On row') +
      '</w:comments>'
  ),
  'word/_rels/document.xml.rels': strToU8(
    `<Relationships xmlns="${REL}">` +
      `<Relationship Id="rIdC" Type="${COMMENTS_REL}" Target="comments.xml"/>` +
      '</Relationships>'
  ),
});

/** One plain paragraph, for a tracked drag of `Track me` to the end of the line. */
export const DRAG_SOURCE = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body>` +
      '<w:p><w:r><w:t>Suggest line: Track me to the end.</w:t></w:r></w:p>' +
      '</w:body></w:document>'
  ),
});

type Change = (run: () => void) => Promise<void>;

const q = (root: ParentNode, selector: string) => root.querySelector<HTMLElement>(selector);
const all = (root: ParentNode, selector: string) => [
  ...root.querySelectorAll<HTMLElement>(selector),
];

/** Type into a field the way a browser does, so controlled and plain inputs both see it. */
export function typeInto(input: HTMLInputElement, text: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function press(element: Element): void {
  element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
}

/** `commentMarkers: 'icon'` (default), then `'initials'`, both read live from the editor. */
export async function checkCommentMarkers(
  container: HTMLElement,
  editor: DocxEditorInstance,
  change: Change
): Promise<void> {
  await change(() => editor.exec({ type: 'toggleReviewPane' }));
  for (const marker of all(container, '[data-testid="review-marker"]')) {
    expect(marker.hasAttribute('data-marker')).toBe(false);
    expect(q(marker, '[data-testid="review-badge"]')).toBeNull();
  }
  await change(() => editor.setReviewPaneOptions({ commentMarkers: 'initials' }));
  const markers = all(container, '[data-testid="review-marker"][data-kind="comment"]');
  expect(markers).toHaveLength(2);
  const [open, closed] = markers as [HTMLElement, HTMLElement];
  expect(open.dataset.marker).toBe('initials');
  expect(q(open, '.docx-review__badge-initials')?.textContent).toBe('ADA');
  expect(q(open, '[data-testid="review-badge-count"]')?.textContent).toBe('1');
  expect(open.getAttribute('aria-label')).toContain('Replies: 1');
  expect(q(open, '[data-testid="review-badge"]')?.hasAttribute('data-resolved')).toBe(false);
  const resolved = q(closed, '[data-testid="review-badge"]');
  expect(resolved?.hasAttribute('data-resolved')).toBe(true);
  expect(q(resolved!, '.docx-review__badge-initials')).toBeNull();
  expect(q(resolved!, 'svg')).not.toBeNull();
  // Tracked changes keep their kind glyph.
  const insert = q(container, '[data-testid="review-marker"][data-kind="insert"]');
  expect(insert?.hasAttribute('data-marker')).toBe(false);
  expect(q(insert!, '[data-testid="review-badge"]')).toBeNull();

  await change(() => editor.setReviewPaneOptions({ commentMarkers: 'icon' }));
  for (const marker of all(container, '[data-testid="review-marker"]')) {
    expect(marker.hasAttribute('data-marker')).toBe(false);
    expect(q(marker, '[data-testid="review-badge"]')).toBeNull();
  }
  expect(editor.setReviewPaneOptions({ commentMarkers: 'bubble' as never })).toMatchObject({
    ok: false,
    code: 'invalidArgs',
  });
  await change(() => editor.exec({ type: 'toggleReviewPane' }));
}

function balloon(container: HTMLElement): HTMLElement | null {
  return q(container, '[data-testid="review-balloon"]');
}

/** `revisionsIn: 'balloons'`: comments in the rail, every tracked change in a page balloon. */
export async function checkChangeBalloons(
  container: HTMLElement,
  editor: DocxEditorInstance,
  change: Change
): Promise<void> {
  // The rail lists comments only, in cards and in markers.
  const cards = all(container, '[data-testid="review-card"]');
  expect(cards.length).toBeGreaterThan(0);
  expect(cards.every((card) => card.dataset.kind === 'comment')).toBe(true);
  await change(() => editor.exec({ type: 'toggleReviewPane' }));
  const markers = all(container, '[data-testid="review-marker"]');
  expect(markers.every((marker) => marker.dataset.kind === 'comment')).toBe(true);
  await change(() => editor.exec({ type: 'toggleReviewPane' }));

  // A departing dialog must not consume the next dialog's focus request.
  const paragraphs = editor.surface!.session.paragraphIds();
  const beginning = { paragraphId: paragraphs[0]!, offset: 0 };
  await change(() => editor.surface!.setSelection({ anchor: beginning, head: beginning }));
  for (const [direction, kind] of [
    ['next', 'insert'],
    ['next', 'replace'],
    ['previous', 'insert'],
  ] as const) {
    await change(() => editor.exec({ type: 'navigateReviewChange', direction }));
    expect(q(container, '[data-testid="review-balloon-card"]')?.dataset.kind).toBe(kind);
    expect(document.activeElement?.getAttribute('role')).toBe('dialog');
  }
  const escape = (init: KeyboardEventInit = {}) =>
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init });
  await change(() => document.activeElement?.dispatchEvent(escape()));
  expect(balloon(container) === null).toBe(true);
  expect(document.activeElement?.closest('.docx-paginated-surface')).not.toBeNull();

  // A caret move into the change opens nothing.
  const kept = { paragraphId: paragraphs[1]!, offset: 6 };
  await change(() => editor.surface!.setSelection({ anchor: kept, head: kept }));
  expect(balloon(container)).toBeNull();

  // A click on the insertion opens it at the change.
  await change(() => press(q(container, '[data-revision-kind="insert"][data-revision-id="1"]')!));
  let open = balloon(container)!;
  expect(open).not.toBeNull();
  expect(open.dataset.variant).toBe('change');
  expect(q(open, '[data-testid="review-author"]')?.textContent).toBe('Ada Lovelace');
  expect(q(open, '[data-testid="review-summary"]')?.textContent).toContain('added');
  expect(q(open, '[data-testid="review-summary"] ins')?.textContent).toBe('added');

  // Escape from outside this editor, or one that ends an IME composition, leaves it open.
  await change(() => document.body.dispatchEvent(escape()));
  expect(balloon(container)).not.toBeNull();
  const page = q(container, '.docx-paginated-surface')!;
  await change(() => page.dispatchEvent(escape({ isComposing: true })));
  expect(balloon(container)).not.toBeNull();
  // Escape in the page closes it.
  await change(() => page.dispatchEvent(escape()));
  expect(balloon(container)).toBeNull();

  // A reply posts into the change's thread and shows under it.
  await change(() => press(q(container, '[data-revision-kind="insert"][data-revision-id="1"]')!));
  open = balloon(container)!;
  const input = q(open, '[data-testid="review-reply-input"]') as HTMLInputElement;
  expect(q(open, '[data-testid="review-reply-cancel"]')).toBeNull();
  await change(() => typeInto(input, 'Looks right'));
  expect(q(balloon(container)!, '[data-testid="review-reply-cancel"]')).not.toBeNull();
  await change(() =>
    (
      q(balloon(container)!, '[data-testid="review-reply-input"]') as HTMLInputElement
    ).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  );
  const reply = editor
    .getReviewItems({ placement: false })
    .find((item) => item.kind === 'comment' && item.text === 'Looks right');
  expect(reply?.kind === 'comment' && reply.parentRevisionId).toBeTruthy();
  expect(q(balloon(container)!, '[data-testid="review-reply"]')?.textContent).toContain(
    'Looks right'
  );
  // The reply is the change's, so the rail does not list it.
  expect(
    all(container, '[data-testid="review-card"]').some((card) =>
      card.textContent?.includes('Looks right')
    )
  ).toBe(false);

  // The first Escape in the reply line clears a draft and keeps the balloon; the next one
  // closes it and hands focus back to the document, not to `<body>`.
  const line = () =>
    q(balloon(container)!, '[data-testid="review-reply-input"]') as HTMLInputElement;
  line().focus();
  await change(() => typeInto(line(), 'Second thought'));
  await change(() => line().dispatchEvent(escape()));
  expect(balloon(container)).not.toBeNull();
  expect(line().value).toBe('');
  line().focus();
  await change(() => line().dispatchEvent(escape()));
  expect(balloon(container)).toBeNull();
  expect(document.activeElement?.closest('.docx-paginated-surface')).not.toBeNull();
  await change(() => press(q(container, '[data-revision-kind="insert"][data-revision-id="1"]')!));

  // Accept resolves the insertion and closes the balloon.
  await change(() => q(balloon(container)!, '[data-testid="review-accept"]')!.click());
  expect(
    editor
      .getReviewItems({ placement: false })
      .some(
        (item) =>
          item.kind === 'revision' && item.revisionKind === 'insert' && item.text === 'added'
      )
  ).toBe(false);
  expect(balloon(container)).toBeNull();

  // Either half of a replacement opens one decision, worded as one.
  await change(() => press(q(container, '[data-revision-kind="delete"]')!));
  open = balloon(container)!;
  expect(q(open, '[data-testid="review-balloon-card"]')?.dataset.kind).toBe('replace');
  expect(q(open, '[data-testid="review-summary"]')?.textContent).toContain('Replaced');
  expect(q(open, '[data-testid="review-summary"] del')?.textContent).toBe('old');
  expect(q(open, '[data-testid="review-summary"] ins')?.textContent).toBe('new');

  // Next Change returns to the only remaining change. Keep the click-opened
  // balloon and its unsent reply when the keyboard takes over.
  await change(() => typeInto(line(), 'Unsent reply'));
  await change(() => editor.exec({ type: 'navigateReviewChange', direction: 'next' }));
  expect(line().value).toBe('Unsent reply');
  expect(document.activeElement?.getAttribute('role')).toBe('dialog');
  await change(() => typeInto(line(), ''));

  // A click elsewhere in the page closes it.
  await change(() => press(q(container, '.docx-paginated-surface')!));
  expect(balloon(container)).toBeNull();

  // Next Change opens the decision it lands on.
  await change(() => editor.exec({ type: 'navigateReviewChange', direction: 'next' }));
  open = balloon(container)!;
  expect(open).not.toBeNull();
  expect(q(open, '[data-testid="review-balloon-card"]')?.dataset.kind).toBe('replace');

  // Typing into the document closes it.
  await change(() =>
    q(container, '.docx-paginated-surface')!.dispatchEvent(
      new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: 'x' })
    )
  );
  expect(balloon(container)).toBeNull();

  // A host `setActive` opens it too; Reject resolves both halves in one decision. Real typing
  // moves the caret; the synthetic event above did not, so move it here.
  const start = { paragraphId: paragraphs[1]!, offset: 0 };
  await change(() => editor.surface!.setSelection({ anchor: start, head: start }));
  const pair = editor
    .getReviewItems({ placement: false, pairReplacements: true })
    .find((item) => item.kind === 'revision' && item.revisionKind === 'replace')!;
  await change(() => {
    editor.setActiveReviewItem(pair.key);
  });
  open = balloon(container)!;
  expect(open).not.toBeNull();
  await change(() => q(open, '[data-testid="review-reject"]')!.click());
  expect(
    editor.getReviewItems({ placement: false }).filter((item) => item.kind === 'revision')
  ).toHaveLength(0);
  expect(balloon(container)).toBeNull();
}

/** Viewing mode keeps the balloon readable and its decisions unavailable. */
export async function checkReadOnlyBalloon(
  container: HTMLElement,
  editor: DocxEditorInstance,
  change: Change
): Promise<void> {
  await change(() => editor.setEditingMode('viewing'));
  await change(() => press(q(container, '[data-revision-kind="insert"][data-revision-id="1"]')!));
  const open = balloon(container)!;
  expect(open).not.toBeNull();
  expect((q(open, '[data-testid="review-accept"]') as HTMLButtonElement).disabled).toBe(true);
  expect((q(open, '[data-testid="review-reject"]') as HTMLButtonElement).disabled).toBe(true);
}

/** A caret placed inside a tracked row opens nothing; an explicit activation still does. */
export async function checkStructuralCaret(
  container: HTMLElement,
  editor: DocxEditorInstance,
  change: Change
): Promise<void> {
  const cell = all(container, '[data-paragraph-id]').find((node) =>
    node.textContent?.includes('Added row')
  );
  expect(cell).toBeDefined();
  const inside = { paragraphId: cell!.dataset.paragraphId!, offset: 2 };
  await change(() => editor.surface!.setSelection({ anchor: inside, head: inside }));
  expect(balloon(container)).toBeNull();

  const row = editor
    .getReviewItems({ placement: false })
    .find((item) => item.kind === 'revision' && item.revisionKind === 'structural')!;
  expect(row).toBeDefined();
  await change(() => {
    editor.setActiveReviewItem(row.key, { announce: true });
  });
  expect(q(balloon(container)!, '[data-testid="review-balloon-card"]')?.dataset.kind).toBe(
    'structural'
  );
}

/**
 * `revisionsIn: 'balloons'` with one tracked row: Next Change lands on the same change each
 * time, and each landing opens the balloon again after the reader closed it.
 */
export async function checkRevealReopensBalloon(
  container: HTMLElement,
  editor: DocxEditorInstance,
  change: Change,
  beforeFrame: Change
): Promise<void> {
  const page = q(container, '.docx-paginated-surface')!;
  const escape = () =>
    page.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
  // The next painted frame must not steal focus after the reader presses Escape.
  await change(() => editor.focus());
  await beforeFrame(() => editor.exec({ type: 'navigateReviewChange', direction: 'next' }));
  expect(balloon(container) === null).toBe(true);
  await change(escape);
  expect(balloon(container) === null).toBe(true);
  expect(page.contains(document.activeElement)).toBe(true);
  await change(() => editor.exec({ type: 'navigateReviewChange', direction: 'next' }));
  expect(balloon(container)).not.toBeNull();
  // Keyboard access: the balloon takes the focus, so Tab reaches Accept and Reject, and a
  // live region reads out what opened.
  const dialog = q(balloon(container)!, '[role="dialog"]');
  expect(dialog).not.toBeNull();
  expect(document.activeElement).toBe(dialog);
  expect(q(container, '[data-testid="review-balloon-live"]')?.getAttribute('aria-live')).toBe(
    'polite'
  );
  expect(q(container, '[data-testid="review-balloon-live"]')?.textContent).toContain(
    'Ada Lovelace'
  );
  const key = editor.getActivatedReviewItemKey();
  await change(escape);
  expect(balloon(container)).toBeNull();
  await change(() => editor.exec({ type: 'navigateReviewChange', direction: 'next' }));
  expect(editor.getActivatedReviewItemKey()).toBe(key);
  expect(balloon(container)).not.toBeNull();

  const row = editor
    .getReviewItems({ placement: false })
    .find((item) => item.kind === 'revision' && item.revisionKind === 'structural')!;
  await change(escape);
  // A host call announces nothing by default, so the closed balloon stays closed.
  await change(() => {
    editor.setActiveReviewItem(row.key);
  });
  expect(balloon(container)).toBeNull();
  await change(() => {
    editor.setActiveReviewItem(row.key, { announce: true });
  });
  expect(balloon(container)).not.toBeNull();
}

/** `revisionsIn: 'pane'`: Next Change opens a closed pane at the card it lands on. */
export async function checkRevealOpensPane(
  container: HTMLElement,
  editor: DocxEditorInstance,
  change: Change
): Promise<void> {
  if (editor.isReviewPaneOpen()) await change(() => editor.exec({ type: 'toggleReviewPane' }));
  expect(editor.isReviewPaneOpen()).toBe(false);
  const insert = editor
    .getReviewItems({ placement: false })
    .find((item) => item.kind === 'revision' && item.revisionKind === 'insert')!;
  // A host activation announces nothing by default, so the pane stays closed.
  await change(() => {
    editor.setActiveReviewItem(insert.key);
  });
  expect(editor.isReviewPaneOpen()).toBe(false);
  // A caret move announces nothing either.
  const paragraphs = editor.surface!.session.paragraphIds();
  const plain = { paragraphId: paragraphs[0]!, offset: 1 };
  await change(() => editor.surface!.setSelection({ anchor: plain, head: plain }));
  expect(editor.isReviewPaneOpen()).toBe(false);
  await change(() => editor.exec({ type: 'navigateReviewChange', direction: 'next' }));
  expect(editor.isReviewPaneOpen()).toBe(true);
  const active = editor.getReviewItems({ placement: false }).find((item) => item.isActive)!;
  expect(active.kind).toBe('revision');
  const kind = active.kind === 'revision' ? active.revisionKind : '';
  expect(
    all(container, '[data-testid="review-card"]').some((card) => card.dataset.kind === kind)
  ).toBe(true);

  // With `opening: 'manual'`, neither Next Change nor an announced activation opens it.
  await change(() => editor.setReviewPaneOptions({ opening: 'manual' }));
  await change(() => editor.exec({ type: 'toggleReviewPane' }));
  expect(editor.isReviewPaneOpen()).toBe(false);
  await change(() => editor.exec({ type: 'navigateReviewChange', direction: 'next' }));
  expect(editor.isReviewPaneOpen()).toBe(false);
  await change(() => {
    editor.setActiveReviewItem(insert.key, { announce: true });
  });
  expect(editor.isReviewPaneOpen()).toBe(false);
  await change(() => editor.setReviewPaneOptions({ opening: 'auto' }));
}

/** A click on commented text opens a closed pane at its card; a caret move alone does not. */
export async function checkCommentClickOpensPane(
  container: HTMLElement,
  editor: DocxEditorInstance,
  change: Change
): Promise<void> {
  if (editor.isReviewPaneOpen()) await change(() => editor.exec({ type: 'toggleReviewPane' }));
  const page = q(container, '.docx-paginated-surface')!;
  const paragraphs = editor.surface!.session.paragraphIds();
  // The first paragraph is the open thread's text; the second carries no comment.
  const place = (index: number) => {
    const at = { paragraphId: paragraphs[index]!, offset: 2 };
    editor.surface!.setSelection({ anchor: at, head: at });
  };
  const click = () => page.dispatchEvent(new MouseEvent('click', { bubbles: true }));

  await change(() => place(0));
  expect(editor.isReviewPaneOpen()).toBe(false);
  // A handled link click must keep its own interaction without opening the review pane.
  await change(() => {
    const handled = new MouseEvent('click', { bubbles: true, cancelable: true });
    handled.preventDefault();
    page.dispatchEvent(handled);
  });
  expect(editor.isReviewPaneOpen()).toBe(false);
  // A nested editor must not activate the outer editor's selected comment.
  const nestedScroller = document.createElement('div');
  nestedScroller.className = 'docx-editor__scroll-container';
  const nestedPage = document.createElement('div');
  nestedPage.className = 'docx-paginated-surface';
  nestedScroller.append(nestedPage);
  page.append(nestedScroller);
  try {
    await change(() => nestedPage.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(editor.isReviewPaneOpen()).toBe(false);
  } finally {
    nestedScroller.remove();
  }
  // A click that ends a drag selection must not move the document by opening the pane.
  await change(() => {
    editor.surface!.setSelection({
      anchor: { paragraphId: paragraphs[0]!, offset: 1 },
      head: { paragraphId: paragraphs[0]!, offset: 3 },
    });
    click();
  });
  expect(editor.isReviewPaneOpen()).toBe(false);
  await change(() => {
    place(1);
    click();
  });
  expect(editor.isReviewPaneOpen()).toBe(false);
  await change(() => {
    place(0);
    click();
  });
  expect(editor.isReviewPaneOpen()).toBe(true);
  const active = editor.getReviewItems({ placement: false }).find((item) => item.isActive);
  expect(active?.kind).toBe('comment');

  // A reader's own click, like a click on a marker, opens the pane under `opening: 'manual'`.
  await change(() => editor.setReviewPaneOptions({ opening: 'manual' }));
  await change(() => editor.exec({ type: 'toggleReviewPane' }));
  expect(editor.isReviewPaneOpen()).toBe(false);
  await change(click);
  expect(editor.isReviewPaneOpen()).toBe(true);
  await change(() => editor.setReviewPaneOptions({ opening: 'auto' }));
}

/**
 * `revisionsIn: 'balloons'`: an open balloon follows its change when a zoom change or an
 * edit repaints the page, and stays inside the visible width of the scroll container.
 * Geometry is stated here, because the test DOM does not lay anything out.
 */
export async function checkBalloonFollowsLayout(
  container: HTMLElement,
  editor: DocxEditorInstance,
  change: Change
): Promise<void> {
  const geometry = { siteLeft: 100, scrollerWidth: 1200 };
  const original = HTMLElement.prototype.getBoundingClientRect;
  const box = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.dataset.revisionId === '1') return box(geometry.siteLeft, 40, 40, 16);
    if (this.classList.contains('docx-editor__scroll-container')) {
      return box(0, 0, geometry.scrollerWidth, 600);
    }
    return original.call(this);
  };
  const settle = async (run: () => void): Promise<void> => {
    await change(run);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await change(() => {});
  };
  const left = () => Number.parseFloat(balloon(container)!.style.left);
  const width = () => Number.parseFloat(balloon(container)!.style.width);
  try {
    await settle(() => press(q(container, '[data-revision-kind="insert"][data-revision-id="1"]')!));
    expect(balloon(container)).not.toBeNull();
    expect(left()).toBe(100);
    expect(width()).toBe(300);

    // A zoom change repaints the page at a new scale.
    geometry.siteLeft = 160;
    await settle(() => editor.setZoom(1.25));
    expect(left()).toBe(160);

    // An edit before the change moves it along the line.
    geometry.siteLeft = 220;
    const paragraphId = editor.surface!.session.paragraphIds()[1]!;
    await settle(() => {
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: 1 },
        head: { paragraphId, offset: 1 },
      });
      editor.surface!.type('Z');
    });
    expect(balloon(container)).not.toBeNull();
    expect(left()).toBe(220);

    // A narrow viewport narrows the balloon and keeps it inside the visible width.
    geometry.scrollerWidth = 260;
    geometry.siteLeft = 200;
    await settle(() => editor.setZoom(1));
    expect(width()).toBe(244);
    expect(left()).toBe(8);
  } finally {
    HTMLElement.prototype.getBoundingClientRect = original;
  }
}

/**
 * `revisionsIn: 'balloons'` on `REPLY_SOURCE`: the plain comment is the only card, and each
 * reply to a change shows once, in its change's balloon. The rail may hide structural changes
 * (`structural={false}`); the reply to the tracked row still shows once.
 */
export async function checkReplyCards(
  container: HTMLElement,
  editor: DocxEditorInstance,
  change: Change
): Promise<void> {
  const items = editor.getReviewItems({ placement: false });
  for (const text of ['On insert', 'On row']) {
    const reply = items.find((item) => item.kind === 'comment' && item.text === text);
    expect(reply?.kind === 'comment' && reply.parentRevisionId).toBeTruthy();
  }
  // The plain comment opens the pane on load.
  expect(editor.isReviewPaneOpen()).toBe(true);
  const cardTexts = () =>
    all(container, '[data-testid="review-card"]').map((card) => card.textContent ?? '');
  expect(cardTexts().filter((text) => text.includes('Plain note'))).toHaveLength(1);
  expect(cardTexts().some((text) => text.includes('On insert'))).toBe(false);
  expect(cardTexts().some((text) => text.includes('On row'))).toBe(false);

  // Each change's balloon draws its reply, and nothing else draws it.
  const shown = (text: string) =>
    [
      ...all(container, '[data-testid="review-card"]'),
      ...all(container, '[data-testid="review-reply"]'),
    ].filter((node) => node.textContent?.includes(text)).length;
  for (const [text, site] of [
    ['On insert', '[data-revision-kind="insert"][data-revision-id="1"]'],
    ['On row', '.docx-table-row--revision'],
  ] as const) {
    await change(() => press(q(container, site)!));
    const open = balloon(container);
    expect(open).not.toBeNull();
    expect(
      all(open!, '[data-testid="review-reply"]').filter((node) => node.textContent?.includes(text))
    ).toHaveLength(1);
    expect(shown(text)).toBe(1);
  }
}

/**
 * With `revisionsIn: 'balloons'`, the open pane lists no tracked change. After a tracked drag
 * (`w:del` and `w:ins`, ECMA-376 Part 1 §17.13.5.14 and §17.13.5.18), its empty text says
 * where the changes are, not that the document has none. Mount `DRAG_SOURCE` with balloons.
 */
export async function checkEmptyPaneNamesBalloons(
  container: HTMLElement,
  editor: DocxEditorInstance,
  change: Change
): Promise<void> {
  const empty = () => q(container, '[data-testid="review-empty"]')?.textContent ?? null;
  const cards = () =>
    all(container, '[data-testid="review-card"]').map((card) => card.dataset.kind);
  if (!editor.isReviewPaneOpen()) await change(() => editor.exec({ type: 'toggleReviewPane' }));
  expect(editor.isReviewPaneOpen()).toBe(true);
  expect(empty()).toBe('No changes or comments');

  // The drop entry point that a pointer release calls, in suggesting mode.
  await change(() => {
    editor.setEditingMode('suggesting');
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 14 },
      head: { paragraphId, offset: 22 },
    });
    const order = () => surface.session.paragraphIdsIn(surface.storyScope());
    const host = { surface, paragraphOrder: order, copy: () => surface.copyFlavours() };
    expect(moveSelectedText(host, { paragraphId, offset: 34 }, false).ok).toBe(true);
  });
  const kinds = editor
    .getReviewItems({ placement: false })
    .map((item) => (item.kind === 'revision' ? item.revisionKind : item.kind));
  expect(kinds).toEqual(['delete', 'insert']);
  expect(cards()).toEqual([]);
  expect(empty()).toBe('No items appear in this pane. Visible tracked changes open in balloons.');

  // The pane setting lists the same changes as cards.
  await change(() => editor.setReviewPaneOptions({ revisionsIn: 'pane' }));
  expect(cards()).toEqual(['delete', 'insert']);
  expect(empty()).toBeNull();
  // The setting change closes a pane that lists no card; the reader opens it again.
  await change(() => editor.setReviewPaneOptions({ revisionsIn: 'balloons' }));
  if (!editor.isReviewPaneOpen()) await change(() => editor.exec({ type: 'toggleReviewPane' }));
  expect(empty()).toBe('No items appear in this pane. Visible tracked changes open in balloons.');

  await change(() => editor.exec({ type: 'rejectAllRevisions' }));
  expect(editor.surface!.session.bodyText()).toBe('Suggest line: Track me to the end.');
  expect(empty()).toBe('No changes or comments');
}
