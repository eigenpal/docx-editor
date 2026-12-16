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

  test('a missing bookmark has its own update message and keeps the saved result', async () => {
    for (const code of [
      'REF Missing',
      'PAGEREF Missing \\* roman',
      'REF Missing \\p',
      'NOTEREF Missing',
    ]) {
      const editor = mount(docx(p(field(code, 'Stored value'))));
      caretIn(editor, 0, 1);
      const reason = {
        ok: false,
        code: 'unsupported',
        reason: 'the editor cannot find the bookmark for this field',
      };
      expect(editor.can({ type: 'updateFields' })).toMatchObject(reason);
      expect(editor.exec({ type: 'updateFields' })).toMatchObject(reason);
      expect(await xmlOf(editor)).toContain('Stored value');
      expect(editor.snapshot().canUndo).toBe(false);
      editor.destroy();
    }
  });

  test('names a REF with an unsupported switch as a field it cannot compute', () => {
    const editor = mount(
      docx(
        p(bookmarked('Target', 'New title')) +
          p(`${run('See ')}${field('REF Target \\f', 'unavailable')}`)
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

  test('only undo of the document update restores the notice and redo closes it', () => {
    const editor = mount(docx(STALE_REF, '<w:updateFields w:val="true"/>'));
    const requested = () => editor.snapshot().fieldUpdate?.requested;
    caretIn(editor, 1, 5);
    expect(editor.exec({ type: 'updateFields' }).ok).toBe(true);
    expect(requested()).toBe(true);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    expect(requested()).toBe(false);
    caretIn(editor, 0, 1);
    expect(editor.exec({ type: 'insertText', text: 'a' }).ok).toBe(true);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(requested()).toBe(false);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(requested()).toBe(true);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(requested()).toBe(false);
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

// ECMA-376 Part 1 REF §17.16.5.51 and PAGEREF §17.16.5.45. A simple
// field (CT_SimpleField §17.16.19) and a complex field (CT_FldChar §17.16.18,
// CT_Text §17.16.23) use the same result formatting.
describe('cross-reference result formats', () => {
  test('case changes affect only the requested result and survive one undo and redo', async () => {
    const source = '«école BLEUE»';
    const cases = [
      ['Upper', '«ÉCOLE BLEUE»'],
      ['Lower', '«école bleue»'],
      ['FirstCap', '«École BLEUE»'],
      ['Caps', '«École Bleue»'],
    ] as const;
    const editor = mount(
      docx(
        p(bookmarked('Target', source)) +
          cases
            .map(([name]) => p(field('REF Target \\* ' + name + ' \\h \\* MERGEFORMAT', 'old')))
            .join('') +
          p(
            '<w:fldSimple w:instr="ref &quot;Target&quot; \\*upper">' +
              run('old') +
              '</w:fldSimple>'
          )
      )
    );
    caretIn(editor, 1, 1);
    expect(editor.can({ type: 'updateFields' }).ok).toBe(true);
    expect(editor.exec({ type: 'updateFields' }).ok).toBe(true);
    expect((await xmlOf(editor)).match(/>old</g)).toHaveLength(4);
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    const xml = await xmlOf(editor);
    expect(xml).toContain(source);
    for (const [, value] of cases) expect(xml).toContain(value);
    expect(xml).not.toContain('>old<');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect((await xmlOf(editor)).match(/>old</g)).toHaveLength(4);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(await xmlOf(reopened)).not.toContain('>old<');
    reopened.destroy();
    editor.destroy();
  });

  test('each page reference follows the target with its own format through a page move', async () => {
    const cases = [
      ['\\* ROMAN', 'II', 'III'],
      ['\\* roman', 'ii', 'iii'],
      ['\\* ALPHABETIC', 'B', 'C'],
      ['\\*alphabetic', 'b', 'c'],
      ['\\* ArabicDash', '- 2 -', '- 3 -'],
      ['\\# "000"', '002', '003'],
      ['\\* Arabic', '2', '3'],
    ];
    const editor = mount(
      docx(
        cases
          .map(([code]) =>
            p(run('Page ') + field('PAGEREF Target \\h ' + code + ' \\* MERGEFORMAT', 'old'))
          )
          .join('') +
          '<w:p><w:pPr><w:pageBreakBefore/></w:pPr>' +
          bookmarked('Target', 'Title') +
          '</w:p>'
      )
    );
    const container = mounted.at(-1)!;
    caretIn(editor, 0, 6);
    expect(editor.can({ type: 'updateFields' }).ok).toBe(true);
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    async function check(column: number) {
      editor.surface!.layout();
      const painted = container.querySelector('.docx-pages')!.textContent!;
      const xml = await xmlOf(editor);
      for (const row of cases) {
        expect(painted).toContain('Page ' + row[column]);
        expect(xml).toContain('<w:t>' + row[column] + '</w:t>');
      }
    }
    await check(1);
    caretIn(editor, 0, 0);
    editor.surface!.insertPageBreak();
    await check(2);
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(await xmlOf(reopened)).toContain('<w:t>003</w:t>');
    reopened.destroy();
    editor.destroy();
  });

  test('unsupported or conflicting switches cannot overwrite an authored result', async () => {
    const codes = [
      'REF Target \\* Upper \\* Lower',
      'REF Target \\n \\* Upper',
      'PAGEREF Target \\* roman \\* Arabic',
      'PAGEREF Target \\# "0.00"',
      'PAGEREF Target \\# ' + '0'.repeat(65),
      'PAGEREF Target \\* Unknown',
      'REF Target \\*',
    ];
    const editor = mount(
      docx(p(bookmarked('Target', 'Title')) + codes.map((code) => p(field(code, 'keep'))).join(''))
    );
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(false);
    expect((await xmlOf(editor)).match(/>keep</g)).toHaveLength(codes.length);
    editor.destroy();
  });
});

// SEQ §17.16.5.56 numbers body captions in document order, independently of selection.
describe('caption updates', () => {
  test('an unrepresentable result keeps its saved text without losing the count', async () => {
    const files = unzipSync(
      docx(
        p(bookmarked('Target', 'Title')) +
          p(field('PAGEREF Target \\* alphabetic', 'page label')) +
          p(field('SEQ Table \\r 32768 \\* roman', 'table label')) +
          p(field('SEQ Table', 'next table'))
      )
    );
    files['word/document.xml'] = strToU8(
      strFromU8(files['word/document.xml']!).replace(
        '<w:sectPr/>',
        '<w:sectPr><w:pgNumType w:start="781"/></w:sectPr>'
      )
    );
    const editor = mount(zipSync(files));
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    const xml = await xmlOf(editor);
    for (const text of ['page label', 'table label', '32769'])
      expect(xml).toContain('>' + text + '<');
    editor.destroy();
  });

  test('F9 reads preceding captions without rewriting them, then one command refreshes both series', async () => {
    const editor = mount(
      docx(
        p(field('SEQ Figure', 'old1')) +
          p(field('SEQ Table', 'old2')) +
          p(field('SEQ figure \\c', 'old3')) +
          p(field('SEQ Figure \\r 5', 'old4')) +
          p(run('No. ') + field('SEQ Figure \\* ROMAN', 'old5')) +
          p('<w:fldSimple w:instr="SEQ Table \\n \\* alphabetic">' + run('old6') + '</w:fldSimple>')
      )
    );
    caretIn(editor, 4, 5);
    expect(editor.snapshot().fieldUpdate?.atSelection).toBe(true);
    expect(editor.can({ type: 'updateFields' }).ok).toBe(true);
    expect(editor.exec({ type: 'updateFields' }).ok).toBe(true);
    const selected = await xmlOf(editor);
    expect(selected).toContain('>VI<');
    expect(selected.match(/>old\d</g)).toHaveLength(5);
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    const xml = await xmlOf(editor);
    expect(xml.match(/>1</g)).toHaveLength(3);
    expect(xml).toContain('>5<');
    expect(xml).toContain('>b<');
    expect(xml).not.toContain('>old');
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(await xmlOf(reopened)).toContain('>VI<');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await xmlOf(editor)).toBe(selected);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(await xmlOf(editor)).toBe(xml);
    reopened.destroy();
    editor.destroy();
  });

  test('a missing predecessor or unknown reset keeps the result until the next known reset', async () => {
    const editor = mount(
      docx(
        p(field('SEQ Figure \\c', 'never')) +
          p(field('SEQ Figure \\s 10', 'heading')) +
          p(field('SEQ Figure', 'uncertain')) +
          p(field('SEQ Figure \\r 8', 'reset')) +
          p(
            field('SEQ Figure', 'locked').replace(
              'w:fldCharType="begin"',
              'w:fldCharType="begin" w:fldLock="true"'
            )
          ) +
          p(field('SEQ Figure', 'next'))
      )
    );
    caretIn(editor, 0, 1);
    expect(editor.can({ type: 'updateFields' }).ok).toBe(false);
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    const xml = await xmlOf(editor);
    for (const result of ['never', 'heading', 'uncertain', '8', 'locked', '10'])
      expect(xml).toContain('>' + result + '<');
    editor.destroy();
  });

  test('a note does not advance a body sequence and a save alone never updates it', async () => {
    const editor = mount(
      docxWithNote(
        p(field('SEQ Fig', 'stale')) + p(field('SEQ Fig', 'later')),
        p(field('SEQ Fig', 'note'))
      )
    );
    expect(await xmlOf(editor)).toContain('>stale<');
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    const files = unzipSync(new Uint8Array(await editor.save()));
    expect(strFromU8(files['word/document.xml']!)).toContain('>2<');
    expect(strFromU8(files['word/footnotes.xml']!)).toContain('>note<');
    editor.destroy();
  });
});

// fldLock (ST_OnOff §22.9.2.7) applies to both fldChar (CT_FldChar §17.16.18)
// and fldSimple (CT_SimpleField §17.16.19), including the visible result of a nested field.
describe('locked field results', () => {
  const lock = (body: string) =>
    body.replace('w:fldCharType="begin"', 'w:fldCharType="begin" w:fldLock="1"');
  const simple = (code: string, result: string, locked = 'true') =>
    `<w:fldSimple w:instr="${code}" w:fldLock="${locked}">${result}</w:fldSimple>`;

  test('saved values stay visible while the next unlocked number still updates', async () => {
    const bytes = docx(
      p(lock(field('PAGE', 'saved page'))) +
        p(simple('NUMPAGES', run('saved total'))) +
        p(lock(field('AUTONUM', 'saved count'))) +
        p(simple('LISTNUM LegalDefault', run('saved label'))) +
        p(run('empty[') + simple('PAGE', '') + run(']')) +
        p(run('live ') + simple('PAGE', run('wrong'), 'false')) +
        p(
          run('next ') +
            field('PAGE', 'also wrong').replace(
              'w:fldCharType="begin"',
              'w:fldCharType="begin" w:fldLock="0"'
            )
        )
    );
    const editor = mount(bytes);
    const check = () => {
      const shown = mounted.at(-1)!.querySelector('.docx-pages')!.textContent!;
      for (const result of [
        'saved page',
        'saved total',
        'saved count',
        'saved label',
        'empty[]',
        'live 1',
        'next 1',
      ])
        expect(shown).toContain(result);
      expect(shown).not.toContain('wrong');
    };
    check();
    const reopened = mount(new Uint8Array(await editor.save()));
    check();
    reopened.destroy();
    editor.destroy();
  });

  test('nested page numbers respect a lock on the outer result or an inner field', () => {
    const outer = (result: string) =>
      field('IF 1 = 1 "yes" "no"', 'placeholder').replace(
        '<w:r><w:t>placeholder</w:t></w:r>',
        result
      );
    const editor = mount(
      docx(
        p(lock(outer(field('PAGE', 'outerComplex')))) +
          p(
            simple('QUOTE', field('PAGE', 'outerSimple') + simple('PAGE', run('innerSimple'), '0'))
          ) +
          p(outer(lock(field('PAGE', 'innerComplex')) + run('/') + field('PAGE', '9'))) +
          p(
            simple(
              'QUOTE',
              simple('PAGE', run('child')) + run('/') + simple('PAGE', run('9'), '0'),
              '0'
            )
          )
      )
    );
    const shown = mounted.at(-1)!.querySelector('.docx-pages')!.textContent!;
    for (const result of [
      'outerComplex',
      'outerSimple',
      'innerSimple',
      'innerComplex/1',
      'child/1',
    ])
      expect(shown).toContain(result);
    expect(shown).not.toContain('9');
    editor.destroy();
  });

  test('a locked reference alone never requests an update or loses its refusal reason', () => {
    for (const settings of [undefined, '<w:updateFields w:val="true"/>']) {
      const editor = mount(
        docx(p(bookmarked('Target', 'new')) + p(lock(field('REF Target', 'old', true))), settings)
      );
      expect(editor.snapshot().fieldUpdate?.requested).toBe(false);
      expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({
        ok: false,
        code: 'locked',
      });
      editor.destroy();
    }
  });
});

// REF §17.16.5.51 and PAGEREF §17.16.5.45 use a different label when the
// field and its bookmark are on different physical pages.
describe('position labels', () => {
  test('F9 updates only the selected label and document update respects order and pagination', async () => {
    const editor = mount(
      docx(
        p(field('REF "Target" \\p \\h', 'old1')) +
          p('<w:fldSimple w:instr="pageref target \\h \\p">' + run('old2') + '</w:fldSimple>') +
          p(bookmarked('Target', 'port')) +
          p(field('REF Target \\h \\p', 'old3')) +
          p(field('PAGEREF Target \\p \\* MERGEFORMAT', 'old4')) +
          '<w:p><w:pPr><w:pageBreakBefore/></w:pPr>' +
          field('PAGEREF Target \\p', 'old5') +
          field('REF Target \\p', 'old6') +
          '</w:p>'
      )
    );
    caretIn(editor, 0, 1);
    expect(editor.can({ type: 'updateFields' })).toMatchObject({ ok: true });
    expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
    expect((await xmlOf(editor)).match(/>old\d</g)).toHaveLength(5);
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    const xml = await xmlOf(editor);
    expect(xml.match(/>below</g)).toHaveLength(2);
    expect(xml.match(/>above</g)).toHaveLength(3);
    expect(xml).toContain('>on page 1<');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect((await xmlOf(editor)).match(/>old\d</g)).toHaveLength(5);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    const reopened = mount(new Uint8Array(await editor.save()));
    expect(await xmlOf(reopened)).toContain('>on page 1<');
    reopened.destroy();
    editor.destroy();
  });

  test('a second update reads the new location and the section number format', async () => {
    const files = unzipSync(
      docx(p(field('PAGEREF Target \\p', 'old')) + p(bookmarked('Target', 'port')))
    );
    files['word/document.xml'] = strToU8(
      strFromU8(files['word/document.xml']!).replace(
        '<w:sectPr/>',
        '<w:sectPr><w:pgNumType w:start="7" w:fmt="upperRoman"/></w:sectPr>'
      )
    );
    const editor = mount(zipSync(files));
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    expect(await xmlOf(editor)).toContain('>below<');
    caretIn(editor, 1, 0);
    editor.surface!.insertPageBreak();
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    expect(await xmlOf(editor)).toContain('>on page VIII<');
    editor.destroy();
  });

  test('labels in one paragraph respect bookmark edges and preserve ambiguous results and unknown languages', async () => {
    const foreign = field('REF Target \\p', 'dessus').replace(
      '<w:r><w:instrText',
      '<w:r><w:rPr><w:lang w:val="und"/></w:rPr><w:instrText'
    );
    const editor = mount(
      docx(
        p(
          field('REF Target \\p', 'old1') +
            bookmarked('Target', 'port') +
            field('REF Target \\p', 'old2')
        ) +
          p(
            '<w:bookmarkStart w:id="2" w:name="Inner"/>' +
              run('a') +
              field('REF Inner \\p', 'inside') +
              run('b') +
              '<w:bookmarkEnd w:id="2"/>'
          ) +
          p(foreign) +
          p(field('PAGEREF Missing \\p', 'absent')) +
          p(field('REF Target \\p \\n', 'number'))
      )
    );
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    const xml = await xmlOf(editor);
    for (const text of ['below', 'above', 'inside', 'dessus', 'absent', 'number'])
      expect(xml).toContain('>' + text + '<');
    caretIn(editor, 2, 1);
    expect(editor.can({ type: 'updateFields' })).toMatchObject({ ok: false, code: 'unsupported' });
    editor.destroy();
  });
});
