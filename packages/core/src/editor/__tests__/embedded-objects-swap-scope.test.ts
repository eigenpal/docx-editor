// The scoped, cached tracked-swap check agrees with the full dry run (issue 2249). The swap
// deletes the run and inserts its copy (`w:del` and `w:ins`, ECMA-376 Part 1, 17.13.5.14 and
// 17.13.5.18). The scoped check reads only the paragraph and the properties of its ancestors:
// a hyperlink (17.16.22), a content control (17.5.2.29, 17.5.2.31) and its locks, a table
// cell, and field results (17.16.18, 17.16.19).
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { withFieldResultsMode } from '../../store/package/field-result-mode.ts';
import type { OoxmlNode, OoxmlPart } from '../../store/package/ooxml-tree.ts';
import { paragraphContainingNode } from '../../store/store/tree-op-nodes.ts';
import {
  fullSwapRefusal,
  trackedSwapDryRunCount,
  trackedSwapRefusal,
} from '../../store/store/tree-package-embedded-objects.ts';
import {
  docx,
  drawingObject,
  firstId,
  inField,
  open,
  picture,
  shape,
  vmlObject,
  vmlShape,
  wrapped,
} from './embedded-object-fixtures.ts';

const inControl = (properties: string, inner: string) =>
  `</w:r><w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent><w:r>${inner}</w:r></w:sdtContent></w:sdt><w:r>`;
const inRevision = (tag: 'ins' | 'del', author: string, inner: string) =>
  `</w:r><w:${tag} w:id="90" w:author="${author}" w:date="2000-01-01T00:00:00Z"><w:r>${inner}</w:r></w:${tag}><w:r>`;

const layouts: readonly [string, (t: string) => string[], { bare?: boolean; table?: boolean }][] = [
  ['mid-paragraph', (t) => [t], {}],
  ['paragraph start and end', (t) => [t], { bare: true }],
  ['hyperlink', (t) => [wrapped('<w:hyperlink w:anchor="a">', '</w:hyperlink>', t)], {}],
  [
    'content control',
    (t) => [wrapped('<w:sdt><w:sdtPr/><w:sdtContent>', '</w:sdtContent></w:sdt>', t)],
    {},
  ],
  ['content-locked control', (t) => [inControl('<w:lock w:val="contentLocked"/>', t)], {}],
  ['sdt-content-locked control', (t) => [inControl('<w:lock w:val="sdtContentLocked"/>', t)], {}],
  ['picture control', (t) => [inControl('<w:picture/>', t)], {}],
  ['before a DrawingML shape', (t) => [t, shape], {}],
  ['after a DrawingML shape', (t) => [shape, t], {}],
  ['before a VML shape', (t) => [t, vmlShape], {}],
  ['after a VML shape', (t) => [vmlShape, t], {}],
  ['atomic field result', (t) => [inField('INCLUDEPICTURE "a.png" \\d', t)], {}],
  ['editable field result', (t) => [inField('HYPERLINK "https://example.com"', t)], {}],
  ['table cell', (t) => [t], { table: true }],
  ['table cell, alone', (t) => [t], { bare: true, table: true }],
  ['own insertion', (t) => [inRevision('ins', 'Reviewer', t)], {}],
  ["another author's insertion", (t) => [inRevision('ins', 'Other', t)], {}],
  ['a deletion', (t) => [inRevision('del', 'Other', t)], {}],
];
const targets = [
  ['VML object', vmlObject()],
  ['DrawingML-only object', drawingObject],
  ['picture', picture],
] as const;

/** Every object and picture node id in `part`. */
function targetIds(part: OoxmlPart): string[] {
  const ids: string[] = [];
  const walk = (node: OoxmlNode) => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'drawing' || (node.kind === 'generic' && node.localName === 'object'))
      ids.push(node.id);
    else for (const child of node.children) walk(child);
  };
  walk(part.root);
  return ids;
}

describe('the scoped check agrees with the full dry run', () => {
  for (const [name, runs, options] of layouts)
    for (const [targetName, target] of targets)
      test(`${targetName}: ${name}`, () => {
        const editor = open(docx(runs(target), { ...options, header: runs(target) }));
        try {
          const pkg = editor.surface!.session.currentPackage();
          let checked = 0;
          for (const partName of ['/word/document.xml', '/word/header1.xml']) {
            const part = pkg.parts.get(partName)!;
            for (const id of targetIds(part))
              for (const mode of ['atomic', 'editable'] as const)
                for (const author of ['Reviewer', 'Other'])
                  withFieldResultsMode(mode, () => {
                    checked += 1;
                    expect(trackedSwapRefusal(part, id, author)).toBe(
                      fullSwapRefusal(part, id, author)
                    );
                  });
          }
          expect(checked).toBeGreaterThan(0);
        } finally {
          editor.destroy();
        }
      });
});

describe('the scoped check agrees with the full dry run in block containers', () => {
  const blocks: readonly [string, (p: string) => string][] = [
    ['block control', (p) => `<w:sdt><w:sdtPr/><w:sdtContent>${p}</w:sdtContent></w:sdt>`],
    [
      'content-locked block control',
      (p) =>
        `<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${p}</w:sdtContent></w:sdt>`,
    ],
    [
      'table in a block control',
      (p) =>
        '<w:sdt><w:sdtPr/><w:sdtContent><w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid>' +
        `<w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${p}</w:tc></w:tr></w:tbl>` +
        '</w:sdtContent></w:sdt><w:p/>',
    ],
  ];
  for (const [name, wrap] of blocks)
    for (const [targetName, target] of targets)
      test(`${targetName}: ${name}`, () => {
        const paragraph = `<w:p><w:r><w:t>a</w:t></w:r><w:r>${target}</w:r></w:p>`;
        const editor = open(docx([], { paragraphs: wrap(paragraph) }));
        try {
          const part = editor.surface!.session.currentPackage().parts.get('/word/document.xml')!;
          const ids = targetIds(part);
          expect(ids.length).toBe(1);
          for (const author of ['Reviewer', 'Other'])
            expect(trackedSwapRefusal(part, ids[0]!, author)).toBe(
              fullSwapRefusal(part, ids[0]!, author)
            );
        } finally {
          editor.destroy();
        }
      });
});

test('a field that an earlier paragraph leaves open: the whole part answers', () => {
  // A table cell: the first paragraph opens a field (`w:fldChar`, Part 1, 17.16.18). The second
  // holds a `w:fldSimple` (17.16.19) with an object, an `end`, and the target object, then a
  // field. In editable mode, the delete rewrites the `w:fldSimple` as a complex field, which
  // meets the field that the first paragraph opens.
  const field =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>';
  const cell =
    `<w:p>${field}</w:p>` +
    `<w:p><w:fldSimple w:instr=" DATE "><w:r>${vmlObject()}</w:r>` +
    `<w:r><w:fldChar w:fldCharType="end"/></w:r><w:r>${vmlObject()}</w:r><w:r><w:tab/></w:r>` +
    `</w:fldSimple>${field}<w:r>${vmlObject()}</w:r></w:p>`;
  const table =
    '<w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc>' +
    `<w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${cell}</w:tc></w:tr></w:tbl><w:p/>`;
  const editor = open(docx([], { bare: true, paragraphs: table }), { fieldResults: 'editable' });
  try {
    const part = editor.surface!.session.currentPackage().parts.get('/word/document.xml')!;
    let checked = 0;
    for (const object of editor.query({ type: 'embeddedObjects' }))
      for (const mode of ['atomic', 'editable'] as const)
        withFieldResultsMode(mode, () => {
          checked += 1;
          const id = object.drawingNodeId;
          expect(trackedSwapRefusal(part, id, 'Reviewer')).toBe(
            fullSwapRefusal(part, id, 'Reviewer')
          );
        });
    expect(checked).toBe(6);
  } finally {
    editor.destroy();
  }
});

describe('the cache follows the paragraph and its ancestors', () => {
  test('the same node id changes eligibility between revisions', () => {
    // A block-level control (`w:sdt`, Part 1, 17.5.2.29) around the object's paragraph.
    const block = `<w:sdt><w:sdtPr/><w:sdtContent><w:p><w:r>${vmlObject()}</w:r></w:p></w:sdtContent></w:sdt>`;
    const editor = open(docx([], { paragraphs: block }));
    try {
      const id = firstId(editor);
      const session = editor.surface!.session;
      const main = () => session.currentPackage().parts.get('/word/document.xml')!;
      const before = main();
      expect(trackedSwapRefusal(before, id, 'Reviewer')).toBeNull();
      // Lock the control: the paragraph keeps its node, and only an ancestor's properties
      // change. The cache must not answer from the unlocked revision.
      const control = editor.query({ type: 'contentControls' });
      expect(control.length).toBe(1);
      const locked = session.applyTreeOps([
        { op: 'setContentControlProperties', controlId: control[0]!.id, lock: 'contentLocked' },
      ]);
      expect(locked.committed).toBe(true);
      const after = main();
      expect(paragraphContainingNode(after, id)).toBe(paragraphContainingNode(before, id));
      const full = fullSwapRefusal(after, id, 'Reviewer');
      expect(full).not.toBeNull();
      expect(trackedSwapRefusal(after, id, 'Reviewer')).toBe(full);
    } finally {
      editor.destroy();
    }
  });

  test('an edit elsewhere keeps the answers of unchanged paragraphs', () => {
    const paragraphs = Array.from({ length: 50 }, () => `<w:p><w:r>${vmlObject()}</w:r></w:p>`);
    const editor = open(docx([], { paragraphs: paragraphs.join('') }));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      expect(editor.query({ type: 'embeddedObjects' }).length).toBe(50);
      const before = trackedSwapDryRunCount();
      expect(editor.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
      expect(editor.query({ type: 'embeddedObjects' }).length).toBe(50);
      // Only the edited paragraph, which holds no object, is new.
      expect(trackedSwapDryRunCount() - before).toBe(0);
    } finally {
      editor.destroy();
    }
  });
});
