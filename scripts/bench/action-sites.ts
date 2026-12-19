import ts from 'typescript';

export interface Site {
  kind: string;
  line: number;
  end: number;
  dynamic: boolean;
  source: string;
}

function literal(node?: ts.Expression) {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined;
}

function queryType(arg?: ts.Expression) {
  if (!arg || !ts.isObjectLiteralExpression(arg)) return;
  for (const prop of [...arg.properties].reverse()) {
    if (ts.isSpreadAssignment(prop) || (prop.name && ts.isComputedPropertyName(prop.name))) return;
    if (
      ts.isPropertyAssignment(prop) &&
      (ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name)) &&
      prop.name.text === 'type'
    )
      return literal(prop.initializer);
  }
}

// Compare calls, not file names or query names. Moving a call to a different
// component, adding a second copy, or changing an inline handler needs evidence.
export function sites(path: string, text: string, handlers: string[] = []) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const consumers: Site[] = [];
  const callbacks = new Map<string, string>();
  const listeners = new Map<Site, string>();
  const inputs = new Map<string, string[]>();
  const line = (offset: number) => file.getLineAndCharacterOfPosition(offset).line + 1;
  function input(name: string, node: ts.Node) {
    inputs.set(name, [...(inputs.get(name) ?? []), node.getText(file)]);
  }
  function visit(node: ts.Node, scope: string) {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isVariableDeclaration(node) ||
      ts.isPropertyAssignment(node)
    ) {
      const name = node.name?.getText(file);
      if (name && (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)))
        callbacks.set(name, node.getText(file));
      if (name && handlers.includes(name)) input(name, node);
      if (name && !ts.isPropertyAssignment(node)) scope += '/' + name;
    }
    if (ts.isCallExpression(node)) {
      const fn = node.expression;
      const name = ts.isPropertyAccessExpression(fn)
        ? fn.name.text
        : ts.isIdentifier(fn)
          ? fn.text
          : '';
      const [arg, listener] = node.arguments;
      const event = literal(arg);
      if (
        ['addEventListener', 'onDocument', 'onWindow'].includes(name) &&
        event &&
        /^(pointer|mouse|touch|wheel|key|composition|beforeinput|copy|cut|paste|drop|drag|contextmenu|selectionchange)/.test(
          event
        )
      ) {
        input('registration:' + event, node);
        // Follow local named callbacks even in a newly added input module.
        if (listener && ts.isIdentifier(listener)) registered.add(listener.text);
      }
      const query = name === 'query' && ts.isPropertyAccessExpression(fn);
      const subscription =
        (name === 'on' || name === 'useEditorEvent') && (!event || event === 'selectionChange');
      if (query || subscription) {
        const label = query ? queryType(arg) : event;
        consumers.push({
          kind: (query ? 'query:' : 'subscribe:') + (label ?? 'dynamic'),
          line: line(fn.getStart(file)),
          end: line(fn.end),
          dynamic: !label,
          source: scope + ':' + node.getText(file),
        });
        if (subscription && listener && ts.isIdentifier(listener))
          listeners.set(consumers.at(-1)!, listener.text);
      }
    }
    ts.forEachChild(node, (child) => visit(child, scope));
  }
  const registered = new Set<string>();
  visit(file, '');
  for (const name of registered) {
    const source = callbacks.get(name);
    if (source) inputs.set('callback:' + name, [source]);
  }
  for (const [site, name] of listeners) site.source += callbacks.get(name) ?? '';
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
