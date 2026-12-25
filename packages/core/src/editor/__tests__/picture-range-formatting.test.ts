// A long picture replacement over directly formatted text uses the scoped preview.
// Each answer must equal the complete dry run, with the scoped preview turned off.
import { GlobalRegistrator } from '@happy-dom/global-registrator';

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from 'bun:test';
import { strToU8 } from 'fflate';
import * as preview from '../../store/store/range-deletion-preview.ts';
import * as scoped from '../../store/store/picture-range-scope.ts';
import { paragraphOffsetIndex } from '../../store/store/tree-op-segments.ts';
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

const run = (value: string, props = '') =>
  '<w:r>' + (props ? '<w:rPr>' + props + '</w:rPr>' : '') + '<w:t>' + value + '</w:t></w:r>';
const p = (inner: string, props = '') =>
  '<w:p>' + (props ? '<w:pPr>' + props + '</w:pPr>' : '') + inner + '</w:p>';
// w:pStyle (§17.3.1.27), w:numPr (CT_NumPr, §17.3.1.19) and w:b (§17.3.2.1).
const heading = p(run('Heading', '<w:b/>'), '<w:pStyle w:val="Heading1"/>');
const item = p(
  run('Item'),
  '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="120"/>'
);
const styled = p(
  run('a ') + run('bold', '<w:b/><w:i/><w:color w:val="FF0000"/><w:sz w:val="28"/>'),
  '<w:pStyle w:val="Body"/><w:jc w:val="both"/><w:rPr><w:b/></w:rPr>'
);
// A caption holds w:fldSimple (CT_SimpleField, §17.16.19), so the join can refuse.
const caption = p(
  run('Fig.') +
    '<w:fldSimple w:instr=" SEQ Figure ">' +
    run('19', '<w:i/>') +
    '</w:fldSimple>' +
    run(' Caption')
);
const middle = (i: number) => [heading, item, styled, p(run('Line ' + i))][i % 4]!;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function editors(paragraphs: string, options: Parameters<typeof open>[1] = {}) {
  const bytes = docx([], { paragraphs });
  const fast = open(bytes, options),
    full = open(bytes, options);
  cleanups.push(() => {
    fast.destroy();
    full.destroy();
  });
  return { fast, full };
}

const ids = (editor: DocxEditorInstance) => editor.surface!.session.paragraphIds();
function lengthOf(editor: DocxEditorInstance, index: number) {
  const id = ids(editor)[index]!;
  const body = editor.surface!.session.part().root.children[0]!;
  const node = body.kind === 'body' ? body.children.find((child) => child.id === id) : undefined;
  if (node?.kind !== 'paragraph') throw Error('missing paragraph');
  return paragraphOffsetIndex(node).length;
}

function select(
  editor: DocxEditorInstance,
  [a, x]: readonly [number, number],
  [b, y]: readonly [number, number],
  reverse: boolean
) {
  const from = { paragraphId: ids(editor)[a]!, offset: x },
    to = { paragraphId: ids(editor)[b]!, offset: y };
  editor.surface!.setSelection(reverse ? { anchor: to, head: from } : { anchor: from, head: to });
}

// The complete dry run, as before the scoped preview, on a separate editor and part.
// One spy per test observes the scoped answer and turns it off for this call.
const original = scoped.pictureRangeRefusal;
let scope: ReturnType<typeof spyOn<typeof scoped, 'pictureRangeRefusal'>>;
beforeEach(() => {
  scope = spyOn(scoped, 'pictureRangeRefusal');
});
afterEach(() => scope.mockRestore());
function complete(editor: DocxEditorInstance) {
  scope.mockImplementation(() => undefined);
  try {
    return editor.canExecuteImageCommand(insert);
  } finally {
    scope.mockImplementation(original);
    scope.mockClear();
  }
}

describe('formatted text between the ends of a picture replacement', () => {
  test('agrees with the complete dry run in both directions and previews at most three edits', () => {
    // Paragraph 0 is the fixture's first paragraph. The caption is second to last.
    const count = 48;
    const body =
      heading + Array.from({ length: count }, (_, i) => middle(i)).join('') + caption + styled;
    const { fast, full } = editors(body);
    const last = ids(fast).length - 1;
    const ops = spyOn(preview, 'previewRangeDeletion');
    cleanups.push(() => ops.mockRestore());
    let refused = 0,
      allowed = 0;
    const starts = [
      [0, 0],
      [0, 3],
      [1, 0],
      [1, 4],
      [3, 2],
    ] as const;
    for (const end of [last - 1, last, last - 3]) {
      for (const start of starts) {
        for (let y = 0; y <= lengthOf(fast, end); y++) {
          for (const reverse of [false, true]) {
            select(fast, start, [end, y], reverse);
            select(full, start, [end, y], reverse);
            ops.mockClear();
            scope.mockClear();
            const actual = fast.canExecuteImageCommand(insert);
            const previewed = ops.mock.calls.reduce((n, [, list]) => n + list.length, 0);
            const answered = scope.mock.results.some(
              (result) => result.type === 'return' && result.value !== undefined
            );
            const expected = complete(full);
            expect({ start, end, y, reverse, actual }).toEqual({
              start,
              end,
              y,
              reverse,
              actual: expected,
            });
            // Whole-body selections use their own proof. All others take this path.
            if (!(start[0] === 0 && start[1] === 0 && end === last)) {
              expect({ start, end, y, answered }).toEqual({ start, end, y, answered: true });
              expect(previewed).toBeLessThanOrEqual(3);
            }
            if (expected.ok) allowed++;
            else refused++;
          }
        }
      }
    }
    expect(allowed).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  });

  test('the complete dry run previews every selected paragraph without the scoped answer', () => {
    const { full } = editors(
      Array.from({ length: 40 }, (_, i) => middle(i)).join('') + caption + p(run('end'))
    );
    const ops = spyOn(preview, 'previewRangeDeletion');
    cleanups.push(() => ops.mockRestore());
    select(full, [1, 1], [ids(full).length - 2, 4], false);
    expect(complete(full).ok).toBe(false);
    expect(ops.mock.calls.reduce((n, [, list]) => n + list.length, 0)).toBeGreaterThan(40);
  });

  test('unsupported formatting keeps the complete plan', () => {
    const unsupported = [
      // w:vanish (§17.3.2.41), w:specVanish (§17.3.2.36), w:webHidden (§17.3.2.44).
      p(run('x', '<w:vanish/>')),
      p(run('x', '<w:specVanish/>')),
      p(run('x', '<w:webHidden/>')),
      // w:rPrChange (§17.13.5.31) and w:pPrChange (§17.13.5.29).
      p(run('x', '<w:b/><w:rPrChange w:id="1" w:author="A"><w:rPr/></w:rPrChange>')),
      p(run('x'), '<w:jc w:val="left"/><w:pPrChange w:id="2" w:author="A"><w:pPr/></w:pPrChange>'),
      // A section mark (w:sectPr, §17.6.18) and a frame (w:framePr, §17.3.1.11).
      p(run('x'), '<w:sectPr/>'),
      p(run('x'), '<w:framePr w:w="100"/>'),
      // A numbering revision (§17.13.5.19) and a paragraph mark revision (§17.13.5.20).
      p(
        run('x'),
        '<w:numPr><w:numId w:val="1"/><w:ins w:id="3" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:numPr>'
      ),
      p(run('x'), '<w:rPr><w:ins w:id="4" w:author="A" w:date="2026-01-01T00:00:00Z"/></w:rPr>'),
      p(run('x', '<w:b/>') + '<w:r><w:rPr><w:b/></w:rPr></w:r>'),
      p('<w:r><w:rPr><w:b/></w:rPr><w:tab/><w:t>x</w:t></w:r>'),
    ];
    for (const blocked of unsupported) {
      const lines = Array.from({ length: 40 }, (_, i) => middle(i));
      lines[20] = blocked;
      const { fast, full } = editors(lines.join('') + caption + p(run('end')));
      for (const y of [2, 4, 5]) {
        for (const reverse of [false, true]) {
          select(fast, [1, 1], [ids(fast).length - 2, y], reverse);
          select(full, [1, 1], [ids(full).length - 2, y], reverse);
          scope.mockClear();
          const actual = fast.canExecuteImageCommand(insert);
          expect(scope.mock.results.map((result) => result.value)).toEqual([undefined]);
          expect({ blocked, y, actual }).toEqual({ blocked, y, actual: complete(full) });
        }
      }
    }
  });

  test('suggesting, viewing, protection and editable field results do not use the scoped answer', () => {
    const lines = Array.from({ length: 40 }, (_, i) => middle(i)).join('') + caption + styled;
    const settings = {
      parts: {
        'word/settings.xml': strToU8(
          '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
            '<w:documentProtection w:edit="readOnly" w:enforcement="1"/></w:settings>'
        ),
      },
      types:
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      extraRels:
        '<Relationship Id="rSet" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>',
    };
    const cases: [string, DocxEditorInstance, DocxEditorInstance][] = [];
    for (const mode of ['suggesting', 'viewing'] as const) {
      const { fast, full } = editors(lines);
      for (const editor of [fast, full]) {
        expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
      }
      cases.push([mode, fast, full]);
    }
    const editable = editors(lines, { fieldResults: 'editable' });
    cases.push(['editable fields', editable.fast, editable.full]);
    const bytes = docx([], { paragraphs: lines, ...settings });
    const fast = open(bytes),
      full = open(bytes);
    cleanups.push(() => {
      fast.destroy();
      full.destroy();
    });
    cases.push(['protected', fast, full]);
    for (const [name, fast, full] of cases) {
      for (const reverse of [false, true]) {
        select(fast, [1, 1], [ids(fast).length - 2, 4], reverse);
        select(full, [1, 1], [ids(full).length - 2, 4], reverse);
        scope.mockClear();
        const actual = fast.canExecuteImageCommand(insert);
        expect({ name, scoped: scope.mock.results.some((r) => r.value !== undefined) }).toEqual({
          name,
          scoped: false,
        });
        expect({ name, actual }).toEqual({ name, actual: complete(full) });
      }
    }
    expect(cases.find(([name]) => name === 'protected')![1].canExecuteImageCommand(insert).ok).toBe(
      false
    );
  });

  test('an allowed scoped answer matches the insert, and a refusal matches the write', async () => {
    const lines = Array.from({ length: 40 }, (_, i) => middle(i)).join('') + caption + styled;
    for (const [y, ok] of [
      [3, true],
      [4, false],
    ] as const) {
      const { fast } = editors(lines);
      select(fast, [1, 2], [ids(fast).length - 2, y], true);
      const can = fast.canExecuteImageCommand(insert);
      expect(can.ok).toBe(ok);
      const result = await fast.executeImageCommand(insert);
      if (ok) expect(result as object).toEqual({ ok: true, changed: true });
      else expect(result as object).toEqual(can);
    }
  });
});

test('Select All with a break and a table skips the deletion preview and still accepts the picture', async () => {
  const cell = '<w:tc>' + p(run('Cell')) + '</w:tc>';
  const body =
    p(run('Start') + '<w:r><w:br w:type="page"/></w:r>') +
    '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
    ('<w:tr>' + cell + '</w:tr>').repeat(40) +
    '</w:tbl>' +
    p(run('End'));
  const { fast, full } = editors(body);
  const ops = spyOn(preview, 'previewRangeDeletion');
  cleanups.push(() => ops.mockRestore());
  fast.surface!.selectAll();
  const answer = fast.canExecuteImageCommand(insert);
  expect(answer).toEqual({ ok: true });
  expect(ops).not.toHaveBeenCalled();
  full.surface!.selectAll();
  expect(await full.executeImageCommand(insert)).toMatchObject({ ok: true, changed: true });
  expect(ids(full)).toHaveLength(1);
  expect(full.exec({ type: 'undo' }).ok).toBe(true);
  expect(ids(full)).toEqual(ids(fast));
});
