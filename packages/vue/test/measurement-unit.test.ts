/* eslint-disable react-hooks/rules-of-hooks -- Vue composables in defineComponent setup */
// The Vue twin of `packages/react/test/measurement-unit.test.tsx`: `measurementUnit` on
// Root, its default from `locale`, and the fields that follow it.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import {
  computed,
  createApp,
  defineComponent,
  h,
  nextTick,
  provide,
  reactive,
  ref,
  type Component,
} from 'vue';
import { zipSync, strToU8 } from 'fflate';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance, MeasurementUnit } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import { DocxEditorParagraphDialog } from '../src/editor/DocxEditorParagraphDialog';
import { DocxEditorPageSetupDialog } from '../src/editor/DocxEditorPageSetup';
import { DocxEditorHorizontalRuler, DocxEditorVerticalRuler } from '../src/editor/DocxEditorRulers';
import { HorizontalRuler } from '../src/components/ui/HorizontalRuler';
import { MeasurementUnitContext, useMeasurementUnit } from '../src/editor/measurement-unit-context';
import { MeasurementInput, type MeasurementInputProps } from '../src/editor/MeasurementInput';
import { LocaleProvider } from '../src/i18n';
import { de, type PartialLocaleStrings } from '@docx-editor.dev/i18n';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

const SOURCE = zipSync({
  '[Content_Types].xml': strToU8(
    `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  ),
  '_rels/.rels': strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
  ),
  'word/document.xml': strToU8(
    `<w:document xmlns:w="${W}"><w:body>` +
      '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/><w:tab w:val="left" w:pos="1134"/></w:tabs></w:pPr>' +
      '<w:r><w:t>one</w:t></w:r></w:p>' +
      '</w:body></w:document>'
  ),
});

async function flush(): Promise<void> {
  await nextTick();
  for (let i = 0; i < 10; i++) await new Promise((r) => queueMicrotask(r));
  await new Promise((r) => setTimeout(r, 150));
}

interface Settings {
  measurementUnit?: MeasurementUnit;
  locale?: string;
  /** A catalog for a `LocaleProvider` around the Root. */
  catalog?: PartialLocaleStrings;
}

const UnitProbe = defineComponent({
  setup() {
    const { unit, locale } = useMeasurementUnit();
    return () => [
      h('span', { 'data-testid': 'unit' }, unit.value),
      h('span', { 'data-testid': 'locale' }, locale.value ?? 'none'),
    ];
  },
});

function mount(initial: Settings, dialog: 'paragraph' | 'pageSetup' = 'paragraph') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const open = ref(false);
  const settings = reactive<Settings>({ ...initial });
  const ready: DocxEditorInstance[] = [];
  const app = createApp({
    render: () =>
      h(LocaleProvider, settings.catalog ? { i18n: settings.catalog } : {}, () =>
        h(
          DocxEditorRoot,
          {
            document: SOURCE,
            ...(settings.measurementUnit !== undefined
              ? { measurementUnit: settings.measurementUnit }
              : {}),
            ...(settings.locale !== undefined ? { locale: settings.locale } : {}),
            onReady: (editor: Editor) => ready.push(editor as DocxEditorInstance),
          },
          {
            default: () => [
              h(UnitProbe),
              h(DocxEditorHorizontalRuler),
              h(DocxEditorVerticalRuler),
              h(DocxEditorViewport, null, {
                default: () => [
                  h(DocxEditorContent),
                  h(
                    dialog === 'paragraph' ? DocxEditorParagraphDialog : DocxEditorPageSetupDialog,
                    {
                      open: open.value,
                      onClose: () => {
                        open.value = false;
                      },
                    }
                  ),
                ],
              }),
            ],
          }
        )
      ),
  });
  app.mount(container);
  return {
    container,
    open,
    settings,
    editor: () => ready[0]!,
  };
}

const field = (label: string) =>
  document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLSelectElement;
const unitOf = (label: string) =>
  field(label).parentElement!.querySelector('.docx-dialog__unit')!.textContent;
const probe = () => document.querySelector('[data-testid="unit"]')!.textContent;
const localeProbe = () => document.querySelector('[data-testid="locale"]')!.textContent;
const okButton = () =>
  [...document.querySelectorAll('button')].find((b) => b.textContent === 'OK')!;

async function setValue(label: string, value: string, event: 'input' | 'change'): Promise<void> {
  const node = field(label);
  node.value = value;
  node.dispatchEvent(new Event(event, { bubbles: true }));
  await flush();
}

async function openAndChooseFirstLine(view: ReturnType<typeof mount>): Promise<void> {
  await flush();
  view.open.value = true;
  await flush();
  await setValue('Special', 'firstLine', 'change');
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the Vue measurement unit', () => {
  test('inches by default for no locale', async () => {
    const view = mount({});
    await openAndChooseFirstLine(view);
    expect(probe()).toBe('inch');
    expect(field('By').value).toBe('0.5');
    expect(unitOf('By')).toBe('in');
  });

  test('centimeters by default for a German locale', async () => {
    const view = mount({ locale: 'de' });
    await openAndChooseFirstLine(view);
    expect(probe()).toBe('cm');
    expect(field('By').value).toBe('1,27');
    expect(unitOf('By')).toBe('cm');
  });

  test('measurementUnit="cm" stores 2 cm as 1134 twips, and lists tab stops in cm', async () => {
    const view = mount({ measurementUnit: 'cm', locale: 'en-US' });
    await openAndChooseFirstLine(view);
    expect(field('By').value).toBe('1.27');
    expect(document.body.textContent).toContain('2 cm');
    expect(field('Clear the tab stop at 2 centimeters')).not.toBeNull();
    await setValue('By', '2', 'input');
    okButton().click();
    await flush();
    expect(view.editor().surface!.formatting().indent?.firstLine).toBe(1134);
  });

  test('changing the unit while the dialog is open converts the fields', async () => {
    const view = mount({ measurementUnit: 'inch' });
    await openAndChooseFirstLine(view);
    expect(field('By').value).toBe('0.5');
    view.settings.measurementUnit = 'cm';
    await flush();
    expect(field('By').value).toBe('1.27');
  });

  test('the ruler follows the Root unit when it has no unit of its own', async () => {
    const view = mount({ measurementUnit: 'cm' });
    await flush();
    const handle = view.container.querySelector('.docx-ruler-indent') as HTMLElement;
    expect(handle.getAttribute('aria-valuetext')).toBe('0 cm');
    view.settings.measurementUnit = 'inch';
    await flush();
    const after = view.container.querySelector('.docx-ruler-indent') as HTMLElement;
    expect(after.getAttribute('aria-valuetext')).toBe('0 in');
  });

  test('ruler text uses the Root locale, Latin digits, and the translated unit symbol', async () => {
    const view = mount({ catalog: de, locale: 'de-DE' });
    await flush();
    const top = () => view.container.querySelector('.docx-ruler-marker-topMargin') as HTMLElement;
    expect(top().getAttribute('aria-valuetext')).toBe('2,54 cm');
    view.settings.locale = 'ar-EG';
    await flush();
    expect(top().getAttribute('aria-valuetext')).toBe('2.54 cm');
    // A tab stop mark: the translated alignment and the formatted position.
    const marks = document.createElement('div');
    document.body.appendChild(marks);
    const app = createApp({
      render: () =>
        h(LocaleProvider, { i18n: de }, () =>
          h(
            defineComponent({
              setup() {
                provide(
                  MeasurementUnitContext,
                  computed(() => ({ unit: 'cm' as const, locale: 'de-DE' }))
                );
                return () =>
                  h(HorizontalRuler, {
                    unit: 'cm',
                    tabMarks: [{ position: 720, alignment: 'left' }],
                  });
              },
            })
          )
        ),
    });
    app.mount(marks);
    await flush();
    expect(marks.querySelector('[title="Tabstopp: Links, 1,27 cm"]')).not.toBeNull();
    app.unmount();
    const english = document.createElement('div');
    document.body.appendChild(english);
    const plain = createApp({
      render: () => h(HorizontalRuler, { tabMarks: [{ position: 720, alignment: 'right' }] }),
    });
    plain.mount(english);
    await flush();
    expect(english.querySelector('[title="Tab stop: Right, 0.5 in"]')).not.toBeNull();
    plain.unmount();
  });

  test('Page Setup shows margins and page sizes in centimeters', async () => {
    const view = mount({ measurementUnit: 'cm' }, 'pageSetup');
    await flush();
    view.open.value = true;
    await flush();
    expect(field('Top').value).toBe('2.54');
    expect(unitOf('Top')).toBe('cm');
    const size = field('Size') as HTMLSelectElement;
    expect(size.options[1]!.textContent).toBe('A4 (21 × 29.7 cm)');
  });

  test('without locale, the catalog language picks the unit and the number format', async () => {
    mount({ catalog: de });
    await flush();
    expect(probe()).toBe('cm');
    expect(localeProbe()).toBe('de');
    document.body.innerHTML = '';
    mount({ catalog: de, locale: 'en-US' });
    await flush();
    expect(probe()).toBe('inch');
    expect(localeProbe()).toBe('en-US');
  });

  test('display text and decimal fields use the Root locale', async () => {
    const view = mount({ locale: 'de-DE' });
    await openAndChooseFirstLine(view);
    expect(document.body.textContent).toContain('1,27 cm');
    expect(field('Clear the tab stop at 1,27 centimeters')).not.toBeNull();
    expect(field('At').getAttribute('inputmode')).toBe('decimal');
    await setValue('At', '1,5', 'input');
    field('At').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' }));
    await flush();
    expect(field('At').value).toBe('1,51');
    await setValue('At', '1.5', 'input');
    field('At').dispatchEvent(new Event('blur'));
    await flush();
    expect(field('At').value).toBe('1,5');
    expect(field('By').value).toBe('1,27');
    document.body.innerHTML = '';
    const setup = mount({ locale: 'de-DE' }, 'pageSetup');
    await flush();
    setup.open.value = true;
    await flush();
    expect((field('Size') as HTMLSelectElement).options[1]!.textContent).toBe('A4 (21 × 29,7 cm)');
    expect(field('Top').value).toBe('2,54');
  });

  test('a cleared length field keeps its last length', async () => {
    const view = mount({ measurementUnit: 'cm' });
    await openAndChooseFirstLine(view);
    // A partial number stays as typed instead of snapping to a length.
    await setValue('Before text', '1.', 'input');
    expect(field('Before text').value).toBe('1.');
    await setValue('Before text', '1.27', 'input');
    await setValue('Before text', '', 'input');
    expect(field('Before text').value).toBe('');
    await setValue('By', '', 'input');
    okButton().click();
    await flush();
    expect(view.editor().surface!.formatting().indent?.left).toBe(720);
    expect(view.editor().surface!.formatting().indent?.firstLine).toBe(720);
  });

  test('a cleared Page Setup margin keeps its last length', async () => {
    const view = mount({ measurementUnit: 'cm' }, 'pageSetup');
    await flush();
    view.open.value = true;
    await flush();
    await setValue('Top', '', 'input');
    (document.querySelector('[data-docx-part="apply"]') as HTMLButtonElement).click();
    await flush();
    expect(view.editor().getPageSetup()!.marginsTwips.top).toBe(1440);
  });

  test('exponent text from a number input is a length', async () => {
    const view = mount({ measurementUnit: 'inch' });
    await flush();
    view.open.value = true;
    await flush();
    await setValue('Before text', '1e0', 'input');
    okButton().click();
    await flush();
    expect(view.editor().surface!.formatting().indent?.left).toBe(1440);
  });

  test('Enter in the tab stop position adds the stop and shows the reset position', async () => {
    const view = mount({ measurementUnit: 'cm' });
    await flush();
    view.open.value = true;
    await flush();
    await setValue('Position', '3', 'input');
    field('Position').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(field('Clear the tab stop at 3 centimeters')).not.toBeNull();
    expect(field('Position').value).toBe('0');
  });

  test('Enter and Set in a cleared tab stop position add no stop', async () => {
    const view = mount({ measurementUnit: 'cm' });
    await flush();
    view.open.value = true;
    await flush();
    await setValue('Position', '3', 'input');
    await setValue('Position', '', 'input');
    field('Position').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await flush();
    expect(field('Clear the tab stop at 3 centimeters')).toBeNull();
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Set')!.click();
    await flush();
    expect(field('Clear the tab stop at 3 centimeters')).toBeNull();
    expect(field('Position').value).toBe('');
  });

  test('a clamped length shows the clamped value, and OK writes it', async () => {
    const view = mount({ measurementUnit: 'cm' });
    await openAndChooseFirstLine(view);
    await setValue('By', '-0.5', 'input');
    expect(field('By').value).toBe('0');
    okButton().click();
    await flush();
    expect(view.editor().surface!.formatting().indent?.firstLine ?? 0).toBe(0);
  });
});

describe('the Vue MeasurementInput', () => {
  /** Mount one field. The props are typed apart from `h()`, whose overloads cannot infer them. */
  function mountInput(props: () => MeasurementInputProps & Record<string, unknown>): void {
    const container = document.createElement('div');
    document.body.appendChild(container);
    createApp({ render: () => h(MeasurementInput as Component, props()) }).mount(container);
  }

  function harness(initial: number, unit?: MeasurementUnit) {
    const twips = ref(initial);
    mountInput(() => ({
      'aria-label': 'Length',
      twips: twips.value,
      ...(unit ? { unit } : {}),
      onLengthChange: (next: number) => {
        twips.value = next;
      },
    }));
    return twips;
  }

  test('stepping up and back down keeps the stored twips', async () => {
    const twips = harness(708, 'cm');
    await nextTick();
    expect(field('Length').value).toBe('1.25');
    await setValue('Length', '1.35', 'input');
    expect(twips.value).toBe(765);
    await setValue('Length', '1.25', 'input');
    expect(twips.value).toBe(708);
  });

  test('without a unit, it uses the inch default outside a Root', async () => {
    harness(720);
    await nextTick();
    expect(field('Length').value).toBe('0.5');
  });

  test('an empty field emits empty and reports no length', async () => {
    const lengths: number[] = [];
    let empties = 0;
    mountInput(() => ({
      'aria-label': 'Length',
      twips: 720,
      unit: 'inch',
      onLengthChange: (next: number) => lengths.push(next),
      onEmpty: () => (empties += 1),
    }));
    await nextTick();
    await setValue('Length', '1.', 'input');
    expect(empties).toBe(0);
    await setValue('Length', '', 'input');
    expect(empties).toBe(1);
    expect(lengths).toEqual([1440]);
  });

  test('twips null shows an empty field with no Vue warning', async () => {
    const warnings: string[] = [];
    const container = document.createElement('div');
    document.body.appendChild(container);
    const app = createApp({
      render: () =>
        h(MeasurementInput as Component, { 'aria-label': 'Length', twips: null, unit: 'cm' }),
    });
    app.config.warnHandler = (message) => warnings.push(message);
    app.mount(container);
    await nextTick();
    expect(field('Length').value).toBe('');
    expect(warnings).toEqual([]);
    app.unmount();
    container.remove();
  });

  test('a host that keeps twips shows the old length again', async () => {
    mountInput(() => ({
      'aria-label': 'Length',
      twips: 720,
      unit: 'inch',
      onLengthChange: () => {},
    }));
    await nextTick();
    await setValue('Length', '2', 'input');
    expect(field('Length').value).toBe('0.5');
  });
});
