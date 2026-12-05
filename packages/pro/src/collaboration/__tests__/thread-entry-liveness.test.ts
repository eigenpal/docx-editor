/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Which parents take the rule that hides a thread entry (`w15:commentEx`) with no comment.

import { describe, expect, test } from 'bun:test';
import { asLogicalId, mintLogicalId } from '../document/identity.ts';
import {
  journalLiveKeys,
  releasedKeys,
  sharedCommentParaIds,
  ThreadEntryView,
} from '../document/thread-entry-liveness.ts';
import type { SharedEffect } from '../document/shared-effect.ts';
import { JournalProjection } from '../document/journal-projection.ts';
import { strToU8, zipSync } from 'fflate';
import { destroyReplica, loadPackage, seedReplica } from './document-support.ts';
import { singletonLayout, type ChildShell } from '../document/singleton-children.ts';

const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const THREAD_ROOT = asLogicalId('thread-root');
const NESTED = asLogicalId('nested-comments-ex');
const PEER_ENTRY = mintLogicalId('0123456789abcdef0123456789abcdef', 1);
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const paraIdWrite = (value: string): SharedEffect =>
  ({
    kind: 'setAttribute',
    logicalId: asLogicalId('paragraph'),
    qname: { namespaceUri: W14, localName: 'paraId', prefix: 'w14' },
    value,
  }) as SharedEffect;

/** A view whose last pass hid the orphan entry `AAAAAAAA` and committed. */
function settledView(): ThreadEntryView {
  const view = new ThreadEntryView();
  view.start();
  view.begin(new Map(), [THREAD_ROOT]);
  view.noteHidden(THREAD_ROOT, [PEER_ENTRY], () => entryShell('AAAAAAAA'), false);
  view.commit();
  return view;
}

const entryShell = (key: string): ChildShell => ({
  kind: 'generic',
  namespaceUri: W15,
  localName: 'commentEx',
  key,
});
const commentsEx: ChildShell = { kind: 'generic', namespaceUri: W15, localName: 'commentsEx' };

describe('the orphan thread entry rule', () => {
  test('applies to the children of a thread part root only', () => {
    const view = new ThreadEntryView();
    view.begin(new Map(), [THREAD_ROOT]);
    expect(view.layoutFor(THREAD_ROOT)).toEqual(new Set());
    // A `w15:commentsEx` nested in another part is content: every replica shows it as it is.
    expect(view.layoutFor(NESTED)).toBeNull();
    const shellOf = () => entryShell('AAAAAAAA');
    const hidden = singletonLayout(commentsEx, [PEER_ENTRY], shellOf, view.layoutFor(NESTED));
    expect(hidden).toBeNull();
    const atRoot = singletonLayout(commentsEx, [PEER_ENTRY], shellOf, view.layoutFor(THREAD_ROOT));
    expect(atRoot?.order).toEqual([]);
  });

  test('the shown view names the hidden orphan keys for the journal', () => {
    const view = new ThreadEntryView();
    view.begin(new Map(), [THREAD_ROOT]);
    view.noteHidden(NESTED, [PEER_ENTRY], () => entryShell('BBBBBBBB'), false);
    view.noteHidden(THREAD_ROOT, [PEER_ENTRY], () => entryShell('AAAAAAAA'), false);
    view.commit();
    expect(view.shown?.orphans).toEqual(new Set(['AAAAAAAA']));
    expect(view.shown?.roots).toEqual(new Set([THREAD_ROOT]));
  });

  test('a journal reads live keys under a thread part root only, with the entries it creates', () => {
    const view = new ThreadEntryView();
    view.begin(new Map(), [THREAD_ROOT]);
    view.commit();
    const created = new Map([[asLogicalId('created'), 'CCCCCCCC']]);
    const liveKeys = journalLiveKeys(() => view.shown, created);
    expect(liveKeys(THREAD_ROOT)).toEqual(new Set(['CCCCCCCC']));
    expect(liveKeys(NESTED)).toBeNull();
  });

  const NONE = (): ReadonlySet<string> => new Set();
  const keysOf = (released: ReturnType<typeof releasedKeys>) => released?.keys ?? new Set();

  test('a settled pass skips the scan for a paraId that names no hidden orphan', () => {
    const shown = settledView().read(false);
    expect(shown?.orphans).toEqual(new Set(['AAAAAAAA']));
    const unread = (): ReadonlySet<string> => {
      throw new Error('a settled pass does not read shared state');
    };
    expect(releasedKeys(shown, [paraIdWrite('BBBBBBBB')], unread)).toBeNull();
    expect(keysOf(releasedKeys(shown, [paraIdWrite('aaaaaaaa')], unread))).toEqual(
      new Set(['AAAAAAAA'])
    );
  });

  test('a pass that does not commit, or a change after it, falls back to the scan', () => {
    const view = settledView();
    // Shared state changed after the last pass: an orphan may sit there unhidden.
    const changed = view.read(true);
    expect(changed?.orphans).toBeNull();
    expect(keysOf(releasedKeys(changed, [paraIdWrite('BBBBBBBB')], NONE))).toEqual(
      new Set(['BBBBBBBB'])
    );
    // A pass that starts and fails leaves the orphan keys unknown, as the last pass shows.
    view.start();
    view.begin(new Map(), [THREAD_ROOT]);
    const failed = view.read(false);
    expect(failed?.orphans).toBeNull();
    expect(failed?.keys).toBe(changed!.keys);
    expect(keysOf(releasedKeys(failed, [paraIdWrite('BBBBBBBB')], NONE))).toEqual(
      new Set(['BBBBBBBB'])
    );
    view.commit();
    expect(view.read(false)?.orphans).toEqual(new Set(['AAAAAAAA']));
  });

  test('the fallback keeps the entry of a comment that arrived after the last pass', () => {
    // The last pass showed no comment `DDDDDDDD`; shared state holds it now, with its entry.
    const stale = settledView().read(true);
    expect(stale?.keys.has('DDDDDDDD')).toBe(false);
    const now = (): ReadonlySet<string> => new Set(['DDDDDDDD']);
    expect(releasedKeys(stale, [paraIdWrite('DDDDDDDD')], now)).toBeNull();
    const mixed = releasedKeys(stale, [paraIdWrite('DDDDDDDD'), paraIdWrite('BBBBBBBB')], now);
    expect(mixed?.keys).toEqual(new Set(['BBBBBBBB']));
    // The scan decides each entry with the comments of shared state, not the stale set.
    expect(mixed?.live).toEqual(new Set(['DDDDDDDD']));
  });

  test('the fallback reads every comment record that shared state holds', async () => {
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
    const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
    const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const remark = (id: string, paraIds: readonly string[]): string =>
      `<w:comment w:id="${id}" w:author="Reviewer">` +
      paraIds
        .map((paraId) => `<w:p w14:paraId="${paraId}"><w:r><w:t>x</w:t></w:r></w:p>`)
        .join('') +
      '</w:comment>';
    const replica = await seedReplica(
      loadPackage(
        zipSync({
          '[Content_Types].xml': strToU8(
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
              `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
              `<Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/>` +
              `<Override PartName="/word/comments.xml" ContentType="${MAIN}.comments+xml"/>` +
              '</Types>'
          ),
          '_rels/.rels': strToU8(
            `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}/officeDocument" Target="word/document.xml"/></Relationships>`
          ),
          'word/_rels/document.xml.rels': strToU8(
            `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}/comments" Target="comments.xml"/></Relationships>`
          ),
          'word/document.xml': strToU8(
            `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>Alpha</w:t></w:r></w:p></w:body></w:document>`
          ),
          'word/comments.xml': strToU8(
            `<w:comments xmlns:w="${W}" xmlns:w14="${W14}">` +
              remark('1', ['0A0A0A0A', '1111aaaa']) +
              `<w:customXml w:element="wrap">${remark('2', ['22222222'])}</w:customXml>` +
              '</w:comments>'
          ),
        })
      )
    );
    try {
      const live = sharedCommentParaIds(replica.registry, new JournalProjection(replica.registry));
      // Every paragraph of each comment, wrapped or not, upper-cased as an entry key is. A
      // larger set than the comments' own paraIds only stops a deletion.
      expect(live).toEqual(new Set(['0A0A0A0A', '1111AAAA', '22222222']));
      const stale = settledView().read(true);
      const now = () => live;
      expect(releasedKeys(stale, [paraIdWrite('22222222')], now)).toBeNull();
    } finally {
      destroyReplica(replica);
    }
  });
});
