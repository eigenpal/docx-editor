// The open note closes when a change this surface did not make removes the note or its
// reference (footnoteReference, CT_FtnEdnRef; ECMA-376 Part 1, 17.11.14). The caret returns to
// the body where the reference was, and undoing the removal leaves the caret in the body.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import type { TreeDocOp } from '@docx-editor.dev/core/store';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

/** "Alpha" with footnote 1, then "Beta" with footnote 2 at offset 4, then "Gamma"; footnote 3 has no reference. */
function noteDoc(): Uint8Array {
  const cite = (id: number, text: string) =>
    `<w:p><w:r><w:t>${text}</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr>` +
    `<w:footnoteReference w:id="${id}"/></w:r><w:r><w:t> end</w:t></w:r></w:p>`;
  const note = (id: number, text: string) =>
    `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/><w:t>${text}</w:t></w:r></w:p></w:footnote>`;
  const footnotes =
    `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
    note(1, 'One') +
    note(2, 'Two') +
    // A note no body reference points at, which the API can still open.
    note(3, 'Three');
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdFn" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${cite(1, 'Alpha')}${cite(2, 'Beta')}` +
        '<w:p><w:r><w:t>Gamma</w:t></w:r></w:p><w:sectPr/></w:body></w:document>'
    ),
    'word/footnotes.xml': strToU8(`<w:footnotes xmlns:w="${W}">${footnotes}</w:footnotes>`),
  });
}

const mounted: PaginatedSurface[] = [];
afterEach(() => {
  for (const surface of mounted.splice(0)) surface.destroy();
  document.body.replaceChildren();
});

function mount(): PaginatedSurface {
  const container = document.createElement('div');
  document.body.append(container);
  const result = mountPaginatedSurface(container, noteDoc(), { scale: 1 });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  mounted.push(result.surface);
  return result.surface;
}

/** The check runs in a task after the commit. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

function openSecondNote(surface: PaginatedSurface): string {
  const beta = surface.session.paragraphIds()[1]!;
  // The body caret before the note opens is elsewhere, so the return place is the reference.
  const alpha = surface.session.paragraphIds()[0]!;
  surface.setSelection({
    anchor: { paragraphId: alpha, offset: 0 },
    head: { paragraphId: alpha, offset: 0 },
  });
  expect(surface.enterNote('footnote:2')).toBe(true);
  expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:2' });
  return beta;
}

const apply = (surface: PaginatedSurface, ops: readonly TreeDocOp[]) => {
  const result = surface.session.applyTreeOps(ops);
  expect(result.rejected).toBeFalsy();
};

test('removing the open note returns the caret to where its reference was', async () => {
  const surface = mount();
  const beta = openSecondNote(surface);
  apply(surface, [{ op: 'deleteNote', noteKind: 'footnote', noteId: 2 } as TreeDocOp]);
  await settle();
  expect(surface.activeScope()).toEqual({ kind: 'body' });
  expect(surface.state().selection).toEqual({
    anchor: { paragraphId: beta, offset: 4 },
    head: { paragraphId: beta, offset: 4 },
  });

  // Undoing the removal brings the note back, and the caret stays in the body.
  surface.undo();
  await settle();
  expect(surface.session.storyText({ kind: 'notesPart', noteKind: 'footnote' })).toContain('Two');
  expect(surface.activeScope()).toEqual({ kind: 'body' });
  expect(surface.state().selection.head.paragraphId).toBe(beta);
});

test('removing only the reference closes the open note', async () => {
  const surface = mount();
  const beta = openSecondNote(surface);
  // The text before the reference changes in the same transaction, so the place is mapped.
  apply(surface, [
    { op: 'deleteText', paragraphId: beta, start: 4, end: 5 } as TreeDocOp,
    { op: 'deleteText', paragraphId: beta, start: 0, end: 1 } as TreeDocOp,
  ]);
  await settle();
  expect(surface.activeScope()).toEqual({ kind: 'body' });
  expect(surface.state().selection.head).toEqual({ paragraphId: beta, offset: 3 });
});

test('a change that keeps the note and its reference leaves the note open', async () => {
  const surface = mount();
  const beta = openSecondNote(surface);
  apply(surface, [{ op: 'deleteText', paragraphId: beta, start: 0, end: 1 } as TreeDocOp]);
  await settle();
  expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:2' });
  // Removing the other note leaves this one open too.
  apply(surface, [{ op: 'deleteNote', noteKind: 'footnote', noteId: 1 } as TreeDocOp]);
  await settle();
  expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:2' });
});

test('a keystroke before the open note closes writes nothing and does not throw', async () => {
  const surface = mount();
  const beta = openSecondNote(surface);
  apply(surface, [{ op: 'deleteNote', noteKind: 'footnote', noteId: 2 } as TreeDocOp]);
  const afterDelete = surface.session.packageRevision();
  // The same task as the commit, before the close runs: the editor still names the note.
  expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:2' });
  expect(() => surface.type('x')).not.toThrow();
  expect(() => surface.deleteBackward()).not.toThrow();
  await settle();
  expect(surface.session.packageRevision()).toBe(afterDelete);
  expect(surface.session.bodyText()).not.toContain('x');
  expect(surface.session.storyText({ kind: 'notesPart', noteKind: 'footnote' })).not.toContain('x');
  expect(surface.activeScope()).toEqual({ kind: 'body' });
  expect(surface.state().selection.head.paragraphId).toBe(beta);
});

test('the open note closes before the next task', async () => {
  const surface = mount();
  openSecondNote(surface);
  apply(surface, [{ op: 'deleteNote', noteKind: 'footnote', noteId: 2 } as TreeDocOp]);
  // A microtask runs before any input event task that the browser queues.
  await Promise.resolve();
  expect(surface.activeScope()).toEqual({ kind: 'body' });
});

test('a removed reference paragraph and body caret paragraph: the caret goes to the next paragraph', async () => {
  const surface = mount();
  const [alpha, beta, gamma] = surface.session.paragraphIds();
  openSecondNote(surface);
  // The body caret saved when the note opened was in "Alpha".
  apply(surface, [
    { op: 'deleteBlock', blockId: alpha! } as TreeDocOp,
    { op: 'deleteBlock', blockId: beta! } as TreeDocOp,
  ]);
  await settle();
  expect(surface.activeScope()).toEqual({ kind: 'body' });
  expect(surface.state().selection.head).toEqual({ paragraphId: gamma!, offset: 0 });
});

test('with no next paragraph left, the caret goes to the end of the previous one', async () => {
  const surface = mount();
  const [alpha, beta, gamma] = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: gamma!, offset: 2 },
    head: { paragraphId: gamma!, offset: 2 },
  });
  expect(surface.enterNote('footnote:2')).toBe(true);
  apply(surface, [
    { op: 'deleteBlock', blockId: gamma! } as TreeDocOp,
    { op: 'deleteBlock', blockId: beta! } as TreeDocOp,
  ]);
  await settle();
  expect(surface.activeScope()).toEqual({ kind: 'body' });
  // The end of "Alpha", the reference atom, and "end".
  expect(surface.state().selection.head).toEqual({ paragraphId: alpha!, offset: 9 });
});

test('a note that never had a reference stays open while it is edited', async () => {
  const surface = mount();
  expect(surface.enterNote('footnote:3')).toBe(true);
  surface.type('a');
  surface.type('b');
  await settle();
  surface.type('c');
  await settle();
  expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:3' });
  expect(surface.session.storyText({ kind: 'notesPart', noteKind: 'footnote' })).toContain('abc');
  expect(surface.session.bodyText()).not.toContain('abc');

  // Removing the note itself still closes it.
  apply(surface, [{ op: 'deleteNote', noteKind: 'footnote', noteId: 3 } as TreeDocOp]);
  await settle();
  expect(surface.activeScope()).toEqual({ kind: 'body' });
});

test('opening another note moves the removal check to that note', async () => {
  const surface = mount();
  const beta = openSecondNote(surface);
  expect(surface.enterNote('footnote:1')).toBe(true);
  apply(surface, [{ op: 'deleteNote', noteKind: 'footnote', noteId: 1 } as TreeDocOp]);
  await settle();
  expect(surface.activeScope()).toEqual({ kind: 'body' });
  expect(surface.state().selection.head.paragraphId).not.toBe(beta);
});

test('a caret moved into another note follows that note for the removal check', async () => {
  const surface = mount();
  const [alpha, beta, gamma] = surface.session.paragraphIds() as [string, string, string];
  surface.setSelection({
    anchor: { paragraphId: gamma, offset: 2 },
    head: { paragraphId: gamma, offset: 2 },
  });
  expect(surface.enterNote('footnote:1')).toBe(true);
  // Notes of one kind are one story: moving the caret into footnote 2 makes it the open note.
  const notePids = surface.session.paragraphIdsIn({ kind: 'notesPart', noteKind: 'footnote' });
  const second = notePids.find((id) => {
    surface.setSelection({
      anchor: { paragraphId: id, offset: 1 },
      head: { paragraphId: id, offset: 1 },
    });
    const scope = surface.activeScope();
    return scope.kind === 'note' && scope.id === 'footnote:2';
  });
  expect(second).toBeDefined();

  apply(surface, [{ op: 'deleteNote', noteKind: 'footnote', noteId: 2 } as TreeDocOp]);
  await settle();
  expect(surface.activeScope()).toEqual({ kind: 'body' });
  // Back where footnote 2's reference was, not footnote 1's.
  expect(surface.state().selection.head).toEqual({ paragraphId: beta, offset: 4 });
  expect(surface.state().selection.head.paragraphId).not.toBe(alpha);
});
