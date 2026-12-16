import type { TranslationKey } from '@docx-editor.dev/i18n';
import { containsCssFetch, isValidXmlText } from '../store/package/sinks.ts';
import { TOC_LEADERS, tocChanges, type TocSettings } from './toc-settings.ts';
import type { TocChanges } from '../store/package/toc-customize.ts';
import { textFormTranslate } from './text-form-field-translations.ts';

type Translate = ReturnType<typeof textFormTranslate>;
type Key = keyof TocSettings;

/** Keep edits in the dialog until Apply. Only leaders can span multiple levels. */
export function tocDialog(
  doc: Document,
  t: Translate,
  initial: TocSettings[],
  width: number,
  hasPages: boolean,
  apply: (changes: TocChanges) => boolean,
  close: () => void
) {
  const dialog = doc.createElement('dialog');
  dialog.className = 'docx-toc-dialog';
  dialog.setAttribute('aria-label', t('toc.dialogTitle'));
  dialog.setAttribute('contenteditable', 'false');
  const form = doc.createElement('form');
  dialog.append(form);
  function add<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K, text?: string) {
    const node = doc.createElement(tag);
    if (text) node.textContent = text;
    parent.append(node);
    return node;
  }
  add(form, 'h2', t('toc.dialogTitle'));
  add(form, 'p', t('toc.hint'));
  function group(name: string) {
    const row = add(form, 'div');
    row.className = 'docx-toc-grid docx-toc-' + name;
    return row;
  }
  const scope = group('scope');
  const text = group('text');
  const spacing = group('spacing');
  const layout = group('layout');
  const draft = initial.map((style) => ({ ...style }));
  let level = 0;
  // When the stop is at the margin, leave room for the part of a page
  // number to its right. Keep an explicitly positioned stop where it fits.
  const positions = initial.map((style) => style.position);
  const inputs = new Map<Key, HTMLInputElement | HTMLSelectElement>();
  function label(parent: HTMLElement, key: Key | 'level') {
    return add(parent, 'label', t(('toc.' + key) as TranslationKey));
  }
  function option(select: HTMLSelectElement, value: string, text: string) {
    const item = add(select, 'option', text);
    item.value = value;
  }
  const levels = add(label(scope, 'level'), 'select');
  levels.name = 'level';
  draft.forEach((_, i) => option(levels, String(i), String(i + 1)));
  function input(
    parent: HTMLElement,
    key: Key,
    type: string,
    min?: number,
    max?: number,
    step = 'any'
  ) {
    const node = add(label(parent, key), 'input');
    node.name = key;
    node.type = type;
    node.required = type !== 'checkbox';
    if (type === 'number') {
      node.min = String(min);
      node.max = String(max);
      node.step = step;
    }
    inputs.set(key, node);
    return node;
  }
  function select(parent: HTMLElement, key: Key, values: readonly string[]) {
    const node = add(label(parent, key), 'select');
    node.name = key;
    for (const value of values) option(node, value, t(('toc.' + value) as TranslationKey));
    inputs.set(key, node);
  }
  // w:tab/@w:leader (CT_TabStop, ECMA-376 Part 1 §17.3.1.37, ST_TabTlc
  // §17.18.85) belongs to each level style. Share the leader only, never
  // the tab position, alignment, indent, or text formatting.
  let sharedLeader: string | undefined;
  if (hasPages) {
    select(scope, 'leader', TOC_LEADERS);
    const label = add(scope, 'label', t('toc.sameLeader'));
    const same = add(label, 'input');
    same.type = 'checkbox';
    same.name = 'sameLeader';
    same.checked = initial.every((style) => style.leader === initial[0]!.leader);
    if (same.checked) sharedLeader = initial[0]!.leader;
    same.addEventListener('change', () => {
      // Linking a mixed table takes the selected level as its source.
      // Keep individual drafts so unlinking can restore the other levels.
      sharedLeader = same.checked ? draft[level]!.leader : undefined;
      inputs.get('leader')!.value = draft[level]!.leader;
    });
  }
  input(text, 'font', 'text').maxLength = 128;
  input(text, 'size', 'number', 1, 1638, '0.5');
  input(text, 'bold', 'checkbox');
  input(text, 'italic', 'checkbox');
  input(text, 'color', 'color');
  input(spacing, 'indent', 'number', -1584, 1584);
  input(spacing, 'before', 'number', 0, 1584);
  input(spacing, 'after', 'number', 0, 1584);
  select(layout, 'lineRule', ['auto', 'exact', 'atLeast']);
  const line = input(layout, 'line', 'number', 0.01, 1584);
  if (hasPages) {
    select(layout, 'alignment', ['right', 'center', 'left']);
    input(layout, 'position', 'number', 0.05, 1584);
  }
  function render() {
    const settings = draft[level]!;
    for (const [key, field] of inputs) {
      if (field.type === 'checkbox') (field as HTMLInputElement).checked = !!settings[key];
      else if (key === 'leader') field.value = sharedLeader ?? settings.leader;
      else field.value = (key === 'color' ? '#' : '') + String(settings[key]);
    }
  }
  function valid() {
    return [...inputs.values()].every((field) => field.reportValidity());
  }
  levels.addEventListener('change', () => {
    if (!valid()) {
      levels.value = String(level);
      return;
    }
    level = levels.selectedIndex;
    render();
  });
  for (const [key, field] of inputs) {
    const change = () => {
      const settings = draft[level]!;
      if (key === 'font') {
        field.setCustomValidity(
          !field.value.trim() || !isValidXmlText(field.value) || containsCssFetch(field.value)
            ? t('disabledReason.invalidValue')
            : ''
        );
      }
      if (!field.validity.valid) return;
      if (key === 'position') positions[level] = Number(field.value);
      if (key === 'alignment' || key === 'size') {
        const size = key === 'size' ? Number(field.value) : settings.size;
        const alignment = key === 'alignment' ? field.value : settings.alignment;
        const reserve = alignment === 'left' ? 3 * size : alignment === 'center' ? 1.5 * size : 0;
        const position = inputs.get('position');
        if (position) {
          settings.position = Math.min(positions[level]!, Math.max(1, width - reserve));
          position.value = String(settings.position);
        }
      }
      if (key === 'lineRule' && settings.lineRule !== field.value) {
        if (settings.lineRule === 'auto' || field.value === 'auto') {
          settings.line = field.value === 'auto' ? 1 : settings.size;
          line.value = String(settings.line);
        }
      }
      const value =
        field.type === 'checkbox'
          ? (field as HTMLInputElement).checked
          : field.type === 'number'
            ? Number(field.value)
            : key === 'color'
              ? field.value.slice(1)
              : field.value.trim();
      Object.assign(settings, { [key]: value });
      if (key === 'leader' && sharedLeader !== undefined) sharedLeader = field.value;
    };
    field.addEventListener('input', change);
    field.addEventListener('change', change);
  }
  const error = add(form, 'p');
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const actions = add(form, 'footer');
  const cancel = add(actions, 'button', t('common.cancel'));
  cancel.type = 'button';
  cancel.addEventListener('click', close);
  const submit = add(actions, 'button', t('toc.apply'));
  submit.type = 'submit';
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!valid()) return;
    const changes = tocChanges(initial, draft, sharedLeader);
    if (!changes.size || apply(changes)) close();
    else {
      error.textContent = t('toc.stale');
      error.hidden = false;
    }
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  for (const event of [
    'pointerdown',
    'mousedown',
    'keydown',
    'beforeinput',
    'input',
    'paste',
    'copy',
    'cut',
  ])
    dialog.addEventListener(event, (e) => e.stopPropagation());
  render();
  return dialog;
}
