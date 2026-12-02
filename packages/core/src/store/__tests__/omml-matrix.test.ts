// `m:m` (ECMA-376 Part 1, 22.1.2.60): projection of rows, column groups, and `m:mPr`, the
// refusals that keep the text fallback and the source, and the written matrix.

import { describe, expect, test } from 'bun:test';
import {
  OFFICE_MATH_NAMESPACE_URI,
  WML_NAMESPACE_URI,
  canonicalOoxmlFingerprint,
  equationExpressionToLinearMath,
  equationMatrixColumnJustification,
  projectOmmlEquation,
  readOoxmlPart,
  serializeOoxmlPart,
  type OoxmlGenericElementNode,
  type OoxmlNode,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { equationExpressionToOmml } from '../package/omml-equation.ts';
import { equationMatrixPropertyNodes } from '../package/omml-matrix.ts';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}">` +
      `<w:body>${body}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const cell = (content: string) => `<m:e>${content}</m:e>`;
const matrix = (properties: string, ...rows: string[][]) =>
  `<m:m>${properties ? `<m:mPr>${properties}</m:mPr>` : ''}` +
  rows.map((cells) => `<m:mr>${cells.map(cell).join('')}</m:mr>`).join('') +
  '</m:m>';
const columns = (...groups: [number, string][]) =>
  '<m:mcs>' +
  groups
    .map(
      ([count, justification]) =>
        `<m:mc><m:mcPr><m:count m:val="${count}"/><m:mcJc m:val="${justification}"/></m:mcPr></m:mc>`
    )
    .join('') +
  '</m:mcs>';
const parens = (content: string) => `<m:d><m:e>${content}</m:e></m:d>`;
const paragraph = (math: string) => `<w:p><m:oMath>${math}</m:oMath></w:p>`;
const TWO_BY_TWO = [
  [run('a'), run('b')],
  [run('c'), run('d')],
];

function oMathOf(part: OoxmlPart): OoxmlGenericElementNode {
  const find = (node: OoxmlNode): OoxmlGenericElementNode | null => {
    if (node.kind === 'generic' && node.localName === 'oMath') return node;
    if (node.kind === 'textValue') return null;
    for (const child of node.children) {
      const found = find(child);
      if (found) return found;
    }
    return null;
  };
  return find(part.root)!;
}

function expressionOf(math: string) {
  const projection = projectOmmlEquation(oMathOf(load(paragraph(math))));
  if (!projection) throw new Error('missing equation');
  return projection;
}

describe('m:m projection', () => {
  test('a matrix in a delimiter projects its rows, column groups, and default properties', () => {
    const projection = expressionOf(
      run('A=') + parens(matrix(columns([2, 'center']), ...TWO_BY_TWO))
    );
    expect(projection.fallbackText).toBe('A=(abcd)');
    const expression = projection.expression;
    if (expression.kind !== 'row') throw new Error(expression.kind);
    const delimiter = expression.items[1]!;
    if (delimiter.kind !== 'delimiter') throw new Error(delimiter.kind);
    expect(delimiter.items[0]).toEqual({
      kind: 'matrix',
      rows: [
        [
          { kind: 'text', value: 'a' },
          { kind: 'text', value: 'b' },
        ],
        [
          { kind: 'text', value: 'c' },
          { kind: 'text', value: 'd' },
        ],
      ],
      columns: [{ count: 2, justification: 'center' }],
      baseJustification: 'center',
      hidePlaceholders: false,
      rowSpacing: { rule: 0, value: 0 },
      columnGap: { rule: 0, value: 0 },
      minColumnWidth: 0,
    });
    // A matrix with default properties in parentheses has a compact spelling.
    expect(equationExpressionToLinearMath(expression)).toBe('A=(■(a&b@c&d))');
  });

  test('every m:mPr property projects, and writes back in schema order', () => {
    const properties =
      '<m:baseJc m:val="top"/><m:plcHide/><m:rSpRule m:val="3"/><m:cGpRule m:val="4"/>' +
      '<m:rSp m:val="240"/><m:cSp m:val="720"/><m:cGp m:val="3"/>' +
      columns([1, 'left'], [2, 'right']);
    const source = matrix(properties, [run('1'), run('2'), run('3')]);
    const expression = expressionOf(source).expression;
    if (expression.kind !== 'matrix') throw new Error(expression.kind);
    expect(expression).toMatchObject({
      columns: [
        { count: 1, justification: 'left' },
        { count: 2, justification: 'right' },
      ],
      baseJustification: 'top',
      hidePlaceholders: true,
      rowSpacing: { rule: 3, value: 240 },
      columnGap: { rule: 4, value: 3 },
      minColumnWidth: 720,
    });
    expect(
      [0, 1, 2, 3].map((column) => equationMatrixColumnJustification(expression.columns, column))
    ).toEqual(['left', 'right', 'right', 'center']);
    // The emitted properties project to the same matrix.
    const element = (localName: string, children: readonly OoxmlNode[] = [], value?: string) =>
      Object.freeze({
        id: `n${localName}`,
        kind: 'generic',
        namespaceUri: OFFICE_MATH_NAMESPACE_URI,
        localName,
        prefix: 'm',
        namespaceBindings: [],
        attributes:
          value === undefined
            ? []
            : [
                {
                  kind: 'genericExtension',
                  namespaceUri: OFFICE_MATH_NAMESPACE_URI,
                  localName: 'val',
                  prefix: 'm',
                  value,
                },
              ],
        children,
      }) as OoxmlGenericElementNode;
    const xml = (node: OoxmlNode): string =>
      node.kind === 'generic'
        ? `<m:${node.localName}${node.attributes.map((a) => ` m:val="${a.value}"`).join('')}>` +
          `${node.children.map(xml).join('')}</m:${node.localName}>`
        : '';
    const written = equationMatrixPropertyNodes(expression, element).map(xml).join('');
    expect(written).toBe(
      properties
        .replace(/<m:plcHide\/>/, '<m:plcHide m:val="1"></m:plcHide>')
        .replace(/<m:([A-Za-z]+)( m:val="[^"]*")\/>/g, '<m:$1$2></m:$1>')
    );
    const reread = expressionOf(matrix(written, [run('1'), run('2'), run('3')]));
    expect(reread.expression).toEqual(expression);
  });

  test('an m:mc without properties covers one centered column', () => {
    const expression = expressionOf(
      matrix('<m:mcs><m:mc/><m:mc><m:mcPr><m:mcJc m:val="left"/></m:mcPr></m:mc></m:mcs>', [
        run('1'),
        run('2'),
      ])
    ).expression;
    expect(expression).toMatchObject({
      kind: 'matrix',
      columns: [
        { count: 1, justification: 'center' },
        { count: 1, justification: 'left' },
      ],
    });
  });

  test('unsupported or invalid source keeps the text fallback and saves unchanged', () => {
    const refused = [
      // Rows of different lengths.
      matrix('', [run('1'), run('2')], [run('3')]),
      // ST_YAlign values that m:baseJc does not draw.
      matrix('<m:baseJc m:val="inline"/>', [run('1')]),
      // ST_XAlign values that m:mcJc does not draw.
      matrix(columns([1, 'inside']), [run('1')]),
      // ST_Integer255 and ST_SpacingRule out of range, and a value that is not a number.
      matrix(columns([0, 'left']), [run('1')]),
      matrix(columns([256, 'left']), [run('1')]),
      matrix('<m:rSpRule m:val="5"/>', [run('1')]),
      matrix('<m:cGp m:val="-1"/>', [run('1')]),
      matrix('<m:cSp m:val="1e3"/>', [run('1')]),
      // An unknown property, and an unknown child of a row.
      matrix('<m:extra/>', [run('1')]),
      '<m:m><m:mr><m:e/><m:r><m:t>1</m:t></m:r></m:mr></m:m>',
      // More rows, cells, or column groups than a matrix may have.
      matrix('', ...Array.from({ length: 65 }, () => [''])),
      matrix(
        '',
        Array.from({ length: 65 }, () => '')
      ),
      matrix(columns(...Array.from({ length: 65 }, (): [number, string] => [1, 'left'])), [
        run('1'),
      ]),
    ];
    for (const source of refused) {
      expect(expressionOf(source).expression.kind).toBe('fallback');
      const part = load(paragraph(source));
      const reopened = readOoxmlPart(serializeOoxmlPart(part), {
        name: '/word/document.xml',
        contentType: 'app/xml',
      });
      if (!reopened.ok) throw new Error(reopened.reason);
      expect(canonicalOoxmlFingerprint(reopened.part)).toBe(canonicalOoxmlFingerprint(part));
    }
    expect(expressionOf(matrix('', [run('1'), run('2')], [run('3')])).fallbackText).toBe('123');
    // The largest matrix projects.
    expect(expressionOf(matrix('', ...Array.from({ length: 64 }, () => [''])))).toMatchObject({
      expression: { kind: 'matrix' },
    });
    expect(
      expressionOf(
        matrix(
          '',
          Array.from({ length: 64 }, () => '')
        )
      )
    ).toMatchObject({
      expression: { kind: 'matrix' },
    });
  });

  test('a matrix over the node limit of the projection keeps the text fallback', () => {
    // Runs as other DOCX applications save them: font and italic run properties on each run.
    const properties =
      '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/><w:i/></w:rPr>';
    const control = `<m:ctrlPr>${properties}</m:ctrlPr>`;
    const square = (size: number) =>
      `<m:d><m:dPr>${control}</m:dPr><m:e>` +
      matrix(
        control,
        ...Array.from({ length: size }, () =>
          Array.from({ length: size }, () => `<m:r>${properties}<m:t>a</m:t></m:r>`)
        )
      ) +
      '</m:e></m:d>';
    // 16 by 16: 1822 OMML nodes, within the 2048 of DEFAULT_OMML_LIMITS.
    expect(expressionOf(square(16)).expression.kind).toBe('delimiter');
    // 17 by 17: 2054 nodes, over the limit.
    const large = expressionOf(square(17));
    expect(large.expression.kind).toBe('fallback');
    expect(large.truncated).toBe(true);
  });

  test('a supported matrix saves byte-for-byte the same markup', () => {
    const source = parens(
      matrix(
        '<m:baseJc m:val="bottom"/><m:rSpRule m:val="2"/>' + columns([2, 'left']),
        ...TWO_BY_TWO
      )
    );
    const part = load(paragraph(source));
    expect(serializeOoxmlPart(part)).toContain(
      '<m:mPr><m:baseJc m:val="bottom"/><m:rSpRule m:val="2"/><m:mcs><m:mc><m:mcPr>' +
        '<m:count m:val="2"/><m:mcJc m:val="left"/></m:mcPr></m:mc></m:mcs></m:mPr>'
    );
  });

  test('a written matrix keeps its cells and properties', () => {
    const source = parens(
      matrix(
        '<m:baseJc m:val="bottom"/><m:plcHide/><m:rSpRule m:val="4"/><m:rSp m:val="3"/>' +
          '<m:cSp m:val="240"/>' +
          columns([1, 'left'], [5, 'right']),
        [run('1'), ''],
        [`<m:f><m:num>${run('a')}</m:num><m:den>${run('b')}</m:den></m:f>`, run('x')]
      )
    );
    const expression = expressionOf(source).expression;
    let id = 0;
    const written = equationExpressionToOmml(expression, () => `w${id++}`);
    expect(projectOmmlEquation(written)!.expression).toEqual(expression);
  });
});
