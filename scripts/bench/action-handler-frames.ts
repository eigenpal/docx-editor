import ts from 'typescript';
import { returnedCallbacks } from './action-handler-members.ts';

type Handlers = Record<string, readonly string[]>;
const surface = 'paginated-surface.ts';

// These handlers are the return values of factories. A frame in the
// registration or factory setup does not prove that the callback ran.
const callbacks = [
  { binding: 'dispatchKeyDown', file: 'surface-input.ts', factory: 'createKeyDownHandler' },
  {
    binding: 'onBeforeInput',
    file: 'surface-before-input.ts',
    factory: 'createSurfaceBeforeInput',
  },
  {
    binding: 'onCompositionEndThenBreak',
    file: 'surface-composition-page-break.ts',
    factory: 'afterCompositionEnd',
  },
];

type Range = { route: string; start: number; end: number };

function handlerRanges(name: string, text: string, handlers: Handlers) {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const ranges: Range[] = [];
  // Exact callback bodies by member route. An unresolved or repeated route has no range.
  const members = new Map<string, Range | undefined>();
  const bindings = new Map<string, string>();
  function add(route: string, node: ts.Node) {
    ranges.push({ route, start: node.getStart(file), end: node.getEnd() });
  }
  function visit(node: ts.Node) {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isVariableDeclaration(node) ||
      ts.isPropertyAssignment(node)
    ) {
      const symbol = node.name?.getText(file);
      if (symbol && handlers[name]?.includes(symbol)) {
        const route = 'handler:' + name + ':' + symbol;
        const factory = symbol.startsWith('create');
        if (factory) {
          // Record callback bodies, never the setup that constructs the callbacks.
          const returned = returnedCallbacks(node);
          for (const callback of returned.functions) if (callback.body) add(route, callback.body);
          for (const member of returned.members) {
            const id = route + '.' + member.name;
            const body = members.has(id) ? undefined : member.callback?.body;
            members.set(id, body && { route: id, start: body.getStart(file), end: body.getEnd() });
          }
        }
        if (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) {
          const value = node.initializer;
          if (!factory && value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)))
            add(route, value);
          if (value && ts.isCallExpression(value)) {
            const target = value.expression;
            bindings.set(
              symbol,
              (ts.isPropertyAccessExpression(target) ? target.name : target).getText(file)
            );
          }
        } else if (!factory && node.body) add(route, node.body);
      }
      if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.body) {
        const alias = callbacks.find((c) => c.file === name && c.factory === symbol);
        if (alias && handlers[surface]?.includes(alias.binding)) {
          for (const { body } of returnedCallbacks(node).functions)
            if (body) add('handler:' + surface + ':' + alias.binding, body);
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  // The callback alias wins a tie with its factory. It witnesses both.
  ranges.sort(
    (a, b) =>
      a.end - a.start - (b.end - b.start) ||
      Number(a.route.startsWith('handler:' + name + ':')) -
        Number(b.route.startsWith('handler:' + name + ':'))
  );
  return { ranges, members, bindings, starts: file.getLineStarts(), end: file.end };
}

// Match the innermost declaration by file, line, and column. The returned
// callback and its enclosing factory can each have a registered route.
export function handlerAttribution(handlers: Handlers, source: (name: string) => string) {
  const files = new Map<string, ReturnType<typeof handlerRanges>>();
  function read(name: string) {
    let file = files.get(name);
    if (!file) {
      file = handlerRanges(name, source(name), handlers);
      files.set(name, file);
    }
    return file;
  }
  function locate(frame: string) {
    const match = /^packages\/core\/src\/editor\/([\w./-]+\.ts):(\d+):(\d+)$/.exec(frame);
    return match && { name: match[1]!, line: Number(match[2]) - 1, column: Number(match[3]) - 1 };
  }
  // The innermost registered body at a frame, and the frame's offset in the file.
  function position(file: ReturnType<typeof handlerRanges>, line: number, column: number) {
    const start = file.starts[line];
    if (start === undefined || column < 0) return undefined;
    const at = start + column;
    if (at >= (file.starts[line + 1] ?? file.end)) return undefined;
    return { at, inner: file.ranges.find((range) => range.start <= at && at < range.end) };
  }
  function witnessedHandlers(frames: readonly string[]) {
    const witnessed = new Set<string>();
    for (const frame of frames) {
      const site = locate(frame);
      if (!site) continue;
      const { name } = site;
      const alias = callbacks.find(
        (c) => c.file === name && handlers[surface]?.includes(c.binding)
      );
      if (!alias && !Object.hasOwn(handlers, name)) continue;
      const file = read(name);
      const inner = position(file, site.line, site.column)?.inner;
      if (!inner) continue;
      if (inner.route.startsWith('handler:' + name + ':')) {
        witnessed.add(inner.route);
      } else if (alias) {
        if (read(surface).bindings.get(alias.binding) === alias.factory) witnessed.add(inner.route);
        if (handlers[name]?.includes(alias.factory))
          witnessed.add('handler:' + name + ':' + alias.factory);
      }
    }
    return witnessed;
  }
  // A factory frame never proves a member. The frame must be inside that member's own body,
  // and not inside a smaller registered handler.
  function witnessedMember(route: string, frames: readonly string[]) {
    const [, name, factory] = /^handler:([\w./-]+\.ts):(\w+)\../.exec(route) ?? [];
    if (!name || !Object.hasOwn(handlers, name) || !handlers[name]!.includes(factory!))
      return false;
    const file = read(name);
    const member = file.members.get(route);
    if (!member) return false;
    return frames.some((frame) => {
      const site = locate(frame);
      const found = site?.name === name && position(file, site.line, site.column);
      if (!found || found.at < member.start || found.at >= member.end) return false;
      const { inner } = found;
      return !inner || inner.end - inner.start >= member.end - member.start;
    });
  }
  function witnessedRoutes(routes: readonly string[], frames: readonly string[]) {
    if (!routes.some((route) => route.startsWith('handler:'))) return [...routes];
    const witnessed = witnessedHandlers(frames);
    return routes.filter(
      (route) =>
        !route.startsWith('handler:') || witnessed.has(route) || witnessedMember(route, frames)
    );
  }
  return { witnessedHandlers, witnessedRoutes };
}
