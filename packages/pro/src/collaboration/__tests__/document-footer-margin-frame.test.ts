/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A footer that is one centered frame with no vertical position (`w:framePr`, CT_FramePr,
// ECMA-376 Part 1 §17.3.1.11) starts at the top page margin in compatibility mode 15, and the
// body starts below it. Both peers place the frame, the body, and the carets at the same points
// through concurrent typing, a concurrent delete, undo, redo, and a reopen of the saved file.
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
const harness = createPeerHarness('footer-margin-frame-room', { offlineEditing: true });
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
const MARGIN = 72;

const pageOf = (editor: Editor) => editor.surface!.layout().pages[0]!;
const paragraphs = (fragments: readonly { readonly kind: string }[] = []) =>
  fragments.filter((fragment) => fragment.kind === 'paragraph') as ParagraphFragmentRecord[];
const footerOf = (editor: Editor) => paragraphs(pageOf(editor).footer?.fragments);
const bodyOf = (editor: Editor) => paragraphs(pageOf(editor).fragments);
const textOf = (paragraph: ParagraphFragmentRecord) =>
  paragraph.lines.map((l) => l.spans.map((span) => span.text).join('')).join('');
/** The footer text, with `^` when it floats, and the body text. */
const texts = (editor: Editor) =>
  [...footerOf(editor), ...bodyOf(editor)]
    .map((paragraph) => `${paragraph.outOfFlow ? '^' : ''}${textOf(paragraph)}`)
    .join(' | ');
const boxes = (fragments: readonly ParagraphFragmentRecord[]) =>
  fragments.map((paragraph) => [
    paragraph.box,
    paragraph.lines.map((l) => [l.box, l.baseline, l.spans.map((span) => span.box)]),
  ]);
const geometry = (editor: Editor) =>
  JSON.stringify([
    pageOf(editor).contentBox,
    pageOf(editor).footer!.box,
    boxes(footerOf(editor)),
    boxes(bodyOf(editor)),
  ]);
/** The sheet y of the body column, and the sheet box of the frame. */
function place(editor: Editor) {
  const page = pageOf(editor);
  const { box } = footerOf(editor)[0]!;
  return {
    body: page.contentBox.y - page.box.y,
    frame: {
      top: page.footer!.box.y - page.box.y + box.y,
      center: page.footer!.box.x - page.box.x + box.x + box.width / 2,
      height: box.height,
    },
  };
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

async function pair(footerText: string, mode = 15) {
  const text = footerText ? `<w:r><w:t>${footerText}</w:t></w:r>` : '';
  const peers = await harness.pair(
    zipDocument(
      '<w:p><w:r><w:t>Body</w:t></w:r></w:p>' +
        '<w:sectPr><w:footerReference w:type="default" r:id="rFooter"/>' +
        '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" ' +
        'w:bottom="1440" w:left="1440" w:header="1440" w:footer="1440" w:gutter="0"/></w:sectPr>',
      {
        overrides:
          `<Override PartName="/word/footer1.xml" ContentType="${WML}.footer+xml"/>` +
          `<Override PartName="/word/settings.xml" ContentType="${WML}.settings+xml"/>`,
        documentRels:
          `<Relationships xmlns="${REL}">` +
          `<Relationship Id="rFooter" Type="${R}/footer" Target="footer1.xml"/>` +
          `<Relationship Id="rSettings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
        extraXml: {
          'word/footer1.xml':
            `<w:ftr xmlns:w="${W}"><w:p><w:pPr><w:framePr w:wrap="notBeside" w:hAnchor="text" ` +
            // Without a styles part, a paragraph has space after it; this frame takes none.
            `w:xAlign="center"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>` +
            `${text}</w:p></w:ftr>`,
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
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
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
    return texts(alice);
  };
  return { alice, bob, converged, peers };
}

function select(editor: Editor, part: 'footer' | 'body', from: number, to = from): string {
  const scope =
    part === 'footer'
      ? ({ kind: 'headerFooter', rId: 'rFooter' } as const)
      : ({ kind: 'body' } as const);
  expect(editor.surface!.setActiveScope(scope)).toBe(true);
  const { paragraphId } = (part === 'footer' ? footerOf : bodyOf)(editor)[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
  return paragraphId;
}

/** Both peers show the frame centered at the top margin and the body below it. */
function expectAtTopMargin(...both: Editor[]) {
  for (const editor of both) {
    const { body, frame } = place(editor);
    expect(frame.top).toBeCloseTo(MARGIN, 5);
    expect(frame.center).toBeCloseTo(306, 5);
    expect(frame.height).toBeGreaterThan(0);
    expect(body).toBeCloseTo(MARGIN + frame.height, 5);
  }
}

for (const initial of ['', 'H0'])
  test(`concurrent typing keeps the frame above the body: ${initial || 'empty'}`, async () => {
    const { alice, bob, converged, peers } = await pair(initial);
    expect(converged()).toBe(`^${initial} | Body`);
    expectAtTopMargin(alice, bob);

    peers.pause();
    select(alice, 'footer', 0);
    alice.surface!.type('p');
    select(bob, 'body', 4);
    bob.surface!.type(' x');
    peers.resume();
    expect(converged()).toBe(`^p${initial} | Body x`);
    expectAtTopMargin(alice, bob);

    alice.surface!.undo();
    expect(converged()).toBe(`^${initial} | Body x`);
    expectAtTopMargin(alice, bob);
    alice.surface!.redo();
    expect(converged()).toBe(`^p${initial} | Body x`);
    expectAtTopMargin(alice, bob);
  });

test('deleting the frame text while a peer types in it converges', async () => {
  const { alice, bob, converged, peers } = await pair('H0');
  converged();
  peers.pause();
  select(bob, 'footer', 0, 2);
  bob.surface!.deleteSelection();
  select(alice, 'footer', 2);
  alice.surface!.type('p');
  peers.resume();
  expect(converged()).toBe('^p | Body');
  expectAtTopMargin(alice, bob);
  bob.surface!.undo();
  expect(converged()).toBe('^H0p | Body');
  bob.surface!.redo();
  expect(converged()).toBe('^p | Body');
  expectAtTopMargin(alice, bob);
});

test('a remote caret stands in the frame and follows typing', async () => {
  const { alice, bob, converged, peers } = await pair('H0');
  converged();
  const caretPoint = (editor: Editor, paragraphId: string, offset: number) => {
    const stop = caretStopsForBlocks(editor.surface!.layout(), 0, footerOf(editor)).find(
      ({ position }) => position.paragraphId === paragraphId && position.offset === offset
    )!;
    return { x: stop.x, y: stop.y, height: stop.height };
  };
  const seen = () => {
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
      'test'
    );
    const { nodeId, offset } = peers.bob.room.session.remoteSelections()[0]!.head;
    return { nodeId, offset, point: caretPoint(bob, nodeId, offset) };
  };
  const paragraphId = select(alice, 'footer', 2);
  const before = seen();
  expect([before.nodeId, before.offset]).toEqual([paragraphId, 2]);
  expect(before.point).toEqual(caretPoint(alice, paragraphId, 2));
  alice.surface!.type('p');
  converged();
  const after = seen();
  expect(after.offset).toBe(3);
  expect(after.point).toEqual(caretPoint(alice, paragraphId, 3));
  expect(after.point.x).toBeGreaterThan(before.point.x);
});

test('text wider than the column returns to the footer on both peers', async () => {
  const { alice, bob, converged } = await pair('H0');
  converged();
  select(bob, 'footer', 2);
  bob.surface!.type(' word'.repeat(40));
  expect(converged().startsWith('^')).toBe(false);
  expect(place(alice).body).toBeCloseTo(MARGIN, 5);
  bob.surface!.undo();
  expect(converged()).toBe('^H0 | Body');
  expectAtTopMargin(alice, bob);
});

test('mode 14 keeps the footer band on both peers', async () => {
  const { alice, bob, converged } = await pair('H0', 14);
  expect(converged()).toBe('H0 | Body');
  for (const editor of [alice, bob]) {
    expect(place(editor).body).toBeCloseTo(MARGIN, 5);
    expect(place(editor).frame.top).toBeGreaterThan(600);
  }
});
