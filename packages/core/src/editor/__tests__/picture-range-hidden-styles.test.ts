// A long picture replacement keeps text that a style hides (w:vanish,
// CT_OnOff, ECMA-376 Part 1 §17.3.2.41, through w:pStyle §17.3.1.27 or
// w:rStyle §17.3.2.29). The toolbar dry run must agree with the actual write.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { strToU8 } from 'fflate';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { PNG_B, docx, open } from './embedded-object-fixtures.ts';

let registered = false;
beforeAll(() => {
  if (!GlobalRegistrator.isRegistered) {
    GlobalRegistrator.register();
    registered = true;
  }
});
afterAll(() => {
  if (registered) return GlobalRegistrator.unregister();
});

const insert = {
  type: 'insertImage',
  data: PNG_B,
  mime: 'image/png',
  widthPoints: 10,
  heightPoints: 5,
} as const;
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run = (value: string, props = '') =>
  '<w:r>' + (props ? '<w:rPr>' + props + '</w:rPr>' : '') + '<w:t>' + value + '</w:t></w:r>';
const p = (inner: string, props = '') =>
  '<w:p>' + (props ? '<w:pPr>' + props + '</w:pPr>' : '') + inner + '</w:p>';
// The join puts the picture beside w:fldSimple (CT_SimpleField, §17.16.19).
const caption = p(
  run('Fig.') + '<w:fldSimple w:instr=" SEQ Figure ">' + run('19') + '</w:fldSimple>' + run(' End')
);
const styles =
  '<w:styles xmlns:w="' +
  W +
  '">' +
  '<w:style w:type="paragraph" w:styleId="Hid"><w:name w:val="Hid"/><w:rPr><w:vanish/></w:rPr></w:style>' +
  '<w:style w:type="character" w:styleId="HidC"><w:name w:val="HidC"/><w:rPr><w:vanish/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/></w:rPr></w:style>' +
  '</w:styles>';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function editor(middle: string) {
  const lines = Array.from({ length: 36 }, (_, i) =>
    i === 10 ? middle : p(run('Line ' + i, '<w:b/>'), '<w:pStyle w:val="Heading1"/>')
  );
  const bytes = docx([], {
    paragraphs: p(run('Start text')) + lines.join('') + caption + p(run('end')),
    parts: { 'word/styles.xml': strToU8(styles) },
    types:
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
    extraRels:
      '<Relationship Id="rSty" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>',
  });
  const instance = open(bytes);
  cleanups.push(() => instance.destroy());
  return instance;
}

function selectToCaption(instance: DocxEditorInstance) {
  // "Start text", 36 lines, the caption, and "end" close the body.
  const ids = instance.surface!.session.paragraphIds();
  const from = { paragraphId: ids[ids.length - 39]!, offset: 1 },
    to = { paragraphId: ids[ids.length - 2]!, offset: 4 };
  instance.surface!.setSelection({ anchor: from, head: to });
}

const bodyText = (instance: DocxEditorInstance) =>
  JSON.stringify(instance.surface!.session.part().root);

describe('style-hidden text inside a long picture replacement', () => {
  for (const [name, middle, kept] of [
    ['paragraph style', p(run('hidden'), '<w:pStyle w:val="Hid"/>'), 'hidden'],
    ['character style', p(run('kept', '<w:rStyle w:val="HidC"/>')), 'kept'],
  ] as const) {
    test(name + ': the dry run allows what the write does', async () => {
      const instance = editor(middle);
      selectToCaption(instance);
      expect(instance.canExecuteImageCommand(insert)).toEqual({ ok: true });
      expect((await instance.executeImageCommand(insert)).ok).toBe(true);
      expect(bodyText(instance)).toContain('"' + kept + '"');
      expect(bodyText(instance)).toContain('"drawing"');
    });
  }

  test('visible text: the dry run and the write both refuse', async () => {
    const instance = editor(p(run('shown'), '<w:pStyle w:val="Heading1"/>'));
    selectToCaption(instance);
    expect(instance.canExecuteImageCommand(insert).ok).toBe(false);
    expect((await instance.executeImageCommand(insert)).ok).toBe(false);
  });
});
