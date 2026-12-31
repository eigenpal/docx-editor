// Help belongs to the field that holds focus, including a native dropdown.
// Keep it out of the editable story and leave focus and selection in place.
import { findNode, legacyCheckboxFieldsOf, type OoxmlPart } from '@docx-editor.dev/core/store';
import { legacyFormOptions } from '../store/package/legacy-form-options.ts';
import { legacyDropdownFieldsOf } from '../store/store/legacy-dropdown-fields.ts';
import { isElementNode } from './host-realm.ts';

interface Host {
  readonly pagesLayer: HTMLElement;
  part(paragraphId?: string): OoxmlPart;
}
interface Field {
  readonly paragraphId: string;
  readonly field: { readonly fieldNodeId: string };
}

export function createFormGuidance(host: Host, status: HTMLElement, helpLabel: () => string) {
  const pages = host.pagesLayer;
  let selected: Field | null = null;
  let fallback = '';
  let focused: HTMLElement | null = null;
  let outside = !pages.contains(pages.ownerDocument.activeElement);
  let current: string | undefined;
  let showing = false;

  function fieldAtControl(control: HTMLElement): Field | null {
    const owner = control.closest<HTMLElement>('[data-start][data-paragraph-id]');
    const paragraphId = owner?.dataset.paragraphId;
    if (!paragraphId) return null;
    const paragraph = findNode(host.part(paragraphId), paragraphId);
    if (paragraph?.kind !== 'paragraph') return null;
    const offset = Number(owner.dataset.start);
    const fields = control.hasAttribute('data-docx-form-checkbox')
      ? legacyCheckboxFieldsOf(paragraph)
      : legacyDropdownFieldsOf(paragraph);
    const field = fields.find((item) => item.start <= offset && offset < item.end);
    return field ? { paragraphId, field } : null;
  }

  function render() {
    if (status.dataset.fieldError) {
      delete status.dataset.fieldGuidance;
      showing = false;
      return;
    }
    // Keep the translated selection label live while the options dialog has focus.
    // Document help and status belong only to the focused pages.
    const hit =
      outside && !fallback
        ? null
        : focused && pages.contains(focused)
          ? fieldAtControl(focused)
          : selected;
    const id = outside ? undefined : hit?.field.fieldNodeId;
    if (current !== id) showing = false;
    current = id;
    const options =
      hit &&
      legacyFormOptions(findNode(host.part(hit.paragraphId), hit.field.fieldNodeId) ?? undefined);
    const hint = options?.help ? helpLabel() + ' (F1)' : '';
    const text =
      showing && options?.help ? options.help : [options?.status, hint].filter(Boolean).join('  ');
    const guidance = outside ? '' : text;
    if (guidance) status.dataset.fieldGuidance = showing ? 'help' : 'status';
    else delete status.dataset.fieldGuidance;
    const message = guidance || (!options?.status && !focused ? fallback : '');
    if (message) status.setAttribute('role', 'status');
    else status.removeAttribute('role');
    if (status.textContent !== message) status.textContent = message;
    return !outside && !!options?.help;
  }
  function enter(event: FocusEvent) {
    outside = false;
    focused = isElementNode(event.target)
      ? event.target.closest<HTMLElement>(
          '[data-docx-form-checkbox],select[data-docx-form-dropdown]'
        )
      : null;
    render();
  }
  function leave() {
    focused = null;
    outside = true;
    render();
  }
  pages.addEventListener('focusin', enter);
  pages.addEventListener('focusout', leave);
  return {
    update(field: Field | null, description: string) {
      selected = field;
      fallback = description;
      render();
    },
    keydown(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        event.ctrlKey
      )
        return false;
      if (event.key === 'F1') {
        if (!render()) return false;
        showing = true;
      } else if (event.key === 'Escape' && showing) showing = false;
      else return false;
      event.preventDefault();
      render();
      return true;
    },
    destroy() {
      pages.removeEventListener('focusin', enter);
      pages.removeEventListener('focusout', leave);
    },
  };
}
