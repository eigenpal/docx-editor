/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The rules for section properties (`w:sectPr`, `CT_SectPr`, ECMA-376 Part 1 §17.6.17) that
// concurrent participants write (#2679). The two-editor behavior is in
// `body-section-merge-peers.test.ts`.
import { describe, expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import {
  partitionWithMerges,
  singletonParentKind,
  type ChildShell,
} from '../document/singleton-children.ts';
import { mergedMarginAttributes } from '../document/section-singletons.ts';

const A = (n: number) => `lid:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:${n}`;
const B = (n: number) => `lid:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:${n}`;
const FILE = (n: number) => `/word/document.xml#${n}`;

const wml = (localName: string, key?: string): ChildShell => ({
  kind: 'generic',
  namespaceUri: WML_NAMESPACE_URI,
  localName,
  ...(key === undefined ? {} : { key }),
});
const paragraph: ChildShell = {
  kind: 'paragraph',
  namespaceUri: WML_NAMESPACE_URI,
  localName: 'p',
};

function layout(parent: string, entries: readonly (readonly [string, ChildShell])[]) {
  const shells = new Map(entries);
  return partitionWithMerges(
    parent === 'sectPr'
      ? { kind: 'generic', namespaceUri: WML_NAMESPACE_URI, localName: 'sectPr' }
      : parent,
    entries.map(([id]) => id),
    (id) => shells.get(id) ?? null
  );
}

describe('the body w:sectPr rule', () => {
  test('a w:sectPr takes the section rule kind', () => {
    expect(singletonParentKind('generic', WML_NAMESPACE_URI, 'sectPr')).toBe('sectionProperties');
    expect(singletonParentKind('generic', 'urn:other', 'sectPr')).toBe('generic');
  });

  test('two written copies merge into the first, which shows last', () => {
    const result = layout('body', [
      [FILE(1), paragraph],
      [A(1), wml('sectPr')],
      [B(2), paragraph],
      [B(1), wml('sectPr')],
    ]);
    expect(result.shown).toEqual([FILE(1), B(2), A(1)]);
    expect(result.hidden).toEqual([B(1)]);
    expect(result.merges?.get(A(1))).toEqual([B(1)]);
  });

  test('copies the file holds stay as loaded', () => {
    const result = layout('body', [
      [FILE(1), paragraph],
      [FILE(2), wml('sectPr')],
      [FILE(3), wml('sectPr')],
    ]);
    expect(result.shown).toEqual([FILE(1), FILE(2), FILE(3)]);
    expect(result.merges).toBeNull();
  });
});

describe('the children of one w:sectPr', () => {
  test('a written duplicate hides, one reference per type, in schema order', () => {
    const result = layout('sectPr', [
      [FILE(1), wml('pgSz')],
      [A(1), wml('pgMar')],
      [B(1), wml('pgMar')],
      [B(2), wml('headerReference', 'default')],
      [A(2), wml('headerReference', 'first')],
      [A(3), wml('headerReference', 'default')],
    ]);
    expect(result.shown).toEqual([B(2), A(2), FILE(1), A(1)]);
    expect(result.hidden).toEqual([B(1), A(3)]);
    expect(result.merges?.get(A(1))).toEqual([B(1)]);
  });

  test('a section the file wrote out of order stays as loaded', () => {
    const result = layout('sectPr', [
      [FILE(1), wml('pgSz')],
      [FILE(2), wml('headerReference', 'default')],
    ]);
    expect(result.shown).toEqual([FILE(1), FILE(2)]);
  });
});

describe('merged w:pgMar sides', () => {
  const side = (localName: string, value: string) => ({
    namespaceUri: WML_NAMESPACE_URI,
    localName,
    value,
  });
  const margins = (top: string, left: string) => [
    side('top', top),
    side('right', '1440'),
    side('bottom', '1440'),
    side('left', left),
    side('header', '720'),
    side('footer', '720'),
    side('gutter', '0'),
  ];

  test('a side the shown copy holds at its implicit value takes a copy change', () => {
    expect(mergedMarginAttributes(margins('720', '1440'), [margins('1440', '2000')])).toEqual(
      margins('720', '2000')
    );
  });

  test('incomplete older copies supply each other’s missing sides', () => {
    const foreign = { namespaceUri: 'urn:other', localName: 'footer', value: 'keep' };
    const merged = mergedMarginAttributes(
      [side('header', '500'), foreign],
      [[side('header', '720'), side('footer', '400')]]
    );
    expect(merged).toContainEqual(foreign);
    const sides = Object.fromEntries(
      merged!
        .filter((item) => item.namespaceUri === WML_NAMESPACE_URI)
        .map((item) => [item.localName, item.value])
    );
    expect(sides).toEqual({
      header: '500',
      footer: '400',
      gutter: '0',
      top: '1440',
      right: '1440',
      bottom: '1440',
      left: '1440',
    });
  });

  test('a side both copies changed keeps the shown copy value', () => {
    expect(mergedMarginAttributes(margins('720', '1440'), [margins('900', '1440')])).toBeNull();
  });
});
