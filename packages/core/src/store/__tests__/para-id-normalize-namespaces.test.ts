// Namespace-heavy differential checks for `normalizeParagraphIdentity` (para-id.ts) on the
// output of both XML readers.
//
// For a part that a reader built, normalization validates only the changed spine as a delta
// (`validNormalization`). That is exact only if every part a reader accepts also passes the
// full `validateOoxmlPart`, and if the reader tree is immutable to its last node, because
// results are reused per part. This file checks both facts, for `readOoxmlPart` and for
// `readOoxmlPartSteps` forced into steps, on its one-pass path (`xml-fast-read.ts`) and on its
// bounded path. Then it compares each normalization with the full-walk reference.
//
// Generated input only. The generator rebinds prefixes on any element, binds the default
// namespace, rebinds `w14` to another URI and binds other prefixes to the w14 URI. It writes
// QName-valued attributes: mc:Ignorable (ECMA-376 Part 3 §7.2), mc:MustUnderstand (Part 3
// §7.4) and xsi:type. It writes mc:AlternateContent (Part 3 §7.5) with mc:Choice (§7.6) and
// mc:Fallback (§7.7). WordprocessingML (Part 1): w:p (CT_P, §17.3.1.22), w:tbl (CT_Tbl,
// §17.4.37), block-level w:sdt (CT_SdtBlock, §17.5.2.29) and its w:sdtContent
// (CT_SdtContentBlock, §17.5.2.34), and block-level w:customXml (CT_CustomXmlBlock,
// §17.5.1.6). `w14:paraId` is an MS-DOCX extension; ECMA-376 does not define it.

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { hasParsedPaths } from '../package/ooxml-read-metadata.ts';
import { readOoxmlPartSteps, setSteppedPartReadForTest } from '../package/ooxml-part-steps.ts';
import * as tree from '../package/ooxml-tree.ts';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  validateOoxmlPart,
  type OoxmlNode,
  type OoxmlPart,
  type OoxmlReadResult,
} from '../package/ooxml-tree.ts';
import { normalizeParagraphIdentity } from '../package/para-id.ts';
import { fastReadXml } from '../package/xml-fast-read.ts';
import { MC, random, referenceNormalize, W, W14 } from './para-id-reference.ts';

const XSI = 'http://www.w3.org/2001/XMLSchema-instance';
const META = { name: '/word/document.xml', contentType: 'application/xml' } as const;

const restores: Array<() => void> = [];
afterEach(() => {
  while (restores.length > 0) restores.pop()!();
});

type Scope = ReadonlyMap<string, string>;

/** One generated main part with namespace declarations and QName values everywhere. */
function generatedXml(seed: number): string {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
  const uris = [W, W14, MC, XSI, 'urn:example:x', 'urn:example:y'];
  const prefixes = ['w14', 'w14a', 'wx', 'x', 'y', 'mc', 'xsi'];
  const qnames = ['w14', 'x', 'w14 x', '', 'w14a', ' y ', 'wx'];

  /**
   * A start tag for `name` in `scope`, and the scope of its content. Declarations are
   * random. An attribute prefix that is not in scope is declared on the same element,
   * except in a few cases that the readers must refuse. QName values are not checked.
   */
  const start = (name: string, scope: Scope, extra = ''): [string, Scope] => {
    const declared = new Map<string, string>();
    const attributes = new Map<string, string>();
    if (next() < 0.3) {
      const count = 1 + Math.floor(next() * 2);
      for (let index = 0; index < count; index += 1) {
        const roll = next();
        // A default namespace binding: unprefixed names below it take this URI.
        if (roll < 0.1) declared.set('', pick([W, 'urn:example:x']));
        // The w:p name stays a WML paragraph only while `w` keeps its URI.
        else if (roll < 0.14) declared.set('w', 'urn:example:other');
        else declared.set(pick(prefixes), pick(uris));
      }
    }
    const bindIfFree = (prefix: string, uri: string): void => {
      if (!declared.has(prefix) && !scope.has(prefix) && next() < 0.995) declared.set(prefix, uri);
    };
    // A prefix list value. Most lists name only prefixes in scope, as Part 3 §7.2 requires.
    const prefixList = (): string => {
      const value = pick(qnames);
      if (next() < 0.03) return value;
      return value
        .split(' ')
        .filter((token) => token === '' || declared.has(token) || scope.has(token))
        .join(' ');
    };
    const count = Math.floor(next() * 3);
    for (let index = 0; index < count; index += 1) {
      const roll = next();
      if (roll < 0.3) {
        // One id per element: two prefixes for the w14 URI would repeat an expanded name.
        if ([...attributes.keys()].some((qname) => qname.endsWith(':paraId'))) continue;
        const prefix = pick(['w14', 'w14', 'w14a', 'wx']);
        bindIfFree(prefix, next() < 0.85 ? W14 : 'urn:example:y');
        attributes.set(
          `${prefix}:paraId`,
          pick(['00000001', '0000000A', '0000000a', '80000000', '1234ABCD', 'zz'])
        );
      } else if (roll < 0.4) attributes.set('mc:Ignorable', prefixList());
      else if (roll < 0.46) attributes.set('mc:MustUnderstand', prefixList());
      else if (roll < 0.54) {
        const value = pick(['w:a', 'x:b', 'w14:c', 'd', 'wx:e']);
        const prefix = value.includes(':') ? value.slice(0, value.indexOf(':')) : '';
        // An xsi:type QName whose prefix is out of scope: the readers refuse it.
        if (prefix === '' || declared.has(prefix) || scope.has(prefix) || next() < 0.03)
          attributes.set('xsi:type', value);
      } else if (roll < 0.62) {
        bindIfFree('x', 'urn:example:x');
        attributes.set('x:a', '1');
      } else if (roll < 0.7) attributes.set('plain', 'v');
      else {
        bindIfFree('w14', W14);
        attributes.set('w14:textId', pick(['77777777', '1']));
      }
    }
    let text = `<${name}${extra}`;
    for (const [prefix, uri] of declared)
      text += prefix ? ` xmlns:${prefix}="${uri}"` : ` xmlns="${uri}"`;
    for (const [qname, value] of attributes) text += ` ${qname}="${value}"`;
    const inner = new Map(scope);
    for (const [prefix, uri] of declared) inner.set(prefix, uri);
    return [`${text}>`, inner];
  };
  const element = (name: string, scope: Scope, content: (inner: Scope) => string, extra = '') => {
    const [open, inner] = start(name, scope, extra);
    return `${open}${content(inner)}</${name}>`;
  };

  const paragraph = (depth: number, scope: Scope): string =>
    element(next() < 0.12 ? 'p' : 'w:p', scope, (inner) => {
      let content = '';
      const count = Math.floor(next() * 3);
      for (let index = 0; index < count; index += 1) {
        const roll = next();
        if (roll < 0.15 && depth < 3)
          content += `<w:r><w:pict><w:txbxContent>${block(depth + 1, inner)}</w:txbxContent></w:pict></w:r>`;
        else if (roll < 0.25) content += element('x:e', inner, () => '');
        else content += element('w:r', inner, () => '<w:t xml:space="preserve">t </w:t>');
      }
      return content;
    });
  // mc:Choice Requires names prefixes in scope (Part 3 §7.6), except in a few cases.
  const requires = (scope: Scope): string => {
    const value = pick(['w14', 'x', 'wx']);
    return scope.has(value) || next() < 0.03 ? value : 'x';
  };
  const block = (depth: number, scope: Scope): string => {
    const roll = next();
    if (depth < 3 && roll < 0.1)
      return element(
        'mc:AlternateContent',
        scope,
        (inner) =>
          `<mc:Choice Requires="${requires(inner)}">${paragraph(depth + 1, inner)}</mc:Choice>` +
          `<mc:Fallback>${paragraph(depth + 1, inner)}</mc:Fallback>`
      );
    if (depth < 3 && roll < 0.2)
      return element(
        'w:sdt',
        scope,
        (inner) =>
          '<w:sdtPr/>' +
          element(
            'w:sdtContent',
            inner,
            (content) => block(depth + 1, content) + paragraph(depth + 1, content)
          )
      );
    if (depth < 3 && roll < 0.28)
      return element(
        'w:customXml',
        scope,
        (inner) => paragraph(depth + 1, inner),
        ' w:element="e"'
      );
    if (depth < 2 && roll < 0.36) {
      // Some tables are wide, so the stepped reader converts their rows one by one.
      const rows = next() < 0.15 ? 66 : 2;
      let text = '';
      for (let row = 0; row < rows; row += 1)
        text += element('w:tr', scope, (inner) => `<w:tc>${paragraph(depth + 1, inner)}</w:tc>`);
      return `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid>${text}</w:tbl>`;
    }
    return paragraph(depth, scope);
  };

  const scope = new Map([
    ['w', W],
    ['mc', MC],
    ['xsi', XSI],
    ['x', 'urn:example:x'],
  ]);
  const root = pick([
    '',
    ` xmlns:w14="${W14}"`,
    ` xmlns:wx="${W14}"`,
    ` xmlns:w14="urn:example:x"`,
    ` xmlns:w14="${W14}" mc:Ignorable="w14 x"`,
    ` mc:Ignorable=""`,
    ` mc:Ignorable="x"`,
  ]);
  for (const [, prefix, uri] of root.matchAll(/xmlns:(\w+)="([^"]*)"/g)) scope.set(prefix!, uri!);
  const body = element('w:body', scope, (inner) => {
    let blocks = '';
    const count = Math.floor(next() * 14);
    for (let index = 0; index < count; index += 1) blocks += block(0, inner);
    // A comment is outside the one-pass subset, so the reader takes its bounded path.
    if (next() < 0.4) blocks += '<!-- c -->';
    return blocks;
  });
  return `<w:document xmlns:w="${W}" xmlns:mc="${MC}" xmlns:xsi="${XSI}" xmlns:x="urn:example:x"${root}>${body}</w:document>`;
}

function stepped(xml: string): OoxmlReadResult {
  const steps = readOoxmlPartSteps(xml, META);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** Whether every object the part reaches is frozen, as the result reuse requires. */
function deeplyFrozen(part: OoxmlPart): boolean {
  if (!Object.isFrozen(part)) return false;
  const pending: OoxmlNode[] = [part.root];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (!Object.isFrozen(node)) return false;
    if (node.kind === 'textValue') continue;
    if (!Object.isFrozen(node.attributes) || !Object.isFrozen(node.namespaceBindings)) return false;
    if (!node.attributes.every((attribute) => Object.isFrozen(attribute))) return false;
    if (!node.namespaceBindings.every((binding) => Object.isFrozen(binding))) return false;
    if (!Object.isFrozen(node.children)) return false;
    pending.push(...node.children);
  }
  return true;
}

describe('normalizeParagraphIdentity on namespace-heavy reader output', () => {
  test('both readers give valid, frozen parts that normalize like the reference', () => {
    restores.push(setSteppedPartReadForTest(0, 300));
    // The stepped reader falls back to the one-shot read on anything unexpected. Count the
    // fallbacks, so the test proves that the stepped paths themselves ran.
    const fallback = spyOn(tree, 'readOoxmlPart');
    restores.push(() => fallback.mockRestore());
    const counts = {
      read: 0,
      refused: 0,
      parsedPaths: 0,
      repaired: 0,
      onePass: 0,
      bounded: 0,
      steppedOnePass: 0,
      steppedBounded: 0,
      minted: 0,
      aliasPrefix: 0,
      ignorable: 0,
    };
    for (let seed = 1; seed <= 300; seed += 1) {
      const xml = generatedXml(seed);
      const onePass = fastReadXml(xml, Number.MAX_SAFE_INTEGER) !== null;
      const once = readOoxmlPart(xml, META);
      fallback.mockClear();
      const steps = stepped(xml);
      const steppedOwnPath = fallback.mock.calls.length === 0;
      // Both readers accept and refuse the same input.
      expect(steps.ok).toBe(once.ok);
      if (!once.ok || !steps.ok) {
        counts.refused += 1;
        continue;
      }
      counts.read += 1;
      if (onePass) counts.onePass += 1;
      else counts.bounded += 1;
      if (steppedOwnPath && onePass) counts.steppedOnePass += 1;
      if (steppedOwnPath && !onePass) counts.steppedBounded += 1;
      expect(serializeOoxmlPart(steps.part)).toBe(serializeOoxmlPart(once.part));

      for (const read of [once.part, steps.part]) {
        // The two facts that make the delta validation and the result reuse exact. A read
        // that repaired its input has no parsed paths and gets the full validation.
        expect(deeplyFrozen(read)).toBe(true);
        if (hasParsedPaths(read.root)) {
          counts.parsedPaths += 1;
          expect(validateOoxmlPart(read).ok).toBe(true);
        } else counts.repaired += 1;

        // A separate read, so the reference sees an input that nothing normalized.
        const fresh = readOoxmlPart(xml, META);
        if (!fresh.ok) throw new Error(fresh.reason);
        const expected = referenceNormalize(fresh.part);
        const actual = normalizeParagraphIdentity(read);
        // Unchanged input stays the same object, so a saved file keeps its bytes.
        expect(actual === read).toBe(expected === fresh.part);
        expect(serializeOoxmlPart(actual)).toBe(serializeOoxmlPart(expected));
        expect(validateOoxmlPart(actual).ok).toBe(true);
        expect(deeplyFrozen(actual)).toBe(true);
        expect(normalizeParagraphIdentity(read)).toBe(actual);
        expect(normalizeParagraphIdentity(actual)).toBe(actual);
        if (read === once.part && actual !== read) {
          counts.minted += 1;
          const bindings = actual.root.namespaceBindings.filter(
            (binding) => binding.namespaceUri === W14
          );
          if (bindings.some((binding) => binding.prefix !== 'w14' && binding.prefix !== 'wx'))
            counts.aliasPrefix += 1;
          const ignorable = (part: OoxmlPart) =>
            part.root.attributes.find((attribute) => attribute.localName === 'Ignorable')?.value;
          if (ignorable(actual) !== ignorable(read)) counts.ignorable += 1;
        }
      }
    }
    // Each reader path and each normalization branch runs on some generated part.
    for (const count of Object.values(counts)) expect(count).toBeGreaterThan(0);
  }, 30_000);
});
