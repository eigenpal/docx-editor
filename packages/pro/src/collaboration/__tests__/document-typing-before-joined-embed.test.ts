/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// A participant types at the start of a paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22)
// that starts with a tab (`w:tab`, §17.3.3.32) or a break (`w:br`, CT_Br, §17.3.3.1), while
// another participant joins the paragraph to the one before it. The typed text stays, in front
// of the tab.

import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import { strFromU8, unzipSync } from 'fflate';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlElement,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import {
  BODY,
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  setSystemTime();
});

const ORDERS = [
  { label: 'alice has the lower client ID', ids: { alice: 10, bob: 20, carol: 30 } },
  { label: 'alice has the higher client ID', ids: { alice: 20, bob: 10, carol: 30 } },
] as const;

const text = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
const DRAWINGML = 'http://schemas.openxmlformats.org/drawingml/2006';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PICTURE =
  `<w:drawing xmlns:wp="${DRAWINGML}/wordprocessingDrawing" xmlns:a="${DRAWINGML}/main" ` +
  `xmlns:pic="${DRAWINGML}/picture"><wp:inline><wp:extent cx="381000" cy="1143000"/>` +
  '<wp:docPr id="1" name="Picture"/><wp:cNvGraphicFramePr/>' +
  `<a:graphic><a:graphicData uri="${DRAWINGML}/picture"><pic:pic>` +
  '<pic:nvPicPr><pic:cNvPr id="1" name="Picture"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  '<pic:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
  '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';
const PARTS = {
  overrides: '<Default Extension="png" ContentType="image/png"/>',
  documentRels:
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    `<Relationship Id="rId1" Type="${OFFICE}/image" Target="media/image1.png"/></Relationships>`,
  extraXml: { 'word/media/image1.png': 'image' },
};
const BOOKMARK = '<w:bookmarkStart w:id="9" w:name="mark"/><w:bookmarkEnd w:id="9"/>';
const p = (content: string) => `<w:p>${content}</w:p>`;
/** How each start of the second paragraph reads, with `>` for a tab, `|` for a break and `*` for
 * a picture (`w:drawing`, CT_Drawing, §17.3.3.9). */
const STARTS = {
  'a tab in its own run': { xml: `<w:r><w:tab/></w:r>${text('Two')}`, line: '>Two' },
  'a tab in the run of the text': { xml: '<w:r><w:tab/><w:t>Two</w:t></w:r>', line: '>Two' },
  'two tabs': { xml: `<w:r><w:tab/><w:tab/></w:r>${text('Two')}`, line: '>>Two' },
  'a break': { xml: '<w:r><w:br/><w:t>Two</w:t></w:r>', line: '|Two' },
  'a picture': { xml: `<w:r>${PICTURE}</w:r>${text('Two')}`, line: '*Two' },
  'a bold tab': { xml: `<w:r><w:rPr><w:b/></w:rPr><w:tab/></w:r>${text('Two')}`, line: '>Two' },
} as const;

const linesOf = (pkg: OoxmlPackage): string[] => {
  const lines: string[] = [];
  walk(pkg.parts.get('/word/document.xml')!.root, (node) => {
    if (node.kind === 'textValue') return;
    if (node.localName === 'p') lines.push('');
    else if (node.localName === 't') lines[lines.length - 1] += nodeText(node);
    else if (node.localName === 'tab') lines[lines.length - 1] += '>';
    else if (node.localName === 'br') lines[lines.length - 1] += '|';
    else if (node.localName === 'drawing') lines[lines.length - 1] += '*';
  });
  return lines;
};

const savedDocument = (pkg: OoxmlPackage): string =>
  strFromU8(unzipSync(writeOoxmlPackage(pkg))['word/document.xml']!);

async function openRoom(ids: Readonly<Record<string, number>>, first: string, second: string) {
  const harness = createPeerHarness('typing-before-joined-embed', { offlineEditing: true }, ids);
  cleanups.push(harness.cleanup);
  const pair = await harness.pair(
    zipDocument(`${p(first)}${p(second)}${p(text('end'))}<w:sectPr/>`, PARTS)
  );
  const paragraph = (peer: Peer, index: number): string => {
    const found: OoxmlElement[] = [];
    walk(harness.packageOf(peer).parts.get('/word/document.xml')!.root, (node) => {
      if (node.kind !== 'textValue' && node.localName === 'p') found.push(node);
    });
    return found[index]!.id;
  };
  const type = (peer: Peer, index: number, offset: number, value: string) =>
    harness.apply(
      peer,
      [{ op: 'insertText', paragraphId: paragraph(peer, index), offset, text: value }],
      BODY
    );
  const remove = (peer: Peer, index: number, start: number, end: number) =>
    harness.apply(
      peer,
      [{ op: 'deleteText', paragraphId: paragraph(peer, index), start, end }],
      BODY
    );
  const join = (peer: Peer, index: number) =>
    harness.apply(
      peer,
      [
        {
          op: 'joinParagraphs',
          firstId: paragraph(peer, index),
          secondId: paragraph(peer, index + 1),
        },
      ],
      BODY
    );
  const expectLines = (lines: readonly string[], ...others: Peer[]): void => {
    for (const peer of [pair.alice, pair.bob, ...others]) {
      expect(peer.room.session.status()).toBe('ready');
      harness.expectConverged(pair.alice, peer);
      expect(linesOf(harness.packageOf(peer))).toEqual([...lines]);
      const reopened = readOoxmlPackage(writeOoxmlPackage(harness.packageOf(peer)));
      if (!reopened.ok) throw new Error(reopened.reason);
      expect(linesOf(reopened.package)).toEqual([...lines]);
    }
  };
  return { ...pair, harness, paragraph, type, remove, join, expectLines };
}

for (const { label, ids } of ORDERS) {
  describe(`typing before a tab while another participant joins the paragraph: ${label}`, () => {
    for (const [name, { xml, line }] of Object.entries(STARTS)) {
      for (const [first, before] of [
        ['text', 'One'],
        ['no text', ''],
      ] as const) {
        test(`${name}, after a paragraph with ${first}`, async () => {
          const room = await openRoom(ids, before && text(before), xml);
          const { alice, bob, type, join, expectLines } = room;
          room.pause();
          type(alice, 1, 0, 'Q');
          type(alice, 1, 1, 'R');
          join(bob, 0);
          room.resume();
          expectLines([`${before}QR${line}`, 'end'], await room.harness.join(bob, 'carol'));
          bob.room.session.undo();
          expectLines([before, `QR${line}`, 'end']);
          bob.room.session.redo();
          expectLines([`${before}QR${line}`, 'end']);
          alice.room.session.undo();
          expectLines([`${before}${line}`, 'end']);
          alice.room.session.redo();
          expectLines([`${before}QR${line}`, 'end']);
          // The next edit writes the paragraph again.
          type(bob, 0, 0, 'y');
          expectLines([`y${before}QR${line}`, 'end'], await room.harness.join(alice, 'carol2'));
        });
      }
    }

    // The typed text stays between the tabs it was typed between.
    test.each([
      { offset: 1, line: 'One>Q>Two' },
      { offset: 2, line: 'One>>QTwo' },
      { offset: 5, line: 'One>>TwoQ' },
    ])('typing at offset $offset of a paragraph with two tabs', async ({ offset, line }) => {
      const room = await openRoom(ids, text('One'), STARTS['two tabs'].xml);
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      type(alice, 1, offset, 'Q');
      join(bob, 0);
      room.resume();
      expectLines([line, 'end'], await room.harness.join(bob, 'carol'));
    });

    // Typing at the end of the first paragraph goes by client ID, as `main` does without `Q`.
    test('each participant types on one side of the join', async () => {
      const room = await openRoom(ids, text('One'), STARTS['a tab in its own run'].xml);
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      type(alice, 0, 3, 'x');
      type(alice, 1, 0, 'Q');
      join(bob, 0);
      type(bob, 0, 3, 'y');
      room.resume();
      const line = ids.alice < ids.bob ? 'OnexyQ>Two' : 'OneyQ>Twox';
      expectLines([line, 'end'], await room.harness.join(bob, 'carol'));
    });

    test('two joins in a row', async () => {
      const first = `${text('One')}</w:p><w:p><w:r><w:tab/></w:r>${text('T')}`;
      const room = await openRoom(ids, first, STARTS['a break'].xml);
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      type(alice, 1, 0, 'Q');
      type(alice, 2, 0, 'R');
      join(bob, 0);
      join(bob, 0);
      room.resume();
      expectLines(['OneQ>TR|Two', 'end'], await room.harness.join(bob, 'carol'));
      bob.room.session.undo();
      expectLines(['One', 'Q>T', 'R|Two', 'end']);
      bob.room.session.redo();
      expectLines(['OneQ>TR|Two', 'end']);
    });

    test('two participants join at the same time', async () => {
      const room = await openRoom(ids, text('One'), STARTS['a tab in its own run'].xml);
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      type(alice, 1, 0, 'Q');
      join(alice, 0);
      join(bob, 0);
      room.resume();
      const line = ids.alice < ids.bob ? 'OneQ>Two' : 'One>TwoQ';
      expectLines([line, 'end'], await room.harness.join(bob, 'carol'));
    });

    // Typing at the end of the first paragraph stays outside the field, the link or the control
    // that starts the second one.
    const FIELD =
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> REF a </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
    const TAB = '<w:r><w:tab/></w:r>';
    const CONTROL =
      '<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr>' +
      `<w:sdtContent>${TAB}${text('Two')}</w:sdtContent></w:sdt>`;
    test.each([
      ['a field', `${FIELD}${text('Two')}`, /"begin".* REF a .*"separate".*>7<.*"end".*>Two</s],
      ['a control that starts with a tab', CONTROL, /<w:sdt>.*<w:tab\/>.*>Two<.*<\/w:sdt>/s],
      [
        'a link that starts with a tab',
        `<w:hyperlink w:anchor="a">${TAB}${text('Two')}</w:hyperlink>`,
        /<w:hyperlink .*<w:tab\/>.*>Two<.*<\/w:hyperlink>/s,
      ],
    ])('typing at the end of the first paragraph stays out of %s', async (_name, xml, expected) => {
      const room = await openRoom(ids, text('One'), xml);
      const { alice, bob, type, join } = room;
      room.pause();
      type(alice, 0, 3, 'x');
      join(bob, 0);
      room.resume();
      const carol = await room.harness.join(bob, 'carol');
      type(carol, 0, 0, 'y');
      for (const peer of [alice, bob, carol]) {
        room.harness.expectConverged(alice, peer);
        const saved = savedDocument(room.harness.packageOf(peer));
        const found = expected.exec(saved);
        expect(found?.[0]).not.toContain('x<');
        expect(saved.replace(found![0], '')).toContain('x<');
        expect(saved.match(/<w:sdt>|<w:hyperlink /g)?.length ?? 1).toBe(1);
      }
    });

    // An undo and a redo write the copied nodes again, as items with other clocks.
    test.each([
      ['a field', `${FIELD}${text('Two')}`, /"begin".* REF a .*"separate".*>7<.*"end".*>Two</s],
      ['a content control', CONTROL, /<w:sdt>.*<w:tab\/>.*>Two<.*<\/w:sdt>/s],
    ])('an undone and redone join keeps typing out of %s', async (_name, xml, expected) => {
      for (const steps of [1, 2]) {
        const room = await openRoom(ids, text('One'), xml);
        const { alice, bob, type, join } = room;
        room.pause();
        type(alice, 0, 3, 'x');
        join(bob, 0);
        room.resume();
        for (let step = 0; step < steps; step += 1) {
          bob.room.session.undo();
          bob.room.session.redo();
        }
        const carol = await room.harness.join(bob, 'carol');
        type(carol, 0, 0, 'y');
        for (const peer of [alice, bob, carol]) {
          room.harness.expectConverged(alice, peer);
          const saved = savedDocument(room.harness.packageOf(peer));
          const found = expected.exec(saved);
          expect(found?.[0]).not.toContain('x<');
          expect(saved.replace(found![0], '')).toContain('x<');
        }
      }
    });

    test('the participant who joins types at the start of the joined control', async () => {
      const room = await openRoom(ids, text('One'), CONTROL);
      const { alice, bob, type, join } = room;
      room.pause();
      type(alice, 0, 3, 'x');
      join(bob, 0);
      type(bob, 0, 3, 'B');
      room.resume();
      const carol = await room.harness.join(bob, 'carol');
      for (const peer of [alice, bob, carol]) {
        room.harness.expectConverged(alice, peer);
        const saved = savedDocument(room.harness.packageOf(peer));
        const found = /<w:sdt>.*>B<.*<w:tab\/>.*>Two<.*<\/w:sdt>/s.exec(saved);
        expect(found?.[0]).not.toContain('x<');
        expect(saved.replace(found![0], '')).toContain('x<');
        expect(saved.match(/<w:sdt>/g)).toHaveLength(1);
      }
    });

    test('two participants join, and one typed in the empty first paragraph', async () => {
      for (const [start, line] of [
        [TAB, '>'],
        [BOOKMARK, ''],
      ] as const) {
        const room = await openRoom(ids, '', `${start}${text('Two')}`);
        const { alice, bob, type, join, expectLines } = room;
        room.pause();
        type(alice, 0, 0, 'A');
        join(alice, 0);
        join(bob, 0);
        type(bob, 0, line.length + 1, 'B');
        room.resume();
        const carol = await room.harness.join(bob, 'carol');
        // A tab and a bookmark hold no text to go by, so the client ID decides which side `A`
        // goes to.
        const first = ids.alice < ids.bob;
        expectLines([first ? `A${line}TBwo` : `${line}ATBwo`, 'end'], carol);
      }
    });

    // The run of `B` starts with markers, so the item of `Z` does not name the bookmark itself.
    test('a participant who opens the document late types between a bookmark and new text', async () => {
      const room = await openRoom(ids, '', `${BOOKMARK}${STARTS['a tab in its own run'].xml}`);
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      join(bob, 0);
      type(bob, 0, 0, 'B');
      room.resume();
      const carol = await room.harness.join(bob, 'carol');
      type(carol, 0, 0, 'Z');
      expectLines(['ZB>Two', 'end'], carol);
      for (const peer of [alice, bob, carol])
        expect(savedDocument(room.harness.packageOf(peer))).toMatch(/<w:bookmarkEnd .*ZB/s);
    });

    test('two tabs at the end of the joined paragraph stay there', async () => {
      const room = await openRoom(ids, '', `<w:r>${PICTURE}</w:r>${text('a')}${TAB}${TAB}`);
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      type(alice, 1, 1, 'A');
      type(alice, 1, 0, 'C');
      join(bob, 0);
      room.resume();
      expectLines(['C*Aa>>', 'end']);
      type(bob, 0, 0, 'y');
      expectLines(['yC*Aa>>', 'end'], await room.harness.join(bob, 'carol'));
    });

    test('the participant who joins types first', async () => {
      const room = await openRoom(ids, text('One'), STARTS['a tab in its own run'].xml);
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      type(alice, 1, 0, 'Q');
      type(bob, 1, 0, 'B');
      join(bob, 0);
      room.resume();
      const line = ids.alice < ids.bob ? 'OneQB>Two' : 'OneBQ>Two';
      expectLines([line, 'end'], await room.harness.join(bob, 'carol'));
    });

    test('typing after a tab that a join copied stays there', async () => {
      for (const first of ['One', '']) {
        const room = await openRoom(ids, first && text(first), STARTS['two tabs'].xml);
        const { alice, bob, type, join, expectLines } = room;
        join(bob, 0);
        type(alice, 0, first.length + 1, 'x');
        type(bob, 0, first.length + 3, 'y');
        expectLines([`${first}>x>yTwo`, 'end'], await room.harness.join(bob, 'carol'));
      }
    });

    // The tab in the first paragraph is no copy, and it has no identity to follow. The typing
    // and the joined text go in client ID order after it.
    test('typing after a tab at the end of the first paragraph', async () => {
      const room = await openRoom(ids, `${text('One')}${TAB}`, text('Two'));
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      type(alice, 0, 4, 'x');
      type(bob, 0, 0, 'y');
      join(bob, 0);
      room.resume();
      const line = ids.alice < ids.bob ? 'yOne>xTwo' : 'yOne>Twox';
      expectLines([line, 'end'], await room.harness.join(bob, 'carol'));
    });

    test('two of three participants join, and one types first', async () => {
      const tabs = `<w:r><w:tab/><w:tab/><w:t>c</w:t><w:tab/><w:t>d</w:t></w:r>`;
      for (const carolId of [5, 15, 30]) {
        const room = await openRoom({ ...ids, carol: carolId }, text('ab'), tabs);
        const { alice, bob, type, join, expectLines } = room;
        const carol = await room.harness.joinDetached(alice, 'carol');
        room.pause();
        type(bob, 1, 0, 'D');
        join(bob, 0);
        join(carol, 0);
        type(alice, 0, 2, 'E');
        room.resume();
        for (const [from, to] of [
          [carol, alice],
          [carol, bob],
          [alice, carol],
        ] as const)
          Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc), 'relay');
        const line = linesOf(room.harness.packageOf(alice))[0]!;
        // The copy stays whole. `D` can stand behind it, as text of one of two copies.
        expect(line).toContain('>>c>d');
        expect(line.replace('>>c>d', '')).toMatch(/^ab(?:DE|ED)$/);
        expectLines([line, 'end'], carol, await room.harness.join(bob, 'dave'));
      }
    });

    // The joins overlap: the text in front of a joined tab stays there.
    test.each([
      { first: 'ab', second: `${TAB}${text('cd')}`, third: `${TAB}${text('ef')}` },
      { first: 'One', second: `${TAB}${text('ab')}`, third: text('de') },
    ])('typing at the start of the last of three joined paragraphs', async (content) => {
      const { first, second, third } = content;
      const room = await openRoom(ids, `${text(first)}</w:p><w:p>${second}`, third);
      const { alice, bob, type, join, expectLines } = room;
      const [one, two, three] = linesOf(room.harness.packageOf(alice));
      room.pause();
      type(alice, 2, 0, 'P');
      join(alice, 0);
      join(bob, 1);
      room.resume();
      expectLines([`${one}${two}P${three}`, 'end'], await room.harness.join(bob, 'carol'));
    });

    // Bob deletes the letter `Q` was typed beside.
    test.each([
      { name: 'in front of the deleted letter', at: 0, from: 0, to: 1, line: 'abcdQfgh' },
      { name: 'after the deleted letter', at: 1, from: 0, to: 1, line: 'abcdQfgh' },
      { name: 'inside the deleted letters', at: 1, from: 0, to: 2, line: 'abcdQgh' },
      { name: 'at the end, after the deleted letter', at: 4, from: 3, to: 4, line: 'abcdefgQ' },
    ])('typing $name of a joined paragraph', async ({ at, from, to, line }) => {
      for (const joinFirst of [false, true]) {
        const room = await openRoom(ids, text('abcd'), text('efgh'));
        const { alice, bob, type, join, remove, expectLines } = room;
        room.pause();
        type(alice, 1, at, 'Q');
        if (joinFirst) join(bob, 0);
        if (joinFirst) remove(bob, 0, from + 4, to + 4);
        else remove(bob, 1, from, to);
        if (!joinFirst) join(bob, 0);
        room.resume();
        expectLines([line, 'end'], await room.harness.join(bob, 'carol'));
        alice.room.session.undo();
        expectLines([line.replace('Q', ''), 'end']);
        alice.room.session.redo();
        expectLines([line, 'end'], await room.harness.join(alice, 'dave'));
      }
    });

    test.each([
      ['a field', `${FIELD}${text('Two')}`, /"begin".*"end"/s],
      [
        'a link',
        `<w:hyperlink w:anchor="a">${TAB}</w:hyperlink>${text('Two')}`,
        /<w:hyperlink .*<\/w:hyperlink>/s,
      ],
    ])('typing in front of %s that starts the joined paragraph', async (_name, xml, expected) => {
      const room = await openRoom(ids, text('One'), xml);
      const { alice, bob, type, join } = room;
      room.pause();
      type(alice, 1, 0, 'Q');
      join(bob, 0);
      room.resume();
      const carol = await room.harness.join(bob, 'carol');
      for (const peer of [alice, bob, carol]) {
        room.harness.expectConverged(alice, peer);
        const saved = savedDocument(room.harness.packageOf(peer));
        const found = expected.exec(saved)!;
        expect(saved.slice(0, found.index)).toMatch(/One.*Q</s);
        expect(saved.slice(found.index + found[0].length)).not.toContain('Q<');
        expect(found[0]).not.toContain('Q<');
      }
    });

    // Typing at the start of the control goes into the control, with or without the join.
    test('typing at the start of a control that starts the joined paragraph', async () => {
      const room = await openRoom(ids, text('One'), CONTROL);
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      type(alice, 1, 0, 'Q');
      join(bob, 0);
      room.resume();
      const carol = await room.harness.join(bob, 'carol');
      expectLines(['OneQ>Two', 'end'], carol);
      for (const peer of [alice, bob, carol]) {
        const saved = savedDocument(room.harness.packageOf(peer));
        expect(saved).toMatch(/One<.*<w:sdt>.*Q<.*<w:tab\/>.*Two<.*<\/w:sdt>/s);
        expect(saved.match(/<w:sdt>/g)).toHaveLength(1);
      }
    });

    // Whether text in front of the join was deleted must not change what each participant reads.
    test('deleting the text in front of a joined paragraph that another participant split', async () => {
      const room = await openRoom(ids, text('def'), `${TAB}${text('ghi')}`);
      const { alice, bob, type, remove, join, expectLines } = room;
      room.pause();
      const first = room.paragraph(alice, 0);
      room.harness.apply(alice, [{ op: 'splitParagraph', paragraphId: first, offset: 2 }], BODY);
      type(alice, 2, 1, 'B');
      join(bob, 0);
      remove(bob, 0, 0, 2);
      room.resume();
      expectLines(['Bghi', 'f>', 'end'], await room.harness.join(bob, 'carol'));
    });

    for (const [name, { xml, line }] of Object.entries(STARTS)) {
      test(`${name}, deleted after two participants joined its paragraph, is gone`, async () => {
        const lead = [...line].findIndex((mark) => mark === 'T');
        const room = await openRoom(ids, `${text('One')}</w:p><w:p>${text('Six')}`, xml);
        const { alice, bob, remove, join, pause, resume, expectLines } = room;
        pause();
        join(alice, 1);
        join(bob, 0);
        join(bob, 0);
        resume();
        expectLines([`OneSix${line}`, 'end']);
        // The deletion is its own undo step.
        setSystemTime(new Date(Date.now() + 2_000));
        remove(bob, 0, 5, 6 + lead + 1);
        expectLines(['OneSiwo', 'end']);
        bob.room.session.undo();
        expectLines([`OneSix${line}`, 'end']);
        bob.room.session.redo();
        expectLines(['OneSiwo', 'end']);
      });
    }
    // The first tab stands in front of `d`. It was not between `d` and the text that follows it.
    test('splitting joined text after a tab keeps the tab in front of its letter', async () => {
      const lead = [text('x'), text('bc'), `${TAB}${text('d')}`].join('</w:p><w:p>');
      const room = await openRoom(ids, lead, `${TAB}${text('ef')}`);
      const { alice, bob, join, harness, expectLines } = room;
      const carol = await harness.joinDetached(alice, 'carol');
      const everyone = [alice, bob, carol];
      const exchange = (): void => {
        for (let round = 0; round < 2; round += 1) {
          for (const from of everyone) {
            for (const to of everyone) {
              if (from === to) continue;
              const missing = Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc));
              Y.applyUpdate(to.ydoc, missing, 'relay');
            }
          }
        }
      };
      room.pause();
      join(alice, 1);
      join(bob, 2);
      harness.apply(carol, [{ op: 'deleteBlock', blockId: room.paragraph(carol, 0) }], BODY);
      join(carol, 0);
      exchange();
      expectLines(['bc>d>ef', 'end'], carol);
      const joined = room.paragraph(alice, 0);
      harness.apply(alice, [{ op: 'splitParagraph', paragraphId: joined, offset: 5 }], BODY);
      exchange();
      expectLines(['bc>d>', 'ef', 'end'], carol);
    });

    test('two participants type in an empty paragraph, and one joins it', async () => {
      const room = await openRoom(ids, text('One'), '');
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      type(alice, 1, 0, 'Q');
      type(bob, 1, 0, 'R');
      join(bob, 0);
      room.resume();
      expectLines(
        [ids.alice < ids.bob ? 'OneQR' : 'OneRQ', 'end'],
        await room.harness.join(bob, 'carol')
      );
    });

    // The paragraph is deleted, not joined, so nothing in it returns.
    test('typing in a paragraph another participant deletes', async () => {
      const room = await openRoom(ids, text('One'), STARTS['a tab in its own run'].xml);
      const { alice, bob, type, expectLines } = room;
      room.pause();
      type(alice, 1, 0, 'Q');
      room.harness.apply(bob, [{ op: 'deleteBlock', blockId: room.paragraph(bob, 1) }], BODY);
      room.resume();
      expectLines(['One', 'end'], await room.harness.join(bob, 'carol'));
    });
  });
}
