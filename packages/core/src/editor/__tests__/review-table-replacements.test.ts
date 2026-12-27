// Pair only the revisions on the same side of the table boundary. A tracked
// paragraph mark lives in w:pPr (CT_PPr, ECMA-376 Part 1 §17.3.1.26) even
// though it follows the text. See w:ins and w:del on paragraph marks
// (CT_TrackChange, §§17.13.5.20, 17.13.5.15), rows (§§17.13.5.17, 17.13.5.12),
// and runs (CT_RunTrackChange, §§17.13.5.18, 17.13.5.14).
import { afterEach, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { openReviewEditor } from './replace-accepted-text-fixture.ts';
import { docx, p } from './table-command-plan-fixtures.ts';

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0).reverse()) dispose();
});

function mount(input: string | Uint8Array) {
  const { editor, destroy } = openReviewEditor(typeof input === 'string' ? docx(input) : input);
  disposers.push(destroy);
  return editor;
}

type Direction = 'ins' | 'del';
const change = (kind: Direction, id: number) => `<w:${kind} w:id="${id}" w:author="Ann"/>`;
const action = (kind: Direction) => (kind === 'del' ? 'delete' : 'insert');
const words = (kind: Direction) => {
  const text = kind === 'ins' ? 't' : 'delText';
  return `<w:${kind} w:id="1" w:author="Ann"><w:r><w:${text}>Keep</w:${text}></w:r></w:${kind}>`;
};
const table = (kind: Direction) =>
  '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr>' +
  `<w:trPr>${change(kind, 3)}</w:trPr><w:tc>${p('Cell')}</w:tc></w:tr></w:tbl>`;
const paragraph = (kind: Direction, contents: string) =>
  `<w:p><w:pPr><w:rPr>${change(kind, 2)}</w:rPr></w:pPr><w:r><w:t>First</w:t></w:r>${contents}</w:p>`;

const field = (text: string) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>' +
  `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${text}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

// w:fldChar (CT_FldChar, §17.16.18), w:fldSimple (CT_SimpleField, §17.16.19),
// w:hyperlink (CT_Hyperlink, §17.16.22), w:sdt (CT_SdtRun, §17.5.2.31)
// and w:lock (CT_Lock, §17.5.2.23).
const containers = {
  field,
  hyperlink: (text: string) => `<w:hyperlink w:anchor="target">${text}</w:hyperlink>`,
  'simple field': (text: string) => `<w:fldSimple w:instr="PAGE">${text}</w:fldSimple>`,
  'locked control': (text: string) =>
    '<w:sdt><w:sdtPr><w:id w:val="15"/><w:lock w:val="sdtContentLocked"/></w:sdtPr>' +
    `<w:sdtContent>${text}</w:sdtContent></w:sdt>`,
};
const cards = (editor: ReturnType<typeof mount>) => editor.getReviewItems({ placement: false });
const kinds = (editor: ReturnType<typeof mount>) =>
  cards(editor).map(({ item }) => item.kind === 'revision' && item.revisionKind);

for (const kind of ['ins', 'del'] as const) {
  const opposite = kind === 'ins' ? 'del' : 'ins';
  for (const [name, wrap] of Object.entries(containers)) {
    for (const decision of ['accept', 'reject'] as const) {
      test(`${decision} a table ${kind} beside a ${name} leaves the other decision pending`, async () => {
        const editor = mount(paragraph(kind, wrap(words(opposite))) + table(kind) + p('Last'));
        expect(kinds(editor).sort()).toEqual(['delete', 'insert']);
        const row = cards(editor).find(
          ({ item }) => item.kind === 'revision' && item.structuralChanges?.length
        )!;
        expect(row.item).toMatchObject({ revisionKind: action(kind) });
        const result =
          decision === 'accept'
            ? editor.acceptReviewItem(row.key)
            : editor.rejectReviewItem(row.key);
        expect(result).toMatchObject({ ok: true });
        expect(kinds(editor)).toEqual([action(opposite)]);
        const reopened = mount(new Uint8Array(await editor.save()));
        expect(kinds(reopened)).toEqual([action(opposite)]);
        const xml = serializeOoxmlPart(reopened.surface!.session.part());
        expect(xml).toContain('Keep');
        expect(xml.includes('<w:tbl>')).toBe((kind === 'ins') === (decision === 'accept'));
      });
    }
  }
  test(`a prior field does not separate a table ${kind} from adjacent plain text`, () => {
    const before = field('<w:r><w:t>1</w:t></w:r>');
    const editor = mount(paragraph(kind, before + words(opposite)) + table(kind) + p('Last'));
    expect(kinds(editor)).toEqual(['replace']);
  });
}

// Only the text next to the table can join its decision. Moving an endpoint
// during ordinary typing must preserve its original wrapper.
for (const kind of ['ins', 'del'] as const) {
  const opposite = kind === 'ins' ? 'del' : 'ins';
  for (const [name, wrap] of Object.entries(containers)) {
    test(`a ${name} after the leading ${kind} stays separate from the table`, async () => {
      const body =
        p('First') +
        table(kind) +
        '<w:p>' +
        words(kind).replace('w:id="1"', 'w:id="4"').replace('Keep', 'Lead') +
        wrap(words(opposite)) +
        '<w:r><w:t>End</w:t></w:r></w:p>';
      const editor = mount(body);
      const separate = () => expect(kinds(editor).sort()).toEqual(['delete', 'insert']);
      separate();
      const row = cards(editor).find(
        ({ item }) => item.kind === 'revision' && item.structuralChanges?.length
      );
      expect(row?.item).toMatchObject({ revisionKind: action(kind) });
      expect(editor.rejectReviewItem(row!.key)).toMatchObject({ ok: true });
      expect(kinds(editor)).toEqual([action(opposite)]);
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      separate();
      expect(editor.exec({ type: 'redo' }).ok).toBe(true);
      expect(kinds(mount(new Uint8Array(await editor.save())))).toEqual([action(opposite)]);
    });
  }

  test(`typing before a table ${kind} preserves both the plain and field decisions`, async () => {
    for (const [content, expected] of [
      [field(words(opposite)), ['delete', 'insert']],
      [field('<w:r><w:t>1</w:t></w:r>') + words(opposite), ['replace']],
    ] as const) {
      const editor = mount(paragraph(kind, content) + table(kind) + p('Last'));
      const surface = editor.surface!;
      const point = { paragraphId: surface.session.paragraphIds()[0]!, offset: 2 };
      expect(kinds(editor).sort()).toEqual(expected);
      surface.setSelection({ anchor: point, head: point });
      expect(editor.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
      expect(kinds(editor).sort()).toEqual(expected);
      expect(kinds(mount(new Uint8Array(await editor.save()))).sort()).toEqual(expected);
    }
  });
}

// A w:ins or w:del (CT_RunTrackChange, §§17.13.5.18, 17.13.5.14) can wrap a
// locked control. The next revision has a plain endpoint at the table.
for (const kind of ['ins', 'del'] as const) {
  const opposite = kind === 'ins' ? 'del' : 'ins';
  for (const side of ['before', 'after'] as const) {
    for (const sameId of [false, true]) {
      test(`a protected site inside a decision ${side} a table ${kind} stays separate (same ID: ${sameId})`, async () => {
        const protectedText = words(opposite).replace(/<w:r>.*<\/w:r>/, (run) =>
          containers['locked control'](run)
        );
        const plain = words(opposite)
          .replace('Keep', 'Plain')
          .replace('w:id="1"', `w:id="${sameId ? 1 : 5}"`);
        const far = words(opposite).replace('Keep', 'Far').replace('w:id="1"', 'w:id="8"');
        const lead = words(kind).replace('Keep', 'Lead').replace('w:id="1"', 'w:id="4"');
        const body =
          side === 'before'
            ? paragraph(kind, far + protectedText + plain) + table(kind) + p('Last')
            : p('First') + table(kind) + '<w:p>' + lead + plain + protectedText + far + '</w:p>';
        const editor = mount(body);
        expect(kinds(editor).sort()).toEqual(['delete', 'insert']);
        const row = cards(editor).find(
          ({ item }) => item.kind === 'revision' && item.structuralChanges?.length
        )!;
        expect(editor.rejectReviewItem(row.key)).toMatchObject({ ok: true });
        const reopened = mount(new Uint8Array(await editor.save()));
        expect(kinds(reopened)).toEqual([action(opposite)]);
        const xml = serializeOoxmlPart(reopened.surface!.session.part());
        for (const text of ['Far', 'Keep', 'Plain']) expect(xml).toContain(text);
      });
    }
  }
}

// w:commentReference (CT_Markup, §17.13.4.5) in its own w:r (CT_R,
// §17.3.2.25) anchors the comment. It contributes no paragraph text.
function commentAcrossTable(editor: ReturnType<typeof mount>, index: number) {
  const surface = editor.surface!;
  const ids = surface.session.paragraphIds();
  surface.setSelection({
    anchor: { paragraphId: ids[index]!, offset: 1 },
    head: { paragraphId: ids[index + 2]!, offset: 0 },
  });
  expect(editor.exec({ type: 'addComment', text: 'Why?' }).ok).toBe(true);
}

const revisions = (editor: ReturnType<typeof mount>) =>
  cards(editor).filter(({ item }) => item.kind === 'revision');

test('rejecting a commented paste removes the same text after reopening', async () => {
  const editor = mount(p('First') + p('Second') + p('Third'));
  editor.setEditingMode('suggesting');
  const surface = editor.surface!;
  const point = { paragraphId: surface.session.paragraphIds()[1]!, offset: 6 };
  surface.setSelection({ anchor: point, head: point });
  const html = '<table><tbody><tr><td>Cell</td></tr></tbody></table><p>After</p>';
  expect(editor.exec({ type: 'paste', html, text: 'Cell\nAfter' }).ok).toBe(true);
  commentAcrossTable(editor, 1);
  const reopened = mount(new Uint8Array(await editor.save()));
  for (const view of [editor, reopened]) {
    const changes = revisions(view);
    expect(changes).toHaveLength(1);
    expect(changes[0]!.item).toMatchObject({ revisionKind: 'insert', text: 'Cell\nAfter' });
    expect(view.rejectReviewItem(changes[0]!.key)).toMatchObject({ ok: true });
    expect(view.surface!.session.bodyText()).toBe('First\nSecond\nThird');
    expect(revisions(view)).toHaveLength(0);
  }
});

for (const kind of ['ins', 'del'] as const) {
  test(`a comment before an empty ${kind} mark keeps the table decision after reopening`, async () => {
    const body =
      p('First') + table(kind) + `<w:p><w:pPr><w:rPr>${change(kind, 2)}</w:rPr></w:pPr></w:p>`;
    const editor = mount(body);
    commentAcrossTable(editor, 0);
    const reopened = mount(new Uint8Array(await editor.save()));
    for (const view of [editor, reopened]) {
      expect(revisions(view)).toHaveLength(1);
      expect(revisions(view)[0]!.item).toMatchObject({
        revisionKind: action(kind),
        text: 'Cell\n',
      });
    }
  });
  test(`a comment run with field content still separates a table ${kind}`, () => {
    const mixed = '<w:r><w:commentReference w:id="3"/><w:fldChar w:fldCharType="begin"/></w:r>';
    const editor = mount(p('First') + table(kind) + '<w:p>' + mixed + words(kind) + '</w:p>');
    expect(revisions(editor)).toHaveLength(2);
  });
}

// A nested w:tr (CT_Row, §17.4.78) in w:tc (CT_Tc, §17.4.65) can have
// only a row-end marker. A blank preview does not identify a whole row.
for (const kind of ['ins', 'del'] as const) {
  for (const [name, content] of [
    ['empty cell', ''],
    ['simple field', '<w:fldSimple w:instr="PAGE"/>'],
    ['plain text', '<w:r><w:t>Inner</w:t></w:r>'],
  ] as const) {
    test(`a nested ${kind} row with ${name} leaves preceding changes pending`, async () => {
      const nested = table(kind).replace(p('Cell'), `<w:p>${content}</w:p>`);
      const before = paragraph(kind, words(kind));
      const outer =
        '<w:tbl><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc>' +
        before +
        nested +
        p('Tail') +
        '</w:tc></w:tr></w:tbl>';
      const editor = mount(outer + p('Last'));
      for (const view of [editor, mount(new Uint8Array(await editor.save()))]) {
        expect(kinds(view).sort()).toEqual([action(kind), 'structural']);
        const row = revisions(view).find(
          ({ item }) => item.kind === 'revision' && item.structuralChanges?.length
        )!;
        const result =
          kind === 'ins' ? view.rejectReviewItem(row.key) : view.acceptReviewItem(row.key);
        expect(result).toMatchObject({ ok: true });
        expect(kinds(view)).toEqual([action(kind)]);
        expect(serializeOoxmlPart(view.surface!.session.part())).toContain('Keep');
      }
    });
  }
}
