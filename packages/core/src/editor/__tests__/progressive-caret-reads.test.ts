// A body w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) past the opening pages.
// w:del (CT_RunTrackChange, §17.13.5.14) carries w:delText (CT_Text,
// §17.3.3.7). A w:tab (CT_Empty, §17.3.3.32) takes one offset.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { findNode } from '../../store/package/ooxml-edit.ts';
import { paragraphOffsetIndex } from '../../store/store/tree-op-segments.ts';
import { documentOrder } from '../../layout/document-order.ts';
import { createBodySelection } from '../surface-body-selection.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { closeOpeningRanges, mountOpeningRange } from './progressive-range-edit-fixture.ts';
import {
  pendingCaretText,
  pendingLeftToRight,
  pendingRangeTexts,
} from '../surface-pending-range.ts';

afterEach(closeOpeningRanges);

for (const count of [1, 128]) {
  test(`opening caret validates each run once (${count} preceding runs)`, () => {
    const deletion =
      '<w:del w:id="7" w:author="Reviewer"><w:r><w:delText>😀</w:delText><w:tab/></w:r></w:del>';
    const next = '<w:del w:id="8" w:author="Reviewer"><w:r><w:delText>x</w:delText></w:r></w:del>';
    const runs = '<w:r><w:t>a</w:t></w:r>'.repeat(count);
    const read = readOoxmlPart(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        '<w:p>' +
        runs +
        deletion +
        next +
        '<w:r><w:t>b</w:t></w:r></w:p></w:body></w:document>',
      { name: '/word/document.xml', contentType: 'application/xml' }
    );
    if (!read.ok) throw new Error(read.reason);
    const root = read.part.root;
    if (root.kind !== 'document') throw new Error('document');
    const body = root.children[0];
    if (body?.kind !== 'body') throw new Error('body');
    const para = body.children[0];
    if (para?.kind !== 'paragraph') throw new Error('paragraph');
    let reads = 0;
    const paragraph = {
      ...para,
      children: para.children.map((child) =>
        child.kind !== 'run'
          ? child
          : new Proxy(child, {
              get(target, key, receiver) {
                if (key === 'children') reads++;
                return Reflect.get(target, key, receiver);
              },
            })
      ),
    };
    const part: OoxmlPart = {
      ...read.part,
      root: { ...root, children: [{ ...body, children: [paragraph] }] },
    };
    expect(findNode(part, para.id)).toBe(paragraph);
    paragraphOffsetIndex(paragraph);
    reads = 0;
    expect(pendingCaretText(part, undefined, paragraph.id, true)).toEqual({
      text: 'a'.repeat(count) + '😀\txb',
      deleted: [{ start: count, end: count + 4 }],
    });
    expect(reads).toBe(count + 1);
    expect(pendingCaretText(part, undefined, paragraph.id, false)).toBeNull();
  });
}

// A w:tc (CT_Tc, §17.4.65) with w:tcPr (CT_TcPr, §17.4.69) can merge
// vertically through w:vMerge (CT_VMerge, §17.4.84). A w:tr (CT_Row,
// §17.4.78) with w:trPr (CT_TrPr, §17.4.81) can hide a row. Leave these cells to layout.
test('cell and row properties keep the layout check for an opening caret', () => {
  for (const [row, cell] of [
    ['', '<w:tcPr><w:vMerge w:val="restart"/></w:tcPr>'],
    ['<w:trPr/>', ''],
  ] as const) {
    const table =
      '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr>' +
      row +
      '<w:tc>' +
      cell +
      '<w:p><w:r><w:t>abc</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const surface = mountOpeningRange(docx(table + '<w:sectPr/>'));
    const { session } = surface;
    const id = session.paragraphIds()[0]!;
    expect(pendingCaretText(session.part(), undefined, id)).toBeNull();
  }
});

test('opening caret reads stay bounded and follow the package and review view', () => {
  const body = '<w:p><w:r><w:t>Start</w:t></w:r></w:p>'.repeat(1024);
  const end =
    '<w:p><w:del w:id="7" w:author="Reviewer"><w:r><w:delText>End</w:delText></w:r></w:del></w:p>';
  const surface = mountOpeningRange(docx(body + end + '<w:sectPr/>'));
  const { session } = surface;
  const ids = session.paragraphIds();
  const prefix = documentOrder(surface.layout());
  const head = { paragraphId: ids[1024]!, offset: 0 };
  expect(prefix.length).toBeLessThan(960);
  let reads = 0;
  let revision = session.packageRevision();
  let displayMode: 'original' | 'all-markup' = 'all-markup';
  const observed: typeof session = Object.create(session, {
    currentPackage: {
      value: () => {
        reads++;
        return session.currentPackage();
      },
    },
    packageRevision: { value: () => revision },
    paragraphIdsIn: {
      value: () => {
        throw new Error('a collapsed caret does not need the body order');
      },
    },
  });
  const selection = createBodySelection({
    session: observed,
    revisionView: () => ({ displayMode, authorFilter: undefined }),
    shared: false,
    owner: document.body,
    directBody: () => true,
    bodyStory: () => true,
    layout: () => surface.layout(),
    selection: () => ({ anchor: head, head }),
    order: () => prefix,
    select: () => {},
    flush: () => {},
    limit: () => prefix.length,
    complete: () => {
      throw new Error('unexpected complete layout');
    },
    snapshot: () => null,
    resume: () => {},
    visible: () => undefined,
  });

  selection.storeOrderedEdit(() => expect(selection.storeRangeTexts()).toBeNull());
  const read = () => selection.unplacedText(head.paragraphId);
  for (let i = 0; i < 4; i++) expect(read()).toBe('End');
  expect(reads).toBe(1);
  displayMode = 'original';
  expect(read()).toBeNull();
  expect(read()).toBeNull();
  expect(reads).toBe(2);
  displayMode = 'all-markup';
  expect(read()).toBe('End');
  revision++;
  expect(read()).toBe('End');
  expect(reads).toBe(4);
  for (let i = 960; i < 1024; i++) expect(selection.unplacedText(ids[i]!)).toBe('Start');
  expect(read()).toBe('End');
  expect(reads).toBe(4 + 64 + 1);
});

// A w:styles part (CT_Styles, ECMA-376 Part 1 §17.7.4.18) with w:caps
// (CT_OnOff, §17.3.2.5) can preserve caret offsets but change range text.
test('a range, a caret, and a motion share one style check and retain their own rules', () => {
  const part = (name: string, xml: string) => {
    const read = readOoxmlPart(xml, { name, contentType: 'application/xml' });
    if (!read.ok) throw new Error(read.reason);
    return read.part;
  };
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const doc = part(
    '/word/document.xml',
    '<w:document ' + ns + '><w:body><w:p><w:r><w:t>abc</w:t></w:r></w:p></w:body></w:document>'
  );
  const body = doc.root.kind === 'document' && doc.root.children[0];
  if (!body || body.kind !== 'body') throw new Error('missing body');
  const id = body.children[0]!.id;
  for (const [properties, range, caret, collapse] of [
    ['', true, true, true],
    ['<w:rtl/>', true, true, false],
    ['<w:caps/>', false, true, false],
    ['<w:caps/><w:vanish/>', false, false, false],
  ] as const) {
    const styles = part(
      '/word/styles.xml',
      '<w:styles ' +
        ns +
        '><w:style w:type="paragraph" w:styleId="Normal"><w:rPr>' +
        properties +
        '</w:rPr></w:style></w:styles>'
    );
    let reads = 0;
    const observed = {
      ...styles,
      root: new Proxy(styles.root, {
        get(target, key, receiver) {
          if (key === 'children') reads++;
          return Reflect.get(target, key, receiver);
        },
      }),
    };
    const texts = pendingRangeTexts({
      part: doc,
      styles: observed,
      storeOrder: [id],
      layoutOrder: [],
      anchorId: id,
      headId: id,
    });
    expect(texts?.get(id)).toBe(range ? 'abc' : undefined);
    expect(pendingCaretText(doc, observed, id)?.text).toBe(caret ? 'abc' : undefined);
    expect(pendingLeftToRight(doc, observed, id)).toBe(collapse);
    expect(reads).toBe(1);
  }
});
