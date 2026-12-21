// The font-family scan of a large open: the first page asks only for the faces of the blocks
// the mount lays out, and the opening slices ask for the faces of later blocks before they lay
// those blocks out. A fixed configuration still gets a substitution plan for every family, and
// a resolver failure for a late family still reaches `onFontError`.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, spyOn, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { openTreeSessionView } from '../../binding/tree-session.ts';
import type { EditorFontError } from '../../contracts/editor.ts';
import { createDocxEditor } from '../docx-editor.ts';
import type { FontResolutionRequest } from '../font-composition.ts';
import { createLiveFontResolution, type LiveFontRequest } from '../live-font-resolution.ts';
import { createOpeningFontScan } from '../opening-font-scan.ts';
import { storyBlocks } from '../../layout/story-roots.ts';
import {
  bodyBlocksOf,
  declaredFontFamilies,
  firstOpeningLimit,
  resolverGlyphFontFamilies,
} from '../resolver-glyph-font-families.ts';
import {
  PROGRESSIVE_OPEN_FIRST_BLOCKS,
  progressiveOpenPending,
  progressiveOpenStepCount,
} from '../surface-progressive-open.ts';
import { documentBytes } from './shape-selection-fixture.ts';
import { readFileSync } from 'node:fs';
import { sha256FontBytes } from '../../layout/index.ts';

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
/** A run whose `w:rFonts` (`CT_Fonts`, ECMA-376 Part 1 §17.3.2.26) names `face`. */
const declaredRun = (face: string) =>
  `<w:p><w:r><w:rPr><w:rFonts w:ascii="${face}" w:hAnsi="${face}"/></w:rPr><w:t>late</w:t></w:r></w:p>`;
/** A symbol character (`w:sym`, `CT_Sym`, ECMA-376 Part 1 §17.3.3.30) drawn from `face`. */
const symbolCharacter = (face: string) =>
  `<w:p><w:r><w:sym w:font="${face}" w:char="F021"/></w:r></w:p>`;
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
  const opened = openTreeSessionView(data);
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

describe('symbol character faces of a body prefix', () => {
  test('a body symbol overrides the spelling in a header when its block enters the prefix', () => {
    // A header (w:hdr, CT_HdrFtr, ECMA-376 Part 1 §17.10.4) can use the
    // same w:sym face as a later block, with different capitalization.
    const opened = session(
      documentBytes(
        plain(1) + symbolCharacter('Body Face') + plain(2),
        symbolCharacter('BODY FACE') + symbolCharacter('Header Face')
      )
    );
    const early = resolverGlyphFontFamilies(opened, 1);
    expect(early).toContain('BODY FACE');
    expect(early).toContain('Header Face');
    const later = resolverGlyphFontFamilies(opened, 2);
    expect(later).toContain('Body Face');
    expect(later).not.toContain('BODY FACE');
    expect(later).toContain('Header Face');
    expect(later).toEqual(resolverGlyphFontFamilies(opened));
    expect(resolverGlyphFontFamilies(opened, 1)).toEqual(early);
  });

  test('a prefix reads w:sym faces in its own blocks only, and grows to later ones', () => {
    const opened = session(
      bytes(
        0,
        symbolCharacter('Early Face') +
          plain(1).repeat(199) +
          symbolCharacter('Late Face') +
          plain(2).repeat(20)
      )
    );
    // The whole-document answer walks every later page: the prefix must not ask for it.
    const whole = spyOn(opened, 'symbolFontFamilies');
    try {
      expect(resolverGlyphFontFamilies(opened, 64)).toContain('Early Face');
      expect(resolverGlyphFontFamilies(opened, 64)).not.toContain('Late Face');
      expect(resolverGlyphFontFamilies(opened, 150)).not.toContain('Late Face');
      // The step to 201 reads only blocks 150 to 200, and keeps the face found before.
      expect(resolverGlyphFontFamilies(opened, 201)).toEqual(
        expect.arrayContaining(['Early Face', 'Late Face'])
      );
      expect(whole).not.toHaveBeenCalled();
    } finally {
      whole.mockRestore();
    }
    // The whole body has both, as the session lists them.
    expect(resolverGlyphFontFamilies(opened)).toEqual(
      expect.arrayContaining(['Early Face', 'Late Face'])
    );
    expect(opened.symbolFontFamilies()).toEqual(['Early Face', 'Late Face']);
  });
});

describe('declared families of a body prefix', () => {
  test('the first font request stops after a cover page, with room for the first scroll', () => {
    const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    const opened = session(bytes(10, pageBreak + plain(11).repeat(10) + declaredRun('Late Face')));
    const first = firstOpeningLimit(opened);
    expect(first).toBeGreaterThan(11);
    expect(first).toBeLessThan(21);
    expect(declaredFontFamilies(opened, first)).not.toContain('Late Face');
    expect(declaredFontFamilies(opened, first + 1)).toContain('Late Face');
  });

  test('dense text needs fewer opening blocks than short paragraphs with line breaks', () => {
    const lineBreak = '<w:p><w:r><w:br/></w:r></w:p>';
    const dense = `<w:p><w:r><w:t>${'ordinary words '.repeat(24)}</w:t></w:r></w:p>`;
    const short = session(bytes(10, lineBreak + plain(11).repeat(70)));
    const long = session(bytes(10, dense.repeat(70)));
    expect(firstOpeningLimit(short)).toBe(PROGRESSIVE_OPEN_FIRST_BLOCKS);
    expect(firstOpeningLimit(long)).toBeLessThan(firstOpeningLimit(short));
  });

  test('a prefix leaves out a family that only a later run declares', () => {
    const opened = session(bytes(200, declaredRun('Late Face')));
    expect(declaredFontFamilies(opened, PROGRESSIVE_OPEN_FIRST_BLOCKS)).not.toContain('Late Face');
    expect(declaredFontFamilies(opened)).toContain('Late Face');
    // Past the first blocks, the whole document: one request carries every later family.
    expect(declaredFontFamilies(opened, PROGRESSIVE_OPEN_FIRST_BLOCKS + 1)).toContain('Late Face');
    expect(declaredFontFamilies(opened, 10_000)).toEqual(opened.documentFonts());
    // The read of a prefix leaves the whole document's list as it was.
    expect(opened.documentFonts()).toContain('Late Face');
  });
});

describe('opening font scan', () => {
  function scanOf(data: Uint8Array, waitBudgetMs?: number) {
    const opened = session(data);
    const asked = new Set<string>();
    let release: () => void = () => undefined;
    let settledNow = true;
    const log = { requests: 0, finished: 0, waits: 0 };
    const scan = createOpeningFontScan({
      fresh: () =>
        resolverGlyphFontFamilies(opened, scan.limit()).some((family) => !asked.has(family)),
      settled: () => {
        log.waits += 1;
        if (settledNow) return Promise.resolve();
        return new Promise<void>((resolve) => (release = resolve));
      },
      request: () => {
        log.requests += 1;
      },
      finished: () => {
        log.finished += 1;
      },
      ...(waitBudgetMs === undefined ? {} : { waitBudgetMs }),
    });
    scan.begin(opened);
    const control = {
      hold: () => void (settledNow = false),
      release: () => release(),
    };
    /** The body block at `index`, as the layout would pass it; null past the end. */
    const at = (index: number) => bodyBlocksOf(opened)[index] ?? null;
    return { opened, scan, asked, log, control, at };
  }

  test('restarting with a large table on page one yields before a whole-table font read', () => {
    const row = '<w:tr><w:tc><w:p><w:r><w:t>Value</w:t></w:r></w:p></w:tc></w:tr>';
    const { scan, opened } = scanOf(
      bytes(
        2,
        '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' + row.repeat(600) + '</w:tbl><w:p/>'
      )
    );
    const hooks = scan.hooksFor(opened);
    hooks.restart();
    expect(scan.limit()).toBe(2);
    expect(hooks.ahead(null, () => true, false)).toBe(false);
    expect(scan.limit()).toBe(2);
    hooks.done();
    expect(scan.limit()).toBeUndefined();
  });

  test('starts at the blocks the mount lays out, and reads the rest step by step', async () => {
    const { scan, log, at } = scanOf(bytes(300, plain(301)));
    expect(scan.limit()).toBe(PROGRESSIVE_OPEN_FIRST_BLOCKS);
    const epoch = scan.epoch();
    expect(scan.ahead(at(150), () => false, false)).toBe(true);
    expect(scan.limit()).toBe(150);
    expect(scan.epoch()).toBe(epoch + 1);
    expect(log.requests).toBe(1);
    expect(scan.ahead(null, () => false, false)).toBe(true);
    expect(scan.limit()).toBeUndefined();
    // The end is announced a microtask later, never from inside the slice.
    expect(log.finished).toBe(0);
    await Promise.resolve();
    expect(log.finished).toBe(1);
  });

  test('a short body is read whole before the mount', () => {
    const { scan } = scanOf(bytes(20, symbolField('Late Face')));
    expect(scan.limit()).toBeUndefined();
    expect(scan.ahead(null, () => false, false)).toBe(true);
  });

  test('a slice waits on the resolution, not by polling, and goes on when it settles', async () => {
    const { opened, scan, asked, log, control, at } = scanOf(bytes(300, symbolField('Late Face')));
    for (const family of resolverGlyphFontFamilies(opened, PROGRESSIVE_OPEN_FIRST_BLOCKS))
      asked.add(family);
    // Nothing new in these blocks: no wait.
    expect(scan.ahead(at(150), () => false, false)).toBe(true);
    expect(scan.waiting()).toBeNull();
    control.hold();
    expect(scan.ahead(null, () => false, false)).toBe(false);
    expect(scan.limit()).toBeUndefined();
    const waiting = scan.waiting();
    expect(waiting).not.toBeNull();
    // Still on its way: the next slice waits too, and asks nothing more.
    expect(scan.ahead(null, () => false, false)).toBe(false);
    expect(log.waits).toBe(1);
    control.release();
    await waiting;
    expect(scan.waiting()).toBeNull();
    expect(scan.ahead(null, () => false, false)).toBe(true);
  });

  test('a reader that must finish the opening never waits', () => {
    const { scan, control } = scanOf(bytes(300, symbolField('Late Face')));
    control.hold();
    expect(scan.ahead(null, () => false, false)).toBe(false);
    expect(scan.ahead(null, () => false, true)).toBe(true);
    expect(scan.waiting()).toBeNull();
  });

  test('a family the request never asks for makes no slice wait', () => {
    // `fresh` answers for the families the request names: a family past its cap, or one it
    // leaves out, is not among them.
    const opened = session(bytes(300, symbolField('Late Face')));
    let waits = 0;
    const scan = createOpeningFontScan({
      fresh: () => false,
      settled: () => ((waits += 1), new Promise<void>(() => undefined)),
      request: () => undefined,
      finished: () => undefined,
    });
    scan.begin(opened);
    expect(scan.ahead(null, () => false, false)).toBe(true);
    expect(scan.waiting()).toBeNull();
    expect(waits).toBe(0);
  });

  test('the waits of one opening share one bound', async () => {
    const data = bytes(300, symbolField('First Face') + plain(1) + symbolField('Second Face'));
    const { scan, control, at, opened, log } = scanOf(data, 30);
    const total = bodyBlocksOf(opened).length;
    control.hold();
    expect(scan.ahead(at(total - 2), () => false, false)).toBe(false);
    const started = performance.now();
    await scan.waiting();
    // The resolution never settled: the bound ended the wait.
    expect(performance.now() - started).toBeGreaterThanOrEqual(20);
    // The bound is spent: a later new face asks, and the slice does not wait for it.
    expect(scan.ahead(null, () => false, false)).toBe(true);
    expect(scan.waiting()).toBeNull();
    expect(log.waits).toBe(1);
  });

  test('a wait counts until it settles, not until the next slice runs', async () => {
    const data = bytes(300, symbolField('First Face') + plain(1) + symbolField('Second Face'));
    const { scan, at, opened, log } = scanOf(data, 100);
    const total = bodyBlocksOf(opened).length;
    expect(scan.ahead(at(total - 2), () => false, false)).toBe(false);
    await scan.waiting();
    // The resolution settled at once, but the next slice runs late: a held input method, a
    // busy edit, or a throttled tab. That delay is not time spent waiting for fonts.
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(scan.ahead(null, () => false, false)).toBe(false);
    expect(scan.waiting()).not.toBeNull();
    expect(log.waits).toBe(2);
  });

  test('a surface still opening leaves the scan of the next document alone', async () => {
    const first = session(bytes(300, symbolField('First Face')));
    const next = session(bytes(300, symbolField('Next Face')));
    let requests = 0;
    let finished = 0;
    const scan = createOpeningFontScan({
      fresh: () => true,
      settled: () => new Promise<void>(() => undefined),
      request: () => void (requests += 1),
      finished: () => void (finished += 1),
    });
    scan.begin(first);
    const firstHooks = scan.hooksFor(first);
    expect(firstHooks.ahead(bodyBlocksOf(first)[150], () => false, false)).toBe(false);
    expect(firstHooks.waiting()).not.toBeNull();
    // The next document prepares while the first surface still has slices to run.
    scan.begin(next);
    const asked = requests;
    expect(firstHooks.waiting()).toBeNull();
    expect(firstHooks.ahead(null, () => false, false)).toBe(true);
    firstHooks.done();
    await Promise.resolve();
    // The next document still reads only the blocks its mount lays out.
    expect(scan.limit()).toBe(PROGRESSIVE_OPEN_FIRST_BLOCKS);
    expect(requests).toBe(asked);
    expect(finished).toBe(0);
    // Its own surface's hooks read on.
    const nextHooks = scan.hooksFor(next);
    expect(nextHooks.ahead(null, () => false, true)).toBe(true);
    expect(scan.limit()).toBeUndefined();
    expect(requests).toBe(asked + 1);
  });

  test('a cut the scan cannot place reads nothing, and the end of the opening reads the rest', async () => {
    const { scan, log } = scanOf(bytes(300, symbolField('Late Face')));
    const requests = log.requests;
    // The layout's list still holds a block that an edit removed from the body.
    expect(scan.ahead({ id: 'removed-block' }, () => false, false)).toBe(true);
    expect(scan.limit()).toBe(PROGRESSIVE_OPEN_FIRST_BLOCKS);
    expect(log.requests).toBe(requests);
    scan.done();
    expect(scan.limit()).toBeUndefined();
    expect(log.requests).toBe(requests + 1);
    await Promise.resolve();
    expect(log.finished).toBe(1);
  });

  test('a deadline ends the slice between warm-up calls and the next slice resumes', () => {
    const { scan } = scanOf(bytes(300, plain(301)));
    expect(scan.ahead(null, () => true, false)).toBe(false);
    expect(scan.limit()).toBe(PROGRESSIVE_OPEN_FIRST_BLOCKS);
    expect(scan.ahead(null, () => false, false)).toBe(true);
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

  test('clear during a scan still asks for the families of the rest of the body', async () => {
    const { scan, log, at } = scanOf(bytes(300, symbolField('Late Face')));
    expect(scan.ahead(at(150), () => false, false)).toBe(true);
    const epoch = scan.epoch();
    const requests = log.requests;
    // A remount with no new font generation: the opening's slices are gone.
    scan.clear();
    expect(scan.limit()).toBeUndefined();
    expect(scan.epoch()).toBe(epoch + 1);
    expect(log.requests).toBe(requests + 1);
    await Promise.resolve();
    expect(log.finished).toBe(1);
    // A clear with no scan asks for nothing.
    scan.clear();
    expect(log.requests).toBe(requests + 1);
  });
});

describe('the scan and the layout count the same blocks', () => {
  /** A bookmark at body level, which the layout's block list leaves out. */
  const bookmark = (id: number) =>
    `<w:bookmarkStart w:id="${id}" w:name="b${id}"/><w:bookmarkEnd w:id="${id}"/>`;
  /** `inner`, in a block-level content control (`w:sdt`, ECMA-376 Part 1 §17.5.2.29). */
  const control = (inner: string) =>
    `<w:sdt><w:sdtPr/><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;

  test('a body that is one large content control is read in steps', () => {
    const inner = Array.from({ length: 300 }, (_, index) => plain(index)).join('');
    const opened = session(bytes(0, control(inner + symbolField('Late Face'))));
    const scan = createOpeningFontScan({
      fresh: () => false,
      settled: () => Promise.resolve(),
      request: () => undefined,
      finished: () => undefined,
    });
    scan.begin(opened);
    // Only the blocks the mount lays out are read before it.
    expect(scan.limit()).toBe(PROGRESSIVE_OPEN_FIRST_BLOCKS);
    expect(resolverGlyphFontFamilies(opened, scan.limit())).not.toContain('Late Face');
    const layout = storyBlocks(opened.part());
    expect(scan.ahead(layout[150], () => false, false)).toBe(true);
    expect(scan.limit()).toBe(150);
    expect(resolverGlyphFontFamilies(opened, scan.limit())).not.toContain('Late Face');
    expect(scan.ahead(null, () => false, false)).toBe(true);
    expect(scan.limit()).toBeUndefined();
  });

  test("a layout index past markers and controls reads the blocks the layout's prefix holds", () => {
    // Markers before the first blocks, and the late face inside a control that starts early.
    const markers = Array.from({ length: 80 }, (_, index) => bookmark(index)).join('');
    const early = Array.from({ length: 70 }, (_, index) => plain(index)).join('');
    const late = Array.from({ length: 100 }, (_, index) => plain(index)).join('');
    const opened = session(
      bytes(0, markers + early + control(late + symbolField('Late Face') + late) + late)
    );
    const scan = createOpeningFontScan({
      fresh: () => false,
      settled: () => Promise.resolve(),
      request: () => undefined,
      finished: () => undefined,
    });
    scan.begin(opened);
    const layout = storyBlocks(opened.part());
    const lateIndex = layout.findIndex((block) => JSON.stringify(block).includes('Late Face'));
    expect(lateIndex).toBeGreaterThan(PROGRESSIVE_OPEN_FIRST_BLOCKS);
    // A slice that lays out through the late paragraph reads it first.
    expect(scan.ahead(layout[lateIndex + 1], () => false, false)).toBe(true);
    expect(resolverGlyphFontFamilies(opened, scan.limit())).toContain('Late Face');
    // The flat index the scan reached is the late paragraph's, as the layout counts blocks.
    expect(bodyBlocksOf(opened)[scan.limit()! - 1]!.id).toBe(layout[lateIndex]!.id);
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

test('fresh names only families the request asks for, and settled waits for the chain', async () => {
  let families = ['Calibri'];
  let finish: () => void = () => undefined;
  let resolutions = 0;
  const queue = createLiveFontResolution(
    () => ({ generation: 1, dynamic: true, families: () => families }),
    () => {
      resolutions += 1;
      return new Promise<void>((resolve) => (finish = resolve));
    }
  );
  // Before the first resolution, every family is new.
  expect(queue.fresh()).toBe(true);
  queue.schedule(true);
  expect(queue.fresh()).toBe(false);
  // A family the request does not name (past its cap, or filtered out) is never fresh.
  families = ['Calibri'];
  expect(queue.fresh()).toBe(false);
  families = ['Calibri', 'Late Face'];
  expect(queue.fresh()).toBe(true);
  queue.schedule();
  let settled = false;
  void queue.settled().then(() => (settled = true));
  // The first resolution is still in flight; the second waits behind it.
  finish();
  await tick();
  expect(resolutions).toBe(2);
  expect(settled).toBe(false);
  finish();
  await tick();
  expect(settled).toBe(true);
  expect(queue.fresh()).toBe(false);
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

  /** Font work, and the late resolutions it queues, has settled. */
  async function settledFonts(editor: { fontMeasurement(): { resolving: boolean } }) {
    for (let quiet = 0; quiet < 5; quiet += 1) {
      await until(() => !editor.fontMeasurement().resolving);
      await tick();
    }
  }

  test.each([
    ['plain body', (tail: string) => bytes(400, tail, FILLER)],
    [
      'body in one content control',
      // A block-level content control (`w:sdt`, ECMA-376 Part 1 §17.5.2.29) around every block.
      (tail: string) =>
        bytes(
          0,
          `<w:sdt><w:sdtPr/><w:sdtContent>${Array.from({ length: 400 }, (_, index) => plain(index)).join('')}${tail}</w:sdtContent></w:sdt>`,
          FILLER
        ),
    ],
    // A symbol character names its face apart from w:rFonts (ECMA-376 Part 1 §17.3.3.30).
    ['late symbol character', () => bytes(400, symbolCharacter('Late Face'), FILLER)],
  ])(
    'the first page asks only for early faces; a late face is asked before its page lays out (%s)',
    async (_name, docxOf) => {
      const seen: { families: readonly string[]; mounted: boolean; opening: boolean }[] = [];
      const container = document.createElement('div');
      document.body.appendChild(container);
      const editor = createDocxEditor({
        container,
        document: docxOf(symbolField('Late Face')),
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
    },
    60_000
  );

  test('a family that only a later run declares is asked before its page, not before the first', async () => {
    const seen: { families: readonly string[]; mounted: boolean; opening: boolean }[] = [];
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: bytes(400, declaredRun('Late Face'), FILLER),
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
      expect(seen[0]!.mounted).toBe(false);
      expect(seen[0]!.families).not.toContain('Late Face');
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
      await until(() => editor.surface !== null && !progressiveOpenPending(editor.surface));
      await settledFonts(editor);
      // Once, also after the read of the whole body at the end of the opening.
      expect(errors).toHaveLength(1);
    } finally {
      editor.destroy();
      container.remove();
    }
  }, 60_000);

  test('a resolver that keeps failing during the opening reaches onFontError once', async () => {
    const errors: EditorFontError[] = [];
    let calls = 0;
    const middle = Array.from({ length: 1500 }, (_, index) => plain(index)).join('');
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      // Two late faces far apart, so the opening asks again in two of its slices.
      document: bytes(
        1500,
        symbolField('First Late Face') + middle + symbolField('Second Late Face'),
        FILLER
      ),
      fonts: () => {
        calls += 1;
        if (calls > 1) throw new Error('offline');
        return undefined;
      },
      onFontError: (error) => errors.push(error),
    });
    try {
      await until(() => editor.surface !== null && !progressiveOpenPending(editor.surface));
      await settledFonts(editor);
      expect(calls).toBeGreaterThanOrEqual(3);
      expect(errors).toHaveLength(1);
    } finally {
      editor.destroy();
      container.remove();
    }
  }, 60_000);

  test('a slice that waits for a font does not run again until the font settles', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = false;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: bytes(400, symbolField('Late Face'), FILLER),
      fonts: async (request: FontResolutionRequest) => {
        if (request.families.includes('Late Face')) {
          asked = true;
          await held;
        }
        return undefined;
      },
    });
    try {
      await until(() => asked);
      const before = progressiveOpenStepCount();
      await new Promise((resolve) => setTimeout(resolve, 150));
      // No chain of empty steps while the font is on its way.
      expect(progressiveOpenStepCount() - before).toBeLessThanOrEqual(1);
      release();
      await until(() => editor.surface !== null && !progressiveOpenPending(editor.surface));
    } finally {
      release();
      editor.destroy();
      container.remove();
    }
  }, 60_000);

  test('a fixed configuration reports each dropped or refused face once per load', async () => {
    const regular = new Uint8Array(
      readFileSync(new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url))
    );
    const oversized = new Uint8Array(regular.length + 1);
    const broken = new Uint8Array(4096).fill(7);
    const source = (family: string, id: string, data: Uint8Array) => ({
      request: { family, weight: 400, style: 'normal' as const },
      id,
      bytes: data,
      hash: sha256FontBytes(data),
      faceIndex: 0,
    });
    // Two late faces far apart, so the opening asks again in two of its slices.
    const middle = Array.from({ length: 1500 }, (_, index) => plain(index)).join('');
    const errors: EditorFontError[] = [];
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: bytes(
        1500,
        symbolField('First Late Face') + middle + symbolField('Second Late Face'),
        FILLER
      ),
      fonts: {
        maxFontBytes: regular.length,
        sources: [
          source('Base Face', 'base', regular),
          source('Big Face', 'big', oversized),
          source('Broken Face', 'broken', broken),
        ],
      },
      onFontError: (error) => errors.push(error),
    });
    try {
      await until(() => editor.surface !== null && !progressiveOpenPending(editor.surface));
      await settledFonts(editor);
      const messages = errors.map((error) => `${error.code}: ${error.request?.family}`);
      expect(messages.filter((message) => message.includes('Big Face'))).toHaveLength(1);
      expect(messages.filter((message) => message.includes('Broken Face'))).toHaveLength(1);
      expect(new Set(messages).size).toBe(messages.length);
    } finally {
      editor.destroy();
      container.remove();
    }
  }, 60_000);

  test('a face that only a later page uses leaves the laid-out pages: one full pass', async () => {
    const regular = new Uint8Array(
      readFileSync(new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url))
    );
    const source = (family: string) => ({
      request: { family, weight: 400, style: 'normal' as const },
      id: family,
      bytes: regular,
      hash: sha256FontBytes(regular),
      faceIndex: 0,
    });
    // Each body paragraph names Base Face in its `w:rFonts` (`CT_Fonts`, ECMA-376 Part 1
    // §17.3.2.26); one paragraph past the first page names Late Face.
    const based = (index: number) =>
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="Base Face" w:hAnsi="Base Face"/></w:rPr><w:t>Paragraph ${index} with a little ordinary sentence text.</w:t></w:r></w:p>`;
    const body = Array.from({ length: 400 }, (_, index) => based(index)).join('');
    const asked: (readonly string[])[] = [];
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: bytes(0, body + declaredRun('Late Face') + based(400), FILLER),
      // A resolver serves the faces asked for: Late Face only from the slice that reads its block.
      fonts: (request: FontResolutionRequest) => {
        asked.push(request.families);
        const served = request.families.filter((family) => family.endsWith(' Face'));
        return { sources: served.map(source) };
      },
    });
    try {
      await until(() => editor.surface !== null && !progressiveOpenPending(editor.surface));
      await settledFonts(editor);
      expect(asked[0]).toContain('Base Face');
      expect(asked[0]).not.toContain('Late Face');
      expect(asked.some((families) => families.includes('Late Face'))).toBe(true);
      expect(editor.fontMeasurement().measurer).toBe('shaped');
      // The answer for Late Face changes no face of the pages laid out before it, so they stay:
      // the opening is the only full pass.
      expect(editor.surface!.state().perf.fullPasses).toBe(1);
    } finally {
      editor.destroy();
      container.remove();
    }
  }, 60_000);

  test('a kept layout paints again when a later answer renames the face of its text', async () => {
    // The browser side of the fonts: the faces now in the font face set, by family name.
    const live = new Set<{ readonly family: string }>();
    class Face {
      constructor(readonly family: string) {}
      load() {
        return Promise.resolve(this);
      }
    }
    const view = document.defaultView as unknown as { FontFace?: unknown };
    const previous = {
      fonts: Object.getOwnPropertyDescriptor(document, 'fonts'),
      face: view.FontFace,
    };
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: {
        add: (face: Face) => live.add(face),
        delete: (face: Face) => live.delete(face),
      },
    });
    view.FontFace = Face;
    const regular = new Uint8Array(
      readFileSync(new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url))
    );
    const source = (family: string, weight: 400 | 700) => ({
      request: { family, weight, style: 'normal' as const },
      id: `${family}-${weight}`,
      bytes: regular,
      hash: sha256FontBytes(regular),
      faceIndex: 0,
    });
    const based = (index: number) =>
      `<w:p><w:r><w:rPr><w:rFonts w:ascii="Base Face" w:hAnsi="Base Face"/></w:rPr><w:t>Paragraph ${index} with a little ordinary sentence text.</w:t></w:r></w:p>`;
    const container = document.createElement('div');
    document.body.appendChild(container);
    let deliver = (): void => {};
    const editor = createDocxEditor({
      container,
      document: bytes(0, based(0) + based(1)),
      // The resolver gives the regular face at once and the bold face later. No text is bold,
      // so the late answer changes no laid-out face. One paint alias names every face of a
      // family, so the alias of Base Face changes, and the old alias leaves the font face set.
      fonts: () => ({
        sources: [source('Base Face', 400)],
        deferred: new Promise((resolve) => {
          deliver = () =>
            resolve({ sources: [source('Base Face', 400), source('Base Face', 700)] });
        }),
      }),
    });
    try {
      const aliases = () => new Set(container.innerHTML.match(/docx-embedded-[0-9a-z]+/g));
      const registered = () => new Set([...live].map((face) => face.family));
      // The regular face paints while the late faces are still on their way.
      await until(() => aliases().size === 1);
      const first = aliases();
      const layout = editor.surface!.layout();
      deliver();
      await until(() => !registered().has([...first][0]!));
      await settledFonts(editor);
      // The answer changed no laid-out face, so the layout stayed, and the pages name the
      // alias that is registered now.
      expect(editor.surface!.layout()).toBe(layout);
      expect(aliases().size).toBe(1);
      for (const alias of aliases()) expect(registered()).toContain(alias);
    } finally {
      editor.destroy();
      container.remove();
      if (previous.fonts) Object.defineProperty(document, 'fonts', previous.fonts);
      else Reflect.deleteProperty(document, 'fonts');
      view.FontFace = previous.face;
    }
  }, 60_000);
});
