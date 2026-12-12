// The Vue twin of `packages/react/test/paragraph-dialog.test.tsx`.
//
// The two dialogs share their field logic as a byte-identical module, so what is worth
// testing separately here is the WIRING each framework does for itself: that the dialog is
// reachable from the chrome at all, that it seeds from the live selection, and that it
// keeps a disagreement the user did not resolve.

import './dom-setup.ts';

import { afterEach, describe, expect, test } from 'bun:test';
import { createApp, defineComponent, h, nextTick, ref, type VNode } from 'vue';
import { zipSync, strToU8 } from 'fflate';
import type { Editor } from '@docx-editor.dev/core/contracts/editor';
import type { DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { DocxEditorRoot } from '../src/editor/DocxEditorRoot';
import { DocxEditorViewport } from '../src/editor/DocxEditorViewport';
import { DocxEditorContent } from '../src/editor/DocxEditorContent';
import {
  DocxEditorParagraphDialog,
  useParagraphDialog,
} from '../src/editor/DocxEditorParagraphDialog';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STYLES_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';
// Format defaults, pinned so the fixture does not take the application defaults for omitted docDefaults.
const FORMAT_DOC_DEFAULTS =
  '<w:docDefaults><w:rPrDefault><w:rPr><w:kern w:val="2"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdStyles" Type="${STYLES_REL}" Target="styles.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(`<w:styles xmlns:w="${W}">${FORMAT_DOC_DEFAULTS}</w:styles>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const p = (text: string, pPr = ''): string =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;

async function flush(): Promise<void> {
  await nextTick();
  for (let i = 0; i < 10; i++) await new Promise((r) => queueMicrotask(r));
  await new Promise((r) => setTimeout(r, 150));
}

function mountDialog(body: string, customization?: { preset?: boolean; children: () => VNode[] }) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const open = ref(false);
  const ready: DocxEditorInstance[] = [];
  const app = createApp({
    render: () =>
      h(
        DocxEditorRoot,
        {
          document: docx(body),
          onReady: (editor: Editor) => ready.push(editor as DocxEditorInstance),
        },
        {
          default: () =>
            h(DocxEditorViewport, null, {
              default: () => [
                h(DocxEditorContent),
                h(
                  DocxEditorParagraphDialog,
                  {
                    preset: customization?.preset ?? true,
                    open: open.value,
                    onClose: () => {
                      open.value = false;
                    },
                  },
                  customization ? { default: customization.children } : undefined
                ),
              ],
            }),
        }
      ),
  });
  app.mount(container);
  const editor = (): DocxEditorInstance => {
    const found = ready[0];
    if (!found) throw new Error('the editor never became ready');
    return found;
  };
  return { container, app, open, editor };
}

/**
 * One labelled control inside the dialog, found the way a user finds it.
 *
 * Searches the whole document, not the mount container: the dialog teleports to the body.
 */
function field(container: HTMLElement, label: string): HTMLInputElement | HTMLSelectElement {
  void container;
  const found = [...document.querySelectorAll('input, select')].find(
    (node) => node.getAttribute('aria-label') === label
  );
  if (!found) throw new Error(`no control labelled ${label}`);
  return found as HTMLInputElement | HTMLSelectElement;
}

/** A checkbox, found by the visible text of the label that wraps it. */
function checkboxFor(container: HTMLElement, text: string): HTMLInputElement {
  void container;
  const found = [...document.querySelectorAll('label')].find((node) =>
    node.textContent?.includes(text)
  );
  const box = found?.querySelector('input[type="checkbox"]');
  if (!box) throw new Error(`no checkbox labelled ${text}`);
  return box as HTMLInputElement;
}

/** The paragraph flags as the snapshot reports them, refusing to pass if they are absent. */
function flagsOf(editor: DocxEditorInstance) {
  const flags = editor.snapshot().formatting?.paragraphFlags;
  if (!flags) throw new Error('the snapshot carried no paragraph flags');
  return flags;
}

const okButton = (container: HTMLElement): HTMLButtonElement => {
  void container;
  const found = [...document.querySelectorAll('button')].find((node) =>
    /^(OK|Apply)$/i.test(node.textContent?.trim() ?? '')
  );
  if (!found) throw new Error('no OK button');
  return found;
};

afterEach(() => {
  document.body.innerHTML = '';
});

describe('the Vue Paragraph dialog', () => {
  test('is reachable from the line-spacing menu, not only as a bare component', async () => {
    // The capability shipped React-only once: the component existed and nothing in the Vue
    // chrome opened it. This asserts the ROUTE, which is the part that went missing.
    const source = await Bun.file(
      new URL('../src/editor/toolbar/LineSpacing.tsx', import.meta.url)
    ).text();
    expect(source).toContain('lineSpacing.options');
    // The row asks the host for the dialog rather than mounting it: the part moves between
    // the bar and the overflow panel, and a dialog mounted inside it went with it mid-edit.
    expect(source).toContain('useParagraphDialog');
    expect(source).toContain('paragraphDialog?.open(');
  });

  test('seeds every field from the live selection when it opens', async () => {
    const { container, app, open, editor } = mountDialog(
      p('alpha', '<w:spacing w:before="240" w:after="120"/><w:ind w:left="720"/>')
    );
    try {
      await flush();
      editor().surface!.selectAll();
      // Separate ticks, as a user has: select, then reach for the menu. The engine defers
      // its change notification, so the composable's slice lands on the tick after.
      await flush();
      open.value = true;
      await flush();

      expect((field(container, 'Before') as HTMLInputElement).value).toBe('12');
      expect((field(container, 'After') as HTMLInputElement).value).toBe('6');
      expect((field(container, 'Before text') as HTMLInputElement).value).toBe('0.5');
    } finally {
      app.unmount();
    }
  });

  test('a setting the selection disagrees about is indeterminate, and survives OK', async () => {
    const { container, app, open, editor } = mountDialog(p('one', '<w:keepNext/>') + p('two'));
    try {
      await flush();
      editor().surface!.selectAll();
      // Separate ticks, as a user has: select, then reach for the menu. The engine defers
      // its change notification, so the composable's slice lands on the tick after.
      await flush();
      open.value = true;
      await flush();

      expect(flagsOf(editor()).keepNext).toBeNull();
      const box = checkboxFor(container, 'Keep with next');
      // Indeterminate, NOT unchecked — unchecked would claim the paragraphs agree it is off.
      expect(box.indeterminate).toBe(true);

      okButton(container).click();
      await flush();
      // Untouched, so not written: an untouched field is not a decision.
      expect(flagsOf(editor()).keepNext).toBeNull();
    } finally {
      app.unmount();
    }
  });

  test('opens focused, so Escape closes it without the user tabbing in first', async () => {
    // Escape is bound on the overlay, so it only fires once focus is inside the dialog.
    // A dialog that opens with focus left on the document cannot be dismissed by keyboard.
    const { app, open, editor } = mountDialog(p('alpha'));
    try {
      await flush();
      editor().surface!.selectAll();
      await flush();
      open.value = true;
      await flush();

      const panel = document.querySelector('[role="dialog"]');
      expect(panel).not.toBeNull();
      expect(document.activeElement === panel || panel!.contains(document.activeElement)).toBe(
        true
      );

      // An Escape that an input method owns cancels the composition, not the dialog.
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })
      );
      await flush();
      expect(open.value).toBe(true);

      panel!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await flush();
      expect(open.value).toBe(false);
    } finally {
      app.unmount();
    }
  });

  test('every mixed field can actually be RESOLVED, not just shown as mixed', async () => {
    // Vue had tests that a mixed field survives an untouched OK, and none that resolving
    // one writes. A missing `resolve('lineSpacing')` on the rule select therefore shipped:
    // the select snapped back to blank, the value box stayed disabled, and a mixed line
    // spacing could not be corrected at all. React had the same case covered; the mirror
    // check does not compare the two dialogs, only the shared module.
    const { container, app, open, editor } = mountDialog(
      p('one', '<w:jc w:val="right"/><w:spacing w:line="400" w:lineRule="exact"/>') +
        p('two', '<w:jc w:val="left"/><w:spacing w:line="280" w:lineRule="exact"/>')
    );
    try {
      await flush();
      editor().surface!.selectAll();
      await flush();
      open.value = true;
      await flush();

      const alignment = field(container, 'Alignment') as HTMLSelectElement;
      const rule = field(container, 'Line spacing') as HTMLSelectElement;
      const at = field(container, 'At') as HTMLInputElement;
      expect(alignment.value).toBe('');
      expect(rule.value).toBe('');
      // Locked until a rule says what a number in it would mean.
      expect(at.disabled).toBe(true);

      const pick = (node: HTMLSelectElement, value: string) => {
        node.value = value;
        node.dispatchEvent(new Event('change', { bubbles: true }));
      };
      pick(alignment, 'center');
      pick(rule, 'exact');
      await flush();
      // The rule was accepted, which is the half that was broken.
      expect(rule.value).toBe('exact');
      expect(at.disabled).toBe(false);

      at.value = '16';
      at.dispatchEvent(new Event('input', { bubbles: true }));
      at.dispatchEvent(new Event('change', { bubbles: true }));
      await flush();

      okButton(container).click();
      await flush();

      const formatting = editor().snapshot().formatting;
      expect(formatting?.alignment).toBe('center');
      // POINTS, not sixteen line-heights.
      expect(formatting?.lineSpacing).toEqual({ rule: 'exact', value: 16 });
    } finally {
      app.unmount();
    }
  });

  test('a changed field is written, and only that field', async () => {
    const { container, app, open, editor } = mountDialog(p('alpha'));
    try {
      await flush();
      editor().surface!.selectAll();
      // Separate ticks, as a user has: select, then reach for the menu. The engine defers
      // its change notification, so the composable's slice lands on the tick after.
      await flush();
      open.value = true;
      await flush();

      const before = field(container, 'Before') as HTMLInputElement;
      before.value = '18';
      before.dispatchEvent(new Event('input', { bubbles: true }));
      before.dispatchEvent(new Event('change', { bubbles: true }));
      await flush();

      okButton(container).click();
      await flush();

      const formatting = editor().snapshot().formatting;
      expect(formatting?.spaceBeforePt).toBe(18);
      // The line spacing the box merely SHOWED was never authored, so the paragraph still
      // takes it from the cascade rather than carrying a value of its own.
      expect(formatting?.lineSpacing).toEqual({ rule: 'multiple', value: 1 });
      expect(serializeOoxmlPart(editor().surface!.session.part())).not.toContain('w:line=');
    } finally {
      app.unmount();
    }
  });
});

describe('the Vue Paragraph dialog Special indent', () => {
  test('choosing First line or Hanging starts at 0.5 in, and switching keeps the length', async () => {
    const { container, app, open, editor } = mountDialog(p('alpha'));
    try {
      await flush();
      open.value = true;
      await flush();
      const choose = async (kind: string) => {
        const special = field(container, 'Special') as HTMLSelectElement;
        special.value = kind;
        special.dispatchEvent(new Event('change', { bubbles: true }));
        await flush();
      };
      await choose('firstLine');
      const by = () => field(container, 'By') as HTMLInputElement;
      expect(by().value).toBe('0.5');
      by().value = '0.3';
      by().dispatchEvent(new Event('input', { bubbles: true }));
      by().dispatchEvent(new Event('change', { bubbles: true }));
      await flush();
      await choose('hanging');
      expect(by().value).toBe('0.3');
      okButton(container).click();
      await flush();
      expect(serializeOoxmlPart(editor().surface!.session.part())).toContain('w:hanging="432"');
    } finally {
      app.unmount();
    }
  });

  async function openSpecial(body: string) {
    const mounted = mountDialog(body);
    await flush();
    mounted.open.value = true;
    await flush();
    const choose = async (kind: string) => {
      const special = field(mounted.container, 'Special') as HTMLSelectElement;
      special.value = kind;
      special.dispatchEvent(new Event('change', { bubbles: true }));
      await flush();
    };
    const xml = () => serializeOoxmlPart(mounted.editor().surface!.session.part());
    return { ...mounted, choose, xml };
  }

  test('choosing First line writes the default length on OK', async () => {
    const { container, app, editor, choose } = await openSpecial(p('one'));
    try {
      await choose('firstLine');
      okButton(container).click();
      await flush();
      expect(editor().surface!.formatting().indent?.firstLine).toBe(720);
    } finally {
      app.unmount();
    }
  });

  test('a round trip from (none) through First line back to (none) writes nothing', async () => {
    const { container, app, choose, xml } = await openSpecial(p('one'));
    try {
      const before = xml();
      await choose('firstLine');
      await choose('none');
      okButton(container).click();
      await flush();
      expect(xml()).toBe(before);
    } finally {
      app.unmount();
    }
  });
});

describe('Vue dialog composition', () => {
  test('replaces Apply with asChild while preserving the command and default fields', async () => {
    const mounted = mountDialog(p('alpha'), {
      children: () => [
        h(
          DocxEditorParagraphDialog.Apply,
          { asChild: true },
          { default: () => h('button', { 'data-custom-apply': '' }, 'Save paragraph') }
        ),
      ],
    });
    try {
      await flush();
      mounted.editor().surface!.selectAll();
      await flush();
      mounted.open.value = true;
      await flush();
      const input = field(mounted.container, 'Before') as HTMLInputElement;
      input.value = '18';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await flush();
      expect(document.querySelectorAll('[data-docx-part="apply"]').length).toBe(1);
      (document.querySelector('[data-custom-apply]') as HTMLButtonElement).click();
      await flush();
      expect(mounted.open.value).toBe(false);
      expect(mounted.editor().snapshot().formatting?.spaceBeforePt).toBe(18);
    } finally {
      mounted.app.unmount();
    }
  });
  test('a custom layout that chooses First line starts at the same default length', async () => {
    const Custom = defineComponent({
      setup() {
        // Vue composables run in setup; this is not a React hook.
        // eslint-disable-next-line react-hooks/rules-of-hooks
        const dialog = useParagraphDialog();
        return () =>
          h(
            'button',
            { 'data-custom-control': '', onClick: () => dialog.setValue('special', 'firstLine') },
            String(dialog.values.value.specialBy)
          );
      },
    });
    const mounted = mountDialog(p('alpha'), {
      preset: false,
      children: () => [h(Custom), h(DocxEditorParagraphDialog.Apply)],
    });
    try {
      await flush();
      mounted.open.value = true;
      await flush();
      const control = document.querySelector('[data-custom-control]') as HTMLButtonElement;
      control.click();
      await flush();
      expect(control.textContent).toBe('720');
      (document.querySelector('[data-docx-part="apply"]') as HTMLButtonElement).click();
      await flush();
      expect(serializeOoxmlPart(mounted.editor().surface!.session.part())).toContain(
        'w:firstLine="720"'
      );
    } finally {
      mounted.app.unmount();
    }
  });
  test('custom layout and hook control preserve Apply and resolve mixed state', async () => {
    const Custom = defineComponent({
      setup() {
        // Vue composables run in setup; this is not a React hook.
        // eslint-disable-next-line react-hooks/rules-of-hooks
        const dialog = useParagraphDialog();
        return () =>
          h(
            'button',
            { 'data-custom-control': '', onClick: () => dialog.setValue('alignment', 'right') },
            dialog.values.value.alignment
          );
      },
    });
    const mounted = mountDialog(p('alpha'), {
      preset: false,
      children: () => [
        h(DocxEditorParagraphDialog.Cancel),
        h(Custom),
        h(DocxEditorParagraphDialog.Field, { name: 'spaceBefore' }),
        h(DocxEditorParagraphDialog.Apply),
      ],
    });
    try {
      await flush();
      mounted.editor().surface!.selectAll();
      await flush();
      mounted.open.value = true;
      await flush();
      expect(document.querySelector('[data-docx-part="header"]')).toBeNull();
      const panel = document.querySelector('[data-docx-dialog="paragraph"]')!;
      expect(panel.firstElementChild?.getAttribute('data-docx-part')).toBe('cancel');
      (document.querySelector('[data-custom-control]') as HTMLButtonElement).click();
      await flush();
      (document.querySelector('[data-docx-part="apply"]') as HTMLButtonElement).click();
      await flush();
      expect(mounted.editor().snapshot().formatting?.alignment).toBe('right');
      expect(mounted.open.value).toBe(false);
    } finally {
      mounted.app.unmount();
    }
  });

  test('a custom layout reads and sets the direction through useParagraphDialog', async () => {
    const Custom = defineComponent({
      setup() {
        // Vue composables run in setup; this is not a React hook.
        // eslint-disable-next-line react-hooks/rules-of-hooks
        const dialog = useParagraphDialog();
        return () =>
          h(
            'button',
            { 'data-custom-direction': '', onClick: () => dialog.setValue('direction', 'rtl') },
            dialog.values.value.direction
          );
      },
    });
    const mounted = mountDialog(p('alpha'), {
      preset: false,
      children: () => [h(Custom), h(DocxEditorParagraphDialog.Apply)],
    });
    try {
      await flush();
      mounted.editor().surface!.selectAll();
      await flush();
      mounted.open.value = true;
      await flush();
      const control = document.querySelector('[data-custom-direction]') as HTMLButtonElement;
      expect(control.textContent).toBe('ltr');
      control.click();
      await flush();
      expect(control.textContent).toBe('rtl');
      (document.querySelector('[data-docx-part="apply"]') as HTMLButtonElement).click();
      await flush();
      expect(mounted.editor().snapshot().formatting?.direction).toBe('rtl');
      expect(mounted.open.value).toBe(false);
    } finally {
      mounted.app.unmount();
    }
  });
});

test('a Paragraph draft cannot apply to a replacement document before the next render', async () => {
  const mounted = mountDialog(p('first'));
  try {
    await flush();
    mounted.editor().surface!.selectAll();
    await flush();
    mounted.open.value = true;
    await flush();
    const before = field(mounted.container, 'Before') as HTMLInputElement;
    before.value = '18';
    before.dispatchEvent(new Event('input', { bubbles: true }));
    await flush();
    const apply = document.querySelector('[data-docx-part="apply"]') as HTMLButtonElement;
    mounted.editor().load(docx(p('replacement')));
    apply.click();
    await flush();
    expect(mounted.open.value).toBe(false);
    mounted.editor().surface!.selectAll();
    await flush();
    expect(mounted.editor().snapshot().formatting?.spaceBeforePt).not.toBe(18);
  } finally {
    mounted.app.unmount();
  }
});

describe('the Vue Paragraph dialog Direction field', () => {
  const pick = (node: HTMLSelectElement, value: string) => {
    node.value = value;
    node.dispatchEvent(new Event('change', { bubbles: true }));
  };

  test('seeds the current direction, and OK writes the one you pick', async () => {
    const { container, app, open, editor } = mountDialog(p('alpha', '<w:bidi/>'));
    try {
      await flush();
      editor().surface!.selectAll();
      await flush();
      open.value = true;
      await flush();

      const direction = field(container, 'Direction') as HTMLSelectElement;
      expect(direction.value).toBe('rtl');
      pick(direction, 'ltr');
      await flush();
      okButton(container).click();
      await flush();
      expect(editor().snapshot().formatting?.direction).toBe('ltr');
    } finally {
      app.unmount();
    }
  });

  test('a mixed selection opens blank, stays mixed if untouched, and resolves when set', async () => {
    const { container, app, open, editor } = mountDialog(p('one', '<w:bidi/>') + p('two'));
    try {
      await flush();
      editor().surface!.selectAll();
      await flush();
      open.value = true;
      await flush();
      expect(editor().snapshot().formatting?.disagrees?.direction).toBe(true);
      expect((field(container, 'Direction') as HTMLSelectElement).value).toBe('');

      // Untouched: OK writes nothing, so the paragraphs keep their own directions.
      okButton(container).click();
      await flush();
      expect(open.value).toBe(false);
      expect(editor().snapshot().canUndo).toBe(false);

      open.value = true;
      await flush();
      const direction = field(container, 'Direction') as HTMLSelectElement;
      expect(direction.value).toBe('');
      pick(direction, 'rtl');
      await flush();
      okButton(container).click();
      await flush();
      expect(editor().snapshot().formatting?.direction).toBe('rtl');
      expect(editor().snapshot().formatting?.disagrees?.direction).toBe(false);
    } finally {
      app.unmount();
    }
  });

  test('a cleared mixed indent goes back to mixed, so OK writes nothing', async () => {
    const { container, app, open, editor } = mountDialog(
      p('one', '<w:ind w:left="720"/>') + p('two', '<w:ind w:left="1440"/>')
    );
    try {
      await flush();
      editor().surface!.selectAll();
      await flush();
      open.value = true;
      await flush();
      const before = () => field(container, 'Before text') as HTMLInputElement;
      expect(before().value).toBe('');
      type(before(), '2');
      await flush();
      type(before(), '');
      await flush();
      // The placeholder says the selection disagrees again.
      expect(before().placeholder).toBe('Mixed');
      okButton(container).click();
      await flush();
      expect(editor().snapshot().canUndo).toBe(false);
      expect(editor().surface!.formatting().indent?.mixed.left).toBe(true);
    } finally {
      app.unmount();
    }
  });

  test('Before text and After text take a negative indent', async () => {
    const { container, app, open, editor } = mountDialog(p('one'));
    try {
      await flush();
      open.value = true;
      await flush();
      const before = field(container, 'Before text') as HTMLInputElement;
      const after = field(container, 'After text') as HTMLInputElement;
      expect(before.hasAttribute('min')).toBe(false);
      expect(after.hasAttribute('min')).toBe(false);
      type(before, '-0.5');
      type(after, '-0.25');
      await flush();
      okButton(container).click();
      await flush();
      expect(editor().surface!.formatting().indent?.left).toBe(-720);
      expect(editor().surface!.formatting().indent?.right).toBe(-360);
    } finally {
      app.unmount();
    }
  });
});

describe('the Vue Paragraph dialog spacing fields', () => {
  test('a cleared spacing field writes nothing, and blur shows the stored value', async () => {
    const { container, app, open, editor } = mountDialog(
      p('one', '<w:spacing w:before="240" w:after="120" w:line="360" w:lineRule="auto"/>')
    );
    try {
      await flush();
      open.value = true;
      await flush();
      const before = () => field(container, 'Before') as HTMLInputElement;
      for (const label of ['Before', 'After', 'At']) {
        type(field(container, label) as HTMLInputElement, '');
        await flush();
        // The cleared text stays while the field is edited, instead of a written 0.
        expect((field(container, label) as HTMLInputElement).value).toBe('');
      }
      before().dispatchEvent(new Event('blur'));
      await flush();
      expect(before().value).toBe('12');
      okButton(container).click();
      await flush();
      expect(editor().snapshot().canUndo).toBe(false);
      expect(editor().surface!.formatting().spaceBeforePt).toBe(12);
      expect(editor().surface!.formatting().spaceAfterPt).toBe(6);
    } finally {
      app.unmount();
    }
  });

  test('a cleared field after a typed value keeps the typed value', async () => {
    const { container, app, open, editor } = mountDialog(p('one', '<w:spacing w:before="240"/>'));
    try {
      await flush();
      open.value = true;
      await flush();
      type(field(container, 'Before') as HTMLInputElement, '18');
      await flush();
      type(field(container, 'Before') as HTMLInputElement, '');
      await flush();
      okButton(container).click();
      await flush();
      expect(editor().surface!.formatting().spaceBeforePt).toBe(18);
    } finally {
      app.unmount();
    }
  });

  test('a negative spacing shows the clamped 0', async () => {
    const { container, app, open } = mountDialog(p('one', '<w:spacing w:before="240"/>'));
    try {
      await flush();
      open.value = true;
      await flush();
      type(field(container, 'Before') as HTMLInputElement, '-4');
      await flush();
      expect((field(container, 'Before') as HTMLInputElement).value).toBe('0');
    } finally {
      app.unmount();
    }
  });

  test('an At value below the field minimum is clamped, so OK applies instead of refusing', async () => {
    for (const [rule, typed, shown, value] of [
      ['exact', '0', '0.05', 0.05],
      ['multiple', '-2', '0.01', 0.01],
    ] as const) {
      const { container, app, open, editor } = mountDialog(p('one'));
      try {
        await flush();
        open.value = true;
        await flush();
        const select = field(container, 'Line spacing') as HTMLSelectElement;
        select.value = rule;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await flush();
        const at = () => field(container, 'At') as HTMLInputElement;
        type(at(), typed);
        await flush();
        at().dispatchEvent(new Event('blur'));
        await flush();
        // The field shows the value that OK writes.
        expect(at().value).toBe(shown);
        okButton(container).click();
        await flush();
        expect(document.querySelector('[data-docx-dialog="paragraph"]')).toBeNull();
        expect(editor().surface!.formatting().lineSpacing).toEqual({ rule, value });
      } finally {
        app.unmount();
      }
    }
  });

  test('a cleared mixed spacing field goes back to mixed, so OK writes nothing', async () => {
    const { container, app, open, editor } = mountDialog(
      p('one', '<w:spacing w:before="240"/>') + p('two', '<w:spacing w:before="120"/>')
    );
    try {
      await flush();
      editor().surface!.selectAll();
      await flush();
      open.value = true;
      await flush();
      const before = () => field(container, 'Before') as HTMLInputElement;
      expect(before().placeholder).toBe('Mixed');
      type(before(), '30');
      await flush();
      expect(before().placeholder).toBe('');
      type(before(), '');
      await flush();
      expect(before().placeholder).toBe('Mixed');
      okButton(container).click();
      await flush();
      expect(editor().snapshot().canUndo).toBe(false);
      expect(editor().surface!.formatting().spaceBeforePt).toBeNull();
    } finally {
      app.unmount();
    }
  });
});

/** Type text into a number field, the way an `input` event reports it. */
function type(node: HTMLInputElement, text: string): void {
  node.value = text;
  node.dispatchEvent(new Event('input', { bubbles: true }));
}
