// The Allow font access button of the font notice, in `localFonts: 'read'` mode.
//
// What these pin down: the bar offers the button only while the reader can still allow font
// access, also for a document whose only fonts without a file come from the computer; a click
// asks the browser once, and the state that comes back hides the button; `fontAccessButton`
// hides it; other modes never show it; and a custom notice gets the state and the request.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { docx } from '../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { DocxEditor } from '../src/components/DocxEditor.tsx';
import type { DocxEditorFontNoticeContext } from '../src/editor/DocxEditorFontNotice.tsx';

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
  cleanup();
  delete (window as unknown as { queryLocalFonts?: unknown }).queryLocalFonts;
  if (originalPermissions) Object.defineProperty(navigator, 'permissions', originalPermissions);
  else delete (navigator as unknown as { permissions?: unknown }).permissions;
});

/** Lets font resolution and the permission query finish. */
async function settle(): Promise<void> {
  for (let tick = 0; tick < 30; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe('Allow font access button', () => {
  test('offers access for installed fonts, and a click asks the browser once', async () => {
    const { container } = render(<DocxEditor document={INSTALLED} fonts={[]} localFonts="read" />);
    await settle();
    expect(container.querySelector(BAR)?.textContent).toContain(
      "Allow access to the fonts on this device to keep this document's line and page breaks."
    );
    const allow = container.querySelector<HTMLElement>(ALLOW)!;
    expect(allow.textContent).toBe('Allow font access');
    // A press on chrome does not take the caret from the page.
    expect(fireEvent.mouseDown(allow)).toBe(false);
    fireEvent.click(allow);
    await settle();
    expect(prompts).toBe(1);
    expect(container.querySelector(ALLOW)).toBeNull();
    expect(container.querySelector(BAR)).toBeNull();
  });

  test('sits next to Dismiss on the substitution bar, and goes after a denial', async () => {
    answer = 'denied';
    const { container } = render(<DocxEditor document={MIXED} fonts={[]} localFonts="read" />);
    await settle();
    expect(container.querySelector(BAR)?.textContent).toContain('Definitely Missing Typeface');
    expect([...container.querySelectorAll(`${BAR} button`)].map((b) => b.textContent)).toEqual([
      'Allow font access',
      'Dismiss',
    ]);
    fireEvent.click(container.querySelector<HTMLElement>(ALLOW)!);
    await settle();
    expect(prompts).toBe(1);
    expect(container.querySelector(ALLOW)).toBeNull();
    expect(container.querySelector(BAR)?.textContent).toContain('Definitely Missing Typeface');
  });

  test('fontAccessButton={false} hides it, and the bar for installed fonts with it', async () => {
    const hidden = { fontAccessButton: false };
    const mixed = render(
      <DocxEditor document={MIXED} fonts={[]} localFonts="read" fontNotice={hidden} />
    );
    await settle();
    expect(mixed.container.querySelector(BAR)).not.toBeNull();
    expect(mixed.container.querySelector(ALLOW)).toBeNull();
    cleanup();
    const installed = render(
      <DocxEditor document={INSTALLED} fonts={[]} localFonts="read" fontNotice={hidden} />
    );
    await settle();
    expect(installed.container.querySelector(BAR)).toBeNull();
  });

  test('other modes never show it, and never ask', async () => {
    for (const localFonts of ['detect', 'off'] as const) {
      const { container } = render(
        <DocxEditor document={MIXED} fonts={[]} localFonts={localFonts} />
      );
      await settle();
      expect(container.querySelector(ALLOW)).toBeNull();
      cleanup();
    }
    const detect = render(<DocxEditor document={INSTALLED} fonts={[]} localFonts="detect" />);
    await settle();
    expect(detect.container.querySelector(BAR)).toBeNull();
    expect(prompts).toBe(0);
  });

  test('a custom notice gets the installed fonts, the state, and the request', async () => {
    const seen: DocxEditorFontNoticeContext[] = [];
    const { container } = render(
      <DocxEditor
        document={INSTALLED}
        fonts={[]}
        localFonts="read"
        renderFontNotice={(context) => {
          seen.push(context);
          return (
            <button
              type="button"
              data-testid="mine"
              onClick={() => void context.requestFontAccess()}
            >
              {`${context.fontAccess}:${context.installedFonts.join('|')}`}
            </button>
          );
        }}
      />
    );
    await settle();
    const mine = container.querySelector<HTMLElement>('[data-testid="mine"]')!;
    expect(mine.textContent).toBe('prompt:Georgia');
    expect(seen.at(-1)!.fonts).toEqual([]);
    fireEvent.click(mine);
    await settle();
    expect(prompts).toBe(1);
    expect(container.querySelector('[data-testid="mine"]')).toBeNull();
  });

  test('a dismissed bar stays hidden when the access state changes under it', async () => {
    answer = 'denied';
    const { container } = render(<DocxEditor document={MIXED} fonts={[]} localFonts="read" />);
    await settle();
    fireEvent.click(container.querySelector<HTMLElement>(`${ALLOW} + .docx-font-notice__dismiss`)!);
    expect(container.querySelector(BAR)).toBeNull();
    // A denial from elsewhere, such as the site settings, keeps the same message hidden.
    permission = 'denied';
    for (const listener of [...permissionListeners]) listener();
    await settle();
    expect(container.querySelector(BAR)).toBeNull();
  });

  test('after a keyboard press, focus moves to Dismiss when the button goes', async () => {
    answer = 'denied';
    const { container } = render(<DocxEditor document={MIXED} fonts={[]} localFonts="read" />);
    await settle();
    const allow = container.querySelector<HTMLElement>(ALLOW)!;
    allow.focus();
    fireEvent.click(allow);
    await settle();
    expect(container.querySelector(ALLOW)).toBeNull();
    expect(document.activeElement?.textContent).toBe('Dismiss');
  });

  test('fontAccessButton={false} keeps a custom notice to substituted families', async () => {
    let calls = 0;
    render(
      <DocxEditor
        document={INSTALLED}
        fonts={[]}
        localFonts="read"
        fontNotice={{
          fontAccessButton: false,
          children: () => {
            calls += 1;
            return null;
          },
        }}
      />
    );
    await settle();
    expect(calls).toBe(0);
  });

  test('no button when only missing families are listed: access would not help', async () => {
    const { container } = render(
      <DocxEditor document={MISSING_ONLY} fonts={[]} localFonts="read" />
    );
    await settle();
    expect(container.querySelector(BAR)?.textContent).toContain('Definitely Missing Typeface');
    expect(container.querySelector(ALLOW)).toBeNull();
  });

  test('focus that the reader moved during the request stays where it is', async () => {
    answer = 'denied';
    const { container } = render(<DocxEditor document={MIXED} fonts={[]} localFonts="read" />);
    await settle();
    const elsewhere = document.createElement('input');
    document.body.append(elsewhere);
    try {
      const allow = container.querySelector<HTMLElement>(ALLOW)!;
      allow.focus();
      fireEvent.click(allow);
      elsewhere.focus();
      await settle();
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  test('focus goes to the editor when a grant closes the bar', async () => {
    const { container } = render(<DocxEditor document={INSTALLED} fonts={[]} localFonts="read" />);
    await settle();
    const allow = container.querySelector<HTMLElement>(ALLOW)!;
    allow.focus();
    fireEvent.click(allow);
    await settle();
    expect(container.querySelector(BAR)).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(container.contains(document.activeElement)).toBe(true);
  });

  test('a dismissed request for font access shows again for the next document', async () => {
    const { container, rerender } = render(
      <DocxEditor document={INSTALLED} fonts={[]} localFonts="read" />
    );
    await settle();
    fireEvent.click(container.querySelector<HTMLElement>(`${ALLOW} + .docx-font-notice__dismiss`)!);
    expect(container.querySelector(BAR)).toBeNull();
    rerender(
      <DocxEditor document={docx(run('Georgia') + run('Georgia'))} fonts={[]} localFonts="read" />
    );
    await settle();
    expect(container.querySelector(ALLOW)).not.toBeNull();
  });
});
