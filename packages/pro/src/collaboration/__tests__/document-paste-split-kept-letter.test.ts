/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A paste of two paragraphs or more splits the paragraph at the caret and moves its tail into
// the last new paragraph. When the pasted text shares letters with the moved text, as "One."
// and "Alpha." share the period, or "Item." and "Item 1. Done" share "Item" and the period,
// each replica shows each letter once and in its place: the result is the one a local editor
// gives. document-paste-split-fuzz.test.ts checks random pastes the same way. Each case pastes
// on one replica, and checks that both replicas converge and that the saved file reopens with
// the same text. The cases paste before a locked inline content control (w:sdt, CT_SdtRun,
// ECMA-376 Part 1 §17.5.2.31, with each w:lock value, CT_Lock and ST_Lock, §17.5.2.23), in a
// locked block control (w:sdt, CT_SdtBlock, §17.5.2.29), at the start and in the middle of a
// paragraph (w:p, CT_P, §17.3.1.22), in a table cell, in a header, and in suggesting mode.
// They paste HTML of two and three paragraphs, and plain text of two and five lines. For the issue
// document, undo and redo also converge. Two more cases edit on both replicas while they are
// disconnected, then reconnect: one types after the shared letter, then both undo, and one
// deletes it.

import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { OoxmlNode, OoxmlPackage } from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import {
  createPeerHarness,
  R,
  REL,
  W,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { loadPackage, packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('paste-split-kept-letter', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

function mount(options: Parameters<typeof createDocxEditor>[0]): Editor {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  return editor;
}

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const TAB = '<w:r><w:tab/></w:r>';
const lockedControl = (lock: string) =>
  `<w:sdt><w:sdtPr><w:tag w:val="label"/><w:lock w:val="${lock}"/></w:sdtPr>` +
  `<w:sdtContent>${run('[1]')}</w:sdtContent></w:sdt>`;
const LABELLED = (lock: string) =>
  `<w:p>${lockedControl(lock)}${TAB}${run('Alpha text.')}</w:p><w:p>${run('Beta text.')}</w:p>`;
const HEADER_PART = '/word/header1.xml';
const HEADER_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header';

function withHeader(header: string, body: string): Uint8Array {
  return zipDocument(
    `${body}<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/></w:sectPr>`,
    {
      overrides:
        `<Override PartName="${HEADER_PART}" ` +
        'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>',
      documentRels:
        `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rIdH" Type="${HEADER_TYPE}" Target="header1.xml"/></Relationships>`,
      extraXml: {
        'word/header1.xml': `<w:hdr xmlns:w="${W}" xmlns:r="${R}">${header}</w:hdr>`,
      },
    }
  );
}

/** Each paragraph's text in a part, with a tab as `\t` and deleted text left out. */
function paragraphTexts(pkg: OoxmlPackage, partName: string): string[] {
  const part = pkg.parts.get(partName);
  if (!part) throw new Error(`no part ${partName}`);
  const texts: string[] = [];
  const textOf = (node: OoxmlNode): string => {
    if (node.kind === 'textValue') return '';
    if (node.localName === 'tab' && node.namespaceUri === W) return '\t';
    if (node.localName === 't') {
      return node.children.map((child) => (child.kind === 'textValue' ? child.value : '')).join('');
    }
    return node.children.map(textOf).join('');
  };
  walk(part.root, (node) => {
    if (node.kind === 'paragraph') texts.push(textOf(node));
  });
  return texts;
}

interface Paste {
  readonly html: string;
  readonly text: string;
}
const ISSUE_HTML: Paste = { html: '<p>One.</p><p>Two.</p><p></p>', text: 'One.\nTwo.\n' };
const ISSUE_TEXT: Paste = { html: '', text: 'One.\nTwo.' };

interface Case {
  readonly bytes: Uint8Array;
  readonly paste: Paste;
  /** The paragraph, in the scope's own order, and the offset the caret stands at. */
  readonly at: readonly [paragraph: number, offset: number];
  readonly header?: boolean;
  readonly suggesting?: boolean;
}

function place(editor: Editor, item: Case): void {
  if (item.suggesting) {
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  }
  if (item.header) {
    expect(editor.exec({ type: 'editHeaderFooter', position: 'header' }).ok).toBe(true);
  }
  const session = editor.surface!.session;
  const ids = item.header
    ? session.paragraphIdsIn(editor.surface!.storyScope())
    : session.paragraphIds();
  const paragraphId = ids[item.at[0]]!;
  const caret = { paragraphId, offset: item.at[1] };
  editor.surface!.setSelection({ anchor: caret, head: caret });
}

function paste(editor: Editor, item: Case): void {
  place(editor, item);
  expect(editor.exec({ type: 'paste', ...item.paste })).toEqual({ ok: true, changed: true });
}

const partOf = (item: Case) => (item.header ? HEADER_PART : '/word/document.xml');
const textsOf = (editor: Editor, item: Case) =>
  paragraphTexts(editor.surface!.session.currentPackage(), partOf(item));

/** What a local editor, with no collaboration, shows after the same paste. */
function localResult(item: Case): string[] {
  const editor = mount({ document: item.bytes, author: 'Alice', modules: [reviewModule()] });
  paste(editor, item);
  return textsOf(editor, item);
}

async function collaborators(bytes: Uint8Array) {
  const pair = await harness.pair(bytes);
  const open = (peer: Peer, author: string) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      author,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
  };
  const alice = open(pair.alice, 'Alice');
  const bob = open(pair.bob, 'Bob');
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  /** Both replicas hold the same package, and `item`'s part shows `texts` on both. */
  const converge = (item: Case, texts: readonly string[]) => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(textsOf(alice, item)).toEqual([...texts]);
    expect(textsOf(bob, item)).toEqual([...texts]);
  };
  /** Both peers edit offline, then reconnect. */
  const concurrently = (edits: () => void) => {
    pair.pause();
    edits();
    flush();
    pair.resume();
  };
  return { alice, bob, converge, concurrently };
}

/** The saved file reopens with the same paragraphs. */
async function expectReopens(editor: Editor, item: Case, texts: readonly string[]) {
  const saved = new Uint8Array(await editor.save());
  expect(paragraphTexts(loadPackage(saved), partOf(item))).toEqual([...texts]);
}

describe('the issue document', () => {
  for (const [name, pasted, expected] of [
    ['HTML', ISSUE_HTML, ['One.', 'Two.', '[1]\tAlpha text.', 'Beta text.']],
    ['plain text', ISSUE_TEXT, ['One.', 'Two.[1]\tAlpha text.', 'Beta text.']],
  ] as const) {
    test(`a ${name} paste before a content-locked control converges, undoes, and reopens`, async () => {
      const item: Case = {
        bytes: zipDocument(LABELLED('sdtContentLocked')),
        paste: pasted,
        at: [0, 0],
      };
      const original = ['[1]\tAlpha text.', 'Beta text.'];
      expect(localResult(item)).toEqual([...expected]);
      const { alice, bob, converge } = await collaborators(item.bytes);
      paste(alice, item);
      converge(item, expected);
      // The control keeps its tag and its lock.
      expect(bob.query({ type: 'contentControls' }).map((control) => control.tag)).toEqual([
        'label',
      ]);
      await expectReopens(bob, item, expected);
      const saved = unzipSync(new Uint8Array(await bob.save()))['word/document.xml']!;
      expect(new TextDecoder().decode(saved)).toContain('w:val="sdtContentLocked"');
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converge(item, original);
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      converge(item, expected);
    });
  }
});

describe('the local result on every replica', () => {
  const SENTENCE = `<w:p>${run('Alpha.')}</w:p><w:p>${run('Beta.')}</w:p>`;
  const cases: Record<string, Case> = {
    'before an inline control locked against deletion': {
      bytes: zipDocument(LABELLED('sdtLocked')),
      paste: ISSUE_TEXT,
      at: [0, 0],
    },
    'before an inline control marked unlocked': {
      bytes: zipDocument(LABELLED('unlocked')),
      paste: ISSUE_TEXT,
      at: [0, 0],
    },
    'before an inline control locked both ways': {
      bytes: zipDocument(LABELLED('contentLocked')),
      paste: ISSUE_HTML,
      at: [0, 0],
    },
    'in a block control locked against deletion': {
      bytes: zipDocument(
        '<w:sdt><w:sdtPr><w:lock w:val="sdtLocked"/></w:sdtPr><w:sdtContent>' +
          `<w:p>${run('Alpha.')}</w:p></w:sdtContent></w:sdt><w:p>${run('Beta.')}</w:p>`
      ),
      paste: ISSUE_TEXT,
      at: [0, 0],
    },
    'at the start of a plain paragraph': {
      bytes: zipDocument(SENTENCE),
      paste: ISSUE_TEXT,
      at: [0, 0],
    },
    'in the middle of a paragraph': {
      bytes: zipDocument(SENTENCE),
      paste: { html: '', text: 'x.\ny' },
      at: [0, 4],
    },
    // A negative control: the shared letter comes before the moved text, so it stays.
    'where the first line ends as the moved text starts': {
      bytes: zipDocument(SENTENCE),
      paste: { html: '', text: 'One A\nTwo' },
      at: [0, 0],
    },
    'three pasted paragraphs': {
      bytes: zipDocument(SENTENCE),
      paste: { html: '<p>One.</p><p>Two.</p><p>Three.</p>', text: 'One.\nTwo.\nThree.' },
      at: [0, 0],
    },
    'five pasted lines': {
      bytes: zipDocument(SENTENCE),
      paste: { html: '', text: 'One.\nTwo.\nThree.\nFour.\nFive.' },
      at: [0, 0],
    },
    'in a table cell': {
      bytes: zipDocument(
        `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc>${LABELLED('sdtContentLocked')}</w:tc></w:tr></w:tbl><w:p/>`
      ),
      paste: ISSUE_TEXT,
      at: [0, 0],
    },
    'in a header': {
      bytes: withHeader(
        `<w:p>${lockedControl('sdtContentLocked')}${run(' Alpha.')}</w:p>`,
        SENTENCE
      ),
      paste: ISSUE_TEXT,
      at: [0, 0],
      header: true,
    },
    'in suggesting mode': {
      bytes: zipDocument(LABELLED('sdtContentLocked')),
      paste: ISSUE_HTML,
      at: [0, 0],
      suggesting: true,
    },
    'with a tab between the moved text and the shared letter': {
      bytes: zipDocument(`<w:p>${run('Alpha')}${TAB}${run('.')}</w:p>`),
      paste: { html: '', text: 'One.\nTwo' },
      at: [0, 0],
    },
    'where kept text follows the shared letter': {
      bytes: zipDocument(`<w:p>${run('Item 1. Done')}</w:p>`),
      paste: { html: '', text: 'Item.\nX' },
      at: [0, 0],
    },
    'where a sentence follows the shared letter': {
      bytes: zipDocument(`<w:p>${run('Done. Thanks')}</w:p>`),
      paste: { html: '', text: 'Do.\nX' },
      at: [0, 0],
    },
    'where a word follows the shared letter': {
      bytes: zipDocument(`<w:p>${run('Alpha. Beta')}</w:p>`),
      paste: { html: '<p>Al.</p><p>X</p>', text: 'Al.\nX' },
      at: [0, 0],
    },
    // A negative control: no letter is shared at the split.
    'with no letter shared at the split': {
      bytes: zipDocument(SENTENCE),
      paste: { html: '', text: 'One\nTwo' },
      at: [0, 0],
    },
  };
  for (const [name, item] of Object.entries(cases)) {
    test(name, async () => {
      const expected = localResult(item);
      const { alice, bob, converge } = await collaborators(item.bytes);
      paste(alice, item);
      converge(item, expected);
      await expectReopens(bob, item, expected);
    });
  }
});

describe('concurrent edits', () => {
  const item: Case = {
    bytes: zipDocument(LABELLED('sdtContentLocked')),
    paste: ISSUE_TEXT,
    at: [0, 0],
  };

  test('a peer types after the shared letter while the other pastes, then both undo', async () => {
    const { alice, bob, converge, concurrently } = await collaborators(item.bytes);
    concurrently(() => {
      paste(alice, item);
      const paragraphId = bob.surface!.session.paragraphIds()[0]!;
      const end = { paragraphId, offset: '[1]\tAlpha text.'.length };
      bob.surface!.setSelection({ anchor: end, head: end });
      bob.surface!.type('!');
    });
    // The typed mark follows the period it was typed after, into the moved text.
    converge(item, ['One.', 'Two.[1]\tAlpha text.!', 'Beta text.']);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converge(item, ['[1]\tAlpha text.!', 'Beta text.']);
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converge(item, ['[1]\tAlpha text.', 'Beta text.']);
  });

  test('a peer deletes the shared letter while the other pastes', async () => {
    const { alice, bob, converge, concurrently } = await collaborators(item.bytes);
    concurrently(() => {
      paste(alice, item);
      const paragraphId = bob.surface!.session.paragraphIds()[0]!;
      const end = { paragraphId, offset: '[1]\tAlpha text.'.length };
      bob.surface!.setSelection({ anchor: end, head: end });
      bob.surface!.deleteBackward();
    });
    // The pasted period stays; the moved one is gone.
    converge(item, ['One.', 'Two.[1]\tAlpha text', 'Beta text.']);
  });
});

describe('a paste after the end of a paragraph that repeats its end', () => {
  // The paste splits at the end, so it moves none of the old text, however the pasted line
  // ends: a peer's concurrent edit of the old text stays in the first paragraph.
  const at = (text: string): Case => ({
    bytes: zipDocument(`<w:p>${run(text)}</w:p>`),
    paste: { html: '', text: '' },
    at: [0, text.length],
  });
  const caret = (editor: Editor, offset: number, end = offset) => {
    const paragraphId = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset: end },
    });
  };

  for (const [name, text, pasted, edit, expected] of [
    [
      'a peer deletes the period',
      'Step 1.',
      '\nStep 2.',
      (bob: Editor) => {
        caret(bob, 7);
        bob.surface!.deleteBackward();
      },
      ['Step 1', 'Step 2.'],
    ],
    [
      'a peer deletes the number and the period',
      'Step 1.',
      '\nStep 2.',
      (bob: Editor) => {
        caret(bob, 5, 7);
        bob.surface!.deleteBackward();
      },
      ['Step ', 'Step 2.'],
    ],
    [
      'a peer types inside the old text',
      'Item one.',
      '\nItem one.',
      (bob: Editor) => {
        caret(bob, 4);
        bob.surface!.type('X');
      },
      ['ItemX one.', 'Item one.'],
    ],
  ] as const) {
    test(name, async () => {
      const item = { ...at(text), paste: { html: '', text: pasted } };
      const { alice, bob, converge, concurrently } = await collaborators(item.bytes);
      concurrently(() => {
        paste(alice, item);
        edit(bob);
      });
      converge(item, expected);
    });
  }
});

describe('undo of a paste over paragraphs', () => {
  // The undo restores paragraphs the paste joined. It splits nothing the store recorded, so
  // each paragraph is diffed alone, and every character goes back where it was.
  for (const html of [false, true]) {
    test(`as ${html ? 'HTML' : 'plain text'}`, async () => {
      const original = ['x', ',yy', 'y,', 'yy'];
      const lines = ['y,', '', ',,,y'];
      const bytes = zipDocument(original.map((text) => `<w:p>${run(text)}</w:p>`).join(''));
      const item: Case = { bytes, paste: { html: '', text: '' }, at: [0, 0] };
      const { alice, converge } = await collaborators(bytes);
      const ids = alice.surface!.session.paragraphIds();
      alice.surface!.setSelection({
        anchor: { paragraphId: ids[1]!, offset: 2 },
        head: { paragraphId: ids[2]!, offset: 2 },
      });
      const result = alice.exec({
        type: 'paste',
        html: html ? lines.map((line) => `<p>${line}</p>`).join('') : '',
        text: lines.join('\n'),
      });
      expect(result.ok).toBe(true);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converge(item, original);
    });
  }
});

describe('a paste over a selection', () => {
  // The paste deletes the selection, joins the paragraphs it spans, and splits the result. The
  // store records the deleted text and the joined text the split moved, so no replica takes a
  // deleted character for a moved one.
  type Point = readonly [paragraph: number, offset: number];
  const select = (editor: Editor, from: Point, to: Point) => {
    const ids = editor.surface!.session.paragraphIds();
    editor.surface!.setSelection({
      anchor: { paragraphId: ids[from[0]]!, offset: from[1] },
      head: { paragraphId: ids[to[0]]!, offset: to[1] },
    });
  };
  const pasteLines = (editor: Editor, lines: readonly string[], html: boolean) =>
    editor.exec({
      type: 'paste',
      html: html ? lines.map((line) => `<p>${line}</p>`).join('') : '',
      text: lines.join('\n'),
    });
  const document_ = (texts: readonly string[]) =>
    zipDocument(texts.map((text) => `<w:p>${text ? run(text) : ''}</w:p>`).join(''));

  for (const [name, original, from, to, lines, expected] of [
    [
      'inside one paragraph',
      ['nmxn', 'z'],
      [0, 0],
      [0, 4],
      ['m', 'n', 'nm'],
      ['m', 'n', 'nm', 'z'],
    ],
    [
      'across two paragraphs',
      [',,cc,cc', 'cc,'],
      [0, 1],
      [1, 2],
      ['cc,c', 'c', ''],
      [',cc,c', 'c', ','],
    ],
    [
      'up to an empty paragraph',
      ['-zzzz', '', 'z'],
      [0, 0],
      [1, 0],
      ['zz', '', 'z-zz'],
      ['zz', '', 'z-zz', 'z'],
    ],
  ] as const) {
    for (const html of [false, true]) {
      test(`${name}, as ${html ? 'HTML' : 'plain text'}`, async () => {
        const bytes = document_(original);
        const item: Case = { bytes, paste: { html: '', text: '' }, at: [0, 0] };
        const local = mount({ document: bytes, author: 'Alice', modules: [reviewModule()] });
        select(local, from, to);
        expect(pasteLines(local, lines, html).ok).toBe(true);
        expect(textsOf(local, item)).toEqual([...expected]);
        const { alice, converge } = await collaborators(bytes);
        select(alice, from, to);
        expect(pasteLines(alice, lines, html).ok).toBe(true);
        converge(item, expected);
        await expectReopens(alice, item, expected);
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        converge(item, original);
      });
    }
  }

  for (const [name, edit, expected] of [
    [
      'a peer types after the joined text',
      (bob: Editor) => {
        select(bob, [1, 3], [1, 3]);
        bob.surface!.type('!');
      },
      [',cc,c', 'c', ',!'],
    ],
    [
      'a peer deletes the joined text',
      (bob: Editor) => {
        select(bob, [1, 2], [1, 3]);
        bob.surface!.deleteBackward();
      },
      [',cc,c', 'c', ''],
    ],
  ] as const) {
    test(name, async () => {
      const bytes = document_([',,cc,cc', 'cc,']);
      const item: Case = { bytes, paste: { html: '', text: '' }, at: [0, 0] };
      const { alice, bob, converge, concurrently } = await collaborators(bytes);
      concurrently(() => {
        select(alice, [0, 1], [1, 2]);
        expect(pasteLines(alice, ['cc,c', 'c', ''], false).ok).toBe(true);
        edit(bob);
      });
      converge(item, expected);
    });
  }

  // In suggesting mode the paste marks the selection deleted (w:del, CT_RunTrackChange,
  // ECMA-376 Part 1 §17.13.5.14) and keeps it in its paragraphs: the split moves deleted text
  // too. Each replica shows the local result, the deleted text included.
  const withDeleted = (editor: Editor) => {
    const texts: string[] = [];
    const textOf = (node: OoxmlNode): string => {
      if (node.kind === 'textValue') return '';
      if (node.localName === 't' || node.localName === 'delText') {
        return node.children
          .map((child) => (child.kind === 'textValue' ? child.value : ''))
          .join('');
      }
      return node.children.map(textOf).join('');
    };
    const part = editor.surface!.session.currentPackage().parts.get('/word/document.xml')!;
    walk(part.root, (node) => {
      if (node.kind === 'paragraph') texts.push(textOf(node));
    });
    return texts;
  };
  for (const [name, original, from, to, lines] of [
    [
      'suggested, across two paragraphs',
      ['Alpha one.', 'Beta two.'],
      [0, 3],
      [1, 4],
      ['ha.', 'Bet'],
    ],
    ['suggested, inside one paragraph', ['nmxn', 'z'], [0, 0], [0, 4], ['m', 'n', 'nm']],
    [
      'suggested, across three paragraphs',
      [',,cc,cc', 'cc,', 'c.'],
      [0, 1],
      [2, 1],
      ['cc,c', 'c', ''],
    ],
  ] as const) {
    for (const html of [false, true]) {
      test(`${name}, as ${html ? 'HTML' : 'plain text'}`, async () => {
        const bytes = document_(original);
        const item: Case = { bytes, paste: { html: '', text: '' }, at: [0, 0] };
        const suggest = (editor: Editor) => {
          expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
          select(editor, from, to);
          expect(pasteLines(editor, lines, html).ok).toBe(true);
        };
        const local = mount({ document: bytes, author: 'Alice', modules: [reviewModule()] });
        suggest(local);
        const { alice, bob, converge } = await collaborators(bytes);
        suggest(alice);
        converge(item, textsOf(local, item));
        expect(withDeleted(alice)).toEqual(withDeleted(local));
        expect(withDeleted(bob)).toEqual(withDeleted(local));
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        converge(item, original);
      });
    }
  }

  // The paste deletes the second paragraph and moves its end into a new paragraph that shows
  // nothing else. The undo lists the deleted paragraph again and takes the new one out.
  for (const [name, lines] of [
    ['two empty lines', ['', '']],
    ['a line, then an empty line', ['x', '']],
  ] as const) {
    for (const html of [false, true]) {
      test(`undo of a paste that joined paragraphs: ${name}, as ${html ? 'HTML' : 'plain text'}`, async () => {
        const original = ['bb', 'abba', '...ab..', 'Next.'];
        const pasted = ['bb', `abba${lines[0]}`, '..', 'Next.'];
        const bytes = document_(original);
        const item: Case = { bytes, paste: { html: '', text: '' }, at: [0, 0] };
        const { alice, bob, converge } = await collaborators(bytes);
        select(alice, [1, 4], [2, 5]);
        expect(pasteLines(alice, lines, html).ok).toBe(true);
        converge(item, pasted);
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        converge(item, original);
        expect(alice.exec({ type: 'redo' }).ok).toBe(true);
        converge(item, pasted);
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        // The other participant then edits the restored paragraph.
        select(bob, [2, 7], [2, 7]);
        bob.surface!.type('!');
        converge(item, ['bb', 'abba', '...ab..!', 'Next.']);
      });
    }
  }

  test('a paste into a paragraph the paste created, then both undone', async () => {
    const original = ['', '.', 'z'];
    const bytes = document_(original);
    const item: Case = { bytes, paste: { html: '', text: '' }, at: [0, 0] };
    const { alice, converge } = await collaborators(bytes);
    select(alice, [0, 0], [1, 0]);
    expect(pasteLines(alice, ['.', '   qq', ''], false).ok).toBe(true);
    select(alice, [1, 3], [1, 3]);
    expect(pasteLines(alice, ['qpp .', ' ', '..q .'], false).ok).toBe(true);
    converge(item, ['.', '   qpp .', ' ', '..q .qq', '.', 'z']);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converge(item, original);
  });
});

describe('a paste of a list or a table', () => {
  // The fragment's first paragraph joins the text before the caret. The text after the caret
  // goes into a paragraph of its own after a list item or a table, or into a last paragraph
  // after a table. The store records which paragraph took it.
  const document_ = zipDocument(`<w:p>${run('Alpha. Beta.')}</w:p><w:p>${run('Gamma.')}</w:p>`);
  const table = '<table><tr><td>T</td></tr></table>';
  for (const [name, html, text, offset] of [
    ['a bulleted list', '<ul><li>Al.</li><li>X</li></ul>', 'Al.\nX', 0],
    ['a numbered list', '<ol><li>Al.</li><li>X</li></ol>', 'Al.\nX', 7],
    ['a nested list', '<ul><li>Al.<ul><li>Y</li></ul></li><li>X</li></ul>', 'Al.\nY\nX', 0],
    ['a table at the end', `<p>Al.</p>${table}`, 'Al.\nT', 0],
    ['a table in the middle', `<p>Al.</p>${table}<p>X</p>`, 'Al.\nT\nX', 0],
  ] as const) {
    test(name, async () => {
      const item: Case = { bytes: document_, paste: { html, text }, at: [0, offset] };
      const expected = localResult(item);
      const { alice, converge } = await collaborators(document_);
      paste(alice, item);
      converge(item, expected);
      await expectReopens(alice, item, expected);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converge(item, ['Alpha. Beta.', 'Gamma.']);
    });
  }

  test('a peer types after the shared letter while the other pastes a list', async () => {
    const item: Case = {
      bytes: document_,
      paste: { html: '<ul><li>Al.</li><li>X</li></ul>', text: 'Al.\nX' },
      at: [0, 0],
    };
    const { alice, bob, converge, concurrently } = await collaborators(document_);
    concurrently(() => {
      paste(alice, item);
      const paragraphId = bob.surface!.session.paragraphIds()[0]!;
      bob.surface!.setSelection({
        anchor: { paragraphId, offset: 6 },
        head: { paragraphId, offset: 6 },
      });
      bob.surface!.type('!');
    });
    converge(item, ['Al.', 'X', 'Alpha.! Beta.', 'Gamma.']);
  });
});

describe('suggested pastes over text the same suggestion inserted', () => {
  // A later paste removes text an earlier one of the same author inserted, rather than marking
  // it deleted, and joins paragraphs whose mark that author inserted: the store records both.
  type Step = {
    readonly from: readonly [number, number];
    readonly to: readonly [number, number];
    readonly lines: readonly string[];
    readonly html: boolean;
  };
  const documentOf = (texts: readonly string[]) =>
    zipDocument(
      texts
        .map(
          (text) =>
            `<w:p>${text
              .split('\t')
              .map((piece) => (piece ? run(piece) : ''))
              .join(TAB)}</w:p>`
        )
        .join('')
    );
  const steps = (editor: Editor, all: readonly Step[]) => {
    expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
    for (const { from, to, lines, html } of all) {
      const ids = editor.surface!.session.paragraphIds();
      editor.surface!.setSelection({
        anchor: { paragraphId: ids[from[0]]!, offset: from[1] },
        head: { paragraphId: ids[to[0]]!, offset: to[1] },
      });
      const pasted = {
        type: 'paste' as const,
        html: html ? lines.map((line) => `<p>${line}</p>`).join('') : '',
        text: lines.join('\n'),
      };
      expect(editor.exec(pasted).ok).toBe(true);
    }
  };
  for (const [name, texts, all] of [
    [
      'a paste over inserted text',
      ['-zz', 'z', '\tzzz--z'],
      [
        { from: [1, 0], to: [1, 1], lines: ['z', 'z', 'zzzz', 'z', 'z-zz'], html: true },
        { from: [3, 0], to: [4, 1], lines: ['z-zz', 'zzzz'], html: true },
      ],
    ],
    [
      'a paste that joins paragraphs at an inserted mark',
      ['xyx,\ty', '\tyy', 'y,,yy,'],
      [
        { from: [0, 4], to: [0, 4], lines: ['yy', ',xx,', ''], html: false },
        { from: [0, 5], to: [0, 5], lines: ['xxy,y', 'yy'], html: false },
        { from: [2, 2], to: [3, 2], lines: [',y,', 'yx', 'y', 'yxy,', ',xx,,'], html: false },
      ],
    ],
  ] as const satisfies readonly (readonly [string, readonly string[], readonly Step[]])[]) {
    test(name, async () => {
      const bytes = documentOf(texts);
      const item: Case = { bytes, paste: { html: '', text: '' }, at: [0, 0] };
      const local = mount({ document: bytes, author: 'Alice', modules: [reviewModule()] });
      steps(local, all);
      const { alice, converge } = await collaborators(bytes);
      steps(alice, all);
      converge(item, textsOf(local, item));
    });
  }
});
