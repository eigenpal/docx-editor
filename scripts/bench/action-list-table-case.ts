// Exercise the list and table menu rows and their dialogs in both adapters.
// All instrumentation stays in tests. A site earns evidence only after its
// callback ran in a measured step and every assertion of the case passed.
import { expect, spyOn } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';
import type { DocxEditorInstance } from '../../packages/core/src/editor/docx-editor.ts';
import type { OoxmlNode } from '../../packages/core/src/store/package/ooxml-tree.ts';
import { callerSite, checked, recordCaller } from './action-evidence.ts';
import {
  traceSelectors,
  UNATTRIBUTED,
  type SelectorHost,
  type HookInstance,
} from './action-selectors.ts';

type Adapter = 'react' | 'vue';
type Kind = 'selector' | 'query';
type QueryType = 'listNumberingValue' | 'splitCellConfig';
// A role names one call site. The anchor finds its line in the current
// source, so an edit above the call cannot move the evidence elsewhere.
type Role = { file: string; anchor: string; kind: Kind; type?: QueryType; helper?: string };
// A number n means n calls from n mounted instances. A pair pins calls and
// instances separately where one instance runs its selector more than once.
type Limit = number | [calls: number, instances: number];

/** Hooks whose whole body is `return useEditorState(...)`. */
export const LIST_TABLE_HELPERS = [
  'useTableContextMenuVisible',
  'useFieldAtSelection',
  'useSectionBreakAtSelection',
] as const;

// JavaScriptCore runs a strict `return f()` as a proper tail call and drops
// the caller frame. Then a helper's own line never appears in a stack.
function tailFrame() {
  return new Error().stack ?? '';
}
function tailProbe() {
  return tailFrame();
}
export const properTailCalls = !tailProbe().includes('tailProbe');

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const p = (text: string, numbered = false) =>
  '<w:p>' +
  (numbered ? '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' : '') +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;

// ECMA-376 Part 1: w:numPr (CT_NumPr, §17.3.1.19) with w:ilvl (§17.9.3) and
// w:numId (§17.9.18), both CT_DecimalNumber. w:numbering (CT_Numbering,
// §17.9.16) holds w:abstractNum (CT_AbstractNum, §17.9.1) with one w:lvl
// (CT_Lvl, §17.9.6): w:start (§17.9.25), w:numFmt (CT_NumFmt, §17.9.17), and
// w:lvlText (CT_LevelText, §17.9.11). w:num (CT_Num, §17.9.15) refers to it
// through w:abstractNumId (§17.9.2). The table is w:tbl (CT_Tbl, §17.4.37)
// with w:tblGrid (CT_TblGrid, §17.4.48), w:gridCol (CT_TblGridCol, §17.4.16),
// one w:tr (CT_Row, §17.4.78), and two w:tc (CT_Tc, §17.4.65).
export function listTableFixture(): Uint8Array {
  const body =
    p('One', true) +
    p('Two', true) +
    p('Three', true) +
    p('Plain') +
    '<w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="3600"/></w:tblGrid>' +
    `<w:tr><w:tc>${p('A1')}</w:tc><w:tc>${p('B1')}</w:tc></w:tr></w:tbl><w:p/>`;
  const numbering =
    `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
    '<w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>' +
    '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
  const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${main}.document.main+xml"/>` +
        `<Override PartName="/word/numbering.xml" ContentType="${main}.numbering+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdNum" Type="${R}/numbering" Target="numbering.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
    'word/numbering.xml': strToU8(numbering),
  });
}

function roles(adapter: Adapter): Record<string, Role> {
  const react = adapter === 'react';
  const menu = 'contextmenu/DocxEditorContextMenu.tsx';
  const parts = 'contextmenu/parts.tsx';
  const numbering = 'DocxEditorNumberingValue.tsx';
  const split = 'DocxEditorSplitCell.tsx';
  const list: QueryType = 'listNumberingValue';
  return {
    menuTable: {
      file: parts,
      anchor: 'export function useTableContextMenuVisible',
      kind: 'selector',
      helper: 'useTableContextMenuVisible',
    },
    menuField: {
      file: 'contextmenu/field-update-rows.tsx',
      anchor: 'export function useFieldAtSelection',
      kind: 'selector',
      helper: 'useFieldAtSelection',
    },
    menuSection: {
      file: 'contextmenu/section-break-rows.tsx',
      anchor: 'export function useSectionBreakAtSelection',
      kind: 'selector',
      helper: 'useSectionBreakAtSelection',
    },
    rowChart: {
      file: menu,
      anchor: react ? 'useEditorState(selectChartId)' : 'const chartId = useEditorState',
      kind: 'selector',
    },
    rowShape: {
      file: menu,
      anchor: react ? 'useEditorState(selectShapeId)' : 'const shapeId = useEditorState',
      kind: 'selector',
    },
    rowParagraph: {
      file: parts,
      anchor: react ? 'useEditorState(selectsDrawing)' : 'const drawing = useEditorState',
      kind: 'selector',
    },
    rowNumberingState: {
      file: parts,
      anchor: "as a command row's state is",
      kind: 'selector',
    },
    rowNumberingRead: { file: parts, anchor: `type: '${list}'`, kind: 'query', type: list },
    rowTablePlural: {
      file: parts,
      anchor: react ? 'useEditorState(selectsSeveral' : 'const several = useEditorState',
      kind: 'selector',
    },
    numberingState: {
      file: numbering,
      anchor: react ? 'useEditorState(selectRevision)' : 'const snapshot = useEditorState',
      kind: 'selector',
    },
    numberingRead: {
      file: numbering,
      anchor: react ? `type: '${list}'` : 'const live = computed',
      kind: 'query',
      type: list,
    },
    ...(react
      ? {}
      : {
          numberingOpenRead: {
            file: numbering,
            anchor: 'const opened = editor.value?.query',
            kind: 'query',
            type: list,
          } satisfies Role,
        }),
    splitState: {
      file: split,
      anchor: react ? 'useEditorState(selectRevision)' : 'const snapshot = useEditorState',
      kind: 'selector',
    },
    splitRead: {
      file: split,
      anchor: "type: 'splitCellConfig'",
      kind: 'query',
      type: 'splitCellConfig',
    },
  };
}

// The first line at or after the unique anchor that holds the call itself.
export function locateRole(source: string, role: Role): number {
  const start = source.indexOf(role.anchor);
  if (start < 0) throw new Error('Missing anchor in ' + role.file + ': ' + role.anchor);
  const next = source.indexOf(role.anchor, start + 1);
  if (next >= 0) {
    const where = (at: number) => role.file + ':' + source.slice(0, at).split('\n').length;
    throw new Error(
      'Anchor must occur once. Check ' +
        where(start) +
        ' and ' +
        where(next) +
        ' for duplicate reads of ' +
        role.anchor
    );
  }
  const lines = source.split('\n');
  const token = role.kind === 'selector' ? /\buseEditorState\s*[<(]/ : /\.query\s*\(/;
  for (let i = source.slice(0, start).split('\n').length - 1; i < lines.length; i++)
    if (token.test(lines[i]!)) return i + 1;
  throw new Error('No ' + role.kind + ' after ' + role.anchor + ' in ' + role.file);
}

// Under proper tail calls, a helper's useEditorState call reports the line
// that called the helper. Accept such a line only when the helper body is
// that single return and the line calls no other hook, so no other call
// can produce the frame. Any other caller line fails the setup.
export function tailCallers(
  files: readonly string[],
  source: (file: string) => string,
  role: Role,
  line: number
): string[] {
  const own = source(role.file).split('\n');
  if (
    !own[line - 2]?.includes(role.anchor) ||
    !own[line - 1]!.trim().startsWith('return useEditorState(')
  )
    throw new Error(role.helper + ' must consist of one return of useEditorState');
  const call = new RegExp('\\b' + role.helper + '\\s*\\(');
  const callers: string[] = [];
  for (const file of files) {
    source(file)
      .split('\n')
      .forEach((text, i) => {
        if (!call.test(text) || (file === role.file && i === line - 2)) return;
        const hooks = text.match(/\buse[A-Z]\w*\s*[<(]/g) ?? [];
        if (hooks.length !== 1)
          throw new Error('Cannot attribute ' + role.helper + ' at ' + file + ':' + (i + 1));
        callers.push(file + ':' + (i + 1));
      });
  }
  if (!callers.length) throw new Error('No callers of ' + role.helper);
  return callers;
}

export type ListTableRecorder = ReturnType<typeof watchListTable>;

export function watchListTable(
  adapter: Adapter,
  state: SelectorHost,
  instance: HookInstance,
  map: (site: string) => string | undefined = (site) => site
) {
  const prefix = 'packages/' + adapter + '/src/editor/';
  const directory = join(import.meta.dir, '../..', prefix);
  const named = roles(adapter);
  const bySite = new Map<string, string>();
  const aliases = new Map<string, string>();
  const sites = new Map<string, string>();
  const sources = new Map<string, string>();
  const source = (file: string) => {
    if (!sources.has(file)) sources.set(file, readFileSync(join(directory, file), 'utf8'));
    return sources.get(file)!;
  };
  const files = (readdirSync(directory, { recursive: true }) as string[])
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => file.replaceAll('\\', '/'))
    .sort();
  for (const [name, role] of Object.entries(named)) {
    const line = locateRole(source(role.file), role);
    const site = prefix + role.file + ':' + line;
    if (bySite.has(site)) throw new Error(name + ' and ' + bySite.get(site) + ' share ' + site);
    bySite.set(site, name);
    sites.set(name, site);
    if (role.helper && properTailCalls)
      for (const caller of tailCallers(files, source, role, line))
        aliases.set(prefix + caller, name);
  }
  // The host also mounts the viewport, toolbar, and unrelated dialogs. Their
  // selectors have their own checks. Keep every caller in the menu and the
  // two measured dialogs, even if a source map or a role is missing.
  const inScope = (raw: string) =>
    raw.startsWith(prefix + 'contextmenu/') ||
    raw.startsWith(prefix + 'DocxEditorNumberingValue.tsx:') ||
    raw.startsWith(prefix + 'DocxEditorSplitCell.tsx:');
  const identify = (stack: string | undefined) => {
    const raw = callerSite(stack);
    return raw?.startsWith(prefix) ? map(raw) : undefined;
  };
  const calls = new Map<string, number>();
  const instances = new Map<string, Set<object>>();
  const stray: string[] = [];
  const active = new Set<string>();
  let measuring = false;
  const hook = traceSelectors(
    state,
    (stack) => {
      const site = identify(stack);
      const name = site && (bySite.get(site) ?? aliases.get(site));
      if (name && named[name]!.kind === 'selector') return sites.get(name)!;
      const raw = callerSite(stack);
      if (!raw) return UNATTRIBUTED;
      return inScope(raw) ? (site ?? raw + ' (unmapped)') : '';
    },
    instance,
    (site, owner) => {
      if (!measuring || !site) return;
      const name = bySite.get(site);
      if (!name) {
        stray.push('useEditorState from ' + site);
        return;
      }
      calls.set(name, (calls.get(name) ?? 0) + 1);
      const seen = instances.get(name) ?? new Set<object>();
      seen.add(owner);
      instances.set(name, seen);
    }
  );
  const restore: (() => void)[] = [() => hook.mockRestore()];
  return {
    bytes: listTableFixture(),
    // Count each list and split query by its calling line. A query of
    // these types from any other line fails the step: it is an untested consumer.
    attach(editor: DocxEditorInstance) {
      const query = editor.query.bind(editor);
      const read = spyOn(editor, 'query').mockImplementation(((arg: { type: string }) => {
        if (measuring && (arg.type === 'listNumberingValue' || arg.type === 'splitCellConfig')) {
          const site = identify(new Error().stack);
          const name = site && bySite.get(site);
          if (name && named[name]!.type === arg.type) calls.set(name, (calls.get(name) ?? 0) + 1);
          else stray.push(arg.type + ' from ' + (site ?? 'an unmapped caller'));
        }
        return query(arg as never);
      }) as typeof editor.query);
      restore.push(() => read.mockRestore());
    },
    // Unlisted roles must not run. A selector count also requires one call per
    // mounted instance, so a second evaluation in one change fails.
    async step(label: string, fn: () => Promise<void>, expected: Record<string, Limit>) {
      for (const name of Object.keys(expected))
        if (!named[name]) throw new Error('Unknown role ' + name);
      calls.clear();
      instances.clear();
      stray.length = 0;
      measuring = true;
      try {
        await fn();
      } finally {
        measuring = false;
      }
      expect(
        stray,
        adapter + ' ' + label + ' unexpected reads. Test the new caller or remove its subscription.'
      ).toEqual([]);
      for (const name of Object.keys(named)) {
        const observed = calls.get(name) ?? 0;
        const pinned = expected[name] ?? 0;
        const [limit, mounted] = typeof pinned === 'number' ? [pinned, pinned] : pinned;
        const message = adapter + ' ' + label + ' ' + name + ' at ' + sites.get(name);
        expect(
          observed,
          message +
            (observed > limit
              ? '. Remove the duplicate read or unused subscription.'
              : '. Check the active menu and its read site.')
        ).toBe(limit);
        if (named[name]!.kind === 'selector')
          expect(instances.get(name)?.size ?? 0, message + ' instances').toBe(mounted);
        if (observed) active.add(name);
      }
    },
    // Call after the final assertion. Credit only sites that ran in a step.
    credit(routes: string[]) {
      for (const name of active) {
        const role = named[name]!;
        recordCaller(
          sites.get(name)!,
          role.kind === 'query' ? 'query:' + role.type : 'selector:useEditorState'
        );
      }
      checked('list-table-' + adapter, routes);
      return [...active].sort();
    },
    site: (name: string) => sites.get(name),
    restore() {
      for (const off of restore.reverse()) off();
    },
  };
}

export type ListTableHost = {
  editor: DocxEditorInstance;
  container: HTMLElement;
  /** Run fn, then wait until the adapter has rendered and deferred notifications ran. */
  update: (fn: () => void) => Promise<void>;
};

// The packaged menu stays mounted while closed. It reads three visibility
// flags on each change. In React, a render of the menu runs them again,
// because each helper passes a new comparison function to useEditorState,
// and the hook rebuilds its memo when that identity changes.
const ALWAYS = { menuTable: 1, menuField: 1, menuSection: 1 } as const;
const RENDERED: Record<string, Limit> = {
  menuTable: [2, 1],
  menuField: [2, 1],
  menuSection: [2, 1],
};
const ROWS = { rowChart: 1, rowShape: 1, rowParagraph: 1 } as const;

export async function runListTableCase(
  adapter: Adapter,
  host: ListTableHost,
  recorder: ListTableRecorder
) {
  const { editor, container, update } = host;
  const ids = editor.surface!.session.paragraphIds();
  expect(ids).toHaveLength(7);
  const doc = container.ownerDocument;
  const menu = () => container.querySelector<HTMLElement>('.docx-contextmenu');
  const row = (slot: string) =>
    container.querySelector<HTMLElement>(`.docx-contextmenu [data-slot="${slot}"]`);
  const dialog = (kind: string) => doc.querySelector<HTMLElement>(`[data-docx-dialog="${kind}"]`);
  const markers = () =>
    editor
      .surface!.layout()
      .pages.flatMap((page) => page.fragments)
      .flatMap((fragment) => (fragment.kind === 'paragraph' ? [fragment.marker?.text ?? null] : []))
      .slice(0, 4);
  const cells = () => {
    const find = (node: OoxmlNode): OoxmlNode | null => {
      if (node.kind === 'textValue') return null;
      if (node.kind === 'tableRow') return node;
      for (const child of node.children) {
        const found = find(child);
        if (found) return found;
      }
      return null;
    };
    const tr = find(editor.surface!.session.part().root);
    return tr && tr.kind !== 'textValue'
      ? tr.children.filter((child) => child.kind === 'tableCell').length
      : 0;
  };
  const caret = async (index: number, offset = 1) => {
    const at = { blockId: ids[index]!, offset };
    const range = { anchor: at, head: at };
    await update(() => {
      expect(editor.exec({ type: 'setSelection', range }).ok).toBe(true);
    });
    expect(editor.getSelectionRange()).toMatchObject(range);
  };
  // A keyboard menu opens at the caret, so the selection stays where it is.
  const openMenu = () =>
    update(() => {
      container
        .querySelector('.docx-paginated-surface')!
        .dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: -1 })
        );
    });
  const escape = (target: EventTarget = doc) =>
    update(() => {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
  // Use the native value setter, so both adapters see an ordinary input.
  const type = (input: HTMLInputElement, value: string) =>
    update(() => {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!;
      setter.call(input, value);
      const view = input.ownerDocument.defaultView as unknown as { Event: typeof Event };
      input.dispatchEvent(new view.Event('input', { bubbles: true }));
      input.dispatchEvent(new view.Event('change', { bubbles: true }));
    });
  const step = recorder.step;
  const react = adapter === 'react';
  // Each pair is [React, Vue]. A difference names a duplicate in one adapter.
  const pick = (both: [Record<string, Limit>, Record<string, Limit>]) => both[react ? 0 : 1];
  const rendered = react ? RENDERED : ALWAYS;

  expect(markers()).toEqual(['1.', '2.', '3.', null]);

  // Closed menu: only the always-mounted visibility selectors run. Entering
  // and leaving the list or the table changes the menu's groups and renders it.
  const closed: [number, Record<string, Limit>][] = [
    [1, ALWAYS],
    [2, ALWAYS],
    [3, rendered],
    [4, rendered],
    [5, ALWAYS],
  ];
  for (const [index, limit] of closed)
    await step('closed move ' + index, () => caret(index), limit);
  expect(menu()).toBeNull();

  // Menu on a list item. In React, placement renders the open panel a second
  // time, and the Set numbering value row reads the list on every render.
  await caret(1);
  const list = { ...ROWS, rowNumberingState: 1, rowNumberingRead: 1 };
  await step(
    'open menu on a list item',
    openMenu,
    pick([{ ...RENDERED, ...list, rowNumberingRead: 2 }, list])
  );
  expect(menu()).not.toBeNull();
  expect(row('list.setNumberingValue')?.getAttribute('aria-disabled')).not.toBe('true');
  expect(row('paragraph.dialog')).not.toBeNull();
  await step('move in an open list menu', () => caret(2), { ...ALWAYS, ...list });
  expect(row('list.setNumberingValue')?.getAttribute('aria-disabled')).not.toBe('true');
  // In React, Escape returns the focus to the document, which notifies once.
  await step('close the list menu', () => escape(), pick([ALWAYS, {}]));
  expect(menu()).toBeNull();
  await step('move after the list menu closes', () => caret(1), ALWAYS);

  // Set numbering value. Check the opening reads and the value after each move.
  await openMenu();
  await step(
    'open the numbering dialog',
    () => update(() => row('list.setNumberingValue')!.click()),
    // Vue reads the opening value and the live value separately, both on one
    // revision. Keep the duplicate visible in this limit until one read remains.
    pick([
      { ...ALWAYS, numberingState: 1, numberingRead: 1 },
      { numberingState: 1, numberingRead: 1, numberingOpenRead: 1 },
    ])
  );
  const numbering = dialog('numberingValue')!;
  expect(numbering).not.toBeNull();
  expect(menu()).toBeNull();
  const value = numbering.querySelector<HTMLInputElement>('[data-docx-field="value"] input')!;
  expect(value.value).toBe('2');
  await step('move inside the item while the numbering dialog is open', () => caret(1, 2), {
    ...ALWAYS,
    numberingState: 1,
    numberingRead: 1,
  });
  expect(dialog('numberingValue')).toBe(numbering);
  // Typing changes no editor state, so it asks for nothing.
  await step('type a numbering value', () => type(value, '5'), {});
  expect(numbering.querySelector('[data-docx-part="preview"]')!.textContent).toContain('5.');
  await step(
    'apply the numbering value',
    () => update(() => numbering.querySelector<HTMLElement>('[data-docx-part="apply"]')!.click()),
    pick([{ ...ALWAYS, numberingState: 1 }, ALWAYS])
  );
  expect(dialog('numberingValue')).toBeNull();
  expect(markers()).toEqual(['1.', '5.', '6.', null]);
  await step('move after the numbering dialog closes', () => caret(2), ALWAYS);

  // Table menu: five top-level table parts read the table flag, and so does
  // the menu. Only Delete table has a plural label at the top level.
  await caret(4);
  await step(
    'open menu in a table',
    openMenu,
    pick([
      { ...RENDERED, ...ROWS, menuTable: [12, 6], rowTablePlural: [2, 1] },
      { ...ROWS, menuTable: 5, rowTablePlural: 1 },
    ])
  );
  expect(row('table.deleteTable')).not.toBeNull();
  expect(row('list.setNumberingValue')).toBeNull();
  await step('move to the next cell with the menu open', () => caret(5), {
    ...ALWAYS,
    ...ROWS,
    menuTable: 6,
    rowTablePlural: 1,
  });
  await caret(4);
  for (const parent of container.querySelectorAll<HTMLElement>(
    '.docx-contextmenu [aria-haspopup="menu"][aria-expanded="false"]'
  ))
    await update(() => parent.click());
  const splitRow = row('table.splitCell');
  expect(splitRow?.getAttribute('aria-disabled')).not.toBe('true');

  // Split cells: one limit read per opening, and one state read per change.
  await step(
    'open the split dialog',
    () => update(() => splitRow!.click()),
    pick([
      { ...ALWAYS, splitRead: 1, splitState: 1 },
      { splitRead: 1, splitState: 1 },
    ])
  );
  const split = dialog('splitCell')!;
  expect(split).not.toBeNull();
  expect(menu()).toBeNull();
  const columns = split.querySelector<HTMLInputElement>('[data-docx-field="columns"] input')!;
  expect(columns.value).toBe('2');
  await step('move inside the cell while the split dialog is open', () => caret(4, 2), {
    ...ALWAYS,
    splitState: 1,
  });
  await step('type a column count', () => type(columns, '3'), {});
  expect(cells()).toBe(2);
  await step(
    'apply the split',
    () => update(() => split.querySelector<HTMLElement>('[data-docx-part="apply"]')!.click()),
    pick([{ ...ALWAYS, splitState: 1 }, ALWAYS])
  );
  expect(dialog('splitCell')).toBeNull();
  expect(cells()).toBe(4);
  expect(editor.surface!.session.paragraphIds()).toHaveLength(9);
  await step('move after the split dialog closes', () => caret(3), rendered);
  expect(markers()).toEqual(['1.', '5.', '6.', null]);

  return recorder.credit([
    'command:setSelection',
    'read:getSelectionRange',
    'query:listNumberingValue',
    'query:splitCellConfig',
  ]);
}
