/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The visibility rule for children OOXML allows once, on child lists edits do not produce.

import { describe, expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import {
  partitionChildIds,
  singletonLayout,
  singletonParentKind,
  type ChildShell,
} from '../document/singleton-children.ts';

const PPR_A = 'lid:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:1';
const PPR_B = 'lid:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:1';
const RUN = 'lid:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:2';

const shells: Record<string, ChildShell> = {
  [PPR_A]: { kind: 'paragraphProperties', namespaceUri: WML_NAMESPACE_URI, localName: 'pPr' },
  [PPR_B]: { kind: 'paragraphProperties', namespaceUri: WML_NAMESPACE_URI, localName: 'pPr' },
  [RUN]: { kind: 'run', namespaceUri: WML_NAMESPACE_URI, localName: 'r' },
};
const shellOf = (id: string): ChildShell | null => shells[id] ?? null;

describe('singleton child layout', () => {
  test('a properties element listed twice stays shown once and is never hidden', () => {
    const result = partitionChildIds('paragraph', [PPR_A, RUN, PPR_A], shellOf);
    expect(result.hidden).toEqual([]);
    expect(result.shown[0]).toBe(PPR_A);
  });

  test('a second copy is hidden behind the first, which names it as a companion', () => {
    const layout = singletonLayout('paragraph', [PPR_A, RUN, PPR_B], shellOf);
    expect(layout?.order).toEqual([0, 1]);
    expect([...(layout?.companions ?? [])]).toEqual([[0, [2]]]);
  });

  test('a properties element after a run moves to the front', () => {
    expect(singletonLayout('paragraph', [RUN, PPR_A], shellOf)?.order).toEqual([1, 0]);
  });

  test("the paragraph mark's w:rPr shows after siblings it may not precede", () => {
    const mark = 'lid:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:3';
    const jc = 'lid:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:4';
    const sectPr = 'lid:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:5';
    const local: Record<string, ChildShell> = {
      [mark]: { kind: 'runProperties', namespaceUri: WML_NAMESPACE_URI, localName: 'rPr' },
      [jc]: { kind: 'generic', namespaceUri: WML_NAMESPACE_URI, localName: 'jc' },
      [sectPr]: { kind: 'generic', namespaceUri: WML_NAMESPACE_URI, localName: 'sectPr' },
    };
    const layout = singletonLayout(
      'paragraphProperties',
      [mark, jc, sectPr],
      (id) => local[id] ?? null
    );
    expect(layout?.order).toEqual([1, 0, 2]);
    expect(
      singletonLayout('paragraphProperties', [jc, mark, sectPr], (id) => local[id] ?? null)
    ).toBeNull();
  });

  // `CT_Anchor`, ECMA-376 Part 1 §20.4.2.3.
  test('a drawing child that a participant wrote shows in schema order', () => {
    const kinds = [
      'drawingExtent',
      'drawingWrapSquare',
      'drawingDocPr',
      'drawingGraphic',
      'generic',
      'drawingEffectExtent',
    ];
    const layout = (written: boolean) =>
      singletonLayout(
        'anchoredDrawing',
        kinds.map((_, index) =>
          written && index === 5 ? `lid:${'a'.repeat(32)}:5` : `file:${index}`
        ),
        (id) => {
          const kind = kinds[Number(id.split(':').at(-1))]!;
          return { kind, namespaceUri: 'urn:test', localName: kind };
        }
      );
    // The unknown child stays after the graphic.
    expect(layout(true)?.order).toEqual([0, 5, 1, 2, 3, 4]);
    // The order that a file has stays as loaded.
    expect(layout(false)).toBeNull();
    // A file order that is not valid stays too: the author's own tree has it.
    [kinds[0], kinds[2]] = [kinds[2]!, kinds[0]!];
    expect(layout(true)).toBeNull();
  });

  test('a list without conflicts needs no layout', () => {
    expect(singletonLayout('paragraph', [PPR_A, RUN], shellOf)).toBeNull();
    expect(singletonLayout('body', [PPR_A, PPR_B], shellOf)).toBeNull();
  });

  // `CT_SdtPr`, ECMA-376 Part 1 §17.5.2.38.
  const controlProperties = (names: readonly string[], written = true) => {
    const ids = names.map((_, index) =>
      written ? `lid:${index % 2 ? 'b' : 'a'}${'0'.repeat(31)}:${index + 10}` : `file:${index}`
    );
    const layout = singletonLayout('contentControlProperties', ids, (id) => {
      const [prefix, localName] = names[ids.indexOf(id)]!.split(':') as [string, string];
      const namespaceUri = prefix === 'w' ? WML_NAMESPACE_URI : 'urn:vendor';
      return { kind: 'generic', namespaceUri, localName };
    });
    return layout && layout.order.map((index) => names[index]!);
  };

  test("a content control's properties show each property and one type once, in order", () => {
    expect(controlProperties(['w:id', 'w:showingPlcHdr', 'w:showingPlcHdr', 'w:text'])).toEqual([
      'w:id',
      'w:showingPlcHdr',
      'w:text',
    ]);
    expect(controlProperties(['w:id', 'w:text', 'w:date'])).toEqual(['w:id', 'w:text']);
    expect(controlProperties(['w:tag', 'w:alias', 'v:x', 'w:text', 'w:lock'])).toEqual([
      'w:alias',
      'w:tag',
      'v:x',
      'w:lock',
      'w:text',
    ]);
  });

  test("a content control's valid properties, unknown children and file copies stay as listed", () => {
    expect(controlProperties(['w:alias', 'v:x', 'w:id', 'w:text', 'v:x', 'v:x'])).toBeNull();
    expect(controlProperties(['w:later', 'w:id', 'w:later', 'w:text', 'w:later'])).toBeNull();
    expect(controlProperties(['w:id', 'w:id', 'w:text'], false)).toBeNull();
  });

  test('a content control shows one w:sdtPr and one w:sdtContent', () => {
    const kinds = ['contentControlProperties', 'contentControlContent'];
    const ids = [0, 1, 2, 3].map((n) => `lid:${n < 2 ? 'a' : 'b'}${'0'.repeat(31)}:${n + 20}`);
    const local = (id: string): ChildShell => ({
      kind: kinds[ids.indexOf(id) % 2]!,
      namespaceUri: WML_NAMESPACE_URI,
      localName: 'x',
    });
    expect(singletonLayout('contentControl', ids, local)?.order).toEqual([0, 1]);
    expect(singletonLayout('contentControl', ids.slice(0, 2), local)).toBeNull();
  });

  test("a shape's properties show one fill and one outline", () => {
    const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
    const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
    const shape = singletonParentKind('generic', WPS, 'spPr');
    const line = singletonParentKind('generic', A, 'ln');
    expect([shape, line, singletonParentKind('generic', WPS, 'txbx')]).toEqual([
      'shapeProperties',
      'lineProperties',
      'generic',
    ]);
    const ids = ['xfrm', 'geom', 'solid', 'none', 'lnA', 'lnB', 'ext'].map(
      (name, index) => `lid:${index % 2 ? 'b' : 'a'}${'0'.repeat(31)}:${index + 10}#${name}`
    );
    const names = ['xfrm', 'prstGeom', 'solidFill', 'noFill', 'ln', 'ln', 'extLst'];
    const local = (id: string): ChildShell => ({
      kind: 'generic',
      namespaceUri: A,
      localName: names[ids.indexOf(id)]!,
    });
    expect(singletonLayout(shape, ids, local)?.order).toEqual([0, 1, 2, 4, 6]);
    const lineIds = ids.slice(2, 4);
    expect(singletonLayout(line, lineIds, local)?.order).toEqual([0]);
  });

  // `CT_BlipFillProperties` and `CT_ShapeProperties`, ECMA-376 Part 1 §20.2.2.1 and §20.2.2.6.
  test('a picture shows one crop, one fill mode and one transform', () => {
    const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
    const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
    const orderOf = (
      parent: Parameters<typeof singletonLayout>[0],
      children: readonly (readonly [kind: string, localName: string])[],
      written = true
    ) => {
      const ids = children.map((_, index) =>
        written ? `lid:${index % 2 ? 'b' : 'a'}${'0'.repeat(31)}:${index + 10}` : `file:${index}`
      );
      return singletonLayout(parent, ids, (id) => {
        const [kind, localName] = children[ids.indexOf(id)]!;
        return { kind, namespaceUri: A, localName };
      })?.order;
    };
    const fill = [
      ['pictureBlip', 'blip'],
      ['pictureSrcRect', 'srcRect'],
      ['pictureSrcRect', 'srcRect'],
      ['generic', 'stretch'],
      ['generic', 'tile'],
    ] as const;
    const genericFill = { kind: 'generic', namespaceUri: PIC, localName: 'blipFill' };
    expect(orderOf('pictureBlipFill', fill)).toEqual([0, 1, 3]);
    expect(orderOf(genericFill, fill)).toEqual([0, 1, 3]);
    expect(orderOf('pictureBlipFill', fill, false)).toBeUndefined();
    expect(orderOf('pictureBlipFill', [fill[0], fill[1], fill[3]])).toBeUndefined();
    const transform = ['pictureTransform', 'xfrm'] as const;
    expect(
      orderOf('pictureShapeProperties', [transform, transform, ['generic', 'prstGeom']])
    ).toEqual([0, 2]);
  });

  test('a hidden copy listed twice stays hidden at both places', () => {
    // An undo or redo can list a file fill again beside a peer's fill: the file fill loses, at
    // its first listing and its repeat alike.
    const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
    const peer = `lid:${'c'.repeat(32)}:25`;
    const file = '/word/document.xml#0.0.2.0.0.0.8.0.0.1.3.0';
    const fill = (): ChildShell => ({ kind: 'generic', namespaceUri: A, localName: 'solidFill' });
    const result = partitionChildIds(
      { kind: 'generic', namespaceUri: A, localName: 'ln' },
      [peer, file, file],
      fill
    );
    expect(result.shown).toEqual([peer]);
  });
});
