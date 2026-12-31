/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two participants change one content control's properties (`w:sdtPr`, `CT_SdtPr`, ECMA-376
// Part 1 §17.5.2.38) before either receives the other's change.
//
// `w:sdtPr` holds each property once, in one order. Two titles, a tag before a title, two
// prompt flags or two `w:sdtPr` made the part invalid, and the session ended for the room.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  readOoxmlPackage,
  serializeOoxmlPart,
  writeOoxmlPackage,
  type OoxmlNode,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

type OoxmlElement = Extract<OoxmlNode, { children: unknown }>;

const harness = createPeerHarness('concurrent-control-properties-room');
afterEach(() => harness.cleanup());

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

const P = '<w:p><w:r><w:t>Ann</w:t></w:r></w:p>';
const CELL = `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${P}</w:tc>`;
const sdt = (properties: string, content: string) =>
  `<w:sdt>${properties}<w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const table = (rows: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${rows}</w:tbl>`;

const LEVELS = {
  block: (properties: string) => sdt(properties, P),
  row: (properties: string) => table(sdt(properties, `<w:tr>${CELL}</w:tr>`)),
  cell: (properties: string) => table(`<w:tr>${sdt(properties, CELL)}</w:tr>`),
};
type Level = keyof typeof LEVELS;
const levels = Object.keys(LEVELS) as Level[];

const PLAIN = '<w:sdtPr><w:id w:val="7"/><w:text/></w:sdtPr>';
const PROMPTED =
  '<w:sdtPr><w:id w:val="7"/><w:placeholder><w:docPart w:val="NamePrompt"/></w:placeholder>' +
  '<w:text/></w:sdtPr>';

const fixture = (level: Level, properties: string) =>
  zipDocument(`${LEVELS[level](properties)}<w:p><w:r><w:t>after</w:t></w:r></w:p><w:sectPr/>`, {
    overrides:
      '<Override PartName="/word/glossary/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.glossary+xml"/>',
    documentRels:
      `<Relationships xmlns="${REL}">` +
      `<Relationship Id="rId9" Type="${OFFICE}/glossaryDocument" Target="glossary/document.xml"/></Relationships>`,
    extraXml: {
      'word/glossary/document.xml':
        `<w:glossaryDocument xmlns:w="${W}"><w:docParts><w:docPart><w:docPartPr><w:name w:val="NamePrompt"/>` +
        '<w:category><w:name w:val="General"/><w:gallery w:val="placeholder"/></w:category></w:docPartPr>' +
        '<w:docPartBody><w:p><w:r><w:t>Enter a name</w:t></w:r></w:p></w:docPartBody></w:docPart></w:docParts></w:glossaryDocument>',
    },
  });

function control(peer: Peer): OoxmlElement {
  const found: OoxmlElement[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'contentControl') found.push(node);
  });
  if (!found[0]) throw new Error('no content control');
  return found[0];
}

const named = (node: OoxmlElement, name: string): OoxmlElement[] =>
  node.children.flatMap((child) =>
    child.kind !== 'textValue' && child.localName === name ? [child] : []
  );

/** The children of the control's only `w:sdtPr`, each as `name` or `name=value`. */
function properties(peer: Peer): string[] {
  const containers = named(control(peer), 'sdtPr');
  expect(containers.length).toBeLessThanOrEqual(1);
  return (containers[0]?.children ?? []).map((child) => {
    if (child.kind === 'textValue') return '#text';
    const value = child.attributes.find((attribute) => attribute.localName === 'val')?.value;
    return value === undefined ? child.localName : `${child.localName}=${value}`;
  });
}

const set = (peer: Peer, edits: { alias?: string; tag?: string; lock?: string }) =>
  harness.apply(peer, [
    { op: 'setContentControlProperties', controlId: control(peer).id, ...edits } as TreeDocOp,
  ]);
const clear = (peer: Peer) =>
  harness.apply(peer, [
    {
      op: 'setContentControlValue',
      controlId: control(peer).id,
      value: { kind: 'text', text: '' },
    },
  ]);

function expectHealthy(...peers: Peer[]): void {
  for (const peer of peers) expect(peer.room.session.status()).toBe('ready');
  for (const peer of peers.slice(1)) harness.expectConverged(peers[0]!, peer);
}

/** Both edits, made apart. `flip` swaps which participant makes which one. */
async function race(
  bytes: Uint8Array,
  first: (peer: Peer) => void,
  second: (peer: Peer) => void,
  flip = false
) {
  const pair = await harness.pair(bytes);
  pair.pause();
  (flip ? second : first)(pair.alice);
  (flip ? first : second)(pair.bob);
  pair.resume();
  expectHealthy(pair.alice, pair.bob);
  return pair;
}

describe.each(levels)('concurrent properties of a %s content control', (level) => {
  test.each([PLAIN, ''])('two titles keep one, the same one everywhere (%p)', async (own) => {
    const { alice, bob } = await race(
      fixture(level, own),
      (peer) => set(peer, { alias: 'One' }),
      (peer) => set(peer, { alias: 'Two' })
    );
    const titles = properties(alice).filter((entry) => entry.startsWith('alias'));
    expect(titles).toHaveLength(1);
    expect(['alias=One', 'alias=Two']).toContain(titles[0]!);
    expect(properties(bob)).toEqual(properties(alice));
  });

  test.each([
    [PLAIN, false],
    [PLAIN, true],
    ['', false],
    ['', true],
  ])('a title, a tag and a lock all stay, in schema order (%p, %p)', async (own, flip) => {
    const { alice } = await race(
      fixture(level, own),
      (peer) => set(peer, { alias: 'One' }),
      (peer) => set(peer, { tag: 'two', lock: 'sdtLocked' }),
      flip
    );
    expect(properties(alice)).toEqual(
      own
        ? ['alias=One', 'tag=two', 'id=7', 'lock=sdtLocked', 'text']
        : ['alias=One', 'tag=two', 'lock=sdtLocked']
    );
  });

  test('two participants clear the value, and the control shows its prompt once', async () => {
    const { alice, bob } = await race(fixture(level, PROMPTED), clear, clear);
    expect(properties(alice)).toEqual(['id=7', 'placeholder', 'showingPlcHdr', 'text']);
    const late = await harness.join(bob, 'late');
    expectHealthy(alice, bob, late);
  });
});

describe('after a concurrent change of control properties', () => {
  const titles = () =>
    race(
      fixture('cell', PLAIN),
      (peer) => set(peer, { alias: 'One' }),
      (peer) => set(peer, { alias: 'Two' })
    );

  test('each participant can change the title, and a late participant sees it', async () => {
    const { alice, bob } = await titles();
    set(alice, { alias: 'Three' });
    expectHealthy(alice, bob);
    expect(properties(bob)).toContain('alias=Three');
    set(bob, { alias: 'Four' });
    const late = await harness.join(alice, 'late');
    expectHealthy(alice, bob, late);
    expect(properties(late)).toEqual(['alias=Four', 'id=7', 'text']);
  });

  test('undo takes back only the author’s own title, and redo returns it', async () => {
    const { alice, bob } = await titles();
    const shown = properties(alice);
    alice.room.session.undo();
    expectHealthy(alice, bob);
    expect(properties(alice)).toContain('alias=Two');
    alice.room.session.redo();
    expectHealthy(alice, bob);
    expect(properties(alice)).toHaveLength(shown.length);
    alice.room.session.undo();
    bob.room.session.undo();
    expectHealthy(alice, bob);
    expect(properties(alice)).toEqual(['id=7', 'text']);
  });

  test('undo keeps the other participant’s property when both created w:sdtPr', async () => {
    for (const flip of [false, true]) {
      const { alice, bob } = await race(
        fixture('block', ''),
        (peer) => set(peer, { alias: 'One' }),
        (peer) => set(peer, { tag: 'two' }),
        flip
      );
      alice.room.session.undo();
      expectHealthy(alice, bob);
      expect(properties(alice)).toEqual([flip ? 'alias=One' : 'tag=two']);
      alice.room.session.redo();
      expectHealthy(alice, bob);
      expect(properties(alice)).toEqual(['alias=One', 'tag=two']);
      harness.cleanup();
    }
  });

  // One replica kept the build of its own `w:sdtPr` from before it was hidden.
  test.each([false, true])(
    'a hidden w:sdtPr that shows again has its latest properties (%p)',
    async (flip) => {
      const { alice, bob, pause, resume } = await harness.pair(fixture('cell', ''));
      const [author, other] = flip ? [bob, alice] : [alice, bob];
      pause();
      set(author, { tag: 'first' });
      author.room.session.undo();
      set(author, { tag: 'second' });
      set(author, { alias: 'One' });
      set(other, { tag: 'theirs' });
      other.room.session.undo();
      resume();
      expectHealthy(alice, bob);
      expect(properties(author)).toEqual(['alias=One', 'tag=second']);
    }
  );

  test('undo of one clear and then the other returns the value without the prompt flag', async () => {
    const { alice, bob } = await race(fixture('block', PROMPTED), clear, clear);
    alice.room.session.undo();
    expectHealthy(alice, bob);
    // The other participant's clear still holds.
    expect(properties(alice)).toContain('showingPlcHdr');
    bob.room.session.undo();
    expectHealthy(alice, bob);
    expect(properties(alice)).toEqual(['id=7', 'placeholder', 'text']);
    expect(nodeText(control(alice))).toBe('Ann');
  });

  test('the text can change, and the document saves and opens again', async () => {
    const { alice, bob } = await titles();
    harness.apply(bob, [
      { op: 'insertText', paragraphId: harness.paragraphIdAt(bob, 0), offset: 3, text: 'a' },
    ]);
    expectHealthy(alice, bob);
    expect(nodeText(control(alice))).toBe('Anna');
    const saved = readOoxmlPackage(writeOoxmlPackage(alice.store.currentPackage()));
    if (!saved.ok) throw new Error('the saved document did not open');
    const xml = serializeOoxmlPart(saved.package.parts.get('/word/document.xml')!);
    expect(xml.match(/<w:alias /g)).toHaveLength(1);
  });
});
