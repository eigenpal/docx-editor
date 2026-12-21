import ts from 'typescript';

export interface Site {
  kind: string;
  line: number;
  end: number;
  dynamic: boolean;
  source: string;
  duplicate?: boolean;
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

const registrations = new Set(['addEventListener', 'onWindow', 'onDocument']);
const methods = new Set(['query', 'on', 'useEditorEvent', 'useEditorState', ...registrations]);

// A binding element can itself be nested in a destructured object.
function declarationOf(node: ts.Node) {
  while (ts.isBindingElement(node)) node = node.parent.parent;
  return node;
}

function constant(node: ts.Node): node is ts.VariableDeclaration {
  return (
    ts.isVariableDeclaration(node) &&
    ts.isVariableDeclarationList(node.parent) &&
    !!(node.parent.flags & ts.NodeFlags.Const)
  );
}

function key(name: ts.PropertyName | ts.BindingName) {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (ts.isComputedPropertyName(name)) return literal(name.expression);
}

function queryType(
  arg: ts.Expression | undefined,
  read: (node: ts.Expression) => ts.Expression | undefined
) {
  if (!arg || !ts.isObjectLiteralExpression(arg)) return;
  for (const prop of [...arg.properties].reverse()) {
    if (ts.isSpreadAssignment(prop)) return;
    if (ts.isComputedPropertyName(prop.name) && key(prop.name) === undefined) return;
    if (key(prop.name) !== 'type') continue;
    if (ts.isPropertyAssignment(prop)) return literal(read(prop.initializer));
    if (ts.isShorthandPropertyAssignment(prop)) return literal(read(prop.name));
    return;
  }
}

// The browser Permissions API has its own query(). Do not suppress
// queries on arbitrary receivers, including an editor passed as a parameter.
function directPermissions(receiver: ts.Expression) {
  const node = expression(receiver)!;
  if (!ts.isPropertyAccessExpression(node) || node.name.text !== 'permissions') return false;
  const host = expression(node.expression)!;
  return ts.isIdentifier(host)
    ? host.text === 'navigator'
    : ts.isPropertyAccessExpression(host) && host.name.text === 'navigator';
}

// Compare calls, not file names or query names. Moving a call to a different
// component, adding a second copy, or changing an inline handler needs evidence.
export function sites(
  path: string,
  text: string,
  handlers: string[] = [],
  collections?: ReadonlySet<string>
) {
  const observes = (name: string) => methods.has(name) || collections?.has(name);
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const consumers: Site[] = [];
  // Multiple components often call their own callback 'refresh'. Resolve a
  // local reference in its nearest block, including hoisted declarations.
  const bindings = new Map<ts.Node, Map<string, ts.Node>>();
  function define(node: ts.Node, name: string) {
    let scope = node.parent;
    while (
      !ts.isBlock(scope) &&
      !ts.isCaseBlock(scope) &&
      !ts.isModuleBlock(scope) &&
      !ts.isSourceFile(scope) &&
      !ts.isFunctionLike(scope) &&
      !ts.isCatchClause(scope) &&
      !ts.isForOfStatement(scope) &&
      !ts.isForInStatement(scope) &&
      !ts.isForStatement(scope)
    )
      scope = scope.parent;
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
  function browserPermissions(receiver: ts.Expression) {
    let node = expression(receiver);
    const seen = new Set<ts.Node>();
    while (node && ts.isIdentifier(node)) {
      const declaration = resolve(node);
      if (!declaration || !constant(declaration) || seen.has(declaration)) return false;
      seen.add(declaration);
      node = expression(declaration.initializer);
    }
    return !!node && directPermissions(node);
  }
  const hooks = new Map<string, string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const names = statement.importClause?.namedBindings;
    if (!names || !ts.isNamedImports(names)) continue;
    for (const item of names.elements) {
      const name = item.propertyName?.text;
      if (
        name === 'useEditorState' ||
        name === 'useEditorEvent' ||
        name === 'useCallback' ||
        (name && collections?.has(name))
      )
        hooks.set(item.name.text, name);
    }
  }
  function callName(fn: ts.Expression) {
    if (ts.isPropertyAccessExpression(fn)) return fn.name.text;
    if (ts.isElementAccessExpression(fn)) return literal(fn.argumentExpression);
    if (ts.isIdentifier(fn)) return resolve(fn) ? fn.text : (hooks.get(fn.text) ?? fn.text);
  }
  // Follow constant aliases inside this file only. Keep the declaration
  // with the call so a receiver or bound argument change needs fresh proof.
  function methodAlias(called: ts.Expression) {
    let args: ts.Expression[] = [];
    let target: ts.Expression | undefined = called;
    const seen = new Set<ts.Node>();
    const method = (name?: string) => {
      if (!name || !observes(name)) return;
      return { name, args, source: [...seen].map((node) => node.getText(file)).join(':') };
    };
    while (target) {
      if (ts.isCallExpression(target)) {
        const fn = expression(target.expression)!;
        if (!ts.isPropertyAccessExpression(fn) || fn.name.text !== 'bind') return;
        args = [...target.arguments.slice(1), ...args];
        target = expression(fn.expression);
        continue;
      }
      if (ts.isConditionalExpression(target)) {
        const a = expression(target.whenTrue)!;
        const b = expression(target.whenFalse)!;
        const member = (node: ts.Expression) =>
          (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
          !browserPermissions(node.expression);
        if (!member(a) || !member(b) || callName(a) !== callName(b)) return;
        const condition = expression(target.condition);
        const binding = condition && ts.isIdentifier(condition) && resolve(condition);
        if (binding && constant(binding)) seen.add(binding);
        return method(callName(a));
      }
      if (!ts.isIdentifier(target)) {
        if (
          target !== called &&
          (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) &&
          !browserPermissions(target.expression)
        )
          return method(callName(target));
        return;
      }
      const binding = resolve(target);
      if (!binding) {
        const name = callName(target);
        return (seen.size || target !== called) &&
          (name === 'useEditorState' ||
            name === 'useEditorEvent' ||
            (name && collections?.has(name)))
          ? method(name)
          : undefined;
      }
      const declaration = declarationOf(binding);
      if (seen.has(declaration)) return;
      seen.add(declaration);
      if (ts.isBindingElement(binding) && ts.isObjectBindingPattern(binding.parent)) {
        if (binding.dotDotDotToken || (!ts.isParameter(declaration) && !constant(declaration)))
          return;
        if (declaration.initializer && browserPermissions(declaration.initializer)) return;
        return method(key(binding.propertyName ?? binding.name));
      }
      if (!constant(declaration) || declaration !== binding) return;
      target = expression(declaration.initializer);
    }
  }
  // Keep the argument declarations with this particular call. A change to a
  // local query or event can leave every character at the call site unchanged.
  function argument(arg?: ts.Expression) {
    const declarations = new Set<ts.Node>();
    function read(value?: ts.Expression): ts.Expression | undefined {
      let node = expression(value);
      while (node && ts.isIdentifier(node)) {
        const source = resolve(node);
        if (!source || !constant(source) || declarations.has(source)) break;
        declarations.add(source);
        // The loop variable has no initializer. Its iterable controls which
        // events get registered. Its individual value remains dynamic.
        const loop = source.parent.parent;
        if (ts.isForOfStatement(loop)) {
          declarations.add(loop.expression);
          read(loop.expression);
          return;
        }
        node = expression(source.initializer);
      }
      return node;
    }
    const value = read(arg);
    return {
      event: literal(value),
      query() {
        const label = queryType(value, read);
        if (value && ts.isObjectLiteralExpression(value)) {
          for (const prop of value.properties) {
            if (ts.isShorthandPropertyAssignment(prop)) read(prop.name);
            if (ts.isPropertyAssignment(prop)) read(prop.initializer);
            if (ts.isSpreadAssignment(prop)) read(prop.expression);
          }
        }
        return label;
      },
      source: () => [...declarations].map((node) => node.getText(file)).join(':'),
    };
  }
  // An inactive selector can become active on the next render. Include
  // both branches and follow named wrappers without looping on aliases.
  function callbackNodes(
    arg: ts.Expression | undefined,
    visit: (name: string, node: ts.Node) => void
  ) {
    const seen = new Set<ts.Node>();
    const pending: [ts.Expression | undefined, string?][] = [[arg]];
    while (pending.length) {
      const [next, registered] = pending.pop()!;
      const node = expression(next);
      if (!node) continue;
      if (ts.isConditionalExpression(node)) {
        const condition = expression(node.condition);
        const binding = condition && ts.isIdentifier(condition) && resolve(condition);
        if (condition && binding && constant(binding))
          visit(registered ?? condition.getText(file), binding);
        pending.push([node.whenFalse, registered], [node.whenTrue, registered]);
      }
      if (ts.isCallExpression(node) && callName(expression(node.expression)!) === 'useCallback')
        pending.push([node.arguments[0], registered]);
      if (!ts.isIdentifier(node)) continue;
      const source = resolve(node);
      if (!source || seen.has(source)) continue;
      seen.add(source);
      const name = registered ?? node.text;
      visit(name, declarationOf(source));
      if (ts.isVariableDeclaration(source)) pending.push([source.initializer, name]);
    }
  }
  const inputs = new Map<string, string[]>();
  const line = (offset: number) => file.getLineAndCharacterOfPosition(offset).line + 1;
  function input(name: string, node: ts.Node, sources = '') {
    inputs.set(name, [...(inputs.get(name) ?? []), node.getText(file) + sources]);
  }
  const calls: { node: ts.CallExpression; scope: string }[] = [];
  function visit(node: ts.Node, scope: string): void {
    if ((ts.isParameter(node) || ts.isBindingElement(node)) && ts.isIdentifier(node.name))
      define(node, node.name.text);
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
    if (ts.isCallExpression(node)) calls.push({ node, scope });
    ts.forEachChild(node, (child) => visit(child, scope));
  }
  visit(file, '');
  // Compare assigned reads in their enclosing function. A new variable
  // name changes the consumer identity, but the call can be identical.
  const callsInFunction = collections ? new Map<string, Site>() : null;
  function add(node: ts.CallExpression, site: Site) {
    if (callsInFunction) {
      let parent: ts.Node = node.parent;
      while (!ts.isSourceFile(parent) && !ts.isFunctionLike(parent)) parent = parent.parent;
      const key =
        parent.kind + ':' + parent.getStart(file) + ':' + site.kind + ':' + node.getText(file);
      const previous = callsInFunction.get(key);
      if (previous) previous.duplicate = site.duplicate = true;
      else callsInFunction.set(key, site);
    }
    consumers.push(site);
  }
  for (const { node, scope } of calls) {
    const fn = expression(node.expression)!;
    const alias = methodAlias(fn);
    const name = alias?.name ?? callName(fn) ?? '';
    const [arg, handler] = alias?.args.length ? [...alias.args, ...node.arguments] : node.arguments;
    if (!observes(name)) continue;
    const value = argument(arg);
    if (collections?.has(name)) {
      // The preview also flags requests for a collection. The runtime
      // inventory still requires evidence for public consumers only.
      const args = [...(alias?.args ?? []), ...node.arguments].map((item) => {
        const input = argument(item);
        input.query();
        return input.source();
      });
      let target: ts.Expression = node;
      while (
        ts.isParenthesizedExpression(target.parent) ||
        ts.isAsExpression(target.parent) ||
        ts.isNonNullExpression(target.parent) ||
        ts.isSatisfiesExpression(target.parent)
      )
        target = target.parent;
      const parent = target.parent;
      const use = ts.isSpreadElement(parent)
        ? 'spread'
        : ts.isPropertyAccessExpression(parent)
          ? parent.name.text
          : ts.isElementAccessExpression(parent)
            ? 'index'
            : ts.isCallExpression(parent) || ts.isNewExpression(parent)
              ? parent.expression.getText(file)
              : '';
      add(node, {
        kind: 'collection:' + name,
        line: line(fn.getStart(file)),
        end: line(fn.end),
        dynamic: false,
        source:
          scope +
          ':' +
          (alias?.source ?? '') +
          node.getText(file) +
          ':' +
          args.join(':') +
          ':' +
          use,
      });
      continue;
    }
    const event = value.event;
    if (
      registrations.has(name) &&
      (!event ||
        /^(pointer|lostpointercapture|mouse|click|dblclick|touch|wheel|scroll|key|composition|beforeinput|input|copy|cut|paste|drop|drag|contextmenu|selectionchange|selectstart|change$|focus|blur)/.test(
          event
        ))
    ) {
      input(
        'registration:' + (event ?? 'dynamic'),
        node,
        (alias?.source ?? '') + ':' + value.source()
      );
      // Follow local named callbacks even in a newly added input module.
      callbackNodes(handler, (id, source) => input('callback:' + id, source));
    }
    const member = ts.isPropertyAccessExpression(fn) || ts.isElementAccessExpression(fn);
    const query = name === 'query' && (!!alias || (member && !browserPermissions(fn.expression)));
    const selector = name === 'useEditorState';
    // Bare on(value) is a common OOXML flag reader. A subscription
    // supplies a callback or spreads an argument tuple.
    const subscription =
      (name === 'useEditorEvent' ||
        (name === 'on' && (member || handler || (arg && ts.isSpreadElement(arg))))) &&
      (!event || event === 'selectionChange');
    if (query || subscription || selector) {
      const label = query ? value.query() : selector ? name : event;
      let source = scope + ':' + (alias?.source ?? '') + node.getText(file);
      if (!selector) source += ':' + value.source();
      if (!query)
        callbackNodes(selector ? arg : handler, (_, callback) => {
          source += ':' + callback.getText(file);
        });
      add(node, {
        kind: (query ? 'query:' : selector ? 'selector:' : 'subscribe:') + (label ?? 'dynamic'),
        line: line(fn.getStart(file)),
        end: line(fn.end),
        dynamic: !label,
        source,
      });
    }
  }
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

export function changedSites(
  path: string,
  before: string,
  after: string,
  handlers: string[] = [],
  collections?: ReadonlySet<string>
) {
  const base = sites(path, before, handlers, collections);
  const head = sites(path, after, handlers, collections);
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
