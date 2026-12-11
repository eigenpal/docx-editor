/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A new note in a collaboration session, in a document with no note styles (issue #2230).
//
// The editor adds the note reference and note text styles to the existing styles part as
// document setup, outside shared undo. The other participant must receive the styles with
// the note. Undo must take back the note and leave the styles. Notes that two participants
// add while apart must converge with one copy of each style. A conversion adds the target
// kind's styles the same way. A session never creates the styles part: two participants who
// each created it would leave the main document with two styles relationships (ECMA-376
// §11.3.12 allows one). A solo editor creates it instead.

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { reviewModule } from '../../review/review-module.ts';
import type { OoxmlNode, OoxmlPackage } from '@docx-editor.dev/core/store';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { walk, zipDocument, R, REL, W } from './document-peer-support.ts';

let registeredDom = false;
beforeAll(() => {
  if (typeof document !== 'undefined') return;
  GlobalRegistrator.register();
  registeredDom = true;
});
afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});

const BODY =
  '<w:p><w:r><w:t xml:space="preserve">Alpha beta gamma delta</w:t></w:r></w:p><w:sectPr/>';
/** A document with no styles part. */
const BARE_SOURCE = zipDocument(BODY);
/** A styles part without note styles: the usual case. */
const STYLED_SOURCE = zipDocument(BODY, {
  overrides:
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>',
  documentRels:
    `<Relationships xmlns="${REL}">` +
    `<Relationship Id="rIdS" Type="${R}/styles" Target="styles.xml"/></Relationships>`,
  extraXml: {
    'word/styles.xml':
      `<w:styles xmlns:w="${W}">` +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
      '</w:styles>',
  },
});

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** The style ids of the styles part, in document order. */
function styleIds(pkg: OoxmlPackage): string[] {
  const ids: string[] = [];
  for (const part of pkg.parts.values()) {
    if (part.root.localName !== 'styles') continue;
    walk(part.root, (node: OoxmlNode) => {
      if (node.kind === 'textValue' || node.localName !== 'style') return;
      ids.push(node.attributes.find((a) => a.localName === 'styleId')?.value ?? '');
    });
  }
  return ids;
}

/** `w:rStyle` values in the main document part. */
function bodyRunStyles(pkg: OoxmlPackage): string[] {
  const values: string[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node: OoxmlNode) => {
    if (node.kind === 'textValue' || node.localName !== 'rStyle') return;
    values.push(node.attributes.find((a) => a.localName === 'val')?.value ?? '');
  });
  return values;
}

function hasStylesPart(pkg: OoxmlPackage): boolean {
  for (const part of pkg.parts.values()) if (part.root.localName === 'styles') return true;
  return false;
}

let room = 0;
async function mountEditor(
  ydoc: Y.Doc,
  name: string,
  documentId: string,
  source: Uint8Array | null
) {
  const { createDocxEditor } = await import('@docx-editor.dev/core/editor');
  const session = await createDocumentCollaboration({
    ydoc,
    awareness: new Awareness(ydoc),
    documentId,
    identity: { actorId: name, name },
    bootstrap: source ? { kind: 'create', document: source } : { kind: 'join', timeoutMs: 5_000 },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: session.document,
    author: name,
    modules: [collaborationModule({ session: session.session }), reviewModule()],
  });
  cleanups.push(() => {
    editor.destroy();
    container.remove();
    session.destroy();
    ydoc.destroy();
  });
  return editor;
}

/** Two editors over `source`, connected through a relay that can hold updates back. */
async function pair(source: Uint8Array) {
  const documentId = `note-styles-${(room += 1)}`;
  const leftDoc = new Y.Doc();
  const left = await mountEditor(leftDoc, 'left', documentId, source);
  const rightDoc = new Y.Doc();
  Y.applyUpdate(rightDoc, Y.encodeStateAsUpdate(leftDoc), 'relay');
  const right = await mountEditor(rightDoc, 'right', documentId, null);
  const held: [Y.Doc, Uint8Array][] = [];
  let online = true;
  const forward = (target: Y.Doc) => (update: Uint8Array, origin: unknown) => {
    if (origin === 'relay') return;
    if (online) Y.applyUpdate(target, update, 'relay');
    else held.push([target, update]);
  };
  leftDoc.on('update', forward(rightDoc));
  rightDoc.on('update', forward(leftDoc));
  const settle = async () => {
    for (let round = 0; round < 5; round += 1) await new Promise((r) => setTimeout(r, 0));
  };
  return {
    left,
    right,
    settle,
    offline() {
      online = false;
    },
    async reconnect() {
      online = true;
      for (const [target, update] of held.splice(0)) Y.applyUpdate(target, update, 'relay');
      await settle();
    },
  };
}

function insertNoteWith(editor: DocxEditorInstance, offset: number, noteKind = 'footnote') {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
  expect(editor.exec({ type: 'insertNote', noteKind } as never).ok).toBe(true);
  // Leave the note, so the next command addresses the body.
  editor.surface!.exitNote?.();
}

const packageOf = (editor: DocxEditorInstance) => editor.surface!.session.currentPackage();
const NOTE_STYLES = ['Normal', 'FootnoteReference', 'FootnoteText'];

describe('a new note adds the note styles for every participant', () => {
  test('the other participant receives the styles, and undo keeps them', async () => {
    const ctx = await pair(STYLED_SOURCE);
    insertNoteWith(ctx.left, 5);
    await ctx.settle();
    for (const editor of [ctx.left, ctx.right]) {
      expect(styleIds(packageOf(editor))).toEqual(NOTE_STYLES);
      expect(bodyRunStyles(packageOf(editor))).toEqual(['FootnoteReference']);
    }

    while (ctx.left.exec({ type: 'undo' }).ok) await ctx.settle();
    for (const editor of [ctx.left, ctx.right]) {
      expect(bodyRunStyles(packageOf(editor))).toEqual([]);
      // The styles are document setup, outside undo.
      expect(styleIds(packageOf(editor))).toEqual(NOTE_STYLES);
    }

    while (ctx.left.exec({ type: 'redo' }).ok) await ctx.settle();
    for (const editor of [ctx.left, ctx.right]) {
      expect(bodyRunStyles(packageOf(editor))).toEqual(['FootnoteReference']);
      expect(styleIds(packageOf(editor))).toEqual(NOTE_STYLES);
    }
  });

  test('undo of the first note keeps the styles a later note uses', async () => {
    const ctx = await pair(STYLED_SOURCE);
    insertNoteWith(ctx.left, 5);
    await ctx.settle();
    insertNoteWith(ctx.right, 12);
    await ctx.settle();
    while (ctx.left.exec({ type: 'undo' }).ok) await ctx.settle();
    for (const editor of [ctx.left, ctx.right]) {
      expect(bodyRunStyles(packageOf(editor))).toEqual(['FootnoteReference']);
      expect(styleIds(packageOf(editor))).toEqual(NOTE_STYLES);
    }
  });

  test('first notes made while apart converge with one copy of each style', async () => {
    const ctx = await pair(STYLED_SOURCE);
    ctx.offline();
    insertNoteWith(ctx.left, 5);
    insertNoteWith(ctx.right, 16);
    await ctx.reconnect();
    for (const editor of [ctx.left, ctx.right]) {
      expect(styleIds(packageOf(editor))).toEqual(NOTE_STYLES);
      expect(bodyRunStyles(packageOf(editor))).toEqual(['FootnoteReference', 'FootnoteReference']);
    }
  });

  test('a conversion adds the target kind styles for every participant', async () => {
    const ctx = await pair(STYLED_SOURCE);
    insertNoteWith(ctx.left, 5);
    await ctx.settle();
    expect(ctx.left.exec({ type: 'convertAllNotes', fromKind: 'footnote' } as never).ok).toBe(true);
    await ctx.settle();
    for (const editor of [ctx.left, ctx.right]) {
      expect(styleIds(packageOf(editor))).toEqual([
        ...NOTE_STYLES,
        'EndnoteReference',
        'EndnoteText',
      ]);
      expect(bodyRunStyles(packageOf(editor))).toEqual(['EndnoteReference']);
    }

    // Undo of the conversion restores the footnote and keeps every style.
    expect(ctx.left.exec({ type: 'undo' }).ok).toBe(true);
    await ctx.settle();
    for (const editor of [ctx.left, ctx.right]) {
      expect(bodyRunStyles(packageOf(editor))).toEqual(['FootnoteReference']);
      expect(styleIds(packageOf(editor))).toEqual([
        ...NOTE_STYLES,
        'EndnoteReference',
        'EndnoteText',
      ]);
    }
  });

  test('a document without a styles part gets no styles part', async () => {
    const ctx = await pair(BARE_SOURCE);
    insertNoteWith(ctx.left, 5);
    await ctx.settle();
    for (const editor of [ctx.left, ctx.right]) {
      expect(hasStylesPart(packageOf(editor))).toBe(false);
      expect(bodyRunStyles(packageOf(editor))).toEqual(['FootnoteReference']);
    }

    while (ctx.left.exec({ type: 'undo' }).ok) await ctx.settle();
    for (const editor of [ctx.left, ctx.right]) {
      expect(hasStylesPart(packageOf(editor))).toBe(false);
      expect(bodyRunStyles(packageOf(editor))).toEqual([]);
    }
  });
});

// A new note is its reference mark (`w:footnoteRef`, ECMA-376 Part 1, 17.11.13) and one space,
// and the caret goes after the space. U+FFFC stands for the mark in story text.
/** How many note reference marks the footnotes part holds: one for each normal note. */
function noteMarks(pkg: OoxmlPackage): number {
  let count = 0;
  for (const part of pkg.parts.values()) {
    if (part.root.localName !== 'footnotes') continue;
    walk(part.root, (node: OoxmlNode) => {
      if (node.kind !== 'textValue' && node.localName === 'footnoteRef') count += 1;
    });
  }
  return count;
}

describe('a new note starts with a space for every participant', () => {
  const lastNoteText = (editor: DocxEditorInstance) =>
    editor
      .surface!.session.storyText({ kind: 'notesPart', noteKind: 'footnote' })
      ?.split('\n')
      .at(-1);

  test('typed note text and a concurrent body edit converge, undo, and save', async () => {
    const ctx = await pair(STYLED_SOURCE);
    const paragraphId = ctx.left.surface!.session.paragraphIds()[0]!;
    ctx.left.surface!.setSelection({
      anchor: { paragraphId, offset: 5 },
      head: { paragraphId, offset: 5 },
    });
    expect(ctx.left.exec({ type: 'insertNote', noteKind: 'footnote' } as never).ok).toBe(true);
    await ctx.settle();
    expect(lastNoteText(ctx.right)).toBe('\uFFFC ');
    expect(noteMarks(packageOf(ctx.right))).toBe(1);

    ctx.offline();
    ctx.left.surface!.type('hello');
    const rightBody = ctx.right.surface!.session.paragraphIds()[0]!;
    ctx.right.surface!.setSelection({
      anchor: { paragraphId: rightBody, offset: 0 },
      head: { paragraphId: rightBody, offset: 0 },
    });
    ctx.right.surface!.type('X');
    await ctx.reconnect();
    for (const editor of [ctx.left, ctx.right]) {
      expect(lastNoteText(editor)).toBe('\uFFFC hello');
      expect(editor.surface!.session.storyText({ kind: 'body' })).toStartWith('XAlpha');
    }

    const { createDocxEditor } = await import('@docx-editor.dev/core/editor');
    const container = document.createElement('div');
    document.body.append(container);
    const reopened = createDocxEditor({
      container,
      document: new Uint8Array(await ctx.right.save()),
    });
    cleanups.push(() => {
      reopened.destroy();
      container.remove();
    });
    for (let attempt = 0; attempt < 50 && !reopened.surface; attempt += 1)
      await new Promise((resolve) => setTimeout(resolve, 10));
    expect(reopened.surface).toBeDefined();
    expect(lastNoteText(reopened)).toBe('\uFFFC hello');

    // Undo takes back the typed text, then the note with its space.
    while (ctx.left.exec({ type: 'undo' }).ok) await ctx.settle();
    for (const editor of [ctx.left, ctx.right]) {
      expect(bodyRunStyles(packageOf(editor))).toEqual([]);
      expect(noteMarks(packageOf(editor))).toBe(0);
      expect(editor.surface!.session.storyText({ kind: 'body' })).toStartWith('XAlpha');
    }
    while (ctx.left.exec({ type: 'redo' }).ok) await ctx.settle();
    for (const editor of [ctx.left, ctx.right]) {
      expect(lastNoteText(editor)).toBe('\uFFFC hello');
    }
  });
});
