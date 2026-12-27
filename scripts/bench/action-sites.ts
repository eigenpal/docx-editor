import ts from 'typescript';
import { expression, returnedCallbacks } from './action-handler-members.ts';

export interface ListenerSite {
  line: number;
  event: string;
  /** A unique, local callback. A registration alone never proves that it ran. */
  callback?: string;
  source: string;
}

export interface Site {
  kind: string;
  line: number;
  end: number;
  dynamic: boolean;
  source: string;
  duplicate?: boolean;
}

function literal(arg?: ts.Expression) {
  const node = expression(arg);
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

/** The code of one file, without the comments between its top-level statements. */
export interface TopLevelCode {
  text: string;
  /** Statements by the function or variable that they declare. Imports and types are not included. */
  declared: Map<string, string>;
  /** Names in value export lists, with or without a source file. `*` is a whole other file. */
  exported: Set<string>;
  /** A syntax error can hide a declaration. */
  damaged: boolean;
}

function topLevelCode(file: ts.SourceFile): TopLevelCode {
  const declared = new Map<string, string>();
  const exported = new Set<string>();
  const texts = file.statements.map((statement) => {
    const text = statement.getText(file);
    const names: (ts.Node | undefined)[] = ts.isVariableStatement(statement)
      ? statement.declarationList.declarations.map((item) => item.name)
      : ts.isFunctionDeclaration(statement) && statement.body
        ? [statement.name]
        : [];
    for (const name of names)
      if (name && ts.isIdentifier(name))
        declared.set(name.text, (declared.get(name.text) ?? '') + text);
    if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      const list = statement.exportClause;
      if (!list) exported.add('*');
      else if (ts.isNamedExports(list))
        for (const item of list.elements) if (!item.isTypeOnly) exported.add(item.name.text);
    }
    return text;
  });
  // The parser records syntax errors, but its public types omit them.
  const { parseDiagnostics } = file as { parseDiagnostics?: readonly unknown[] };
  return { text: texts.join('\n'), declared, exported, damaged: !!parseDiagnostics?.length };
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

// The property names from a declaration down to a nested binding element.
function bindingKeys(binding: ts.BindingElement) {
  const keys: string[] = [];
  for (let node: ts.Node = binding; ts.isBindingElement(node); node = node.parent.parent) {
    const name = key(node.propertyName ?? node.name);
    if (!ts.isObjectBindingPattern(node.parent) || node.dotDotDotToken || name === undefined)
      return;
    keys.unshift(name);
  }
  return keys;
}

// Compare calls, not file names or query names. Moving a call to a different
// component, adding a second copy, or changing an inline handler needs evidence.
export function sites(
  path: string,
  text: string,
  handlers: string[] = [],
  collections?: ReadonlySet<string>,
  withCode = false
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
  // A 'let' alias that the file never assigns again holds one value, as a
  // 'const' does. Any write, including a destructuring target, keeps it open.
  const writes: ts.Identifier[] = [];
  let reassigned: Set<ts.Node> | undefined;
  function hasWrite(binding: ts.Node) {
    reassigned ??= new Set(writes.map(resolve).filter((item) => !!item));
    return reassigned.has(binding);
  }
  function fixed(node: ts.Node, binding: ts.Node = node): node is ts.VariableDeclaration {
    if (constant(node)) return true;
    if (
      !ts.isVariableDeclaration(node) ||
      !ts.isVariableDeclarationList(node.parent) ||
      !(node.parent.flags & ts.NodeFlags.Let)
    )
      return false;
    return !hasWrite(binding);
  }
  function target(node: ts.Expression | undefined): void {
    node = expression(node);
    if (!node) return;
    if (ts.isIdentifier(node)) writes.push(node);
    else if (ts.isArrayLiteralExpression(node)) node.elements.forEach(target);
    else if (ts.isSpreadElement(node)) target(node.expression);
    else if (ts.isBinaryExpression(node)) target(node.left);
    else if (ts.isObjectLiteralExpression(node))
      for (const prop of node.properties) {
        if (ts.isShorthandPropertyAssignment(prop)) writes.push(prop.name);
        else if (ts.isPropertyAssignment(prop)) target(prop.initializer);
        else if (ts.isSpreadAssignment(prop)) target(prop.expression);
      }
  }
  // The receiver as property names from its root, through fixed local
  // aliases and destructured bindings. An unknown root keeps its own name.
  function receiverPath(value: ts.Expression | undefined, seen = new Set<ts.Node>()): string[] {
    const node = expression(value);
    if (node && (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))) {
      const name = ts.isPropertyAccessExpression(node)
        ? node.name.text
        : literal(node.argumentExpression);
      return [...receiverPath(node.expression, seen), name ?? '?'];
    }
    if (node && ts.isCallExpression(node)) {
      const fn = expression(node.expression)!;
      return ts.isPropertyAccessExpression(fn) && fn.name.text === 'bind'
        ? receiverPath(fn.expression, seen)
        : ['?'];
    }
    if (!node || !ts.isIdentifier(node)) return ['?'];
    const binding = resolve(node);
    if (!binding) return [node.text];
    if (seen.has(binding)) return ['?'];
    seen.add(binding);
    if (fixed(binding))
      return binding.initializer ? receiverPath(binding.initializer, seen) : ['?'];
    const declaration = declarationOf(binding);
    const keys = ts.isBindingElement(binding) && bindingKeys(binding);
    if (keys && fixed(declaration, binding) && declaration.initializer)
      return [...receiverPath(declaration.initializer, seen), ...keys];
    // A parameter or a reassigned binding can shadow a global, such as navigator.
    // Keep distinct bindings apart when looking for repeated calls in one function.
    return ['@' + binding.getStart(file) + ':' + node.text];
  }
  // The browser Permissions API has its own query(). Do not suppress
  // queries on arbitrary receivers, including an editor passed as a parameter.
  function permissions(path: string[]) {
    return path.at(-1) === 'permissions' && path.at(-2) === 'navigator';
  }
  function browserPermissions(receiver: ts.Expression) {
    return permissions(receiverPath(receiver));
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
    let bound: ts.CallExpression | undefined;
    let target: ts.Expression | undefined = called;
    const seen = new Set<ts.Node>();
    const method = (name?: string) => {
      if (!name || !observes(name)) return;
      return { name, args, bound, source: [...seen].map((node) => node.getText(file)).join(':') };
    };
    while (target) {
      if (ts.isCallExpression(target)) {
        const fn = expression(target.expression)!;
        if (!ts.isPropertyAccessExpression(fn) || fn.name.text !== 'bind') return;
        // The innermost bind fixes the receiver, even across a later call or apply.
        bound = target;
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
        if (binding && fixed(binding)) seen.add(binding);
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
        if (
          binding.dotDotDotToken ||
          (!ts.isParameter(declaration) && !fixed(declaration, binding))
        )
          return;
        // Nested patterns can destructure query from navigator.permissions.
        const keys = bindingKeys(binding);
        if (
          declaration.initializer &&
          keys &&
          permissions([...receiverPath(declaration.initializer), ...keys.slice(0, -1)])
        )
          return;
        return method(key(binding.propertyName ?? binding.name));
      }
      if (!fixed(declaration) || declaration !== binding) return;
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
        if (!source || !fixed(source) || declarations.has(source)) break;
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
        if (condition && binding && fixed(binding))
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
  const listeners: ListenerSite[] = [];
  const declarations = new Map<string, number>();
  // Do not attribute a property, a parameter, or a conditional choice to a
  // similarly named function. A fixed local alias can point at the real callback.
  function listenerCallback(handler?: ts.Expression): string | undefined {
    let current = expression(handler);
    const seen = new Set<ts.Node>();
    while (current && ts.isIdentifier(current)) {
      const binding = resolve(current);
      if (!binding || seen.has(binding)) return;
      seen.add(binding);
      const name = current.text;
      if (declarations.get(name) !== 1 || !/^[a-zA-Z_$][a-zA-Z0-9_$]{0,80}$/.test(name)) return;
      if (ts.isFunctionDeclaration(binding))
        return binding.body && !hasWrite(binding) ? name : undefined;
      if (!fixed(binding) || !ts.isIdentifier(binding.name)) return;
      current = expression(binding.initializer);
      if (
        current &&
        (ts.isArrowFunction(current) ||
          ts.isFunctionExpression(current) ||
          (ts.isCallExpression(current) && handlers.includes(name)))
      )
        return name;
    }
  }
  const inputs = new Map<string, string[]>();
  const line = (offset: number) => file.getLineAndCharacterOfPosition(offset).line + 1;
  function input(name: string, node: ts.Node, sources = '') {
    const text = node.getText(file) + sources;
    inputs.set(name, [...(inputs.get(name) ?? []), text]);
    return text;
  }
  // Inputs without text of their own. changedSites() compares the whole file for these.
  const unresolved = new Set<string>();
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
      if (
        name &&
        (ts.isFunctionDeclaration(node) ||
          ts.isVariableDeclaration(node) ||
          handlers.includes(name))
      )
        declarations.set(name, (declarations.get(name) ?? 0) + 1);
      if (name && handlers.includes(name)) {
        input(name, node);
        if (name.startsWith('create'))
          for (const member of returnedCallbacks(node).members) {
            const id = name + '.' + member.name;
            if (member.callback) input(id, member.callback);
            else {
              inputs.set(id, inputs.get(id) ?? []);
              unresolved.add(id);
            }
          }
      }
      if (name && !ts.isPropertyAssignment(node)) scope += '/' + name;
    }
    if (ts.isCallExpression(node)) calls.push({ node, scope });
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      target(node.left);
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)
    )
      target(node.operand);
    if (
      (ts.isForOfStatement(node) || ts.isForInStatement(node)) &&
      !ts.isVariableDeclarationList(node.initializer)
    )
      target(node.initializer);
    ts.forEachChild(node, (child) => visit(child, scope));
  }
  visit(file, '');
  // Compare assigned reads in their enclosing function. A new variable
  // name changes the consumer identity, but the call can be identical.
  const callsInFunction = collections ? new Map<string, Site>() : null;
  // A local alias, a bound argument, or optional chaining can repeat a read
  // under different text. Compare the resolved receiver and the arguments.
  function add(
    node: ts.CallExpression,
    site: Site,
    fn: ts.Expression,
    args: ts.Expression[],
    bound?: ts.CallExpression
  ) {
    if (callsInFunction) {
      let parent: ts.Node = node.parent;
      while (!ts.isSourceFile(parent) && !ts.isFunctionLike(parent)) parent = parent.parent;
      const receiver = bound ?? (expression(node.expression) !== fn ? node : undefined);
      const path = receiver
        ? [...receiverPath(receiver.arguments[0]), receiverPath(fn).at(-1) ?? '?']
        : receiverPath(fn);
      const callee = path.includes('?') ? node.getText(file) : path.join('.');
      const call = callee + '(' + args.map((arg) => arg.getText(file)).join(',') + ')';
      const key = parent.kind + ':' + parent.getStart(file) + ':' + site.kind + ':' + call;
      const previous = callsInFunction.get(key);
      if (previous) previous.duplicate = site.duplicate = true;
      else callsInFunction.set(key, site);
    }
    consumers.push(site);
  }
  for (const { node, scope } of calls) {
    let callee = expression(node.expression)!;
    let callArgs: readonly ts.Expression[] = node.arguments;
    // method.call(receiver, ...args) and method.apply(receiver, [args]) run
    // the method itself. An argument list that is not a literal is dynamic.
    if (
      ts.isPropertyAccessExpression(callee) &&
      (callee.name.text === 'call' || callee.name.text === 'apply')
    ) {
      const inner = expression(callee.expression)!;
      const innerName = methodAlias(inner)?.name ?? callName(inner);
      if (innerName && observes(innerName)) {
        const list = expression(node.arguments[1]);
        callArgs =
          callee.name.text === 'call'
            ? node.arguments.slice(1)
            : list && ts.isArrayLiteralExpression(list) && !list.elements.some(ts.isSpreadElement)
              ? list.elements
              : [];
        callee = inner;
      }
    }
    const fn = callee;
    const alias = methodAlias(fn);
    const name = alias?.name ?? callName(fn) ?? '';
    const allArgs = [...(alias?.args ?? []), ...callArgs];
    const [arg, handler] = allArgs;
    if (!observes(name)) continue;
    const value = argument(arg);
    if (collections?.has(name)) {
      // The preview also flags requests for a collection. The runtime
      // inventory still requires evidence for public consumers only.
      const args = allArgs.map((item) => {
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
      add(
        node,
        {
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
        },
        fn,
        allArgs,
        alias?.bound
      );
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
      const dependencies = (alias?.source ?? '') + ':' + value.source();
      // A later assignment or another declaration can make a binding ambiguous
      // without changing the registration text itself.
      const callback = listenerCallback(handler);
      const source = [
        scope,
        input(
          'registration:' + (event ?? 'dynamic'),
          node,
          JSON.stringify([dependencies, callback])
        ),
      ];
      // A local callback edit also changes its registration's test obligations.
      callbackNodes(handler, (id, declaration) => {
        source.push(input('callback:' + id, declaration));
      });
      listeners.push({
        line: line(fn.getStart(file)),
        event: event && /^[a-zA-Z][a-zA-Z0-9_]{0,80}$/.test(event) ? event : 'dynamic',
        callback,
        source: JSON.stringify(source),
      });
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
      add(
        node,
        {
          kind: (query ? 'query:' : selector ? 'selector:' : 'subscribe:') + (label ?? 'dynamic'),
          line: line(fn.getStart(file)),
          end: line(fn.end),
          dynamic: !label,
          source,
        },
        fn,
        allArgs,
        alias?.bound
      );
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
  const code = withCode ? topLevelCode(file) : undefined;
  return { consumers, inputs, unresolved, listeners, code };
}

// An inserted copy can precede the original. Check each occurrence
// against its own line evidence when the number of copies increases.
function addedSites<T extends { source: string }>(base: T[], head: T[]) {
  const delta = new Map<string, number>();
  for (const { source } of base) delta.set(source, (delta.get(source) ?? 0) - 1);
  for (const { source } of head) delta.set(source, (delta.get(source) ?? 0) + 1);
  return head.filter((site) => delta.get(site.source)! > 0);
}

export function changedSites(
  path: string,
  before: string,
  after: string,
  handlers: string[] = [],
  collections?: ReadonlySet<string>,
  withCode = false
) {
  const base = sites(path, before, handlers, collections, withCode);
  const head = sites(path, after, handlers, collections, withCode);
  const consumers = addedSites(base.consumers, head.consumers);
  const listeners = addedSites(base.listeners, head.listeners);
  // Any code in the file can supply an unresolved callback, so any edit can change it. Git output
  // can lack the last line break, which is not an edit.
  const uncertain = new Set([...base.unresolved, ...head.unresolved]);
  const edited = uncertain.size > 0 && before.trimEnd() !== after.trimEnd();
  const inputs = [...new Set([...base.inputs.keys(), ...head.inputs.keys()])].filter(
    (key) =>
      (edited && uncertain.has(key)) ||
      JSON.stringify(base.inputs.get(key)) !== JSON.stringify(head.inputs.get(key))
  );
  const unresolved = inputs.filter((key) => head.unresolved.has(key));
  const code = base.code && head.code && { before: base.code, after: head.code };
  return { consumers, inputs, unresolved, listeners, code };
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
