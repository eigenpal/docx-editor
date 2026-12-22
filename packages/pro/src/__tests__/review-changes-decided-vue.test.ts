/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Accept on the packaged card (Vue) reaches the editor's `reviewChangesDecided` event.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { ReviewChangesDecidedEvent } from '@docx-editor.dev/core';
import { installRailGeometry } from './review-rail-metrics-harness.ts';
import { cardOf, installViewHeight, mountedCards } from './review-rail-render-work-harness.ts';
import { mountCountingRail, settle, unmountRails } from './review-rail-render-work-vue-harness.ts';

let restore: (() => void)[] = [];
beforeAll(() => {
  restore = [installRailGeometry(), installViewHeight()];
});
afterAll(() => {
  for (const undo of restore) undo();
});
afterEach(() => unmountRails());

test('Accept on a card reports one decision (Vue)', async () => {
  const { container, editor } = await mountCountingRail();
  const events: ReviewChangesDecidedEvent[] = [];
  editor.on('reviewChangesDecided', (event) => events.push(event));
  const [key] = mountedCards(container);
  cardOf(container, key!)!.querySelector<HTMLElement>('[data-testid="review-accept"]')!.click();
  await settle();
  expect(events).toHaveLength(1);
  expect(events[0]!.changes).toMatchObject([{ key, outcome: 'accepted', requested: true }]);
  editor.exec({ type: 'undo' });
  expect(events.map(({ phase }) => phase)).toEqual(['decided', 'undone']);
});
