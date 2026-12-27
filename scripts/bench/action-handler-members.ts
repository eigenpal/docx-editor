// A registered factory can return several callbacks. Name each one, so that a check of one
// callback cannot stand in for another.
import ts from 'typescript';

export function expression(node?: ts.Expression) {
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

type Callback =
  ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration;

interface ReturnedMember {
  name: string;
  /** Set only when exactly one function supplies this member and no other member. */
  callback?: Callback;
}

function factoryBody(node: ts.Node): ts.ConciseBody | undefined {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return node.body;
  if (!ts.isVariableDeclaration(node) && !ts.isPropertyAssignment(node)) return undefined;
  const value = expression(node.initializer);
  return value && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
    ? value.body
    : undefined;
}

function propertyName(name: ts.PropertyName) {
  if (ts.isComputedPropertyName(name)) {
    const value = expression(name.expression);
    return value && ts.isStringLiteralLike(value) ? value.text : undefined;
  }
  return name.text;
}

/**
 * Find what a factory returns.
 *
 * `members` lists the parts of a returned object. A member that no single function supplies
 * stays in the list without a callback. It is a gap that no frame can close. A factory that
 * returns one function has no members.
 *
 * `functions` lists every function that a caller can receive, alone or in an object. A frame
 * in any of them shows that a callback of the factory ran.
 */
export function returnedCallbacks(node: ts.Node): {
  members: ReturnedMember[];
  functions: Callback[];
} {
  const body = factoryBody(node);
  if (!body) return { members: [], functions: [] };
  const returns: ts.Expression[] = ts.isBlock(body) ? [] : [body];
  // Every declaration by name. A second one anywhere in the factory makes the name ambiguous.
  const names = new Map<string, ts.Node[]>();
  // A function declaration can also be a target of an assignment.
  const assigned = new Set<string>();
  function assign(target: ts.Node) {
    if (ts.isPropertyAccessExpression(target) || ts.isElementAccessExpression(target)) return;
    if (ts.isIdentifier(target)) assigned.add(target.text);
    ts.forEachChild(target, assign);
  }
  function visit(child: ts.Node, nested: boolean) {
    if (
      (ts.isVariableDeclaration(child) ||
        ts.isParameter(child) ||
        ts.isBindingElement(child) ||
        ts.isFunctionDeclaration(child) ||
        ts.isClassDeclaration(child)) &&
      child.name &&
      ts.isIdentifier(child.name)
    )
      names.set(child.name.text, [...(names.get(child.name.text) ?? []), child]);
    if (
      ts.isBinaryExpression(child) &&
      child.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      child.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      assign(child.left);
    if (ts.isForInStatement(child) || ts.isForOfStatement(child)) assign(child.initializer);
    if (!nested && ts.isReturnStatement(child) && child.expression) returns.push(child.expression);
    ts.forEachChild(child, (next) => visit(next, nested || ts.isFunctionLike(child)));
  }
  visit(body, false);

  /** The one constant or function that this reference can mean. */
  function declared(reference: ts.Identifier) {
    const [declaration, another] = names.get(reference.text) ?? [];
    if (!declaration || another) return undefined;
    const visible = (scope: ts.Node) => scope.pos <= reference.pos && reference.end <= scope.end;
    if (ts.isFunctionDeclaration(declaration))
      return declaration.body && !assigned.has(reference.text) && visible(declaration.parent)
        ? declaration
        : undefined;
    if (!ts.isVariableDeclaration(declaration)) return undefined;
    const statement = declaration.parent.parent;
    if (!ts.isVariableStatement(statement) || !(declaration.parent.flags & ts.NodeFlags.Const))
      return undefined;
    return visible(statement.parent) ? expression(declaration.initializer) : undefined;
  }
  function callback(value: ts.Expression | undefined): Callback | undefined {
    const seen = new Set<ts.Node>();
    let current: ts.Node | undefined = expression(value);
    while (current && ts.isIdentifier(current) && !seen.has(current)) {
      seen.add(current);
      current = declared(current);
    }
    return current &&
      (ts.isArrowFunction(current) ||
        ts.isFunctionExpression(current) ||
        ts.isFunctionDeclaration(current))
      ? current
      : undefined;
  }

  const functions: Callback[] = [];
  const members: ReturnedMember[] = [];
  let unknown = 0;
  for (const item of returns) {
    const value = expression(item)!;
    const only = callback(value);
    if (only) {
      functions.push(only);
      continue;
    }
    if (!ts.isObjectLiteralExpression(value)) {
      if (value.kind !== ts.SyntaxKind.NullKeyword && value.getText() !== 'undefined')
        members.push({ name: '[unknown ' + ++unknown + ']' });
      continue;
    }
    for (const property of value.properties) {
      const name = property.name && propertyName(property.name);
      if (name === undefined) {
        members.push({ name: '[unknown ' + ++unknown + ']' });
        continue;
      }
      members.push({
        name,
        callback: ts.isMethodDeclaration(property)
          ? property
          : ts.isPropertyAssignment(property)
            ? callback(property.initializer)
            : ts.isShorthandPropertyAssignment(property)
              ? callback(property.name)
              : undefined,
      });
    }
  }
  for (const member of members) if (member.callback) functions.push(member.callback);
  // Two returns can supply one name, and two names can share one function. A frame cannot
  // tell those apart, so none of them keeps a callback.
  const ambiguous = members.filter((member) =>
    members.some(
      (other) =>
        other !== member &&
        (other.name === member.name || (!!member.callback && other.callback === member.callback))
    )
  );
  for (const member of ambiguous) member.callback = undefined;
  return {
    members: members.filter(
      (member, index) => members.findIndex(({ name }) => name === member.name) === index
    ),
    functions: [...new Set(functions)],
  };
}
