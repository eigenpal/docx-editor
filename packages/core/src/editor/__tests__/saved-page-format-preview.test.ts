import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { collectDisposedSurfaces } from './large-surface-cleanup.ts';
import { docx } from './replace-all-matches-fixture.ts';
import { body, open } from './surface-format-batch-fixtures.ts';

afterEach(collectDisposedSurfaces);

test('a later page keeps the reading font size during a long format', () => {
  using fixture = open(
    docx(body, '<w:readModeInkLockDown w:w="816" w:h="1056" w:actualPg="0" w:fontSz="200%"/>')
  );
  const { surface, container, scroller, key, revision } = fixture;
  scroller.scrollTop = 16000;
  expect(surface.currentPage('viewport')).toBeGreaterThan(10);
  key('b');
  expect(revision()).toBe(0);
  expect(container.hasAttribute('data-docx-layout-pending')).toBe(true);
  const pages = container.querySelectorAll<HTMLElement>('.docx-page');
  const later = [...pages]
    .slice(10)
    .flatMap((page) => [...page.querySelectorAll<HTMLElement>('[data-paragraph-id][data-start]')]);
  const bold = later.find((n) => /bold|700/.test(n.style.fontWeight));
  expect(bold).toBeDefined();
  expect(parseFloat(bold!.style.fontSize)).toBeCloseTo(32);
  surface.undo();
}, 20000);

test('a long format keeps compact pages together until the edit finishes', () => {
  using fixture = open(docx(body, '<w:doNotDisplayPageBoundaries/>'));
  const { surface, container, key, revision } = fixture;
  function gap() {
    const [first, second] = container.querySelectorAll<HTMLElement>('.docx-page');
    return (
      parseFloat(second!.style.top) - parseFloat(first!.style.top) - parseFloat(first!.style.height)
    );
  }
  expect(gap()).toBeCloseTo(0);
  key('b');
  expect(revision()).toBe(0);
  expect(gap()).toBeCloseTo(0);
  surface.flushPendingInput();
  expect(revision()).toBe(1);
  expect(gap()).toBeCloseTo(0);
}, 20000);
