/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Which parents take the rule that hides a thread entry (`w15:commentEx`) with no comment.

import { describe, expect, test } from 'bun:test';
import { asLogicalId, mintLogicalId } from '../document/identity.ts';
import { journalLiveKeys, ThreadEntryView } from '../document/thread-entry-liveness.ts';
import { singletonLayout, type ChildShell } from '../document/singleton-children.ts';

const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml';
const THREAD_ROOT = asLogicalId('thread-root');
const NESTED = asLogicalId('nested-comments-ex');
const PEER_ENTRY = mintLogicalId('0123456789abcdef0123456789abcdef', 1);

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
});
