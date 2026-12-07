/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The body's own `w:sectPr` (ECMA-376 Part 1 §17.6.17, `CT_SectPr`) is optional in `CT_Body`,
// and the schema allows at most one, as the body's last child. When a document has none, an
// edit that writes the last section's properties adds one. Two participants who make such an
// edit at the same time each add one, and both replicas keep both. A save writes the first one,
// which the editor reads, as the body's last child, so each saved `w:body` holds one (#2573).
import { afterEach, describe, expect, test } from 'bun:test';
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
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const WML_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const story = (root: 'hdr' | 'ftr', text: string) =>
  `<w:${root} xmlns:w="${W}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:${root}>`;
const PAGE =
  '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" ' +
  'w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
const WITH_BREAK =
  '<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId7"/>' +
  `<w:footerReference w:type="default" r:id="rId8"/>${PAGE}</w:sectPr></w:pPr>` +
  '<w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p>';
const NO_BREAK = '<w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p>';

/** Both concurrent insert orders: Yjs orders two inserts at one place by client id. */
const ORDERS = [
  ['alice first', { alice: 1, bob: 2 }],
  ['bob first', { alice: 2, bob: 1 }],
] as const;

/** Two editors on real collaboration sessions over one document whose body has no `w:sectPr`. */
async function pair(clientIds: Readonly<Record<string, number>>, body = WITH_BREAK) {
  const harness = createPeerHarness(
    'body-section-properties-peers',
    { offlineEditing: true },
    clientIds
  );
  harnesses.push(harness);
  const peers = await harness.pair(
    zipDocument(body, {
      documentRels:
        `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rId7" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rId8" Type="${R}/footer" Target="footer1.xml"/></Relationships>`,
      overrides:
        `<Override PartName="/word/header1.xml" ContentType="${WML_CT}.header+xml"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${WML_CT}.footer+xml"/>`,
      extraXml: {
        'word/header1.xml': story('hdr', 'Head'),
        'word/footer1.xml': story('ftr', 'Foot'),
      },
    })
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    alice.surface!.layout();
    bob.surface!.layout();
  };
  /** A participant who joins now builds the whole document from shared state at once. */
  const expectJoinerAgrees = async () => {
    const carol = await harness.join(peers.alice, 'carol');
    expect(packageFingerprint(carol.store.currentPackage())).toBe(
      packageFingerprint(alice.surface!.session.currentPackage())
    );
  };
  return { alice, bob, sync, pause: peers.pause, resume: peers.resume, expectJoinerAgrees };
}

/** Remove the break at the end of "one". */
function removeBreak(editor: Editor): void {
  expect(editor.surface!.setActiveScope({ kind: 'body' })).toBe(true);
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  const end = { paragraphId, offset: 'one'.length };
  editor.surface!.setSelection({ anchor: end, head: end });
  expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
}

interface Saved {
  /** Each direct `w:body` child's local name, in order. */
  readonly bodyChildren: readonly string[];
  /** Each `w:sectPr` element of the part, in document order. */
  readonly sections: readonly string[];
  /** The header and footer text each section's references name, as `kind:text`. */
  readonly references: readonly string[];
}

/** Each direct child of `w:body`, by qualified name, from a tag walk of the saved XML. */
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

/** The saved `word/document.xml` of `bytes`, read from the zip. */
function read(bytes: Uint8Array): Saved {
  const files = unzipSync(bytes);
  const xml = strFromU8(files['word/document.xml']!);
  const rels = strFromU8(files['word/_rels/document.xml.rels']!);
  const textOf = (id: string): string => {
    const record = new RegExp(`<Relationship\\b[^>]*\\bId="${id}"[^>]*>`).exec(rels)?.[0] ?? '';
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
    references: sections.map((section) =>
      [...section.matchAll(/<w:(header|footer)Reference\b[^>]*\br:id="([^"]+)"/g)]
        .map(([, kind, id]) => `${kind}:${textOf(id!)}`)
        .join(' ')
    ),
  };
}

const saved = async (editor: Editor) => read(new Uint8Array(await editor.save()));

const converged = (alice: Editor, bob: Editor) =>
  expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(
    packageFingerprint(alice.surface!.session.currentPackage())
  );

/** One `w:sectPr` as the last body child (`CT_Body`). */
function expectOneBodySection(result: Saved): void {
  expect(result.bodyChildren.filter((name) => name === 'sectPr')).toHaveLength(1);
  expect(result.bodyChildren.at(-1)).toBe('sectPr');
}

describe.each(ORDERS)('concurrent writes to a missing body w:sectPr (%s)', (_, clientIds) => {
  test('both participants remove the same break: one body w:sectPr keeps the furniture', async () => {
    const { alice, bob, sync, pause, resume, expectJoinerAgrees } = await pair(clientIds);
    pause();
    removeBreak(alice);
    removeBreak(bob);
    resume();
    sync();
    converged(alice, bob);
    await expectJoinerAgrees();
    expect(alice.surface!.session.bodyText()).toBe('onetwo');
    const own = await saved(alice);
    expectOneBodySection(own);
    expect(own.sections).toHaveLength(1);
    expect(own.references).toEqual(['header:Head footer:Foot']);
    expect(await saved(bob)).toEqual(own);
    const reopened = createDocxEditor({
      container: document.body.appendChild(document.createElement('div')),
      document: new Uint8Array(await bob.save()),
    });
    editors.push(reopened);
    expect(await saved(reopened)).toEqual(own);
  });

  test('undo and redo of one removal after the race converge on one body w:sectPr', async () => {
    const { alice, bob, sync, pause, resume, expectJoinerAgrees } = await pair(clientIds);
    pause();
    removeBreak(alice);
    removeBreak(bob);
    resume();
    sync();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    sync();
    converged(alice, bob);
    // Bob's removal still stands, so the break stays out and his copy holds the furniture.
    expect(alice.surface!.session.bodyText()).toBe('onetwo');
    const undone = await saved(bob);
    expect(undone.bodyChildren).toEqual(['p', 'sectPr']);
    expect(undone.references).toEqual(['header:Head footer:Foot']);
    expect(await saved(alice)).toEqual(undone);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    sync();
    converged(alice, bob);
    const redone = await saved(bob);
    expectOneBodySection(redone);
    expect(redone.references).toEqual(['header:Head footer:Foot']);
    expect(await saved(alice)).toEqual(redone);
    await expectJoinerAgrees();
  });

  test('both participants set the orientation: one body w:sectPr', async () => {
    const { alice, bob, sync, pause, resume } = await pair(clientIds, NO_BREAK);
    pause();
    expect(alice.exec({ type: 'setPageSetup', orientation: 'landscape' }).ok).toBe(true);
    expect(bob.exec({ type: 'setPageSetup', orientation: 'landscape' }).ok).toBe(true);
    resume();
    sync();
    converged(alice, bob);
    const own = await saved(alice);
    expectOneBodySection(own);
    expect(own.sections[0]).toContain('w:orient="landscape"');
    expect(await saved(bob)).toEqual(own);
  });

  // A save writes the copy that both editors show, and later edits reach it. Which participant's
  // change that copy holds depends on the delivery order until #2679 merges the copies.
  test('the saved w:sectPr is the one the editors show, and later edits reach it', async () => {
    const { alice, bob, sync, pause, resume } = await pair(clientIds, NO_BREAK);
    pause();
    expect(alice.exec({ type: 'setPageSetup', orientation: 'landscape' }).ok).toBe(true);
    expect(bob.exec({ type: 'setPageSetup', marginTop: 720 }).ok).toBe(true);
    resume();
    sync();
    converged(alice, bob);
    const shown = alice.getPageSetup()!;
    expect(bob.getPageSetup()).toEqual(shown);
    const [section] = (await saved(alice)).sections;
    expect(section!.includes('w:orient="landscape"')).toBe(shown.orientation === 'landscape');
    expect(section!.includes('w:top="720"')).toBe(shown.marginsTwips.top === 720);
    for (const [index, editor] of [alice, bob].entries()) {
      expect(editor.exec({ type: 'setPageSetup', marginLeft: 2000 + index }).ok).toBe(true);
      sync();
      converged(alice, bob);
      const result = await saved(editor);
      expectOneBodySection(result);
      expect(result.sections[0]).toContain(`w:left="${2000 + index}"`);
      expect(alice.getPageSetup()!.marginsTwips.left).toBe(2000 + index);
    }
  });

  // Known data loss: one participant's change does not survive (#2679). The fix changes the
  // collaboration format, so it is on the collaboration-format-next branch. When that branch
  // merges, this test passes: remove `failing` then.
  test.failing('both participants keep their change (#2679)', async () => {
    const { alice, bob, sync, pause, resume } = await pair(clientIds, NO_BREAK);
    pause();
    expect(alice.exec({ type: 'setPageSetup', orientation: 'landscape' }).ok).toBe(true);
    expect(bob.exec({ type: 'setPageSetup', marginTop: 720 }).ok).toBe(true);
    resume();
    sync();
    for (const editor of [alice, bob]) {
      expect(editor.getPageSetup()!.orientation).toBe('landscape');
      expect(editor.getPageSetup()!.marginsTwips.top).toBe(720);
    }
  });
});

/** Press Enter at the end of the body's last paragraph. */
function enterAtEnd(editor: Editor): void {
  const last = editor.surface!.session.paragraphIds().at(-1)!;
  const text = editor.surface!.session.bodyText();
  // `bodyText` ends each paragraph but the last with a line feed.
  const end = { paragraphId: last, offset: text.length - text.lastIndexOf('\n') - 1 };
  editor.surface!.setSelection({ anchor: end, head: end });
  expect(editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
}

// A paragraph one person adds at the end of the body lands beside the `w:sectPr` another person
// adds there, in either order. The saved `w:sectPr` is the body's last child (`CT_Body`).
describe.each(ORDERS)('a paragraph added at the end during the race (%s)', (_, clientIds) => {
  test('the other participant removes the break: the w:sectPr stays last', async () => {
    const { alice, bob, sync, pause, resume, expectJoinerAgrees } = await pair(clientIds);
    pause();
    enterAtEnd(alice);
    removeBreak(bob);
    resume();
    sync();
    converged(alice, bob);
    await expectJoinerAgrees();
    const own = await saved(alice);
    expect(own.bodyChildren).toEqual(['p', 'p', 'sectPr']);
    expect(own.references).toEqual(['header:Head footer:Foot']);
    expect(await saved(bob)).toEqual(own);
  });

  test('both remove the break, and one adds a paragraph: one w:sectPr, last', async () => {
    const { alice, bob, sync, pause, resume, expectJoinerAgrees } = await pair(clientIds);
    pause();
    removeBreak(alice);
    enterAtEnd(alice);
    removeBreak(bob);
    resume();
    sync();
    converged(alice, bob);
    await expectJoinerAgrees();
    const own = await saved(alice);
    expect(own.bodyChildren).toEqual(['p', 'p', 'sectPr']);
    expect(own.references).toEqual(['header:Head footer:Foot']);
    expect(await saved(bob)).toEqual(own);
  });

  test('later paragraphs and text at the end stay before the w:sectPr', async () => {
    const { alice, bob, sync, pause, resume, expectJoinerAgrees } = await pair(clientIds);
    pause();
    removeBreak(alice);
    enterAtEnd(alice);
    removeBreak(bob);
    resume();
    sync();
    for (const editor of [bob, alice]) {
      const last = editor.surface!.session.paragraphIds().at(-1)!;
      const at = { paragraphId: last, offset: 0 };
      editor.surface!.setSelection({ anchor: at, head: at });
      expect(editor.exec({ type: 'insertText', text: 'end' }).ok).toBe(true);
      expect(editor.exec({ type: 'splitParagraph' }).ok).toBe(true);
      sync();
      converged(alice, bob);
    }
    await expectJoinerAgrees();
    const own = await saved(bob);
    expect(own.bodyChildren).toEqual(['p', 'p', 'p', 'p', 'sectPr']);
    expect(alice.surface!.session.bodyText()).toBe('onetwo\nend\nend\n');
    expect(await saved(alice)).toEqual(own);
  });
});

describe('one participant removes a break of a body with no w:sectPr', () => {
  test('the peer receives one body w:sectPr with the furniture', async () => {
    const { alice, bob, sync } = await pair({ alice: 1, bob: 2 });
    removeBreak(alice);
    sync();
    converged(alice, bob);
    const own = await saved(bob);
    expectOneBodySection(own);
    expect(own.references).toEqual(['header:Head footer:Foot']);
    expect(await saved(alice)).toEqual(own);
  });
});
