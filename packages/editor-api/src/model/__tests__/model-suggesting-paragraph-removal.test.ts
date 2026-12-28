/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// In a browser editor in suggesting mode, every write that removes paragraphs leaves a suggestion:
// Reject restores the document, and Accept gives the document that the write asked for. The struck
// mark of a paragraph is `w:del` in `w:pPr/w:rPr` (CT_TrackChange, ECMA-376 Part 1 §17.13.5.15).
import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { reviewModule } from '@docx-editor.dev/pro';
import { createBrowser } from '../../runtime/browser.ts';
import type { RequestContext } from '../../runtime/request-context.ts';
import { createServer } from '../../runtime/server.ts';
import type { Body } from '../body.ts';
import type { Paragraph } from '../paragraph.ts';
import { cell, docx, p, row, table, WITH_FURNITURE } from './support/documents.ts';

type Write = (context: RequestContext, paragraphs: readonly Paragraph[]) => void | Promise<void>;

/** A saved part, without paragraph ids, their namespace, and the empty mark properties. */
const bodyXml = (bytes: Uint8Array, part = 'word/document.xml'): string =>
  strFromU8(unzipSync(bytes)[part] as Uint8Array)
    .replace(/ (w14:(paraId|textId)|xmlns:w14)="[^"]*"/g, '')
    .replace(/ xml:space="preserve"/g, '')
    .replaceAll('<w:pPr><w:rPr/></w:pPr>', '')
    .replaceAll('<w:rPr/></w:pPr>', '</w:pPr>');

/** Decide on every change in the body, or in another story, then save. */
async function decided(
  bytes: Uint8Array,
  decision: 'acceptAll' | 'rejectAll',
  bodyOf?: (context: RequestContext) => Promise<Body>
) {
  const runtime = await createServer(bytes);
  try {
    return await runtime.run(async (context) => {
      (await (bodyOf?.(context) ?? context.document)).revisions[decision]();
      await context.sync();
      const paragraphs = context.document.body.paragraphs.load('items/text');
      await context.sync();
      return {
        texts: paragraphs.items.map((paragraph) => paragraph.text),
        bytes: await runtime.save(),
      };
    });
  } finally {
    runtime.dispose();
  }
}

async function suggest(bytes: Uint8Array, write: Write, throughPreview = false) {
  const host = document.createElement('div');
  const container = host.appendChild(document.createElement('div'));
  container.className = 'docx-paginated-surface';
  document.body.append(host);
  const editor = createDocxEditor({
    container,
    document: bytes,
    modules: [reviewModule()],
    author: 'Reviewer',
  });
  const runtime = createBrowser(editor, { author: 'Agent' });
  try {
    const untouched = new Uint8Array(await editor.save());
    editor.setEditingMode('suggesting');
    const batch = async (context: RequestContext) => {
      const paragraphs = context.document.body.paragraphs.load('items');
      await context.sync();
      await write(context, paragraphs.items);
      await context.sync();
    };
    const run = async () => {
      if (!throughPreview) return runtime.run(batch);
      const preview = await runtime.preview(batch);
      expect(bodyXml(new Uint8Array(await editor.save()))).toBe(bodyXml(untouched));
      await preview.commit();
    };
    const failure = await run().then(
      () => null,
      (error: unknown) => error
    );
    const saved = new Uint8Array(await editor.save());
    const undone = editor.exec({ type: 'undo' }).ok ? new Uint8Array(await editor.save()) : null;
    return { failure, saved, undone, untouched };
  } finally {
    runtime.dispose();
    editor.destroy();
    host.remove();
  }
}

const four = docx(`${p('one')}${p('two')}${p('three')}${p('four')}`);
const inCell = docx(
  `${p('before')}${table('<w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' + row(cell(p('a') + p('b') + p('c'))))}${p('after')}`
);
const across = (paragraphs: readonly Paragraph[], first: number, last: number) =>
  paragraphs[first]!.getRange('Content').expandTo(paragraphs[last]!.getRange('Content'));

/** Each write, the paragraphs that stand after Accept, and how many marks it strikes. */
const removals: readonly [string, Uint8Array, Write, readonly string[], number][] = [
  ['the first paragraph', four, (_, all) => all[0]!.delete(), ['two', 'three', 'four'], 1],
  ['a middle paragraph', four, (_, all) => all[1]!.delete(), ['one', 'three', 'four'], 1],
  [
    'two adjacent paragraphs in one batch',
    four,
    (_, all) => {
      all[1]!.delete();
      all[2]!.delete();
    },
    ['one', 'four'],
    2,
  ],
  ['a paragraph of a cell', inCell, (_, all) => all[2]!.delete(), ['before', 'a', 'c', 'after'], 1],
  // The refusal hint names this call for a paragraph that a deletion cannot remove.
  [
    'Paragraph.clear on the last one',
    four,
    (_, all) => all[3]!.clear(),
    ['one', 'two', 'three', ''],
    0,
  ],
  ['a range over two', four, (_, all) => across(all, 0, 1).delete(), ['', 'three', 'four'], 1],
  ['a range over three', four, (_, all) => across(all, 0, 2).delete(), ['', 'four'], 2],
  [
    'a replaced range over three',
    four,
    (_, all) => across(all, 0, 2).insertText('new', 'Replace'),
    ['new', 'four'],
    2,
  ],
  ['Body.clear', four, (context) => context.document.body.clear(), [''], 3],
  [
    'Body.insertText Replace',
    four,
    (context) => context.document.body.insertText('new', 'Replace'),
    ['new'],
    3,
  ],
  [
    'the body range',
    four,
    (context) => context.document.body.getRange('Content').delete(),
    [''],
    3,
  ],
];

describe('suggesting: a write that removes paragraphs', () => {
  for (const [name, bytes, write, accepted, marks] of removals) {
    test(`${name}: Reject restores it, Accept removes it, and one undo takes it back`, async () => {
      const { failure, saved, undone, untouched } = await suggest(bytes, write);
      expect(failure).toBeNull();
      const xml = bodyXml(saved);
      expect(
        xml.match(/<w:rPr><w:del [^>]*w:author="Reviewer"[^>]*\/><\/w:rPr>/g) ?? []
      ).toHaveLength(marks);
      expect(xml).not.toContain('w:author="Agent"');
      expect(bodyXml((await decided(saved, 'rejectAll')).bytes)).toBe(bodyXml(untouched));
      expect((await decided(saved, 'acceptAll')).texts).toEqual([...accepted]);
      expect(undone && bodyXml(undone)).toBe(bodyXml(untouched));
    });
  }

  for (const [name, bytes, write] of [
    ['the last paragraph', four, (_, all) => all[3]!.delete()],
    ['the last paragraph of a cell', inCell, (_, all) => all[3]!.delete()],
    ['a paragraph before a table', inCell, (_, all) => all[0]!.delete()],
  ] satisfies [string, Uint8Array, Write][]) {
    test(`${name} refuses and changes nothing`, async () => {
      const { failure, saved, untouched } = await suggest(bytes, write);
      expect(failure).toMatchObject({
        code: 'NotSupported',
        debugInfo: { innerError: { code: 'edit.tracked-structure-unsupported' } },
      });
      expect(bodyXml(saved)).toBe(bodyXml(untouched));
    });
  }
});

/** The furniture document with several paragraphs in its header and its note. */
const furnished = (() => {
  const files = unzipSync(WITH_FURNITURE);
  const rewrite = (part: string, from: string, to: string) => {
    const xml = strFromU8(files[part] as Uint8Array);
    expect(xml).toContain(from);
    files[part] = strToU8(xml.replace(from, to));
  };
  rewrite(
    'word/header1.xml',
    '<w:p><w:r><w:t>in the header</w:t></w:r></w:p>',
    p('h1') + p('h2') + p('h3')
  );
  rewrite(
    'word/footnotes.xml',
    '<w:p><w:r><w:t>in the footnote</w:t></w:r></w:p>',
    p('n1') + p('n2') + p('n3')
  );
  return zipSync(files);
})();
const headerOf = async (context: RequestContext) => {
  const section = context.document.sections.getFirst();
  await context.sync();
  const header = section.getHeader('Primary');
  await context.sync();
  return header;
};
const noteOf = async (context: RequestContext) => {
  const { body } = context.document.body.footnotes.getFirst();
  body.load('text');
  await context.sync();
  return body;
};

describe('suggesting: a write that removes paragraphs outside the body', () => {
  for (const [name, part, bodyOf] of [
    ['a header', 'word/header1.xml', headerOf],
    ['a footnote', 'word/footnotes.xml', noteOf],
  ] as const) {
    const textsIn = (bytes: Uint8Array) =>
      [...bodyXml(bytes, part).matchAll(/<w:p(?:>(.*?)<\/w:p>|\/>)/g)].map((match) =>
        [...(match[1] ?? '').matchAll(/<w:t>([^<]*)<\/w:t>/g)].map((text) => text[1]).join('')
      );
    for (const [what, write, accepted] of [
      [
        'a deleted paragraph',
        async (context) => {
          const { paragraphs } = await bodyOf(context);
          paragraphs.load('items');
          await context.sync();
          paragraphs.items[1]!.delete();
        },
        ['1', '3'],
      ],
      ['a clear', async (context) => (await bodyOf(context)).clear(), ['']],
      [
        'a replacement',
        async (context) => void (await bodyOf(context)).insertText('new', 'Replace'),
        ['new'],
      ],
    ] satisfies [string, Write, string[]][]) {
      test(`${name}: ${what} is a suggestion`, async () => {
        const { failure, saved, undone, untouched } = await suggest(furnished, write);
        expect(failure).toBeNull();
        expect(bodyXml(saved, part)).not.toBe(bodyXml(untouched, part));
        expect(bodyXml((await decided(saved, 'rejectAll', bodyOf)).bytes, part)).toBe(
          bodyXml(untouched, part)
        );
        const left = textsIn((await decided(saved, 'acceptAll', bodyOf)).bytes);
        expect(left.map((text) => text.replace(/^[hn](?=\d)/, ''))).toEqual(accepted);
        expect(undone && bodyXml(undone, part)).toBe(bodyXml(untouched, part));
      });
    }
  }
});

const stamp = (name: 'ins' | 'del', author: string, id: number) =>
  `w:${name} w:id="${id}" w:author="${author}" w:date="2026-09-01T00:00:00Z"`;
/** A paragraph that `author` suggested whole: its mark and its text. */
const pending = (kind: 'ins' | 'del', author: string, text: string) =>
  `<w:p><w:pPr><w:rPr><${stamp(kind, author, 90)}/></w:rPr></w:pPr><${stamp(kind, author, 91)}><w:r>` +
  (kind === 'ins' ? `<w:t>${text}</w:t>` : `<w:delText>${text}</w:delText>`) +
  `</w:r></w:${kind}></w:p>`;

describe('suggesting: a removal beside other suggestions', () => {
  for (const [name, where, at] of [
    ['before', 1, 'Before'],
    ['after', 1, 'After'],
    ['after the last paragraph', 3, 'After'],
  ] as const) {
    test(`the author's own new paragraph ${name} leaves at once`, async () => {
      const { failure, saved, untouched } = await suggest(four, async (context, all) => {
        const added = all[where]!.insertParagraph('mine', at);
        await context.sync();
        added.delete();
      });
      expect(failure).toBeNull();
      expect(bodyXml(saved)).toBe(bodyXml(untouched));
    });
  }

  test('a clear takes out the own new paragraphs and strikes the rest', async () => {
    const { failure, saved, untouched } = await suggest(four, async (context, all) => {
      all[1]!.insertParagraph('mine', 'After');
      await context.sync();
      context.document.body.clear();
    });
    expect(failure).toBeNull();
    expect(bodyXml(saved)).not.toContain('mine');
    expect(bodyXml((await decided(saved, 'rejectAll')).bytes)).toBe(bodyXml(untouched));
    expect((await decided(saved, 'acceptAll')).texts).toEqual(['']);
  });

  test("another author's new paragraph keeps their insertion under the deletion", async () => {
    const bytes = docx(p('one') + pending('ins', 'Ada', 'theirs') + p('three'));
    const { failure, saved } = await suggest(bytes, (_, all) => all[1]!.delete());
    expect(failure).toBeNull();
    expect(bodyXml(saved)).toMatch(
      /<w:rPr><w:ins [^>]*"Ada"[^>]*\/><w:del [^>]*"Reviewer"[^>]*\/><\/w:rPr>/
    );
    expect((await decided(saved, 'acceptAll')).texts).toEqual(['one', 'three']);
  });

  test("another author's deletion keeps their name", async () => {
    const bytes = docx(p('one') + pending('del', 'Ada', 'theirs') + p('three'));
    const single = await suggest(bytes, (_, all) => all[1]!.delete());
    expect(single.failure).toBeNull();
    expect(bodyXml(single.saved)).toBe(bodyXml(single.untouched));

    const all = await suggest(bytes, (context) => context.document.body.clear());
    expect(all.failure).toBeNull();
    expect(bodyXml(all.saved).match(/<w:rPr><w:del [^>]*"Ada"/g)).toHaveLength(1);
    expect((await decided(all.saved, 'acceptAll')).texts).toEqual(['']);
    expect((await decided(all.saved, 'rejectAll')).texts).toEqual(['one', 'theirs', 'three']);
  });

  test("an own new paragraph leaves another person's comment and bookmark behind", async () => {
    const own = pending('ins', 'Reviewer', 'mine');
    for (const anchor of [
      '<w:commentRangeStart w:id="0"/>',
      '<w:r><w:commentReference w:id="0"/></w:r>',
      '<w:bookmarkStart w:id="1" w:name="Theirs"/>',
      '<w:customXmlInsRangeStart w:author="Ada" w:id="1"/>',
    ]) {
      const bytes = docx(p('one') + own.replace('</w:pPr>', `</w:pPr>${anchor}`) + p('three'));
      const { failure, saved } = await suggest(bytes, (_, all) => all[1]!.delete());
      expect(failure).toBeNull();
      expect(bodyXml(saved)).not.toContain('mine');
      expect(bodyXml(saved)).toContain(anchor);
      expect((await decided(saved, 'rejectAll')).texts).toEqual(['one', 'three']);
    }
    const proofed = own.replace('</w:pPr>', '</w:pPr><w:proofErr w:type="spellStart"/>');
    const { saved } = await suggest(docx(p('one') + proofed + p('three')), (_, all) =>
      all[1]!.delete()
    );
    expect(bodyXml(saved)).toBe(bodyXml(docx(p('one') + p('three'))));
  });

  test('an own new paragraph with an empty content control refuses', async () => {
    const control = '<w:sdt><w:sdtPr><w:alias w:val="Theirs"/></w:sdtPr><w:sdtContent/></w:sdt>';
    const own = pending('ins', 'Reviewer', 'mine').replace('</w:pPr>', `</w:pPr>${control}`);
    const { failure, saved, untouched } = await suggest(
      docx(p('one') + own + p('three')),
      (_, all) => all[1]!.delete()
    );
    expect(failure).toMatchObject({
      code: 'NotSupported',
      debugInfo: { innerError: { code: 'edit.tracked-structure-unsupported' } },
    });
    expect(bodyXml(saved)).toBe(bodyXml(untouched));
  });

  // `TrackMineOnly` refuses each of these paragraphs. Suggesting takes them as the keyboard does.
  for (const [name, bytes] of [
    [
      'its own pending text',
      docx(
        p('one') +
          `<w:p><w:r><w:t>two </w:t></w:r><${stamp('ins', 'Reviewer', 9)}><w:r><w:t>mine</w:t></w:r></w:ins></w:p>` +
          p('three')
      ),
    ],
    [
      "another author's formatting change",
      docx(
        p('one') +
          `<w:p><w:pPr><w:jc w:val="center"/><w:pPrChange w:id="9" w:author="Ada"><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>two</w:t></w:r></w:p>` +
          p('three')
      ),
    ],
    [
      'a next paragraph that starts with a pending change',
      docx(
        p('one') +
          p('two') +
          `<w:p><${stamp('ins', 'Ada', 9)}><w:r><w:t>th</w:t></w:r></w:ins><w:r><w:t>ree</w:t></w:r></w:p>`
      ),
    ],
    [
      'a previous mark that the author struck',
      docx(pending('del', 'Reviewer', 'gone') + p('two') + p('three')),
    ],
  ] as const) {
    test(`a paragraph with ${name} can go`, async () => {
      const { failure, saved } = await suggest(bytes, (_, all) => all[1]!.delete());
      expect(failure).toBeNull();
      const { texts } = await decided(saved, 'acceptAll');
      expect(texts).toEqual(name.startsWith('a previous') ? ['three'] : ['one', 'three']);
    });
  }

  test('a second clear changes nothing', async () => {
    const once = await suggest(four, (context) => context.document.body.clear());
    const twice = await suggest(four, async (context) => {
      context.document.body.clear();
      await context.sync();
      context.document.body.clear();
    });
    expect(twice.failure).toBeNull();
    const undated = (bytes: Uint8Array) => bodyXml(bytes).replace(/ w:date="[^"]*"/g, '');
    expect(undated(twice.saved)).toBe(undated(once.saved));
  });
});

describe('suggesting: a removal around content that stays', () => {
  const section = '<w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>section</w:t></w:r></w:p>';
  const control = `<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent>${p('inner')}</w:sdtContent></w:sdt>`;

  test('a clear keeps a section paragraph and a content control, as it does untracked', async () => {
    for (const [stays, left] of [
      [section, 3],
      [control, 3],
    ] as const) {
      const bytes = docx(p('one') + p('two') + stays + p('four') + p('five'));
      const { failure, saved, untouched } = await suggest(bytes, (context) =>
        context.document.body.clear()
      );
      expect(failure).toBeNull();
      const kept = stays === section ? '<w:sectPr/>' : '<w:id w:val="5"/>';
      const accepted = await decided(saved, 'acceptAll');
      expect(bodyXml(accepted.bytes)).toContain(kept);
      expect(accepted.texts.join('')).toBe('');
      expect(accepted.texts.length).toBeLessThanOrEqual(left);
      expect(bodyXml((await decided(saved, 'rejectAll')).bytes)).toBe(bodyXml(untouched));
    }
  });

  test('a paragraph that ends a section refuses', async () => {
    const { failure, saved, untouched } = await suggest(
      docx(p('one') + section + p('three')),
      (_, all) => all[1]!.delete()
    );
    expect(failure).toMatchObject({
      code: 'NotSupported',
      debugInfo: { innerError: { code: 'edit.section-mark' } },
    });
    expect(bodyXml(saved)).toBe(bodyXml(untouched));
  });

  test('a range refuses where its first paragraph keeps a control that Accept would empty', async () => {
    const inline = `<w:sdt><w:sdtPr><w:id w:val="6"/></w:sdtPr><w:sdtContent><w:r><w:t>held</w:t></w:r></w:sdtContent></w:sdt>`;
    const holds = (before: string) =>
      docx(`<w:p><w:r><w:t>${before}</w:t></w:r>${inline}</w:p>${p('two')}${p('three')}`);
    const from = (offset: 'Start' | 'End') => (_: RequestContext, all: readonly Paragraph[]) =>
      all[0]!.getRange(offset).expandTo(all[1]!.getRange('Content')).delete();

    const kept = await suggest(holds('one '), from('End'));
    expect(kept.failure).toMatchObject({
      code: 'NotSupported',
      debugInfo: { innerError: { code: 'edit.tracked-structure-unsupported' } },
    });
    expect(bodyXml(kept.saved)).toBe(bodyXml(kept.untouched));

    for (const before of ['one ', '']) {
      const whole = await suggest(holds(before), from('Start'));
      expect(whole.failure).toBeNull();
      const accepted = await decided(whole.saved, 'acceptAll');
      expect(accepted.texts).toEqual(['', 'three']);
      expect(bodyXml(accepted.bytes)).not.toContain('<w:sdt>');
      expect(bodyXml((await decided(whole.saved, 'rejectAll')).bytes)).toBe(
        bodyXml(whole.untouched)
      );
    }
  });

  test('a bookmark boundary between paragraphs does not block a removal', async () => {
    const bytes = docx(
      `${p('one')}<w:bookmarkStart w:id="1" w:name="B"/>${p('two')}<w:bookmarkEnd w:id="1"/>${p('three')}`
    );
    const { failure, saved, untouched } = await suggest(bytes, (_, all) => all[0]!.delete());
    expect(failure).toBeNull();
    expect((await decided(saved, 'acceptAll')).texts).toEqual(['two', 'three']);
    expect(bodyXml((await decided(saved, 'rejectAll')).bytes)).toBe(bodyXml(untouched));
  });
});

test('suggesting: a preview shows the same suggestion and commits it', async () => {
  const undated = (bytes: Uint8Array) => bodyXml(bytes).replace(/ w:date="[^"]*"/g, '');
  for (const write of [
    (_, all) => all[1]!.delete(),
    (context) => context.document.body.clear(),
    // A later sync takes back what an earlier one proposed, and the document does not hold it.
    async (context) => {
      const added = context.document.body.insertParagraph('mine', 'Start');
      await context.sync();
      added.delete();
    },
    async (context) => {
      context.document.body.insertText('N1\nN2\nN3', 'Replace');
      await context.sync();
      context.document.body.insertText('M', 'Replace');
    },
  ] satisfies Write[]) {
    const direct = await suggest(four, write);
    const previewed = await suggest(four, write, true);
    expect(direct.failure).toBeNull();
    expect(previewed.failure).toBeNull();
    expect(undated(previewed.saved)).toBe(undated(direct.saved));
    if (undated(previewed.saved) !== undated(previewed.untouched))
      expect(previewed.undone && bodyXml(previewed.undone)).toBe(bodyXml(previewed.untouched));
  }
});

test('suggesting: a preview refuses with the code that the document gives', async () => {
  for (const write of [
    (_, all) => all[0]!.delete(),
    (context) => context.document.body.clear(),
  ] satisfies Write[]) {
    const direct = await suggest(inCell, write);
    const previewed = await suggest(inCell, write, true);
    const refusal = {
      code: 'NotSupported',
      debugInfo: { innerError: { code: 'edit.tracked-structure-unsupported' } },
    };
    expect(direct.failure).toMatchObject(refusal);
    expect(previewed.failure).toMatchObject(refusal);
  }
});
