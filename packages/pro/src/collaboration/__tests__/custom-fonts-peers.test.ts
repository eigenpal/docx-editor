/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `customFonts()` downloads only the faces that laid-out text uses. Font loading is local
// to each editor, so a participant's edit that puts text in a listed family must make the
// OTHER editor download that family's face. Before the edit, neither editor downloads it.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  createDocxEditor,
  customFonts,
  type DocxEditorInstance,
} from '@docx-editor.dev/core/editor';
import { linesOf } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

const bytes = new Uint8Array(
  readFileSync(
    new URL('../../../../core/src/layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url)
  )
);
const settle = async (until: () => boolean) => {
  for (let i = 0; i < 300 && !until(); i++) await new Promise((r) => setTimeout(r, 10));
};

test('a remote edit that uses a listed family downloads that face in the other editor', async () => {
  const previousCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  Object.defineProperty(globalThis, 'caches', { configurable: true, value: undefined });
  const harness = createPeerHarness('custom-fonts-peers');
  const downloads: Record<'alice' | 'bob', string[]> = { alice: [], bob: [] };
  const editors: DocxEditorInstance[] = [];
  const containers: HTMLElement[] = [];
  const mount = (peer: Peer, name: 'alice' | 'bob') => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
      fonts: customFonts({
        sources: ['Acme Sans', 'Acme Serif'].flatMap((family) =>
          ([400, 700] as const).map((weight) => ({
            url: `/fonts/${family}-${weight}.ttf`,
            family,
            weight,
            style: 'normal' as const,
          }))
        ),
        fetcher: (async (url: RequestInfo | URL) => {
          downloads[name].push(String(url));
          return new Response(bytes.slice());
        }) as typeof fetch,
      }),
    });
    editors.push(editor);
    return editor;
  };
  try {
    const { alice, bob } = await harness.pair(
      zipDocument(
        '<w:p><w:r><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/></w:rPr><w:t>shared text</w:t></w:r></w:p>'
      )
    );
    const left = mount(alice, 'alice');
    const right = mount(bob, 'bob');
    await settle(() => !left.fontMeasurement().resolving && !right.fontMeasurement().resolving);
    expect(downloads).toEqual({ alice: [], bob: [] });
    expect(right.getAvailableFonts()).toContain('Acme Serif');

    const target = linesOf(left.surface!.layout())[0]!.spans[0]!.range.paragraphId;
    expect(
      left.exec({
        type: 'setSelection',
        range: {
          anchor: { paragraphId: target!, offset: 0 },
          head: { paragraphId: target!, offset: 6 },
        },
      }).ok
    ).toBe(true);
    expect(
      left.exec({ type: 'setMarkAttr', mark: 'fontFamily', attr: 'family', value: 'Acme Serif' }).ok
    ).toBe(true);
    await settle(() => downloads.bob.length > 0 && !right.fontMeasurement().resolving);
    expect(downloads.alice).toEqual(['/fonts/Acme Serif-400.ttf']);
    expect(downloads.bob).toEqual(['/fonts/Acme Serif-400.ttf']);
    expect(right.fontMeasurement().measurer).toBe('shaped');
  } finally {
    for (const editor of editors) editor.destroy();
    for (const container of containers) container.remove();
    harness.cleanup();
    if (previousCaches) Object.defineProperty(globalThis, 'caches', previousCaches);
    else Reflect.deleteProperty(globalThis, 'caches');
  }
});
