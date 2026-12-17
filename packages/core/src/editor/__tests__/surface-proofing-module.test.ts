// Browser proofing is a module (`EditorModule.proofing`). Without one, the painted pages have
// `spellcheck="false"` and nothing is bound. With one, the surface binds it once, with a host
// whose edits go through the typing path, and destroys it with the surface.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { paragraphTextOf } from '@docx-editor.dev/core/store';
import type { LayoutScope } from '../../layout/index.ts';
import type { ProofingHost, ProofingModuleContribution } from '../../contracts/modules.ts';
import { resolveEditorModules } from '../../contracts/modules.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { bindProofingModule } from '../surface-proofing-host.ts';
import type { PaginatedSurfaceRuntimeOptions } from '../surface-runtime-options.ts';
import { moduleOptions } from '../surface-runtime-options.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(text: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`
    ),
  });
}

function mount(options: PaginatedSurfaceRuntimeOptions = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, docx('I recieve it'), options);
  if (!opened.ok) throw new Error(opened.reason);
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  return {
    surface: opened.surface,
    pages,
    dispose() {
      opened.surface.destroy();
      container.remove();
    },
  };
}

describe('browser proofing module', () => {
  test('without a module, the pages are not spellchecked', () => {
    expect(moduleOptions(resolveEditorModules([]))).toEqual({});
    const mounted = mount();
    try {
      expect(mounted.pages.spellcheck).toBe(false);
    } finally {
      mounted.dispose();
    }
  });

  test('a module binds once, edits through the typing path, and is destroyed', () => {
    let host: ProofingHost | null = null;
    let binds = 0;
    let destroyed = 0;
    const proofing: ProofingModuleContribution = {
      bind(next) {
        binds += 1;
        host = next;
        return { takeNativeFocus: () => false, destroy: () => (destroyed += 1) };
      },
    };
    expect(moduleOptions(resolveEditorModules([{ id: 'proofing', proofing }]))).toEqual({
      proofing,
    });
    const mounted = mount({ proofing });
    try {
      expect(binds).toBe(1);
      const bound = host as ProofingHost | null;
      if (!bound) throw new Error('not bound');
      expect(bound.pages).toBe(mounted.pages);
      const paragraphId = mounted.surface.session.paragraphIds()[0]!;
      expect(bound.textOf(paragraphId)).toBe('I recieve it');
      expect(bound.paintedText(paragraphId, null)).toBe('I recieve it');
      bound.setSelection({
        anchor: { paragraphId, offset: 2 },
        head: { paragraphId, offset: 9 },
      });
      bound.type('receive');
      expect(bound.textOf(paragraphId)).toBe('I receive it');
      expect(mounted.surface.state().canUndo).toBe(true);
    } finally {
      mounted.dispose();
    }
    expect(destroyed).toBe(1);
  });

  /** A proofing module that binds nothing: it only turns script-range adoption on. */
  const inert: ProofingModuleContribution = {
    bind: () => ({ takeNativeFocus: () => false, destroy() {} }),
  };

  test('a custom correction needs a selected word on these pages', () => {
    const hosts: ProofingHost[] = [];
    const mounted = mount({
      proofing: {
        bind(host) {
          hosts.push(host);
          return inert.bind(host);
        },
      },
    });
    try {
      const host = hosts[0]!;
      const paragraphId = mounted.surface.session.paragraphIds()[0]!;
      mounted.pages.focus();
      const caret = { paragraphId, offset: 2 };
      mounted.surface.setSelection({ anchor: caret, head: caret });
      let applied = 0;
      const replace = () => {
        applied++;
        host.type('receive');
      };
      host.adoptPendingSelection(replace);
      expect(applied).toBe(0);
      expect(mounted.surface.refusalSince(0)).toBe('the proofing selection changed');
      selectFromScript(mounted.pages, 2, 7);
      host.adoptPendingSelection(replace);
      expect(applied).toBe(1);
      expect(host.textOf(paragraphId)).toBe('I receive it');
    } finally {
      document.getSelection()?.removeAllRanges();
      mounted.dispose();
    }
  });

  /**
   * Select the first `length` characters of the word span that starts at `start`, as an
   * extension does just before its fix. A browser queues the `selectionchange`, so the fix
   * arrives first. The test DOM fires it at once, so it is held back here.
   */
  function selectFromScript(pages: HTMLElement, start: number, length: number): void {
    const span = pages.querySelector<HTMLElement>(`span[data-start="${start}"]`)!;
    const queued = (event: Event): void => event.stopImmediatePropagation();
    window.addEventListener('selectionchange', queued, true);
    document.addEventListener('selectionchange', queued, true);
    try {
      document.getSelection()!.setBaseAndExtent(span.firstChild!, 0, span.firstChild!, length);
    } finally {
      window.removeEventListener('selectionchange', queued, true);
      document.removeEventListener('selectionchange', queued, true);
    }
  }

  // The browser may deliver the clipboard event before selectionchange. Use the
  // selected w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) even without a proofing module.
  for (const action of ['copy', 'cut', 'paste'] as const) {
    test(`a queued gesture determines the ${action} target without proofing`, async () => {
      const { pages, surface, dispose } = mount();
      try {
        pages.focus();
        const paragraphId = surface.session.paragraphIds()[0]!;
        surface.setSelection({
          anchor: { paragraphId, offset: 10 },
          head: { paragraphId, offset: 12 },
        });
        await Promise.resolve();
        const init = { bubbles: true, cancelable: true };
        pages.dispatchEvent(new Event('selectstart', init));
        selectFromScript(pages, 2, 7);
        const key = { copy: 'c', cut: 'x', paste: 'v' }[action];
        pages.dispatchEvent(new KeyboardEvent('keydown', { ...init, key: 'Meta', metaKey: true }));
        pages.dispatchEvent(new KeyboardEvent('keydown', { ...init, key, metaKey: true }));
        const clipboardData = new DataTransfer();
        if (action === 'paste') clipboardData.setData('text/plain', 'receive');
        pages.dispatchEvent(new ClipboardEvent(action, { ...init, clipboardData }));
        surface.flushPendingInput();
        if (action !== 'paste') expect(clipboardData.getData('text/plain')).toBe('recieve');
        // Cutting a word between two spaces removes one adjacent space.
        const text = { copy: 'I recieve it', cut: 'I it', paste: 'I receive it' }[action];
        expect(surface.session.bodyText()).toBe(text);
      } finally {
        dispose();
      }
    });
  }

  function typeText(pages: HTMLElement, data: string): void {
    pages.dispatchEvent(
      new InputEvent('beforeinput', {
        inputType: 'insertText',
        data,
        bubbles: true,
        cancelable: true,
      })
    );
  }

  // The host and the extension each select a different w:t (CT_Text,
  // ECMA-376 Part 1 §17.3.3.31) in the same task. WebKit sends beforeinput first.
  test('an immediate script replacement leaves the previously selected word alone', () => {
    const mounted = mount({ proofing: inert });
    try {
      const paragraphId = mounted.surface.session.paragraphIds()[0]!;
      mounted.pages.focus();
      mounted.surface.setSelection({
        anchor: { paragraphId, offset: 10 },
        head: { paragraphId, offset: 12 },
      });
      selectFromScript(mounted.pages, 2, 7);
      typeText(mounted.pages, 'receive');
      mounted.surface.flushPendingInput();
      expect(paragraphTextOf(mounted.surface.session.part(), paragraphId)).toBe('I receive it');
      mounted.surface.undo();
      expect(paragraphTextOf(mounted.surface.session.part(), paragraphId)).toBe('I recieve it');
    } finally {
      document.getSelection()?.removeAllRanges();
      mounted.dispose();
    }
  });

  test('with a module, typing takes up a range that an extension selected from script', async () => {
    const mounted = mount({ proofing: inert });
    try {
      const paragraphId = mounted.surface.session.paragraphIds()[0]!;
      mounted.pages.focus();
      mounted.surface.setSelection({
        anchor: { paragraphId, offset: 12 },
        head: { paragraphId, offset: 12 },
      });
      // The extension selects in a later task, after the surface's own write has settled.
      await new Promise((resolve) => setTimeout(resolve, 20));
      selectFromScript(mounted.pages, 2, 7);
      typeText(mounted.pages, 'receive');
      mounted.surface.flushPendingInput();
      expect(paragraphTextOf(mounted.surface.session.part(), paragraphId)).toBe('I receive it');
    } finally {
      document.getSelection()?.removeAllRanges();
      mounted.dispose();
    }
  });

  // A background paint can run after an extension selects the word but before
  // selectionchange. WebKit then sends a replacement with no target range.
  for (const enabled of [true, false]) {
    test(`repaint before a replacement with proofing ${enabled ? 'on' : 'off'}`, () => {
      const mounted = mount(enabled ? { proofing: inert } : {});
      try {
        const paragraphId = mounted.surface.session.paragraphIds()[0]!;
        mounted.pages.focus();
        const caret = { paragraphId, offset: 12 };
        mounted.surface.setSelection({ anchor: caret, head: caret });
        selectFromScript(mounted.pages, 2, 7);
        mounted.surface.contentControls.setShowAll(true);
        expect(document.getSelection()?.toString()).toBe(enabled ? 'recieve' : '');
        mounted.pages.dispatchEvent(
          new InputEvent('beforeinput', {
            inputType: 'insertReplacementText',
            data: 'receive',
            bubbles: true,
            cancelable: true,
          })
        );
        mounted.surface.flushPendingInput();
        expect(paragraphTextOf(mounted.surface.session.part(), paragraphId)).toBe(
          enabled ? 'I receive it' : 'I recieve itreceive'
        );
        mounted.surface.undo();
        expect(paragraphTextOf(mounted.surface.session.part(), paragraphId)).toBe('I recieve it');
      } finally {
        document.getSelection()?.removeAllRanges();
        mounted.dispose();
      }
    });
  }

  test('without a module, a script range does not move the model selection', async () => {
    const mounted = mount();
    try {
      const paragraphId = mounted.surface.session.paragraphIds()[0]!;
      mounted.pages.focus();
      mounted.surface.setSelection({
        anchor: { paragraphId, offset: 12 },
        head: { paragraphId, offset: 12 },
      });
      // The extension selects in a later task, after the surface's own write has settled.
      await new Promise((resolve) => setTimeout(resolve, 20));
      selectFromScript(mounted.pages, 2, 7);
      typeText(mounted.pages, '!');
      mounted.surface.flushPendingInput();
      expect(paragraphTextOf(mounted.surface.session.part(), paragraphId)).toBe('I recieve it!');
    } finally {
      document.getSelection()?.removeAllRanges();
      mounted.dispose();
    }
  });

  for (const firstMirror of [true, false]) {
    test(`two extension corrections keep separate ranges with an earlier mirror ${firstMirror}`, () => {
      const { pages, surface, dispose } = mount({ proofing: inert });
      try {
        const paragraphId = surface.session.paragraphIds()[0]!;
        pages.focus();
        if (firstMirror) {
          const caret = { paragraphId, offset: 12 };
          surface.setSelection({ anchor: caret, head: caret });
        }
        const replace = (start: number, length: number, data: string) => {
          selectFromScript(pages, start, length);
          pages.dispatchEvent(
            new InputEvent('beforeinput', {
              inputType: 'insertReplacementText',
              data,
              cancelable: true,
              bubbles: true,
            })
          );
          surface.flushPendingInput();
        };
        const text = () => paragraphTextOf(surface.session.part(), paragraphId);
        replace(2, 7, 'receive');
        expect(text()).toBe('I receive it');
        replace(10, 2, 'them');
        expect(text()).toBe('I receive them');
        surface.undo();
        expect(text()).toBe('I receive it');
        surface.undo();
        expect(text()).toBe('I recieve it');
      } finally {
        document.getSelection()?.removeAllRanges();
        dispose();
      }
    });
  }

  test('with a module, a range the browser parks after a replacement is not taken up', async () => {
    const mounted = mount({ proofing: inert });
    try {
      const paragraphId = mounted.surface.session.paragraphIds()[0]!;
      mounted.pages.focus();
      mounted.surface.setSelection({
        anchor: { paragraphId, offset: 12 },
        head: { paragraphId, offset: 12 },
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      // Autocorrect replaces "it" before the caret. The browser then parks its selection over
      // the text it wanted to replace, with its `selectionchange` still queued.
      const replacement = new InputEvent('beforeinput', {
        inputType: 'insertReplacementText',
        data: 'IT',
        bubbles: true,
        cancelable: true,
      });
      const target = document.createTextNode('it');
      Object.defineProperty(replacement, 'getTargetRanges', {
        value: () => [
          { startContainer: target, startOffset: 0, endContainer: target, endOffset: 2 },
        ],
      });
      mounted.pages.dispatchEvent(replacement);
      mounted.surface.flushPendingInput();
      expect(paragraphTextOf(mounted.surface.session.part(), paragraphId)).toBe('I recieve IT');
      // The park comes a task later, after the replacement's commit has painted.
      await new Promise((resolve) => setTimeout(resolve, 0));
      selectFromScript(mounted.pages, 2, 7);
      mounted.surface.contentControls.setShowAll(true);
      expect(document.getSelection()?.toString()).toBe('');
      selectFromScript(mounted.pages, 2, 7);
      typeText(mounted.pages, '!');
      mounted.surface.flushPendingInput();
      expect(paragraphTextOf(mounted.surface.session.part(), paragraphId)).toBe('I recieve IT!');
    } finally {
      document.getSelection()?.removeAllRanges();
      mounted.dispose();
    }
  });

  test('with a module, a script range after an autocorrect and more typing is taken up', async () => {
    const mounted = mount({ proofing: inert });
    // Two ticks are longer than the 1 s limit on reading a range as the browser's park. Here the
    // browser does not park, so the limit, not the park's echo, ends the block.
    const tick = () => new Promise((resolve) => setTimeout(resolve, 600));
    try {
      const paragraphId = mounted.surface.session.paragraphIds()[0]!;
      mounted.pages.focus();
      mounted.surface.setSelection({
        anchor: { paragraphId, offset: 12 },
        head: { paragraphId, offset: 12 },
      });
      await tick();
      const replacement = new InputEvent('beforeinput', {
        inputType: 'insertReplacementText',
        data: 'IT',
        bubbles: true,
        cancelable: true,
      });
      const target = document.createTextNode('it');
      Object.defineProperty(replacement, 'getTargetRanges', {
        value: () => [
          { startContainer: target, startOffset: 0, endContainer: target, endOffset: 2 },
        ],
      });
      mounted.pages.dispatchEvent(replacement);
      await tick();
      typeText(mounted.pages, '!');
      mounted.surface.flushPendingInput();
      await tick();
      selectFromScript(mounted.pages, 2, 7);
      typeText(mounted.pages, 'receive');
      mounted.surface.flushPendingInput();
      expect(paragraphTextOf(mounted.surface.session.part(), paragraphId)).toBe('I receive IT!');
    } finally {
      document.getSelection()?.removeAllRanges();
      mounted.dispose();
    }
  });

  /** Write `text` into the painted word span at `start`, as `execCommand` does, and fire `input`. */
  function writeStray(pages: HTMLElement, start: number, text: string): void {
    const span = pages.querySelector<HTMLElement>(`span[data-start="${start}"]`)!;
    span.firstChild!.textContent = text;
    pages.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: text }));
  }

  /** The painted text of the first paragraph. */
  function paintedText(pages: HTMLElement): string {
    return [...pages.querySelectorAll<HTMLElement>('span[data-start]')]
      .map((span) => span.textContent)
      .join('');
  }

  test('without a module, a write with no beforeinput is repainted from the document', () => {
    const mounted = mount();
    try {
      const paragraphId = mounted.surface.session.paragraphIds()[0]!;
      writeStray(mounted.pages, 2, 'receive ');
      expect(paintedText(mounted.pages)).toBe('I recieve it');
      expect(paragraphTextOf(mounted.surface.session.part(), paragraphId)).toBe('I recieve it');
    } finally {
      mounted.dispose();
    }
  });

  test('without a module, an input after the surface own beforeinput is not repainted', () => {
    const mounted = mount();
    try {
      mounted.pages.dispatchEvent(
        new InputEvent('beforeinput', { inputType: 'insertText', data: 'x', cancelable: true })
      );
      writeStray(mounted.pages, 2, 'receive ');
      expect(paintedText(mounted.pages)).toBe('I receive it');
    } finally {
      mounted.dispose();
    }
  });

  // A collaborator's edit can land while the paint is deferred. The painted offsets are then a
  // revision behind, and a readback would type over the collaborator's text.
  test('a pending layout permits a correction only in an unchanged, selected paragraph', () => {
    let owed = false;
    let composing = false;
    let pending: LayoutScope | null = null;
    const other: LayoutScope = {
      impact: 'text-local',
      paragraphIds: new Set(['other']),
      created: new Set(),
      deleted: new Set(),
      dependencyKeys: new Set(),
      structural: false,
      revision: 1,
    };
    const pages = document.createElement('div');
    const span = document.createElement('span');
    span.dataset.paragraphId = 'p';
    span.textContent = 'receive';
    pages.append(span);
    document.body.append(pages);
    const selection = {
      anchor: { paragraphId: 'p', offset: 0 },
      head: { paragraphId: 'p', offset: 7 },
    };
    let host: ProofingHost | null = null;
    const binding = bindProofingModule(
      {
        bind(next) {
          host = next;
          return { takeNativeFocus: () => false, destroy() {} };
        },
      },
      {
        pages,
        sync: {
          mirrorToDom() {},
          adoptBeforeInput: () => true,
          refuseProofingRange: () => {},
          holdDomSelection() {},
          isComposing: () => false,
          composedPending: () => composing,
        },
        surface: { type() {}, deleteSelection() {}, flushPendingInput() {} },
        textOf: () => '',
        selection: () => selection,
        setSelection() {},
        render() {},
        around: (_event, run) => run(),
        paintStale: () => owed,
        pendingLayout: () => pending,
      }
    );
    const bound = host as ProofingHost | null;
    if (!bound) throw new Error('not bound');
    const dom = document.getSelection()!;
    try {
      expect(bound.typingPending()).toBe(false);
      owed = true;
      expect(bound.typingPending()).toBe(true);
      owed = false;
      pending = other;
      dom.removeAllRanges();
      expect(bound.typingPending()).toBe(true);
      const range = document.createRange();
      range.selectNodeContents(span.firstChild!);
      dom.addRange(range);
      expect(dom.isCollapsed).toBe(false);
      expect(bound.typingPending()).toBe(true);
      dom.collapse(document.body, 0);
      expect(bound.typingPending()).toBe(true);
      dom.collapse(span, 1);
      expect(bound.typingPending()).toBe(false);
      dom.collapse(span.firstChild!, 7);
      expect(bound.typingPending()).toBe(false);
      // Firefox can leave the corrected word outside the original w:r (CT_R,
      // ECMA-376 Part 1 §17.3.2.25). The removed range must match both ends.
      const loose = document.createTextNode('receive');
      pages.prepend(loose);
      dom.collapse(loose, 7);
      expect(bound.typingPending()).toBe(true);
      expect(bound.typingPending(selection)).toBe(false);
      const reversed = { anchor: selection.head, head: selection.anchor };
      expect(bound.typingPending(reversed)).toBe(true);
      for (const mismatch of [
        { anchor: { paragraphId: 'p', offset: 1 } },
        { head: { paragraphId: 'p', offset: 6 } },
        { anchor: { paragraphId: 'other', offset: 0 } },
        { head: { paragraphId: 'other', offset: 7 } },
      ]) {
        expect(bound.typingPending({ ...selection, ...mismatch })).toBe(true);
      }
      pending = { ...other, paragraphIds: new Set(['p']) };
      expect(bound.typingPending(selection)).toBe(true);
      pending = other;
      dom.collapse(loose, 3);
      expect(bound.typingPending(selection)).toBe(true);
      dom.collapse(span.firstChild!, 7);
      loose.remove();
      composing = true;
      expect(bound.typingPending()).toBe(true);
      composing = false;
      owed = true;
      expect(bound.typingPending()).toBe(true);
      owed = false;
      for (const change of [
        { paragraphIds: new Set(['p', 'other']) },
        { paragraphIds: new Set<string>() },
        { structural: true },
        { created: new Set(['other']) },
        { deleted: new Set(['other']) },
        { impact: 'paragraph-local' as const },
        { impact: 'flow-structural' as const },
        { impact: 'global' as const },
      ]) {
        pending = { ...other, ...change };
        expect(bound.typingPending()).toBe(true);
      }
      pending = other;
      span.dataset.paragraphId = 'different';
      expect(bound.typingPending()).toBe(true);
      span.dataset.paragraphId = 'p';
      selection.head.paragraphId = 'other';
      expect(bound.typingPending()).toBe(true);
      selection.head = selection.anchor;
      expect(bound.typingPending()).toBe(true);
    } finally {
      dom.removeAllRanges();
      pages.remove();
      binding?.destroy();
    }
  });
});
