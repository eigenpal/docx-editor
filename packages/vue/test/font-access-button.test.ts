// The Allow font access button of the font notice, in `localFonts: 'read'` mode. The twin of
// the React suite: the bar offers the button only while the reader can still allow font
// access, also for a document whose only fonts without a file come from the computer; a click
// asks the browser once, and the state that comes back hides the button; `fontAccessButton`
// hides it; other modes never show it; and the slot gets the state and the request.

import './dom-setup.ts';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { h } from 'vue';
import type { DocxEditorFontNoticeContext } from '../src/editor/DocxEditorFontNotice';
import { docx } from './helpers/fixtures';
import { flush, mountSugarAsync, nextTick } from './helpers/mount';

const run = (family: string) =>
  `<w:p><w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/></w:rPr>` +
  '<w:t>text</w:t></w:r></w:p>';
/** Georgia has no font file, and this computer has it installed. */
const INSTALLED = docx(run('Georgia'));
/** One family that nothing supplies. */
const MISSING_ONLY = docx(run('Definitely Missing Typeface'));
/** One family that nothing supplies, and Georgia. */
const MIXED = docx(run('Definitely Missing Typeface') + run('Georgia'));
const BAR = '.docx-font-notice';
const ALLOW = '.docx-font-notice__allow';
const MINE = '[data-testid="mine"]';

// A canvas where a stack that names Georgia measures wider: the probe finds it installed.
const originalGetContext = HTMLCanvasElement.prototype.getContext;
beforeAll(() => {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = function getContext(
    kind: string
  ) {
    if (kind !== '2d') return null;
    const context = {
      font: '',
      measureText: (text: string) => ({
        width: text.length * (context.font.includes('"Georgia"') ? 11 : 10),
      }),
    };
    return context;
  };
});
afterAll(() => {
  (HTMLCanvasElement.prototype as { getContext: unknown }).getContext = originalGetContext;
});

/** The Local Font Access API of a Chromium browser. The prompt answers with `answer`. */
let permission: 'prompt' | 'granted' | 'denied' = 'prompt';
let answer: 'granted' | 'denied' = 'granted';
let prompts = 0;
const permissionListeners = new Set<() => void>();
const status = {
  get state() {
    return permission;
  },
  addEventListener: (_type: string, listener: () => void) => permissionListeners.add(listener),
  removeEventListener: (_type: string, listener: () => void) =>
    permissionListeners.delete(listener),
};
const originalPermissions = Object.getOwnPropertyDescriptor(navigator, 'permissions');
beforeEach(() => {
  permission = 'prompt';
  answer = 'granted';
  prompts = 0;
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  Object.defineProperty(window, 'queryLocalFonts', {
    configurable: true,
    value: async () => {
      if (permission === 'prompt') {
        prompts += 1;
        permission = answer;
        for (const listener of [...permissionListeners]) listener();
      }
      return [];
    },
  });
  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: { query: async () => status },
  });
});
afterEach(() => {
  document.body.innerHTML = '';
  delete (window as unknown as { queryLocalFonts?: unknown }).queryLocalFonts;
  if (originalPermissions) Object.defineProperty(navigator, 'permissions', originalPermissions);
  else delete (navigator as unknown as { permissions?: unknown }).permissions;
});

/** Lets font resolution and the permission query finish. */
async function settle(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await flush();
    await nextTick();
  }
}

describe('Allow font access button', () => {
  test('offers access for installed fonts, and a click asks the browser once', async () => {
    const view = await mountSugarAsync({ document: INSTALLED, fonts: [], localFonts: 'read' });
    await settle();
    expect(view.container.querySelector(BAR)?.textContent).toContain(
      "Allow access to the fonts on this device to keep this document's line and page breaks."
    );
    const allow = view.container.querySelector<HTMLElement>(ALLOW)!;
    expect(allow.textContent).toBe('Allow font access');
    // A press on chrome does not take the caret from the page.
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    expect(allow.dispatchEvent(press)).toBe(false);
    allow.click();
    await settle();
    expect(prompts).toBe(1);
    expect(view.container.querySelector(ALLOW)).toBeNull();
    expect(view.container.querySelector(BAR)).toBeNull();
  });

  test('sits next to Dismiss on the substitution bar, and goes after a denial', async () => {
    answer = 'denied';
    const view = await mountSugarAsync({ document: MIXED, fonts: [], localFonts: 'read' });
    await settle();
    expect(view.container.querySelector(BAR)?.textContent).toContain('Definitely Missing Typeface');
    expect([...view.container.querySelectorAll(`${BAR} button`)].map((b) => b.textContent)).toEqual(
      ['Allow font access', 'Dismiss']
    );
    view.container.querySelector<HTMLElement>(ALLOW)!.click();
    await settle();
    expect(prompts).toBe(1);
    expect(view.container.querySelector(ALLOW)).toBeNull();
    expect(view.container.querySelector(BAR)?.textContent).toContain('Definitely Missing Typeface');
  });

  test('fontAccessButton false hides it, and the bar for installed fonts with it', async () => {
    const hidden = { fontAccessButton: false };
    const mixed = await mountSugarAsync({
      document: MIXED,
      fonts: [],
      localFonts: 'read',
      fontNotice: hidden,
    });
    await settle();
    expect(mixed.container.querySelector(BAR)).not.toBeNull();
    expect(mixed.container.querySelector(ALLOW)).toBeNull();
    document.body.innerHTML = '';
    const installed = await mountSugarAsync({
      document: INSTALLED,
      fonts: [],
      localFonts: 'read',
      fontNotice: hidden,
    });
    await settle();
    expect(installed.container.querySelector(BAR)).toBeNull();
  });

  test('other modes never show it, and never ask', async () => {
    for (const localFonts of ['detect', 'off']) {
      const view = await mountSugarAsync({ document: MIXED, fonts: [], localFonts });
      await settle();
      expect(view.container.querySelector(ALLOW)).toBeNull();
      document.body.innerHTML = '';
    }
    const detect = await mountSugarAsync({ document: INSTALLED, fonts: [], localFonts: 'detect' });
    await settle();
    expect(detect.container.querySelector(BAR)).toBeNull();
    expect(prompts).toBe(0);
  });

  test('the slot gets the installed fonts, the state, and the request', async () => {
    const seen: DocxEditorFontNoticeContext[] = [];
    const slot = (context: DocxEditorFontNoticeContext) => {
      seen.push(context);
      return h(
        'button',
        {
          type: 'button',
          'data-testid': 'mine',
          onClick: () => void context.requestFontAccess(),
        },
        `${context.fontAccess}:${context.installedFonts.join('|')}`
      );
    };
    const view = await mountSugarAsync(
      { document: INSTALLED, fonts: [], localFonts: 'read' },
      { fontNotice: slot as unknown as () => ReturnType<typeof h> }
    );
    await settle();
    const mine = view.container.querySelector<HTMLElement>(MINE)!;
    expect(mine.textContent).toBe('prompt:Georgia');
    expect(seen.at(-1)!.fonts).toEqual([]);
    mine.click();
    await settle();
    expect(prompts).toBe(1);
    expect(view.container.querySelector(MINE)).toBeNull();
  });

  test('a dismissed bar stays hidden when the access state changes under it', async () => {
    answer = 'denied';
    const view = await mountSugarAsync({ document: MIXED, fonts: [], localFonts: 'read' });
    await settle();
    view.container.querySelector<HTMLElement>(`${ALLOW} + .docx-font-notice__dismiss`)!.click();
    await settle();
    expect(view.container.querySelector(BAR)).toBeNull();
    // A denial from elsewhere, such as the site settings, keeps the same message hidden.
    permission = 'denied';
    for (const listener of [...permissionListeners]) listener();
    await settle();
    expect(view.container.querySelector(BAR)).toBeNull();
  });

  test('after a keyboard press, focus moves to Dismiss when the button goes', async () => {
    answer = 'denied';
    const view = await mountSugarAsync({ document: MIXED, fonts: [], localFonts: 'read' });
    await settle();
    const allow = view.container.querySelector<HTMLElement>(ALLOW)!;
    allow.focus();
    allow.click();
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(view.container.querySelector(ALLOW)).toBeNull();
    expect(document.activeElement?.textContent).toBe('Dismiss');
  });

  test('fontAccessButton false keeps a custom notice to substituted families', async () => {
    let calls = 0;
    await mountSugarAsync({
      document: INSTALLED,
      fonts: [],
      localFonts: 'read',
      fontNotice: {
        fontAccessButton: false,
        children: () => {
          calls += 1;
          return [];
        },
      },
    });
    await settle();
    expect(calls).toBe(0);
  });

  test('no button when only missing families are listed: access would not help', async () => {
    const view = await mountSugarAsync({ document: MISSING_ONLY, fonts: [], localFonts: 'read' });
    await settle();
    expect(view.container.querySelector(BAR)?.textContent).toContain('Definitely Missing Typeface');
    expect(view.container.querySelector(ALLOW)).toBeNull();
  });

  test('focus that the reader moved during the request stays where it is', async () => {
    answer = 'denied';
    const view = await mountSugarAsync({ document: MIXED, fonts: [], localFonts: 'read' });
    await settle();
    const elsewhere = document.createElement('input');
    document.body.append(elsewhere);
    const allow = view.container.querySelector<HTMLElement>(ALLOW)!;
    allow.focus();
    allow.click();
    elsewhere.focus();
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(document.activeElement).toBe(elsewhere);
  });

  test('focus goes to the editor when a grant closes the bar', async () => {
    const view = await mountSugarAsync({ document: INSTALLED, fonts: [], localFonts: 'read' });
    await settle();
    const allow = view.container.querySelector<HTMLElement>(ALLOW)!;
    allow.focus();
    allow.click();
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(view.container.querySelector(BAR)).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(view.container.contains(document.activeElement)).toBe(true);
  });

  test('a dismissed request for font access shows again for the next document', async () => {
    const view = await mountSugarAsync({ document: INSTALLED, fonts: [], localFonts: 'read' });
    await settle();
    view.container.querySelector<HTMLElement>(`${ALLOW} + .docx-font-notice__dismiss`)!.click();
    await settle();
    expect(view.container.querySelector(BAR)).toBeNull();
    view.editor().load(docx(run('Georgia') + run('Georgia')));
    await settle();
    expect(view.container.querySelector(ALLOW)).not.toBeNull();
  });
});
