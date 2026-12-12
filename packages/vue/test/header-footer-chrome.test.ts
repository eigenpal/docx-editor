import { afterEach, describe, expect, test } from 'bun:test';
import { h } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance, MeasurementUnit } from '@docx-editor.dev/core/editor';
import { DocxEditorHeaderFooterChrome } from '../src/editor/DocxEditorHeaderFooter.tsx';
import { pressCancelledPages } from './helpers/cancelled-press.ts';
import { flush, mountEditorTree } from './helpers/mount.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

function docxWithHeader(headerText = 'Hdr', sectionProperties = ''): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rId10" Type="${R}/header" Target="header1.xml"/>` +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
        p('Body') +
        `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId10"/>${sectionProperties}</w:sectPr></w:pPr></w:p>` +
        '<w:sectPr/></w:body></w:document>'
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${p(headerText)}</w:hdr>`),
  });
}

function mountChrome(source: Uint8Array, rootProps: Record<string, unknown> = {}) {
  return mountEditorTree(
    () => [],
    source,
    () => [h(DocxEditorHeaderFooterChrome)],
    undefined,
    rootProps
  );
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('DocxEditorHeaderFooterChrome', () => {
  test('hidden until a furniture scope opens', async () => {
    const mounted = mountChrome(docxWithHeader());
    try {
      await flush();
      expect(mounted.container.querySelector('[data-testid="docx-hf-chrome"]')).toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  test('shows the active region after editHeaderFooter', async () => {
    const mounted = mountChrome(docxWithHeader());
    try {
      await flush();
      const editor = mounted.editor();
      const opened = editor.exec({ type: 'editHeaderFooter', position: 'header' });
      expect(opened.ok).toBe(true);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await flush();
      const chrome = mounted.container.querySelector(
        '[data-testid="docx-hf-chrome"]'
      ) as HTMLElement;
      expect(chrome).toBeTruthy();
      expect(chrome.style.visibility).toBe('visible');
      expect(chrome.style.left).toMatch(/px$/);
      expect(chrome.style.top).toMatch(/px$/);
      expect(chrome.style.width).toMatch(/px$/);
      expect(chrome.textContent).toContain('Header');
    } finally {
      mounted.unmount();
    }
  });

  test('Options opens the header menu with page field actions', async () => {
    const mounted = mountChrome(docxWithHeader());
    try {
      await flush();
      const editor = mounted.editor() as DocxEditorInstance;
      editor.exec({ type: 'editHeaderFooter', position: 'header' });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await flush();
      const trigger = [...mounted.container.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Options')
      ) as HTMLButtonElement | null;
      expect(trigger).toBeTruthy();
      trigger?.click();
      await flush();
      const menuItem = [...mounted.container.querySelectorAll('button[role="menuitem"]')].find(
        (button) => button.textContent?.includes('Insert current page number')
      ) as HTMLButtonElement | null;
      expect(menuItem?.disabled).toBe(false);
    } finally {
      mounted.unmount();
    }
  });

  test('unlink and link close the options menu and keep the header open', async () => {
    const mounted = mountChrome(docxWithHeader());
    try {
      await flush();
      const editor = mounted.editor() as DocxEditorInstance;
      editor.exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 1 });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await flush();
      const button = (label: string) =>
        [...mounted.container.querySelectorAll('button')].find((item) =>
          item.textContent?.includes(label)
        ) as HTMLButtonElement;
      const menu = () => mounted.container.querySelector('.docx-hf-chrome__options-menu');
      button('Options').click();
      await flush();
      button('Unlink from previous').click();
      await flush();
      expect(menu()).toBeNull();
      expect(editor.getHeaderFooterState()?.inherited).toBe(false);
      expect(document.activeElement).toBe(mounted.container.querySelector('.docx-pages'));

      button('Options').click();
      await flush();
      button('Link to previous').click();
      await flush();
      expect(menu()).toBeNull();
      expect(editor.getHeaderFooterState()?.inherited).toBe(false);
      button('Yes').click();
      await flush();
      expect(editor.getHeaderFooterState()?.inherited).toBe(true);
      expect(editor.snapshot().scope?.kind).toBe('headerFooter');
    } finally {
      mounted.unmount();
    }
  });

  test('Escape closes only the options menu; the next Escape leaves the header', async () => {
    const mounted = mountChrome(docxWithHeader());
    try {
      await flush();
      const editor = mounted.editor() as DocxEditorInstance;
      editor.exec({ type: 'editHeaderFooter', position: 'header' });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await flush();
      const pages = mounted.container.querySelector('.docx-pages') as HTMLElement;
      const menu = () => mounted.container.querySelector('.docx-hf-chrome__options-menu');
      const escape = () =>
        pages.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
        );
      (
        [...mounted.container.querySelectorAll('button')].find((item) =>
          item.textContent?.includes('Options')
        ) as HTMLButtonElement
      ).click();
      await flush();
      expect(menu()).not.toBeNull();
      escape();
      await flush();
      expect(menu()).toBeNull();
      expect(editor.snapshot().scope?.kind).toBe('headerFooter');
      escape();
      await flush();
      expect(editor.getHeaderFooterState()).toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  test('the open options menu takes focus; arrows move, Tab closes and types nothing', async () => {
    const mounted = mountChrome(docxWithHeader());
    try {
      await flush();
      const editor = mounted.editor() as DocxEditorInstance;
      editor.exec({ type: 'editHeaderFooter', position: 'header' });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await flush();
      const header = () => mounted.container.querySelector('[data-docx-hf]')?.textContent;
      const original = header();
      const key = (name: string) =>
        (document.activeElement as HTMLElement).dispatchEvent(
          new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })
        );
      const focused = () => (document.activeElement as HTMLElement).textContent;
      (
        [...mounted.container.querySelectorAll('button')].find((item) =>
          item.textContent?.includes('Options')
        ) as HTMLButtonElement
      ).click();
      await flush();
      expect(focused()).toBe('Insert current page number');
      key('ArrowDown');
      expect(focused()).toBe('Insert total page count');
      key('ArrowUp');
      key('ArrowUp');
      expect(focused()).toBe('Close');
      key('Home');
      expect(focused()).toBe('Insert current page number');
      key('Tab');
      await flush();
      expect(mounted.container.querySelector('.docx-hf-chrome__options-menu')).toBeNull();
      expect(document.activeElement).toBe(mounted.container.querySelector('.docx-pages'));
      expect(editor.snapshot().scope?.kind).toBe('headerFooter');
      expect(header()).toBe(original);
    } finally {
      mounted.unmount();
    }
  });

  test('ArrowUp on the trigger opens at the last row; Enter toggles a checkbox row', async () => {
    const mounted = mountChrome(docxWithHeader());
    try {
      await flush();
      const editor = mounted.editor() as DocxEditorInstance;
      editor.exec({ type: 'editHeaderFooter', position: 'header' });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await flush();
      const trigger = [...mounted.container.querySelectorAll('button')].find((item) =>
        item.textContent?.includes('Options')
      ) as HTMLButtonElement;
      trigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })
      );
      await flush();
      expect((document.activeElement as HTMLElement).textContent).toBe('Close');
      const row = mounted.container.querySelector(
        'input[role="menuitemcheckbox"]'
      ) as HTMLInputElement;
      row.focus();
      const sent: unknown[] = [];
      const exec = editor.exec.bind(editor);
      editor.exec = ((command: Parameters<typeof exec>[0]) => {
        sent.push(command);
        return exec(command);
      }) as typeof editor.exec;
      row.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      );
      await flush();
      expect(sent).toEqual([{ type: 'setHeaderFooterOptions', titlePage: true }]);
    } finally {
      mounted.unmount();
    }
  });

  test('Escape in a distance field closes the menu and returns to the header', async () => {
    const mounted = mountChrome(docxWithHeader());
    try {
      await flush();
      const editor = mounted.editor() as DocxEditorInstance;
      editor.exec({ type: 'editHeaderFooter', position: 'header' });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await flush();
      (
        [...mounted.container.querySelectorAll('button')].find((item) =>
          item.textContent?.includes('Options')
        ) as HTMLButtonElement
      ).click();
      await flush();
      const field = mounted.container.querySelector(
        'input[aria-label="Header distance from edge"]'
      ) as HTMLInputElement;
      field.focus();
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      );
      await flush();
      expect(mounted.container.querySelector('.docx-hf-chrome__options-menu')).toBeNull();
      expect(editor.snapshot().scope?.kind).toBe('headerFooter');
      expect(document.activeElement).toBe(mounted.container.querySelector('.docx-pages'));
    } finally {
      mounted.unmount();
    }
  });

  test('Link to previous asks first; No and Escape keep the own header', async () => {
    const mounted = mountChrome(docxWithHeader());
    try {
      await flush();
      const editor = mounted.editor() as DocxEditorInstance;
      editor.exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 1 });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await flush();
      editor.exec({ type: 'unlinkHeaderFooterFromPrevious' });
      await flush();
      const button = (label: string) =>
        [...document.querySelectorAll('button')].find(
          (item) => item.textContent?.trim() === label
        ) as HTMLButtonElement;
      const dialog = () => document.querySelector('[data-docx-dialog="headerFooterLink"]');
      const openConfirm = async () => {
        button('Options').click();
        await flush();
        button('Link to previous').click();
        await flush();
      };
      await openConfirm();
      const shown = dialog() as HTMLElement;
      expect(shown.getAttribute('role')).toBe('alertdialog');
      expect(document.getElementById(shown.getAttribute('aria-describedby')!)?.textContent).toBe(
        'Delete this header and use the header of the previous section?'
      );
      expect(document.activeElement).toBe(button('Yes'));
      button('No').click();
      await flush();
      expect(dialog()).toBeNull();
      expect(editor.getHeaderFooterState()?.inherited).toBe(false);

      await openConfirm();
      (dialog() as HTMLElement).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      );
      await flush();
      expect(dialog()).toBeNull();
      expect(editor.getHeaderFooterState()?.inherited).toBe(false);
      expect(editor.snapshot().scope?.kind).toBe('headerFooter');
    } finally {
      mounted.unmount();
    }
  });

  test('a refused link keeps the dialog open with the translated reason', async () => {
    const mounted = mountChrome(docxWithHeader());
    try {
      await flush();
      const editor = mounted.editor() as DocxEditorInstance;
      editor.exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 1 });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await flush();
      editor.exec({ type: 'unlinkHeaderFooterFromPrevious' });
      await flush();
      const button = (label: string) =>
        [...document.querySelectorAll('button')].find(
          (item) => item.textContent?.trim() === label
        ) as HTMLButtonElement;
      button('Options').click();
      await flush();
      button('Link to previous').click();
      await flush();
      // The refusal a collaborator's pending update gives while the session waits.
      const exec = editor.exec.bind(editor);
      editor.exec = (command) =>
        command.type === 'linkHeaderFooterToPrevious'
          ? {
              ok: false,
              code: 'invalidArgs',
              reason: 'header/footer lifecycle refused: collaboration-session-not-ready',
            }
          : exec(command);
      button('Yes').click();
      await flush();
      const dialog = document.querySelector('[data-docx-dialog="headerFooterLink"]');
      expect(dialog).not.toBeNull();
      expect(dialog!.querySelector('[role="alert"]')?.textContent).toBe(
        'Waiting for the latest changes from collaborators. Try again in a moment.'
      );
      expect(editor.getHeaderFooterState()?.inherited).toBe(false);
    } finally {
      mounted.unmount();
    }
  });

  test('a press on the pages closes the options menu, although the pages cancel it', async () => {
    const mounted = mountChrome(docxWithHeader());
    try {
      await flush();
      mounted.editor().exec({ type: 'editHeaderFooter', position: 'header' });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      await flush();
      const trigger = [...mounted.container.querySelectorAll('button')].find((button) =>
        button.textContent?.includes('Options')
      ) as HTMLButtonElement;
      trigger.click();
      await flush();
      const menu = () => mounted.container.querySelector('.docx-hf-chrome__options-menu');
      expect(menu()).not.toBeNull();
      menu()!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
      await flush();
      expect(menu()).not.toBeNull();
      const event = pressCancelledPages(mounted.container);
      await flush();
      expect(event.defaultPrevented).toBe(true);
      expect(menu()).toBeNull();
    } finally {
      mounted.unmount();
    }
  });
});

// 708 twips: a distance that no two-decimal centimeter or inch value shows exactly.
const DISTANCES_708 =
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>';

describe('header and footer distances', () => {
  const HEADER = 'Header distance from edge';
  const FOOTER = 'Footer distance from edge';
  const distance = (label: string) =>
    document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;

  async function openOptions(measurementUnit: MeasurementUnit) {
    const mounted = mountChrome(docxWithHeader('Hdr', DISTANCES_708), { measurementUnit });
    await flush();
    mounted.editor().exec({ type: 'editHeaderFooter', position: 'header' });
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await flush();
    const trigger = [...mounted.container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('Options')
    ) as HTMLButtonElement;
    trigger.click();
    await flush();
    const state = () => mounted.editor().surface!.headerFooterState()!;
    return { mounted, state };
  }

  async function blur(label: string, value?: string): Promise<void> {
    const input = distance(label);
    if (value !== undefined) {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await flush();
    }
    input.dispatchEvent(new FocusEvent('blur'));
    await flush();
  }

  for (const [unit, shown, typed, twips] of [
    ['cm', '1.25', '2', 1134],
    ['inch', '0.49', '1', 1440],
  ] as const) {
    test(`${unit}: a blur without an edit writes nothing`, async () => {
      const { mounted, state } = await openOptions(unit);
      try {
        expect(distance(HEADER).value).toBe(shown);
        expect(distance(FOOTER).value).toBe(shown);
        await blur(HEADER);
        await blur(FOOTER);
        expect(state().headerDistanceTwips).toBe(708);
        expect(state().footerDistanceTwips).toBe(708);
      } finally {
        mounted.unmount();
      }
    });

    test(`${unit}: an edit writes the typed length`, async () => {
      const { mounted, state } = await openOptions(unit);
      try {
        await blur(HEADER, typed);
        expect(state().headerDistanceTwips).toBe(twips);
        expect(state().footerDistanceTwips).toBe(708);
        await blur(FOOTER, typed);
        expect(state().footerDistanceTwips).toBe(twips);
      } finally {
        mounted.unmount();
      }
    });
  }

  test('a negative length writes a zero distance', async () => {
    const { mounted, state } = await openOptions('cm');
    try {
      await blur(HEADER, '-1');
      expect(state().headerDistanceTwips).toBe(0);
      expect(distance(HEADER).value).toBe('0');
    } finally {
      mounted.unmount();
    }
  });

  test('a cleared field writes nothing on blur', async () => {
    const { mounted, state } = await openOptions('cm');
    try {
      await blur(HEADER, '');
      expect(state().headerDistanceTwips).toBe(708);
    } finally {
      mounted.unmount();
    }
  });

  test('a cleared field keeps the empty text while edited and shows the stored length on blur', async () => {
    const { mounted, state } = await openOptions('cm');
    try {
      const type = async (value: string) => {
        distance(HEADER).value = value;
        distance(HEADER).dispatchEvent(new Event('input', { bubbles: true }));
        await flush();
      };
      await type('2');
      await type('');
      expect(distance(HEADER).value).toBe('');
      await blur(HEADER);
      expect(distance(HEADER).value).toBe('1.25');
      expect(state().headerDistanceTwips).toBe(708);
    } finally {
      mounted.unmount();
    }
  });

  test('Enter writes the length, closes the menu, and returns focus to the header', async () => {
    const { mounted, state } = await openOptions('cm');
    try {
      distance(HEADER).focus();
      distance(HEADER).value = '2';
      distance(HEADER).dispatchEvent(new Event('input', { bubbles: true }));
      await flush();
      distance(HEADER).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      );
      await flush();
      expect(state().headerDistanceTwips).toBe(1134);
      expect(distance(HEADER)).toBeNull();
      const pages = mounted.container.querySelector('.docx-pages');
      expect(pages).not.toBeNull();
      expect(document.activeElement).toBe(pages);
      expect(mounted.editor().snapshot().scope?.kind).toBe('headerFooter');
    } finally {
      mounted.unmount();
    }
  });
});
