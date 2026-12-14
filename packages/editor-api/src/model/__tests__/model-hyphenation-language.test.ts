/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/editor-api/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Document hyphenation settings (ECMA-376 Part 1, §17.15.1.10, §17.15.1.22, §17.15.1.37,
// §17.15.1.53) and the language of text (`w:lang`, §17.3.2.20) through the Office.js shape.
import { expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createServer } from '../../runtime/server.ts';
import { LanguageId } from '../language-id.ts';
import { docx, p, reopen, serverRuntime } from './support/documents.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** A document with a styles part, an optional settings part, and the body `body`. */
function document(body: string, settings?: string): Uint8Array {
  const overrides =
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    (settings === undefined
      ? ''
      : '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>');
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        `${overrides}</Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}/styles" Target="styles.xml"/>` +
        (settings === undefined
          ? ''
          : `<Relationship Id="rId2" Type="${OD}/settings" Target="settings.xml"/>`) +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
        '<w:lang w:val="en-US" w:eastAsia="ja-JP" w:bidi="ar-SA"/></w:rPr></w:rPrDefault></w:docDefaults>' +
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Danish"><w:name w:val="Danish text"/>' +
        '<w:rPr><w:lang w:val="da-DK"/></w:rPr></w:style></w:styles>'
    ),
    ...(settings === undefined
      ? {}
      : { 'word/settings.xml': strToU8(`<w:settings xmlns:w="${W}">${settings}</w:settings>`) }),
  });
}

const run = (text: string, properties = ''): string =>
  `<w:r>${properties ? `<w:rPr>${properties}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;

async function partOf(runtime: { save(): Promise<Uint8Array> }, name: string): Promise<string> {
  return strFromU8(unzipSync(await runtime.save())[name]!);
}

test('hyphenation settings read the stated values and the defaults of an absent element', async () => {
  const stated = await serverRuntime(
    document(
      p('Body'),
      '<w:defaultTabStop w:val="720"/><w:autoHyphenation/><w:consecutiveHyphenLimit w:val="2"/>' +
        '<w:hyphenationZone w:val="425"/><w:doNotHyphenateCaps/><w:compat/>'
    )
  );
  await stated.run(async (context) => {
    const doc = context.document;
    doc.load('autoHyphenation,hyphenateCaps,hyphenationZone,consecutiveHyphensLimit');
    await context.sync();
    expect(doc.autoHyphenation).toBe(true);
    expect(doc.hyphenateCaps).toBe(false);
    expect(doc.hyphenationZone).toBe(21.25);
    expect(doc.consecutiveHyphensLimit).toBe(2);
  });
  const absent = await serverRuntime(docx(p('Body')));
  await absent.run(async (context) => {
    const doc = context.document;
    doc.load('autoHyphenation,hyphenateCaps,hyphenationZone,consecutiveHyphensLimit');
    await context.sync();
    expect(doc.autoHyphenation).toBe(false);
    expect(doc.hyphenateCaps).toBe(true);
    expect(doc.hyphenationZone).toBe(18);
    expect(doc.consecutiveHyphensLimit).toBe(0);
  });
});

test('hyphenation writes are one settings write in schema order and survive reopen', async () => {
  const runtime = await serverRuntime(
    document(p('Body'), '<w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:compat/>')
  );
  await runtime.run(async (context) => {
    const doc = context.document;
    doc.hyphenateCaps = false;
    doc.consecutiveHyphensLimit = 3;
    doc.hyphenationZone = 9;
    doc.autoHyphenation = true;
    await context.sync();
    // The assignment is the loaded value after the sync.
    expect(doc.autoHyphenation).toBe(true);
  });
  const settings = await partOf(runtime, 'word/settings.xml');
  expect(settings).toMatch(
    /<w:defaultTabStop[^>]*\/><w:autoHyphenation\/><w:consecutiveHyphenLimit w:val="3"\/><w:hyphenationZone w:val="180"\/><w:doNotHyphenateCaps\/><w:compat/
  );
  const saved = await reopen(runtime);
  await saved.run(async (context) => {
    const doc = context.document;
    doc.load('autoHyphenation,hyphenateCaps,hyphenationZone,consecutiveHyphensLimit');
    await context.sync();
    expect([
      doc.autoHyphenation,
      doc.hyphenateCaps,
      doc.hyphenationZone,
      doc.consecutiveHyphensLimit,
    ]).toEqual([true, false, 9, 3]);
    doc.autoHyphenation = false;
    doc.hyphenateCaps = true;
    doc.consecutiveHyphensLimit = 0;
    await context.sync();
  });
  const cleared = await partOf(saved, 'word/settings.xml');
  expect(cleared).not.toContain('autoHyphenation');
  expect(cleared).not.toContain('doNotHyphenateCaps');
  expect(cleared).not.toContain('consecutiveHyphenLimit');
  expect(cleared).toContain('<w:hyphenationZone w:val="180"/>');
});

test('hyphenationZone reports the stored twips after sync and reload', async () => {
  const runtime = await serverRuntime(document(p('Body'), '<w:compat/>'));
  await runtime.run(async (context) => {
    const doc = context.document;
    for (const [points, stored] of [
      [-0, 0],
      [9.02, 9],
      [9.03, 9.05],
      [1584, 1584],
    ] as const) {
      doc.hyphenationZone = points;
      await context.sync();
      expect(doc.hyphenationZone).toBe(stored);
      doc.load('hyphenationZone');
      await context.sync();
      expect(doc.hyphenationZone).toBe(stored);
    }
  });
});

test('a document without a settings part gets one on the first hyphenation write', async () => {
  const runtime = await serverRuntime(docx(p('Body')));
  await runtime.run(async (context) => {
    context.document.autoHyphenation = true;
    await context.sync();
  });
  expect(await partOf(runtime, 'word/settings.xml')).toContain('<w:autoHyphenation/>');
});

test('invalid hyphenation values and tracked settings writes refuse atomically', async () => {
  const runtime = await serverRuntime(document(p('Body'), '<w:compat/>'));
  const before = await partOf(runtime, 'word/settings.xml');
  expect(() =>
    runtime.run(async (context) => {
      (context.document as unknown as { autoHyphenation: unknown }).autoHyphenation = 'yes';
    })
  ).toThrow();
  await expect(
    runtime.run(async (context) => {
      context.document.autoHyphenation = true;
      // Check the input before rounding. This value would otherwise become zero.
      context.document.hyphenationZone = -0.01;
      await context.sync();
    })
  ).rejects.toMatchObject({ code: 'InvalidArgument' });
  await expect(
    runtime.run(async (context) => {
      context.document.consecutiveHyphensLimit = 1.5;
      await context.sync();
    })
  ).rejects.toMatchObject({ code: 'InvalidArgument' });
  const tracked = await createServer(await runtime.save(), { author: 'Agent' });
  await expect(
    tracked.run(async (context) => {
      context.document.changeTrackingMode = 'TrackMineOnly';
      await context.sync();
      context.document.autoHyphenation = true;
      await context.sync();
    })
  ).rejects.toMatchObject({ code: 'NotSupported' });
  expect(await partOf(tracked, 'word/settings.xml')).toBe(before);
});

test('languageId reads the language through the styles, and null where it is not agreed', async () => {
  const runtime = await serverRuntime(
    document(
      p('Plain') +
        '<w:p><w:pPr><w:pStyle w:val="Danish"/></w:pPr>' +
        run('Dansk') +
        '</w:p>' +
        `<w:p>${run('Deutsch', '<w:lang w:val="de-de"/>')}${run(' English')}</w:p>` +
        `<w:p>${run('Belgien', '<w:lang w:val="de-BE"/>')}</w:p>`
    )
  );
  await runtime.run(async (context) => {
    const paragraphs = context.document.body.paragraphs;
    paragraphs.load('items');
    await context.sync();
    const ranges = paragraphs.items.map((paragraph) => paragraph.getRange());
    for (const range of ranges) range.load('languageId');
    const german = context.document.body.search('Deutsch');
    german.load('items/languageId');
    await context.sync();
    expect(ranges.map((range) => range.languageId as string | null)).toEqual([
      'EnglishUS',
      'Danish',
      null,
      null,
    ]);
    expect(german.items[0]!.languageId).toBe(LanguageId.german);
  });
});

test('a languageId write states w:val, keeps the other languages, and joins the font write', async () => {
  const runtime = await serverRuntime(
    document(`<w:p>${run('Satz', '<w:lang w:val="en-US" w:eastAsia="ko-KR"/>')}</w:p>` + p('Other'))
  );
  await runtime.run(async (context) => {
    const range = context.document.body.paragraphs.getFirst().getRange();
    range.languageId = 'German';
    range.font.bold = true;
    await context.sync();
    range.load('languageId');
    await context.sync();
    expect(range.languageId).toBe('German');
  });
  const xml = await partOf(runtime, 'word/document.xml');
  expect(xml).toMatch(/<w:r><w:rPr><w:b\/><w:lang w:eastAsia="ko-KR" w:val="de-DE"\/>/);
  const saved = await reopen(runtime);
  await saved.run(async (context) => {
    const paragraphs = context.document.body.paragraphs;
    paragraphs.load('items');
    await context.sync();
    const [first, second] = paragraphs.items.map((paragraph) => paragraph.getRange());
    first!.load('languageId');
    second!.load('languageId');
    await context.sync();
    expect(first!.languageId).toBe('German');
    expect(second!.languageId).toBe('EnglishUS');
  });
});

test('languageId refuses an unknown name and a name with no language tag', async () => {
  const runtime = await serverRuntime(document(p('Body')));
  const before = await partOf(runtime, 'word/document.xml');
  await expect(
    runtime.run(async (context) => {
      const range = context.document.body.getRange();
      (range as unknown as { languageId: string }).languageId = 'Klingon';
      await context.sync();
    })
  ).rejects.toMatchObject({ code: 'InvalidArgument' });
  for (const name of ['NoProofing', 'LanguageNone'] as const) {
    await expect(
      runtime.run(async (context) => {
        context.document.body.getRange().languageId = name;
        await context.sync();
      })
    ).rejects.toMatchObject({ code: 'NotSupported' });
  }
  expect(await partOf(runtime, 'word/document.xml')).toBe(before);
});

test('with TrackMineOnly, a languageId write is a tracked formatting change', async () => {
  const runtime = await createServer(document(p('Text to tag')), { author: 'Agent' });
  await runtime.run(async (context) => {
    context.document.changeTrackingMode = 'TrackMineOnly';
    await context.sync();
    const range = context.document.body.paragraphs.getFirst().getRange();
    range.languageId = 'NorwegianBokmol';
    await context.sync();
    const revisions = context.document.revisions;
    revisions.load('items/type');
    await context.sync();
    expect(revisions.items.map((revision) => revision.type)).toEqual(['Property']);
  });
  const xml = await partOf(runtime, 'word/document.xml');
  expect(xml).toMatch(/<w:lang w:val="nb-NO"\/><w:rPrChange [^>]*w:author="Agent"/);
  await runtime.run(async (context) => {
    context.document.revisions.rejectAll();
    await context.sync();
    const range = context.document.body.paragraphs.getFirst().getRange();
    range.load('languageId');
    await context.sync();
    expect(range.languageId).toBe('EnglishUS');
  });
});

test('an agent turns on hyphenation and tags an inserted German paragraph', async () => {
  const runtime = await serverRuntime(document(p('An English opening paragraph.')));
  await runtime.run(async (context) => {
    const doc = context.document;
    doc.load('autoHyphenation');
    await context.sync();
    if (!doc.autoHyphenation) doc.autoHyphenation = true;
    const clause = doc.body.insertParagraph(
      'Die Vertragsparteien verpflichten sich zur Geheimhaltung.',
      'End'
    );
    // A write on an object that an edit creates needs the sync that creates it.
    await context.sync();
    clause.getRange().languageId = 'German';
    await context.sync();
  });
  expect(await partOf(runtime, 'word/settings.xml')).toContain('<w:autoHyphenation/>');
  expect(await partOf(runtime, 'word/document.xml')).toMatch(
    /<w:lang w:val="de-DE"\/>.*Vertragsparteien/
  );
});
