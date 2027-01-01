import { expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { validateTreeOp } from '../../store/store/tree-ops.ts';
import {
  para,
  text,
  captions,
  end,
  heading,
  tableRule,
  tableStyle,
  tableTemplate,
} from './new-table-fixture.ts';

function open(bytes: Uint8Array) {
  return createDocxEditor({ container: document.createElement('div'), document: bytes, fonts: [] });
}
type Editor = ReturnType<typeof open>;
function insert(editor: Editor, at: number, offset = 0) {
  const surface = editor.surface!;
  const point = { paragraphId: surface.session.paragraphIds()[at]!, offset };
  surface.setSelection({ anchor: point, head: point });
  expect(editor.exec({ type: 'insertTable', rows: 1, cols: 2 }).ok).toBe(true);
}
const xml = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['word/document.xml']!);
const save = async (editor: Editor) => new Uint8Array(await editor.save());

test('a table, its style and one chapter caption share the caret, history and saved document', async () => {
  const editor = open(tableTemplate());
  try {
    const initial = xml(await save(editor));
    insert(editor, 1);
    const bytes = await save(editor);
    const inserted = xml(bytes);
    expect(inserted).toContain('<w:tblPr><w:tblStyle w:val="Ocean"/><w:tblW');
    expect(inserted).not.toContain('w:tblBorders');
    expect(inserted).toMatch(/<\/w:tbl><w:p\b[^>]*><w:pPr><w:pStyle w:val="Caption"\/>/);
    expect(inserted).toContain(' STYLEREF 1 \\n \\t ');
    expect(inserted).toContain(' SEQ Table \\* Arabic \\s 1 ');
    expect(inserted).toContain('<w:t>3</w:t>');
    expect(inserted).toContain('<w:t>‑</w:t>');
    expect(inserted).toContain('<w:t>1</w:t>');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(xml(await save(editor))).toBe(initial);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(xml(await save(editor))).toBe(inserted);
    expect(editor.exec({ type: 'insertText', text: 'River' }).ok).toBe(true);
    expect(xml(await save(editor)).split('</w:tc>')[0]).toContain('River');
    const fresh = open(bytes);
    try {
      expect(xml(await save(fresh))).toBe(inserted);
      const paragraphs = fresh.surface!.session.paragraphIds();
      insert(fresh, paragraphs.length - 1);
      const second = xml(await save(fresh));
      expect(second.match(/SEQ Table/g)).toHaveLength(2);
      expect(second).toContain('<w:t>2</w:t>');
    } finally {
      fresh.destroy();
    }
  } finally {
    editor.destroy();
  }
});

const plural = tableRule.replace('wfwTable', 'wfwTables');
test('either object name creates one above caption without a label', async () => {
  for (const rules of [plural, tableRule, plural + tableRule]) {
    const editor = open(
      tableTemplate(captions('w:pos="above" w:noLabel="on" w:numFmt="upperRoman"', rules))
    );
    try {
      insert(editor, 1);
      const doc = xml(await save(editor));
      expect(doc.match(/SEQ Table/g)).toHaveLength(1);
      expect(doc.indexOf('SEQ Table')).toBeLessThan(doc.indexOf('<w:tbl>'));
      expect(doc).toContain('SEQ Table \\* ROMAN');
      expect(doc).toContain('<w:t>I</w:t>');
      expect(doc).not.toContain('>Table ');
      expect(doc).not.toContain('STYLEREF');
    } finally {
      editor.destroy();
    }
  }
});

test('missing table styles, unrelated rules and unsafe sequence names do not create defaults', async () => {
  for (const [style, rules] of [
    ['Missing', captions('', tableRule.replace('wfwTable', 'Drawing'))],
    ['Caption', captions('', tableRule.replace('caption="Table"', 'caption="Chart"'))],
    ['Blue grid', captions().replaceAll('"Table"', '"DDE"')],
    ['Caption', captions().replaceAll('"Table"', '"Table \\r 900"')],
    ['Missing', captions('w:pos="left"')],
    ['Missing', captions('w:numFmt="bogus"')],
  ] as const) {
    const editor = open(tableTemplate(tableStyle.replace('Ocean', style) + rules));
    try {
      insert(editor, 1);
      const doc = xml(await save(editor));
      expect(doc).toContain('w:tblBorders');
      expect(doc).not.toContain('w:tblStyle');
      expect(doc).not.toContain('w:instrText');
    } finally {
      editor.destroy();
    }
  }
});

const previous = para('<w:fldSimple w:instr=" SEQ Table ">' + text('1') + '</w:fldSimple>');
test('use the latest numbered heading, reset one sequence, and ignore fields after the insertion', async () => {
  const editor = open(
    tableTemplate(
      captions('w:chapNum="true" w:sep="period" w:numFmt="lowerLetter"'),
      heading + previous + heading + end + previous
    )
  );
  try {
    insert(editor, 3);
    const doc = xml(await save(editor));
    const label = doc.split('</w:tbl>')[1]!.split('</w:p>')[0];
    expect(label).toContain('>4<');
    expect(label).toContain('>.<');
    expect(label).toContain('>a<');
  } finally {
    editor.destroy();
  }
});

test('a paragraph split counts only earlier fields and preserves the text on each side', async () => {
  const field = '<w:fldSimple w:instr=" SEQ Table ">' + text('1') + '</w:fldSimple>';
  const editor = open(tableTemplate(captions(), para(field + text('AB') + field)));
  try {
    insert(editor, 0, 2);
    const doc = xml(await save(editor));
    expect(doc.split('<w:tbl>')[0]).toContain('>A<');
    expect(doc.split('</w:tbl>')[1]).toContain('>B<');
    expect(doc.split('</w:tbl>')[1]!.split('</w:p>')[0]).toContain('>2<');
  } finally {
    editor.destroy();
  }
});

test('an untrusted table operation cannot supply field switches as a caption name', () => {
  const editor = open(tableTemplate());
  try {
    const session = editor.surface!.session;
    const caption = {
      above: false,
      noLabel: false,
      useCaptionStyle: false,
      name: 'Table \\r 9',
      format: 'Arabic' as const,
      result: '1',
    };
    expect(
      validateTreeOp(session.part(), {
        op: 'insertTable',
        rows: 1,
        cols: 1,
        columnWidthTwips: 720,
        beforeParagraphId: session.paragraphIds()[0]!,
        defaults: { caption },
      })
    ).toBe('invalid-property-value');
  } finally {
    editor.destroy();
  }
});

test('updating fields renumbers the old caption after an insertion', async () => {
  const editor = open(tableTemplate(captions(), heading + end + previous));
  try {
    insert(editor, 1);
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    const doc = xml(await save(editor));
    expect(doc.split('</w:tbl>')[1]!.split('</w:p>')[0]).toContain('>1<');
    expect(doc.split('<w:fldSimple')[1]).toContain('>2<');
  } finally {
    editor.destroy();
  }
});

test('the caption counts a preceding simple field and keeps its result on update', async () => {
  const editor = open(tableTemplate(captions(), heading + previous + end));
  try {
    insert(editor, 2);
    const before = xml(await save(editor));
    expect(before.split('</w:tbl>')[1]!.split('</w:p>')[0]).toContain('>2<');
    editor.exec({ type: 'updateFields', scope: 'document' });
    const doc = xml(await save(editor));
    expect(doc.split('</w:tbl>')[1]!.split('</w:p>')[0]).toContain('>2<');
  } finally {
    editor.destroy();
  }
});

test('a different namespace prefix for document content also works for the fields', async () => {
  const parts = unzipSync(tableTemplate());
  const path = 'word/document.xml';
  const content = strFromU8(parts[path]!)
    .replaceAll('w:', 'doc:')
    .replace('xmlns:w=', 'xmlns:doc=')
    .replace('<doc:document ', '<doc:document xmlns:w="urn:other" ');
  parts[path] = strToU8(content);
  const editor = open(zipSync(parts));
  try {
    insert(editor, 1);
    const bytes = await save(editor);
    const fresh = open(bytes);
    try {
      expect(fresh.surface!.session.bodyText()).toBe(editor.surface!.session.bodyText());
      expect(xml(await save(fresh))).toContain('SEQ Table');
      expect(xml(await save(fresh))).toContain('STYLEREF');
    } finally {
      fresh.destroy();
    }
  } finally {
    editor.destroy();
  }
});

test('ignore overlong table style identifiers without refusing the insertion', async () => {
  const style = 'X'.repeat(145);
  const parts = unzipSync(tableTemplate(tableStyle.replace('Ocean', style)));
  parts['word/formats.xml'] = strToU8(
    strFromU8(parts['word/formats.xml']!).replace('Ocean', style)
  );
  const editor = open(zipSync(parts));
  try {
    insert(editor, 1);
    const doc = xml(await save(editor));
    expect(doc).not.toContain('w:tblStyle');
    expect(doc).toContain('w:tblBorders');
  } finally {
    editor.destroy();
  }
});

test('earlier sequences can restart even when the inserted caption has no chapter prefix', async () => {
  const prior = previous.replace('SEQ Table', 'SEQ Table \\s 1');
  const editor = open(tableTemplate(captions(), heading + prior + heading + prior + end));
  try {
    insert(editor, 4);
    const caption = xml(await save(editor))
      .split('</w:tbl>')[1]!
      .split('</w:p>')[0]!;
    expect(caption).not.toContain('STYLEREF');
    expect(caption).toContain('>2<');
  } finally {
    editor.destroy();
  }
});

test('leave the number pending when an earlier instruction has an unknown switch', async () => {
  const prior = previous.replace('SEQ Table', 'SEQ Table \\unknown');
  const editor = open(tableTemplate(captions(), prior + end));
  try {
    insert(editor, 1);
    const caption = xml(await save(editor))
      .split('</w:tbl>')[1]!
      .split('</w:p>')[0]!;
    expect(caption).toContain('w:dirty="true"');
    expect(caption).toContain('SEQ Table');
    expect(caption).not.toContain('>2<');
  } finally {
    editor.destroy();
  }
});

test('the chapter prefix uses only the number of the exact Heading1 style, including after field updates', async () => {
  for (const withConflict of [false, true]) {
    const parts = unzipSync(
      tableTemplate(
        captions('w:chapNum="1" w:heading="+01"'),
        heading + para('<w:pPr><w:pStyle w:val="Aside"/></w:pPr>' + text('Elsewhere')) + end
      )
    );
    parts['word/lists.xml'] = strToU8(
      strFromU8(parts['word/lists.xml']!).replace('%1.', 'Chapter %1.')
    );
    if (withConflict) {
      parts['word/formats.xml'] = strToU8(
        strFromU8(parts['word/formats.xml']!).replace(
          '</w:styles>',
          '<w:style w:type="paragraph" w:styleId="Aside"><w:name w:val="1"/></w:style></w:styles>'
        )
      );
    }
    const editor = open(zipSync(parts));
    try {
      insert(editor, 2);
      const verify = async () => {
        const caption = xml(await save(editor))
          .split('</w:tbl>')[1]!
          .split('</w:p>')[0]!;
        expect(caption).toContain('STYLEREF');
        expect(caption).toContain('>3<');
        expect(caption).not.toContain('Chapter');
      };
      await verify();
      const saved = await save(editor);
      const changed = unzipSync(saved);
      const main = 'word/document.xml';
      changed[main] = strToU8(xml(saved).replace('<w:t>3</w:t>', '<w:t>0</w:t>'));
      const updating = open(zipSync(changed));
      try {
        expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
        await verify();
        expect(updating.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
        const refreshed = xml(await save(updating))
          .split('</w:tbl>')[1]!
          .split('</w:p>')[0]!;
        expect(refreshed).toContain('>3<');
        expect(refreshed).not.toContain('Chapter');
      } finally {
        updating.destroy();
      }
    } finally {
      editor.destroy();
    }
  }
});

test('foreign elements and attributes cannot supply table or caption styles', async () => {
  for (const suffix of [
    '<x:style x:type="table" x:styleId="Ocean"/>',
    '<w:style x:type="table" w:styleId="Ocean"/>',
    '<w:style w:type="table" x:styleId="Ocean"/>',
  ]) {
    const parts = unzipSync(tableTemplate(tableStyle + captions(), end));
    const key = 'word/formats.xml';
    parts[key] = strToU8(
      strFromU8(parts[key]!)
        .replace('xmlns:w=', 'xmlns:x="urn:other" xmlns:w=')
        .replace(
          /<w:style [\s\S]*<\/w:style>/,
          suffix + '<x:style x:type="paragraph" x:styleId="Caption"/>'
        )
    );
    const editor = open(zipSync(parts));
    try {
      insert(editor, 0);
      const doc = xml(await save(editor));
      expect(doc).not.toContain('w:tblStyle');
      expect(doc).toContain('w:tblBorders');
      expect(doc).not.toContain('w:val="Caption"');
      expect(doc).toContain('SEQ Table');
    } finally {
      editor.destroy();
    }
  }
});

test('a chapter number stays on the right heading when custom names hide its aliases', async () => {
  for (const hideId of [false, true]) {
    const parts = unzipSync(tableTemplate());
    const aliases = hideId ? ['1', 'Heading 1', 'Heading1'] : ['1', 'Heading 1'];
    const extra = aliases
      .map(
        (value, i) =>
          '<w:style w:type="paragraph" w:styleId="Aside' +
          i +
          '"><w:name w:val="' +
          value +
          '"/></w:style>'
      )
      .join('');
    const styles = strFromU8(parts['word/formats.xml']!)
      .replace('heading 1', 'First chapter')
      .replace('</w:styles>', extra + '</w:styles>');
    parts['word/formats.xml'] = strToU8(styles);
    const editor = open(zipSync(parts));
    try {
      insert(editor, 1);
      expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
      const caption = xml(await save(editor))
        .split('</w:tbl>')[1]!
        .split('</w:p>')[0]!;
      if (hideId) expect(caption).not.toContain('STYLEREF');
      else expect(caption).toContain('STYLEREF Heading1');
      expect(caption).toContain('>3<');
      expect(caption).toContain('SEQ Table');
    } finally {
      editor.destroy();
    }
  }
});
