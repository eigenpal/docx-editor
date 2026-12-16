/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The characters of one wrapper agree on the revisions around it (`agreeWrapperRevisions`).
import { expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import type { ElementShell, LinearAttributes, LinearItem } from '../document/paragraph-linear.ts';
import { agreeWrapperRevisions } from '../document/paragraph-text-wrapper-revisions.ts';

const shell = (id: string, localName: string) =>
  ({
    kind: 'generic',
    id,
    namespaceUri: WML_NAMESPACE_URI,
    localName,
    prefix: 'w',
    attributes: [],
    namespaceBindings: [],
    children: [],
  }) as unknown as ElementShell;

const SDT = shell('sdt', 'sdt');
const DEL = shell('del', 'del');
const INS = shell('ins', 'ins');
const PEER_INS = shell('peer-ins', 'ins');

const char = (value: string, wrap: readonly ElementShell[]): LinearItem => ({
  kind: 'char',
  value,
  attributes: {
    run: null,
    runProperties: null,
    properties: [],
    text: null,
    textValueId: null,
    wrap,
  } as LinearAttributes,
});

const chains = (items: readonly LinearItem[]) =>
  items.map((item) => item.attributes.wrap.map((entry) => entry.id).join('>'));

test('characters that agree keep the revision around the wrapper', () => {
  const items = [char('a', [DEL, SDT]), char('b', [DEL, SDT])];
  expect(agreeWrapperRevisions(items)).toBe(items);
});

test('a revision only some characters hold around the wrapper goes inside it', () => {
  const items = [char('a', [DEL, SDT]), char('b', [SDT, PEER_INS]), char('c', [DEL, SDT])];
  expect(chains(agreeWrapperRevisions(items))).toEqual(['sdt>del', 'sdt>peer-ins', 'sdt>del']);
});

test('a revision every character holds stays around the wrapper when another moves inside', () => {
  const items = [char('a', [DEL, INS, SDT]), char('b', [INS, SDT, PEER_INS])];
  const agreed = chains(agreeWrapperRevisions(items));
  expect(agreed).toEqual(['ins>sdt>del', 'ins>sdt>peer-ins']);
});

test('characters of one run keep sharing one attributes object', () => {
  const struck = char('a', [DEL, SDT]).attributes;
  const items: LinearItem[] = [
    { kind: 'char', value: 'a', attributes: struck },
    { kind: 'char', value: 'b', attributes: struck },
    char('c', [SDT, PEER_INS]),
  ];
  const agreed = agreeWrapperRevisions(items);
  expect(agreed[0]!.attributes).toBe(agreed[1]!.attributes);
});
