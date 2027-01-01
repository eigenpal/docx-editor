// The pages after an edit lay out in the background, so the caret can change page some time after
// the edit. The view follows a caret that the reader still sees, and stays where it is when the
// reader scrolled away from the caret meanwhile.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { WML_NAMESPACE_URI, type OoxmlElement } from '../../store/package/ooxml-tree.ts';
import { load } from '../../layout/__tests__/anchored-drawing-test-fixtures.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../../layout/semantic-layout.ts';
import { createCaretViewFollower } from '../surface-caret-follow.ts';

const measurer = createFixedMeasurer();
const PX = 96 / 72;
/** One paragraph after `lines` lines of text, on short pages (`w:pgSz`, §17.6.13). */
function laidOut(lines: number) {
  const line = (text: string) =>
    `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="400" w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const part = load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}"><w:body>${line('caret')}${line('text').repeat(80)}` +
      '<w:sectPr><w:pgSz w:w="8000" w:h="4800"/><w:pgMar w:top="400" w:bottom="400" w:left="400" ' +
      'w:right="400" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>'
  );
  // The caret's paragraph keeps its identity and gets `lines` lines above it.
  const body = part.root.children[0] as OoxmlElement;
  const [caret, ...rest] = body.children;
  const children = [...rest.slice(0, lines), caret!, ...rest.slice(lines)];
  const root = { ...part.root, children: [{ ...body, children }] } as OoxmlElement;
  return {
    paragraphId: caret!.id,
    layout: layoutSemanticDocument({ ...part, root }, 1, { measurer }),
  };
}

const open: (() => void)[] = [];
afterEach(() => open.splice(0).forEach((close) => close()));

function follower() {
  const scroller = document.createElement('div');
  const container = document.createElement('div');
  scroller.append(container);
  document.body.append(scroller);
  open.push(() => scroller.remove());
  const pagesLayer = document.createElement('div');
  pagesLayer.tabIndex = 0;
  container.append(pagesLayer);
  pagesLayer.focus();
  let shown = laidOut(30);
  let height = 20_000;
  Object.defineProperty(scroller, 'scrollHeight', { configurable: true, get: () => height });
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 300 });
  const head = { paragraphId: shown.paragraphId, offset: 2 };
  const view = createCaretViewFollower({
    storyScopeOpen: () => false,
    selection: () => ({ anchor: head, head }),
    layout: () => shown.layout,
    measurer: () => measurer,
    preferredPageIndex: () => undefined,
    pagesLayer,
    container,
    scroller: () => scroller,
    scale: () => PX,
    scheduleRematerialize: () => undefined,
  });
  view.follow(true, 'caret');
  return {
    scroller,
    /** The document becomes shorter, and the browser moves a view that is past its end. */
    shorten(to: number) {
      height = to;
      scroller.scrollTop = Math.min(scroller.scrollTop, to - scroller.clientHeight);
    },
    /** The background layout ends with `lines` lines above the caret. */
    settle(lines: number, meanwhile?: () => void) {
      const before = shown.layout.pages.length;
      shown = laidOut(lines);
      expect(shown.layout.pages).toHaveLength(before);
      meanwhile?.();
      view.follow(false, 'caret');
    },
  };
}

test('the view follows a caret in view to its next page', () => {
  const { scroller, settle } = follower();
  const at = scroller.scrollTop;
  expect(at).toBeGreaterThan(300);
  settle(60);
  expect(scroller.scrollTop).toBeGreaterThan(at + 300);
});

test('the view stays where the reader scrolled to when the earlier layout is gone', async () => {
  const { scroller, settle } = follower();
  scroller.scrollTop = 5_000;
  settle(60);
  scroller.scrollTop = 0;
  // Give up the layout of 60 lines, which nothing holds after the next one.
  await new Promise((done) => setTimeout(done, 5));
  settle(30, () => Bun.gc(true));
  expect(scroller.scrollTop).toBe(0);
});

test('the view stays where the reader scrolled to', () => {
  const { scroller, settle } = follower();
  for (const away of [0, 5_000]) {
    scroller.scrollTop = away;
    settle(60);
    expect(scroller.scrollTop).toBe(away);
    settle(30);
    expect(scroller.scrollTop).toBe(away);
  }
});

test('the view follows a caret when the browser moved the view of a shorter document', () => {
  const { scroller, settle, shorten } = follower();
  settle(60);
  const far = scroller.scrollTop;
  shorten(far + scroller.clientHeight - 400);
  const moved = scroller.scrollTop;
  expect(moved).toBe(far - 400);
  settle(30);
  expect(scroller.scrollTop).toBeLessThan(moved);
});
