import ts from 'typescript';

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

// Record callback bodies, never the setup that constructs the callbacks.
// The clipboard returns named callbacks, and the direction chord returns methods.
function returnedBodies(body: ts.Block) {
  const values = new Map<string, ts.Node>();
  const result: ts.Node[] = [];
  for (const statement of body.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const decl of statement.declarationList.declarations) {
        const value = decl.initializer;
        if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)))
          values.set(decl.name.getText(), value.body);
      }
    }
    if (!ts.isReturnStatement(statement) || !statement.expression) continue;
    const value = statement.expression;
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) result.push(value.body);
    if (!ts.isObjectLiteralExpression(value)) continue;
    for (const property of value.properties) {
      if (ts.isMethodDeclaration(property) && property.body) result.push(property.body);
      if (ts.isShorthandPropertyAssignment(property)) {
        const target = values.get(property.name.text);
        if (target) result.push(target);
      }
    }
  }
  return result;
}

function handlerRanges(name: string, text: string, handlers: Handlers) {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const ranges: Range[] = [];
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
        if (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node)) {
          const value = node.initializer;
          if (value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value)))
            add(route, value);
          if (value && ts.isCallExpression(value)) {
            const target = value.expression;
            bindings.set(
              symbol,
              (ts.isPropertyAccessExpression(target) ? target.name : target).getText(file)
            );
          }
        } else if (node.body) {
          if (symbol.startsWith('create')) {
            for (const body of returnedBodies(node.body)) add(route, body);
          } else add(route, node.body);
        }
      }
      if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.body) {
        const alias = callbacks.find((c) => c.file === name && c.factory === symbol);
        if (alias && handlers[surface]?.includes(alias.binding)) {
          for (const body of returnedBodies(node.body))
            add('handler:' + surface + ':' + alias.binding, body);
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
  return { ranges, bindings, starts: file.getLineStarts(), end: file.end };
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
  function witnessedHandlers(frames: readonly string[]) {
    const witnessed = new Set<string>();
    for (const frame of frames) {
      const match = /^packages\/core\/src\/editor\/([\w./-]+\.ts):(\d+):(\d+)$/.exec(frame);
      if (!match) continue;
      const name = match[1]!;
      const alias = callbacks.find(
        (c) => c.file === name && handlers[surface]?.includes(c.binding)
      );
      if (!alias && !Object.hasOwn(handlers, name)) continue;
      const file = read(name);
      const line = Number(match[2]) - 1;
      const column = Number(match[3]) - 1;
      const start = file.starts[line];
      if (start === undefined || column < 0) continue;
      const at = start + column;
      if (at >= (file.starts[line + 1] ?? file.end)) continue;
      const inner = file.ranges.find((range) => range.start <= at && at < range.end);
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
  function witnessedRoutes(routes: readonly string[], frames: readonly string[]) {
    if (!routes.some((route) => route.startsWith('handler:'))) return [...routes];
    const witnessed = witnessedHandlers(frames);
    return routes.filter((route) => !route.startsWith('handler:') || witnessed.has(route));
  }
  return { witnessedHandlers, witnessedRoutes };
}
