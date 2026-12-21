/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import {
  createDocxEditor,
  goToHeading,
  type DocxEditorInstance,
} from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

// ECMA-376 Part 1: a leading w:br (CT_Br, §17.3.3.1) moves the visible text
// of this w:p (CT_P, §17.3.1.22) to the next page. Navigation is local.
test('two editors resolve heading jumps after concurrent edits, history, and break deletion', async () => {
  const harness = createPeerHarness('leading-break-editors', { offlineEditing: true });
  const views: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
  function open(source: Peer | Uint8Array) {
    const container = document.createElement('div');
    const scroller = document.createElement('div');
    scroller.className = 'docx-editor__scroll-container';
    Object.defineProperty(scroller, 'clientHeight', { value: 600 });
    Object.defineProperty(scroller, 'scrollHeight', { value: 100_000 });
    scroller.append(container);
    document.body.append(scroller);
    if (!('room' in source)) {
      const editor = createDocxEditor({ container, document: source, fonts: [] });
      views.push({ editor, container: scroller });
      return editor;
    }
    source.detach();
    const editor = createDocxEditor({
      container,
      document: source.room.document,
      fonts: [],
      modules: [collaborationModule({ session: source.room.session })],
    });
    views.push({ editor, container: scroller });
    return editor;
  }
  const id = (editor: DocxEditorInstance) => editor.surface!.session.paragraphIds()[1]!;
  function select(editor: DocxEditorInstance, start: number, end = start) {
    const paragraphId = id(editor);
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: start },
      head: { paragraphId, offset: end },
    });
  }
  function jump(editor: DocxEditorInstance, offset: number) {
    const paragraphId = id(editor);
    expect(goToHeading(editor, paragraphId)).toBe(true);
    const point = { paragraphId, offset };
    expect(editor.surface!.state().selection).toMatchObject({ anchor: point, head: point });
    const caret = caretAt(editor.surface!.layout(), point);
    expect(caret?.pageIndex).toBe(offset ? 1 : 0);
  }
  try {
    const pair = await harness.pair(
      zipDocument(
        '<w:p><w:r><w:t>Start</w:t></w:r></w:p>' +
          '<w:p><w:r><w:br w:type="page"/><w:t>Heading</w:t></w:r></w:p>'
      )
    );
    const alice = open(pair.alice);
    const bob = open(pair.bob);
    function shared(text: string, offset: number) {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
      const left = alice.surface!.session.currentPackage();
      const right = bob.surface!.session.currentPackage();
      expect(packageFingerprint(left)).toBe(packageFingerprint(right));
      expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
      for (const editor of [alice, bob]) {
        expect(editor.surface!.session.bodyText()).toBe('Start\n' + text);
        jump(editor, offset);
      }
      for (const end of [offset, offset + 2]) {
        if (end !== offset) select(alice, offset, end);
        applyAwarenessUpdate(
          pair.bob.awareness,
          encodeAwarenessUpdate(pair.alice.awareness, [pair.alice.ydoc.clientID]),
          'test'
        );
        const remote = pair.bob.room.session.remoteSelections()[0]!;
        for (const side of ['anchor', 'head'] as const) {
          const position = { paragraphId: remote[side].nodeId, offset: remote[side].offset };
          expect(position).toEqual({
            paragraphId: id(bob),
            offset: side === 'anchor' ? offset : end,
          });
          expect(caretAt(bob.surface!.layout(), position)).toEqual(
            caretAt(alice.surface!.layout(), alice.surface!.state().selection[side])
          );
        }
      }
      jump(alice, offset);
    }
    shared('\fHeading', 1);
    pair.pause();
    expect(alice.exec({ type: 'insertText', text: 'A' }).ok).toBe(true);
    select(bob, 8);
    expect(bob.exec({ type: 'insertText', text: 'B' }).ok).toBe(true);
    pair.resume();
    shared('\fAHeadingB', 1);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    shared('\fHeadingB', 1);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    shared('\fAHeadingB', 1);
    pair.pause();
    select(alice, 0, 1);
    expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
    select(bob, 2);
    expect(bob.exec({ type: 'insertText', text: 'C' }).ok).toBe(true);
    pair.resume();
    shared('ACHeadingB', 0);
    const joined = open(await harness.join(pair.alice, 'joined'));
    expect(joined.surface!.session.bodyText()).toBe('Start\nACHeadingB');
    jump(joined, 0);
    const reopened = open(new Uint8Array(await alice.save()));
    expect(reopened.surface!.session.bodyText()).toBe('Start\nACHeadingB');
    jump(reopened, 0);
  } finally {
    for (const { editor, container } of views) {
      editor.destroy();
      container.remove();
    }
    harness.cleanup();
  }
}, 10000);
