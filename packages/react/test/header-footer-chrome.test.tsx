// Header/footer scope chrome against the real engine: overlay state, options, inserts,
// mousedown caret contract, ARIA, and selector stability.

import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance, MeasurementUnit } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorHeaderFooterChrome } from '../src/editor/DocxEditorHeaderFooter.tsx';
import { useHeaderFooterState } from '../src/editor/useHeaderFooterState.ts';
import { useScopedChromeAnchor } from '../src/editor/useScopedChromeAnchor.ts';
import { pressCancelledPages } from './cancelled-press.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

const findActiveProbe = (viewport: HTMLElement): HTMLElement | null =>
  viewport.querySelector<HTMLElement>('[data-docx-hf-active]');

function setStoryRect(node: HTMLDivElement | null, left: number, top: number, width: number): void {
  if (!node) return;
  node.getBoundingClientRect = () => {
    const viewport = node.closest<HTMLElement>('.docx-editor__scroll-container');
    return rect(left - (viewport?.scrollLeft ?? 0), top - (viewport?.scrollTop ?? 0), width, 30);
  };
}

function AnchorProbe({
  active,
  clientLeft = 0,
  clientTop = 0,
  renders,
}: {
  active: 'first' | 'second';
  clientLeft?: number;
  clientTop?: number;
  renders?: { count: number };
}): ReactNode {
  if (renders) renders.count += 1;
  const anchor = useScopedChromeAnchor(findActiveProbe, 'story-label');
  return (
    <div
      className="docx-editor__scroll-container"
      ref={(node) => {
        if (!node) return;
        node.getBoundingClientRect = () => rect(0, 0, 800, 600);
        Object.defineProperty(node, 'clientWidth', { value: 800, configurable: true });
        Object.defineProperty(node, 'clientLeft', { value: clientLeft, configurable: true });
        Object.defineProperty(node, 'clientTop', { value: clientTop, configurable: true });
      }}
    >
      <div className="docx-paginated-surface">
        {active === 'first' ? (
          <div
            key="first"
            data-docx-hf-active=""
            ref={(node) => setStoryRect(node, 120, 80, 500)}
          />
        ) : (
          <div
            key="second"
            data-docx-hf-active=""
            ref={(node) => setStoryRect(node, 420, 280, 320)}
          />
        )}
      </div>
      <div ref={anchor.ref} data-testid="anchor-probe" style={anchor.style} />
    </div>
  );
}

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
        '<Relationship Id="rId10" Type="' +
        R +
        '/header" Target="header1.xml"/>' +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
        p('body') +
        `<w:sectPr><w:headerReference w:type="default" r:id="rId10"/>${sectionProperties}</w:sectPr>` +
        '</w:body></w:document>'
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${p(headerText)}</w:hdr>`),
  });
}

/** Two sections: section 2 inherits section 1's default header. */
function docxInheritedHeader(): Uint8Array {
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
        '<Relationship Id="rId10" Type="' +
        R +
        '/header" Target="header1.xml"/>' +
        '</Relationships>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
        p('sec1') +
        `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId10"/></w:sectPr></w:pPr></w:p>` +
        p('sec2') +
        '<w:sectPr/>' +
        '</w:body></w:document>'
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${p('Shared')}</w:hdr>`),
  });
}

function mountChrome(
  source: Uint8Array,
  extra?: ReactNode,
  rootProps: { measurementUnit?: MeasurementUnit; locale?: string } = {}
): { editor: () => DocxEditorInstance; view: ReturnType<typeof render> } {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={source}
      {...rootProps}
      onReady={(editor) => {
        instance = editor as DocxEditorInstance;
      }}
    >
      {extra}
      <DocxEditorViewport>
        <DocxEditorHeaderFooterChrome />
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  return { view, editor: () => instance! };
}

function SelectorProbe(): null {
  const state = useHeaderFooterState();
  (globalThis as unknown as { __hfProbe?: unknown }).__hfProbe = state;
  return null;
}

afterEach(() => {
  cleanup();
  delete (globalThis as unknown as { __hfProbe?: unknown }).__hfProbe;
});

describe('DocxEditor.HeaderFooterChrome', () => {
  test('hidden until a furniture scope opens', () => {
    const { view } = mountChrome(docxWithHeader());
    expect(view.queryByTestId('docx-hf-chrome')).toBeNull();
  });

  test('story bar follows the focused furniture occurrence', async () => {
    const view = render(<AnchorProbe active="first" />);
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(view.getByTestId('anchor-probe').style.left).toBe('120px');
    expect(view.getByTestId('anchor-probe').style.top).toBe('46px');

    await act(async () => {
      view.rerender(<AnchorProbe active="second" />);
    });
    await act(async () => {
      fireEvent.scroll(view.container.querySelector('.docx-editor__scroll-container')!);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(view.getByTestId('anchor-probe').style.left).toBe('420px');
  });

  test('story bar subtracts the scroller padding-edge gutter (scrollbar-gutter both-edges)', async () => {
    // Chromium reports clientLeft ≈ 15 when `scrollbar-gutter: stable both-edges` reserves
    // a left gutter. Absolute `left` is relative to that padding edge, not the border box
    // from getBoundingClientRect — without subtracting clientLeft the rail sits 15px right
    // of the painted story. Header/footer and footnote/endnote chrome share this hook.
    const view = render(<AnchorProbe active="first" clientLeft={15} clientTop={0} />);
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    expect(view.getByTestId('anchor-probe').style.left).toBe('105px');
    expect(view.getByTestId('anchor-probe').style.top).toBe('46px');
  });

  test('story bar renders nothing for a frame that does not move it', async () => {
    const renders = { count: 0 };
    const view = render(<AnchorProbe active="first" renders={renders} />);
    const viewport = view.container.querySelector('.docx-editor__scroll-container') as HTMLElement;
    const frame = () =>
      act(async () => {
        fireEvent.scroll(viewport);
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      });
    // Two frames to settle: placement, then the one render React may spend before it skips
    // an unchanged state.
    await frame();
    await frame();
    const settled = renders.count;
    for (let i = 0; i < 3; i += 1) await frame();
    expect(renders.count).toBe(settled);
  });

  test('story bar scrolls away with its focused occurrence', async () => {
    const view = render(<AnchorProbe active="first" />);
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    const bar = view.getByTestId('anchor-probe');
    const initialLeft = bar.style.left;
    const initialTop = bar.style.top;
    const viewport = view.container.querySelector('.docx-editor__scroll-container') as HTMLElement;

    viewport.scrollLeft = 50;
    viewport.scrollTop = 200;
    await act(async () => {
      fireEvent.scroll(viewport);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });

    expect(bar.style.left).toBe(initialLeft);
    expect(bar.style.top).toBe(initialTop);
  });

  test('shows the active region after editHeaderFooter', async () => {
    const { view, editor } = mountChrome(docxWithHeader());
    await act(async () => {
      const opened = editor().exec({ type: 'editHeaderFooter', position: 'header' });
      expect(opened.ok).toBe(true);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    const chrome = view.getByTestId('docx-hf-chrome');
    expect(chrome).toBeTruthy();
    expect(chrome.style.visibility).toBe('visible');
    expect(chrome.style.position).toBe('absolute');
    expect(chrome.textContent).toContain('Header');
    expect(chrome.textContent).not.toContain('Section 1');
    expect(chrome.getAttribute('aria-label')).toBe('Header and footer editing');
  });

  test('shows inherited warning for inherited header', async () => {
    const { view, editor } = mountChrome(docxInheritedHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 1 });
    });
    expect(view.getByTestId('docx-hf-inherited')).toBeTruthy();
    expect(view.getByTestId('docx-hf-inherited').textContent).toContain('Same as previous');
  });

  test('options exposes page fields enabled in furniture scope', async () => {
    const { view, editor } = mountChrome(docxWithHeader());
    const pageNumber = () => view.queryByRole('button', { name: 'Insert current page number' });
    expect(pageNumber()).toBeNull();

    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header' });
    });
    await act(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    });
    const trigger = view.getByRole('button', { name: 'Options', hidden: true });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    fireEvent.click(trigger);
    const menuItem = view.getByRole('menuitem', {
      name: 'Insert current page number',
      hidden: true,
    }) as HTMLButtonElement;
    expect(menuItem.disabled).toBe(false);
    const disabled = editor().can({ type: 'insertPageField', field: 'PAGE' });
    expect(disabled.ok).toBe(true);
  });

  test('options menu exposes link on declared section and unlink when inherited', async () => {
    const declared = mountChrome(docxWithHeader());
    await act(async () => {
      declared.editor().exec({ type: 'editHeaderFooter', position: 'header' });
    });
    fireEvent.click(declared.view.getByText('Options'));
    expect(declared.view.getByText('Link to previous')).toBeTruthy();
    cleanup();

    const inherited = mountChrome(docxInheritedHeader());
    await act(async () => {
      inherited.editor().exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 1 });
    });
    fireEvent.click(inherited.view.getByText('Options'));
    expect(inherited.view.getByText('Unlink from previous')).toBeTruthy();
  });

  test('unlink and link close the options menu and keep the header open', async () => {
    const { view, editor } = mountChrome(docxInheritedHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 1 });
    });
    const menu = () => view.container.querySelector('.docx-hf-chrome__options-menu');
    fireEvent.click(view.getByText('Options'));
    await act(async () => {
      fireEvent.click(view.getByText('Unlink from previous'));
    });
    expect(menu()).toBeNull();
    expect(editor().getHeaderFooterState()?.inherited).toBe(false);
    expect(document.activeElement).toBe(view.container.querySelector('.docx-pages'));

    fireEvent.click(view.getByText('Options'));
    await act(async () => {
      fireEvent.click(view.getByText('Link to previous'));
    });
    expect(menu()).toBeNull();
    await act(async () => {
      fireEvent.click(view.getByTestId('docx-hf-link-confirm'));
    });
    expect(editor().getHeaderFooterState()?.inherited).toBe(true);
    expect(editor().snapshot().scope?.kind).toBe('headerFooter');
  });

  test('Link to previous asks first; No and Escape keep the own header', async () => {
    const { view, editor } = mountChrome(docxInheritedHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 1 });
    });
    await act(async () => {
      editor().exec({ type: 'unlinkHeaderFooterFromPrevious' });
    });
    const dialog = () => document.querySelector('[data-docx-dialog="headerFooterLink"]');
    const openConfirm = async () => {
      fireEvent.click(view.getByText('Options'));
      await act(async () => {
        fireEvent.click(view.getByText('Link to previous'));
      });
    };
    await openConfirm();
    const shown = dialog()!;
    expect(shown.getAttribute('role')).toBe('alertdialog');
    expect(document.getElementById(shown.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Delete this header and use the header of the previous section?'
    );
    // Yes is the default button.
    expect(document.activeElement).toBe(view.getByTestId('docx-hf-link-confirm'));
    await act(async () => {
      fireEvent.click(view.getByText('No'));
    });
    expect(dialog()).toBeNull();
    expect(editor().getHeaderFooterState()?.inherited).toBe(false);

    await openConfirm();
    await act(async () => {
      fireEvent.keyDown(dialog()!, { key: 'Escape' });
    });
    expect(dialog()).toBeNull();
    expect(editor().getHeaderFooterState()?.inherited).toBe(false);
    expect(editor().snapshot().scope?.kind).toBe('headerFooter');
  });

  test('a refused link keeps the dialog open with the translated reason', async () => {
    const { view, editor } = mountChrome(docxInheritedHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 1 });
    });
    await act(async () => {
      editor().exec({ type: 'unlinkHeaderFooterFromPrevious' });
    });
    fireEvent.click(view.getByText('Options'));
    await act(async () => {
      fireEvent.click(view.getByText('Link to previous'));
    });
    // The refusal a collaborator's pending update gives while the session waits.
    const instance = editor();
    const exec = instance.exec.bind(instance);
    instance.exec = (command) =>
      command.type === 'linkHeaderFooterToPrevious'
        ? {
            ok: false,
            code: 'invalidArgs',
            reason: 'header/footer lifecycle refused: collaboration-session-not-ready',
          }
        : exec(command);
    await act(async () => {
      fireEvent.click(view.getByTestId('docx-hf-link-confirm'));
    });
    const dialog = document.querySelector('[data-docx-dialog="headerFooterLink"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.querySelector('[role="alert"]')?.textContent).toBe(
      'Waiting for the latest changes from collaborators. Try again in a moment.'
    );
    expect(editor().getHeaderFooterState()?.inherited).toBe(false);
  });

  test('the linkHeaderFooterToPrevious command links without asking', async () => {
    const { editor } = mountChrome(docxInheritedHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header', sectionIndex: 1 });
    });
    editor().exec({ type: 'unlinkHeaderFooterFromPrevious' });
    await act(async () => {
      expect(editor().exec({ type: 'linkHeaderFooterToPrevious' }).ok).toBe(true);
    });
    expect(document.querySelector('[data-docx-dialog="headerFooterLink"]')).toBeNull();
    expect(editor().getHeaderFooterState()?.inherited).toBe(true);
  });

  test('a press on the pages closes the options menu, although the pages cancel it', async () => {
    const { view, editor } = mountChrome(docxWithHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header' });
    });
    fireEvent.click(view.getByText('Options'));
    const menu = () => view.container.querySelector('.docx-hf-chrome__options-menu');
    expect(menu()).not.toBeNull();
    act(() => {
      fireEvent.pointerDown(menu()!);
    });
    expect(menu()).not.toBeNull();
    let event: PointerEvent | undefined;
    act(() => {
      event = pressCancelledPages(view.container);
    });
    expect(event?.defaultPrevented).toBe(true);
    expect(menu()).toBeNull();
  });

  test('Escape closes only the options menu; the next Escape leaves the header', async () => {
    const { view, editor } = mountChrome(docxWithHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header' });
    });
    const pages = view.container.querySelector<HTMLElement>('.docx-pages')!;
    const menu = () => view.container.querySelector('.docx-hf-chrome__options-menu');
    fireEvent.click(view.getByText('Options'));
    expect(menu()).not.toBeNull();
    // The trigger keeps the caret in the pages, so Escape starts there.
    await act(async () => {
      fireEvent.keyDown(pages, { key: 'Escape' });
    });
    expect(menu()).toBeNull();
    expect(editor().snapshot().scope?.kind).toBe('headerFooter');
    await act(async () => {
      fireEvent.keyDown(pages, { key: 'Escape' });
    });
    expect(editor().getHeaderFooterState()).toBeNull();
  });

  test('Escape in a distance field closes the menu and returns to the header', async () => {
    const { view, editor } = mountChrome(docxWithHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header' });
    });
    fireEvent.click(view.getByText('Options'));
    const field = view.getByLabelText('Header distance from edge') as HTMLInputElement;
    field.focus();
    await act(async () => {
      fireEvent.keyDown(field, { key: 'Escape' });
    });
    expect(view.container.querySelector('.docx-hf-chrome__options-menu')).toBeNull();
    expect(editor().snapshot().scope?.kind).toBe('headerFooter');
    expect(document.activeElement).toBe(view.container.querySelector('.docx-pages'));
  });

  test('the open options menu takes keyboard focus, and the arrows move between its rows', async () => {
    const { view, editor } = mountChrome(docxWithHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header' });
    });
    await act(async () => {
      fireEvent.click(view.getByText('Options'));
    });
    const menu = view.container.querySelector<HTMLElement>('.docx-hf-chrome__options-menu')!;
    expect(menu.getAttribute('aria-label')).toBe('Options');
    const focused = () => document.activeElement as HTMLElement;
    expect(focused().textContent).toBe('Insert current page number');
    fireEvent.keyDown(focused(), { key: 'ArrowDown' });
    expect(focused().textContent).toBe('Insert total page count');
    fireEvent.keyDown(focused(), { key: 'End' });
    expect(focused().textContent).toBe('Close');
    fireEvent.keyDown(focused(), { key: 'ArrowDown' });
    expect(focused().textContent).toBe('Insert current page number');
    fireEvent.keyDown(focused(), { key: 'ArrowUp' });
    expect(focused().textContent).toBe('Close');
    // The checkbox rows and the distance fields are rows too.
    const rows = [...menu.querySelectorAll('[role="menuitemcheckbox"], [data-docx-menu-field]')];
    expect(rows).toHaveLength(4);
  });

  test('Tab in the options menu closes it and types nothing into the header', async () => {
    const { view, editor } = mountChrome(docxWithHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header' });
    });
    const text = () => view.container.querySelector('[data-docx-hf]')?.textContent;
    const original = text();
    await act(async () => {
      fireEvent.click(view.getByText('Options'));
    });
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: 'Tab' });
    });
    expect(view.container.querySelector('.docx-hf-chrome__options-menu')).toBeNull();
    expect(document.activeElement).toBe(view.container.querySelector('.docx-pages'));
    expect(editor().snapshot().scope?.kind).toBe('headerFooter');
    expect(text()).toBe(original);
  });

  test('ArrowDown and ArrowUp on the trigger open the menu at its first and last rows', async () => {
    const { view, editor } = mountChrome(docxWithHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header' });
    });
    const trigger = view.getByText('Options');
    await act(async () => {
      fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    });
    expect((document.activeElement as HTMLElement).textContent).toBe('Close');
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    });
    expect(view.container.querySelector('.docx-hf-chrome__options-menu')).toBeNull();
    await act(async () => {
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    });
    expect((document.activeElement as HTMLElement).textContent).toBe('Insert current page number');
  });

  test('Close from the keyboard leaves the header and keeps focus in the pages', async () => {
    const { view, editor } = mountChrome(docxWithHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header' });
    });
    await act(async () => {
      fireEvent.click(view.getByText('Options'));
    });
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    await act(async () => {
      (document.activeElement as HTMLElement).click();
    });
    expect(editor().getHeaderFooterState()).toBeNull();
    expect(document.activeElement).toBe(view.container.querySelector('.docx-pages'));
  });

  test('Enter on a checkbox row toggles it', async () => {
    const { view, editor } = mountChrome(docxWithHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header' });
    });
    await act(async () => {
      fireEvent.click(view.getByText('Options'));
    });
    const row = view.container.querySelector<HTMLInputElement>('input[role="menuitemcheckbox"]')!;
    row.focus();
    const before = editor().getHeaderFooterState()?.titlePage === true;
    await act(async () => {
      fireEvent.keyDown(row, { key: 'Enter' });
    });
    expect(editor().getHeaderFooterState()?.titlePage === true).toBe(!before);
  });

  test('close dispatches exitHeaderFooter', async () => {
    const { view, editor } = mountChrome(docxWithHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header' });
    });
    fireEvent.click(view.getByText('Options'));
    await act(async () => {
      fireEvent.click(view.getByTestId('docx-hf-close'));
    });
    expect(editor().getHeaderFooterState()).toBeNull();
    expect(view.queryByTestId('docx-hf-chrome')).toBeNull();
  });

  test('chrome mousedown preventDefault on buttons', async () => {
    const { view, editor } = mountChrome(docxWithHeader());
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header' });
    });
    fireEvent.click(view.getByText('Options'));
    const close = view.getByTestId('docx-hf-close');
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    let prevented = false;
    event.preventDefault = () => {
      prevented = true;
    };
    close.dispatchEvent(event);
    expect(prevented).toBe(true);
  });

  test('useHeaderFooterState keeps reference when unrelated state moves', async () => {
    const { editor } = mountChrome(docxWithHeader(), <SelectorProbe />);
    await act(async () => {
      const opened = editor().exec({ type: 'editHeaderFooter', position: 'header' });
      expect(opened.ok).toBe(true);
    });
    const first = (globalThis as unknown as { __hfProbe?: unknown }).__hfProbe;
    expect(first).not.toBeNull();
    await act(async () => {
      editor().setZoom(1.1);
    });
    const second = (globalThis as unknown as { __hfProbe?: unknown }).__hfProbe;
    expect(first).toBe(second);
  });
});

// 708 twips: a distance that no two-decimal centimeter or inch value shows exactly.
const DISTANCES_708 =
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/>';

describe('header and footer distances', () => {
  const distance = (label: string) =>
    document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement;
  const HEADER = 'Header distance from edge';
  const FOOTER = 'Footer distance from edge';
  const state = () =>
    (
      globalThis as unknown as {
        __hfProbe: { headerDistanceTwips?: number; footerDistanceTwips?: number };
      }
    ).__hfProbe;

  async function openOptions(measurementUnit: MeasurementUnit) {
    const { view, editor } = mountChrome(docxWithHeader('Hdr', DISTANCES_708), <SelectorProbe />, {
      measurementUnit,
    });
    await act(async () => {
      editor().exec({ type: 'editHeaderFooter', position: 'header' });
    });
    await act(async () => {
      fireEvent.click(view.getByText('Options'));
    });
    return { view, editor };
  }

  async function blur(label: string, value?: string): Promise<void> {
    await act(async () => {
      if (value !== undefined) fireEvent.change(distance(label), { target: { value } });
      fireEvent.blur(distance(label));
    });
  }

  for (const [unit, shown, typed, twips] of [
    ['cm', '1.25', '2', 1134],
    ['inch', '0.49', '1', 1440],
  ] as const) {
    test(`${unit}: a blur without an edit writes nothing`, async () => {
      await openOptions(unit);
      expect(distance(HEADER).value).toBe(shown);
      expect(distance(FOOTER).value).toBe(shown);
      await blur(HEADER);
      await blur(FOOTER);
      expect(state().headerDistanceTwips).toBe(708);
      expect(state().footerDistanceTwips).toBe(708);
    });

    test(`${unit}: an edit writes the typed length`, async () => {
      await openOptions(unit);
      await blur(HEADER, typed);
      expect(state().headerDistanceTwips).toBe(twips);
      expect(state().footerDistanceTwips).toBe(708);
      await blur(FOOTER, typed);
      expect(state().footerDistanceTwips).toBe(twips);
    });
  }

  test('a negative length writes a zero distance', async () => {
    await openOptions('cm');
    await blur(HEADER, '-1');
    expect(state().headerDistanceTwips).toBe(0);
    expect(distance(HEADER).value).toBe('0');
  });

  test('a cleared field writes nothing on blur', async () => {
    await openOptions('cm');
    await blur(HEADER, '');
    expect(state().headerDistanceTwips).toBe(708);
  });

  test('a cleared field keeps the empty text while edited and shows the stored length on blur', async () => {
    await openOptions('cm');
    await act(async () => {
      fireEvent.change(distance(HEADER), { target: { value: '2' } });
    });
    await act(async () => {
      fireEvent.change(distance(HEADER), { target: { value: '' } });
    });
    expect(distance(HEADER).value).toBe('');
    await blur(HEADER);
    expect(distance(HEADER).value).toBe('1.25');
    expect(state().headerDistanceTwips).toBe(708);
  });

  test('Enter writes the length, closes the menu, and returns focus to the header', async () => {
    const { view, editor } = await openOptions('cm');
    distance(HEADER).focus();
    await act(async () => {
      fireEvent.change(distance(HEADER), { target: { value: '2' } });
    });
    await act(async () => {
      fireEvent.keyDown(distance(HEADER), { key: 'Enter' });
    });
    expect(state().headerDistanceTwips).toBe(1134);
    expect(distance(HEADER)).toBeNull();
    const pages = view.container.querySelector('.docx-pages');
    expect(pages).not.toBeNull();
    expect(document.activeElement).toBe(pages);
    expect(editor().snapshot().scope?.kind).toBe('headerFooter');
  });
});
