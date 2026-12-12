import { expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  type EquationExpression,
} from '@docx-editor.dev/core/store';
import {
  createEquationOps,
  equationExpressionRefusal,
  type EquationOpsDeps,
} from '../surface-equations.ts';

const WORD = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MATH = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const run = (properties = '') => `<m:r>${properties}<m:t>Q</m:t></m:r>`;
const DEFAULT_FONT = '<w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/>';
const DEFAULT = `${DEFAULT_FONT}<w:i/>`;
const FULL_RUN =
  `${DEFAULT_FONT}<w:i/><w:sz w:val="24"/><w:szCs w:val="24"/>` + '<w:lang w:val="en-US"/>';
const fraction = (properties: string | null) =>
  `<m:f><m:fPr><m:ctrlPr>${properties === null ? '' : `<w:rPr>${properties}</w:rPr>`}` +
  `</m:ctrlPr></m:fPr><m:num>${run()}</m:num><m:den>${run()}</m:den></m:f>`;
const HINTED = '<w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math" w:hint="eastAsia"/>';
const sum = (properties: string, lower: string) =>
  `<m:nary><m:naryPr><m:chr m:val="∑"/>${properties}</m:naryPr><m:sub>${lower}</m:sub>` +
  `<m:sup>${run()}</m:sup><m:e>${run()}</m:e></m:nary>`;
const cases = [
  ['plain', run(), false],
  ['font', run('<w:rPr><w:rFonts w:ascii="Public Math" w:hAnsi="Public Math"/></w:rPr>'), true],
  [
    'font slots that name different faces',
    run(
      '<w:rPr><w:rFonts w:ascii="Public Text" w:hAnsi="Public Text" w:eastAsia="Public East" ' +
        'w:cs="Public Complex"/><w:sz w:val="36"/></w:rPr>'
    ),
    true,
  ],
  [
    'control font slots that name different faces',
    fraction(
      '<w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math" w:eastAsia="Public East"/><w:i/>'
    ),
    true,
  ],
  ['literal', run('<m:rPr><m:lit/></m:rPr>'), true],
  ['normal', run('<m:rPr><m:nor/></m:rPr>'), true],
  ['bar', `<m:bar><m:e>${run()}</m:e></m:bar>`, true],
  ['delimiter', `<m:d><m:e>${run()}</m:e></m:d>`, true],
  // A matrix with default properties has compact syntax; row spacing does not.
  ['matrix', `<m:m><m:mr><m:e>${run()}</m:e></m:mr></m:m>`, false],
  [
    'spaced matrix',
    `<m:m><m:mPr><m:rSpRule m:val="1"/></m:mPr><m:mr><m:e>${run()}</m:e></m:mr></m:m>`,
    true,
  ],
  ['bold fraction control properties', fraction('<w:b/>'), true],
  ['default fraction control properties', fraction(DEFAULT), false],
  [
    'full default control properties',
    fraction(
      DEFAULT_FONT +
        '<w:i w:val="1"/><w:iCs/><w:sz w:val="24"/><w:szCs w:val="24"/>' +
        '<w:lang w:val="en-US" w:eastAsia="ja-JP" w:bidi="ar-SA"/>'
    ),
    false,
  ],
  ['empty control properties', fraction(null), false],
  [
    'tracked default control properties',
    `<m:f><m:fPr><m:ctrlPr><w:ins w:id="1" w:author="Public Author"><w:rPr>${DEFAULT}</w:rPr>` +
      `</w:ins></m:ctrlPr></m:fPr><m:num>${run()}</m:num><m:den>${run()}</m:den></m:f>`,
    true,
  ],
  ['other control font', fraction('<w:rFonts w:ascii="Public Math"/><w:i/>'), true],
  ['italic off', fraction('<w:i w:val="0"/>'), true],
  // A complex-script size applies to no control character, but it is not default.
  ['unequal control sizes', fraction('<w:sz w:val="24"/><w:szCs w:val="28"/>'), true],
  ['default beside bold control properties', fraction(DEFAULT) + fraction('<w:b/>'), true],
  [
    'sizes that differ between structures',
    fraction('<w:sz w:val="24"/>') + fraction('<w:sz w:val="28"/>'),
    true,
  ],
  [
    'nested tracked control properties',
    `<m:sSup><m:e><m:rad><m:radPr><m:degHide m:val="1"/><m:ctrlPr>` +
      `<w:ins w:id="1" w:author="Public Author"><w:rPr><w:b/></w:rPr></w:ins>` +
      `</m:ctrlPr></m:radPr><m:deg/><m:e>${run()}</m:e></m:rad></m:e><m:sup>${run()}</m:sup></m:sSup>`,
    true,
  ],
  ['default run properties', run(`<w:rPr>${DEFAULT}</w:rPr>`), false],
  [
    'full default run properties with default controls',
    `<m:f><m:fPr><m:ctrlPr><w:rPr>${DEFAULT}</w:rPr></m:ctrlPr></m:fPr>` +
      `<m:num>${run(`<w:rPr>${FULL_RUN}</w:rPr>`)}</m:num>` +
      `<m:den>${run(`<w:rPr>${FULL_RUN}</w:rPr>`)}</m:den></m:f>`,
    false,
  ],
  ['a bare run beside default run properties', run() + run(`<w:rPr>${DEFAULT}</w:rPr>`), true],
  [
    'italic on only some runs',
    run(`<w:rPr>${DEFAULT}</w:rPr>`) + run(`<w:rPr>${DEFAULT_FONT}</w:rPr>`),
    true,
  ],
  [
    'run properties with different sizes',
    run(`<w:rPr>${DEFAULT_FONT}<w:sz w:val="24"/></w:rPr>`) +
      run(`<w:rPr>${DEFAULT_FONT}<w:sz w:val="28"/></w:rPr>`),
    true,
  ],
  [
    'run properties with different languages',
    run('<w:rPr><w:lang w:val="en-US"/></w:rPr>') + run('<w:rPr><w:lang w:val="pl-PL"/></w:rPr>'),
    true,
  ],
  [
    'default run properties with a math style',
    run(`<m:rPr><m:sty m:val="p"/></m:rPr><w:rPr>${DEFAULT}</w:rPr>`),
    true,
  ],
  ['run color', run('<w:rPr><w:color w:val="C00000"/></w:rPr>'), true],
  ['run highlight', run('<w:rPr><w:highlight w:val="yellow"/></w:rPr>'), true],
  ['control color', fraction(`${DEFAULT}<w:color w:val="C00000"/>`), true],
  ['default run properties with a font hint', run(`<w:rPr>${HINTED}<w:i/></w:rPr>`), false],
  ['a hidden lower limit', sum('<m:subHide/>', ''), true],
  ['a hidden upper limit', sum('<m:supHide m:val="on"/>', run()), true],
  ['a growing operator', sum('<m:grow m:val="1"/>', run()), true],
  ['limits that are not hidden', sum('<m:subHide m:val="off"/><m:grow m:val="0"/>', run()), false],
  ['unknown', '<m:unknown/>', false],
] as const;

/**
 * Cases whose run formats the expression write copies from the runs of the same equation. A
 * bare run beside default run properties is not one: the default font and italic markup mean
 * no format of their own, so the runs differ in markup that no format holds, and a copy could
 * move that markup to another text.
 */
const RUN_FORMAT_WRITES = new Set([
  'font',
  'font slots that name different faces',
  'literal',
  'normal',
  'italic on only some runs',
  'run properties with different sizes',
  'default run properties with a math style',
  'run color',
  'run highlight',
]);

/** Cases whose runs differ in markup that no format holds, such as `w:lang`. */
const RUN_FORMAT_REFUSALS = new Set([
  'a bare run beside default run properties',
  'run properties with different languages',
]);

for (const [name, body, protectedSource] of cases) {
  test(`compact replacement preserves ${name} source before tree writes`, () => {
    const parsed = readOoxmlPart(
      `<w:document xmlns:w="${WORD}" xmlns:m="${MATH}"><w:body><w:p>` +
        `<w:r><w:t xml:space="preserve">Left </w:t></w:r><m:oMath>${body}</m:oMath>` +
        '<w:r><w:t xml:space="preserve"> right</w:t></w:r></w:p></w:body></w:document>',
      { name: '/word/document.xml', contentType: 'application/xml' }
    );
    if (!parsed.ok) throw new Error('Public canonical fixture did not parse');
    const paragraph = parsed.part.root.children
      .find((node) => node.kind === 'body')
      ?.children.find((node) => node.kind === 'paragraph');
    if (!paragraph) throw new Error('Missing public paragraph');
    const before = serializeOoxmlPart(parsed.part);
    const position = { paragraphId: paragraph.id, offset: 5 };
    let writes = 0;
    let writeRefusals = 0;
    let mode: 'edit' | 'suggest' | 'view' = 'edit';
    const commits: unknown[] = [];
    const session = {
      partFor: () => parsed.part,
      storyParts: () => [parsed.part],
      applyTreeOps: () => {
        writes++;
        return { committed: true };
      },
    } as unknown as EquationOpsDeps['session'];
    const ops = createEquationOps({
      session,
      storyScope: () => ({ kind: 'body' }),
      editingMode: () => mode,
      writeRefusal: () => {
        writeRefusals++;
        return null;
      },
      trackedOps: (ops) => [...ops],
      selection: () => ({ anchor: position, head: position }),
      selectionMark: () => null,
      commit: (execute) => {
        commits.push(execute());
      },
    });
    const equation = ops.equationsInCaretParagraph()[0];
    if (!equation) throw new Error('Missing real canonical equation');
    expect(ops.can(equation.id, 'replace').ok).toBe(!protectedSource);
    expect(ops.applyEquation(equation.id, 'R')).toBe(!protectedSource);
    expect(writes).toBe(protectedSource ? 0 : 1);
    if (protectedSource) {
      expect(writeRefusals).toBe(0);
      expect(commits).toEqual([
        {
          committed: false,
          rejected: true,
          opCount: 0,
          reason:
            name === 'spaced matrix'
              ? 'compact linear text cannot spell the properties of this matrix'
              : 'compact linear editing cannot preserve this equation source formatting',
        },
      ]);
    }
    expect(ops.can(equation.id, 'remove').ok).toBe(true);
    // An expression write covers every structure, so source formatting does not refuse it.
    // Without an expression, `can` reports whether the current expression writes back: bars,
    // delimiters, matrices, and run formats that a run of the equation has (the write copies
    // that run's properties) do; non-default controls, hidden limits, a growing operator, and
    // unknown content do not.
    const writesBack =
      ['bar', 'delimiter', 'spaced matrix'].includes(name) ||
      RUN_FORMAT_WRITES.has(name) ||
      (!protectedSource && name !== 'unknown');
    // Runs that differ in markup outside their format offer no copy (`run-format`).
    const rejection = RUN_FORMAT_REFUSALS.has(name) ? 'run-format' : 'unwritable';
    expect(ops.can(equation.id, 'replaceExpression')).toEqual(
      writesBack
        ? { ok: true }
        : {
            ok: false,
            code: 'invalid',
            reason: equationExpressionRefusal(rejection),
            rejection,
          }
    );
    mode = 'suggest';
    expect(ops.can(equation.id, 'replaceExpression').ok).toBe(false);
    expect(ops.can(equation.id, 'replace').ok).toBe(false);
    // A removal is a tracked deletion of the equation in suggesting mode.
    expect(ops.can(equation.id, 'remove').ok).toBe(true);
    expect(serializeOoxmlPart(parsed.part)).toEqual(before);
  });
}

test('an expression that cannot be written is refused with its rejection before any write', () => {
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${WORD}" xmlns:m="${MATH}"><w:body><w:p>` +
      '<m:oMath><m:m><m:mPr><m:baseJc m:val="top"/></m:mPr>' +
      `<m:mr><m:e>${run()}</m:e><m:e>${run()}</m:e></m:mr></m:m></m:oMath>` +
      '</w:p></w:body></w:document>',
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!parsed.ok) throw new Error('Public canonical fixture did not parse');
  const paragraph = parsed.part.root.children
    .find((node) => node.kind === 'body')
    ?.children.find((node) => node.kind === 'paragraph');
  if (!paragraph) throw new Error('Missing public paragraph');
  const position = { paragraphId: paragraph.id, offset: 0 };
  let writes = 0;
  const sent: unknown[] = [];
  const commits: unknown[] = [];
  const ops = createEquationOps({
    session: {
      partFor: () => parsed.part,
      storyParts: () => [parsed.part],
      applyTreeOps: (treeOps: readonly unknown[]) => {
        sent.push(...treeOps);
        writes++;
        return { committed: true, rejected: false, opCount: 1 };
      },
    } as unknown as EquationOpsDeps['session'],
    storyScope: () => ({ kind: 'body' }),
    editingMode: () => 'edit',
    writeRefusal: () => null,
    trackedOps: (ops) => [...ops],
    selection: () => ({ anchor: position, head: position }),
    selectionMark: () => null,
    commit: (execute) => {
      commits.push(execute());
    },
  });
  const equation = ops.equationsInCaretParagraph()[0]!;
  expect(equation.expression.kind).toBe('matrix');
  // The popover names the matrix properties, in words that the i18n catalogue translates.
  expect(ops.can(equation.id, 'replace')).toMatchObject({
    reason: 'compact linear text cannot spell the properties of this matrix',
  });
  const matrix = equation.expression as Extract<EquationExpression, { kind: 'matrix' }>;
  const ragged = { ...matrix, rows: [...matrix.rows, [matrix.rows[0]![0]!]] };
  const refusal = {
    ok: false,
    code: 'invalid',
    reason: equationExpressionRefusal('ragged-matrix'),
    rejection: 'ragged-matrix',
  };
  expect(ops.can(equation.id, 'replaceExpression', ragged)).toEqual(refusal);
  expect(ops.applyEquation(equation.id, ragged)).toBe(false);
  expect(ops.applyEquation(equation.id, { kind: 'text', value: 'a\u0001' })).toBe(false);
  expect(writes).toBe(0);
  expect(commits).toEqual([
    {
      committed: false,
      rejected: true,
      opCount: 0,
      reason: refusal.reason,
      detail: 'ragged-matrix',
    },
    {
      committed: false,
      rejected: true,
      opCount: 0,
      reason: equationExpressionRefusal('invalid-xml-text'),
      detail: 'invalid-xml-text',
    },
  ]);
  expect(ops.can(equation.id, 'replaceExpression', matrix)).toEqual({ ok: true });
  // An unchanged expression is a no-op: no write, so no undo step.
  expect(ops.applyEquation(equation.id, matrix)).toBe(true);
  expect(writes).toBe(0);
  const changed = {
    ...matrix,
    rows: [[matrix.rows[0]![0]!, { kind: 'text', value: 'R' } as const]],
  };
  expect(ops.applyEquation(equation.id, changed)).toBe(true);
  expect(writes).toBe(1);
  // The op carries the frozen copy that the check read, not the caller's object.
  const { expression } = sent[0] as { expression: EquationExpression };
  expect(expression).toEqual(changed);
  expect(expression).not.toBe(changed);
  expect(Object.isFrozen(expression)).toBe(true);
});

test('each matrix construct that compact text cannot spell has its own reason', () => {
  const cell = (value: string) => `<m:e><m:r><m:t>${value}</m:t></m:r></m:e>`;
  const matrix = `<m:m><m:mr>${cell('a')}${cell('b')}</m:mr></m:m>`;
  const reasonFor = (math: string, input?: string) => {
    const parsed = readOoxmlPart(
      `<w:document xmlns:w="${WORD}" xmlns:m="${MATH}"><w:body><w:p>` +
        `<m:oMath>${math}</m:oMath></w:p></w:body></w:document>`,
      { name: '/word/document.xml', contentType: 'application/xml' }
    );
    if (!parsed.ok) throw new Error(parsed.reason);
    const paragraph = parsed.part.root.children
      .find((node) => node.kind === 'body')
      ?.children.find((node) => node.kind === 'paragraph');
    if (!paragraph) throw new Error('Missing public paragraph');
    const position = { paragraphId: paragraph.id, offset: 0 };
    const commits: { reason?: string }[] = [];
    const ops = createEquationOps({
      session: {
        partFor: () => parsed.part,
        storyParts: () => [parsed.part],
        applyTreeOps: () => ({ committed: true, rejected: false, opCount: 1 }),
      } as unknown as EquationOpsDeps['session'],
      storyScope: () => ({ kind: 'body' }),
      editingMode: () => 'edit',
      writeRefusal: () => null,
      trackedOps: (ops) => [...ops],
      selection: () => ({ anchor: position, head: position }),
      selectionMark: () => null,
      commit: (execute) => {
        commits.push(execute() as { reason?: string });
      },
    });
    const equation = ops.equationsInCaretParagraph()[0]!;
    if (input === undefined) {
      const result = ops.can(equation.id, 'replace');
      return result.ok ? null : result.reason;
    }
    expect(ops.applyEquation(equation.id, input)).toBe(false);
    return commits[0]?.reason ?? null;
  };
  expect(reasonFor(`<m:m><m:mPr><m:baseJc m:val="top"/></m:mPr>${matrix.slice(5)}`)).toBe(
    'compact linear text cannot spell the properties of this matrix'
  );
  expect(reasonFor(`<m:d><m:dPr><m:sepChr m:val=","/></m:dPr><m:e>${matrix}</m:e></m:d>`)).toBe(
    'compact linear text spells a delimiter only as one fence pair around a matrix'
  );
  expect(
    reasonFor(
      `<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val="}"/></m:dPr><m:e>${matrix}</m:e></m:d>`
    )
  ).toBe('compact linear text spells only (), [], ||, and ‖‖ around a matrix');
  expect(reasonFor(`<m:m><m:mr>${cell('a&amp;b')}${cell('c')}</m:mr></m:m>`)).toBe(
    'compact linear text cannot spell the text of a matrix cell'
  );
  // Text that spells the notation is read-only, with its reason, instead of an empty form.
  expect(reasonFor('<m:r><m:t>a■(b)</m:t></m:r>')).toBe(
    'compact linear text cannot spell text that starts a matrix'
  );
  // An ordinary delimiter and `m:ctrlPr` formatting keep the source formatting reason.
  const formatting = 'compact linear editing cannot preserve this equation source formatting';
  expect(reasonFor('<m:d><m:e><m:r><m:t>x+y</m:t></m:r></m:e></m:d>')).toBe(formatting);
  expect(
    reasonFor(
      '<m:m><m:mPr><m:ctrlPr><w:rPr><w:b/></w:rPr></m:ctrlPr></m:mPr>' +
        `<m:mr>${cell('a')}${cell('b')}</m:mr></m:m>`
    )
  ).toBe(formatting);
  expect(reasonFor(matrix)).toBeNull();
  expect(reasonFor(matrix, '■(a&b@c)')).toBe(
    'every row of a matrix needs the same number of cells'
  );
});
