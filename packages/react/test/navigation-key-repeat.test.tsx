import './dom-setup.ts';

import { afterEach, expect, spyOn, test } from 'bun:test';
import { act, cleanup, render } from '@testing-library/react';
import { flushSync } from 'react-dom';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorToolbar } from '../src/editor/toolbar';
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
    </DocxEditorRoot>
  );
  await act(async () => {});
  return { surface: instance!.surface!, view };
}

const repeats = 90;

for (const across of [false, true]) {
  test(`holding Right Arrow ${across ? 'across paragraphs with input pending' : 'within a paragraph'}`, async () => {
    const body = across
      ? '<w:p/>'.repeat(repeats + 1)
      : `<w:p><w:r><w:t>${'a'.repeat(repeats)}</w:t></w:r></w:p>`;
    const { surface, view } = await mount(body);
    const pages = view.container.querySelector<HTMLElement>('[contenteditable="true"]')!;
    const ids = surface.session.paragraphIds();
    const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const saved = env.IS_REACT_ACT_ENVIRONMENT;
    const scheduling = Object.getOwnPropertyDescriptor(navigator, 'scheduling');
    const errors = spyOn(console, 'error').mockImplementation(() => {});
    try {
      // act drains default-priority work between keys and hides the failure. Flush
      // discrete input and microtasks only, as when another key is already waiting.
      env.IS_REACT_ACT_ENVIRONMENT = false;
      if (across)
        Object.defineProperty(navigator, 'scheduling', {
          value: { isInputPending: () => true },
          configurable: true,
        });
      for (let i = 0; i < repeats; i++) {
        flushSync(() =>
          pages.dispatchEvent(
            new KeyboardEvent('keydown', {
              key: 'ArrowRight',
              bubbles: true,
              cancelable: true,
              repeat: i > 0,
            })
          )
        );
        await Promise.resolve();
        flushSync(() => {});
      }
      expect(errors.mock.calls.map((args) => String(args[0]))).toEqual([]);
      expect(surface.state().selection.head).toMatchObject({
        paragraphId: ids[across ? repeats : 0],
        offset: across ? 0 : repeats,
      });
    } finally {
      errors.mockRestore();
      env.IS_REACT_ACT_ENVIRONMENT = saved;
      if (scheduling) Object.defineProperty(navigator, 'scheduling', scheduling);
      else Reflect.deleteProperty(navigator, 'scheduling');
    }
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
