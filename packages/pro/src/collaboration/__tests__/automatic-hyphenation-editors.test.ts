/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Automatic hyphenation (`w:autoHyphenation`, ECMA-376 Part 1, §17.15.1.10) is layout only: the
// hyphen at a line end is not shared text. Each peer installs `hyphenationModule()` with the same patterns. Two peers edit inside a hyphenated word, undo, redo,
// and delete while the other types. Both keep the same text, the same lines with the same
// hyphens, a remote caret at the break, and a save that opens to the same lines.
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { hyphenationModule } from '../../hyphenation/index.ts';
import { PACKAGE_PATTERNS } from '../../hyphenation/__tests__/package-patterns.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const SETTINGS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TEXT = 'Die Bundesverfassungsgerichtsentscheidung und die Donaudampfschifffahrt';

async function until(check: () => boolean) {
  for (let i = 0; i < 300; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('The shared text and the hyphenated lines did not converge');
}

/** `TEXT` in one run, or in runs that change color or underline at the offsets `seams`. */
function document(seams: readonly number[] = []): Uint8Array {
  // `w:color` (§17.3.2.6, `CT_Color`) and `w:u` (§17.3.2.40, `CT_Underline`) change only paint.
  const paint = ['', '<w:color w:val="C00000"/>', '<w:u w:val="single"/>'];
  const runs = [0, ...seams].map(
    (start, index) =>
      `<w:r><w:rPr>${paint[index % 3]}<w:lang w:val="de-DE"/></w:rPr>` +
      `<w:t xml:space="preserve">${TEXT.slice(start, seams[index])}</w:t></w:r>`
  );
  return zipDocument(
    `<w:p>${runs.join('')}</w:p>` +
      '<w:sectPr><w:pgSz w:w="3600" w:h="9000"/>' +
      '<w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="400"/></w:sectPr>',
    {
      overrides:
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${SETTINGS}" Target="settings.xml"/></Relationships>`,
      extraXml: {
        'word/settings.xml': `<w:settings xmlns:w="${W}"><w:autoHyphenation/></w:settings>`,
      },
    }
  );
}

const lines = (editor: DocxEditorInstance) =>
  editor
    .surface!.layout()
    .pages.flatMap((page) =>
      page.fragments.flatMap((fragment) => (fragment.kind === 'paragraph' ? fragment.lines : []))
    )
    .map((line) => ({
      text: line.spans.map((span) => span.text).join(''),
      start: line.range.start,
      end: line.range.end,
    }));
const hyphenated = (editor: DocxEditorInstance) =>
  lines(editor).some((line) => line.text.trimEnd().endsWith('-'));

/** The lines of `TEXT` in one run, which a word with several paints must keep. */
let plainLines: ReturnType<typeof lines> | undefined;

test.each([
  ['hyphenated text', []],
  ['a hyphenated word that changes color and underline', [9, 14, 20, 30]],
])(
  'two peers edit %s and keep the same lines, carets, and saved text',
  async (_name, seams) => {
    const harness = createPeerHarness('automatic-hyphenation');
    const views: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
    const mount = (peer: Peer) => {
      peer.detach();
      const container = globalThis.document.createElement('div');
      globalThis.document.body.append(container);
      const editor = createDocxEditor({
        container,
        document: peer.room.document,
        modules: [
          hyphenationModule({ patterns: PACKAGE_PATTERNS }),
          collaborationModule({ session: peer.room.session }),
        ],
      });
      views.push({ editor, container });
      return editor;
    };
    try {
      const pair = await harness.pair(document(seams));
      const left = mount(pair.alice);
      const right = mount(pair.bob);
      // The patterns load on first use, and both editors then lay out again.
      await until(() => views.every((view) => !!view.editor.surface && hyphenated(view.editor)));
      const id = harness.paragraphIdAt(pair.alice, 0);
      const select = (editor: DocxEditorInstance, start: number, end = start) =>
        editor.exec({
          type: 'setSelection',
          range: {
            anchor: { paragraphId: id, offset: start },
            head: { paragraphId: id, offset: end },
          },
        });
      const shared = async (expected: string) => {
        pair.alice.room.session.flushPendingJournals();
        pair.bob.room.session.flushPendingJournals();
        await until(() =>
          views.every((view) => view.editor.surface!.session.bodyText() === expected)
        );
        expect(lines(left)).toEqual(lines(right));
        expect(hyphenated(left)).toBe(true);
        // The hyphens are not text: the model characters of the lines join to the shared text.
        const model = lines(left)
          .map((line) => expected.slice(line.start, line.end))
          .join('');
        expect(model).toBe(expected);
        const saved = async (editor: DocxEditorInstance) =>
          strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
        const leftXml = await saved(left);
        expect(leftXml).toBe(await saved(right));
        const savedText = [...leftXml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)]
          .map((match) => match[1])
          .join('');
        expect(savedText).toBe(expected);
      };
      await shared(TEXT);
      plainLines ??= lines(left);
      expect(lines(left)).toEqual(plainLines);
      const breakAt = lines(left)[0]!.end;

      // An underline that starts and ends inside the word moves no line for either peer.
      for (const command of [
        { type: 'toggleMark', mark: 'underline' },
        { type: 'undo' },
      ] as const) {
        select(left, breakAt - 2, breakAt + 3);
        expect(left.exec(command).ok).toBe(true);
        await shared(TEXT);
        expect(lines(right)).toEqual(plainLines);
      }

      // Concurrent typing inside the first hyphenated word and at the end.
      pair.pause();
      select(left, breakAt - 1);
      select(right, TEXT.length);
      expect(left.exec({ type: 'insertText', text: 'x' }).ok).toBe(true);
      expect(right.exec({ type: 'insertText', text: ' Ende' }).ok).toBe(true);
      pair.resume();
      const typed = `${TEXT.slice(0, breakAt - 1)}x${TEXT.slice(breakAt - 1)} Ende`;
      await shared(typed);
      expect(left.exec({ type: 'undo' }).ok).toBe(true);
      await shared(`${TEXT} Ende`);
      expect(left.exec({ type: 'redo' }).ok).toBe(true);
      await shared(typed);

      // One peer deletes the word around the break while the other types after it.
      pair.pause();
      select(left, 4, 30);
      select(right, typed.length);
      expect(left.exec({ type: 'deleteText' }).ok).toBe(true);
      expect(right.exec({ type: 'insertText', text: 'e' }).ok).toBe(true);
      pair.resume();
      const edited = `${typed.slice(0, 4)}${typed.slice(30)}e`;
      await shared(edited);

      // A remote caret at a hyphenation break is placed.
      const at = lines(left)[0]!.end;
      select(right, at);
      applyAwarenessUpdate(
        pair.alice.awareness,
        encodeAwarenessUpdate(pair.bob.awareness, [pair.bob.awareness.clientID]),
        'test-provider'
      );
      const caret = views[0]!.container.querySelector<HTMLElement>('.docx-remote-caret');
      expect(caret).not.toBeNull();
      expect(Number.isFinite(parseFloat(caret!.style.left))).toBe(true);

      // The saved document opens to the same lines.
      const container = globalThis.document.createElement('div');
      globalThis.document.body.append(container);
      const cold = createDocxEditor({ container, document: new Uint8Array(await left.save()) });
      try {
        await until(() => !!cold.surface && hyphenated(cold));
        expect(cold.surface!.session.bodyText()).toBe(edited);
        expect(lines(cold)).toEqual(lines(left));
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
  },
  15000
);
