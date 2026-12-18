import ts from 'typescript';

export interface Site {
  kind: string;
  line: number;
  end: number;
  dynamic: boolean;
  source: string;
}

function expression(node?: ts.Expression) {
  while (
    node &&
    (ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isTypeAssertionExpression(node))
  )
    node = node.expression;
  return node;
}

function literal(arg?: ts.Expression) {
  const node = expression(arg);
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

function queryType(value?: ts.Expression) {
  const arg = expression(value);
  if (!arg || !ts.isObjectLiteralExpression(arg)) return;
  for (const prop of [...arg.properties].reverse()) {
    if (ts.isSpreadAssignment(prop) || (prop.name && ts.isComputedPropertyName(prop.name))) return;
    if (
      prop.name &&
      (ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name)) &&
      prop.name.text === 'type'
    )
      return ts.isPropertyAssignment(prop) ? literal(prop.initializer) : undefined;
  }
}

// The browser Permissions API has its own query(). Do not suppress
// queries on arbitrary receivers, including an editor passed as a parameter.
function browserPermissions(receiver: ts.Expression) {
  const node = expression(receiver)!;
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'permissions') return false;
  const host = expression(node.expression)!;
  return ts.isIdentifier(host)
    ? host.text === 'navigator'
    : ts.isPropertyAccessExpression(host) && host.name.text === 'navigator';
}

// Compare calls, not file names or query names. Moving a call to a different
// component, adding a second copy, or changing an inline handler needs evidence.
export function sites(path: string, text: string, handlers: string[] = []) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const consumers: Site[] = [];
  // Multiple components often call their own callback 'refresh'. Resolve a
  // local reference in its nearest block, including hoisted declarations.
  const bindings = new Map<ts.Node, Map<string, ts.Node>>();
  function define(node: ts.Node, name: string) {
    let scope = node.parent;
    while (!ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
    const names = bindings.get(scope) ?? new Map<string, ts.Node>();
    names.set(name, node);
    bindings.set(scope, names);
  }
  function resolve(identifier: ts.Identifier) {
    for (let parent: ts.Node | undefined = identifier.parent; parent; parent = parent.parent) {
      const match = bindings.get(parent)?.get(identifier.text);
      if (match) return match;
    }
  }
  const hooks = new Map<string, string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const names = statement.importClause?.namedBindings;
    if (!names || !ts.isNamedImports(names)) continue;
    for (const item of names.elements) {
      const name = item.propertyName?.text;
      if (name === 'useEditorState' || name === 'useEditorEvent' || name === 'useCallback')
        hooks.set(item.name.text, name);
    }
  }
  function callName(fn: ts.Expression) {
    if (ts.isPropertyAccessExpression(fn)) return fn.name.text;
    if (ts.isElementAccessExpression(fn)) return literal(fn.argumentExpression);
    if (ts.isIdentifier(fn)) return hooks.get(fn.text) ?? fn.text;
  }
  function callbackReference(arg?: ts.Expression) {
    const node = expression(arg);
    if (
      node &&
      ts.isCallExpression(node) &&
      callName(expression(node.expression)!) === 'useCallback'
    )
      return expression(node.arguments[0]);
    return node;
  }
  const listeners = new Map<Site, ts.Identifier>();
  const inputs = new Map<string, string[]>();
  const line = (offset: number) => file.getLineAndCharacterOfPosition(offset).line + 1;
  function input(name: string, node: ts.Node) {
    inputs.set(name, [...(inputs.get(name) ?? []), node.getText(file)]);
  }
  function visit(node: ts.Node, scope: string): void {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isVariableDeclaration(node) ||
      ts.isPropertyAssignment(node)
    ) {
      const name = node.name?.getText(file);
      if (name && (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)))
        define(node, name);
      if (name && handlers.includes(name)) input(name, node);
      if (name && !ts.isPropertyAssignment(node)) scope += '/' + name;
    }
    if (ts.isCallExpression(node)) {
      const fn = expression(node.expression)!;
      const name = callName(fn) ?? '';
      const [arg, handler] = node.arguments;
      const listener = callbackReference(handler);
      const event = literal(arg);
      if (
        ['addEventListener', 'onDocument', 'onWindow'].includes(name) &&
        (!event ||
          /^(pointer|lostpointercapture|mouse|click|dblclick|touch|wheel|scroll|key|composition|beforeinput|input|copy|cut|paste|drop|drag|contextmenu|selectionchange)/.test(
            event
          ))
      ) {
        input('registration:' + (event ?? 'dynamic'), node);
        // Follow local named callbacks even in a newly added input module.
        if (listener && ts.isIdentifier(listener)) registered.add(listener);
      }
      const member = ts.isPropertyAccessExpression(fn) || ts.isElementAccessExpression(fn);
      const query = name === 'query' && member && !browserPermissions(fn.expression);
      const selector = name === 'useEditorState';
      // Bare on(value) is a common OOXML flag reader. A subscription
      // supplies a callback or spreads an argument tuple.
      const subscription =
        (name === 'useEditorEvent' ||
          (name === 'on' && (member || handler || (arg && ts.isSpreadElement(arg))))) &&
        (!event || event === 'selectionChange');
      if (query || subscription || selector) {
        const label = query ? queryType(arg) : selector ? name : event;
        consumers.push({
          kind: (query ? 'query:' : selector ? 'selector:' : 'subscribe:') + (label ?? 'dynamic'),
          line: line(fn.getStart(file)),
          end: line(fn.end),
          dynamic: !label,
          source: scope + ':' + node.getText(file),
        });
        const callback = selector ? callbackReference(arg) : subscription ? listener : undefined;
        if (callback && ts.isIdentifier(callback)) listeners.set(consumers.at(-1)!, callback);
      }
    }
    ts.forEachChild(node, (child) => visit(child, scope));
  }
  const registered = new Set<ts.Identifier>();
  visit(file, '');
  // A stored useCallback can refer to a separately declared function.
  // Stop after that binding so cycles cannot trigger an unbounded walk.
  function callbackNodes(identifier: ts.Identifier) {
    const source = resolve(identifier);
    if (!source) return [];
    const ref = ts.isVariableDeclaration(source)
      ? callbackReference(source.initializer)
      : undefined;
    const wrapped = ref && ts.isIdentifier(ref) ? resolve(ref) : undefined;
    return wrapped && wrapped !== source ? [source, wrapped] : [source];
  }
  for (const identifier of registered)
    for (const source of callbackNodes(identifier)) input('callback:' + identifier.text, source);
  for (const [site, identifier] of listeners)
    for (const source of callbackNodes(identifier)) site.source += source.getText(file);
  // A line-only stack cannot disambiguate two identical calls on one line.
  for (const site of consumers) {
    if (
      consumers.some(
        (other) =>
          other !== site &&
          site.kind === other.kind &&
          site.line <= other.end &&
          other.line <= site.end
      )
    )
      site.dynamic = true;
  }
  return { consumers, inputs };
}

export function changedSites(path: string, before: string, after: string, handlers: string[] = []) {
  const base = sites(path, before, handlers);
  const head = sites(path, after, handlers);
  // An inserted copy can precede the original. Check every occurrence
  // against its own line evidence when the number of copies increases.
  const delta = new Map<string, number>();
  for (const { source } of base.consumers) delta.set(source, (delta.get(source) ?? 0) - 1);
  for (const { source } of head.consumers) delta.set(source, (delta.get(source) ?? 0) + 1);
  const consumers = head.consumers.filter((site) => delta.get(site.source)! > 0);
  const inputs = [...new Set([...base.inputs.keys(), ...head.inputs.keys()])].filter(
    (key) => JSON.stringify(base.inputs.get(key)) !== JSON.stringify(head.inputs.get(key))
  );
  return { consumers, inputs };
}

export function exercised(path: string, site: Site, evidence: Set<string>) {
  if (site.dynamic) return false;
  for (let n = site.line; n <= site.end; ++n)
    if (evidence.has(path + ':' + n + ':' + site.kind)) return true;
  return false;
}

// A changed site and the full inventory need the same evidence.
// An untested caller cannot borrow another caller's result for the same query.
export function unverifiedConsumers(
  path: string,
  consumers: readonly Site[],
  expected: ReadonlySet<string>,
  evidence: Set<string>
) {
  return consumers.filter(
    (site) => !expected.has(path + ':' + site.kind) || !exercised(path, site, evidence)
  );
}
