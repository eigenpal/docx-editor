// Raw `afterNodeId` inserts (issue 2249). A tracked `insertDrawing` or an `insertEmbeddedObject`
// with `afterNodeId` puts its `w:ins` (ECMA-376 Part 1, 17.13.5.18) right after the run or
// tracked change that holds the node, in that node's container. The anchor's end must be the
// offset. The point must be outside every complex field (`w:fldChar`, 17.16.18) and
// `w:fldSimple` (17.16.19), and no content control above it may lock its content (`w:lock`,
// 17.5.2.23) or bind it to data (`w:dataBinding`, 17.5.2.6). Each test removes one check.
import { describe, expect, test } from 'bun:test';
import { findNode } from '../package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { applyTreeOp, type TreeDocOp } from '../store/tree-ops.ts';
import { paragraphOffsetIndex } from '../store/tree-op-segments.ts';
import { insertAnchorOf } from '../store/tree-op-embedded-object.ts';
import {
  embeddedObjectNode,
  openStore,
  PNG,
  R,
  walkNodes,
  zipDoc,
} from './canonical-primitive-journal-coverage-support.ts';

const OBJECT =
  '<w:object w:dxaOrig="2400" w:dyaOrig="1200">' +
  '<v:shape id="_x0000_i1025" type="#_x0000_t75" style="width:120pt;height:60pt" o:ole="">' +
  '<v:imagedata r:id="rId14" o:title="Object"/></v:shape>' +
  '<o:OLEObject Type="Embed" ProgID="Package" ShapeID="_x0000_i1025" DrawAspect="Icon" ' +
  'ObjectID="_1000000001" r:id="rId16"/></w:object>';
const FIELD =
  '<w:r><w:t>a</w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  '<w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
const revision = { author: 'X', date: '2000-01-01T00:00:00Z' };

/** A body with the object to copy in its first paragraph, then `body`. */
function open(body: string) {
  const store = openStore(
    zipDoc({
      body: `<w:p><w:r>${OBJECT}</w:r></w:p>${body}<w:sectPr/>`,
      extraXmlns:
        'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"',
      defaults:
        '<Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.oleObject"/>',
      rels:
        `<Relationship Id="rId14" Type="${R}/image" Target="media/image1.png"/>` +
        `<Relationship Id="rId16" Type="${R}/oleObject" Target="embeddings/oleObject1.bin"/>`,
      extraBytes: {
        'word/media/image1.png': PNG,
        'word/embeddings/oleObject1.bin': new Uint8Array(16),
      },
    })
  );
  const part = store.bodyStore().part;
  const nodes: OoxmlNode[] = [];
  walkNodes(part.root, (node) => nodes.push(node));
  const paragraphs = nodes.filter((node) => node.kind === 'paragraph');
  return { store, part, nodes, target: paragraphs[1]!, object: embeddedObjectNode(store) };
}
type Opened = ReturnType<typeof open>;
const named = (opened: Opened, localName: string, index = 0) =>
  opened.nodes.filter((node) => node.kind !== 'textValue' && node.localName === localName)[index]!;

/** The end offset of the anchor of `after` in the target paragraph, or 0 when it has none. */
function endOf(opened: Opened, after: string): number {
  const anchor = insertAnchorOf(opened.part, after);
  const span = anchor ? paragraphOffsetIndex(opened.target as never).spanOf(anchor) : null;
  return span?.end ?? 0;
}

function insert(opened: Opened, after: string, offset = endOf(opened, after)): TreeDocOp {
  return {
    op: 'insertEmbeddedObject',
    paragraphId: opened.target.id,
    offset,
    object: opened.object,
    revision,
    afterNodeId: after,
  };
}
const reason = (part: OoxmlPart, op: TreeDocOp) => {
  const result = applyTreeOp(part, op);
  return result.ok ? 'ok' : result.reason;
};

describe('accepted anchors', () => {
  test('a run in the paragraph, and a run in an unlocked control', () => {
    const plain = open('<w:p><w:r><w:t>ab</w:t></w:r></w:p>');
    expect(reason(plain.part, insert(plain, named(plain, 't').id))).toBe('ok');
    const control = open(
      '<w:p><w:sdt><w:sdtPr/><w:sdtContent><w:r><w:t>ab</w:t></w:r></w:sdtContent></w:sdt></w:p>'
    );
    expect(reason(control.part, insert(control, named(control, 't').id))).toBe('ok');
  });

  test('a struck run: the insert goes after its w:del, the swap shape', () => {
    const opened = open(
      '<w:p><w:del w:id="9" w:author="A"><w:r><w:delText>ab</w:delText></w:r></w:del>' +
        '<w:r><w:t>cd</w:t></w:r></w:p>'
    );
    expect(reason(opened.part, insert(opened, named(opened, 'delText').id))).toBe('ok');
  });
});

describe('content controls that lock or bind the container', () => {
  const inControl = (properties: string) =>
    `<w:p><w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent><w:r><w:t>ab</w:t></w:r>` +
    '</w:sdtContent></w:sdt></w:p>';
  for (const lock of ['contentLocked', 'sdtContentLocked'])
    test(lock, () => {
      const opened = open(inControl(`<w:lock w:val="${lock}"/>`));
      expect(reason(opened.part, insert(opened, named(opened, 't').id))).toBe('locked');
    });

  test('a locked block control around the paragraph', () => {
    const opened = open(
      '<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>' +
        '<w:p><w:r><w:t>ab</w:t></w:r></w:p></w:sdtContent></w:sdt>'
    );
    expect(reason(opened.part, insert(opened, named(opened, 't').id))).toBe('locked');
  });

  test('a data-bound control', () => {
    const opened = open(
      inControl(
        '<w:dataBinding w:xpath="/a" w:storeItemID="{00000000-0000-0000-0000-000000000000}"/>'
      )
    );
    expect(reason(opened.part, insert(opened, named(opened, 't').id))).toBe('bound');
  });
});

describe('fields', () => {
  const cases = [
    ['after the begin run', (o: Opened) => named(o, 'fldChar', 0).id],
    ['after the instruction run', (o: Opened) => named(o, 'instrText').id],
    ['after the separate run', (o: Opened) => named(o, 'fldChar', 1).id],
    ['after a result run', (o: Opened) => named(o, 't', 1).id],
  ] as const;
  for (const [name, pick] of cases)
    test(name, () => {
      const opened = open(`<w:p>${FIELD}</w:p>`);
      expect(reason(opened.part, insert(opened, pick(opened)))).toBe('field-result-unsupported');
    });

  test('after the end run: outside the field', () => {
    const opened = open(`<w:p>${FIELD}</w:p>`);
    expect(reason(opened.part, insert(opened, named(opened, 'fldChar', 2).id))).toBe('ok');
  });

  test('a run in a w:fldSimple', () => {
    const opened = open(
      '<w:p><w:r><w:t>a</w:t></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r>' +
        '</w:fldSimple></w:p>'
    );
    expect(reason(opened.part, insert(opened, named(opened, 't', 1).id))).toBe(
      'field-result-unsupported'
    );
  });

  test('a field that the previous paragraph opens', () => {
    const opened = open(
      '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>' +
        '<w:p><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
    );
    // The paragraph that holds the result is the second one after the object's.
    const paragraphs = opened.nodes.filter((node) => node.kind === 'paragraph');
    const second = { ...opened, target: paragraphs[2]! };
    expect(reason(opened.part, insert(second, named(opened, 't').id))).toBe(
      'field-result-unsupported'
    );
  });
});

describe('anchors that are not a run of the paragraph', () => {
  test('a run of another paragraph', () => {
    const opened = open('<w:p><w:r><w:t>ab</w:t></w:r></w:p><w:p><w:r><w:t>cd</w:t></w:r></w:p>');
    const other = named(opened, 't', 1).id;
    expect(reason(opened.part, insert(opened, other, 2))).toBe('invalid-range');
  });

  test('a node of another part', () => {
    const opened = open('<w:p><w:r><w:t>ab</w:t></w:r></w:p>');
    expect(reason(opened.part, insert(opened, '/word/header1.xml#0.0.0', 2))).toBe('invalid-range');
  });

  test('a hyperlink, a paragraph property, and the paragraph itself', () => {
    const opened = open(
      '<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:hyperlink w:anchor="x"><w:r><w:t>ab</w:t></w:r>' +
        '</w:hyperlink></w:p>'
    );
    for (const after of [named(opened, 'hyperlink').id, named(opened, 'pPr').id, opened.target.id])
      expect(reason(opened.part, insert(opened, after, 2))).toBe('invalid-range');
  });

  test('a run in a w:moveFrom', () => {
    const opened = open(
      '<w:p><w:moveFrom w:id="9" w:author="A"><w:r><w:delText>ab</w:delText></w:r></w:moveFrom>' +
        '<w:r><w:t>cd</w:t></w:r></w:p>'
    );
    expect(reason(opened.part, insert(opened, named(opened, 'delText').id, 2))).toBe(
      'invalid-range'
    );
  });

  test('an offset that is not the end of the anchor', () => {
    const opened = open('<w:p><w:r><w:t>abc</w:t></w:r></w:p>');
    const after = named(opened, 't').id;
    expect(reason(opened.part, insert(opened, after, endOf(opened, after) - 1))).toBe(
      'invalid-range'
    );
  });
});

test('a tracked-only anchor: insertDrawing without a revision refuses afterNodeId', () => {
  const opened = open('<w:p><w:r><w:t>ab</w:t></w:r></w:p>');
  const drawing = opened.nodes.find((node) => node.kind === 'drawing');
  const after = named(opened, 't').id;
  const op = {
    op: 'insertDrawing',
    paragraphId: opened.target.id,
    offset: endOf(opened, after),
    drawing: drawing ?? (findNode(opened.part, opened.object.id) as never),
    afterNodeId: after,
  } as TreeDocOp;
  expect(reason(opened.part, op)).toBe('invalid-property-value');
});
