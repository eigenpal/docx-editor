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
  ThreadEntryView,
} from '../document/thread-entry-liveness.ts';
import type { SharedEffect } from '../document/shared-effect.ts';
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

  test('a settled pass skips the scan for a paraId that names no hidden orphan', () => {
    const shown = settledView().read(false);
    expect(shown?.orphans).toEqual(new Set(['AAAAAAAA']));
    expect(releasedKeys(shown, [paraIdWrite('BBBBBBBB')])).toEqual(new Set());
    expect(releasedKeys(shown, [paraIdWrite('aaaaaaaa')])).toEqual(new Set(['AAAAAAAA']));
  });

  test('a pass that does not commit, or a change after it, falls back to the scan', () => {
    const view = settledView();
    // Shared state changed after the last pass: an orphan may sit there unhidden.
    const changed = view.read(true);
    expect(changed?.orphans).toBeNull();
    expect(releasedKeys(changed, [paraIdWrite('BBBBBBBB')])).toEqual(new Set(['BBBBBBBB']));
    // A pass that starts and fails leaves the orphan keys unknown, as the last pass shows.
    view.start();
    view.begin(new Map(), [THREAD_ROOT]);
    const failed = view.read(false);
    expect(failed?.orphans).toBeNull();
    expect(failed?.keys).toBe(changed!.keys);
    expect(releasedKeys(failed, [paraIdWrite('BBBBBBBB')])).toEqual(new Set(['BBBBBBBB']));
    view.commit();
    expect(view.read(false)?.orphans).toEqual(new Set(['AAAAAAAA']));
  });
});
