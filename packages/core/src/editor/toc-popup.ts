import { stylesPartOf } from '../store/package/ooxml-indexes.ts';
import type { TreeDocxSessionView } from '../binding/tree-session-contract.ts';
import type { DetectedToc } from '../store/package/toc-detect.ts';
import type { TocChanges } from '../store/package/toc-customize.ts';
import { tocSettings } from './toc-settings.ts';
import { tocDialog } from './toc-dialog.ts';
import { refreshesWhole } from './surface-toc-commands.ts';
import { textFormTranslate } from './text-form-field-translations.ts';
import { observeContentControlPopup } from './content-control-popup-behavior.ts';
import { armContentControlMenuDismiss } from './content-control-widget-dismiss.ts';

export interface TocPopupHost {
  layer: HTMLElement;
  controlId: string;
  toc: DetectedToc;
  width: number;
  shared: boolean;
  translate?: (key: string) => string;
  session: Pick<
    TreeDocxSessionView,
    'currentPackage' | 'documentThemeFonts' | 'documentThemeColors'
  >;
  update: (mode: 'entire' | 'pageNumbers') => void;
  apply: (changes: TocChanges) => boolean;
  close: (menu: HTMLElement) => void;
}

function tocButton(layer: HTMLElement, controlId: string, kind: string) {
  return [...layer.querySelectorAll<HTMLButtonElement>('.docx-toc-tab button')].find(
    (button) => button.dataset.docxCcId === controlId && button.dataset.docxCcWidget === kind
  );
}

/** Repainting a page can replace the focused button, or the selection
 * mirror can focus the pages. Keep keyboard focus on the same action. */
export function retainTocFocus(layer: HTMLElement) {
  const doc = layer.ownerDocument;
  const button = doc.activeElement;
  if (!button?.matches('.docx-toc-tab button') || !layer.contains(button)) return;
  const { docxCcId: id, docxCcWidget: kind } = (button as HTMLElement).dataset;
  if (!id || !kind) return;
  return () => {
    const active = doc.activeElement;
    if (active && active !== layer && active !== doc.body) return;
    tocButton(layer, id, kind)?.focus({ preventScroll: true });
  };
}

export function tocPopup(host: TocPopupHost, kind: string) {
  const { layer, controlId, toc } = host;
  const doc = layer.ownerDocument;
  const t = textFormTranslate(host.translate);
  const anchor = tocButton(layer, controlId, kind);
  if (!anchor || anchor.hasAttribute('disabled')) return;
  const parent =
    layer.closest<HTMLElement>('.docx-editor__scroll-container') ?? layer.parentElement ?? layer;
  const pkg = host.session.currentPackage();
  const close = () => host.close(panel);
  const customize = kind === 'tocCustomize';
  const unavailable = host.shared && !stylesPartOf(pkg);
  const panel: HTMLElement =
    customize && !unavailable
      ? tocDialog(
          doc,
          t,
          tocSettings(
            pkg,
            toc,
            host.width,
            host.session.documentThemeFonts(),
            host.session.documentThemeColors()
          ),
          host.width,
          !toc.instruction.omitPageNumbers,
          (changes) =>
            stylesPartOf(host.session.currentPackage()) === stylesPartOf(pkg) &&
            host.apply(changes),
          close
        )
      : doc.createElement('div');
  panel.dataset.docxCcId = controlId;
  panel.dataset.docxPart = 'popup';
  panel.dataset.tocPopup = kind;
  const show = () => {
    parent.append(panel);
    anchor.setAttribute('aria-expanded', 'true');
    const cleanup = () => anchor.setAttribute('aria-expanded', 'false');
    if (panel.tagName === 'DIALOG') {
      (panel as HTMLDialogElement).showModal();
      panel.querySelector('select')?.focus({ preventScroll: true });
      return cleanup;
    }
    panel.className = 'docx-content-control-menu docx-toc-menu';
    panel.style.position = 'fixed';
    const items: HTMLButtonElement[] = [];
    const item = (mode: 'entire' | 'pageNumbers') => {
      const button = doc.createElement('button');
      button.type = 'button';
      button.className = 'docx-content-control-menu-item';
      button.setAttribute('role', 'menuitem');
      button.dataset.tocUpdate = mode;
      button.textContent = t(mode === 'entire' ? 'toc.updateAll' : 'toc.updatePages');
      button.addEventListener('click', () => {
        // Restore focus only after the new rows have replaced the old caret.
        host.update(mode);
        close();
      });
      items.push(button);
      panel.append(button);
    };
    if (unavailable && customize) {
      panel.textContent = t('toc.unavailable');
      panel.setAttribute('role', 'alert');
      panel.tabIndex = -1;
    } else {
      panel.setAttribute('role', 'menu');
      panel.setAttribute('aria-label', t('toc.update'));
      // A simple field has no separately writable rows. Never offer a
      // numbers-only action when the engine would rebuild the whole table.
      if (
        !refreshesWhole(toc, 'pageNumbers') &&
        !toc.instruction.omitPageNumbers &&
        toc.resultParagraphIds.length
      )
        item('pageNumbers');
      item('entire');
    }
    panel.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Tab') {
        close();
        return;
      }
      if (!items.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const at = items.findIndex((button) => button === doc.activeElement);
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? items.length - 1
            : (at + items.length + (event.key === 'ArrowDown' ? 1 : -1)) % items.length;
      items[next]?.focus({ preventScroll: true });
    });
    const stop = observeContentControlPopup(panel, anchor);
    const dismiss = armContentControlMenuDismiss(panel, close);
    (items[0] ?? panel).focus({ preventScroll: true });
    return () => {
      stop();
      dismiss();
      cleanup();
    };
  };
  return { panel, show };
}

/** Tab is an edit in ordinary paragraphs. In a protected TOC row it
 * reaches the table controls. Escape returns to the document selection. */
export function tocTabKey(
  event: KeyboardEvent,
  layer: HTMLElement,
  inRows: () => boolean,
  open: (id: string, kind: string) => void,
  restore: () => void
) {
  const button = (event.target as HTMLElement | null)?.closest?.<HTMLElement>(
    '.docx-toc-tab button'
  );
  if (button) {
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') {
      event.preventDefault();
      open(button.dataset.docxCcId!, button.dataset.docxCcWidget!);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      restore();
    }
    return true;
  }
  if (
    event.key !== 'Tab' ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey ||
    event.isComposing ||
    event.defaultPrevented ||
    !inRows()
  )
    return false;
  const action = event.shiftKey ? '.docx-toc-tab__customize' : '.docx-toc-tab__refresh';
  const target = layer.querySelector<HTMLButtonElement>(
    '.docx-content-control-chrome[data-docx-toc][data-active]:not([data-toc-continued]) ' + action
  );
  if (!target || target.disabled) return false;
  event.preventDefault();
  // A long table has only one label, on the page of its first entry.
  // Bring it into view before positioning its menu against the button.
  const view = layer.ownerDocument.defaultView;
  const clip = layer.closest('.docx-editor__scroll-container')?.getBoundingClientRect();
  const box = target.getBoundingClientRect();
  if (
    view &&
    (box.top < Math.max(0, clip?.top ?? 0) ||
      box.bottom > Math.min(view.innerHeight, clip?.bottom ?? view.innerHeight) ||
      box.left < Math.max(0, clip?.left ?? 0) ||
      box.right > Math.min(view.innerWidth, clip?.right ?? view.innerWidth))
  )
    target.scrollIntoView({ block: 'center', inline: 'nearest' });
  target.focus({ preventScroll: true });
  return true;
}
