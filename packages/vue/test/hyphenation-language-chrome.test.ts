// The Hyphenation toggle (`layout.hyphenation`) and the Language picker (`review.language`) in
// the Vue chrome, against the real engine: the named parts, `hidden`, `asChild`, the host
// `languages` list, the raw composables, and the menu rows. The twin of the React test.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { defineComponent, h } from 'vue';
import { installHyphenationProvider } from '@docx-editor.dev/core/layout';
import { createT, en, type TranslationKey } from '@docx-editor.dev/i18n';
import { DocxEditorToolbar } from '../src/editor/toolbar';
import { DocxEditorMenu } from '../src/editor/menu';
import { useEditorCommand } from '../src/editor/useEditorCommand';
import { useLanguagePicker } from '../src/editor/language-options-context';
import { docx, flush } from './helpers/fixtures';
import { mountEditorTree, type MountedEditor } from './helpers/mount';

const SOURCE = docx(
  '<w:p><w:r><w:rPr><w:lang w:val="en-US"/></w:rPr><w:t>hello world</w:t></w:r></w:p>'
);

/** A provider that hyphenates German only, with no break points: enough for the chrome. */
const GERMAN_ONLY = {
  patternSetOf: (tag: string) => (tag.toLowerCase().startsWith('de') ? 'de' : undefined),
  load: async () => ({ points: () => [] }),
};

const label = createT(en);
const mounted: MountedEditor[] = [];

function mount(
  chrome: () => ReturnType<typeof h> | ReturnType<typeof h>[],
  languages?: ReadonlyArray<string | { tag: string; label?: string }>
): MountedEditor {
  const view = mountEditorTree(chrome, SOURCE, () => [], undefined, {
    fonts: [],
    ...(languages ? { languages } : {}),
  });
  mounted.push(view);
  return view;
}

async function click(element: Element | null) {
  (element as HTMLElement).click();
  await flush();
}

afterEach(() => {
  for (const view of mounted.splice(0)) view.unmount();
  installHyphenationProvider(null);
  document.body.innerHTML = '';
});

describe('DocxEditorToolbar.Hyphenation', () => {
  test('is disabled without a provider, and toggles the setting once one is installed', async () => {
    const view = mount(() =>
      h(DocxEditorToolbar, { preset: false }, () => [
        h(DocxEditorToolbar.Hyphenation, { className: 'hy' }),
      ])
    );
    await flush();
    const button = () =>
      view.container.querySelector<HTMLButtonElement>('[data-slot="layout.hyphenation"]')!;
    expect(button().classList.contains('hy')).toBe(true);
    expect(button().disabled).toBe(true);
    expect(button().title).toBe(label('disabledReason.noHyphenationProvider'));
    installHyphenationProvider(GERMAN_ONLY);
    await flush();
    expect(button().disabled).toBe(false);
    expect(button().getAttribute('aria-pressed')).toBe('false');
    await click(button());
    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect(button().hasAttribute('data-active')).toBe(true);
    view.editor().exec({ type: 'undo' });
    await flush();
    expect(button().getAttribute('aria-pressed')).toBe('false');
  });

  test('hidden removes the part, and asChild merges onto the host element', async () => {
    installHyphenationProvider(GERMAN_ONLY);
    const view = mount(() =>
      h(DocxEditorToolbar, { preset: false }, () => [
        h(DocxEditorToolbar.Hyphenation, { hidden: true }),
        h(DocxEditorToolbar.Hyphenation, { asChild: true, className: 'mine' }, () =>
          h('button', { type: 'button' }, 'Hyphenate')
        ),
      ])
    );
    await flush();
    const parts = view.container.querySelectorAll('[data-slot="layout.hyphenation"]');
    expect(parts).toHaveLength(1);
    const own = parts[0] as HTMLButtonElement;
    expect(own.textContent).toBe('Hyphenate');
    expect(own.classList.contains('mine')).toBe(true);
    await click(own);
    expect(
      view.container
        .querySelector('[data-slot="layout.hyphenation"]')!
        .hasAttribute('data-active')
    ).toBe(true);
  });
});

describe('DocxEditorToolbar.Language', () => {
  test('offers the host languages, names them, marks hyphenation, and sets the language', async () => {
    installHyphenationProvider(GERMAN_ONLY);
    const view = mount(
      () => h(DocxEditorToolbar, { preset: false }, () => [h(DocxEditorToolbar.Language)]),
      ['de-AT', { tag: 'fr-FR', label: 'Français' }, 'not a tag', 'DE-at']
    );
    await flush();
    view.editor().exec({ type: 'selectAll' });
    await flush();
    const trigger = () =>
      view.container.querySelector<HTMLButtonElement>('button[data-slot="review.language"]')!;
    expect(trigger().disabled).toBe(false);
    await click(trigger());
    const rows = [...view.container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
    expect(rows.map((row) => row.dataset.value)).toEqual(['de-AT', 'fr-FR', 'en-US']);
    expect(rows[0]!.textContent).toContain('German');
    expect(rows[0]!.textContent).toContain(label('language.hyphenates' as TranslationKey));
    expect(rows[1]!.textContent).toBe('Français');
    expect(rows[2]!.getAttribute('aria-checked')).toBe('true');
    await click(rows[1]!);
    expect(view.editor().snapshot().formatting?.language).toBe('fr-FR');
    expect(view.container.querySelector('[role="menuitemradio"]')).toBeNull();
    expect(trigger().textContent).toContain('Français');
  });

  test('hidden removes the part, and asChild renders the host trigger', async () => {
    const view = mount(() =>
      h(DocxEditorToolbar, { preset: false }, () => [
        h(DocxEditorToolbar.Language, { hidden: true }),
        h(DocxEditorToolbar.Language, { asChild: true, className: 'lang' }, () =>
          h('button', { type: 'button' }, 'Language')
        ),
      ])
    );
    await flush();
    const triggers = view.container.querySelectorAll('button[data-slot="review.language"]');
    expect(triggers).toHaveLength(1);
    const own = triggers[0] as HTMLButtonElement;
    expect(own.textContent).toBe('Language');
    expect(own.classList.contains('lang')).toBe(true);
    await click(own);
    expect(view.container.querySelectorAll('[role="menuitemradio"]').length).toBeGreaterThan(5);
  });
});

describe('raw composables', () => {
  test('useEditorCommand and useLanguagePicker drive a host control', async () => {
    installHyphenationProvider(GERMAN_ONLY);
    let picker: ReturnType<typeof useLanguagePicker> | null = null;
    const HostControls = defineComponent({
      setup() {
        const hyphenation = useEditorCommand('layout.hyphenation');
        picker = useLanguagePicker();
        return () =>
          h(
            'button',
            {
              type: 'button',
              'data-testid': 'host-hyphenation',
              'aria-pressed': String(hyphenation.isActive.value),
              disabled: !hyphenation.isEnabled.value,
              onClick: () => hyphenation.execute(),
            },
            picker!.value.value ?? 'none'
          );
      },
    });
    const view = mount(() => h(HostControls), ['sv-SE']);
    await flush();
    view.editor().exec({ type: 'selectAll' });
    await flush();
    const button = () =>
      view.container.querySelector<HTMLButtonElement>('[data-testid="host-hyphenation"]')!;
    expect(button().textContent).toBe('en-US');
    await click(button());
    expect(button().getAttribute('aria-pressed')).toBe('true');
    expect(picker!.options.value.map((option) => option.tag)).toEqual(['sv-SE', 'en-US']);
    expect(picker!.setValue('sv-SE')).toBe(true);
    await flush();
    expect(button().textContent).toBe('sv-SE');
  });
});

describe('menu rows', () => {
  test('Format has the Hyphenation row and Review has the Language list', async () => {
    installHyphenationProvider(GERMAN_ONLY);
    const view = mount(() => h(DocxEditorMenu), ['de-DE', 'nb-NO']);
    await flush();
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
    expect(view.editor().exec({ type: 'setAutoHyphenation', enabled: true })).toEqual({
      ok: true,
      changed: false,
    });

    view.editor().exec({ type: 'selectAll' });
    await flush();
    await openMenu('toolbar.review');
    const parent = [...view.container.querySelectorAll<HTMLElement>('.docx-menubar__submenu')].find(
      (element) => element.textContent?.includes(label('language.label' as TranslationKey))
    )!;
    parent.dispatchEvent(new MouseEvent('mouseenter'));
    await flush();
    const rows = [
      ...view.container.querySelectorAll<HTMLButtonElement>(
        '[data-slot="review.language"][data-value]'
      ),
    ];
    expect(rows.map((row) => row.dataset.value)).toEqual(['de-DE', 'nb-NO', 'en-US']);
    expect(rows[0]!.getAttribute('role')).toBe('menuitemradio');
    await click(rows[0]!);
    expect(view.editor().snapshot().formatting?.language).toBe('de-DE');
  });
});
