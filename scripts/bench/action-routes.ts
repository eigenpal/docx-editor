// Run this same probe against both trees. Never infer bindings from the scenario list.
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { diagnosticCommands } from '../../packages/core/src/editor/diagnostic-commands.ts';
import {
  CHROME_GROUPS,
  CHROME_MENUS,
  chromeSlotId,
} from '../../packages/core/src/editor/chrome-controls.ts';
import { commandForSlot } from '../../packages/core/src/editor/toolbar-commands.ts';
import { createKeyDownHandler } from '../../packages/core/src/editor/surface-input.ts';

type Keymap = typeof createKeyDownHandler;
const keys = [
  ...'abcdefghijklmnopqrstuvwxyz0123456789 =+-*/,.[];',
  ...Array.from({ length: 12 }, (_, i) => 'F' + (i + 1)),
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'Backspace',
  'Delete',
  'Tab',
  'Enter',
  'Escape',
  '>',
  '<',
];

// Record actual dispatch, including arguments (e.g. bold and italic share a method).
// Only synthetic key data can enter this probe.
export function shortcuts(factory: Keymap = createKeyDownHandler) {
  // Probe both Go To bindings regardless of the developer's platform.
  // The keymap checks navigator synchronously. Restore the host even on failure.
  const agent = globalThis.navigator;
  const descriptor = Object.getOwnPropertyDescriptor(agent, 'userAgentData');
  try {
    const all = new Set<string>();
    for (const platform of ['macOS', 'Linux']) {
      Object.defineProperty(agent, 'userAgentData', { value: { platform }, configurable: true });
      for (const route of platformShortcuts(factory)) all.add(route);
    }
    return [...all];
  } finally {
    if (descriptor) Object.defineProperty(agent, 'userAgentData', descriptor);
    else Reflect.deleteProperty(agent, 'userAgentData');
  }
}

function platformShortcuts(factory: Keymap) {
  const routes = new Set<string>();
  for (const mode of ['edit', 'view']) {
    let dispatch = '';
    const record =
      (name: string) =>
      (...args: unknown[]) => {
        dispatch = name + (args.length ? JSON.stringify(args) : '');
        return true;
      };
    const recorder = (target: object, prefix = '') =>
      new Proxy(target, {
        get(object, property: string) {
          return Reflect.get(object, property) ?? record(prefix + property);
        },
      });
    const surface = recorder({
      editingMode: () => mode,
      activeScope: () => ({ kind: 'body' }),
      // No node index, so the keymap asks the empty layout for a cell.
      session: { editable: mode === 'edit', part: () => ({ root: {} }) },
      state: () => ({ selection: { head: { paragraphId: 'body' } } }),
      layout: () => ({ pages: [] }),
      formatPainter: recorder({ state: () => ({ mode: 'off' }) }, 'formatPainter.'),
      contentControls: { atCaret: () => null, formFill: () => false, tab: () => false },
      flushPendingInput: () => {},
      isListParagraph: () => false,
      indentWithTab: () => false,
    });
    const handle = factory(surface as Parameters<Keymap>[0], recorder({}));
    for (let mask = 0; mask < 16; ++mask) {
      const ctrlKey = !!(mask & 1),
        metaKey = !!(mask & 2),
        altKey = !!(mask & 4),
        shiftKey = !!(mask & 8);
      const modifiers = [
        ctrlKey && 'Ctrl',
        metaKey && 'Meta',
        altKey && 'Alt',
        shiftKey && 'Shift',
      ].filter(Boolean);
      for (const key of keys) {
        dispatch = '';
        const code = /^[a-z]$/.test(key)
          ? 'Key' + key.toUpperCase()
          : /^[0-9]$/.test(key)
            ? 'Digit' + key
            : key;
        handle({
          key,
          code,
          ctrlKey,
          metaKey,
          altKey,
          shiftKey,
          preventDefault() {},
        } as KeyboardEvent);
        if (dispatch)
          routes.add(
            ['key', mode, [...modifiers, key === ' ' ? 'Space' : key].join('+'), dispatch].join(':')
          );
      }
    }
  }
  return [...routes];
}

export function publicReads(report: string) {
  const file = ts.createSourceFile(
    'editor.ts',
    report.split('```ts').at(-1)!.split('```')[0]!,
    ts.ScriptTarget.Latest
  );
  const interfaces = new Map(
    file.statements.filter(ts.isInterfaceDeclaration).map((node) => [node.name.text, node])
  );
  const routes = new Set<string>();
  function visit(name: string, query: boolean) {
    const node = interfaces.get(name);
    if (!node) throw new Error('Missing public interface ' + name);
    for (const clause of node.heritageClauses ?? []) {
      for (const type of clause.types) visit(type.expression.getText(file), query);
    }
    for (const member of node.members) {
      const key = member.name?.getText(file);
      if (!key) continue;
      if (query) routes.add('query:' + key);
      else if (
        ts.isMethodSignature(member) &&
        /^(get|is|can|find|position|snapshot|read|has|hit|resolve|measure|text|selection|paragraph)/.test(
          key
        )
      )
        routes.add('read:' + key);
    }
  }
  visit('Editor', false);
  visit('EditorQueries', true);
  return [...routes];
}

export function toolbarRoutes(slots: readonly Parameters<typeof commandForSlot>[0][]) {
  return slots.map((slot) => 'toolbar:' + slot + ':' + (commandForSlot(slot)?.type ?? 'control'));
}

export function inventory() {
  const slots = CHROME_GROUPS.flatMap((group) =>
    group.controls.map((control) => chromeSlotId(group, control))
  );
  const routes = [
    ...diagnosticCommands().map((type) => 'command:' + type),
    ...toolbarRoutes(slots),
    ...CHROME_MENUS.flatMap((menu) =>
      menu.entries.flatMap((entry) =>
        (entry.kind === 'submenu' ? entry.items : [entry]).flatMap((item) =>
          item.kind === 'item'
            ? [
                'menu:' +
                  menu.id +
                  ':' +
                  item.slot +
                  ':' +
                  (commandForSlot(item.slot)?.type ?? 'control'),
              ]
            : []
        )
      )
    ),
    ...publicReads(readFileSync('docs/api/docx-editor-core/contracts-editor.api.md', 'utf8')),
    ...shortcuts(),
  ];
  return [...new Set(routes)].sort();
}
if (import.meta.main) process.stdout.write(JSON.stringify(inventory()));
