/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A footer page number in a frame at a page offset (`w:framePr`, CT_FramePr, ECMA-376 Part 1
// §17.3.1.11) crosses the top border of the text below it, or keeps a fixed width beside it.
// Centered text takes only the passage before the number. The border does so in compatibility
// mode 15 (`w:compatSetting`, CT_CompatSetting, §17.15.3.4) and keeps its full width in mode 14.
// Both peers place the number, the text, and the carets in them at the same points through
// concurrent typing, a concurrent delete, undo, redo, and a reopen of the saved file.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretStopsForBlocks, type ParagraphFragmentRecord } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { reviewModule } from '../../review/review-module.ts';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('footer-number-frame-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const PAGE =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const frame = (offsets: string, content: string) =>
  `<w:p><w:pPr><w:framePr ${offsets} w:wrap="around" w:vAnchor="text" w:hAnchor="page"/></w:pPr>${content}</w:p>`;
const line = (value: string, props = '') =>
  `<w:p><w:pPr>${props}</w:pPr><w:r><w:t>${value}</w:t></w:r></w:p>`;

const BORDERED = {
  content:
    frame('w:x="6001" w:y="-15"', PAGE) +
    line('Note', '<w:pBdr><w:top w:val="single" w:sz="4" w:space="1"/></w:pBdr>'),
  number: '1',
  x: 300.05,
  anchor: 'Note',
  rest: '',
};
/**
 * The footers, with the sheet x of each number, the text of its anchor, and the width of the
 * anchor's top border in the document's compatibility mode.
 */
const FOOTERS = {
  border: { ...BORDERED, mode: 15, border: 228.05 },
  'border in mode 14': { ...BORDERED, mode: 14, border: 468 },
  centered: {
    content:
      frame('w:x="6001" w:y="-15"', PAGE) +
      line(
        'Note',
        '<w:pBdr><w:top w:val="single" w:sz="4" w:space="1"/></w:pBdr><w:jc w:val="center"/>'
      ),
    number: '1',
    x: 300.05,
    anchor: 'Note',
    rest: '',
    mode: 15,
    border: 228.05,
  },
  width: {
    content:
      frame(
        'w:w="1400" w:x="9000" w:y="41"',
        `<w:r><w:t xml:space="preserve">Page </w:t></w:r>${PAGE}`
      ) +
      line('Reference', '<w:ind w:right="360"/>') +
      line('Second', '<w:ind w:right="360"/>'),
    number: 'Page 1',
    x: 450,
    anchor: 'Reference',
    rest: ' | Second',
    mode: 15,
    border: undefined,
  },
};

const footerOf = (editor: Editor) =>
  (editor.surface!.layout().pages[0]!.footer?.fragments ?? []).filter(
    (fragment): fragment is ParagraphFragmentRecord => fragment.kind === 'paragraph'
  );
const textOf = (paragraph: ParagraphFragmentRecord) =>
  paragraph.lines.map((l) => l.spans.map((span) => span.text).join('')).join('');
/** Each footer paragraph's text, with `^` when it floats. */
const texts = (editor: Editor) =>
  footerOf(editor)
    .map((paragraph) => `${paragraph.outOfFlow ? '^' : ''}${textOf(paragraph)}`)
    .join(' | ');
/** The footer's box and every paragraph, border, line, and span box in it. */
function geometry(editor: Editor): string {
  return JSON.stringify([
    editor.surface!.layout().pages[0]!.footer!.box,
    footerOf(editor).map((paragraph) => [
      paragraph.box,
      paragraph.borders?.map((border) => border.box),
      paragraph.lines.map((l) => [l.box, l.baseline, l.spans.map((span) => span.box)]),
    ]),
  ]);
}

function coldGeometry(editor: Editor): string {
  const cold = createDocxEditor({
    container: document.createElement('div'),
    document: editor.surface!.session.save(),
  });
  try {
    return geometry(cold);
  } finally {
    cold.destroy();
  }
}

async function pair({ content, mode }: { content: string; mode: number }, tracked = false) {
  const peers = await harness.pair(
    zipDocument(
      '<w:p><w:r><w:t>Body</w:t></w:r></w:p>' +
        '<w:sectPr><w:footerReference w:type="default" r:id="rFooter"/>' +
        '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" ' +
        'w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>',
      {
        overrides:
          `<Override PartName="/word/footer1.xml" ContentType="${WML}.footer+xml"/>` +
          `<Override PartName="/word/settings.xml" ContentType="${WML}.settings+xml"/>`,
        documentRels:
          `<Relationships xmlns="${REL}">` +
          `<Relationship Id="rFooter" Type="${R}/footer" Target="footer1.xml"/>` +
          `<Relationship Id="rSettings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
        extraXml: {
          'word/footer1.xml': `<w:ftr xmlns:w="${W}">${content}</w:ftr>`,
          'word/settings.xml': `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="${mode}"/></w:compat></w:settings>`,
        },
      }
    )
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      author: tracked ? 'Reviewer' : undefined,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    if (tracked) expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    return editor;
  }) as [Editor, Editor];
  const converged = (): string => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(geometry(bob)).toBe(geometry(alice));
    expect(geometry(alice)).toBe(coldGeometry(alice));
    expect(geometry(bob)).toBe(coldGeometry(bob));
    return texts(alice);
  };
  return { alice, bob, converged, peers };
}

/** Put the caret in the footer paragraph at `index`, at `offset`, or at its end. */
function caretIn(editor: Editor, index: number, offset?: number): string {
  expect(editor.surface!.setActiveScope({ kind: 'headerFooter', rId: 'rFooter' })).toBe(true);
  const paragraph = footerOf(editor)[index]!;
  const at = { paragraphId: paragraph.paragraphId, offset: offset ?? textOf(paragraph).length };
  editor.surface!.setSelection({ anchor: at, head: at });
  return paragraph.paragraphId;
}

/** The footer-relative caret for a position, as one editor lays it out. */
function caretPoint(editor: Editor, paragraphId: string, offset: number) {
  const stops = caretStopsForBlocks(editor.surface!.layout(), 0, footerOf(editor));
  const stop = stops.find(
    ({ position }) => position.paragraphId === paragraphId && position.offset === offset
  );
  return stop && { x: stop.x, y: stop.y, height: stop.height };
}

for (const [name, footer] of Object.entries(FOOTERS)) {
  const opened = `^${footer.number} | ${footer.anchor}${footer.rest}`;

  test(`concurrent typing beside the number keeps both paragraphs in place: ${name}`, async () => {
    const { alice, bob, converged, peers } = await pair(footer);
    expect(converged()).toBe(opened);
    const [number, anchor] = footerOf(alice);
    expect(number!.box.x + 72).toBeCloseTo(footer.x, 5);
    const expectBorder = (editor: Editor) => {
      const width = footerOf(editor)[1]!.borders?.[0]?.box.width;
      if (footer.border === undefined) expect(width).toBeUndefined();
      else expect(width).toBeCloseTo(footer.border, 5);
    };
    expectBorder(alice);

    peers.pause();
    caretIn(alice, 0, 0);
    alice.surface!.type('p');
    caretIn(bob, 1);
    bob.surface!.type(' x');
    peers.resume();
    const typed = `^p${footer.number} | ${footer.anchor} x${footer.rest}`;
    expect(converged()).toBe(typed);
    for (const editor of [alice, bob]) {
      expect(footerOf(editor)[0]!.box.x).toBe(number!.box.x);
      expect(footerOf(editor)[0]!.box.y).toBe(number!.box.y);
      expect(footerOf(editor)[1]!.box).toEqual(anchor!.box);
      expectBorder(editor);
    }

    alice.surface!.undo();
    expect(converged()).toBe(`^${footer.number} | ${footer.anchor} x${footer.rest}`);
    alice.surface!.redo();
    expect(converged()).toBe(typed);
  });

  test(`a remote caret stands in the number and in the text: ${name}`, async () => {
    const { alice, bob, converged, peers } = await pair(footer);
    converged();
    const seen = () => {
      applyAwarenessUpdate(
        peers.bob.awareness,
        encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
        'test'
      );
      const { nodeId, offset } = peers.bob.room.session.remoteSelections()[0]!.head;
      return { nodeId, offset, point: caretPoint(bob, nodeId, offset) };
    };
    const number = caretIn(alice, 0, 0);
    const inNumber = seen();
    expect([inNumber.nodeId, inNumber.offset]).toEqual([number, 0]);
    expect(inNumber.point).toEqual(caretPoint(alice, number, 0)!);
    expect(inNumber.point!.x + 72).toBeCloseTo(footer.x, 5);

    // The caret follows the number as the peer types in the frame.
    alice.surface!.type('p');
    converged();
    const typed = seen();
    expect(typed.offset).toBe(1);
    expect(typed.point).toEqual(caretPoint(alice, number, 1)!);
    expect(typed.point!.x).toBeGreaterThan(inNumber.point!.x);

    const anchor = caretIn(alice, 1);
    const inText = seen();
    expect([inText.nodeId, inText.offset]).toEqual([anchor, footer.anchor.length]);
    expect(inText.point).toEqual(caretPoint(alice, anchor, footer.anchor.length)!);
    expect(inText.point!.x).toBeLessThan(inNumber.point!.x);
  });

  test(`deleting the text while a peer types in the number converges: ${name}`, async () => {
    const { alice, bob, converged, peers } = await pair(footer);
    converged();
    peers.pause();
    const anchor = caretIn(bob, 1);
    bob.surface!.setSelection({
      anchor: { paragraphId: anchor, offset: 0 },
      head: { paragraphId: anchor, offset: footer.anchor.length },
    });
    bob.surface!.deleteSelection();
    caretIn(alice, 0, 0);
    alice.surface!.type('p');
    peers.resume();
    const deleted = `^p${footer.number} | ${footer.rest}`;
    expect(converged()).toBe(deleted);

    bob.surface!.undo();
    expect(converged()).toBe(`^p${footer.number} | ${footer.anchor}${footer.rest}`);
    bob.surface!.redo();
    expect(converged()).toBe(deleted);
  });

  test(`text that reaches the number returns it to the flow on both peers: ${name}`, async () => {
    const { alice, bob, converged } = await pair(footer);
    converged();
    caretIn(bob, 1);
    bob.surface!.type(' word'.repeat(40));
    expect(converged().startsWith('^')).toBe(false);
    bob.surface!.undo();
    expect(converged()).toBe(opened);
    expect(footerOf(alice)[0]!.outOfFlow).toBe(true);
  });

  test(`tracked typing beside the number converges: ${name}`, async () => {
    const { alice, bob, converged, peers } = await pair(footer, true);
    peers.pause();
    caretIn(alice, 0, 0);
    alice.surface!.type('p');
    caretIn(bob, 1);
    bob.surface!.type(' x');
    peers.resume();
    expect(converged()).toBe(`^p${footer.number} | ${footer.anchor} x${footer.rest}`);
    alice.surface!.undo();
    expect(converged()).toBe(`^${footer.number} | ${footer.anchor} x${footer.rest}`);
  });
}
