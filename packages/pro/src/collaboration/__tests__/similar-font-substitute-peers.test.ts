/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A substitute from the font substitution table loads on each peer by itself: fonts are
// local, never shared state. Corbel has a substitute of similar widths, Carlito, which the
// packaged fallback faces carry. When one peer sets Corbel, the other peer's layout asks its
// own host for Carlito, both lay the text out in it, and both font notices name Corbel.
// An application substitute from `customFonts({ substitute })` behaves the same way.
import { beforeAll, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import {
  composeFontOrigins,
  createDocxEditor,
  customFonts,
  defineFontResolver,
  type DocxEditorInstance,
} from '@docx-editor.dev/core/editor';
import { initializeHarfBuzz } from '@docx-editor.dev/core/layout';
import { packagedFonts } from '../../../../fonts/src/index.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

beforeAll(() => initializeHarfBuzz());

const assets = new URL('../../../../fonts/assets/', import.meta.url);
const SUBSTITUTE_FACE = 'Carlito-Regular.ttf';

async function until(check: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw Error('The shared editors did not converge');
}

const assetFetcher = (fetched: string[]) =>
  ((input: RequestInfo | URL) => {
    const url = String(input);
    const file = decodeURIComponent(url.slice(url.lastIndexOf('/') + 1));
    fetched.push(file);
    return Promise.resolve(new Response(new Uint8Array(readFileSync(new URL(file, assets)))));
  }) as typeof fetch;

/** The packaged faces, or an application face that `customFonts` puts first for Corbel. */
type FontSetup = 'table' | 'application';
const fontsFor = (setup: FontSetup, fetched: string[]) => {
  const packaged = packagedFonts({ fetcher: assetFetcher(fetched), onFailure: () => {} });
  if (setup === 'table') return packaged;
  // The application face is Carlito's file under a brand name.
  const brand = customFonts({
    sources: [{ family: 'Brand Sans', weight: 400, style: 'normal', url: SUBSTITUTE_FACE }],
    substitute: { Corbel: { family: 'Brand Sans', match: 'similar' } },
    fetcher: assetFetcher(fetched),
  });
  return defineFontResolver((request) => composeFontOrigins([brand, packaged], request));
};

for (const setup of ['table', 'application'] as const)
  test(`a family that one peer sets draws in its ${setup} substitute on both peers`, async () => {
    await sharedSubstitute(setup);
  });

async function sharedSubstitute(setup: FontSetup) {
  const harness = createPeerHarness(`similar-font-substitute-${setup}`);
  const views: { editor: DocxEditorInstance; container: HTMLElement; fetched: string[] }[] = [];
  const mount = (peer: Peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const fetched: string[] = [];
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
      fonts: fontsFor(setup, fetched),
    });
    const view = { editor, container, fetched };
    views.push(view);
    return view;
  };
  const settled = () =>
    until(() =>
      views.every(
        (view) =>
          view.editor.fontMeasurement().measurer === 'shaped' &&
          !view.editor.fontMeasurement().resolving
      )
    );
  const lineTexts = (view: (typeof views)[number]) =>
    [...view.container.querySelectorAll<HTMLElement>('.docx-line')].map((line) => line.textContent);
  const notice = (view: (typeof views)[number]) => view.editor.snapshot().fontSubstitutions ?? [];
  const xml = async (editor: DocxEditorInstance) =>
    strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  // Long enough to wrap, so a different face on one peer would move a line break.
  const text = 'shared words '.repeat(40).trim();
  try {
    const pair = await harness.pair(
      zipDocument(
        `<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`
      )
    );
    const left = mount(pair.alice),
      right = mount(pair.bob);
    await settled();
    const plain = lineTexts(left);
    expect(lineTexts(right)).toEqual(plain);
    expect(notice(left)).not.toContain('Corbel');

    const id = harness.paragraphIdAt(pair.alice, 0);
    const flush = () => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
    };
    const converged = async () => {
      flush();
      await until(() => views.every((view) => view.editor.surface!.session.bodyText() === text));
      await settled();
      expect(await xml(right.editor)).toBe(await xml(left.editor));
      expect(lineTexts(right)).toEqual(lineTexts(left));
    };

    // One peer sets Corbel on the whole paragraph.
    expect(
      left.editor.exec({
        type: 'setSelection',
        range: {
          anchor: { paragraphId: id, offset: 0 },
          head: { paragraphId: id, offset: text.length },
        },
      }).ok
    ).toBe(true);
    expect(
      left.editor.exec({ type: 'setMarkAttr', mark: 'fontFamily', attr: 'family', value: 'Corbel' })
        .ok
    ).toBe(true);
    flush();
    // Each peer reads the substitute from its own host. Carlito is also Calibri's packaged
    // substitute, the document default, so a peer may hold it already.
    await until(() => views.every((view) => view.fetched.includes(SUBSTITUTE_FACE)));
    await converged();
    expect(await xml(right.editor)).toContain('w:ascii="Corbel"');
    // Carlito is narrower than Liberation Sans, so the paragraph wraps at other places.
    expect(lineTexts(left)).not.toEqual(plain);
    // Similar widths only: both notices report the family.
    await until(() => views.every((view) => notice(view).includes('Corbel')));
    // The fonts of a peer are not shared state.
    expect(JSON.stringify(pair.alice.awareness.getLocalState())).not.toContain('Carlito');

    // Undo and redo on the author reach the other peer.
    expect(left.editor.exec({ type: 'undo' }).ok).toBe(true);
    await converged();
    expect(lineTexts(right)).toEqual(plain);
    expect(left.editor.exec({ type: 'redo' }).ok).toBe(true);
    await converged();
    expect(lineTexts(right)).not.toEqual(plain);

    // Save and reopen: the reopened document lays the paragraph out in the same face.
    const cold = document.createElement('div');
    document.body.append(cold);
    const reopened = {
      container: cold,
      fetched: [] as string[],
      editor: createDocxEditor({
        container: cold,
        document: new Uint8Array(await left.editor.save()),
        fonts: fontsFor(setup, []),
      }),
    };
    try {
      await until(() => !!reopened.editor.surface);
      await until(() => lineTexts(reopened).join('|') === lineTexts(left).join('|'));
    } finally {
      reopened.editor.destroy();
      cold.remove();
    }
  } finally {
    for (const view of views) {
      view.editor.destroy();
      view.container.remove();
    }
    harness.cleanup();
  }
}
