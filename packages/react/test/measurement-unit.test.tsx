// The display unit of chrome lengths, against the real engine: `measurementUnit` on Root, its
// default from `locale`, and the fields that follow it. Lengths stay in twips; only the
// fields convert.

// MUST be first: happy-dom registration happens on import.
import './dom-setup.ts';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterEach, describe, expect, test } from 'bun:test';
import { useState } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { zipSync, strToU8 } from 'fflate';
import type { DocxEditorInstance, MeasurementUnit } from '@docx-editor.dev/core/editor';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot.tsx';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport.tsx';
import { DocxEditorContent } from '../src/editor/DocxEditorContent.tsx';
import { DocxEditorParagraphDialog } from '../src/editor/DocxEditorParagraphDialog.tsx';
import { DocxEditorPageSetupDialog } from '../src/editor/DocxEditorPageSetup.tsx';
import {
  DocxEditorHorizontalRuler,
  DocxEditorVerticalRuler,
} from '../src/editor/DocxEditorRulers.tsx';
import {
  MeasurementUnitContext,
  useMeasurementUnit,
} from '../src/editor/measurement-unit-context.ts';
import { HorizontalRuler } from '../src/components/ui/HorizontalRuler.tsx';
import { MeasurementInput } from '../src/editor/MeasurementInput.tsx';
import { LocaleProvider } from '../src/i18n/index.ts';
import { de, type PartialLocaleStrings } from '@docx-editor.dev/i18n';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const SOURCE = docx(
  '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/><w:tab w:val="left" w:pos="1134"/></w:tabs></w:pPr>' +
    '<w:r><w:t>one</w:t></w:r></w:p>'
);

interface Settings {
  measurementUnit?: MeasurementUnit;
  locale?: string;
  /** A catalog for a `LocaleProvider` around the Root. */
  catalog?: PartialLocaleStrings;
}

function UnitProbe() {
  const { unit, locale } = useMeasurementUnit();
  return (
    <>
      <span data-testid="unit">{unit}</span>
      <span data-testid="locale">{locale ?? 'none'}</span>
    </>
  );
}

/** Mount closed, then open: the dialog seeds from the selection when it opens. */
function mount(settings: Settings, dialog: 'paragraph' | 'pageSetup' = 'paragraph') {
  let instance: DocxEditorInstance | null = null;
  const tree = (open: boolean, { catalog, ...next }: Settings) => (
    <LocaleProvider i18n={catalog}>
      <DocxEditorRoot
        document={SOURCE}
        {...next}
        onReady={(editor) => {
          instance = editor as DocxEditorInstance;
        }}
      >
        <UnitProbe />
        {dialog === 'paragraph' ? (
          <DocxEditorParagraphDialog open={open} onClose={() => {}} />
        ) : (
          <DocxEditorPageSetupDialog open={open} onClose={() => {}} />
        )}
        <DocxEditorHorizontalRuler />
        <DocxEditorVerticalRuler />
        <DocxEditorViewport>
          <DocxEditorContent />
        </DocxEditorViewport>
      </DocxEditorRoot>
    </LocaleProvider>
  );
  let current = settings;
  const view = render(tree(false, current));
  return {
    view,
    editor: () => instance!,
    open: async () => {
      await act(async () => view.rerender(tree(true, current)));
    },
    update: async (next: Settings) => {
      current = next;
      await act(async () => view.rerender(tree(true, current)));
    },
  };
}

const field = (label: string) =>
  document.querySelector(`[aria-label="${label}"]`) as HTMLInputElement | HTMLSelectElement;
const unitOf = (label: string) =>
  field(label).parentElement!.querySelector('.docx-dialog__unit')!.textContent;
const okButton = () =>
  [...document.querySelectorAll('button')].find((node) => node.textContent === 'OK')!;
const probe = () => document.querySelector('[data-testid="unit"]')!.textContent;
const localeProbe = () => document.querySelector('[data-testid="locale"]')!.textContent;
const change = async (label: string, value: string) => {
  await act(async () => {
    fireEvent.change(field(label), { target: { value } });
  });
};
const pressOk = async () => {
  await act(async () => {
    okButton().click();
  });
};

async function chooseFirstLine(): Promise<void> {
  await act(async () => {
    fireEvent.change(field('Special'), { target: { value: 'firstLine' } });
  });
}

afterEach(cleanup);

describe('the measurement unit', () => {
  test('inches by default for en-US and for no locale', async () => {
    for (const settings of [{}, { locale: 'en-US' }]) {
      const { open } = mount(settings);
      await open();
      expect(probe()).toBe('inch');
      await chooseFirstLine();
      expect(field('By').value).toBe('0.5');
      expect(unitOf('By')).toBe('in');
      cleanup();
    }
  });

  test('centimeters by default for a German locale', async () => {
    const { open } = mount({ locale: 'de' });
    await open();
    expect(probe()).toBe('cm');
    await chooseFirstLine();
    expect(field('By').value).toBe('1,27');
    expect(unitOf('By')).toBe('cm');
  });

  test('measurementUnit="cm" shows 1.27 cm for First line and stores 2 cm as 1134 twips', async () => {
    const { open, editor } = mount({ measurementUnit: 'cm', locale: 'en-US' });
    await open();
    await chooseFirstLine();
    expect(field('By').value).toBe('1.27');
    expect(unitOf('Before text')).toBe('cm');
    await act(async () => {
      fireEvent.change(field('By'), { target: { value: '2' } });
    });
    await act(async () => {
      okButton().click();
    });
    expect(editor().surface!.formatting().indent?.firstLine).toBe(1134);
  });

  test('a typed decimal comma is read as a length', async () => {
    const { open, editor } = mount({ measurementUnit: 'cm' });
    await open();
    await act(async () => {
      fireEvent.change(field('Before text'), { target: { value: '1,27' } });
    });
    // The typed text stays while the field is edited; blur shows the length.
    expect(field('Before text').value).toBe('1,27');
    await act(async () => {
      fireEvent.blur(field('Before text'));
    });
    expect(field('Before text').value).toBe('1.27');
    await act(async () => {
      okButton().click();
    });
    expect(editor().surface!.formatting().indent?.left).toBe(720);
  });

  test('tab stops list their positions in the unit', async () => {
    const { open } = mount({ measurementUnit: 'cm' });
    await open();
    expect(document.body.textContent).toContain('2 cm');
    expect(field('Clear the tab stop at 2 centimeters')).not.toBeNull();
    expect(unitOf('Position')).toBe('cm');
  });

  test('changing the unit while the dialog is open converts the fields, not the values', async () => {
    const { open, update } = mount({ measurementUnit: 'inch' });
    await open();
    await chooseFirstLine();
    expect(field('By').value).toBe('0.5');
    await update({ measurementUnit: 'cm' });
    expect(field('By').value).toBe('1.27');
    await update({ locale: 'en-US' });
    expect(field('By').value).toBe('0.5');
  });

  test('the ruler follows the Root unit when it has no unit of its own', async () => {
    const { view } = mount({ measurementUnit: 'cm' });
    const handle = view.container.querySelector('.docx-ruler-indent') as HTMLElement;
    expect(handle.getAttribute('aria-valuetext')).toBe('0 cm');
    const inches = mount({ locale: 'en-US' });
    const inchHandle = inches.view.container.querySelector('.docx-ruler-indent') as HTMLElement;
    expect(inchHandle.getAttribute('aria-valuetext')).toBe('0 in');
  });

  test('ruler text uses the Root locale, Latin digits, and the translated unit symbol', async () => {
    const { view } = mount({ catalog: de, locale: 'de-DE' });
    const top = view.container.querySelector('.docx-ruler-marker-topMargin') as HTMLElement;
    expect(top.getAttribute('aria-valuetext')).toBe('2,54 cm');
    cleanup();
    const arabic = mount({ locale: 'ar-EG', measurementUnit: 'cm' });
    const arabicTop = arabic.view.container.querySelector(
      '.docx-ruler-marker-topMargin'
    ) as HTMLElement;
    expect(arabicTop.getAttribute('aria-valuetext')).toBe('2.54 cm');
    cleanup();
    // A tab stop mark: the translated alignment and the formatted position.
    const marks = render(
      <LocaleProvider i18n={de}>
        <MeasurementUnitContext.Provider value={{ unit: 'cm', locale: 'de-DE' }}>
          <HorizontalRuler unit="cm" tabMarks={[{ position: 720, alignment: 'left' }]} />
        </MeasurementUnitContext.Provider>
      </LocaleProvider>
    );
    expect(marks.container.querySelector('[title="Tabstopp: Links, 1,27 cm"]')).not.toBeNull();
    cleanup();
    const english = render(<HorizontalRuler tabMarks={[{ position: 720, alignment: 'right' }]} />);
    expect(english.container.querySelector('[title="Tab stop: Right, 0.5 in"]')).not.toBeNull();
  });

  test('Page Setup shows margins and page sizes in centimeters', async () => {
    const { open, editor } = mount({ measurementUnit: 'cm' }, 'pageSetup');
    await open();
    expect(field('Top').value).toBe('2.54');
    expect(unitOf('Top')).toBe('cm');
    const size = field('Size') as HTMLSelectElement;
    expect(size.options[0]!.textContent).toBe('Letter (21.59 × 27.94 cm)');
    expect(size.options[1]!.textContent).toBe('A4 (21 × 29.7 cm)');
    await act(async () => {
      fireEvent.change(field('Top'), { target: { value: '2' } });
    });
    await act(async () => {
      (document.querySelector('[data-docx-part="apply"]') as HTMLButtonElement).click();
    });
    expect(editor().getPageSetup()!.marginsTwips.top).toBe(1134);
  });

  test('Page Setup keeps inches for en-US', async () => {
    const { open } = mount({ locale: 'en-US' }, 'pageSetup');
    await open();
    expect(field('Top').value).toBe('1');
    expect((field('Size') as HTMLSelectElement).options[0]!.textContent).toBe(
      'Letter (8.5 × 11 in)'
    );
  });

  test('without locale, the catalog language picks the unit and the number format', async () => {
    const { open } = mount({ catalog: de });
    await open();
    expect(probe()).toBe('cm');
    expect(localeProbe()).toBe('de');
    cleanup();
    const explicit = mount({ catalog: de, locale: 'en-US' });
    await explicit.open();
    expect(probe()).toBe('inch');
    expect(localeProbe()).toBe('en-US');
  });

  test('display text and decimal fields use the Root locale', async () => {
    const { open } = mount({ locale: 'de-DE' });
    await open();
    expect(document.body.textContent).toContain('1,27 cm');
    expect(field('Clear the tab stop at 1,27 centimeters')).not.toBeNull();
    await chooseFirstLine();
    expect(field('At').getAttribute('inputmode')).toBe('decimal');
    await change('At', '1,5');
    await act(async () => {
      fireEvent.keyDown(field('At'), { key: 'ArrowUp' });
    });
    expect(field('At').value).toBe('1,51');
    await change('At', '1.5');
    await act(async () => {
      fireEvent.blur(field('At'));
    });
    expect(field('At').value).toBe('1,5');
    expect(field('By').value).toBe('1,27');
    cleanup();
    const setup = mount({ locale: 'de-DE' }, 'pageSetup');
    await setup.open();
    expect((field('Size') as HTMLSelectElement).options[1]!.textContent).toBe('A4 (21 × 29,7 cm)');
    expect(field('Top').value).toBe('2,54');
  });

  test('a cleared length field keeps its last length', async () => {
    const { open, editor } = mount({ measurementUnit: 'cm' });
    await open();
    // A partial number stays as typed instead of snapping to a length.
    await change('Before text', '1.');
    expect(field('Before text').value).toBe('1.');
    await change('Before text', '1.27');
    await change('Before text', '');
    expect(field('Before text').value).toBe('');
    await chooseFirstLine();
    await change('By', '');
    await pressOk();
    expect(editor().surface!.formatting().indent?.left).toBe(720);
    expect(editor().surface!.formatting().indent?.firstLine).toBe(720);
  });

  test('a cleared Page Setup margin keeps its last length', async () => {
    const { open, editor } = mount({ measurementUnit: 'cm' }, 'pageSetup');
    await open();
    await change('Top', '');
    await act(async () => {
      (document.querySelector('[data-docx-part="apply"]') as HTMLButtonElement).click();
    });
    expect(editor().getPageSetup()!.marginsTwips.top).toBe(1440);
  });

  test('exponent text from a number input is a length', async () => {
    const { open, editor } = mount({ measurementUnit: 'inch' });
    await open();
    await change('Before text', '1e0');
    await pressOk();
    expect(editor().surface!.formatting().indent?.left).toBe(1440);
  });

  test('Enter in the tab stop position adds the stop and shows the reset position', async () => {
    const { open } = mount({ measurementUnit: 'cm' });
    await open();
    await change('Position', '3');
    await act(async () => {
      fireEvent.keyDown(field('Position'), { key: 'Enter' });
    });
    expect(field('Clear the tab stop at 3 centimeters')).not.toBeNull();
    expect(field('Position').value).toBe('0');
  });

  test('Enter and Set in a cleared tab stop position add no stop', async () => {
    const { open } = mount({ measurementUnit: 'cm' });
    await open();
    await change('Position', '3');
    await change('Position', '');
    await act(async () => {
      fireEvent.keyDown(field('Position'), { key: 'Enter' });
    });
    expect(field('Clear the tab stop at 3 centimeters')).toBeNull();
    const set = [...document.querySelectorAll('button')].find(
      (node) => node.textContent === 'Set'
    )!;
    await act(async () => {
      set.click();
    });
    expect(field('Clear the tab stop at 3 centimeters')).toBeNull();
    expect(field('Position').value).toBe('');
  });

  test('a clamped length shows the clamped value, and OK writes it', async () => {
    const { open, editor } = mount({ measurementUnit: 'cm' });
    await open();
    await chooseFirstLine();
    await change('By', '-0.5');
    expect(field('By').value).toBe('0');
    await pressOk();
    expect(editor().surface!.formatting().indent?.firstLine ?? 0).toBe(0);
  });
});

describe('MeasurementInput', () => {
  function Harness(props: { readonly initial: number; readonly unit?: 'inch' | 'cm' }) {
    const [twips, setTwips] = useState(props.initial);
    return (
      <>
        <MeasurementInput
          aria-label="Length"
          twips={twips}
          unit={props.unit}
          onLengthChange={setTwips}
        />
        <span data-testid="twips">{twips}</span>
      </>
    );
  }
  const stored = () => document.querySelector('[data-testid="twips"]')!.textContent;

  test('stepping up and back down keeps the stored twips', async () => {
    render(<Harness initial={708} unit="cm" />);
    expect(field('Length').value).toBe('1.25');
    await change('Length', '1.35');
    expect(stored()).toBe('765');
    await change('Length', '1.25');
    expect(stored()).toBe('708');
  });

  test('without a unit, it uses the inch default outside a Root', async () => {
    render(<Harness initial={720} />);
    expect(field('Length').value).toBe('0.5');
  });

  test('an empty field calls onEmpty and reports no length', async () => {
    const lengths: number[] = [];
    let empties = 0;
    render(
      <MeasurementInput
        aria-label="Length"
        twips={720}
        unit="inch"
        onLengthChange={(twips) => lengths.push(twips)}
        onEmpty={() => (empties += 1)}
      />
    );
    await change('Length', '1.');
    expect(empties).toBe(0);
    await change('Length', '');
    expect(empties).toBe(1);
    expect(lengths).toEqual([1440]);
  });

  test('a host that keeps twips shows the old length again', async () => {
    render(
      <MeasurementInput aria-label="Length" twips={720} unit="inch" onLengthChange={() => {}} />
    );
    await change('Length', '2');
    expect(field('Length').value).toBe('0.5');
  });
});
