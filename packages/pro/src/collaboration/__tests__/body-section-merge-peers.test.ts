/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Concurrent edits that each add the body's own `w:sectPr` (ECMA-376 Part 1 §17.6.17,
// `CT_SectPr`) keep every participant's change (#2679). Each copy starts from a body with no
// section properties, so the copies merge into one, the last child of `w:body` (§17.2.2).
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const harnesses: ReturnType<typeof createPeerHarness>[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  for (const harness of harnesses.splice(0)) harness.cleanup();
  setSystemTime();
});

// Undo groups edits made within a short time, so each test edit takes its own time.
let now = 1_800_000_000_000;
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

const NO_SECTION = '<w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p>';

/** Both concurrent insert orders: Yjs orders two inserts at one place by client id. */
const ORDERS = [
  ['alice first', { alice: 1, bob: 2 }],
  ['bob first', { alice: 2, bob: 1 }],
] as const;

function mount(bytes: Uint8Array, session?: Parameters<typeof collaborationModule>[0]): Editor {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: bytes,
    modules: session ? [collaborationModule(session)] : [],
  });
  editors.push(editor);
  return editor;
}

/** Two editors on real collaboration sessions over one document. */
async function pair(clientIds: Readonly<Record<string, number>>, body = NO_SECTION) {
  const harness = createPeerHarness(
    'body-section-merge-peers',
    { offlineEditing: true },
    clientIds
  );
  harnesses.push(harness);
  const peers = await harness.pair(zipDocument(body));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount(peer.room.document, { session: peer.room.session });
  }) as [Editor, Editor];
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    alice.surface!.layout();
    bob.surface!.layout();
  };
  const converged = () => {
    sync();
    expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(
      packageFingerprint(alice.surface!.session.currentPackage())
    );
  };
  /** A participant who joins now builds the whole document from shared state at once. */
  const expectJoinerAgrees = async () => {
    const carol = await harness.join(peers.alice, 'carol');
    expect(packageFingerprint(carol.store.currentPackage())).toBe(
      packageFingerprint(alice.surface!.session.currentPackage())
    );
  };
  return { alice, bob, converged, pause: peers.pause, resume: peers.resume, expectJoinerAgrees };
}

interface Saved {
  /** Each direct `w:body` child's local name, in order. */
  readonly bodyChildren: readonly string[];
  /** Each `w:sectPr` element of the part. */
  readonly sections: readonly string[];
  /** The text of each header and footer the sections reference, as `kind:type:text`. */
  readonly references: readonly string[];
}

function bodyChildrenOf(xml: string): string[] {
  const body = /<w:body\b[^>]*>([\s\S]*)<\/w:body>/.exec(xml)?.[1] ?? '';
  const names: string[] = [];
  let depth = 0;
  for (const [, close, name, selfClosing] of body.matchAll(/<(\/?)([\w:]+)\b[^>]*?(\/?)>/g)) {
    if (close) depth -= 1;
    else {
      if (depth === 0) names.push(name!.replace(/^w:/, ''));
      if (!selfClosing) depth += 1;
    }
  }
  return names;
}

async function saved(editor: Editor): Promise<Saved> {
  const files = unzipSync(new Uint8Array(await editor.save()));
  const xml = strFromU8(files['word/document.xml']!);
  const rels = files['word/_rels/document.xml.rels'];
  const textOf = (id: string): string => {
    const record =
      new RegExp(`<Relationship\\b[^>]*\\bId="${id}"[^>]*>`).exec(
        rels ? strFromU8(rels) : ''
      )?.[0] ?? '';
    const target = /Target="([^"]+)"/.exec(record)?.[1];
    const part = target ? files[`word/${target}`] : undefined;
    return part
      ? [...strFromU8(part).matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map(([, t]) => t).join('')
      : 'missing';
  };
  const sections = xml.match(/<w:sectPr\b(?:[^>]*\/>|[\s\S]*?<\/w:sectPr>)/g) ?? [];
  return {
    bodyChildren: bodyChildrenOf(xml),
    sections,
    references: sections.flatMap((section) =>
      [...section.matchAll(/<w:(header|footer)Reference\b([^>]*)>/g)].map(([, kind, attrs]) => {
        const type = /w:type="([^"]+)"/.exec(attrs!)?.[1];
        const id = /r:id="([^"]+)"/.exec(attrs!)?.[1];
        return `${kind}:${type}:${textOf(id!)}`;
      })
    ),
  };
}

/** One `w:sectPr` in the body, its last child (`CT_Body`), with no repeated `CT_SectPr` child. */
function expectOneFinalSection(result: Saved): void {
  expect(result.bodyChildren.filter((name) => name === 'sectPr')).toHaveLength(1);
  expect(result.bodyChildren.at(-1)).toBe('sectPr');
  const children = [...result.sections[0]!.matchAll(/<w:(\w+)\b/g)].map(([, name]) => name!);
  const once = children.filter((name) => name !== 'sectPr' && !name.endsWith('Reference'));
  expect(new Set(once).size).toBe(once.length);
}

/** The editor saved, reopened alone, and saved again. */
async function reopened(editor: Editor): Promise<Editor> {
  return mount(new Uint8Array(await editor.save()));
}

/** Alice sets landscape and Bob a top margin offline; after the merge, Bob adds `w:titlePg`. */
async function raceThenAddTitlePage(clientIds: Readonly<Record<string, number>>) {
  const peers = await pair(clientIds);
  const { alice, bob, converged, pause, resume } = peers;
  pause();
  later();
  expect(alice.exec({ type: 'setPageSetup', orientation: 'landscape' }).ok).toBe(true);
  later();
  expect(bob.exec({ type: 'setPageSetup', marginTop: 720 }).ok).toBe(true);
  resume();
  converged();
  later();
  expect(bob.exec({ type: 'setHeaderFooterOptions', sectionIndex: 0, titlePage: true }).ok).toBe(
    true
  );
  converged();
  return peers;
}

const LANDSCAPE = { orientation: 'landscape', pageWidthTwips: 15840, pageHeightTwips: 12240 };

describe.each(ORDERS)('concurrent writes to a missing body w:sectPr (%s)', (_, clientIds) => {
  test('orientation and a margin both survive, on save and reopen', async () => {
    const { alice, bob, converged, pause, resume, expectJoinerAgrees } = await pair(clientIds);
    pause();
    expect(alice.exec({ type: 'setPageSetup', orientation: 'landscape' }).ok).toBe(true);
    expect(bob.exec({ type: 'setPageSetup', marginTop: 720 }).ok).toBe(true);
    resume();
    converged();
    for (const editor of [alice, bob]) {
      expect(editor.getPageSetup()).toMatchObject(LANDSCAPE);
      expect(editor.getPageSetup()!.marginsTwips.top).toBe(720);
    }
    await expectJoinerAgrees();
    const own = await saved(alice);
    expectOneFinalSection(own);
    expect(own.sections[0]).toContain('w:orient="landscape"');
    expect(own.sections[0]).toContain('w:top="720"');
    expect(await saved(bob)).toEqual(own);
    const again = await reopened(bob);
    expect(again.getPageSetup()).toEqual(alice.getPageSetup());
    expect(await saved(again)).toEqual(own);
  });

  test('orientation and a new header both survive, with the header part', async () => {
    const { alice, bob, converged, pause, resume, expectJoinerAgrees } = await pair(clientIds);
    pause();
    later();
    expect(alice.exec({ type: 'setPageSetup', orientation: 'landscape' }).ok).toBe(true);
    later();
    expect(bob.exec({ type: 'editHeaderFooter', position: 'header' }).ok).toBe(true);
    expect(bob.exec({ type: 'insertText', text: 'Head' }).ok).toBe(true);
    bob.exec({ type: 'exitHeaderFooter' });
    resume();
    converged();
    await expectJoinerAgrees();
    const own = await saved(alice);
    expectOneFinalSection(own);
    expect(own.sections[0]).toContain('w:orient="landscape"');
    expect(own.references).toEqual(['header:default:Head']);
    // `EG_HdrFtrReferences` come before the other `CT_SectPr` children.
    expect(own.sections[0]).toMatch(/^<w:sectPr\b[^>]*><w:headerReference\b/);
    expect(await saved(bob)).toEqual(own);
    expect(await saved(await reopened(alice))).toEqual(own);
  });

  test('each participant undoes and redoes only their own change', async () => {
    const { alice, bob, converged, pause, resume, expectJoinerAgrees } = await pair(clientIds);
    pause();
    later();
    expect(alice.exec({ type: 'setPageSetup', orientation: 'landscape' }).ok).toBe(true);
    later();
    expect(bob.exec({ type: 'setPageSetup', marginTop: 720 }).ok).toBe(true);
    resume();
    converged();
    later();
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(alice.getPageSetup()).toMatchObject(LANDSCAPE);
    expect(alice.getPageSetup()!.marginsTwips.top).toBe(1440);
    later();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(bob.getPageSetup()!.orientation).toBe('portrait');
    expect(bob.getPageSetup()!.marginsTwips.top).toBe(1440);
    later();
    expect(bob.exec({ type: 'redo' }).ok).toBe(true);
    converged();
    expect(alice.getPageSetup()!.orientation).toBe('portrait');
    expect(alice.getPageSetup()!.marginsTwips.top).toBe(720);
    later();
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    converged();
    expect(bob.getPageSetup()).toMatchObject(LANDSCAPE);
    expect(bob.getPageSetup()!.marginsTwips.top).toBe(720);
    await expectJoinerAgrees();
    const own = await saved(bob);
    expectOneFinalSection(own);
    expect(await saved(alice)).toEqual(own);
  });

  test('later edits after the merge reach the shown section, from either participant', async () => {
    const { alice, bob, converged, pause, resume, expectJoinerAgrees } = await pair(clientIds);
    pause();
    expect(alice.exec({ type: 'setPageSetup', orientation: 'landscape' }).ok).toBe(true);
    expect(bob.exec({ type: 'setPageSetup', marginTop: 720 }).ok).toBe(true);
    resume();
    converged();
    expect(alice.exec({ type: 'setPageSetup', marginTop: 900 }).ok).toBe(true);
    converged();
    expect(bob.exec({ type: 'setPageSetup', orientation: 'portrait', marginLeft: 2000 }).ok).toBe(
      true
    );
    converged();
    for (const editor of [alice, bob]) {
      expect(editor.getPageSetup()!.orientation).toBe('portrait');
      expect(editor.getPageSetup()!.marginsTwips).toMatchObject({ top: 900, left: 2000 });
    }
    await expectJoinerAgrees();
    const own = await saved(alice);
    expectOneFinalSection(own);
    expect(await saved(bob)).toEqual(own);
  });

  test('an undo after the other participant adds to the merged section', async () => {
    const { alice, bob, converged, expectJoinerAgrees } = await raceThenAddTitlePage(clientIds);
    later();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    for (const editor of [alice, bob]) {
      expect(editor.getPageSetup()!.marginsTwips.top).toBe(720);
      expect(editor.getPageSetup()!.orientation).toBe('portrait');
    }
    await expectJoinerAgrees();
    const own = await saved(alice);
    expectOneFinalSection(own);
    expect(own.sections[0]).toContain('<w:titlePg/>');
    expect(own.sections[0]).toContain('w:top="720"');
    expect(await saved(bob)).toEqual(own);
    expect(await saved(await reopened(bob))).toEqual(own);
  });

  test('one participant undoes while the other edits the merged section', async () => {
    const { alice, bob, converged, pause, resume, expectJoinerAgrees } = await pair(clientIds);
    pause();
    later();
    expect(alice.exec({ type: 'setPageSetup', orientation: 'landscape' }).ok).toBe(true);
    later();
    expect(bob.exec({ type: 'setPageSetup', marginTop: 720 }).ok).toBe(true);
    resume();
    converged();
    pause();
    later();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    later();
    expect(bob.exec({ type: 'setPageSetup', marginLeft: 2000 }).ok).toBe(true);
    resume();
    converged();
    for (const editor of [alice, bob]) {
      expect(editor.getPageSetup()!.orientation).toBe('portrait');
      expect(editor.getPageSetup()!.marginsTwips).toMatchObject({ top: 720, left: 2000 });
    }
    await expectJoinerAgrees();
    const own = await saved(alice);
    expectOneFinalSection(own);
    expect(await saved(bob)).toEqual(own);
  });

  test('a paragraph added at the end stays before the merged w:sectPr', async () => {
    const { alice, bob, converged, pause, resume, expectJoinerAgrees } = await pair(clientIds);
    pause();
    expect(alice.exec({ type: 'setPageSetup', orientation: 'landscape' }).ok).toBe(true);
    const last = alice.surface!.session.paragraphIds().at(-1)!;
    const end = { paragraphId: last, offset: 'two'.length };
    alice.surface!.setSelection({ anchor: end, head: end });
    expect(alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
    expect(alice.exec({ type: 'insertText', text: 'three' }).ok).toBe(true);
    expect(bob.exec({ type: 'setPageSetup', marginTop: 720 }).ok).toBe(true);
    resume();
    converged();
    await expectJoinerAgrees();
    const own = await saved(bob);
    expect(own.bodyChildren).toEqual(['p', 'p', 'p', 'sectPr']);
    expectOneFinalSection(own);
    expect(own.sections[0]).toContain('w:orient="landscape"');
    expect(own.sections[0]).toContain('w:top="720"');
    expect(bob.surface!.session.bodyText()).toBe('one\ntwo\nthree');
    expect(await saved(alice)).toEqual(own);
  });
});

const MARGIN_BODIES = [
  ['no w:sectPr', NO_SECTION],
  [
    'a w:sectPr without w:pgMar',
    `${NO_SECTION}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`,
  ],
] as const;

// `CT_PageMar` (§17.6.11) requires every side, so a first margin edit writes all of them, and
// two participants who change different sides each write a whole `w:pgMar`.
describe.each(ORDERS)('concurrent first margin edits (%s)', (_, clientIds) => {
  test.each(MARGIN_BODIES)('header and footer distances both survive, in %s', async (_, body) => {
    const { alice, bob, pause, resume, converged, expectJoinerAgrees } = await pair(
      clientIds,
      body
    );
    pause();
    later();
    expect(
      alice.exec({ type: 'setHeaderFooterOptions', sectionIndex: 0, headerDistanceTwips: 500 }).ok
    ).toBe(true);
    later();
    expect(
      bob.exec({ type: 'setHeaderFooterOptions', sectionIndex: 0, footerDistanceTwips: 400 }).ok
    ).toBe(true);
    resume();
    converged();
    await expectJoinerAgrees();
    const own = await saved(alice);
    expectOneFinalSection(own);
    const margins = own.sections[0]!.match(/<w:pgMar\b[^>]*>/g);
    expect(margins).toHaveLength(1);
    for (const [side, value] of Object.entries({
      header: 500,
      footer: 400,
      gutter: 0,
      top: 1440,
      right: 1440,
      bottom: 1440,
      left: 1440,
    }))
      expect(margins![0]).toContain(`w:${side}="${value}"`);
    expect(await saved(bob)).toEqual(own);
    expect(await saved(await reopened(alice))).toEqual(own);
  });

  test.each(MARGIN_BODIES)('different sides both survive, in %s', async (_, body) => {
    const { alice, bob, converged, pause, resume, expectJoinerAgrees } = await pair(
      clientIds,
      body
    );
    pause();
    expect(alice.exec({ type: 'setPageSetup', marginTop: 720 }).ok).toBe(true);
    expect(bob.exec({ type: 'setPageSetup', marginLeft: 2000 }).ok).toBe(true);
    resume();
    converged();
    for (const editor of [alice, bob]) {
      expect(editor.getPageSetup()!.marginsTwips).toEqual({
        top: 720,
        right: 1440,
        bottom: 1440,
        left: 2000,
      });
    }
    await expectJoinerAgrees();
    const own = await saved(alice);
    expectOneFinalSection(own);
    expect(own.sections[0]!.match(/<w:pgMar\b/g)).toHaveLength(1);
    expect(own.sections[0]).toMatch(/<w:pgMar\b(?=[^>]*w:top="720")(?=[^>]*w:left="2000")/);
    expect(await saved(bob)).toEqual(own);
    expect((await reopened(alice)).getPageSetup()).toEqual(alice.getPageSetup());
  });

  test.each(MARGIN_BODIES)('a later edit of a merged side holds, in %s', async (_, body) => {
    const { alice, bob, converged, pause, resume, expectJoinerAgrees } = await pair(
      clientIds,
      body
    );
    pause();
    later();
    expect(alice.exec({ type: 'setPageSetup', marginTop: 720 }).ok).toBe(true);
    later();
    expect(bob.exec({ type: 'setPageSetup', marginLeft: 2000 }).ok).toBe(true);
    resume();
    converged();
    // The implicit value is a real choice once a participant writes it.
    later();
    expect(alice.exec({ type: 'setPageSetup', marginLeft: 1440 }).ok).toBe(true);
    converged();
    expect(bob.getPageSetup()!.marginsTwips).toMatchObject({ top: 720, left: 1440 });
    later();
    expect(bob.exec({ type: 'setPageSetup', marginTop: 1440 }).ok).toBe(true);
    converged();
    expect(alice.getPageSetup()!.marginsTwips).toMatchObject({ top: 1440, left: 1440 });
    later();
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(alice.getPageSetup()!.marginsTwips).toMatchObject({ top: 720, left: 1440 });
    await expectJoinerAgrees();
    const own = await saved(alice);
    expectOneFinalSection(own);
    expect(await saved(bob)).toEqual(own);
  });

  test.each(MARGIN_BODIES)(
    'each participant undoes only their own side, in %s',
    async (_, body) => {
      const { alice, bob, converged, pause, resume, expectJoinerAgrees } = await pair(
        clientIds,
        body
      );
      pause();
      later();
      expect(alice.exec({ type: 'setPageSetup', marginTop: 720 }).ok).toBe(true);
      later();
      expect(bob.exec({ type: 'setPageSetup', marginLeft: 2000 }).ok).toBe(true);
      resume();
      converged();
      later();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      converged();
      expect(alice.getPageSetup()!.marginsTwips).toMatchObject({ top: 720, left: 1440 });
      later();
      expect(bob.exec({ type: 'redo' }).ok).toBe(true);
      converged();
      later();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converged();
      expect(bob.getPageSetup()!.marginsTwips).toMatchObject({ top: 1440, left: 2000 });
      await expectJoinerAgrees();
      const own = await saved(alice);
      expectOneFinalSection(own);
      expect(await saved(bob)).toEqual(own);
    }
  );
});

describe.each(ORDERS)('undo of merged paragraph properties (%s)', (_, clientIds) => {
  test('undo and redo of alignment preserve the other author’s spacing and indent', async () => {
    const { alice, bob, pause, resume, converged, expectJoinerAgrees } = await pair(clientIds);
    pause();
    expect(alice.exec({ type: 'setAlignment', align: 'center' }).ok).toBe(true);
    expect(bob.exec({ type: 'setLineSpacing', rule: 'multiple', value: 2 }).ok).toBe(true);
    resume();
    converged();
    later();
    expect(bob.exec({ type: 'setIndent', left: 720 }).ok).toBe(true);
    converged();
    for (const action of ['undo', 'redo'] as const) {
      later();
      expect(alice.exec({ type: action }).ok).toBe(true);
      converged();
      await expectJoinerAgrees();
      for (const editor of [alice, bob, await reopened(bob)]) {
        const bytes = new Uint8Array(await editor.save());
        const xml = strFromU8(unzipSync(bytes)['word/document.xml']!);
        expect(xml.includes('w:val="center"')).toBe(action === 'redo');
        expect(xml).toContain('w:line="480"');
        expect(xml).toContain('w:left="720"');
      }
    }
  });
});
