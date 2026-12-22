/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The editor can live in another window. The search for an actions button waits for frames of the
// window that shows the button, because a hidden opener draws none.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { restoreCommentActions } from '../review/comment-actions-menu.ts';

const openerFrames = window.requestAnimationFrame;
afterEach(() => {
  window.requestAnimationFrame = openerFrames;
  document.body.replaceChildren();
});

function requestsFor(...keys: string[]) {
  const pending = new Set(keys);
  return {
    pending,
    focusRequested: (key: string) => pending.has(key),
    takeFocus: (key: string) => pending.delete(key),
  };
}

test('the button of the host window takes focus on frames of that window', () => {
  const frame = document.createElement('iframe');
  document.body.append(frame);
  const host = frame.contentWindow!;
  const doc = host.document;
  const rail = doc.createElement('div');
  rail.dataset.testid = 'review-rail';
  const [first, second] = ['comment-1', 'comment-2'].map((key) => {
    const button = doc.createElement('button');
    button.dataset.testid = 'review-comment-actions';
    button.dataset.commentKey = key;
    rail.append(button);
    return button;
  });
  doc.body.append(rail);
  const queue: FrameRequestCallback[] = [];
  host.requestAnimationFrame = (callback) => queue.push(callback);
  window.requestAnimationFrame = () => {
    throw new Error('the opener must not supply the frame');
  };
  const requests = requestsFor('second');

  restoreCommentActions(first!, 'comment-1', 'first', requests);
  expect(queue).toHaveLength(0);

  restoreCommentActions(second!, 'comment-2', 'second', requests);
  while (queue.length > 0) queue.shift()!(0);
  expect(doc.activeElement).toBe(second!);
  expect(document.activeElement).not.toBe(second!);
  expect(requests.pending.size).toBe(0);
});
