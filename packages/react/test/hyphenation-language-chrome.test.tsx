// The Hyphenation toggle (`layout.hyphenation`) and the Language picker (`review.language`) in
// the React chrome, against the real engine: the named parts, `hidden`, `asChild`, the host
// `languages` list, the raw hooks, and the menu rows.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { strToU8, zipSync } from 'fflate';
import type { DocxEditorInstance, LanguageOption } from '@docx-editor.dev/core/editor';
import { installHyphenationProvider } from '@docx-editor.dev/core/layout';
import { createT, en, type TranslationKey } from '@docx-editor.dev/i18n';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorToolbar } from '../src/editor/toolbar/index.ts';
import { DocxEditorMenu } from '../src/editor/menu/index.ts';
import { useEditorCommand } from '../src/editor/useEditorCommand.ts';
import { useLanguagePicker } from '../src/editor/language-options-context.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const SOURCE = zipSync({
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
    `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:rPr><w:lang w:val="en-US"/></w:rPr>` +
      '<w:t>hello world</w:t></w:r></w:p></w:body></w:document>'
  ),
});

/** A provider that hyphenates German only, with no break points: enough for the chrome. */
const GERMAN_ONLY = {
  patternSetOf: (tag: string) => (tag.toLowerCase().startsWith('de') ? 'de' : undefined),
  load: async () => ({ points: () => [] }),
};

const label = createT(en);

function mount(
  chrome: ReactNode,
  languages?: ReadonlyArray<string | LanguageOption>
): { view: ReturnType<typeof render>; editor: () => DocxEditorInstance } {
  let instance: DocxEditorInstance | null = null;
  const view = render(
    <DocxEditorRoot
      document={SOURCE}
      fonts={[]}
      {...(languages ? { languages } : {})}
      onReady={(editor) => {
        instance = editor as DocxEditorInstance;
      }}
    >
      {chrome}
      <DocxEditorViewport>
        <DocxEditorContent />
      </DocxEditorViewport>
    </DocxEditorRoot>
  );
  return { view, editor: () => instance! };
}

async function click(element: Element) {
  await act(async () => {
    fireEvent.click(element);
  });
}

async function run(task: () => unknown) {
  await act(async () => {
    task();
  });
}

afterEach(() => {
  cleanup();
  installHyphenationProvider(null);
});

describe('Toolbar.Hyphenation', () => {
  test('is disabled without a provider, and toggles the setting once one is installed', async () => {
    const { view, editor } = mount(
      <DocxEditorToolbar preset={false}>
        <DocxEditorToolbar.Hyphenation className="hy" />
      </DocxEditorToolbar>
    );
    const button = view.container.querySelector<HTMLButtonElement>(
      '[data-slot="layout.hyphenation"]'
    )!;
    expect(button.classList.contains('hy')).toBe(true);
    expect(button.disabled).toBe(true);
    expect(button.title).toBe(label('disabledReason.noHyphenationProvider'));
    await run(() => installHyphenationProvider(GERMAN_ONLY));
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-pressed')).toBe('false');
    await click(button);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(button.hasAttribute('data-active')).toBe(true);
    await run(() => editor().exec({ type: 'undo' }));
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  test('hidden removes the part, and asChild merges onto the host element', async () => {
    installHyphenationProvider(GERMAN_ONLY);
    const { view } = mount(
      <DocxEditorToolbar preset={false}>
        <DocxEditorToolbar.Hyphenation hidden />
        <DocxEditorToolbar.Hyphenation asChild className="mine">
          <button type="button">Hyphenate</button>
        </DocxEditorToolbar.Hyphenation>
      </DocxEditorToolbar>
    );
    const parts = view.container.querySelectorAll('[data-slot="layout.hyphenation"]');
    expect(parts).toHaveLength(1);
    const own = parts[0] as HTMLButtonElement;
    expect(own.textContent).toBe('Hyphenate');
    expect(own.classList.contains('mine')).toBe(true);
    await click(own);
    expect(own.hasAttribute('data-active')).toBe(true);
  });
});

describe('Toolbar.Language', () => {
  test('offers the host languages, names them, marks hyphenation, and sets the language', async () => {
    installHyphenationProvider(GERMAN_ONLY);
    const { view, editor } = mount(
      <DocxEditorToolbar preset={false}>
        <DocxEditorToolbar.Language />
      </DocxEditorToolbar>,
      ['de-AT', { tag: 'fr-FR', label: 'Français' }, 'not a tag', 'DE-at']
    );
    await run(() => editor().exec({ type: 'selectAll' }));
    const trigger = view.container.querySelector<HTMLButtonElement>(
      'button[data-slot="review.language"]'
    )!;
    expect(trigger.disabled).toBe(false);
    await click(trigger);
    const rows = [...view.container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
    // The host list, deduplicated, plus the current language of the selection.
    expect(rows.map((row) => row.dataset.value)).toEqual(['de-AT', 'fr-FR', 'en-US']);
    expect(rows[0]!.textContent).toContain('German');
    expect(rows[0]!.textContent).toContain(label('language.hyphenates' as TranslationKey));
    expect(rows[1]!.textContent).toBe('Français');
    expect(rows[2]!.getAttribute('aria-checked')).toBe('true');
    await click(rows[1]!);
    expect(editor().snapshot().formatting?.language).toBe('fr-FR');
    expect(view.container.querySelector('[role="menuitemradio"]')).toBeNull();
    expect(trigger.textContent).toContain('Français');
  });

  test('hidden removes the part, and asChild renders the host trigger', async () => {
    const { view } = mount(
      <DocxEditorToolbar preset={false}>
        <DocxEditorToolbar.Language hidden />
        <DocxEditorToolbar.Language asChild className="lang">
          <button type="button">Language</button>
        </DocxEditorToolbar.Language>
      </DocxEditorToolbar>
    );
    const triggers = view.container.querySelectorAll('button[data-slot="review.language"]');
    expect(triggers).toHaveLength(1);
    const own = triggers[0] as HTMLButtonElement;
    expect(own.textContent).toBe('Language');
    expect(own.classList.contains('lang')).toBe(true);
    await click(own);
    expect(view.container.querySelectorAll('[role="menuitemradio"]').length).toBeGreaterThan(5);
  });
});

describe('raw hooks', () => {
  test('useEditorCommand and useLanguagePicker drive a host control', async () => {
    installHyphenationProvider(GERMAN_ONLY);
    let picker: ReturnType<typeof useLanguagePicker> | null = null;
    function HostControls() {
      const hyphenation = useEditorCommand('layout.hyphenation');
      picker = useLanguagePicker();
      return (
        <button
          type="button"
          data-testid="host-hyphenation"
          aria-pressed={hyphenation.isActive}
          disabled={!hyphenation.isEnabled}
          onClick={() => hyphenation.execute()}
        >
          {picker.value ?? 'none'}
        </button>
      );
    }
    const { view, editor } = mount(<HostControls />, ['sv-SE']);
    await run(() => editor().exec({ type: 'selectAll' }));
    const button = view.getByTestId('host-hyphenation');
    expect(button.textContent).toBe('en-US');
    await click(button);
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(picker!.options.map((option) => option.tag)).toEqual(['sv-SE', 'en-US']);
    await run(() => expect(picker!.setValue('sv-SE')).toBe(true));
    expect(button.textContent).toBe('sv-SE');
  });
});

describe('menu rows', () => {
  test('Format has the Hyphenation row and Review has the Language list', async () => {
    installHyphenationProvider(GERMAN_ONLY);
    const { view, editor } = mount(<DocxEditorMenu />, ['de-DE', 'nb-NO']);
    const openMenu = async (key: string) => {
      const text = label(key as TranslationKey);
      const trigger = [
        ...view.container.querySelectorAll<HTMLButtonElement>('.docx-menubar__trigger'),
      ].find((button) => button.textContent === text)!;
      await click(trigger);
    };
    await openMenu('toolbar.format');
    const hyphenation = view.container.querySelector<HTMLButtonElement>(
      '[data-slot="layout.hyphenation"]'
    )!;
    expect(hyphenation.getAttribute('role')).toBe('menuitemcheckbox');
    expect(hyphenation.getAttribute('aria-checked')).toBe('false');
    await click(hyphenation);
    expect(editor().exec({ type: 'setAutoHyphenation', enabled: true })).toEqual({
      ok: true,
      changed: false,
    });

    await run(() => editor().exec({ type: 'selectAll' }));
    await openMenu('toolbar.review');
    const parent = [...view.container.querySelectorAll<HTMLElement>('.docx-menubar__submenu')].find(
      (element) => element.textContent?.includes(label('language.label' as TranslationKey))
    )!;
    await run(() => fireEvent.mouseEnter(parent));
    const rows = [
      ...view.container.querySelectorAll<HTMLButtonElement>(
        '[data-slot="review.language"][data-value]'
      ),
    ];
    expect(rows.map((row) => row.dataset.value)).toEqual(['de-DE', 'nb-NO', 'en-US']);
    expect(rows[0]!.getAttribute('role')).toBe('menuitemradio');
    await click(rows[0]!);
    expect(editor().snapshot().formatting?.language).toBe('de-DE');
  });
});
