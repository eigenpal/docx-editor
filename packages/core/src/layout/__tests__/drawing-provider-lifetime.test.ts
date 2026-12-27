// Two caches of text wrapping zones must not keep the drawing provider of a closed document.
//
// The provider reads each w:drawing (CT_Drawing, ECMA-376 Part 1, 17.3.3.9) through callbacks
// that reach the document session. These tests take the provider, the paragraph token and the
// epoch from the bundle that the editor uses, over a real session.
//
// They cover these two caches only, in documents without headers and footers:
// - An edit in a w:tbl (CT_Tbl, ECMA-376 Part 1, 17.4.37) remembers the wrap zones of the new
//   pages under their page list, also when the document has no drawing.
// - A continuous section (w:type, CT_SectType, ECMA-376 Part 1, 17.6.22) remembers the wrap zones
//   of the page it continues under that page. The page stays published when the section puts
//   nothing on it, as with a first paragraph that has w:pageBreakBefore (CT_OnOff, ECMA-376
//   Part 1, 17.3.1.23).

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { openTreeSession } from '@docx-editor.dev/core/binding';
import {
  ooxmlTreesEqual,
  type OoxmlElement,
  type TreeDocOp,
  type ValidatedImageBytesHandle,
} from '@docx-editor.dev/core/store';
import type { BlockLayoutResult } from '../column-balance-layout.ts';
import { earlierSectionZones } from '../continued-page-zones.ts';
import {
  observeExclusionZoneCollectionsForTest,
  type ExclusionZone,
} from '../drawing-exclusion.ts';
import type { InlineDrawingLayoutContext } from '../drawing-layout.ts';
import { convergeExclusionLayout } from '../exclusion-layout-steps.ts';
import { createInlineDrawingLayoutBundle } from '../inline-drawing-source.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createLayoutSession } from '../layout-session.ts';
import { drainLayoutSteps } from '../layout-steps.ts';
import type { PendingLine } from '../pending-line.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { BlockLayoutOptions } from '../semantic-layout-options.ts';
import type { PageRecord } from '../semantic-records.ts';

type Pages = readonly PageRecord[];

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const DML = 'http://schemas.openxmlformats.org/drawingml/2006';
const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
/** Two different pictures of one pixel. */
const PNGS = [
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mNgYPgPAAEDAQA2dBFAAAAAAElFTkSuQmCC',
].map(bytesOf);
// A 350pt by 210pt page with 20pt margins. The body holds twelve 14pt lines.
const measurer = createFixedMeasurer(6, 14);
const BODY_WIDTH = 310;

const section = (type = '') =>
  `<w:sectPr>${type ? `<w:type w:val="${type}"/>` : ''}<w:pgSz w:w="7000" w:h="4200"/>` +
  '<w:pgMar w:top="400" w:right="400" w:bottom="400" w:left="400" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>';
const para = (text: string, properties = '') =>
  `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const table = (rows: number) =>
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
  Array.from({ length: rows }, (_, at) => `<w:tr><w:tc>${para(`A${at}`)}</w:tc></w:tr>`).join('') +
  '</w:tbl>';
/** Picture 1 or 2 at the right margin. Text wraps around it, `gap` EMU away. */
const picture = (gap: number, id = 1) =>
  `<w:p><w:r><w:drawing><wp:anchor distT="0" distB="0" distL="${gap}" distR="${gap}" simplePos="0" ` +
  'relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
  '<wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="margin"><wp:align>right</wp:align></wp:positionH>' +
  '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
  '<wp:extent cx="762000" cy="635000"/><wp:wrapSquare wrapText="bothSides"/>' +
  `<wp:docPr id="${id}" name="Picture ${id}"/><a:graphic><a:graphicData uri="${DML}/picture"><pic:pic>` +
  '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
  `<pic:blipFill><a:blip r:embed="rId${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
  '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="762000" cy="635000"/></a:xfrm>' +
  '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor>' +
  '</w:drawing></w:r></w:p>';

const docx = (body: string) =>
  zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="png" ContentType="image/png"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/image" Target="media/image1.png"/>` +
        `<Relationship Id="rId2" Type="${R}/image" Target="media/image2.png"/></Relationships>`
    ),
    'word/media/image1.png': PNGS[0]!,
    'word/media/image2.png': PNGS[1]!,
    'word/document.xml': strToU8(
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${R}" ` +
        `xmlns:wp="${DML}/wordprocessingDrawing" xmlns:a="${DML}/main" xmlns:pic="${DML}/picture">` +
        `<w:body>${body}</w:body></w:document>`
    ),
  });

function open(bytes: Uint8Array) {
  const opened = openTreeSession(bytes);
  if (!opened.ok) throw new Error(opened.reason);
  const { session } = opened;
  const bundle = createInlineDrawingLayoutBundle({
    session,
    decodePort: {
      decode: async () => ({ pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 }),
    },
    onResourcesChanged: () => {},
  });
  const retained = {
    session: createLayoutSession(),
    cache: createParagraphLayoutCache<readonly PendingLine[]>(),
  };
  const pass = (kept: Partial<typeof retained>): Pages => {
    bundle.sync(session);
    const part = session.part();
    return layoutSemanticDocument(part, session.packageRevision(), {
      measurer,
      inlineDrawingLayout: bundle.bodyContext,
      drawingTokenForParagraph: (paragraph) =>
        bundle.drawingTokenForParagraph(paragraph, part.name),
      drawingLayoutEpoch: bundle.cacheTokenForPart(part.name),
      ...kept,
    }).pages;
  };
  const first = (kind: OoxmlElement['kind'], after = '') => {
    let reached = !after;
    const find = (node: OoxmlElement): string | undefined => {
      if (reached && node.kind === kind) return node.id;
      if (node.localName === after) reached = true;
      for (const child of node.children) {
        const found = child.kind === 'textValue' ? undefined : find(child as OoxmlElement);
        if (found) return found;
      }
      return undefined;
    };
    return find(session.part().root as OoxmlElement)!;
  };
  const apply = (op: TreeDocOp) => {
    const result = session.applyTreeOps([op]);
    if (!result.committed) throw new Error(String(result.reason));
  };
  return {
    session,
    bundle,
    lay: () => pass(retained),
    fresh: () => pass({}),
    /** Types at the start of the first paragraph after the first element named `after`. */
    type: (text: string, after = '') =>
      apply({ op: 'insertText', paragraphId: first('paragraph', after), offset: 0, text }),
    resizePicture: (cx: number, cy: number) =>
      apply({ op: 'resizeDrawing', drawingNodeId: first('drawing'), extentEmu: { cx, cy } }),
    /** Lays out once and waits until the picture is decoded. */
    settle: async () => {
      pass({});
      for (let turn = 0; turn < 50 && bundle.pendingResourceCount() > 0; turn += 1)
        await new Promise((resolve) => setTimeout(resolve, 0));
      expect(bundle.pendingResourceCount()).toBe(0);
    },
  };
}
type Doc = ReturnType<typeof open>;

const read = (value: unknown) => JSON.stringify(value);

async function collect() {
  // A read target of a WeakRef stays alive for the current job. Cross that boundary.
  for (let round = 0; round < 4; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    Bun.gc(true);
  }
}

const TRIES = 4;
/** Holds a value while its key lives, as a cache under a kept record does. */
const underRecord = new WeakMap<object, object>();
/** Keeps only what `keep` returns, for some closed documents. */
async function keepAfterClose<T extends object>(bytes: Uint8Array, keep: (doc: Doc) => T) {
  const closed = () => {
    const doc = open(bytes);
    const kept = keep(doc);
    const cached = { under: 'the kept record' };
    underRecord.set(kept, cached);
    const refs = {
      provider: new WeakRef<object>(doc.bundle.bodyContext),
      session: new WeakRef<object>(doc.session),
      cached: new WeakRef<object>(cached),
      canary: new WeakRef<object>({ kept: 'nothing' }),
    };
    doc.bundle.dispose();
    return { kept, before: read(kept), refs };
  };
  const runs = Array.from({ length: TRIES }, closed);
  await collect();
  // The kept records still read the same.
  for (const run of runs) expect(read(run.kept)).toBe(run.before);
  const gone = (name: 'provider' | 'session' | 'cached' | 'canary') =>
    runs.filter((run) => run.refs[name].deref() === undefined).length;
  // The counts tell the two apart: a value that only a cache holds stays, and a free one goes.
  expect(gone('cached')).toBe(0);
  expect(gone('canary')).toBeGreaterThanOrEqual(TRIES - 1);
  return { provider: gone('provider'), session: gone('session') };
}
/** The collector scans the stack, so one stale reference is allowed. More is retention. */
function expectReleased(gone: { readonly provider: number; readonly session: number }) {
  expect(gone.provider).toBeGreaterThanOrEqual(TRIES - 1);
  expect(gone.session).toBeGreaterThanOrEqual(TRIES - 1);
}

test('the wrap cache of page lists kept across table edits releases the provider', async () => {
  const gone = await keepAfterClose(docx(table(2) + para('End') + section()), (doc) => {
    const opening = doc.lay();
    doc.type('W');
    const edited = doc.lay();
    doc.type('Q');
    const last = doc.lay();
    expect(new Set([opening, edited, last]).size).toBe(3);
    expect(read(last)).toBe(read(doc.fresh()));
    return [opening, edited];
  });
  expectReleased(gone);
});

const CONTINUED =
  para('Lead') +
  picture(114300) +
  para('End of section', section()) +
  para('Next section', '<w:pageBreakBefore/>') +
  para('Last') +
  section('continuous');

test('the wrap cache of a page that a continued section adds nothing to releases the provider', async () => {
  const gone = await keepAfterClose(docx(CONTINUED), (doc) => {
    doc.lay();
    doc.type('W', 'sectPr');
    const pages = doc.lay();
    expect(read(pages)).toBe(read(doc.fresh()));
    expect(pages.length).toBe(2);
    expect(read(pages[0]!.fragments)).not.toContain('Next');
    expect(read(pages[1]!.fragments)).toContain('WNext');
    return pages[0]!;
  });
  expectReleased(gone);
});

test('earlierSectionZones, called directly, keeps zones per provider and no provider', async () => {
  const other = open(docx(CONTINUED.replaceAll('="114300"', '="457200"')));
  const gone = await keepAfterClose(docx(CONTINUED), (doc) => {
    const host = { ...doc.fresh()[0]! };
    const provider = doc.bundle.bodyContext;
    const zonesOf = (from?: typeof provider) => earlierSectionZones(host, 0, BODY_WIDTH, from);
    const zones = zonesOf(provider);
    expect(zones.length).toBe(1);
    expect(zonesOf(provider)).toBe(zones);
    const wider = zonesOf(other.bundle.bodyContext);
    expect(wider.length).toBe(1);
    expect(wider).not.toEqual(zones);
    expect(zonesOf(undefined)).toEqual([]);
    expect(zonesOf(provider)).toEqual(zones);
    return host;
  });
  other.bundle.dispose();
  expectReleased(gone);
});

/** Text wraps around this table (w:tblpPr, CT_TblPPr, ECMA-376 Part 1, 17.4.57). */
const FLOATING_TABLE =
  '<w:tbl><w:tblPr><w:tblpPr w:rightFromText="144" w:vertAnchor="text" w:tblpY="1"/>' +
  '<w:tblW w:w="1500" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="1500"/></w:tblGrid>' +
  `<w:tr><w:tc>${para('Float')}</w:tc></w:tr></w:tbl>`;

test('a page list reuses its wrap zones for the same provider only', () => {
  const body = FLOATING_TABLE + para('Text') + picture(114300) + section();
  const near = open(docx(body));
  const far = open(docx(body.replaceAll('="114300"', '="457200"')));
  const pages = near.fresh();
  const story = (near.session.part().root as OoxmlElement).children.find(
    (node) => node.kind !== 'textValue' && node.localName === 'body'
  ) as OoxmlElement;
  const blocks = [...story.children].filter(
    (node): node is OoxmlElement => node.kind === 'paragraph' || node.kind === 'table'
  );
  // Each call has the same epoch, columns and source order. The layout pass returns `list`, so
  // the zones it receives are the zones that the cache gives for `list`.
  const zonesOf = (provider?: InlineDrawingLayoutContext, list = pages) => {
    let zones: readonly (readonly [number, readonly ExclusionZone[]])[] = [];
    let collections = 0;
    const session = Object.assign(createLayoutSession(), {
      previous: { revision: 0, pages: list },
    });
    const stop = observeExclusionZoneCollectionsForTest(() => (collections += 1));
    try {
      drainLayoutSteps(
        convergeExclusionLayout(
          blocks,
          1,
          {
            measurer,
            session,
            inlineDrawingLayout: provider,
            drawingLayoutEpoch: 'same',
          } as BlockLayoutOptions,
          { count: 1, widths: [BODY_WIDTH], gaps: [], lefts: [0], separator: false },
          BODY_WIDTH,
          function* (_blocks, _revision, options) {
            zones = [...options.drawingExclusionZonesByPage!];
            yield;
            return { pages: list } as BlockLayoutResult;
          }
        )
      );
    } finally {
      stop();
    }
    return { zones, collections };
  };
  const first = zonesOf(near.bundle.bodyContext);
  expect(first.collections).toBe(1);
  expect(first.zones[0]![1].length).toBe(2);
  const reused = zonesOf(near.bundle.bodyContext);
  expect(reused.collections).toBe(0);
  expect(reused.zones[0]![1]).toBe(first.zones[0]![1]);

  // A copy of the list has no saved zones, so it gives the right answer for each provider.
  const other = zonesOf(far.bundle.bodyContext);
  expect(other.zones).toEqual(zonesOf(far.bundle.bodyContext, [...pages]).zones);
  expect(other.zones).not.toEqual(first.zones);
  const none = zonesOf(undefined);
  expect(none.zones).toEqual(zonesOf(undefined, [...pages]).zones);
  expect(none.zones[0]![1].map((zone) => zone.sourceKind)).toEqual(['table']);
  expect(zonesOf(near.bundle.bodyContext).zones).toEqual(first.zones);
  near.bundle.dispose();
  far.bundle.dispose();
});

test('edits, Undo and Redo equal a fresh layout, and kept lists do not change', async () => {
  const words = para('word '.repeat(30));
  const doc = open(docx(para('Lead') + picture(114300) + words + table(8) + words + section()));
  await doc.settle();
  const lists: Pages[] = [];
  const reads: string[] = [];
  const step = (change?: () => void) => {
    change?.();
    const pages = doc.lay();
    lists.push(pages);
    reads.push(read(pages));
    expect(reads.at(-1)).toBe(read(doc.fresh()));
    return reads.at(-1)!;
  };
  const original = step();
  expect(lists[0]!.length).toBeGreaterThan(1);
  const provider = doc.bundle.bodyContext;
  const typed = step(() => doc.type('W', 'tbl'));
  expect(typed).not.toBe(original);
  expect(doc.bundle.bodyContext).toBe(provider);
  // A new picture size brings a new provider and a new epoch. The test above changes only the
  // provider.
  const resized = step(() => doc.resizePicture(1524000, 762000));
  expect(resized).not.toBe(typed);
  expect(doc.bundle.bodyContext).not.toBe(provider);
  expect(step(() => doc.session.undo())).toBe(typed);
  expect(step(() => doc.session.undo())).toBe(original);
  expect(step(() => doc.session.redo())).toBe(typed);
  expect(step(() => doc.session.redo())).toBe(resized);

  // The earlier lists still read the same after collection and one more edit.
  await collect();
  step(() => doc.type('Q', 'tbl'));
  expect(lists.map(read)).toEqual(reads);
  doc.bundle.dispose();
});

/**
 * The pages without the registry number of each picture, and the bytes that the painter gets for
 * it. Each session has its own registry, so only this number may differ on reopening. A document
 * gives no bytes for a picture of another document.
 */
function readPictures(doc: Doc, pages: Pages) {
  const bytes: (Uint8Array | null)[] = [];
  const text = JSON.stringify(pages, (key, value) => {
    if (key !== 'validatedHandle' || !value) return value;
    const handle = value as ValidatedImageBytesHandle;
    bytes.push(doc.bundle.mintValidatedBytes(handle, handle.contentId));
    return { ...handle, registryId: 0 };
  });
  return { text, bytes };
}

test('a reopened save has the same layout, with its own copies of the same pictures', async () => {
  const doc = open(
    docx(
      para('Lead') +
        picture(114300) +
        para('word '.repeat(30)) +
        table(2) +
        picture(114300, 2) +
        section()
    )
  );
  await doc.settle();
  doc.lay();
  doc.type('W', 'tbl');
  doc.resizePicture(1524000, 762000);
  const pages = doc.lay();
  const reopened = open(doc.session.save());
  await reopened.settle();
  const copies = reopened.lay();
  expect(ooxmlTreesEqual(reopened.session.part(), doc.session.part())).toBe(true);
  const edited = readPictures(doc, pages);
  const again = readPictures(reopened, copies);
  expect(again.text).toBe(edited.text);
  expect(edited.bytes).toEqual(PNGS);
  expect(again.bytes).toEqual(PNGS);
  // Neither the other document nor a closed one gives the bytes.
  expect(readPictures(doc, copies).bytes).toEqual([null, null]);
  expect(readPictures(reopened, pages).bytes).toEqual([null, null]);
  reopened.bundle.dispose();
  expect(readPictures(reopened, copies).bytes).toEqual([null, null]);
  doc.bundle.dispose();
});
