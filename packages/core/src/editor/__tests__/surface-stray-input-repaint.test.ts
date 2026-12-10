// Without a browser proofing module, a write into the pages with no `beforeinput` repaints the
// pages from the document. Input that belongs to another lane does not.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { bindStrayInputRepaint } from '../surface-stray-input-repaint.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function mount(composing = false) {
  const pages = document.createElement('div');
  pages.className = 'docx-pages';
  pages.contentEditable = 'true';
  document.body.append(pages);
  let repaints = 0;
  const lane = bindStrayInputRepaint({
    pages,
    isComposing: () => composing,
    repaint: () => (repaints += 1),
  });
  const fire = (target: EventTarget, init: InputEventInit) =>
    target.dispatchEvent(new InputEvent('input', { bubbles: true, ...init }));
  return { pages, lane, fire, repaints: () => repaints };
}

let mounted: ReturnType<typeof mount> | null = null;
afterEach(() => {
  mounted?.lane.destroy();
  mounted?.pages.remove();
  mounted = null;
});

describe('bindStrayInputRepaint', () => {
  test('repaints a text input with no beforeinput, and a synthetic input', () => {
    mounted = mount();
    mounted.fire(mounted.pages, { inputType: 'insertText', data: 'x' });
    mounted.fire(mounted.pages, {});
    expect(mounted.repaints()).toBe(2);
  });

  test('leaves an input after a beforeinput in the same task to the surface', async () => {
    mounted = mount();
    mounted.pages.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'insertText', data: 'x' })
    );
    mounted.fire(mounted.pages, { inputType: 'insertText', data: 'x' });
    expect(mounted.repaints()).toBe(0);
    // The beforeinput is forgotten after its task.
    mounted.pages.dispatchEvent(
      new InputEvent('beforeinput', { inputType: 'insertText', data: 'x' })
    );
    await sleep(5);
    mounted.fire(mounted.pages, { inputType: 'insertText', data: 'y' });
    expect(mounted.repaints()).toBe(1);
  });

  test('leaves composition input to the input method lane', async () => {
    mounted = mount();
    mounted.fire(mounted.pages, { inputType: 'insertCompositionText', data: 'a' });
    mounted.fire(mounted.pages, { inputType: 'deleteCompositionText' });
    mounted.fire(mounted.pages, { inputType: 'insertText', data: 'a', isComposing: true });
    mounted.pages.dispatchEvent(new CompositionEvent('compositionend', { data: 'a' }));
    mounted.fire(mounted.pages, { inputType: 'insertText', data: 'a' });
    expect(mounted.repaints()).toBe(0);
    await sleep(5);
    mounted.fire(mounted.pages, { inputType: 'insertText', data: 'b' });
    expect(mounted.repaints()).toBe(1);
  });

  test('does nothing while the surface composes', () => {
    mounted = mount(true);
    mounted.fire(mounted.pages, { inputType: 'insertText', data: 'x' });
    expect(mounted.repaints()).toBe(0);
  });

  test('ignores format and history input, form controls, and non-editable content', () => {
    mounted = mount();
    mounted.fire(mounted.pages, { inputType: 'formatBold' });
    mounted.fire(mounted.pages, { inputType: 'historyUndo' });
    const select = document.createElement('select');
    mounted.pages.append(select);
    mounted.fire(select, {});
    const slot = document.createElement('div');
    slot.contentEditable = 'false';
    const widget = document.createElement('span');
    slot.append(widget);
    mounted.pages.append(slot);
    mounted.fire(widget, { inputType: 'insertText', data: 'x' });
    expect(mounted.repaints()).toBe(0);
  });

  test('destroy removes the listeners', () => {
    mounted = mount();
    mounted.lane.destroy();
    mounted.fire(mounted.pages, { inputType: 'insertText', data: 'x' });
    expect(mounted.repaints()).toBe(0);
  });
});
