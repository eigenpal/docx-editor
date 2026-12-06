// The font-family scan of a large open: the first page asks only for the faces of the blocks
// the mount lays out, and the opening slices ask for the faces of later blocks before they lay
// those blocks out. A fixed configuration still gets a substitution plan for every family, and
// a resolver failure for a late family still reaches `onFontError`.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { openTreeSession } from '../../binding/tree-session.ts';
import type { EditorFontError } from '../../contracts/editor.ts';
import { createDocxEditor } from '../docx-editor.ts';
import type { FontResolutionRequest } from '../font-composition.ts';
import { createLiveFontResolution, type LiveFontRequest } from '../live-font-resolution.ts';
import { createOpeningFontScan } from '../opening-font-scan.ts';
import { bodyBlocksOf, resolverGlyphFontFamilies } from '../resolver-glyph-font-families.ts';
import {
  PROGRESSIVE_OPEN_FIRST_BLOCKS,
  progressiveOpenPending,
} from '../surface-progressive-open.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const NUMBERING = `${OD.replace('officeDocument', 'numbering')}`;

/**
 * A simple field (`w:fldSimple`, `CT_SimpleField`, ECMA-376 Part 1 §17.16.19) holding a SYMBOL
 * field (§17.16.5.61), whose `\f` switch names the font `face`.
 */
const symbolField = (face: string) =>
  `<w:p><w:fldSimple w:instr='SYMBOL 74 \\f "${face}"'><w:r><w:t>J</w:t></w:r></w:fldSimple></w:p>`;
const plain = (index: number) =>
  `<w:p><w:r><w:t>Paragraph ${index} with a little ordinary sentence text.</w:t></w:r></w:p>`;
const listItem =
  '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>item</w:t></w:r></w:p>';

/** `count` plain paragraphs, then `tail`, with a numbering part whose marker face is `Marker Face`. */
function bytes(count: number, tail: string, filler = 0): Uint8Array {
  const body = Array.from({ length: count }, (_, index) => plain(index)).join('') + tail;
  const lines: string[] = [];
  for (let line = 0, total = 0; total < filler; line += 1) {
    const text = `filler line ${line} carrying a little ordinary sentence text.\n`;
    lines.push(text);
    total += text.length;
  }
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="bin" ContentType="application/octet-stream"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${NUMBERING}" Target="numbering.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
    'word/numbering.xml': strToU8(
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="x"/><w:rPr><w:rFonts w:ascii="Marker Face"/></w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`
    ),
    ...(filler ? { 'word/media/filler.bin': strToU8(lines.join('')) } : {}),
  });
}

function session(data: Uint8Array) {
  const opened = openTreeSession(data);
  if (!opened.ok) throw new Error(opened.reason);
  return opened.session;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('glyph families of a body prefix', () => {
  test('a prefix leaves out the faces of later blocks, and the whole body has them', () => {
    const opened = session(bytes(200, symbolField('Late Face') + listItem));
    expect(resolverGlyphFontFamilies(opened, 64)).not.toContain('Late Face');
    expect(resolverGlyphFontFamilies(opened, 64)).not.toContain('Marker Face');
    expect(resolverGlyphFontFamilies(opened)).toContain('Late Face');
    expect(resolverGlyphFontFamilies(opened)).toContain('Marker Face');
  });

  test('a growing prefix finds list marker faces in the blocks each step adds', () => {
    const opened = session(bytes(200, listItem + plain(201)));
    expect(resolverGlyphFontFamilies(opened, 64)).not.toContain('Marker Face');
    expect(resolverGlyphFontFamilies(opened, 150)).not.toContain('Marker Face');
    // The step to 201 reads only blocks 150 to 200, where the list item is.
    expect(resolverGlyphFontFamilies(opened, 201)).toContain('Marker Face');
    // A limit at or past the end is the whole body.
    expect(resolverGlyphFontFamilies(opened, 10_000)).toEqual(resolverGlyphFontFamilies(opened));
  });
});

describe('opening font scan', () => {
  function scanOf(data: Uint8Array) {
    const opened = session(data);
    const asked = new Set<string>();
    const log = { requests: 0, finished: 0, resolving: false };
    const scan = createOpeningFontScan({
      session: () => opened,
      asked: (family) => asked.has(family),
      resolving: () => log.resolving,
      request: () => {
        log.requests += 1;
      },
      finished: () => {
        log.finished += 1;
      },
    });
    scan.begin(opened);
    return { opened, scan, asked, log };
  }

  test('starts at the blocks the mount lays out, and reads the rest step by step', async () => {
    const { opened, scan, log } = scanOf(bytes(300, plain(301)));
    const total = bodyBlocksOf(opened).length;
    expect(scan.limit()).toBe(PROGRESSIVE_OPEN_FIRST_BLOCKS);
    const epoch = scan.epoch();
    expect(scan.ahead(150, () => false, false)).toBe(true);
    expect(scan.limit()).toBe(150);
    expect(scan.epoch()).toBe(epoch + 1);
    expect(log.requests).toBe(1);
    expect(scan.ahead(total, () => false, false)).toBe(true);
    expect(scan.limit()).toBeUndefined();
    // The end is announced a microtask later, never from inside the slice.
    expect(log.finished).toBe(0);
    await Promise.resolve();
    expect(log.finished).toBe(1);
  });

  test('a short body is read whole before the mount', () => {
    const { scan } = scanOf(bytes(20, symbolField('Late Face')));
    expect(scan.limit()).toBeUndefined();
    expect(scan.ahead(1_000, () => false, false)).toBe(true);
  });

  test('a slice waits for a new face while a resolution is on its way', () => {
    const { opened, scan, asked, log } = scanOf(bytes(300, symbolField('Late Face')));
    for (const family of resolverGlyphFontFamilies(opened, PROGRESSIVE_OPEN_FIRST_BLOCKS))
      asked.add(family);
    const total = bodyBlocksOf(opened).length;
    // Nothing new in these blocks: no wait.
    expect(scan.ahead(150, () => false, false)).toBe(true);
    log.resolving = true;
    expect(scan.ahead(total, () => false, false)).toBe(false);
    expect(scan.limit()).toBeUndefined();
    // Still on its way: the next slice waits too.
    expect(scan.ahead(total, () => false, false)).toBe(false);
    // A reader that must finish the opening never waits.
    expect(scan.ahead(total, () => false, true)).toBe(true);
  });

  test('the wait ends with the resolution', () => {
    const { opened, scan, log } = scanOf(bytes(300, symbolField('Late Face')));
    log.resolving = true;
    expect(scan.ahead(bodyBlocksOf(opened).length, () => false, false)).toBe(false);
    log.resolving = false;
    expect(scan.ahead(bodyBlocksOf(opened).length, () => false, false)).toBe(true);
  });

  test('a deadline ends the slice between warm-up calls and the next slice resumes', () => {
    const { opened, scan } = scanOf(bytes(300, plain(301)));
    const total = bodyBlocksOf(opened).length;
    expect(scan.ahead(total, () => true, false)).toBe(false);
    expect(scan.limit()).toBe(PROGRESSIVE_OPEN_FIRST_BLOCKS);
    expect(scan.ahead(total, () => false, false)).toBe(true);
    expect(scan.limit()).toBeUndefined();
  });

  test('done ends a scan that the opening did not finish', async () => {
    const { scan, log } = scanOf(bytes(300, plain(301)));
    scan.done();
    expect(scan.limit()).toBeUndefined();
    expect(log.requests).toBe(1);
    await Promise.resolve();
    expect(log.finished).toBe(1);
    scan.done();
    expect(log.requests).toBe(1);
  });
});

describe('a fixed configuration and the families epoch', () => {
  test('a new epoch asks for new families once; a face alone does not', async () => {
    let epoch = 0;
    let families = ['Calibri'];
    let faces = [{ family: 'Calibri', weight: 400, style: 'normal' as const }];
    const requests: LiveFontRequest[] = [];
    const queue = createLiveFontResolution(
      () => ({
        generation: 1,
        dynamic: false,
        families: () => families,
        faces: () => faces,
        familiesEpoch: epoch,
      }),
      async (request) => void requests.push(request)
    );
    queue.schedule(true);
    await tick();
    expect(requests).toHaveLength(1);
    // A face that text uses for the first time asks nothing of a fixed configuration.
    faces = [...faces, { family: 'Calibri', weight: 700, style: 'normal' }];
    queue.schedule();
    await tick();
    expect(requests).toHaveLength(1);
    // The scan found a family: the plan must cover it.
    families = ['Calibri', 'Late Face'];
    epoch += 1;
    queue.schedule();
    await tick();
    expect(requests).toHaveLength(2);
    expect(requests[1]!.families).toEqual(['Late Face']);
    expect(requests[1]!.documentFamilies).toEqual(['Calibri', 'Late Face']);
    // The same epoch asks nothing again.
    queue.schedule();
    await tick();
    expect(requests).toHaveLength(2);
    // A new epoch without a new family asks nothing either.
    epoch += 1;
    queue.schedule();
    await tick();
    expect(requests).toHaveLength(2);
  });
});

test('a family asked for before text uses it is not asked again for its regular face', async () => {
  let families = ['Calibri'];
  let faces = [{ family: 'Calibri', weight: 400, style: 'normal' as const }];
  const requests: LiveFontRequest[] = [];
  const queue = createLiveFontResolution(
    () => ({ generation: 1, dynamic: true, families: () => families, faces: () => faces }),
    async (request) => void requests.push(request)
  );
  queue.schedule(true);
  await tick();
  // A later block names a new family: the request asks for its regular face.
  families = ['Calibri', 'Late Face'];
  queue.schedule();
  await tick();
  expect(requests).toHaveLength(2);
  // Its page lays out in that face: nothing new to ask.
  faces = [...faces, { family: 'Late Face', weight: 400, style: 'normal' }];
  queue.schedule();
  await tick();
  expect(requests).toHaveLength(2);
  // A bold run in it is a new face.
  faces = [...faces, { family: 'Late Face', weight: 700, style: 'normal' }];
  queue.schedule();
  await tick();
  expect(requests).toHaveLength(3);
});

describe('a large open', () => {
  // Past the content size at which an open yields a frame and prepares in steps.
  const FILLER = 1024 * 1024;

  async function until(check: () => boolean, timeoutMs = 30_000): Promise<void> {
    const start = Date.now();
    while (!check()) {
      if (Date.now() - start > timeoutMs) throw new Error('condition not reached in time');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  test('the first page asks only for early faces; a late face is asked before its page lays out', async () => {
    const seen: { families: readonly string[]; mounted: boolean; opening: boolean }[] = [];
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: bytes(400, symbolField('Late Face'), FILLER),
      fonts: (request: FontResolutionRequest) => {
        const surface = editor.surface;
        seen.push({
          families: request.families,
          mounted: surface !== null,
          opening: surface !== null && progressiveOpenPending(surface),
        });
        return undefined;
      },
    });
    try {
      await until(() => seen.some((entry) => entry.families.includes('Late Face')));
      // The first request ran before the mount, without the late face.
      expect(seen[0]!.mounted).toBe(false);
      expect(seen[0]!.families).not.toContain('Late Face');
      // The late face was asked for while the opening still had pages to lay out.
      const late = seen.find((entry) => entry.families.includes('Late Face'))!;
      expect(late.mounted).toBe(true);
      expect(late.opening).toBe(true);
      await until(() => editor.surface !== null && !progressiveOpenPending(editor.surface));
    } finally {
      editor.destroy();
      container.remove();
    }
  }, 60_000);

  test('a resolver failure for a late face reaches onFontError', async () => {
    const errors: EditorFontError[] = [];
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: bytes(400, symbolField('Late Face'), FILLER),
      fonts: (request: FontResolutionRequest) => {
        if (request.families.includes('Late Face')) throw new Error('offline');
        return undefined;
      },
      onFontError: (error) => errors.push(error),
    });
    try {
      await until(() => errors.length > 0);
      expect(errors).toHaveLength(1);
      await until(() => editor.surface !== null && !progressiveOpenPending(editor.surface));
    } finally {
      editor.destroy();
      container.remove();
    }
  }, 60_000);
});
