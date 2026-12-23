// A page or a layout that an application keeps must not keep a closed editor.
//
// Two records reach a footer story (w:ftr, CT_HdrFtr, ECMA-376 Part 1, 17.10.3) after the editor
// closes. The story must not reach the document session from there:
// - A published footer with NUMPAGES (17.16.5.42) keeps its projector under the footer record.
// - A layout from a pass that changed no line keeps the resolver of note overflow sheets.
// The footer part stays with the footer record. That is expected.
//
// A header or footer with a drawing still keeps the session, through the document's drawing
// context. So does every header and footer of a document with picture bullets (w:numPicBullet,
// 17.9.20). These tests do not cover those documents.

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { strippedStoryProjections } from '../../layout/published-story-projections.ts';
import type { HeaderFooterStoryRecord } from '../../layout/semantic-records.ts';
import { createDocxEditor } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const para = (content: string) => `<w:p>${content}</w:p>`;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (name: string) => `<w:fldSimple w:instr=" ${name} ">${run('1')}</w:fldSimple>`;
const NUMPAGES = field('NUMPAGES');

/** A document with one header or footer part, related to it as rId1. */
const pack = (kind: 'header' | 'footer', story: string, body: string) =>
  zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${TYPE}.document.main+xml"/>` +
        `<Override PartName="/word/${kind}1.xml" ContentType="${TYPE}.${kind}+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/${kind}" Target="${kind}1.xml"/></Relationships>`
    ),
    [`word/${kind}1.xml`]: strToU8(
      kind === 'header'
        ? `<w:hdr xmlns:w="${W}">${para(story)}</w:hdr>`
        : `<w:ftr xmlns:w="${W}">${para(story)}</w:ftr>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
    ),
  });

const docx = (footer: string) =>
  pack(
    'footer',
    footer,
    para(run('First')) +
      para(run('Second')) +
      '<w:sectPr><w:footerReference w:type="default" r:id="rId1"/></w:sectPr>'
  );

type Surface = NonNullable<ReturnType<typeof createDocxEditor>['surface']>;
const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** Opens an editor, closes it, and returns only the kept value and weak references. */
async function openAndClose<T>(footer: string, keep: (surface: Surface) => T) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ document: docx(footer) });
  editor.attach(container);
  await turn();
  const surface = editor.surface!;
  const kept = keep(surface);
  const session = new WeakRef<object>(surface.session.part());
  editor.destroy();
  container.remove();
  return { kept, before: JSON.stringify(kept), session, canary: new WeakRef<object>({}) };
}

const TRIES = 3;
/**
 * The collector scans the stack for anything that looks like a pointer. A stale stack slot can
 * keep one closed session, so one may stay. A kept page that reaches its session keeps all three.
 */
const ENOUGH = TRIES - 1;
async function released<T>(footer: string, keep: (surface: Surface) => T) {
  const closed: Awaited<ReturnType<typeof openAndClose<T>>>[] = [];
  for (let at = 0; at < TRIES; at += 1) closed.push(await openAndClose(footer, keep));
  for (let round = 0; round < 4; round += 1) {
    await turn();
    Bun.gc(true);
  }
  for (const { kept, before } of closed) expect(JSON.stringify(kept)).toBe(before);
  const gone = (name: 'session' | 'canary') =>
    closed.filter((one) => one[name].deref() === undefined).length;
  expect(gone('canary')).toBe(TRIES);
  return gone('session');
}

test('nothing kept releases the body', async () => {
  expect(await released(NUMPAGES, () => null)).toBeGreaterThanOrEqual(ENOUGH);
});

test('a kept page with NUMPAGES in its footer releases the body', async () => {
  const gone = await released(NUMPAGES, (surface) => surface.layout().pages[0]!);
  expect(gone).toBeGreaterThanOrEqual(ENOUGH);
});

test('a kept layout from before an edit releases the body', async () => {
  const gone = await released(NUMPAGES, (surface) => {
    const earlier = surface.layout();
    surface.type('Added words '.repeat(60));
    expect(surface.layout()).not.toBe(earlier);
    return earlier;
  });
  expect(gone).toBeGreaterThanOrEqual(ENOUGH);
});

test('a kept footer still projects another page after the editor closed', async () => {
  const { kept } = await openAndClose(NUMPAGES, (surface) => surface.layout().pages[0]!.footer!);
  Bun.gc(true);
  const retained = strippedStoryProjections.get(kept)!;
  const late = retained.projector({ pageNumber: 1, pageCount: 1234, sheetNumber: 1 });
  expect(JSON.stringify(kept.fragments)).not.toContain('1234');
  expect(JSON.stringify(late.fragments)).toContain('1234');
  expect(late.box).toEqual(kept.box);
});

test('a kept layout from a pass that changed no line releases the body', async () => {
  const gone = await released(run('Fixed'), (surface) => {
    const earlier = surface.layout();
    const body = surface.session.part().root.children[0] as unknown as {
      readonly children: readonly { readonly id: string }[];
    };
    const paragraphId = body.children[0]!.id;
    // An insertion and its undo before one layout read.
    surface.session.applyTreeOps([{ op: 'insertText', paragraphId, offset: 0, text: 'x' }]);
    surface.session.undo();
    const layout = surface.layout();
    expect(layout).not.toBe(earlier);
    expect(surface.layoutSession().stats.placed).toBe(0);
    return layout;
  });
  expect(gone).toBeGreaterThanOrEqual(ENOUGH);
});

const textOf = (story: HeaderFooterStoryRecord) =>
  story.fragments
    .flatMap((fragment) => (fragment.kind === 'paragraph' ? fragment.lines : []))
    .flatMap((line) => line.spans.map((span) => span.text))
    .join('');

// A section without a w:headerReference (CT_HdrFtrRef, 17.10.5) uses the header of the section
// before it. Unlink gives section 2 its own copy of the header part. Link removes that part again.
// The header holds text, PAGE (17.16.5.44) and NUMPAGES, and no drawing.
for (const state of ['open', 'closed'] as const) {
  test(`a kept page still projects after its header part is removed, editor ${state}`, async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      document: pack(
        'header',
        run('Shared ') + field('PAGE') + run(' of ') + NUMPAGES,
        '<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr></w:pPr>' +
          `${run('First')}</w:p>${para(run('Second'))}<w:sectPr/>`
      ),
    });
    editor.attach(container);
    await turn();
    const surface = editor.surface!;
    const shown = () => surface.layout().pages.map((page) => textOf(page.header!));
    const hasCopy = () => surface.session.currentPackage().parts.has('/word/header2.xml');
    expect(shown()).toEqual(['Shared 1 of 2', 'Shared 2 of 2']);

    editor.exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 1 });
    expect(editor.exec({ type: 'unlinkHeaderFooterFromPrevious' }).ok).toBe(true);
    const { paragraphId } = surface.state().selection.head;
    const start = { paragraphId, offset: 0 };
    surface.setSelection({ anchor: start, head: start });
    surface.type('Own ');
    expect(shown()).toEqual(['Shared 1 of 2', 'Own Shared 2 of 2']);
    expect(hasCopy()).toBe(true);
    const kept = surface.layout().pages[1]!.header!;

    expect(editor.exec({ type: 'linkHeaderFooterToPrevious' }).ok).toBe(true);
    expect(shown()).toEqual(['Shared 1 of 2', 'Shared 2 of 2']);
    expect(hasCopy()).toBe(false);
    if (state === 'closed') editor.destroy();

    const { projector } = strippedStoryProjections.get(kept)!;
    const late = projector({ pageNumber: 48, pageCount: 1234, sheetNumber: 48 });
    expect(textOf(late)).toBe('Own Shared 48 of 1234');
    expect(textOf(kept)).toBe('Own Shared 2 of 2');
    if (state === 'open') editor.destroy();
    container.remove();
  });
}
