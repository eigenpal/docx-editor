/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The Format > Hyphenation row and the Review > Language picker on two editors in one room.
// The row writes `w:autoHyphenation` (ECMA-376 Part 1, §17.15.1.10) in the settings part; the
// picker writes `w:lang/@w:val` (§17.3.2.20) on runs. One peer uses both while the other types;
// both converge on the same settings, the same runs, the same hyphenated lines, and the same
// saved XML, through undo and redo.
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import {
  createDocxEditor,
  runToolbarCommand,
  toolbarCommandState,
  type DocxEditorInstance,
} from '@docx-editor.dev/core/editor';
import { hyphenationModule } from '../../hyphenation/index.ts';
import { PACKAGE_PATTERNS } from '../../hyphenation/__tests__/package-patterns.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const SETTINGS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TEXT = 'Die Bundesverfassungsgerichtsentscheidung und die Donaudampfschifffahrt';

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error(`${what} did not converge`);
}

function document(): Uint8Array {
  return zipDocument(
    `<w:p><w:r><w:rPr><w:lang w:val="en-US"/></w:rPr><w:t xml:space="preserve">${TEXT}</w:t></w:r></w:p>` +
      '<w:sectPr><w:pgSz w:w="3600" w:h="9000"/>' +
      '<w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="400"/></w:sectPr>',
    {
      overrides:
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${SETTINGS}" Target="settings.xml"/></Relationships>`,
      extraXml: { 'word/settings.xml': `<w:settings xmlns:w="${W}"/>` },
    }
  );
}

const hyphenated = (editor: DocxEditorInstance) =>
  editor
    .surface!.layout()
    .pages.flatMap((page) =>
      page.fragments.flatMap((fragment) => (fragment.kind === 'paragraph' ? fragment.lines : []))
    )
    .some((line) =>
      line.spans
        .map((span) => span.text)
        .join('')
        .trimEnd()
        .endsWith('-')
    );

const hyphenationOn = (editor: DocxEditorInstance) =>
  toolbarCommandState(editor, 'layout.hyphenation').active;

async function saved(editor: DocxEditorInstance) {
  const files = unzipSync(new Uint8Array(await editor.save()));
  return {
    document: strFromU8(files['word/document.xml']!),
    settings: strFromU8(files['word/settings.xml']!),
  };
}

test('one peer toggles hyphenation and sets a language; the other converges', async () => {
  const harness = createPeerHarness('hyphenation-language-controls');
  const views: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
  const mount = (peer: Peer) => {
    peer.detach();
    const container = globalThis.document.createElement('div');
    globalThis.document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      fonts: [],
      modules: [
        hyphenationModule({ patterns: PACKAGE_PATTERNS }),
        collaborationModule({ session: peer.room.session }),
      ],
    });
    views.push({ editor, container });
    return editor;
  };
  try {
    const pair = await harness.pair(document());
    const left = mount(pair.alice);
    const right = mount(pair.bob);
    await until(() => views.every((view) => !!view.editor.surface), 'the mount');
    const id = harness.paragraphIdAt(pair.alice, 0);
    const select = (editor: DocxEditorInstance, start: number, end = start) =>
      editor.exec({
        type: 'setSelection',
        range: {
          anchor: { paragraphId: id, offset: start },
          head: { paragraphId: id, offset: end },
        },
      });
    const flush = () => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
    };
    const converged = async (expected: { on: boolean; text: string; what: string }) => {
      flush();
      await until(
        () =>
          views.every(
            (view) =>
              hyphenationOn(view.editor) === expected.on &&
              view.editor.surface!.session.bodyText() === expected.text
          ),
        expected.what
      );
      const [a, b] = [await saved(left), await saved(right)];
      expect(a).toEqual(b);
      return a;
    };

    // English text keeps its words whole with hyphenation on or off.
    expect(toolbarCommandState(left, 'layout.hyphenation').enabled).toBe(true);
    expect(runToolbarCommand(left, 'layout.hyphenation').ok).toBe(true);
    let xml = await converged({ on: true, text: TEXT, what: 'hyphenation on' });
    expect(xml.settings).toContain('<w:autoHyphenation/>');

    // The language of the whole paragraph becomes German, so both peers hyphenate it.
    select(left, 0, TEXT.length);
    expect(runToolbarCommand(left, 'review.language', 'de-DE').ok).toBe(true);
    flush();
    await until(() => views.every((view) => hyphenated(view.editor)), 'the German lines');
    xml = await converged({ on: true, text: TEXT, what: 'the language' });
    expect(xml.document).toContain('<w:lang w:val="de-DE"/>');
    select(right, 4, 10);
    expect(toolbarCommandState(right, 'review.language').value).toBe('de-DE');

    // Undo and redo of the language on the peer that set it.
    expect(left.exec({ type: 'undo' }).ok).toBe(true);
    flush();
    await until(() => views.every((view) => !hyphenated(view.editor)), 'the undone language');
    xml = await converged({ on: true, text: TEXT, what: 'the undone language' });
    expect(xml.document).not.toContain('de-DE');
    expect(left.exec({ type: 'redo' }).ok).toBe(true);
    flush();
    await until(() => views.every((view) => hyphenated(view.editor)), 'the redone language');

    // Concurrent: one peer turns hyphenation off while the other types at the end.
    pair.pause();
    expect(runToolbarCommand(left, 'layout.hyphenation').ok).toBe(true);
    select(right, TEXT.length);
    expect(right.exec({ type: 'insertText', text: ' Ende' }).ok).toBe(true);
    pair.resume();
    const typed = `${TEXT} Ende`;
    xml = await converged({ on: false, text: typed, what: 'the concurrent edit' });
    expect(xml.settings).not.toContain('autoHyphenation');
    await until(() => views.every((view) => !hyphenated(view.editor)), 'the whole words');

    // Undo and redo of the setting on the peer that changed it.
    expect(left.exec({ type: 'undo' }).ok).toBe(true);
    await converged({ on: true, text: typed, what: 'the undone setting' });
    expect(left.exec({ type: 'redo' }).ok).toBe(true);
    await converged({ on: false, text: typed, what: 'the redone setting' });

    // The saved document opens with the setting and the language.
    const container = globalThis.document.createElement('div');
    globalThis.document.body.append(container);
    expect(left.exec({ type: 'undo' }).ok).toBe(true);
    await converged({ on: true, text: typed, what: 'the setting before save' });
    const cold = createDocxEditor({
      container,
      document: new Uint8Array(await left.save()),
      fonts: [],
    });
    try {
      expect(hyphenationOn(cold)).toBe(true);
      await until(() => !!cold.surface && hyphenated(cold), 'the reopened lines');
    } finally {
      cold.destroy();
      container.remove();
    }
  } finally {
    for (const view of views) {
      view.editor.destroy();
      view.container.remove();
    }
    harness.cleanup();
  }
}, 20000);
