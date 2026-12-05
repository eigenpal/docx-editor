// The comment ids a package store has seen, through the paths that bring a comments part.
//
// ECMA-376 Part 1, 17.13.4.2 (`comment`, `CT_Comment`): `@w:id` is a unique identifier for the
// annotation. A comment that a remote change brings and a later change deletes can still come
// back on another peer, so a new comment from this store must not take its id.

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { readOoxmlPackage, type OoxmlPackage } from '../package/ooxml-package.ts';
import { ACTOR_ID_STRIPE, MAX_DECIMAL_ID, actorStripe } from '../package/actor-scoped-ids.ts';
import { addPackageComment, deletePackageComments } from '../store/comment-package-write.ts';
import { TreePackageStore, type StoryScope } from '../store/tree-package-store.ts';
import { replaceWholePackage } from '../store/tree-package-replace.ts';
import { applyPackageUpdate } from '../store/tree-package-update.ts';
import type { OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const ACTOR = 'ada';
const STRIPE = actorStripe(ACTOR);
const REMOTE = { origin: 'remote-test' };

interface Fixture {
  /** Comment ids in `word/comments.xml`; absent means no comments part. */
  readonly comments?: readonly number[];
  /** Add a settings part, so a fixture without comments can have the same part count. */
  readonly settings?: boolean;
  /** Add a default header part with one paragraph. */
  readonly header?: boolean;
}

function documentBytes(fixture: Fixture): Uint8Array {
  const overrides: string[] = [
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>',
  ];
  const rels: string[] = [];
  const files: Record<string, Uint8Array> = {};
  if (fixture.comments !== undefined) {
    overrides.push(
      '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>'
    );
    rels.push(`<Relationship Id="rIdC" Type="${R}/comments" Target="comments.xml"/>`);
    const comments = fixture.comments
      .map((id) => `<w:comment w:id="${id}" w:author="Ada"><w:p/></w:comment>`)
      .join('');
    files['word/comments.xml'] = strToU8(`<w:comments xmlns:w="${W}">${comments}</w:comments>`);
  }
  if (fixture.settings) {
    overrides.push(
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>'
    );
    rels.push(`<Relationship Id="rIdS" Type="${R}/settings" Target="settings.xml"/>`);
    files['word/settings.xml'] = strToU8(`<w:settings xmlns:w="${W}"/>`);
  }
  if (fixture.header) {
    overrides.push(
      '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>'
    );
    rels.push(`<Relationship Id="rIdH" Type="${R}/header" Target="header1.xml"/>`);
    files['word/header1.xml'] = strToU8(
      `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t>Header words</w:t></w:r></w:p></w:hdr>`
    );
  }
  const sectPr = fixture.header
    ? '<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/></w:sectPr>'
    : '<w:sectPr/>';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        overrides.join('') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    ...(rels.length === 0
      ? {}
      : {
          'word/_rels/document.xml.rels': strToU8(
            `<Relationships xmlns="${REL}">${rels.join('')}</Relationships>`
          ),
        }),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
        `<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>${sectPr}</w:body></w:document>`
    ),
    ...files,
  });
}

function packageOf(fixture: Fixture): OoxmlPackage {
  const loaded = readOoxmlPackage(documentBytes(fixture));
  if (!loaded.ok) throw new Error(loaded.reason);
  return loaded.package;
}

function openStore(fixture: Fixture): TreePackageStore {
  const pkg = packageOf(fixture);
  const main = pkg.parts.get(pkg.mainDocumentPart);
  if (!main) throw new Error('missing main part');
  return new TreePackageStore(pkg, main);
}

function firstParagraphId(part: OoxmlPart): string {
  let found: string | null = null;
  const visit = (node: OoxmlNode): void => {
    if (found !== null || node.kind === 'textValue') return;
    if (node.kind === 'paragraph') found = node.id;
    for (const child of node.children) visit(child);
  };
  visit(part.root);
  if (found === null) throw new Error('no paragraph');
  return found;
}

function add(store: TreePackageStore, scope: StoryScope = { kind: 'body' }): string {
  const resolved = scope.kind === 'body' ? null : store.resolveStory(scope);
  if (resolved && !resolved.ok) throw new Error('story does not resolve');
  const part = resolved?.ok ? resolved.store.part : store.bodyStore().part;
  const result = addPackageComment(
    store,
    {
      anchor: { paragraphId: firstParagraphId(part), start: 0, end: 5 },
      author: 'Ada',
      text: 'new',
      actorId: ACTOR,
    },
    scope
  );
  if (!result.ok) throw new Error(`add refused: ${result.reason}`);
  return result.commentId;
}

function publishRemote(store: TreePackageStore, pkg: OoxmlPackage): void {
  const result = store.publishRemotePackage(pkg, REMOTE);
  if (!result.ok) throw new Error(`remote refused: ${JSON.stringify(result)}`);
}

describe('the comment id history of a package store', () => {
  test('records a comment that a remote change brings and a later remote change deletes', () => {
    const store = openStore({ comments: [] });
    publishRemote(store, packageOf({ comments: [STRIPE] }));
    publishRemote(store, packageOf({ comments: [] }));
    expect(add(store)).toBe(String(STRIPE + ACTOR_ID_STRIPE));
  });

  test('records a comments part that replaces another part in one publish', () => {
    const store = openStore({ settings: true });
    const swapped = packageOf({ comments: [STRIPE] });
    // The publish removes the settings part and adds the comments part: the count is the same.
    expect(swapped.parts.size).toBe(store.currentPackage().parts.size);
    publishRemote(store, swapped);
    publishRemote(store, packageOf({ comments: [] }));
    expect(add(store)).toBe(String(STRIPE + ACTOR_ID_STRIPE));
  });

  test('records a comment that a whole-package replacement brings and a later update deletes', () => {
    const store = openStore({ comments: [] });
    expect(replaceWholePackage(store, packageOf({ comments: [STRIPE] })).ok).toBe(true);
    expect(applyPackageUpdate(store, packageOf({ comments: [] })).ok).toBe(true);
    expect(add(store)).toBe(String(STRIPE + ACTOR_ID_STRIPE));
  });

  test('records a comment that a package update brings and a later delete removes', () => {
    const store = openStore({ comments: [] });
    expect(applyPackageUpdate(store, packageOf({ comments: [STRIPE] })).ok).toBe(true);
    expect(deletePackageComments(store, [{ commentId: String(STRIPE) }])).toBe(true);
    expect(add(store)).toBe(String(STRIPE + ACTOR_ID_STRIPE));
  });

  test('past the stripe ceiling, an add takes a stripe gap that no seen comment held', () => {
    const top = STRIPE + Math.floor((MAX_DECIMAL_ID - STRIPE) / ACTOR_ID_STRIPE) * ACTOR_ID_STRIPE;
    const store = openStore({ comments: [top, STRIPE] });
    expect(deletePackageComments(store, [{ commentId: String(STRIPE) }])).toBe(true);
    // `top` is live, so there is no stripe id above it. `STRIPE` was seen, so it stays taken.
    expect(add(store)).toBe(String(STRIPE + ACTOR_ID_STRIPE));
  });

  test('an add in a header story does not take the id of a deleted body comment', () => {
    const store = openStore({ comments: [STRIPE], header: true });
    expect(deletePackageComments(store, [{ commentId: String(STRIPE) }])).toBe(true);
    expect(add(store, { kind: 'headerFooter', rId: 'rIdH' })).toBe(
      String(STRIPE + ACTOR_ID_STRIPE)
    );
  });
});
