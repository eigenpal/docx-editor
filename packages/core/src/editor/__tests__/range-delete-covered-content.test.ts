// A range deletion removes everything it covers (issues 2301 and 2302).
//
// - A covered table of contents goes whole (`removeToc`): its field (`w:fldChar`, ECMA-376
//   Part 1, 17.16.18) spans paragraphs, so text deletions and joins inside it cannot remove it,
//   and the TOC guard refuses them. Before, Select All then Delete did nothing.
// - Content that paints no span takes model offsets after the painted text: an anchored drawing
//   (`wp:anchor`, 20.4.2.3) or a simple field with no result (`w:fldSimple`, 17.16.19). A
//   deletion to the painted end left it, and the joins moved it into the paragraph that stays.
// - A table with a vertically merged cell (`w:vMerge`, 17.4.84) goes whole, although the layout
//   leaves out the paragraph of the continued cell.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { detectBodyTocs, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { paragraphTextOf } from '../../store/store/tree-ops.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { stubReviewModule } from './review-test-module.ts';
import { fragmentCoverageOf } from '../surface-selection-ops.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { formattingAt } from '../surface-formatting.ts';
import { documentOrder } from '../../layout/document-order.ts';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const para = (inner: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${inner}</w:p>`;
const BEGIN =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-1" \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>';
const END = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const ENTRIES = para(BEGIN + run('Alpha 1'), 'TOC1') + para(run('Beta 1'), 'TOC1') + para(END);
const TOC_CONTROL = `<w:sdt><w:sdtPr><w:id w:val="7"/><w:docPartObj><w:docPartGallery w:val="Table of Contents"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>${para(run('Contents'), 'TOCHeading')}${ENTRIES}</w:sdtContent></w:sdt>`;

/** A floating shape anchored to its paragraph (`wp:anchor`), as a callout is. */
const ANCHORED_SHAPE =
  '<w:r><mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
  '<mc:Choice Requires="wps"><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
  'relativeHeight="2" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="column"><wp:posOffset>3600000</wp:posOffset></wp:positionH>' +
  '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
  '<wp:extent cx="635000" cy="254000"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/>' +
  '<wp:docPr id="31" name="Callout"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
  '<wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="635000" cy="254000"/></a:xfrm>' +
  '<a:prstGeom prst="rect"/></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing>' +
  '</mc:Choice><mc:Fallback><w:pict/></mc:Fallback></mc:AlternateContent></w:r>';

const cell = (inner: string, merge = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${merge}</w:tcPr>${para(inner)}</w:tc>`;
const MERGED_TABLE =
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr>${cell(run('Span'), '<w:vMerge w:val="restart"/>')}${cell(run('Q1'))}</w:tr>` +
  `<w:tr>${cell('', '<w:vMerge/>')}${cell(run('Q2'))}</w:tr></w:tbl>`;

const editors: DocxEditorInstance[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function mount(body: string, author?: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(body),
    ...(author ? { author, modules: [stubReviewModule()] } : {}),
  });
  editors.push(editor);
  return { editor, surface: editor.surface! };
}

const bodyXml = (editor: DocxEditorInstance) => serializeOoxmlPart(editor.surface!.session.part());

test('long forward and backward selections read only the formatting inside their endpoints', () => {
  const normal = para(run('Text'));
  const bold = para('<w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r>');
  const { surface } = mount(bold + normal.repeat(44) + MERGED_TABLE + normal.repeat(45) + bold);
  const layout = surface.layout();
  const order = documentOrder(layout);
  for (const [first, last] of [
    [1, 44],
    [2, order.length - 3],
    [order.length - 45, order.length - 2],
  ] as const) {
    const from = { paragraphId: order[first]!, offset: 1 };
    const to = { paragraphId: order[last]!, offset: 2 };
    for (const selection of [
      { anchor: from, head: to },
      { anchor: to, head: from },
    ]) {
      for (const readOnly of [undefined, (id: string) => id === from.paragraphId]) {
        const read = (ids: readonly string[]) =>
          formattingAt(
            layout,
            selection,
            undefined,
            undefined,
            undefined,
            ids,
            undefined,
            true,
            undefined,
            readOnly
          );
        expect(read(order)).toEqual(read(order.slice()));
      }
    }
  }
});

describe('Select All, then Delete', () => {
  // A w:bookmarkEnd (CT_MarkupRange, ECMA-376 Part 1 §17.13.6.1) can sit
  // between paragraphs. The following w:numPr (CT_NumPr, §17.3.1.19)
  // must leave with its paragraph, even across a w:br (CT_Br, §17.3.3.1).
  for (const type of ['page', 'column', 'textWrapping']) {
    test(`one deletion removes numbered paragraphs after a bookmark with a ${type} break`, () => {
      const body =
        para('<w:bookmarkStart w:id="1" w:name="intro"/>' + run('Title')) +
        '<w:bookmarkEnd w:id="1"/>' +
        para(
          '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' + run('Item')
        ) +
        para(run('Before') + `<w:r><w:br w:type="${type}"/></w:r>` + run('After')) +
        '<w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p><w:sectPr/>';
      const { editor, surface } = mount(body);
      const before = bodyXml(editor);
      const last = surface.session.paragraphIds().at(-1)!;
      const cleared = () => {
        expect(surface.session.paragraphIds()).toEqual([last]);
        expect(surface.session.bodyText()).toBe('');
        expect(bodyXml(editor)).not.toMatch(/w:(bookmarkStart|bookmarkEnd|numPr|br)\b/);
        expect(bodyXml(editor)).toContain('center');
        expect(bodyXml(editor)).toContain('sectPr');
      };
      surface.selectAll();
      surface.deleteBackward();
      cleared();
      surface.selectAll();
      expect(surface.state().selection.anchor).toEqual(surface.state().selection.head);
      surface.undo();
      expect(bodyXml(editor)).toBe(before);
      surface.redo();
      cleared();
    });
  }

  test('a break in the first paragraph still removes the enclosed bookmark and the numbered item', () => {
    const { editor, surface } = mount(
      para('<w:bookmarkStart w:id="1" w:name="title"/>' + run('Title') + '<w:r><w:br/></w:r>') +
        '<w:bookmarkEnd w:id="1"/>' +
        para('<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>' + run('Item')) +
        '<w:p/>'
    );
    const last = surface.session.paragraphIds().at(-1)!;
    surface.selectAll();
    surface.deleteForward();
    expect(surface.session.paragraphIds()).toEqual([last]);
    expect(bodyXml(editor)).not.toMatch(/w:(bookmarkStart|bookmarkEnd|numPr|br)\b/);
  });

  test('removes bookmarks ending between paragraphs and keeps the final mark through undo and redo', () => {
    const rows = Array.from(
      { length: 40 },
      (_, i) => `<w:tr>${cell(run('Cell ' + i))}</w:tr>`
    ).join('');
    const table = '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' + rows + '</w:tbl>';
    const marked = (i: number) =>
      para(`<w:bookmarkStart w:id="${i}" w:name="target${i}"/>` + run('Text ' + i)) +
      `<w:bookmarkEnd w:id="${i}"/>`;
    const { editor, surface } = mount(
      marked(1) + table + marked(2) + '<w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p><w:sectPr/>'
    );
    const before = bodyXml(editor);
    const original = surface.session.paragraphIds();
    surface.selectAll();
    const selected = surface.state().selection;
    const layout = surface.layout();
    const order = documentOrder(layout);
    const read = (ids: string[]) =>
      formattingAt(layout, selected, undefined, undefined, undefined, ids);
    expect(read(order)).toEqual(read(order.slice()));
    surface.deleteBackward();
    expect(surface.state().lastRejection).toBeNull();
    expect(surface.session.paragraphIds()).toEqual([original.at(-1)!]);
    expect(bodyXml(editor)).not.toContain('bookmark');
    expect(bodyXml(editor)).toContain('center');
    expect(bodyXml(editor)).toContain('sectPr');
    for (let turn = 0; turn < 2; turn++) {
      surface.undo();
      expect(bodyXml(editor)).toBe(before);
      expect(surface.state().selection).toEqual(selected);
      surface.redo();
      expect(surface.session.paragraphIds()).toEqual([original.at(-1)!]);
      expect(surface.session.bodyText()).toBe('');
    }
  });
  test('removes a table of contents control with the rest of the document', () => {
    const { editor, surface } = mount(para(run('Before')) + TOC_CONTROL + para(run('After')));
    const before = bodyXml(editor);
    surface.selectAll();
    expect(surface.deleteSelection()).toBe(true);
    expect(surface.state().lastRejection).toBeNull();
    expect(detectBodyTocs(surface.session.part())).toHaveLength(0);
    expect(surface.session.paragraphIds()).toHaveLength(1);
    expect(surface.session.bodyText()).toBe('');
    expect(bodyXml(editor)).not.toContain('<w:sdt>');

    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(bodyXml(editor)).toBe(before);
  });

  test('removes a table of contents field that no control holds', () => {
    const { surface } = mount(para(run('Before')) + ENTRIES + para(run('After')));
    surface.selectAll();
    expect(surface.deleteSelection()).toBe(true);
    expect(detectBodyTocs(surface.session.part())).toHaveLength(0);
    expect(surface.session.bodyText()).toBe('');
  });

  test('a range that ends inside the table of contents still refuses', () => {
    const { surface } = mount(para(run('Before')) + TOC_CONTROL + para(run('After')));
    const ids = surface.session.paragraphIds();
    const part = surface.session.part();
    const beta = ids.find((id) => paragraphTextOf(part, id) === 'Beta 1')!;
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 0 },
      head: { paragraphId: beta, offset: 2 },
    });
    surface.deleteSelection();
    expect(surface.state().lastRejection).toBe('the table of contents is generated and read-only');
    expect(detectBodyTocs(surface.session.part())).toHaveLength(1);
  });

  test('removes a table with a vertically merged cell', () => {
    const { editor, surface } = mount(para(run('Before')) + MERGED_TABLE + para(run('After')));
    surface.selectAll();
    expect(surface.deleteSelection()).toBe(true);
    expect(bodyXml(editor)).not.toContain('<w:tbl>');
    expect(surface.session.paragraphIds()).toHaveLength(1);
  });

  test('removes a simple field with no result at the end of a paragraph', () => {
    const { editor, surface } = mount(
      para(run('Date: ') + '<w:fldSimple w:instr="DATE"/>') + para(run('After'))
    );
    surface.selectAll();
    expect(surface.deleteSelection()).toBe(true);
    expect(bodyXml(editor)).not.toContain('fldSimple');
    expect(surface.session.bodyText()).toBe('');
  });
});

describe('a deleted range takes the anchored drawings in it', () => {
  test('a floating shape at the end of a covered paragraph goes with it', () => {
    const { editor, surface } = mount(
      para(run('Keep')) +
        para(run('Second')) +
        para(run('Anchors a callout.') + ANCHORED_SHAPE) +
        para(run('Last'))
    );
    const ids = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: ids[1]!, offset: 0 },
      head: { paragraphId: ids[3]!, offset: 4 },
    });
    expect(surface.deleteSelection()).toBe(true);
    expect(bodyXml(editor)).not.toContain('wp:anchor');
    expect(surface.session.bodyText()).toBe('Keep\n');

    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(bodyXml(editor)).toContain('wp:anchor');
  });

  test('a floating shape at the end of the last paragraph goes with a range that reaches it', () => {
    const { editor, surface } = mount(para(run('Keep')) + para(run('Tail') + ANCHORED_SHAPE));
    const ids = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 4 },
      head: { paragraphId: ids[1]!, offset: 4 },
    });
    expect(surface.deleteSelection()).toBe(true);
    expect(bodyXml(editor)).not.toContain('wp:anchor');
    expect(surface.session.bodyText()).toBe('Keep');
  });

  test('a range that stops before the shape keeps it', () => {
    const { editor, surface } = mount(para(run('Keep')) + para(run('Tail') + ANCHORED_SHAPE));
    const ids = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 4 },
      head: { paragraphId: ids[1]!, offset: 2 },
    });
    expect(surface.deleteSelection()).toBe(true);
    expect(bodyXml(editor)).toContain('wp:anchor');
  });
});

describe('the editor commands and the selection ends', () => {
  for (const type of ['deleteText', 'cut'] as const) {
    test(`exec ${type} after Select All removes a covered table of contents`, () => {
      const { editor, surface } = mount(para(run('Before')) + TOC_CONTROL + para(run('After')));
      surface.selectAll();
      expect(editor.exec({ type }).ok).toBe(true);
      expect(detectBodyTocs(surface.session.part())).toHaveLength(0);
      expect(surface.session.bodyText()).toBe('');
    });
  }

  test('typing over Select All replaces a covered table of contents', () => {
    const { editor, surface } = mount(para(run('Before')) + TOC_CONTROL + para(run('After')));
    surface.selectAll();
    expect(editor.exec({ type: 'insertText', text: 'New' }).ok).toBe(true);
    expect(detectBodyTocs(surface.session.part())).toHaveLength(0);
    expect(surface.session.bodyText()).toBe('New');
  });

  test('a document that starts with a table of contents field is emptied', () => {
    const { surface } = mount(ENTRIES + para(run('After')));
    surface.selectAll();
    surface.deleteSelection();
    expect(surface.state().lastRejection).toBeNull();
    expect(detectBodyTocs(surface.session.part())).toHaveLength(0);
    expect(surface.session.bodyText()).toBe('');
  });

  test('a range from the first entry past the table of contents removes it', () => {
    const { surface } = mount(para(run('Before')) + ENTRIES + para(run('After')));
    const ids = surface.session.paragraphIds();
    const part = surface.session.part();
    const first = ids.find((id) => paragraphTextOf(part, id) === 'Alpha 1')!;
    const after = ids.find((id) => paragraphTextOf(part, id) === 'After')!;
    surface.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: after, offset: 2 },
    });
    surface.deleteSelection();
    expect(surface.state().lastRejection).toBeNull();
    expect(detectBodyTocs(surface.session.part())).toHaveLength(0);
    expect(surface.session.bodyText()).toBe('Before\nter');
  });

  test('a content control around a vertically merged table goes with it', () => {
    const control = `<w:sdt><w:sdtPr><w:id w:val="9"/></w:sdtPr><w:sdtContent>${MERGED_TABLE}</w:sdtContent></w:sdt>`;
    const { editor, surface } = mount(para(run('Before')) + control + para(run('After')));
    surface.selectAll();
    surface.deleteSelection();
    expect(bodyXml(editor)).not.toContain('<w:sdt>');
    expect(bodyXml(editor)).not.toContain('<w:tbl>');
  });
});

describe('content past the painted end', () => {
  test('a cut copies the floating shape that it deletes', () => {
    const { editor, surface } = mount(
      para(run('Keep')) + para(run('Tail') + ANCHORED_SHAPE) + para(run('Z'))
    );
    const ids = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 2 },
      head: { paragraphId: ids[1]!, offset: 4 },
    });
    const flavours = surface.copyFlavours();
    expect(surface.deleteSelection()).toBe(true);
    expect(bodyXml(editor)).not.toContain('wp:anchor');
    expect(surface.pasteRich(flavours.text, flavours.html)).toBe(true);
    expect(bodyXml(editor)).toContain('wp:anchor');
  });

  test('hidden text at the end of a paragraph stays out of the deletion', () => {
    const hidden = '<w:r><w:rPr><w:vanish/></w:rPr><w:t>secret</w:t></w:r>';
    const { editor, surface } = mount(para(run('Keep')) + para(run('Tail') + hidden));
    const ids = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 4 },
      head: { paragraphId: ids[1]!, offset: 4 },
    });
    surface.deleteSelection();
    expect(bodyXml(editor)).toContain('secret');
  });
});

describe('a range inside one paragraph keeps the atoms past its painted end', () => {
  const body = () => para(run('Hello world') + ANCHORED_SHAPE);
  const selectWorld = (surface: ReturnType<typeof mount>['surface']) => {
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 6 },
      head: { paragraphId, offset: 11 },
    });
  };

  test('typing over the last word keeps the floating shape', () => {
    const { editor, surface } = mount(body());
    selectWorld(surface);
    expect(editor.exec({ type: 'insertText', text: 'there' }).ok).toBe(true);
    expect(bodyXml(editor)).toContain('wp:anchor');
    expect(surface.session.bodyText()).toBe('Hello there\uFFFC');
  });

  test('suggesting: typed text follows the struck word, before the shape', () => {
    const { editor, surface } = mount(body(), 'Reviewer');
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    selectWorld(surface);
    for (const text of ['X', 'Y', 'Z'])
      expect(editor.exec({ type: 'insertText', text }).ok).toBe(true);
    expect(surface.session.bodyText()).toBe('Hello worldXYZ\uFFFC');
  });
});

describe('more paragraph shapes', () => {
  test('a range from the end of the first paragraph keeps its floating shape', () => {
    const { editor, surface } = mount(para(run('Keep') + ANCHORED_SHAPE) + para(run('Tail')));
    const ids = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 4 },
      head: { paragraphId: ids[1]!, offset: 0 },
    });
    surface.deleteSelection();
    expect(bodyXml(editor)).toContain('wp:anchor');
    expect(surface.session.bodyText()).toBe('Keep\uFFFCTail');
  });

  test('a range from the start of the first paragraph takes its floating shape; a cut copies it', () => {
    const { editor, surface } = mount(para(run('Keep') + ANCHORED_SHAPE) + para(run('Tail')));
    const ids = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 0 },
      head: { paragraphId: ids[1]!, offset: 2 },
    });
    const flavours = surface.copyFlavours();
    surface.deleteSelection();
    expect(bodyXml(editor)).not.toContain('wp:anchor');
    expect(surface.session.bodyText()).toBe('il');
    expect(surface.pasteRich(flavours.text, flavours.html)).toBe(true);
    expect(bodyXml(editor)).toContain('wp:anchor');
  });

  test('a range from the middle of the first paragraph takes its floating shape; a cut copies it', () => {
    const { editor, surface } = mount(para(run('Keep') + ANCHORED_SHAPE) + para(run('Tail')));
    const ids = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 2 },
      head: { paragraphId: ids[1]!, offset: 2 },
    });
    const flavours = surface.copyFlavours();
    surface.deleteSelection();
    expect(bodyXml(editor)).not.toContain('wp:anchor');
    // A range from inside a paragraph keeps the edge paragraphs apart (#2400).
    expect(surface.session.bodyText()).toBe('Ke\nil');
    expect(surface.pasteRich(flavours.text, flavours.html)).toBe(true);
    expect(bodyXml(editor).match(/wp:anchor /g)).toHaveLength(1);
  });

  test('a copy from the painted end of the first paragraph leaves its floating shape out', () => {
    const { editor, surface } = mount(para(run('Keep') + ANCHORED_SHAPE) + para(run('Tail')));
    const ids = surface.session.paragraphIds();
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 4 },
      head: { paragraphId: ids[1]!, offset: 2 },
    });
    const flavours = surface.copyFlavours();
    surface.deleteSelection();
    expect(bodyXml(editor).match(/wp:anchor /g)).toHaveLength(1);
    expect(surface.pasteRich(flavours.text, flavours.html)).toBe(true);
    // The paste does not add a second shape.
    expect(bodyXml(editor).match(/wp:anchor /g)).toHaveLength(1);
  });

  // The begin field character alone in its own paragraph, which the layout leaves out.
  const OWN_BEGIN = para(BEGIN) + para(run('Alpha 1'), 'TOC1') + para(run('Beta 1') + END, 'TOC1');
  const rowToAfter = (surface: ReturnType<typeof mount>['surface']) => {
    const part = surface.session.part();
    const ids = surface.session.paragraphIds();
    const alpha = ids.find((id) => paragraphTextOf(part, id) === 'Alpha 1')!;
    const after = ids.find((id) => paragraphTextOf(part, id) === 'After')!;
    surface.setSelection({
      anchor: { paragraphId: alpha, offset: 0 },
      head: { paragraphId: after, offset: 2 },
    });
  };

  test('the delete command and the Delete key agree on a TOC whose begin paragraph is hidden', () => {
    const body = para(run('Before')) + OWN_BEGIN + para(run('After'));
    const keyed = mount(body);
    rowToAfter(keyed.surface);
    keyed.surface.deleteSelection();
    const command = mount(body);
    rowToAfter(command.surface);
    const can = command.editor.can({ type: 'deleteText' });
    const done = command.editor.exec({ type: 'deleteText' });
    expect(done.ok).toBe(can.ok);
    expect(command.surface.session.bodyText()).toBe(keyed.surface.session.bodyText());
    expect(detectBodyTocs(command.surface.session.part()).length).toBe(
      detectBodyTocs(keyed.surface.session.part()).length
    );
  });

  test('Select All removes a table of contents inside a table cell', () => {
    const table = `<w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${ENTRIES}</w:tc></w:tr></w:tbl>`;
    const { editor, surface } = mount(para(run('Before')) + table + para(run('After')));
    surface.selectAll();
    expect(editor.can({ type: 'deleteText' }).ok).toBe(editor.exec({ type: 'deleteText' }).ok);
    expect(surface.session.bodyText()).toBe('');
  });

  test('Select All in a document that holds only a table of contents', () => {
    const { editor, surface } = mount(TOC_CONTROL);
    surface.selectAll();
    const can = editor.can({ type: 'deleteText' });
    expect(editor.exec({ type: 'deleteText' }).ok).toBe(can.ok);
    expect(surface.session.paragraphIds().length).toBeGreaterThan(0);
  });
});

describe('a table of contents that shares paragraphs with other text', () => {
  // "Intro" + begin + first row, then "Pg" + end mark + "Heading": the field starts and ends
  // inside paragraphs that hold other text.
  const SHARED =
    para(run('Intro ') + BEGIN + run('Alpha 1')) + para(run('Pg') + END + run('Heading'));

  test('Select All removes it and the text around it', () => {
    const { editor, surface } = mount(SHARED + para(run('After')));
    const before = bodyXml(editor);
    surface.selectAll();
    expect(editor.can({ type: 'deleteText' })).toEqual({ ok: true });
    expect(editor.exec({ type: 'deleteText' }).ok).toBe(true);
    expect(detectBodyTocs(surface.session.part())).toHaveLength(0);
    expect(surface.session.bodyText()).toBe('');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(bodyXml(editor)).toBe(before);
  });

  test('a range from before it to the middle of the next paragraph keeps the rest', () => {
    const { surface } = mount(para(run('Before')) + SHARED + para(run('After')));
    const ids = surface.session.paragraphIds();
    const part = surface.session.part();
    const after = ids.find((id) => paragraphTextOf(part, id) === 'After')!;
    surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 3 },
      head: { paragraphId: after, offset: 2 },
    });
    surface.deleteSelection();
    expect(surface.state().lastRejection).toBeNull();
    expect(detectBodyTocs(surface.session.part())).toHaveLength(0);
    // A range from inside a paragraph keeps the edge paragraphs apart (#2400).
    expect(surface.session.bodyText()).toBe('Bef\nter');
  });

  test('a range that starts after "Intro" still refuses', () => {
    const { surface } = mount(para(run('Before')) + SHARED + para(run('After')));
    const ids = surface.session.paragraphIds();
    const part = surface.session.part();
    const intro = ids.find((id) => (paragraphTextOf(part, id) ?? '').startsWith('Intro'))!;
    const after = ids.find((id) => paragraphTextOf(part, id) === 'After')!;
    surface.setSelection({
      anchor: { paragraphId: intro, offset: 2 },
      head: { paragraphId: after, offset: 2 },
    });
    surface.deleteSelection();
    expect(surface.state().lastRejection).toBe('the table of contents is generated and read-only');
  });
});

test('suggesting: the copy of a cut leaves out the shape that the tracked deletion keeps', () => {
  const { editor, surface } = mount(
    para(run('Keep')) + para(run('Tail') + ANCHORED_SHAPE),
    'Reviewer'
  );
  const ids = surface.session.paragraphIds();
  const range = {
    from: { paragraphId: ids[0]!, offset: 2 },
    to: { paragraphId: ids[1]!, offset: 4 },
  };
  const part = surface.session.part();
  const order = surface.session.paragraphIds();
  const untracked = fragmentCoverageOf(surface.layout(), part, range.from, range.to, order);
  const tracked = fragmentCoverageOf(surface.layout(), part, range.from, range.to, order, true);
  expect(untracked!.endOffset).toBe(5);
  expect(tracked!.endOffset).toBe(4);
  expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  surface.setSelection({ anchor: range.from, head: range.to });
  surface.deleteSelection();
  expect(bodyXml(editor)).toContain('wp:anchor');
});
