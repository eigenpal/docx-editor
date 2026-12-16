import type { TranslationKey } from '@docx-editor.dev/i18n';
import { containsCssFetch, isValidXmlText } from '../store/package/sinks.ts';
import { TOC_LEADERS, tocChanges, type TocSettings } from './toc-settings.ts';
import type { TocChanges } from '../store/package/toc-customize.ts';
import { textFormTranslate } from './text-form-field-translations.ts';

type Translate = ReturnType<typeof textFormTranslate>;
type Key = Exclude<keyof TocSettings, 'level' | 'base'>;

/** Keep one draft per level until Apply. Changing scope never copies a whole style. */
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
  let level = 'all';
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
    return item;
  }
  const levels = add(label(scope, 'level'), 'select');
  levels.name = 'level';
  option(levels, 'all', t('toc.allLevels'));
  draft.forEach(({ level }) => option(levels, String(level), String(level + 1)));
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
    const mixed = option(node, '', t('toc.mixed'));
    mixed.disabled = true;
    mixed.hidden = true;
    for (const value of values) option(node, value, t(('toc.' + value) as TranslationKey));
    inputs.set(key, node);
  }
  if (hasPages) select(scope, 'leader', TOC_LEADERS);
  input(text, 'font', 'text').maxLength = 128;
  input(text, 'size', 'number', 1, 1638, '0.5');
  input(text, 'bold', 'checkbox');
  input(text, 'italic', 'checkbox');
  input(text, 'color', 'color');
  const indent = input(spacing, 'indent', 'number', -1584, 1584);
  input(spacing, 'before', 'number', 0, 1584);
  input(spacing, 'after', 'number', 0, 1584);
  select(layout, 'lineRule', ['auto', 'exact', 'atLeast']);
  const line = input(layout, 'line', 'number', 0.01, 1584);
  if (hasPages) {
    select(layout, 'alignment', ['right', 'center', 'left']);
    input(layout, 'position', 'number', 0.05, 1584);
  }
  // The TOC field (§17.16.5.68) uses independent w:style definitions
  // (CT_Style §17.7.4.17). Set only the edited property on each target.
  // For example, w:i (CT_OnOff §17.3.2.16) leaves w:ind (CT_Ind
  // §17.3.1.12) and the w:tab leader (CT_TabStop §17.3.1.37) intact.
  function renderField(key: Key, field: HTMLInputElement | HTMLSelectElement) {
    const settings =
      level === 'all' ? draft[0]! : draft.find((style) => style.level === Number(level))!;
    const mixed = level === 'all' && draft.some((style) => style[key] !== settings[key]);
    field.toggleAttribute('data-mixed', mixed);
    if (field.type === 'checkbox') {
      const toggle = field as HTMLInputElement;
      toggle.checked = !mixed && !!settings[key];
      toggle.indeterminate = mixed;
    } else if (field.type === 'color') {
      field.value = '#' + settings.color;
      field.title = mixed ? t('toc.mixed') : '';
    } else {
      if (field.tagName === 'INPUT') {
        field.required = !mixed;
        (field as HTMLInputElement).placeholder = mixed ? t('toc.mixed') : '';
      }
      field.value = mixed ? '' : String(settings[key]);
    }
  }
  function render() {
    for (const [key, field] of inputs) renderField(key, field);
    // Keep the hierarchy when editing several levels together.
    indent.disabled = level === 'all' && draft.length > 1;
    // Line spacing uses a multiplier or points. Pick a rule before entering a shared value.
    line.disabled = !inputs.get('lineRule')!.value;
  }
  function valid() {
    return [...inputs.values()].every((field) => field.reportValidity());
  }
  levels.addEventListener('change', () => {
    if (!valid()) {
      levels.value = level;
      return;
    }
    level = levels.value;
    render();
  });
  for (const [key, field] of inputs) {
    const change = () => {
      if (field.tagName === 'INPUT' && field.type !== 'checkbox') field.required = true;
      if (key === 'font') {
        field.setCustomValidity(
          !field.value.trim() || !isValidXmlText(field.value) || containsCssFetch(field.value)
            ? t('disabledReason.invalidValue')
            : ''
        );
      }
      if (!field.validity.valid || field.disabled || field.value === '') return;
      field.removeAttribute('data-mixed');
      if (field.type === 'checkbox') (field as HTMLInputElement).indeterminate = false;
      if (field.type === 'color') field.removeAttribute('title');
      const value =
        field.type === 'checkbox'
          ? (field as HTMLInputElement).checked
          : field.type === 'number'
            ? Number(field.value)
            : key === 'color'
              ? field.value.slice(1)
              : field.value.trim();
      draft.forEach((settings, index) => {
        if (level !== 'all' && settings.level !== Number(level)) return;
        if (key === 'position') positions[index] = Number(value);
        if (key === 'lineRule' && settings.lineRule !== value) {
          if (settings.lineRule === 'auto' || value === 'auto')
            settings.line = value === 'auto' ? 1 : settings.size;
        }
        Object.assign(settings, { [key]: value });
        if (hasPages && (key === 'alignment' || key === 'size')) {
          const { alignment, size } = settings;
          const reserve = alignment === 'left' ? 3 * size : alignment === 'center' ? 1.5 * size : 0;
          settings.position = Math.min(positions[index]!, Math.max(1, width - reserve));
        }
      });
      if (hasPages && (key === 'alignment' || key === 'size'))
        renderField('position', inputs.get('position')!);
      if (key === 'lineRule') {
        line.disabled = false;
        renderField('line', line);
      }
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
    const changes = tocChanges(initial, draft);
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
