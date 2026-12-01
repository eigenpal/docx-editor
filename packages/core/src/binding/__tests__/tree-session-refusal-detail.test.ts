// A refusal `detail` from the store reaches the binding `TreeApplyResult`: here the
// `EquationExpressionRejection` of a `setMathEquation` expression (ECMA-376 Part 1, 22.1.2.77).

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import {
  equationExpressionReplacementOmml,
  projectOmmlEquation,
  type OoxmlNode,
} from '../../store/index.ts';
import { openTreeSession } from '../tree-session.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_DOC =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT_NS}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL_NS}">` +
        `<Relationship Id="rId1" Type="${OFFICE_DOC}" Target="word/document.xml"/>` +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

function equations(node: OoxmlNode, found: OoxmlNode[] = []): OoxmlNode[] {
  if (node.kind === 'textValue') return found;
  if (node.kind === 'generic' && node.localName === 'oMath') found.push(node);
  for (const child of node.children) equations(child, found);
  return found;
}

test('the store refusal detail of an expression write reaches the binding result', () => {
  // The first equation's runs share a 12pt default size; the second has bare runs.
  const sized =
    '<m:r><w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/><w:i/>' +
    '<w:sz w:val="24"/></w:rPr><m:t>a</m:t></m:r>';
  const session = openTreeSession(
    docx(
      `<w:p><m:oMath>${sized}</m:oMath></w:p>` +
        '<w:p><m:oMath><m:r><m:t>b</m:t></m:r></m:oMath></w:p>'
    )
  );
  if (!session.ok) throw new Error(session.reason);
  const part = session.session.partFor({ kind: 'body' })!;
  const [first, second] = equations(part.root);
  const expression = projectOmmlEquation(first!)!.expression;
  // The check accepts the expression for the equation that it was read from.
  expect(equationExpressionReplacementOmml(expression, () => 'check', first!).ok).toBe(true);
  // The other equation has no 12pt default to carry over, so the store refuses the write.
  const result = session.session.applyTreeOps([
    { op: 'setMathEquation', equationId: second!.id, expression },
  ]);
  expect(result).toEqual({
    committed: false,
    rejected: true,
    opCount: 1,
    reason: 'invalid-property-value',
    detail: 'unwritable',
  });
});
