// Where a suggested replacement lands, and what refuses it (issue 2249). The swap strikes the
// old run (`w:del`, ECMA-376 Part 1, 17.13.5.14) and puts the copy in a `w:ins` (17.13.5.18)
// right after it, in the same container. It never moves into a following content control
// (`w:sdt`, 17.5.2.31), hyperlink (17.16.22), or field (`w:fldChar`, 17.16.18). A complex field
// owns its result, also when the result crosses a paragraph.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8 } from 'fflate';
import { withFieldResultsMode } from '../../store/package/field-result-mode.ts';
import {
  trackedSwapDryRunCount,
  trackedSwapRefusal,
  unitOf,
} from '../../store/store/tree-package-embedded-objects.ts';
import type { DocxEditorInstance } from '../docx-editor.ts';
import { createEmbeddedObjectStateCache } from '../embedded-objects.ts';
import { FIELD_RESULT_REASON } from '../image-byte-command-gates.ts';
import {
  PNG_B,
  docx,
  drawingsOf,
  firstId,
  inField,
  open,
  picture,
  replacement,
  saved,
  vmlObject,
} from './embedded-object-fixtures.ts';

const date = 'w:date="2000-01-01T00:00:00Z"';
const struck = `<w:del w:id="90" w:author="Other" ${date}><w:r><w:delText>z</w:delText></w:r></w:del>`;
/** Close the fixture's run, add `xml`, and open a new run. */
const between = (xml: string) => `</w:r>${xml}<w:r>`;
/** `xml` right after the target's run, with no empty run between them. */
const right = (xml: string) => `</w:r>${xml}<w:r><w:t>tail</w:t>`;

const followers = [
  [
    'an inline control that starts with a deletion',
    between(
      `<w:sdt><w:sdtPr/><w:sdtContent>${struck}<w:r><w:t>q</w:t></w:r></w:sdtContent></w:sdt>`
    ),
    '<w:sdt>',
  ],
  [
    'a temporary, sdtLocked control that starts with a deletion',
    right(
      '<w:sdt><w:sdtPr><w:temporary/><w:lock w:val="sdtLocked"/></w:sdtPr><w:sdtContent>' +
        `${struck}<w:r><w:t>q</w:t></w:r></w:sdtContent></w:sdt>`
    ),
    '<w:sdt>',
  ],
  [
    'a hyperlink that starts with a deletion',
    right(`<w:hyperlink w:anchor="a">${struck}<w:r><w:t>q</w:t></w:r></w:hyperlink>`),
    '<w:hyperlink',
  ],
  ['a field', `</w:r><w:r>${inField('PAGE', '<w:t>1</w:t>')}`, 'w:fldCharType="begin"'],
] as const;

/** The replace command for the first object or picture, with the picture selected. */
function commandFor(editor: DocxEditorInstance, kind: 'object' | 'picture') {
  if (kind === 'object') return replacement({ drawingNodeId: firstId(editor) });
  const target = drawingsOf(editor).find((d) => d.picture)!;
  expect(editor.surface!.selectDrawing(target.id, target.paragraphId)).toBe(true);
  return { type: 'replaceImage', data: PNG_B, mime: 'image/png' } as const;
}

const body = async (editor: DocxEditorInstance) => {
  const xml = strFromU8((await saved(editor))['word/document.xml']!);
  return xml.slice(xml.indexOf('<w:body>'));
};

/**
 * The text, hyperlink bounds, and pictures or objects of `xml` in order: `copy` marks a live
 * one, `-` one in a tracked deletion. Reads tokens; it never rewrites the markup.
 */
function textOrder(xml: string, copy: string): string {
  const tokens =
    /<w:del [^>]*>|<\/w:del>|<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:object\b|<w:drawing\b|<w:hyperlink\b|<\/w:hyperlink>/g;
  let order = '';
  let deleted = false;
  for (const [token, text] of xml.matchAll(tokens)) {
    if (token.startsWith('<w:del ')) deleted = true;
    else if (token === '</w:del>') deleted = false;
    else if (text !== undefined) order += text;
    else if (token === '<w:object' || token === '<w:drawing') order += deleted ? '-' : copy;
    else order += token;
  }
  return order;
}

describe('the copy stays before the next container', () => {
  for (const [name, follower, marker] of followers)
    for (const kind of ['object', 'picture'] as const)
      test(`${kind}: ${name}`, async () => {
        const target = kind === 'object' ? vmlObject() : picture;
        const editor = open(docx([target + follower]));
        try {
          expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
          if (kind === 'object')
            expect(editor.query({ type: 'embeddedObjects' })[0]).toMatchObject({
              replaceable: true,
            });
          const command = commandFor(editor, kind);
          expect(editor.canExecuteImageCommand(command).ok).toBe(true);
          expect(await editor.executeImageCommand(command)).toMatchObject({ ok: true });
          const xml = await body(editor);
          const next = xml.indexOf(marker);
          // The struck old run, then the copy, both before the next container.
          expect(xml.indexOf('</w:del><w:ins ')).toBeGreaterThan(-1);
          expect(xml.indexOf('</w:del><w:ins ')).toBeLessThan(next);
          expect(xml.slice(next).includes('<w:ins ')).toBe(false);
        } finally {
          editor.destroy();
        }
      });
});

describe("a replacement of the author's own pending insertion keeps its place in it", () => {
  const ins = (inner: string) =>
    `<w:ins w:id="5" w:author="Reviewer" w:date="2024-01-01T00:00:00Z">${inner}</w:ins>`;
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
  // Each layout, and the saved text order around the copy: `@` marks the copy.
  const layouts: readonly [string, (target: string) => string, string][] = [
    ['first in the insertion', (t) => `</w:r>${ins(`<w:r>${t}</w:r>${run('xyz')}`)}<w:r>`, '@xyz'],
    [
      'between text',
      (t) => `</w:r>${ins(`${run('ab')}<w:r>${t}</w:r>${run('xyz')}`)}<w:r>`,
      'ab@xyz',
    ],
    ['last in the insertion', (t) => `</w:r>${ins(`${run('ab')}<w:r>${t}</w:r>`)}<w:r>`, 'ab@'],
    [
      'first in an insertion in a hyperlink',
      (t) =>
        `</w:r><w:hyperlink w:anchor="x">${ins(`<w:r>${t}</w:r>${run('xyz')}`)}</w:hyperlink><w:r>`,
      '<w:hyperlink@xyz</w:hyperlink>',
    ],
    [
      'alone in an insertion in a hyperlink',
      (t) => `</w:r><w:hyperlink w:anchor="x">${ins(`<w:r>${t}</w:r>`)}</w:hyperlink><w:r>`,
      '<w:hyperlink@</w:hyperlink>',
    ],
  ];
  for (const [name, layout, expected] of layouts)
    for (const kind of ['object', 'picture'] as const)
      test(`${kind}: ${name}`, async () => {
        const editor = open(docx([layout(kind === 'object' ? vmlObject() : picture)]));
        try {
          expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
          const command = commandFor(editor, kind);
          expect(editor.canExecuteImageCommand(command).ok).toBe(true);
          expect(await editor.executeImageCommand(command)).toMatchObject({ ok: true });
          const xml = await body(editor);
          // The old object leaves outright: no deletion, and one copy.
          expect(xml.includes('<w:del ')).toBe(false);
          const order = textOrder(xml, '@');
          expect(order.match(/@/g)).toHaveLength(1);
          expect(order).toContain(expected);
        } finally {
          editor.destroy();
        }
      });
});

describe("a replacement inside another author's pending insertion stays in place", () => {
  const ins = (inner: string) =>
    `<w:ins w:id="5" w:author="Other" w:date="2024-01-01T00:00:00Z">${inner}</w:ins>`;
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
  const layouts: readonly [string, (target: string) => string, string][] = [
    [
      'first, with text after it',
      (t) => `</w:r>${ins(`<w:r>${t}</w:r>${run('xyz')}`)}<w:r>`,
      '-+xyz',
    ],
    [
      'between text',
      (t) => `</w:r>${ins(`${run('ab')}<w:r>${t}</w:r>${run('xyz')}`)}<w:r>`,
      'ab-+xyz',
    ],
    ['last', (t) => `</w:r>${ins(`${run('ab')}<w:r>${t}</w:r>`)}<w:r>`, 'ab-+'],
    [
      'first in a hyperlink',
      (t) =>
        `</w:r><w:hyperlink w:anchor="x">${ins(`<w:r>${t}</w:r>${run('xyz')}`)}</w:hyperlink><w:r>`,
      '<w:hyperlink-+xyz</w:hyperlink>',
    ],
  ];
  for (const [name, layout, expected] of layouts)
    for (const kind of ['object', 'picture'] as const)
      test(`${kind}: ${name}`, async () => {
        const editor = open(docx([layout(kind === 'object' ? vmlObject() : picture)]));
        try {
          expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
          if (kind === 'object')
            expect(editor.query({ type: 'embeddedObjects' })[0]?.replaceable).toBe(true);
          const command = commandFor(editor, kind);
          expect(editor.canExecuteImageCommand(command).ok).toBe(true);
          expect(await editor.executeImageCommand(command)).toMatchObject({ ok: true });
          // `-` is the struck old run, `+` the proposed copy.
          const order = textOrder(await body(editor), '+');
          expect(order).toContain(expected);
        } finally {
          editor.destroy();
        }
      });
});

test('an object with a DrawingML choice and a VML fallback takes a suggested replacement', async () => {
  // `mc:AlternateContent` (Part 3, 7.5) with a `w:drawing` preview choice and a `w:object`.
  const alternate =
    '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
    'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
    `<mc:Choice Requires="wps">${picture}</mc:Choice><mc:Fallback>${vmlObject()}</mc:Fallback>` +
    '</mc:AlternateContent>';
  const editor = open(docx([alternate]));
  try {
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    const listed = editor.query({ type: 'embeddedObjects' });
    expect(listed[0]).toMatchObject({ replaceable: true });
    const command = replacement({ drawingNodeId: listed[0]!.drawingNodeId });
    expect(await editor.executeImageCommand(command)).toMatchObject({ ok: true });
    expect((await body(editor)).includes('</w:del><w:ins ')).toBe(true);
  } finally {
    editor.destroy();
  }
});

describe('a field result that crosses a paragraph refuses the swap', () => {
  const instructions = ['INCLUDEPICTURE "a.png" \\d', 'HYPERLINK "https://example.com"'];
  const fieldOpen = (instruction: string) =>
    between(
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        `<w:r><w:instrText xml:space="preserve"> ${instruction} </w:instrText></w:r>` +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>r</w:t></w:r>'
    );
  const fieldEnd = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  for (const instruction of instructions)
    for (const kind of ['object', 'picture'] as const)
      for (const where of ['in the paragraph that ends it', 'in the paragraph that opens it'])
        for (const fieldResults of [undefined, 'editable'] as const)
          test(`${kind} ${where}: ${instruction.split(' ')[0]}, ${fieldResults ?? 'atomic'}`, async () => {
            const target = kind === 'object' ? vmlObject() : picture;
            const bytes =
              where === 'in the paragraph that ends it'
                ? docx([fieldOpen(instruction)], {
                    bare: true,
                    paragraphs: `<w:p><w:r>${target}</w:r>${fieldEnd}<w:r><w:t>after</w:t></w:r></w:p>`,
                  })
                : docx([fieldOpen(instruction), target], {
                    bare: true,
                    paragraphs: `<w:p>${fieldEnd}<w:r><w:t>after</w:t></w:r></w:p>`,
                  });
            const editor = open(bytes, fieldResults ? { fieldResults } : {});
            try {
              expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
              const before = await body(editor);
              if (kind === 'object')
                expect(editor.query({ type: 'embeddedObjects' })[0]).toMatchObject({
                  replaceable: false,
                });
              const command = commandFor(editor, kind);
              const can = editor.canExecuteImageCommand(command);
              expect(can).toMatchObject({ ok: false, reason: FIELD_RESULT_REASON });
              expect(await editor.executeImageCommand(command)).toEqual(can);
              expect(await body(editor)).toBe(before);
            } finally {
              editor.destroy();
            }
          });
});

describe('the cache keys', () => {
  test('the swap cache keys on the field-result mode and the author', () => {
    const editor = open(docx([vmlObject()]));
    try {
      const part = editor.surface!.session.currentPackage().parts.get('/word/document.xml')!;
      const id = firstId(editor);
      const runs = () => trackedSwapDryRunCount();
      const start = runs();
      withFieldResultsMode('atomic', () => trackedSwapRefusal(part, id, 'Reviewer'));
      withFieldResultsMode('atomic', () => trackedSwapRefusal(part, id, 'Reviewer'));
      expect(runs() - start).toBe(1);
      withFieldResultsMode('editable', () => trackedSwapRefusal(part, id, 'Reviewer'));
      expect(runs() - start).toBe(2);
      withFieldResultsMode('atomic', () => trackedSwapRefusal(part, id, 'Other'));
      expect(runs() - start).toBe(3);
    } finally {
      editor.destroy();
    }
  });

  test('the snapshot cache keys on the author', () => {
    const editor = open(docx([vmlObject()]));
    try {
      expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
      const target = drawingsOf(editor).find((d) => !d.picture) ?? null;
      const id = firstId(editor);
      const paragraphId = target?.paragraphId ?? editor.surface!.session.paragraphIds()[0]!;
      expect(editor.surface!.selectDrawing(id, paragraphId)).toBe(true);
      const state = createEmbeddedObjectStateCache();
      const first = state(editor.surface);
      expect(first).not.toBeNull();
      expect(state(editor.surface)).toBe(first);
      const start = trackedSwapDryRunCount();
      editor.setAuthor('Someone else');
      const next = state(editor.surface);
      expect(next).not.toBe(first);
      expect(trackedSwapDryRunCount() - start).toBe(1);
    } finally {
      editor.destroy();
    }
  });

  test('document protection reaches the snapshot through the package', () => {
    const editor = open(docx([vmlObject()]));
    try {
      const id = firstId(editor);
      expect(editor.surface!.selectDrawing(id, editor.surface!.session.paragraphIds()[0]!)).toBe(
        true
      );
      const state = createEmbeddedObjectStateCache();
      expect(state(editor.surface)?.replaceable).toBe(true);
      expect(editor.exec({ type: 'toggleDocumentProtection' }).ok).toBe(true);
      expect(state(editor.surface)?.replaceable).toBe(false);
    } finally {
      editor.destroy();
    }
  });
});

describe('field nesting around the object', () => {
  const begin = '<w:r><w:fldChar w:fldCharType="begin"/></w:r>';
  const instruction = (text: string) =>
    `<w:r><w:instrText xml:space="preserve"> ${text} </w:instrText></w:r>`;
  const separate = '<w:r><w:fldChar w:fldCharType="separate"/></w:r>';
  const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  const object = `<w:r>${vmlObject()}</w:r>`;

  /** The swap answer for the object in `paragraphs`, in both field-result modes. */
  function answers(paragraphs: string): (string | null)[] {
    const editor = open(docx([], { bare: true, paragraphs }));
    try {
      const part = editor.surface!.session.currentPackage().parts.get('/word/document.xml')!;
      const id = firstId(editor);
      return (['atomic', 'editable'] as const).map((mode) =>
        withFieldResultsMode(mode, () => trackedSwapRefusal(part, id, 'Reviewer'))
      );
    } finally {
      editor.destroy();
    }
  }
  const refused = ['field-result-unsupported', 'field-result-unsupported'];

  test('an instruction that spans three paragraphs', () => {
    expect(
      answers(
        `<w:p>${begin}${instruction('INCLUDEPICTURE')}</w:p>` +
          `<w:p>${object}</w:p>` +
          `<w:p>${instruction('"a.png"')}${separate}<w:r><w:t>r</w:t></w:r>${end}</w:p>`
      )
    ).toEqual(refused);
  });

  test('a deleted begin pairs with its own end and does not close the outer field', () => {
    const deleted =
      '<w:del w:id="91" w:author="Other" w:date="2000-01-01T00:00:00Z">' +
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      '<w:r><w:delInstrText xml:space="preserve"> PAGE </w:delInstrText></w:r></w:del>';
    expect(
      answers(
        `<w:p>${begin}${instruction('HYPERLINK "https://example.com"')}${separate}` +
          `${deleted}${end}<w:r><w:t>r</w:t></w:r></w:p>` +
          `<w:p>${object}${end}</w:p>`
      )
    ).toEqual(refused);
  });

  test('more nested fields than any fixed limit still refuse', () => {
    const depth = 80;
    expect(
      answers(
        `<w:p>${(begin + instruction('PAGE') + separate).repeat(depth)}</w:p>` +
          `<w:p>${object}${end.repeat(depth)}</w:p>`
      )
    ).toEqual(refused);
  });

  test('after the fields close, the object takes the swap', () => {
    expect(
      answers(
        `<w:p>${begin}${instruction('PAGE')}${separate}<w:r><w:t>1</w:t></w:r>${end}</w:p>` +
          `<w:p>${object}</w:p>`
      )
    ).toEqual([null, null]);
  });

  for (const instr of ['PAGE', 'HYPERLINK &quot;https://example.com&quot;', 'DATE'])
    test(`an object in a w:fldSimple: ${instr}`, () => {
      expect(
        answers(`<w:p><w:fldSimple w:instr=" ${instr} ">${object}</w:fldSimple></w:p>`)
      ).toEqual(refused);
    });
});

test('an object in a w:fldSimple has no unit to propose', () => {
  const editor = open(
    docx([], {
      bare: true,
      paragraphs: `<w:p><w:fldSimple w:instr=" DATE "><w:r>${vmlObject()}</w:r></w:fldSimple></w:p>`,
    }),
    { fieldResults: 'editable' }
  );
  try {
    const part = editor.surface!.session.currentPackage().parts.get('/word/document.xml')!;
    for (const mode of ['atomic', 'editable'] as const)
      withFieldResultsMode(mode, () =>
        expect(unitOf(part, firstId(editor), 'Reviewer')).toBeNull()
      );
  } finally {
    editor.destroy();
  }
});

describe('a w:drawing branch of mc:AlternateContent must be CT_Drawing', () => {
  const alternate = (choice: string) =>
    '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ' +
    'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
    `<mc:Choice Requires="wps">${choice}</mc:Choice><mc:Fallback>${vmlObject()}</mc:Fallback>` +
    '</mc:AlternateContent>';
  for (const [name, choice, expected] of [
    ['wp:inline', picture, true],
    ['a w:drawing with a w:r inside', '<w:drawing><w:r><w:t>x</w:t></w:r></w:drawing>', false],
    ['an empty w:drawing', '<w:drawing/>', false],
  ] as const)
    test(name, () => {
      const editor = open(docx([alternate(choice)]));
      try {
        expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
        const listed = editor.query({ type: 'embeddedObjects' });
        expect(listed.length).toBe(1);
        expect(listed[0]!.replaceable).toBe(expected);
      } finally {
        editor.destroy();
      }
    });
});

describe('the copy stays inside a bookmark that wraps the original', () => {
  const wrapped = (target: string) =>
    `</w:r><w:bookmarkStart w:id="1" w:name="b"/><w:r>${target}</w:r><w:bookmarkEnd w:id="1"/><w:r>`;
  for (const kind of ['object', 'picture'] as const)
    test(kind, async () => {
      const editor = open(docx([wrapped(kind === 'object' ? vmlObject() : picture)]));
      try {
        expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
        const command = commandFor(editor, kind);
        expect(await editor.executeImageCommand(command)).toMatchObject({ ok: true });
        const xml = await body(editor);
        const copy = xml.indexOf('<w:ins ');
        expect(copy).toBeGreaterThan(xml.indexOf('<w:bookmarkStart '));
        expect(copy).toBeLessThan(xml.indexOf('<w:bookmarkEnd '));
      } finally {
        editor.destroy();
      }
    });
});
