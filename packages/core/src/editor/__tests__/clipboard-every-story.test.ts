// A rich copy and paste works in every story, and takes everything the page shows: comments,
// embedded objects, and pictures too large for the system clipboard.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import {
  NS,
  OLE,
  PNG,
  docBytes,
  para,
  text,
  type Doc,
} from '../../store/__tests__/clipboard-round-trip-fixture.ts';
import { forgetOwnCopies } from '../../store/store/clipboard-own-fragment.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { stubReviewModule } from './review-test-module.ts';
import { PROBE, storyParityDocx } from './story-parity-fixture.ts';
import { STORY_KINDS } from './story-parity-contract.ts';
import {
  openStory,
  PART_OF_STORY,
  savedParts,
  scopeOf,
  selectAcross,
  type OpenStory,
} from './story-parity-harness.ts';

const open: { destroy(): void }[] = [];
afterEach(() => {
  for (const editor of open.splice(0)) editor.destroy();
  forgetOwnCopies();
});

function story(kind: (typeof STORY_KINDS)[number]): OpenStory {
  const opened = openStory(kind, storyParityDocx());
  open.push(opened);
  return opened;
}

describe('a rich copy in one story pastes in another', () => {
  for (const from of STORY_KINDS)
    for (const to of STORY_KINDS)
      test(`${from} → ${to}`, async () => {
        const source = story(from);
        // Alpha is bold and centered, and Gamma is a list item.
        selectAcross(source, PROBE.formatted, PROBE.numbered, 5);
        const { text: plain, html, reason } = source.surface.copyFlavours();
        expect(reason).toBeUndefined();
        expect(html).toContain('data-docx-fragment');

        const target = story(to);
        const scope = scopeOf(to);
        const count = target.surface.session.paragraphIdsIn(scope).length;
        const before = await savedParts(target);
        const paragraphId = target.paragraphIds[PROBE.plain]!;
        const at = { paragraphId, offset: 4 };
        target.surface.setSelection({ anchor: at, head: at });
        expect(target.surface.pasteRich(plain, html!)).toBe(true);
        expect(target.surface.session.paragraphIdsIn(scope).length).toBeGreaterThan(count);

        const after = await savedParts(target);
        const xml = after.get(PART_OF_STORY[to])!;
        expect(xml.match(/<w:b\/>/g)).toHaveLength(2);
        expect(xml.match(/<w:numPr>/g)).toHaveLength(3);
        // The other stories keep their text.
        for (const [kind, name] of Object.entries(PART_OF_STORY))
          if (kind !== to) expect(after.get(name)).toBe(before.get(name)!);

        target.editor.exec({ type: 'undo' });
        expect(target.surface.session.paragraphIdsIn(scope)).toHaveLength(count);
      });
});

for (const kind of ['footnote', 'endnote'] as const)
  test(`${kind} text survives beside its number`, async () => {
    const parts = unzipSync(storyParityDocx());
    const name = `word/${kind}s.xml`;
    parts[name] = strToU8(
      strFromU8(parts[name]!).replace(
        `<w:${kind} w:id="1">`,
        `<w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/><w:t>Printed</w:t></w:r></w:p>`
      )
    );
    const source = openStory(kind, zipSync(parts));
    open.push(source);
    const ids = source.surface.session.paragraphIdsIn(scopeOf(kind));
    source.surface.setSelection({
      anchor: { paragraphId: ids[ids.indexOf(source.paragraphIds[0]!) - 1]!, offset: 0 },
      head: { paragraphId: source.paragraphIds[1]!, offset: 4 },
    });
    const copy = source.surface.copyFlavours();
    const target = mount(docBytes({ body: para('') }));
    expect(target.surface!.pasteRich(copy.text, copy.html)).toBe(true);
    const xml = strFromU8(unzipSync(new Uint8Array(await target.save()))['word/document.xml']!);
    expect(xml).toContain('Printed');
    expect(xml).not.toContain(`<w:${kind}Ref/`);
  });

const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const FULL: Doc = {
  body:
    para(
      '<w:commentRangeStart w:id="4"/>' +
        text('Remark') +
        '<w:commentRangeEnd w:id="4"/><w:r><w:commentReference w:id="4"/></w:r>'
    ) +
    para(
      '<w:r><w:object><v:shape id="_x0000_i1025" type="#_x0000_t75" style="width:100pt;height:28pt" o:ole="">' +
        '<v:imagedata r:id="rPng"/></v:shape><o:OLEObject Type="Embed" ProgID="Package" ' +
        'ShapeID="_x0000_i1025" DrawAspect="Content" ObjectID="_1" r:id="rOle"/></w:object></w:r>'
    ),
  rels: [
    ['rPng', 'image', 'media/image1.png'],
    ['rOle', 'oleObject', 'embeddings/ole.bin'],
    ['rC', 'comments', 'comments.xml'],
  ],
  files: {
    'word/media/image1.png': PNG,
    'word/embeddings/ole.bin': OLE,
    'word/comments.xml':
      `<w:comments ${NS}><w:comment w:id="4" w:author="Ada">${para(text('Why?'))}` +
      '</w:comment></w:comments>',
  },
  types: {
    '/word/comments.xml': `${WML}.comments+xml`,
    '/word/embeddings/ole.bin': 'application/vnd.openxmlformats-officedocument.oleObject',
  },
};

function mount(document_: Uint8Array): DocxEditorInstance {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: document_,
    author: 'Reviewer',
    modules: [stubReviewModule()],
  });
  open.push(editor);
  return editor;
}

/** What the body of the saved file refers to: comment ids, object data, and pictures. */
async function contents(editor: DocxEditorInstance) {
  const parts = await savedParts({ surface: editor.surface! } as OpenStory);
  const body = parts.get('word/document.xml')!;
  return {
    comments: body.match(/<w:commentReference /g)?.length ?? 0,
    remarks: parts.get('word/comments.xml')?.match(/Why\?/g)?.length ?? 0,
    objects: body.match(/<o:OLEObject /g)?.length ?? 0,
    previews: body.match(/<v:imagedata /g)?.length ?? 0,
  };
}
const WHOLE = { comments: 1, remarks: 1, objects: 1, previews: 1 };

describe('Select All with a comment and an embedded object', () => {
  const selectAll = (editor: DocxEditorInstance) =>
    expect(editor.exec({ type: 'selectAll' }).ok).toBe(true);

  test('cut and paste brings both back, and undo steps through it', async () => {
    const editor = mount(docBytes(FULL));
    selectAll(editor);
    const { text: plain, html, reason } = editor.surface!.copyFlavours();
    expect(reason).toBeUndefined();
    editor.surface!.deleteBackward();
    expect(await contents(editor)).toMatchObject({ comments: 0, objects: 0, previews: 0 });
    expect(editor.surface!.pasteRich(plain, html!)).toBe(true);
    expect(await contents(editor)).toEqual(WHOLE);
    editor.exec({ type: 'undo' });
    expect(await contents(editor)).toMatchObject({ comments: 0, objects: 0 });
    editor.exec({ type: 'undo' });
    expect(await contents(editor)).toEqual(WHOLE);
  });

  test('a paste from another page keeps the comment and the picture of the object', async () => {
    const editor = mount(docBytes(FULL));
    selectAll(editor);
    const { text: plain, html } = editor.surface!.copyFlavours();
    forgetOwnCopies();
    const target = mount(docBytes({ body: para('') }));
    expect(target.surface!.pasteRich(plain, html!)).toBe(true);
    expect(await contents(target)).toEqual({ ...WHOLE, objects: 0 });
  });

  test('a picture over the clipboard budget comes back in the same page', async () => {
    const large = new Uint8Array(13 * 1024 * 1024);
    // Noise does not compress, so the fragment passes the budget.
    for (let at = 0, seed = 1; at < large.length; at += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      large[at] = seed >> 16;
    }
    large.set(PNG);
    const editor = mount(
      docBytes({ ...FULL, files: { ...FULL.files, 'word/media/image1.png': large } })
    );
    selectAll(editor);
    const { text: plain, html, reason } = editor.surface!.copyFlavours();
    expect(reason).toBeUndefined();
    expect(html!.length).toBeLessThan(large.length);
    const target = mount(docBytes({ body: para('') }));
    expect(target.surface!.pasteRich(plain, html!)).toBe(true);
    expect(await contents(target)).toEqual(WHOLE);
    const kept = [...target.surface!.session.currentPackage().partBytes.values()];
    expect(kept.some((bytes) => bytes.length === large.length)).toBe(true);
  });

  test('a suggested paste keeps both until it is rejected', async () => {
    const editor = mount(docBytes(FULL));
    selectAll(editor);
    const { text: plain, html } = editor.surface!.copyFlavours();
    const target = mount(docBytes({ body: para('') }));
    expect(target.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    expect(target.surface!.pasteRich(plain, html!)).toBe(true);
    expect(await contents(target)).toEqual(WHOLE);
    expect(target.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
    expect(await contents(target)).toMatchObject({ comments: 0, objects: 0, previews: 0 });
  });
});
