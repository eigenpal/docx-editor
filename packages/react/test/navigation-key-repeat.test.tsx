import './dom-setup.ts';

import { afterEach, expect, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import { repeatKey } from './repeat-key';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorToolbar } from '../src/editor/toolbar';
import { DocxEditorPageNumber } from '../src/editor/DocxEditorPageNumber';
import { docx } from './context-menu-support';

afterEach(cleanup);

async function mount(body: string) {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={docx(body)}
      fonts={[]}
      onReady={(editor) => {
        instance = editor as DocxEditorInstance;
      }}
    >
      <DocxEditorToolbar preset={false} overflow={false}>
        <DocxEditorToolbar.TableCellFill />
        <DocxEditorToolbar.ContentControlShowAll />
        <DocxEditorToolbar.ContentControlFormFill />
      </DocxEditorToolbar>
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
      <DocxEditorPageNumber />
    </DocxEditorRoot>
  );
  await act(async () => {});
  return { editor: instance!, surface: instance!.surface!, view };
}

const repeats = 90;

for (const across of [false, true]) {
  test(`holding Right Arrow ${across ? 'across paragraphs with input pending' : 'within a paragraph'}`, async () => {
    const body = across
      ? '<w:p/>'.repeat(repeats + 1)
      : `<w:p><w:r><w:t>${'a'.repeat(repeats)}</w:t></w:r></w:p>`;
    const { surface, view } = await mount(body);
    const ids = surface.session.paragraphIds();
    await repeatKey(view.container, 'ArrowRight', repeats, { inputPending: across });
    expect(surface.state().selection.head).toMatchObject({
      paragraphId: ids[across ? repeats : 0],
      offset: across ? 0 : repeats,
    });
  });
}

// Each paragraph starts a page (ECMA-376 w:pPr CT_PPr §17.3.1.26,
// w:pageBreakBefore CT_OnOff §17.3.1.23). Each join removes one page.
for (const key of ['Delete', 'Backspace']) {
  test(`holding ${key} keeps the page indicator in range as the page count falls`, async () => {
    const { editor, surface, view } = await mount(
      '<w:p><w:pPr><w:pageBreakBefore/></w:pPr></w:p>'.repeat(100)
    );
    const indicator = view.container.querySelector('.docx-editor__page-number')!;
    const viewport = view.getByTestId('docx-editor-scroll');
    const fromEnd = key === 'Backspace';
    if (fromEnd) {
      const point = { paragraphId: surface.session.paragraphIds().at(-1)!, offset: 0 };
      await act(async () => surface.setSelection({ anchor: point, head: point }));
      Object.defineProperty(viewport, 'clientHeight', { value: 300, configurable: true });
      const { box } = editor.getPageGeometry().at(-1)!;
      viewport.scrollTop = box.y + box.height / 2 - viewport.clientHeight / 2;
      act(() => viewport.dispatchEvent(new Event('scroll')));
      expect(indicator.getAttribute('data-visible')).toBe('true');
    }
    expect(indicator.textContent).toBe(fromEnd ? '100 of 100' : '1 of 100');
    await repeatKey(view.container, key, repeats);
    expect(surface.layout().pages).toHaveLength(10);
    expect(indicator.textContent).toBe(fromEnd ? '10 of 10' : '1 of 10');
    expect(indicator.getAttribute('data-visible')).toBe('false');
    viewport.scrollTop = 0;
    act(() => viewport.dispatchEvent(new Event('scroll')));
    expect(indicator.getAttribute('data-visible')).toBe('true');
    expect(indicator.textContent).toBe('1 of 10');
  });
}

test('the toolbar follows rapid selection changes and external mode changes', async () => {
  const { surface, view } = await mount(
    '<w:p/><w:tbl><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>' +
      '<w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl><w:p/>'
  );
  const [outside, inside] = surface.session.paragraphIds();
  const select = (paragraphId: string) => {
    const point = { paragraphId, offset: 0 };
    surface.setSelection({ anchor: point, head: point });
  };
  const slot = (name: string) => view.container.querySelector(`[data-slot="${name}"]`);
  expect(slot('table.cellFill')).toBeNull();
  await act(async () => {
    surface.contentControls.setShowAll(true);
    surface.contentControls.setFormFill(true);
    select(inside!);
  });
  expect(slot('table.cellFill')).not.toBeNull();
  expect(slot('contentControl.showAll')?.getAttribute('aria-pressed')).toBe('true');
  expect(slot('contentControl.formFill')?.getAttribute('aria-pressed')).toBe('true');
  await act(async () => {
    select(outside!);
    select(inside!);
  });
  expect(slot('table.cellFill')).not.toBeNull();
  await act(async () => {
    surface.contentControls.setShowAll(false);
    surface.contentControls.setFormFill(false);
    select(outside!);
  });
  expect(slot('table.cellFill')).toBeNull();
  expect(slot('contentControl.showAll')?.getAttribute('aria-pressed')).toBe('false');
  expect(slot('contentControl.formFill')?.getAttribute('aria-pressed')).toBe('false');
});
