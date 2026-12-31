// The Replace field of the Find panel: Ctrl+H (Cmd+Shift+H on macOS) opens it, Replace and
// Replace all change the document through the shared search session, and viewing mode has no
// Replace at all.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { zipSync, strToU8 } from 'fflate';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorNavigation } from '../src/editor/navigation/DocxEditorNavigation.tsx';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const SOURCE = docx(p('Supplier pays Supplier.') + p('The Supplier signs.'));
const FIELD_SOURCE = docx(
  '<w:p><w:fldSimple w:instr=" DOCPROPERTY Client "><w:r><w:t>Supplier</w:t></w:r>' +
    '<w:r><w:sym w:font="Wingdings" w:char="F04A"/></w:r></w:fldSimple></w:p>'
);
const FIELD_REASON =
  "This match is in a field that also holds an object, such as a picture, so it wasn't replaced. Edit the field instead.";

afterEach(cleanup);

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

function chord(target: Element, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

function onApplePlatform(body: () => void) {
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
  try {
    body();
  } finally {
    delete (navigator as unknown as { platform?: string }).platform;
  }
}

let editor: { exec(command: { type: 'undo' }): unknown } | null = null;

function Host({
  mode,
  navigation = {},
  source = SOURCE,
}: {
  mode?: 'edit' | 'view' | 'suggesting';
  navigation?: Parameters<typeof DocxEditorNavigation>[0];
  source?: Uint8Array;
}) {
  return (
    <DocxEditorRoot
      document={source}
      {...(mode ? { mode } : {})}
      onReady={(instance) => (editor = instance as never)}
    >
      <DocxEditorViewport>
        <DocxEditorNavigation {...navigation} />
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
}

const FIND_QUERY = '[data-docx-nav-panel="find"] .docx-nav__search-input';
const q = (root: ParentNode, selector: string) => root.querySelector(selector) as HTMLElement;
const pageText = (root: ParentNode) =>
  [...root.querySelectorAll('[data-paragraph-id]')].map((node) => node.textContent).join('|');

describe('Find panel Replace', () => {
  test('says why a match in a field with an object is not replaced', async () => {
    const { container } = render(
      <Host source={FIELD_SOURCE} navigation={{ defaultOpen: true, defaultTab: 'find' }} />
    );
    await settle();
    const input = q(container, FIND_QUERY) as HTMLInputElement;
    act(() => {
      fireEvent.change(input, { target: { value: 'Supplier' } });
    });
    await settle();
    chord(input, { key: 'h', ctrlKey: true });
    await settle();
    // The first press can only go to the match.
    for (let press = 0; press < 2; press += 1) {
      act(() => q(container, '.docx-nav__replace-button').click());
      await settle();
    }
    expect(q(container, '.docx-nav__replace-status').textContent).toBe(FIELD_REASON);
    expect(pageText(container)).toContain('Supplier');
  });

  test('Ctrl+H opens Find with the Replace field and focuses the query when it is empty', async () => {
    const { container } = render(<Host />);
    await settle();
    const scroller = q(container, '.docx-editor__scroll-container');
    expect(chord(scroller, { key: 'h', ctrlKey: true }).defaultPrevented).toBe(true);
    await settle();
    expect(q(container, '.docx-nav').getAttribute('data-open')).toBe('true');
    expect(q(container, '.docx-nav__replace-toggle').getAttribute('aria-expanded')).toBe('true');
    expect(q(container, '.docx-nav__replace-input')).not.toBeNull();
    expect(document.activeElement).toBe(q(container, FIND_QUERY));
  });

  test('Ctrl+H with a query focuses the Replace field', async () => {
    const { container } = render(<Host navigation={{ defaultOpen: true, defaultTab: 'find' }} />);
    await settle();
    const input = q(container, FIND_QUERY) as HTMLInputElement;
    act(() => {
      fireEvent.change(input, { target: { value: 'Supplier' } });
    });
    await settle();
    chord(input, { key: 'h', ctrlKey: true });
    await settle();
    expect(document.activeElement).toBe(q(container, '.docx-nav__replace-input'));
    // A second press with the field already on screen focuses it again.
    input.focus();
    chord(input, { key: 'h', ctrlKey: true });
    expect(document.activeElement).toBe(q(container, '.docx-nav__replace-input'));
  });

  test('takes Cmd+Shift+H on Apple platforms and leaves Cmd+H to the system', async () => {
    const { container } = render(<Host />);
    await settle();
    const scroller = q(container, '.docx-editor__scroll-container');
    onApplePlatform(() => {
      expect(chord(scroller, { key: 'h', metaKey: true }).defaultPrevented).toBe(false);
      // Ctrl+H deletes backward in macOS text.
      expect(chord(scroller, { key: 'h', ctrlKey: true }).defaultPrevented).toBe(false);
      expect(chord(scroller, { key: 'h', metaKey: true, shiftKey: true }).defaultPrevented).toBe(
        true
      );
    });
    await settle();
    expect(q(container, '.docx-nav__replace-input')).not.toBeNull();
  });

  test('findShortcut={false} leaves Ctrl+H to the browser', async () => {
    const { container } = render(<Host navigation={{ findShortcut: false }} />);
    await settle();
    const scroller = q(container, '.docx-editor__scroll-container');
    expect(chord(scroller, { key: 'h', ctrlKey: true }).defaultPrevented).toBe(false);
    expect(q(container, '.docx-nav').getAttribute('data-open')).toBe('false');
  });

  test('Replace and Replace all change the document and report the count', async () => {
    const { container } = render(<Host navigation={{ defaultOpen: true, defaultTab: 'find' }} />);
    await settle();
    act(() => {
      q(container, '.docx-nav__replace-toggle').click();
    });
    const query = q(container, FIND_QUERY) as HTMLInputElement;
    const field = q(container, '.docx-nav__replace-input') as HTMLInputElement;
    act(() => {
      fireEvent.change(query, { target: { value: 'Supplier' } });
    });
    act(() => {
      fireEvent.change(field, { target: { value: 'Vendor' } });
    });
    await settle();
    const [replace, replaceAll] = [
      ...container.querySelectorAll<HTMLButtonElement>('.docx-nav__replace-button'),
    ];
    // The first Replace goes to a match; the second replaces it.
    act(() => replace!.click());
    expect(pageText(container)).toContain('Supplier pays Supplier.');
    act(() => replace!.click());
    await settle();
    expect(pageText(container)).toContain('Vendor pays Supplier.');
    act(() => replaceAll!.click());
    await settle();
    expect(pageText(container)).toContain('Vendor pays Vendor.');
    expect(pageText(container)).toContain('The Vendor signs.');
    expect(q(container, '.docx-nav__replace-status').textContent).toBe('Replaced 2 matches.');
    expect(replace!.disabled).toBe(true);
    // Undo changes the document, so the status no longer describes it.
    act(() => {
      editor!.exec({ type: 'undo' });
    });
    await settle();
    expect(q(container, '.docx-nav__replace-status').textContent).toBe('');
    expect(pageText(container)).toContain('Vendor pays Supplier.');
  });

  test('a query of spaces can be replaced', async () => {
    const { container } = render(<Host navigation={{ defaultOpen: true, defaultTab: 'find' }} />);
    await settle();
    act(() => {
      q(container, '.docx-nav__replace-toggle').click();
    });
    act(() => {
      fireEvent.change(q(container, FIND_QUERY), { target: { value: ' ' } });
    });
    await settle();
    const replaceAll = container.querySelectorAll<HTMLButtonElement>(
      '.docx-nav__replace-button'
    )[1]!;
    expect(replaceAll.disabled).toBe(false);
    act(() => replaceAll.click());
    await settle();
    expect(pageText(container)).toContain('Supplierpays');
  });

  test('viewing mode shows no Replace', async () => {
    const { container } = render(
      <Host mode="view" navigation={{ defaultOpen: true, defaultTab: 'find' }} />
    );
    await settle();
    expect(q(container, '.docx-nav__replace-toggle')).toBeNull();
    chord(q(container, '.docx-editor__scroll-container'), { key: 'h', ctrlKey: true });
    await settle();
    expect(q(container, '.docx-nav__replace-input')).toBeNull();
    expect(document.activeElement).toBe(q(container, FIND_QUERY));
  });
});
