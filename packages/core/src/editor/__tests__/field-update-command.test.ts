// The `updateFields` command writes the computed value into stale REF (ECMA-376 Part 1,
// §17.16.5.51) and PAGEREF (§17.16.5.45) results as one undo step. A document that asks for an
// update on open (`w:updateFields`, §17.15.1.90, or `w:dirty`, §17.16.18) reports the request in
// `snapshot().fieldUpdate` and is never updated without the command.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const SETTINGS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';

const FOOTNOTES_REL =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes';

/** A package with one footnote story, whose note 1 holds `note` paragraphs. */
function docxWithNote(body: string, note: string): Uint8Array {
  const files = unzipSync(docx(body));
  files['[Content_Types].xml'] = strToU8(
    strFromU8(files['[Content_Types].xml']!).replace(
      '</Types>',
      '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>'
    )
  );
  files['word/_rels/document.xml.rels'] = strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId3" Type="${FOOTNOTES_REL}" Target="footnotes.xml"/></Relationships>`
  );
  files['word/footnotes.xml'] = strToU8(
    `<w:footnotes xmlns:w="${W}"><w:footnote w:id="1">${note}</w:footnote></w:footnotes>`
  );
  return zipSync(files);
}

function docx(body: string, settings?: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        (settings
          ? '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>'
          : '') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    ...(settings
      ? {
          'word/_rels/document.xml.rels': strToU8(
            `<Relationships xmlns="${REL}"><Relationship Id="rId2" Type="${SETTINGS_REL}" Target="settings.xml"/></Relationships>`
          ),
          'word/settings.xml': strToU8(`<w:settings xmlns:w="${W}">${settings}</w:settings>`),
        }
      : {}),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
  });
}

const bookmarked = (name: string, text: string, id = 1) =>
  `<w:bookmarkStart w:id="${id}" w:name="${name}"/><w:r><w:t>${text}</w:t></w:r><w:bookmarkEnd w:id="${id}"/>`;
const field = (instr: string, result: string, dirty = false) =>
  `<w:r><w:fldChar w:fldCharType="begin"${dirty ? ' w:dirty="true"' : ''}/></w:r>` +
  `<w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r>` +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  `<w:r><w:t>${result}</w:t></w:r>` +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const p = (inner: string) => `<w:p>${inner}</w:p>`;

const mounted: HTMLElement[] = [];
function mount(bytes: Uint8Array): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.appendChild(container);
  mounted.push(container);
  return createDocxEditor({ container, document: bytes });
}
afterEach(() => {
  for (const container of mounted.splice(0)) container.remove();
});
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

async function xmlOf(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

function caretIn(editor: DocxEditorInstance, index: number, offset = 0): void {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
}

// The REF cache says "Old title", and the bookmark holds "New title": calibration fails on
// open, so the pages show the saved "Old title" until the user updates the field.
const STALE_REF =
  p(bookmarked('Target', 'New title')) + p(`${run('See ')}${field('REF Target \\h', 'Old title')}`);

describe('updateFields', () => {
  test('updates the stale REF at the caret as one undo step', async () => {
    const editor = mount(docx(STALE_REF));
    caretIn(editor, 1, 5);
    expect(editor.snapshot().fieldUpdate?.atSelection).toBe(true);
    expect(editor.can({ type: 'updateFields' })).toMatchObject({ ok: true });
    expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
    expect(await xmlOf(editor)).toContain(
      '<w:t>New title</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>'
    );
    editor.exec({ type: 'undo' });
    expect(await xmlOf(editor)).toContain('Old title');
    editor.destroy();
  });

  test('refuses with notFound away from a field', () => {
    const editor = mount(docx(STALE_REF));
    caretIn(editor, 0, 0);
    expect(editor.snapshot().fieldUpdate?.atSelection).toBe(false);
    expect(editor.can({ type: 'updateFields' })).toMatchObject({ ok: false, code: 'notFound' });
    editor.destroy();
  });

  test('updates every field of the document with scope document', async () => {
    const editor = mount(
      docx(
        STALE_REF +
          p(bookmarked('Other', 'Second', 2)) +
          p(`${run('And ')}${field('REF Other', 'Stale')}`)
      )
    );
    caretIn(editor, 0, 0);
    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({ ok: true });
    const xml = await xmlOf(editor);
    expect(xml).not.toContain('Old title');
    expect(xml).not.toContain('Stale');
    editor.exec({ type: 'undo' });
    const undone = await xmlOf(editor);
    expect(undone).toContain('Old title');
    expect(undone).toContain('Stale');
    editor.destroy();
  });

  test('refuses a stale REF with a number switch that the engine cannot prove', async () => {
    const editor = mount(
      docx(
        p(bookmarked('Target', 'Heading text')) +
          p(`${run('See ')}${field('REF Target \\r', '7(b)')}`)
      )
    );
    caretIn(editor, 1, 5);
    const refusal = { ok: false, code: 'unsupported' };
    expect(editor.can({ type: 'updateFields' })).toMatchObject(refusal);
    expect(editor.exec({ type: 'updateFields' })).toMatchObject(refusal);
    expect(await xmlOf(editor)).toContain('7(b)');
    editor.destroy();
  });

  test('updates a stale PAGEREF to the page that the layout gives', async () => {
    const editor = mount(
      docx(
        p(`${run('Page ')}${field('PAGEREF Target \\h', '9')}`) +
          `<w:p><w:pPr><w:pageBreakBefore/></w:pPr>${bookmarked('Target', 'Target')}</w:p>`
      )
    );
    expect(editor.surface!.layout().pages).toHaveLength(2);
    caretIn(editor, 0, 6);
    expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
    expect(await xmlOf(editor)).toContain(
      '<w:t>2</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>'
    );
    // The updated result calibrates: the field follows its target to the next page.
    caretIn(editor, 0, 0);
    editor.surface!.insertPageBreak();
    expect(editor.surface!.layout().pages).toHaveLength(3);
    expect(await xmlOf(editor)).toContain(
      '<w:t>3</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>'
    );
    editor.destroy();
  });

  // A field shows its stored text when that text changed since the latch was set, unless the
  // new text is the number the field already shows.
  test('undo paints the restored PAGEREF cache, and redo paints the updated page', async () => {
    const editor = mount(
      docx(
        p(`${run('Page ')}${field('PAGEREF Target \\h', '99')}`) +
          `<w:p><w:pPr><w:pageBreakBefore/></w:pPr>${bookmarked('Target', 'Target')}</w:p>`
      )
    );
    const container = mounted[mounted.length - 1]!;
    const painted = (): string => {
      editor.surface!.layout();
      return /Page (\d+)/.exec(container.querySelector('.docx-pages')!.textContent ?? '')![1]!;
    };
    const saved = async (value: string) =>
      expect(await xmlOf(editor)).toContain(
        `<w:t>${value}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>`
      );
    // The cache (99) differs from the computed page (2): calibration fails, the cache paints.
    expect(painted()).toBe('99');
    caretIn(editor, 0, 6);
    expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
    expect(painted()).toBe('2');
    await saved('2');
    editor.exec({ type: 'undo' });
    expect(painted()).toBe('99');
    await saved('99');
    editor.exec({ type: 'redo' });
    expect(painted()).toBe('2');
    await saved('2');
    editor.exec({ type: 'undo' });
    expect(painted()).toBe('99');
    await saved('99');
    editor.destroy();
  });

  // A REF update and a PAGEREF update are two undo steps. Each undo paints the result it restores.
  test('undo after a REF update and a PAGEREF update restores one field per step', async () => {
    const editor = mount(
      docx(
        p(`${run('Name: ')}${field('REF Target \\h', 'OLD NAME')}`) +
          p(`${run('Page ')}${field('PAGEREF Target \\h', '99')}`) +
          `<w:p><w:pPr><w:pageBreakBefore/></w:pPr>${bookmarked('Target', 'Harbor')}</w:p>`
      )
    );
    const container = mounted[mounted.length - 1]!;
    const painted = (): string => {
      editor.surface!.layout();
      const text = container.querySelector('.docx-pages')!.textContent ?? '';
      return `${/Name: (\w+(?: \w+)?)Page/.exec(text)?.[1]}|${/Page (\d+)/.exec(text)?.[1]}`;
    };
    expect(painted()).toBe('OLD NAME|99');
    caretIn(editor, 0, 6);
    expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
    expect(painted()).toBe('Harbor|99');
    caretIn(editor, 1, 6);
    expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
    expect(painted()).toBe('Harbor|2');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(painted()).toBe('Harbor|99');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(painted()).toBe('OLD NAME|99');
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(painted()).toBe('Harbor|99');
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(painted()).toBe('Harbor|2');
    expect(await xmlOf(editor)).toContain(
      '<w:t>2</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>'
    );
    editor.destroy();
  });

  // A field whose stored result matched its page follows the target. An undo of its update puts
  // the stored result back, and the field shows it until the next update.
  test('undo of an update of a live PAGEREF field paints the stored result', async () => {
    const editor = mount(
      docx(
        p(`${run('A ')}${field('PAGEREF Target \\h', '1')}`) +
          p(`${run('B ')}${field('PAGEREF Target \\h', '1')}`) +
          p(run('Middle')) +
          p(bookmarked('Target', 'Target'))
      )
    );
    const container = mounted[mounted.length - 1]!;
    const painted = (): string[] => {
      editor.surface!.layout();
      const text = container.querySelector('.docx-pages')!.textContent ?? '';
      return [/A (\d+)/.exec(text)![1]!, /B (\d+)/.exec(text)![1]!];
    };
    expect(painted()).toEqual(['1', '1']);
    caretIn(editor, 3, 0);
    editor.surface!.insertPageBreak();
    expect(painted()).toEqual(['2', '2']);
    caretIn(editor, 0, 2);
    expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
    expect(painted()).toEqual(['2', '2']);
    editor.exec({ type: 'undo' });
    // Field B has the same stored text and still follows the target.
    expect(painted()).toEqual(['1', '2']);
    editor.exec({ type: 'redo' });
    expect(painted()).toEqual(['2', '2']);
    editor.exec({ type: 'undo' });
    expect(painted()).toEqual(['1', '2']);
    // A save keeps what the pages show. It refreshes field B as an undo step of its own.
    expect(await xmlOf(editor)).toMatch(/A <\/w:t>.*?<w:t>1<\/w:t>.*?B <\/w:t>.*?<w:t>2<\/w:t>/s);
    expect(painted()).toEqual(['1', '2']);
    // The undo took back the update only; the break stays, and a new update writes page 2.
    caretIn(editor, 0, 2);
    expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
    expect(painted()).toEqual(['2', '2']);
    editor.destroy();
  });

  test('two PAGEREF updates in a row keep the field live on the next page move', async () => {
    const editor = mount(
      docx(
        p(`${run('Page ')}${field('PAGEREF Target \\h', '3')}`) +
          p(run('Middle')) +
          `<w:p><w:pPr><w:pageBreakBefore/></w:pPr>${bookmarked('Target', 'Target')}</w:p>`
      )
    );
    const container = mounted[mounted.length - 1]!;
    const painted = (): string => {
      editor.surface!.layout();
      return /Page (\d+)/.exec(container.querySelector('.docx-pages')!.textContent ?? '')![1]!;
    };
    const update = () => {
      caretIn(editor, 0, 6);
      expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
    };
    const pageBreak = () => {
      caretIn(editor, 1, 0);
      editor.surface!.insertPageBreak();
    };
    expect(painted()).toBe('3');
    update();
    expect(painted()).toBe('2');
    pageBreak();
    expect(painted()).toBe('3');
    update();
    expect(painted()).toBe('3');
    // The second update wrote the number the field showed, so the latch holds.
    pageBreak();
    expect(painted()).toBe('4');
    expect(await xmlOf(editor)).toContain(
      '<w:t>4</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/>'
    );
    editor.destroy();
  });

  test('refuses a field with w:fldLock and keeps its result', async () => {
    const locked = field('REF Target', 'Old title').replace(
      'w:fldCharType="begin"',
      'w:fldCharType="begin" w:fldLock="true"'
    );
    const editor = mount(docx(p(bookmarked('Target', 'New title')) + p(`${run('See ')}${locked}`)));
    caretIn(editor, 1, 5);
    expect(editor.can({ type: 'updateFields' })).toMatchObject({ ok: false, code: 'locked' });
    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({ ok: false });
    expect(await xmlOf(editor)).toContain('Old title');
    editor.destroy();
  });

  test('leaves the PAGEREF rows of a table of contents to the table of contents refresh', async () => {
    // `w:fldLock` keeps the table of contents itself out of the update, so the row shows what
    // the field plan does with it: nothing.
    const tocRow =
      '<w:p><w:r><w:fldChar w:fldCharType="begin" w:fldLock="true"/></w:r>' +
      '<w:r><w:instrText xml:space="preserve"> TOC \\o "1-1" \\h </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      `${run('Target ')}${field('PAGEREF Target \\h', '9')}</w:p>` +
      '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
    const editor = mount(
      docx(
        tocRow + `<w:p><w:pPr><w:pageBreakBefore/></w:pPr>${bookmarked('Target', 'Target')}</w:p>`
      )
    );
    caretIn(editor, 0, 0);
    editor.exec({ type: 'updateFields', scope: 'document' });
    expect(await xmlOf(editor)).toContain('<w:t>9</w:t>');
    editor.destroy();
  });

  test('F9 updates the field at the caret', async () => {
    const editor = mount(docx(STALE_REF));
    caretIn(editor, 1, 5);
    const pages = document.querySelector<HTMLElement>('.docx-pages')!;
    pages.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'F9', bubbles: true, cancelable: true })
    );
    expect(await xmlOf(editor)).not.toContain('Old title');
    editor.destroy();
  });

  test('a document update also writes the stale REF fields of the notes', async () => {
    const editor = mount(
      docxWithNote(
        p(bookmarked('Target', 'New title')) +
          p(`${run('Body')}<w:r><w:footnoteReference w:id="1"/></w:r>`),
        p(`${run('Note ')}${field('REF Target', 'Old title')}`)
      )
    );
    caretIn(editor, 0, 0);
    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({ ok: true });
    const notes = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/footnotes.xml']!);
    expect(notes).toContain('New title');
    expect(notes).not.toContain('Old title');
    editor.exec({ type: 'undo' });
    const undone = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/footnotes.xml']!);
    expect(undone).toContain('Old title');
    editor.destroy();
  });

  test('the body write lands and the note write is refused: success, with the reason', async () => {
    const editor = mount(
      docxWithNote(
        p(bookmarked('Target', 'New title')) +
          p(`${run('Body')}<w:r><w:footnoteReference w:id="1"/></w:r>`) +
          p(`${run('See ')}${field('REF Target', 'Old title')}`),
        p(`${run('Note ')}${field('REF Target', 'Old title')}`)
      )
    );
    caretIn(editor, 0, 0);
    const surface = editor.surface!;
    const reason = 'the note write is refused here';
    const original = surface.session.applyTreeOps.bind(surface.session);
    surface.session.applyTreeOps = (ops, before, after, scope, options) =>
      scope?.kind === 'notesPart'
        ? { committed: false, rejected: true, opCount: 0, reason }
        : original(ops, before, after, scope, options);
    const files = async () => unzipSync(new Uint8Array(await editor.save()));

    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({
      ok: true,
      changed: true,
    });
    const saved = await files();
    expect(strFromU8(saved['word/document.xml']!)).not.toContain('Old title');
    expect(strFromU8(saved['word/footnotes.xml']!)).toContain('Old title');
    expect(surface.state().lastRejection).toBe(reason);

    // The part that landed is one undo step.
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(strFromU8((await files())['word/document.xml']!)).toContain('Old title');
    editor.destroy();
  });

  test('refuses a REF whose bookmark ends in a later paragraph', async () => {
    const editor = mount(
      docx(
        '<w:p><w:bookmarkStart w:id="1" w:name="Target"/>' +
          run('First') +
          '</w:p><w:p>' +
          run('Second') +
          '<w:bookmarkEnd w:id="1"/></w:p>' +
          p(`${run('See ')}${field('REF Target', 'Old title')}`)
      )
    );
    caretIn(editor, 2, 5);
    const refusal = { ok: false, code: 'unsupported' };
    expect(editor.can({ type: 'updateFields' })).toMatchObject(refusal);
    expect(editor.exec({ type: 'updateFields' })).toMatchObject(refusal);
    expect(await xmlOf(editor)).toContain('Old title');
    editor.destroy();
  });

  test('refuses a field in a locked content control in can and exec alike', async () => {
    const editor = mount(
      docx(
        p(bookmarked('Target', 'New title')) +
          '<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>' +
          p(`${run('See ')}${field('REF Target', 'Old title')}`) +
          '</w:sdtContent></w:sdt>'
      )
    );
    caretIn(editor, 1, 5);
    const refusal = { ok: false, code: 'locked' };
    expect(editor.can({ type: 'updateFields' })).toMatchObject(refusal);
    expect(editor.exec({ type: 'updateFields' })).toMatchObject(refusal);
    expect(await xmlOf(editor)).toContain('Old title');
    editor.destroy();
  });

  test('names a REF with an unsupported switch as a field it cannot compute', () => {
    const editor = mount(
      docx(
        p(bookmarked('Target', 'New title')) +
          p(`${run('See ')}${field('REF Target \\p', 'above')}`)
      )
    );
    caretIn(editor, 1, 5);
    expect(editor.snapshot().fieldUpdate?.atSelection).toBe(true);
    expect(editor.can({ type: 'updateFields' })).toMatchObject({ ok: false, code: 'unsupported' });
    editor.destroy();
  });

  test('refuses while suggesting', () => {
    const editor = mount(docx(STALE_REF));
    editor.surface!.setEditingMode('suggest');
    caretIn(editor, 1, 5);
    expect(editor.can({ type: 'updateFields' })).toMatchObject({ ok: false, code: 'unsupported' });
    editor.destroy();
  });

  test('rejects an unknown scope', () => {
    const editor = mount(docx(STALE_REF));
    expect(
      editor.can({ type: 'updateFields', scope: 'all' as unknown as 'document' })
    ).toMatchObject({ ok: false, code: 'invalidArgs' });
    editor.destroy();
  });
});

describe('update requested on open', () => {
  test('w:updateFields reports the request and changes nothing until the command runs', async () => {
    const editor = mount(docx(STALE_REF, '<w:updateFields w:val="true"/>'));
    expect(editor.snapshot().fieldUpdate?.requested).toBe(true);
    expect(await xmlOf(editor)).toContain('Old title');
    editor.exec({ type: 'updateFields', scope: 'document' });
    expect(editor.snapshot().fieldUpdate?.requested).toBe(false);
    expect(await xmlOf(editor)).toContain('New title</w:t></w:r><w:r><w:fldChar');
    editor.destroy();
  });

  test('w:dirty on a REF field reports the request', () => {
    const editor = mount(
      docx(
        p(bookmarked('Target', 'New title')) +
          p(`${run('See ')}${field('REF Target', 'Old title', true)}`)
      )
    );
    expect(editor.snapshot().fieldUpdate?.requested).toBe(true);
    editor.destroy();
  });

  test('a document update that writes nothing keeps the request', () => {
    const editor = mount(
      docx(
        p(bookmarked('Target', 'Heading text')) +
          p(`${run('See ')}${field('REF Target \\r', '7(b)')}`),
        '<w:updateFields w:val="true"/>'
      )
    );
    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({ ok: false });
    expect(editor.snapshot().fieldUpdate?.requested).toBe(true);
    editor.destroy();
  });

  test('w:dirty on a REF field in a footnote reports the request', () => {
    const editor = mount(
      docxWithNote(
        p(bookmarked('Target', 'New title')) +
          p(`${run('Body')}<w:r><w:footnoteReference w:id="1"/></w:r>`),
        p(`${run('Note ')}${field('REF Target', 'Old title', true)}`)
      )
    );
    expect(editor.snapshot().fieldUpdate?.requested).toBe(true);
    editor.destroy();
  });

  test('a document without the request reports none', () => {
    const editor = mount(docx(STALE_REF));
    expect(editor.snapshot().fieldUpdate?.requested).toBe(false);
    editor.destroy();
  });
});
