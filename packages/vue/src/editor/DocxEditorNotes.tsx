import { renderPopup } from './popup-renderer';
import {
  hostWindowOf,
  isHTMLElementNode,
  listenForMenuDismiss,
  listenForOutsidePress,
  noteMenuScopeOf,
  type HostWindow,
} from '@docx-editor.dev/core/editor';
import { usePopupConfig } from './popup-config';
import {
  DocxEditorNotePreview,
  DocxEditorNotesContextMenu,
  type DocxEditorNotesContextMenuProps,
} from './note-popup-parts';
export {
  DocxEditorNotePreview,
  DocxEditorNotesContextMenu,
  type DocxEditorNotePreviewProps,
  type DocxEditorNotesContextMenuProps,
} from './note-popup-parts';
import { computed, defineComponent, h, ref, watch, type PropType } from 'vue';
import type { EditorCommand } from '@docx-editor.dev/core/contracts/editor';
import { useTranslation } from '../i18n';
import { Z_INDEX } from '../styles/zIndex';
import { useDocxEditor } from './context';
import { guardToolbarMousedown } from './toolbar/ToolbarButton';
import { useNotePropertiesState, useNoteScopeState } from './useNoteScopeState';
import { useScopedChromeAnchor } from './useScopedChromeAnchor';

const NOTE_SCOPE_RE = /^(footnote|endnote):(-?\d{1,10})$/;

function parseNoteScopeId(
  id: string
): { readonly noteKind: 'footnote' | 'endnote'; readonly noteId: number } | null {
  const match = NOTE_SCOPE_RE.exec(id);
  if (!match) return null;
  const noteId = Number(match[2]);
  if (!Number.isInteger(noteId)) return null;
  return { noteKind: match[1] as 'footnote' | 'endnote', noteId };
}

/** @public */
export interface DocxEditorNotesChromeProps {
  className?: string;
}

type NotePreview = {
  readonly scopeId: string;
  readonly text: string;
  readonly x: number;
  readonly y: number;
};

function isTouchPrimary(node: Node): boolean {
  const view = hostWindowOf(node);
  if (typeof view.matchMedia !== 'function') return false;
  return view.matchMedia('(pointer: coarse)').matches;
}

function useCommandGate(command: EditorCommand) {
  const editorRef = useDocxEditor();
  return computed(() => {
    if (!editorRef.value) return { enabled: false, reason: 'editor is not ready' };
    const result = editorRef.value.can(command);
    return result.ok
      ? { enabled: true, reason: null }
      : { enabled: false, reason: result.reason ?? null };
  });
}

const NoteStoryOptions = defineComponent({
  name: 'NoteStoryOptions',
  props: {
    onOpenProperties: { type: Function as PropType<() => void>, required: true },
    onClose: { type: Function as PropType<() => void>, required: true },
  },
  setup(props) {
    const { t } = useTranslation();
    const open = ref(false);
    const menuRef = ref<HTMLDivElement | null>(null);

    watch(open, (isOpen, _, onCleanup) => {
      if (!isOpen) return;
      onCleanup(
        listenForOutsidePress({
          popup: menuRef.value,
          close: () => {
            open.value = false;
          },
        })
      );
    });

    return () => (
      <div ref={menuRef} class="docx-hf-chrome__options">
        <button
          type="button"
          class="docx-context-bar__options-trigger"
          data-testid="docx-notes-options"
          aria-expanded={open.value}
          aria-haspopup="menu"
          onMousedown={guardToolbarMousedown}
          onClick={() => {
            open.value = !open.value;
          }}
        >
          {t('headerFooter.options')}
        </button>
        {open.value ? (
          <div class="docx-hf-chrome__options-menu" role="menu" onMousedown={guardToolbarMousedown}>
            <button
              type="button"
              role="menuitem"
              class="docx-hf-chrome__menu-item"
              data-testid="docx-notes-properties"
              onClick={() => {
                props.onOpenProperties();
                open.value = false;
              }}
            >
              {t('dialogs.footnoteProperties.title')}
            </button>
            <div class="docx-hf-chrome__menu-separator" role="separator" />
            <button
              type="button"
              role="menuitem"
              class="docx-hf-chrome__menu-item"
              data-testid="docx-notes-close"
              onClick={() => {
                props.onClose();
                open.value = false;
              }}
            >
              {t('common.close')}
            </button>
          </div>
        ) : null}
      </div>
    );
  },
});

/** Note properties draft callbacks. @public */
export interface DocxEditorNotePropertiesDialogProps {
  onClose(): void;
  onApply(command: EditorCommand): void;
}
/** Packaged note properties dialog. @public */
export const DocxEditorNotePropertiesDialog = defineComponent({
  name: 'NotePropertiesDialog',
  props: {
    onClose: { type: Function as PropType<() => void>, required: true },
    onApply: { type: Function as PropType<(command: EditorCommand) => void>, required: true },
  },
  setup(props) {
    const { t } = useTranslation();
    const editorRef = useDocxEditor();
    const engineState = useNotePropertiesState();
    const scope = ref<'document' | 'section'>('document');
    const footnoteFmt = ref('decimal');
    const footnoteRestart = ref('continuous');
    const footnotePosition = ref('pageBottom');
    const endnoteFmt = ref('decimal');
    const endnoteRestart = ref('continuous');
    const endnotePosition = ref('docEnd');

    watch(engineState, (state) => {
      if (!state) return;
      footnoteFmt.value = state.footnote.resolved.numFmt;
      footnoteRestart.value = state.footnote.resolved.numRestart;
      footnotePosition.value = state.footnote.resolved.pos;
      endnoteFmt.value = state.endnote.resolved.numFmt;
      endnoteRestart.value = state.endnote.resolved.numRestart;
      endnotePosition.value = state.endnote.resolved.pos;
    });

    return () => {
      const state = engineState.value;
      // Numbering comes from the section alone; the document only supplies the endnote position.
      const footnoteInherited = !state?.footnote.sectionAuthored;
      const endnoteInherited =
        !state?.endnote.sectionAuthored && state?.endnote.documentAuthored?.pos === undefined;

      return (
        <div
          class="docx-note-properties"
          role="dialog"
          aria-modal="true"
          data-docx-modal=""
          aria-label={t('dialogs.footnoteProperties.title')}
          data-testid="docx-notes-properties-dialog"
          style={{ zIndex: Z_INDEX.modal }}
          onClick={props.onClose}
          onKeydown={(event) => {
            if (event.key === 'Escape') props.onClose();
          }}
        >
          <div
            class="docx-note-properties__panel"
            onClick={(event) => event.stopPropagation()}
            onMousedown={(event) => event.stopPropagation()}
          >
            <h2 class="docx-note-properties__title">{t('dialogs.footnoteProperties.title')}</h2>
            <div class="docx-note-properties__body">
              <label class="docx-note-properties__scope">
                <span>{t('notes.scope')}</span>
                <select
                  class="docx-note-properties__select"
                  value={scope.value}
                  onChange={(event) => {
                    scope.value = (event.target as HTMLSelectElement).value as
                      'document' | 'section';
                  }}
                >
                  <option value="document">{t('notes.scopeDocument')}</option>
                  <option value="section">{t('notes.scopeSection')}</option>
                </select>
              </label>
              <fieldset class="docx-note-properties__section">
                <legend class="docx-note-properties__legend">
                  <span>{t('dialogs.footnoteProperties.footnotes')}</span>
                  {footnoteInherited ? (
                    <span class="docx-note-properties__badge">{t('notes.inheritedValue')}</span>
                  ) : null}
                </legend>
                <div class="docx-note-properties__fields">
                  <label class="docx-note-properties__field">
                    <span>{t('dialogs.footnoteProperties.numberFormat')}</span>
                    <select
                      class="docx-note-properties__select"
                      value={footnoteFmt.value}
                      onChange={(event) => {
                        footnoteFmt.value = (event.target as HTMLSelectElement).value;
                      }}
                    >
                      <option value="decimal">
                        {t('dialogs.footnoteProperties.formats.decimal')}
                      </option>
                      <option value="lowerRoman">
                        {t('dialogs.footnoteProperties.formats.lowerRoman')}
                      </option>
                      <option value="upperRoman">
                        {t('dialogs.footnoteProperties.formats.upperRoman')}
                      </option>
                    </select>
                  </label>
                  <label class="docx-note-properties__field">
                    <span>{t('dialogs.footnoteProperties.numbering')}</span>
                    <select
                      class="docx-note-properties__select"
                      value={footnoteRestart.value}
                      onChange={(event) => {
                        footnoteRestart.value = (event.target as HTMLSelectElement).value;
                      }}
                    >
                      <option value="continuous">
                        {t('dialogs.footnoteProperties.numberingOptions.continuous')}
                      </option>
                      <option value="eachSect">
                        {t('dialogs.footnoteProperties.numberingOptions.restartSection')}
                      </option>
                      <option value="eachPage">
                        {t('dialogs.footnoteProperties.numberingOptions.restartPage')}
                      </option>
                    </select>
                  </label>
                  <label class="docx-note-properties__field">
                    <span>{t('dialogs.footnoteProperties.position')}</span>
                    <select
                      class="docx-note-properties__select"
                      value={footnotePosition.value}
                      onChange={(event) => {
                        footnotePosition.value = (event.target as HTMLSelectElement).value;
                      }}
                    >
                      <option value="pageBottom">
                        {t('dialogs.footnoteProperties.footnotePositions.bottomOfPage')}
                      </option>
                      <option value="beneathText">
                        {t('dialogs.footnoteProperties.footnotePositions.belowText')}
                      </option>
                    </select>
                  </label>
                </div>
              </fieldset>
              <fieldset class="docx-note-properties__section">
                <legend class="docx-note-properties__legend">
                  <span>{t('dialogs.footnoteProperties.endnotes')}</span>
                  {endnoteInherited ? (
                    <span class="docx-note-properties__badge">{t('notes.inheritedValue')}</span>
                  ) : null}
                </legend>
                <div class="docx-note-properties__fields">
                  <label class="docx-note-properties__field">
                    <span>{t('dialogs.footnoteProperties.numberFormat')}</span>
                    <select
                      class="docx-note-properties__select"
                      value={endnoteFmt.value}
                      onChange={(event) => {
                        endnoteFmt.value = (event.target as HTMLSelectElement).value;
                      }}
                    >
                      <option value="decimal">
                        {t('dialogs.footnoteProperties.formats.decimal')}
                      </option>
                      <option value="lowerRoman">
                        {t('dialogs.footnoteProperties.formats.lowerRoman')}
                      </option>
                      <option value="upperRoman">
                        {t('dialogs.footnoteProperties.formats.upperRoman')}
                      </option>
                    </select>
                  </label>
                  <label class="docx-note-properties__field">
                    <span>{t('dialogs.footnoteProperties.numbering')}</span>
                    <select
                      class="docx-note-properties__select"
                      value={endnoteRestart.value}
                      onChange={(event) => {
                        endnoteRestart.value = (event.target as HTMLSelectElement).value;
                      }}
                    >
                      <option value="continuous">
                        {t('dialogs.footnoteProperties.numberingOptions.continuous')}
                      </option>
                      <option value="eachSect">
                        {t('dialogs.footnoteProperties.numberingOptions.restartSection')}
                      </option>
                      <option value="eachPage">
                        {t('dialogs.footnoteProperties.numberingOptions.restartPage')}
                      </option>
                    </select>
                  </label>
                  <label class="docx-note-properties__field">
                    <span>{t('dialogs.footnoteProperties.position')}</span>
                    <select
                      class="docx-note-properties__select"
                      value={endnotePosition.value}
                      data-testid="docx-notes-endnote-position"
                      onChange={(event) => {
                        endnotePosition.value = (event.target as HTMLSelectElement).value;
                      }}
                    >
                      <option value="docEnd">
                        {t('dialogs.footnoteProperties.endnotePositions.endOfDocument')}
                      </option>
                      <option value="sectEnd">
                        {t('dialogs.footnoteProperties.endnotePositions.endOfSection')}
                      </option>
                    </select>
                  </label>
                </div>
              </fieldset>
            </div>
            <div class="docx-note-properties__footer">
              <button class="docx-note-properties__button" type="button" onClick={props.onClose}>
                {t('common.cancel')}
              </button>
              <button
                class="docx-note-properties__button docx-note-properties__button--primary"
                type="button"
                data-testid="docx-notes-properties-apply"
                onClick={() => {
                  const editor = editorRef.value;
                  if (!editor) return;
                  const command: EditorCommand = {
                    type: 'setNoteProperties',
                    scope: scope.value,
                    sectionIndex: scope.value === 'section' ? state?.sectionIndex : undefined,
                    footnote: {
                      numFmt: footnoteFmt.value,
                      numRestart: footnoteRestart.value,
                      position: footnotePosition.value,
                    },
                    endnote: {
                      numFmt: endnoteFmt.value,
                      numRestart: endnoteRestart.value,
                      position: endnotePosition.value,
                    },
                  };
                  const can = editor.can(command);
                  if (!can.ok) return;
                  props.onApply(command);
                }}
              >
                {t('common.apply')}
              </button>
            </div>
          </div>
        </div>
      );
    };
  },
});

/** @public */
export const DocxEditorNotesChrome = defineComponent({
  name: 'DocxEditorNotesChrome',
  props: {
    className: { type: String, default: undefined },
  },
  setup(props) {
    const popups = usePopupConfig();
    const { t } = useTranslation();
    const editorRef = useDocxEditor();
    const noteScope = useNoteScopeState();
    const preview = ref<NotePreview | null>(null);
    const menu = ref<{ scopeId: string; x: number; y: number } | null>(null);
    const propsOpen = ref(false);
    watch(
      () => popups.value?.noteProperties,
      (renderer) => {
        if (renderer === false) propsOpen.value = false;
      }
    );
    watch(
      () => popups.value?.notesContextMenu,
      (renderer) => {
        if (renderer === false) menu.value = null;
      }
    );
    watch(
      () => popups.value?.notePreview,
      (renderer) => {
        if (renderer === false) preview.value = null;
      }
    );
    /** The pending preview and the window that issued it, so a moved editor still cancels it. */
    const hideTimer = ref<{ readonly win: HostWindow; readonly id: number } | null>(null);
    const chromeRootRef = ref<HTMLDivElement | null>(null);

    const eventRootForEditor = (): HTMLElement | null =>
      chromeRootRef.value?.closest<HTMLElement>('.docx-editor__scroll-container') ??
      chromeRootRef.value?.closest<HTMLElement>('.docx-editor') ??
      null;

    const findActiveNoteArea = (viewport: HTMLElement) => {
      const scope = noteScope.value;
      if (!scope) return null;
      const candidates = viewport.querySelectorAll<HTMLElement>('[data-docx-note-scope]');
      const active =
        [...candidates].find(
          (candidate) =>
            candidate.matches('[data-docx-note]') && candidate.dataset.docxNoteScope === scope.id
        ) ?? null;
      return active?.closest<HTMLElement>('[data-docx-notes]') ?? active;
    };

    const anchor = useScopedChromeAnchor(findActiveNoteArea, 'story-label');

    const clearPreview = () => {
      if (hideTimer.value) hideTimer.value.win.clearTimeout(hideTimer.value.id);
      hideTimer.value = null;
      preview.value = null;
    };

    watch(
      [editorRef, chromeRootRef],
      ([editor], _, onCleanup) => {
        if (!editor) return;
        const root = eventRootForEditor();
        if (!root) return;

        // A double click navigates between a note reference and its note. One mouse or pen click
        // is an ordinary caret placement, so text typed next stays in the story that was clicked.
        // A tap, or a click with no press behind it (`detail` 0, as assistive technology and the
        // keyboard send), has no double click to wait for, so it navigates at once.
        let lastPointerType = '';
        const onPointerDown = (event: Event) => {
          lastPointerType = (event as PointerEvent).pointerType ?? '';
        };
        const onClick = (event: Event) => {
          if ((event as MouseEvent).detail === 0 || lastPointerType === 'touch') navigate(event);
        };
        // The engine navigates on a mouse or pen double press, and only when both presses land on
        // the same number, and the click above navigates a tap. A `dblclick` navigates only when
        // no pointer press came before it, so it never repeats either path.
        const onDoubleClick = (event: Event) => {
          if (lastPointerType === '') navigate(event);
        };
        const navigate = (event: Event) => {
          const target = event.target as HTMLElement | null;
          if (!target) return;
          const refEl = target.closest<HTMLElement>('[data-docx-note-ref]');
          if (refEl?.dataset.docxNoteScope) {
            event.preventDefault();
            clearPreview();
            menu.value = null;
            editor.setActiveScope({ kind: 'note', id: refEl.dataset.docxNoteScope });
            return;
          }
          const mark = target.closest<HTMLElement>('[data-docx-note-mark-back]');
          if (mark) {
            event.preventDefault();
            clearPreview();
            menu.value = null;
            editor.setActiveScope({ kind: 'body' });
          }
        };

        // Capture, so the claim lands before the document menu's own listener on the scroller.
        // A press in the note being edited is left to the document menu: one press, one menu.
        const onContextMenu = (event: Event) => {
          if (popups.value?.notesContextMenu === false) return;
          const mouse = event as globalThis.MouseEvent;
          const scopeId = noteMenuScopeOf(mouse.target, editor.getActiveScope());
          if (!scopeId) return;
          mouse.preventDefault();
          clearPreview();
          menu.value = { scopeId, x: mouse.clientX, y: mouse.clientY };
        };

        const onPointerOver = (event: Event) => {
          const target = event.target as HTMLElement | null;
          if (!target || isTouchPrimary(target)) return;
          const refEl = target?.closest<HTMLElement>('[data-docx-note-ref]');
          if (!refEl?.dataset.docxNoteScope) {
            clearPreview();
            return;
          }
          const scopeId = refEl.dataset.docxNoteScope;
          const engineText = editor.getNotePreviewText(scopeId);
          const text =
            engineText ?? refEl.getAttribute('aria-description') ?? t('notes.previewFallback');
          const rect = refEl.getBoundingClientRect();
          if (hideTimer.value) hideTimer.value.win.clearTimeout(hideTimer.value.id);
          const win = hostWindowOf(refEl);
          hideTimer.value = {
            win,
            id: win.setTimeout(() => {
              preview.value = { scopeId, text, x: rect.left, y: rect.bottom + 4 };
            }, 400),
          };
        };

        root.addEventListener('pointerdown', onPointerDown, true);
        root.addEventListener('click', onClick);
        root.addEventListener('dblclick', onDoubleClick);
        root.addEventListener('contextmenu', onContextMenu, true);
        root.addEventListener('pointerover', onPointerOver);
        root.addEventListener('scroll', clearPreview, true);
        onCleanup(() => {
          root.removeEventListener('pointerdown', onPointerDown, true);
          root.removeEventListener('click', onClick);
          root.removeEventListener('dblclick', onDoubleClick);
          root.removeEventListener('contextmenu', onContextMenu, true);
          root.removeEventListener('pointerover', onPointerOver);
          root.removeEventListener('scroll', clearPreview, true);
          clearPreview();
        });
      },
      { flush: 'post' }
    );

    // Close the menu when the user moves on: a press outside, Escape, Tab, a scroll, or the
    // window losing focus. The host wraps a custom menu too, so it closes the same way.
    const menuHostRef = ref<HTMLElement | null>(null);
    watch(
      () => menu.value !== null,
      (open, _previous, onCleanup) => {
        if (!open) return;
        onCleanup(
          listenForMenuDismiss({
            host: menuHostRef.value ?? chromeRootRef.value,
            contains: (node) => menuHostRef.value?.contains(node) === true,
            close: (restoreFocus) => {
              menu.value = null;
              if (restoreFocus) editorRef.value?.focus();
            },
          })
        );
      },
      { flush: 'post' }
    );

    const runNoteCommand = (command: EditorCommand) => {
      editorRef.value?.exec(command);
      menu.value = null;
    };

    const menuParsed = computed(() => (menu.value ? parseNoteScopeId(menu.value.scopeId) : null));

    const deleteCmd = computed(() =>
      menuParsed.value
        ? {
            type: 'deleteNote' as const,
            noteKind: menuParsed.value.noteKind,
            noteId: menuParsed.value.noteId,
          }
        : null
    );
    const convertCmd = computed(() =>
      menuParsed.value
        ? {
            type: 'convertNote' as const,
            fromKind: menuParsed.value.noteKind,
            noteId: menuParsed.value.noteId,
          }
        : null
    );
    const convertAllCmd = computed(() =>
      menuParsed.value
        ? { type: 'convertAllNotes' as const, fromKind: menuParsed.value.noteKind }
        : null
    );

    const deleteGate = useCommandGate(
      deleteCmd.value ?? { type: 'deleteNote', noteKind: 'footnote', noteId: 0 }
    );
    const convertGate = useCommandGate(
      convertCmd.value ?? { type: 'convertNote', fromKind: 'footnote', noteId: 0 }
    );
    const convertAllGate = useCommandGate(
      convertAllCmd.value ?? { type: 'convertAllNotes', fromKind: 'footnote' }
    );

    return () => {
      if (!editorRef.value) return null;

      const parsedActive = noteScope.value ? parseNoteScopeId(noteScope.value.id) : null;
      const regionLabel = parsedActive
        ? t('notes.editingRegion', {
            kind:
              parsedActive.noteKind === 'footnote'
                ? t('notes.footnoteKind')
                : t('notes.endnoteKind'),
            number: parsedActive.noteId,
          })
        : null;

      const propertiesProps: DocxEditorNotePropertiesDialogProps = {
        onClose: () => {
          propsOpen.value = false;
        },
        onApply: (command) => {
          runNoteCommand(command);
          propsOpen.value = false;
        },
      };
      const menuProps: DocxEditorNotesContextMenuProps | null =
        menu.value && menuParsed.value
          ? {
              ...menu.value,
              ...menuParsed.value,
              onDelete: () => {
                if (deleteCmd.value) runNoteCommand(deleteCmd.value);
              },
              onConvert: () => {
                if (convertCmd.value) runNoteCommand(convertCmd.value);
              },
              onConvertAll: () => {
                if (convertAllCmd.value) runNoteCommand(convertAllCmd.value);
              },
              onOpenProperties: () => {
                menu.value = null;
                if (popups.value?.noteProperties !== false) propsOpen.value = true;
              },
              onClose: () => {
                menu.value = null;
              },
              deleteEnabled: deleteGate.value.enabled,
              convertEnabled: convertGate.value.enabled,
              convertAllEnabled: convertAllGate.value.enabled,
              deleteDisabledReason: deleteGate.value.reason ?? undefined,
              convertDisabledReason: convertGate.value.reason ?? undefined,
              convertAllDisabledReason: convertAllGate.value.reason ?? undefined,
            }
          : null;
      return h(
        'div',
        {
          ref: (element: unknown) => {
            chromeRootRef.value =
              isHTMLElementNode(element) && element.localName === 'div'
                ? (element as HTMLDivElement)
                : null;
          },
          class: props.className,
          'data-docx-notes-chrome': '',
          'data-testid': 'docx-notes-chrome',
          'aria-hidden': noteScope.value || menu.value || propsOpen.value ? undefined : true,
        },
        [
          noteScope.value && parsedActive ? (
            <div
              ref={anchor.ref as never}
              class="docx-context-bar docx-notes-chrome__banner"
              role="region"
              aria-label={t('notes.chromeAriaLabel')}
              data-testid="docx-notes-banner"
              data-note-scope={noteScope.value.id}
              style={{ ...anchor.style.value, zIndex: Z_INDEX.chrome }}
            >
              <span class="docx-context-bar__title">{regionLabel}</span>
              <NoteStoryOptions
                onOpenProperties={() => {
                  if (popups.value?.noteProperties !== false) propsOpen.value = true;
                }}
                onClose={() => {
                  editorRef.value?.setActiveScope({ kind: 'body' });
                }}
              />
            </div>
          ) : null,

          preview.value && popups.value?.notePreview !== false ? (
            popups.value?.notePreview ? (
              renderPopup(popups.value.notePreview, preview.value)
            ) : (
              <DocxEditorNotePreview {...preview.value} />
            )
          ) : null,
          menuProps && popups.value?.notesContextMenu !== false ? (
            <div
              ref={(element: unknown) => {
                menuHostRef.value = isHTMLElementNode(element) ? element : null;
              }}
              data-docx-notes-menu-host=""
              style={{ display: 'contents' }}
            >
              {popups.value?.notesContextMenu ? (
                renderPopup(popups.value.notesContextMenu, menuProps)
              ) : (
                <DocxEditorNotesContextMenu {...menuProps} />
              )}
            </div>
          ) : null,
          propsOpen.value && popups.value?.noteProperties !== false ? (
            popups.value?.noteProperties ? (
              renderPopup(popups.value.noteProperties, propertiesProps)
            ) : (
              <DocxEditorNotePropertiesDialog {...propertiesProps} />
            )
          ) : null,
        ]
      );
    };
  },
});

/** @internal */
export function useNoteScopeProbe(): ReturnType<typeof useNoteScopeState> {
  return useNoteScopeState();
}
