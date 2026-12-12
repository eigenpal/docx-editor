/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Insert › Table of Contents inside a paragraph splits it and puts the table of contents
// between the halves. The split and the table of contents are one edit, so peers converge
// on one shape.
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const STYLE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';
const STYLES =
  `<w:styles xmlns:w="${W}">` +
  '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/>' +
  '<w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>' +
  '</w:styles>';
const h1 = (text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const h2 = (text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

function bytes(body: string): Uint8Array {
  return zipDocument(body, {
    overrides:
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${STYLE_REL}" Target="styles.xml"/></Relationships>`,
    extraXml: { 'word/styles.xml': STYLES },
  });
}

async function xml(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

async function styles(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/styles.xml']!);
}

async function converge(left: DocxEditorInstance, right: DocxEditorInstance): Promise<string> {
  for (let attempt = 0; attempt < 200 && (await xml(left)) !== (await xml(right)); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const saved = await xml(left);
  expect(await xml(right)).toBe(saved);
  return saved;
}

/** Text of each top-level block in order, with `[toc]` for the table of contents. */
function shape(saved: string): string[] {
  const inner = saved.slice(saved.indexOf('<w:body>') + 8, saved.lastIndexOf('</w:body>'));
  const out: string[] = [];
  const pattern = /<w:sdt>[\s\S]*?<\/w:sdt>|<w:p\b[^>]*\/>|<w:p\b[\s\S]*?<\/w:p>/g;
  for (const match of inner.matchAll(pattern)) {
    if (match[0].startsWith('<w:sdt')) out.push('[toc]');
    else
      out.push([...match[0].matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join(''));
  }
  return out;
}

/** The text of each row of the table of contents. */
function rows(saved: string): string[] {
  const content = saved.slice(saved.indexOf('<w:sdtContent>'), saved.indexOf('</w:sdtContent>'));
  return [...content.matchAll(/<w:hyperlink [^>]*>([\s\S]*?)<\/w:hyperlink>/g)].map(
    (match) => [...match[1]!.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)][0]?.[1] ?? ''
  );
}

async function scenario(
  room: string,
  body: string,
  at: { readonly index: number; readonly offset: number },
  concurrent: (right: DocxEditorInstance, paragraphId: string) => void,
  edit: (left: DocxEditorInstance) => unknown = (left) => left.exec({ type: 'insertToc' })
): Promise<{ left: DocxEditorInstance; right: DocxEditorInstance; cleanup: () => void }> {
  const harness = createPeerHarness(room);
  const editors: DocxEditorInstance[] = [];
  const pair = await harness.pair(bytes(body));
  const [left, right] = [pair.alice, pair.bob].map((peer, index) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      author: index === 0 ? 'Alice' : 'Bob',
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [DocxEditorInstance, DocxEditorInstance];
  for (let attempt = 0; attempt < 200 && !(left.surface && right.surface); attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const id = harness.paragraphIdAt(pair.alice, at.index);
  left.surface!.setSelection({
    anchor: { paragraphId: id, offset: at.offset },
    head: { paragraphId: id, offset: at.offset },
  });
  pair.pause();
  expect(edit(left)).toMatchObject({ ok: true });
  concurrent(right, id);
  pair.alice.room.session.flushPendingJournals();
  pair.bob.room.session.flushPendingJournals();
  pair.resume();
  return {
    left,
    right,
    cleanup: () => {
      for (const editor of editors) editor.destroy();
      harness.cleanup();
    },
  };
}

test('a TOC inserted inside a paragraph converges beside a concurrent edit at its end', async () => {
  const run = await scenario(
    'insert-toc-split-typing',
    h1('Alpha') + p('Hello world') + p('After'),
    { index: 1, offset: 5 },
    (right, id) => {
      right.surface!.setSelection({
        anchor: { paragraphId: id, offset: 11 },
        head: { paragraphId: id, offset: 11 },
      });
      expect(right.exec({ type: 'insertText', text: '!' })).toMatchObject({ ok: true });
    }
  );
  try {
    const saved = await converge(run.left, run.right);
    expect(shape(saved)).toEqual(['Alpha', 'Hello', '[toc]', ' world!', 'After']);
    // The row style the TOC names reaches both peers once (#2353).
    const leftStyles = await styles(run.left);
    expect(leftStyles.match(/w:styleId="TOC1"/g)).toHaveLength(1);
    expect(await styles(run.right)).toBe(leftStyles);
    // Undo on the inserting peer removes the TOC and rejoins the halves on both peers.
    expect(run.left.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(shape(await converge(run.left, run.right))).toEqual(['Alpha', 'Hello world!', 'After']);
    // The style is document setup, outside shared undo, so content added since keeps it.
    expect(await styles(run.right)).toBe(leftStyles);
    expect(run.left.exec({ type: 'redo' })).toMatchObject({ ok: true });
    expect(shape(await converge(run.left, run.right))).toEqual([
      'Alpha',
      'Hello',
      '[toc]',
      ' world!',
      'After',
    ]);
  } finally {
    run.cleanup();
  }
}, 15000);

test('a TOC inserted inside a paragraph converges while a peer deletes the split text', async () => {
  const run = await scenario(
    'insert-toc-split-delete',
    h1('Alpha') + p('Hello world') + p('After'),
    { index: 1, offset: 5 },
    (right, id) => {
      right.surface!.setSelection({
        anchor: { paragraphId: id, offset: 2 },
        head: { paragraphId: id, offset: 8 },
      });
      expect(right.exec({ type: 'deleteText' })).toMatchObject({ ok: true });
    }
  );
  try {
    const saved = await converge(run.left, run.right);
    const blocks = shape(saved);
    // The TOC survives between the two remaining halves of the paragraph.
    expect(blocks).toEqual(['Alpha', 'He', '[toc]', 'rld', 'After']);
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: new Uint8Array(await run.left.save()),
    });
    try {
      expect(shape(await xml(reopened))).toEqual(blocks);
    } finally {
      reopened.destroy();
    }
  } finally {
    run.cleanup();
  }
}, 15000);

test('a TOC inserted inside a heading lists both halves on both peers', async () => {
  const run = await scenario(
    'insert-toc-split-heading',
    h1('Alpha') + h1('Beta') + p('After'),
    { index: 1, offset: 2 },
    (right) => {
      const after = right.surface!.session.paragraphIds()[2]!;
      right.surface!.setSelection({
        anchor: { paragraphId: after, offset: 5 },
        head: { paragraphId: after, offset: 5 },
      });
      expect(right.exec({ type: 'insertText', text: '.' })).toMatchObject({ ok: true });
    }
  );
  try {
    const saved = await converge(run.left, run.right);
    expect(shape(saved)).toEqual(['Alpha', 'Be', '[toc]', 'ta', 'After.']);
    expect(rows(saved)).toEqual(['Alpha', 'Be', 'ta']);
    // One undo takes back the split, the TOC, and its rows on both peers.
    expect(run.left.exec({ type: 'undo' })).toMatchObject({ ok: true });
    const undone = await converge(run.left, run.right);
    expect(shape(undone)).toEqual(['Alpha', 'Beta', 'After.']);
    expect(undone).not.toContain('w:bookmarkStart');
  } finally {
    run.cleanup();
  }
}, 15000);

test('TOC rows take their level indent from the TOC styles on both peers', async () => {
  const run = await scenario(
    'insert-toc-row-indent',
    p('Contents') + h1('Alpha') + h2('Beta') + p('After'),
    { index: 0, offset: 8 },
    (right) => {
      const after = right.surface!.session.paragraphIds()[3]!;
      right.surface!.setSelection({
        anchor: { paragraphId: after, offset: 5 },
        head: { paragraphId: after, offset: 5 },
      });
      expect(right.exec({ type: 'insertText', text: '.' })).toMatchObject({ ok: true });
    }
  );
  try {
    const noDirectIndent = (saved: string) => {
      const content = saved.slice(
        saved.indexOf('<w:sdtContent>'),
        saved.indexOf('</w:sdtContent>')
      );
      expect(content).toContain('<w:pStyle w:val="TOC2"/>');
      // Direct formatting would override the TOC2 style indent (ECMA-376 Part 1 §17.7.2).
      expect(content).not.toContain('<w:ind');
    };
    const saved = await converge(run.left, run.right);
    expect(rows(saved)).toEqual(['Alpha', 'Beta']);
    noDirectIndent(saved);
    expect(await styles(run.right)).toMatch(/w:styleId="TOC2"[\s\S]*?<w:ind w:left="/);
    // A rebuild on the other peer writes the same rows, with no direct indent either.
    expect(run.right.exec({ type: 'refreshToc', mode: 'entire' })).toMatchObject({ ok: true });
    noDirectIndent(await converge(run.left, run.right));
  } finally {
    run.cleanup();
  }
}, 15000);

test('a refresh drops the direct properties of cached rows on both peers', async () => {
  const BEGIN =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \\o "1-2" \\h </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>';
  const cachedToc =
    '<w:sdt><w:sdtPr><w:alias w:val="Contents"/></w:sdtPr><w:sdtContent>' +
    '<w:p><w:pPr><w:pStyle w:val="TOC1"/><w:spacing w:before="77"/><w:jc w:val="center"/></w:pPr>' +
    `${BEGIN}<w:r><w:t>Old one</w:t></w:r></w:p>` +
    '<w:p><w:pPr><w:pStyle w:val="TOC2"/><w:keepNext/><w:ind w:left="240"/></w:pPr>' +
    '<w:r><w:t>Old two</w:t></w:r></w:p>' +
    '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:sdtContent></w:sdt>';
  const run = await scenario(
    'refresh-toc-row-properties',
    cachedToc + h1('Alpha') + h2('Beta') + p('After'),
    { index: 0, offset: 0 },
    (right) => {
      // Bob types in a heading while Alice rebuilds the rows.
      const beta = right.findMatches('Beta')[0]!.blockId;
      right.surface!.setSelection({
        anchor: { paragraphId: beta, offset: 4 },
        head: { paragraphId: beta, offset: 4 },
      });
      expect(right.exec({ type: 'insertText', text: '!' })).toMatchObject({ ok: true });
    },
    (left) => left.exec({ type: 'refreshToc', mode: 'entire' })
  );
  try {
    const saved = await converge(run.left, run.right);
    const content = saved.slice(saved.indexOf('<w:sdtContent>'), saved.indexOf('</w:sdtContent>'));
    expect(rows(saved)).toEqual(['Alpha', 'Beta']);
    // Direct formatting would override the TOC1 and TOC2 styles (ECMA-376 Part 1 §17.7.2).
    expect([...content.matchAll(/<w:pPr>[\s\S]*?<\/w:pPr>/g)].map((match) => match[0])).toEqual([
      '<w:pPr><w:pStyle w:val="TOC1"/></w:pPr>',
      '<w:pPr><w:pStyle w:val="TOC2"/></w:pPr>',
    ]);
    // Undo on the refreshing peer restores the cached rows on both peers.
    expect(run.left.exec({ type: 'undo' })).toMatchObject({ ok: true });
    const undone = await converge(run.left, run.right);
    expect(undone).toContain('<w:jc w:val="center"/>');
    expect(undone).toContain('<w:ind w:left="240"/>');
    expect(undone).toContain('Beta!');
  } finally {
    run.cleanup();
  }
}, 15000);

test('a TOC a peer inserted makes Insert refuse a second one, and the Insert menu refreshes it', async () => {
  const run = await scenario(
    'insert-toc-then-refresh',
    h1('Alpha') + p('Body') + p('After'),
    { index: 1, offset: 0 },
    () => {}
  );
  try {
    await converge(run.left, run.right);
    // The right peer sees the TOC the left peer inserted, so a second insert is refused.
    expect(run.right.can({ type: 'insertToc' })).toEqual({
      ok: false,
      code: 'unsupported',
      reason: 'the document already has a table of contents; refresh it instead',
    });
    // A heading the right peer adds reaches the TOC through a refresh from the right peer.
    const after = run.right.surface!.session.paragraphIds().at(-1)!;
    run.right.surface!.setSelection({
      anchor: { paragraphId: after, offset: 5 },
      head: { paragraphId: after, offset: 5 },
    });
    expect(run.right.exec({ type: 'splitParagraph' }).ok).toBe(true);
    expect(run.right.exec({ type: 'insertText', text: 'Beta' }).ok).toBe(true);
    expect(run.right.exec({ type: 'setParagraphStyle', styleId: 'Heading1' }).ok).toBe(true);
    expect(run.right.exec({ type: 'refreshToc', mode: 'entire' }).ok).toBe(true);
    const saved = await converge(run.left, run.right);
    expect(rows(saved)).toEqual(['Alpha', 'Beta']);
  } finally {
    run.cleanup();
  }
});

test('two peers inserting a TOC at once both keep theirs, and the peers converge', async () => {
  const run = await scenario(
    'insert-toc-concurrent',
    h1('Alpha') + p('Body') + p('After'),
    { index: 1, offset: 0 },
    (right) => {
      const after = right.surface!.session.paragraphIds().at(-1)!;
      right.surface!.setSelection({
        anchor: { paragraphId: after, offset: 0 },
        head: { paragraphId: after, offset: 0 },
      });
      expect(right.exec({ type: 'insertToc' })).toMatchObject({ ok: true });
    }
  );
  try {
    // The refusal reads local state, so concurrent inserts are not lost: both land.
    const saved = await converge(run.left, run.right);
    expect(shape(saved).filter((block) => block === '[toc]')).toHaveLength(2);
  } finally {
    run.cleanup();
  }
});
