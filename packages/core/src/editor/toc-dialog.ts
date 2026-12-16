import type { TranslationKey } from '@docx-editor.dev/i18n';
import { escapeCssString, containsCssFetch, isValidXmlText } from '../store/package/sinks.ts';
import { tocChanges, type TocSettings } from './toc-settings.ts';
import type { TocChanges } from '../store/package/toc-customize.ts';
import { textFormTranslate } from './text-form-field-translations.ts';

type Translate = ReturnType<typeof textFormTranslate>;
type Key = keyof TocSettings;

/** A draft per level. Neither preview nor Cancel writes to the document. */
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
  const grid = add(form, 'div');
  grid.className = 'docx-toc-grid';
  const draft = initial.map((style) => ({ ...style }));
  let level = 0;
  // When the stop is at the margin, leave room for the part of a page
  // number to its right. Keep an explicitly positioned stop where it fits.
  const positions = initial.map((style) => style.position);
  const inputs = new Map<Key, HTMLInputElement | HTMLSelectElement>();
  function label(key: Key | 'level') {
    return add(grid, 'label', t(('toc.' + key) as TranslationKey));
  }
  function option(select: HTMLSelectElement, value: string, text: string) {
    const item = add(select, 'option', text);
    item.value = value;
  }
  const levels = add(label('level'), 'select');
  levels.name = 'level';
  draft.forEach((_, i) => option(levels, String(i), String(i + 1)));
  function input(key: Key, type: string, min?: number, max?: number, step = 'any') {
    const node = add(label(key), 'input');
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
  function select(key: Key, values: string[]) {
    const node = add(label(key), 'select');
    node.name = key;
    for (const value of values) option(node, value, t(('toc.' + value) as TranslationKey));
    inputs.set(key, node);
  }
  const font = input('font', 'text');
  font.maxLength = 128;
  font.parentElement!.className = 'docx-toc-wide';
  input('size', 'number', 1, 1638, '0.5');
  input('bold', 'checkbox');
  input('italic', 'checkbox');
  input('color', 'color');
  input('indent', 'number', -1584, 1584);
  input('before', 'number', 0, 1584);
  input('after', 'number', 0, 1584);
  select('lineRule', ['auto', 'exact', 'atLeast']);
  const line = input('line', 'number', 0.01, 1584);
  if (hasPages) {
    select('alignment', ['right', 'center', 'left']);
    select('leader', ['none', 'dot', 'hyphen', 'underscore', 'heavy', 'middleDot']);
    input('position', 'number', 0.05, 1584);
  }
  const preview = add(form, 'div');
  preview.className = 'docx-toc-preview';
  preview.setAttribute('aria-label', t('toc.preview'));
  function paint() {
    const style = draft[level]!;
    preview.replaceChildren();
    for (const page of ['3', '7']) {
      const row = add(preview, 'div');
      row.style.fontFamily = containsCssFetch(style.font)
        ? 'inherit'
        : '"' + escapeCssString(style.font) + '"';
      row.style.fontSize = Math.min(100, style.size) + 'pt';
      row.style.fontStyle = style.italic ? 'italic' : 'normal';
      row.style.fontWeight = style.bold ? '700' : '400';
      row.style.color = '#' + style.color;
      row.style.lineHeight =
        style.lineRule === 'auto' ? String(style.line) : Math.min(100, style.line) + 'pt';
      row.style.marginBlock = Math.min(64, style.before) + 'pt ' + Math.min(64, style.after) + 'pt';
      row.style.marginInlineStart = Math.max(0, Math.min(70, (style.indent / width) * 100)) + '%';
      const text = add(row, 'span', t('toc.sample'));
      text.style.whiteSpace = 'nowrap';
      if (!hasPages) continue;
      row.style.marginInlineEnd =
        Math.max(0, Math.min(90, (1 - style.position / width) * 100)) + '%';
      const leader = add(row, 'i');
      leader.style.borderBottomStyle =
        style.leader === 'none'
          ? 'none'
          : style.leader === 'hyphen'
            ? 'dashed'
            : style.leader === 'dot' || style.leader === 'middleDot'
              ? 'dotted'
              : 'solid';
      leader.style.borderBottomWidth = style.leader === 'heavy' ? '3px' : '1px';
      const number = add(row, 'span', page);
      number.style.transform =
        'translateX(' +
        (style.alignment === 'right' ? 0 : style.alignment === 'center' ? 50 : 100) +
        '%)';
    }
  }
  function render() {
    const settings = draft[level]!;
    for (const [key, field] of inputs) {
      if (field.type === 'checkbox') (field as HTMLInputElement).checked = !!settings[key];
      else field.value = (key === 'color' ? '#' : '') + String(settings[key]);
    }
    paint();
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
      paint();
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
