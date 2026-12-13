import { expect, test } from 'bun:test';
import type { OoxmlElement, OoxmlNode } from '../../store/package/ooxml-tree.ts';
import { applyTreeOp } from '../../store/index.ts';
import { readTableStructure, readTableStructureFresh } from '../semantic-table.ts';
import {
  inlineControlParagraph,
  tableInlineEdit,
  tableTextStructureUnchanged,
} from '../table-text-change.ts';
import { editableTableParagraph } from '../table-ordinary-paragraph.ts';
import { load, row, table } from './table-row-keep-fixtures.ts';

const source = () => {
  const part = load(table([row('First'), row('Second')]));
  const body = part.root.children.find((node) => node.kind === 'body') as OoxmlElement;
  return body.children.find((node) => node.kind === 'table') as OoxmlElement;
};

function changeFirst(
  root: OoxmlElement,
  name: string,
  change: (node: OoxmlElement) => OoxmlElement
): OoxmlElement {
  let done = false;
  const visit = (node: OoxmlNode): OoxmlNode => {
    if (done || node.kind === 'textValue') return node;
    if (node.localName === name) {
      done = true;
      return change(node);
    }
    const children = node.children.map(visit);
    return children.every((child, i) => child === node.children[i]) ? node : { ...node, children };
  };
  return visit(root) as OoxmlElement;
}

for (const name of ['tblPr', 'tblGrid', 'tr', 'tcPr', 'pPr']) {
  test(`table inline proof refuses changed ${name}`, () => {
    const before = source();
    const after = changeFirst(before, name, (node) => ({
      ...node,
      attributes: [...node.attributes],
    }));
    expect(tableTextStructureUnchanged(before, after)).toBe(false);
  });
}

test('table inline proof refuses changed paragraph membership', () => {
  const before = source();
  const after = changeFirst(before, 'tc', (node) => ({
    ...node,
    children: node.children.slice(0, -1),
  }));
  expect(tableTextStructureUnchanged(before, after)).toBe(false);
});

test('table inline proof preserves demoted paragraph properties', () => {
  const before = changeFirst(source(), 'pPr', (node) => ({ ...node, kind: 'generic' }));
  const after = changeFirst(before, 'pPr', (node) => ({ ...node, children: [] }));
  expect(tableTextStructureUnchanged(before, after)).toBe(false);
});

for (const content of [
  '<w:hyperlink><w:r><w:t>Link</w:t></w:r></w:hyperlink>',
  '<w:r><w:drawing/></w:r>',
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>',
  '<w:pPr><w:rPr><w:ins w:id="1"/></w:rPr></w:pPr>',
  '<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>',
]) {
  test(`table inline proof refuses nonordinary content: ${content}`, () => {
    const part = load(`<w:p>${content}</w:p>`);
    const body = part.root.children.find((node) => node.kind === 'body') as OoxmlElement;
    expect(editableTableParagraph(body.children[0]!)).toBe(false);
  });
}

test('reuse text in inline controls only when the control properties and run structure hold', () => {
  function control(content: string) {
    const part = load(
      '<w:p><w:sdt><w:sdtPr><w:id w:val="2"/><w:text/></w:sdtPr><w:sdtEndPr/><w:sdtContent><w:r><w:rPr/>' +
        content +
        '</w:r></w:sdtContent></w:sdt></w:p>'
    );
    const body = part.root.children.find((n) => n.kind === 'body')!;
    return body.children.find((n) => n.kind === 'paragraph')! as OoxmlElement;
  }
  const before = control('<w:t>text</w:t>');
  expect(inlineControlParagraph(before)).toBe(true);
  for (const name of ['sdtPr', 'sdtEndPr', 'rPr']) {
    const next = changeFirst(before, name, (node) => ({ ...node }));
    expect(inlineControlParagraph(next, before)).toBe(false);
  }
  for (const content of [
    '<w:br/>',
    '<w:drawing/>',
    '<w:fldChar w:fldCharType="begin"/>',
    '<w:footnoteReference w:id="3"/>',
  ]) {
    expect(inlineControlParagraph(control(content))).toBe(false);
  }
});

for (const mode of ['all-markup', 'original', 'proposed'] as const) {
  test(`tracked edits to a numbered cell keep the grid and reproject its content in ${mode}`, () => {
    const first =
      '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
      '<w:r><w:t>Label</w:t></w:r></w:p>';
    const part = load(table([row('start'), row('numbered', { first }), row('end')]));
    const tableOf = (doc: typeof part) =>
      doc.root.children
        .find((n) => n.kind === 'body')!
        .children.find((n) => n.kind === 'table')! as OoxmlElement;
    const before = tableOf(part);
    const grid = readTableStructure(before, 310, 0, undefined, mode)!;
    const paragraphId = grid.rows[1]!.cells[0]!.blocks[0]!.id;
    const revision = { author: 'Editor', date: '2026-01-01T00:00:00Z' };
    for (const op of [
      { op: 'insertText', paragraphId, offset: 1, text: 'X', revision },
      { op: 'deleteText', paragraphId, start: 1, end: 2, revision },
    ] as const) {
      const edited = applyTreeOp(part, op);
      if (!edited.ok) throw Error(edited.reason);
      const next = tableOf(edited.part);
      expect(tableTextStructureUnchanged(before, next)).toBe(true);
      expect(tableInlineEdit(before, next)).toBeNull();
      const updated = readTableStructure(next, 310, 0, undefined, mode)!;
      expect(updated.rows[0]).toBe(grid.rows[0]);
      expect(updated.rows[1]).not.toBe(grid.rows[1]);
      expect(updated).toEqual(readTableStructureFresh(next, 310, undefined, undefined, mode));
      const renumbered = changeFirst(next, 'numId', (node) => ({ ...node, attributes: [] }));
      expect(tableTextStructureUnchanged(before, renumbered)).toBe(false);
    }
  });
}
