// Bun loads these rules through jsPlugins in .oxlintrc.json.
//
// One rule per concern also removes a trap the ESLint config had to work around. There, every
// block that set `no-restricted-syntax` REPLACED the earlier value, so a block that added one
// selector had to restate the security-sink selectors or drop them for its files. Here a block
// turns on the rules it needs without touching the others. Override order still matters for the
// test exemption: `.oxlintrc.json` turns the sink rules off for tests, and the adapter blocks
// after it turn them back on for their own tests. A new adapter block must do the same.
//
// `scripts/__tests__/oxlint-rules.test.ts`
// lints a fixture of every banned shape, so a version that stops running these rules fails CI.
import { dirname, resolve } from 'node:path';

/** Report every node a selector matches. */
function selectorRule(selectors) {
  return {
    create(context) {
      const visitors = {};
      for (const { selector, message } of selectors) {
        visitors[selector] = (node) => context.report({ node, message });
      }
      return visitors;
    },
  };
}

// Security sinks (AGENTS.md, "No HTML from strings"): every value from a DOCX, pasted HTML or
// embedded part is attacker-controlled, so file-derived strings must never reach an HTML parser.
const NO_HTML_SINK_MSG =
  'No HTML from strings: file-derived values must not reach an HTML parser. ' +
  'Use createElement(NS) + setAttribute/textContent. See AGENTS.md "Security".';

// `@keyframes` names are document-global. The shipped stylesheet's namespace guard
// (scripts/core-css-assertions.mjs) cannot see CSS a component injects from a <style>
// element, which is how an unprefixed `@keyframes slideIn` shipped and collided with host
// apps (#485). Any `@keyframes <name>` in a string or template literal needs the prefix.
const NO_GLOBAL_KEYFRAMES_MSG =
  '@keyframes names are document-global. Give the name a docx-/hf- prefix, or move the ' +
  'keyframes — under a docx-/hf- prefixed name, since inline animation references are ' +
  'not rewritten by the build — into packages/core/src/styles/editor.css where the ' +
  'namespace guard (scripts/core-css-assertions.mjs) covers it.';

// A file-controlled collection spread into varargs (`push(...arr)`) grows the argument stack
// with the document and throws on attacker-sized input. `push`/`splice`/`Math.*` call shapes
// are grandfathered as human judgment (72 audited sites, all bounded).
const VARARGS_CALL_MSG =
  'Spreading an array into a call grows the argument stack with the document ' +
  'and throws on attacker-sized input. Iterate, or pass the array itself. ' +
  'push/splice/Math.* sites are grandfathered — audit that the collection is ' +
  'bounded before adding one.';
const VARARGS_NEW_MSG =
  'Spreading an array into a constructor grows the argument stack with the ' +
  'document and throws on attacker-sized input. Pass the array itself ' +
  '(new Set(items), not new Set(...items)).';

// A node or event from another window (a pop-out, an iframe) is an instance of THAT window's
// constructors, so `instanceof HTMLElement` or `instanceof KeyboardEvent` is false for it and
// the editor silently ignores it (#1312).
const DOM_CONSTRUCTOR =
  '/^(Node|Element|Text|Document|DocumentFragment|ShadowRoot|Window|Range|Selection|' +
  'EventTarget|DataTransfer|File|FileList|Blob|HTML\\w*Element|SVG\\w*Element|\\w*Event)$/';
const CROSS_REALM_INSTANCEOF_MSG =
  '`instanceof` a DOM constructor is false for a node or event from another window, and the ' +
  'editor can be mounted in a pop-out or an iframe. Use the guards in ' +
  'core/editor/host-realm.ts (isElementNode, isHTMLElementNode, isKeyboardEvent, ...) or test ' +
  'nodeType / localName.';

// Layout branches on the compatibility mode only through named rules
// (packages/core/src/layout/compatibility/compatibility-rules.ts), so one registry says which
// behavior depends on which mode. A raw comparison such as `compatibilityMode >= 15` or
// `[11, 12, 14].includes(compatibilityMode)` bypasses it and is how quirky predicates spread.
const RAW_COMPATIBILITY_MODE_MSG =
  'Do not compare compatibilityMode (or a `mode` alias of it) with numbers. Register a named rule in ' +
  'packages/core/src/layout/compatibility/compatibility-rules.ts and call ' +
  "hasCompatibilityRule(compatibilityMode, 'ruleName'). See docs/architecture/compatibility-modes.md.";

// A destructured alias is usually a local `mode` (`const { compatibilityMode: mode } = table`),
// so that variable name counts too. A `mode` property (`stat.mode`) does not.
const MODE_NAME = '/^(compatibilityMode|mode)$/';

/** Selectors for an expression that reads the mode, directly or as `mode ?? n`. */
function compatibilityModeOperands(side) {
  return [
    `[${side}.name=${MODE_NAME}]`,
    `[${side}.property.name='compatibilityMode']`,
    `[${side}.type='LogicalExpression'][${side}.left.name=${MODE_NAME}]`,
    `[${side}.type='LogicalExpression'][${side}.left.property.name='compatibilityMode']`,
  ];
}

const NUMERIC_COMPARISON = 'BinaryExpression[operator=/^([<>]=?|[!=]==?)$/]';
const NUMERIC_LIST_INCLUDES =
  "CallExpression[callee.property.name='includes'][callee.object.type='ArrayExpression']" +
  "[callee.object.elements.0.type='Literal'][callee.object.elements.0.raw=/^[0-9]/]";
const RAW_COMPATIBILITY_MODE_SELECTORS = [
  ...compatibilityModeOperands('left').map(
    (operand) => `${NUMERIC_COMPARISON}${operand}[right.type='Literal'][right.raw=/^[0-9]/]`
  ),
  ...compatibilityModeOperands('right').map(
    (operand) => `${NUMERIC_COMPARISON}${operand}[left.type='Literal'][left.raw=/^[0-9]/]`
  ),
  // Any list may hold the mode itself; a list of numbers may hold it under the `mode` alias.
  "CallExpression[callee.property.name='includes'][arguments.0.name='compatibilityMode']",
  "CallExpression[callee.property.name='includes'][arguments.0.property.name='compatibilityMode']",
  `${NUMERIC_LIST_INCLUDES}[arguments.0.name='mode']`,
  "SwitchStatement[discriminant.name='compatibilityMode']",
  "SwitchStatement[discriminant.property.name='compatibilityMode']",
];

function memberName(node) {
  if (node.type !== 'MemberExpression') return;
  return node.computed ? node.property.value : node.property.name;
}

// Flag a direct list request even if the new subscriber is absent from the action
// tests. This is a review prompt. Only a measured limit can reject the extra work.
const listQueries = new Set([
  'bookmarks',
  'comments',
  'contentControls',
  'embeddedObjects',
  'findText',
  'paragraphs',
  'revisions',
  'trackedChanges',
]);

function selectionListener(ref) {
  const call = ref.parent;
  if (call.type !== 'CallExpression') return false;
  // Both adapters subscribe their selectors to selectionChange. Their second
  // argument compares results and does not request the initial value.
  if (call.callee.name === 'useEditorState') return call.arguments[0] === ref;
  return (
    call.arguments[1] === ref &&
    call.arguments[0]?.value === 'selectionChange' &&
    (memberName(call.callee) === 'on' || call.callee.name === 'useEditorEvent')
  );
}

const reviewSelectionRead = {
  create(context) {
    function stableCallback(fn) {
      // A selector can use `useCallback` to keep its identity across renders.
      const wrapper = fn.parent;
      return (
        wrapper.type === 'CallExpression' &&
        wrapper.arguments[0] === fn &&
        (wrapper.callee.name === 'useCallback' ||
          (wrapper.callee.object?.name === 'React' && memberName(wrapper.callee) === 'useCallback'))
      );
    }
    function subscribed(fn, followHelper = true, followWrapper = true) {
      if (stableCallback(fn)) fn = fn.parent;
      if (selectionListener(fn)) return true;
      // Follow one local callback binding, including a hoisted declaration.
      const decl = fn.type === 'FunctionDeclaration' ? fn : fn.parent;
      if (decl !== fn && (decl.type !== 'VariableDeclarator' || decl.parent.kind !== 'const'))
        return false;
      if (decl.id?.type !== 'Identifier') return false;
      const binding = context.sourceCode
        .getDeclaredVariables(decl)
        .find((variable) => variable.identifiers.includes(decl.id));
      return binding?.references.some(({ identifier }) => {
        if (selectionListener(identifier)) return true;
        // A named function can supply a stored or inline useCallback.
        if (followWrapper && stableCallback(identifier))
          return subscribed(identifier, followHelper, false);
        // A direct helper call belongs to the enclosing function. Stop at
        // nested callbacks and after one hop, even for recursive functions.
        const call = identifier.parent;
        if (!followHelper || call.type !== 'CallExpression' || call.callee !== identifier)
          return false;
        const parent = enclosingFunction(call);
        return parent && subscribed(parent, false);
      });
    }

    function enclosingFunction(node) {
      return context.sourceCode
        .getAncestors(node)
        .findLast((ancestor) =>
          ['ArrowFunctionExpression', 'FunctionExpression', 'FunctionDeclaration'].includes(
            ancestor.type
          )
        );
    }

    // Only whole-document reads. Point reads and lists of host configuration
    // (available fonts or custom node definitions) have different costs.
    const methods =
      '/^(query|paragraphIds|paragraphIdsIn|storyParts|list|findMatches|getParagraphs|getComments|getDocumentFonts|getOutline|getPageGeometry|getReviewItems|getTrackedChanges)$/';
    return {
      [`CallExpression:matches([callee.property.name=${methods}], [callee.property.value=${methods}])`](
        node
      ) {
        let read = memberName(node.callee);
        if (!read) return;
        if (read === 'query') {
          const type = node.arguments[0]?.properties?.find(
            (p) => (!p.computed && p.key?.name === 'type') || p.key?.value === 'type'
          );
          read = type?.value?.value;
          if (!listQueries.has(read)) return;
        } else if (read === 'list') {
          if (memberName(node.callee.object) !== 'bookmarkEditing') return;
          read = 'bookmarks';
        }
        // A nested callback can run later, outside the selection handler.
        const fn = enclosingFunction(node);
        if (fn && subscribed(fn))
          context.report({
            node: node.callee.property,
            message: `Selection changes can request the ${read} list. Check whether the view needs it. Cover the active and inactive view in bun run check:reads.`,
          });
      },
    };
  },
};

// Only documentOrder builds an index unconditionally. Other story orders and slices can
// be small or mutable. Follow the actual import binding and one const, never a name match.
const preferDocumentOrderIndex = {
  create(context) {
    // Type assertions preserve the binding and the array identity.
    function throughTypes(value) {
      while (
        value.parent.type === 'TSNonNullExpression' ||
        value.parent.type === 'TSAsExpression' ||
        value.parent.type === 'TSTypeAssertion' ||
        value.parent.type === 'TSSatisfiesExpression'
      )
        value = value.parent;
      return value;
    }

    function check(value) {
      const member = value.parent;
      const method = memberName(member);
      if (member.object !== value || (method !== 'indexOf' && method !== 'includes')) return;
      const methodRef = throughTypes(member);
      const call = methodRef.parent;
      if (call.type !== 'CallExpression' || call.callee !== methodRef) return;
      // An explicit start offset changes the question.
      if (call.arguments.length !== 1 || call.arguments[0].type === 'SpreadElement') return;
      const lookup =
        method === 'indexOf' ? 'paragraphIndexIn(order, id)' : 'indexPositions(order).has(id)';
      context.report({
        node: member.property,
        message: `This scans documentOrder. Reuse its existing index with ${lookup} from layout/document-order.ts.`,
      });
    }

    function inspectImport(node) {
      const namespace = node.type === 'ImportNamespaceSpecifier';
      if (!namespace && (node.imported.name ?? node.imported.value) !== 'documentOrder') return;
      const source = node.parent.source.value;
      if (source !== '@docx-editor.dev/core/layout') {
        if (!source.startsWith('.')) return;
        const path = resolve(dirname(context.filename), source).replaceAll('\\', '/');
        if (
          !/\/core\/src\/layout(?:\/(document-order|semantic-interaction|index)(?:\.[jt]s)?)?$/.test(
            path
          )
        )
          return;
      }
      const [binding] = context.sourceCode.getDeclaredVariables(node);
      for (const { identifier } of binding.references) {
        const ref = throughTypes(identifier);
        if (namespace && (ref.parent.object !== ref || memberName(ref.parent) !== 'documentOrder'))
          continue;
        const fn = namespace ? throughTypes(ref.parent) : ref;
        const call = fn.parent;
        if (call.type !== 'CallExpression' || call.callee !== fn) continue;
        const result = throughTypes(call);
        check(result);
        const decl = result.parent;
        if (
          decl.type !== 'VariableDeclarator' ||
          decl.parent.kind !== 'const' ||
          decl.id.type !== 'Identifier'
        )
          continue;
        const [order] = context.sourceCode.getDeclaredVariables(decl);
        for (const use of order.references) if (use.isRead()) check(throughTypes(use.identifier));
      }
    }

    return { ImportSpecifier: inspectImport, ImportNamespaceSpecifier: inspectImport };
  },
};

// Turbopack, the default Next.js bundler, treats a loop's update as unreachable when the body
// always ends in `return`, although a `continue` still reaches it. It does not rewrite an
// imported name there, so the published loop throws a ReferenceError in the host app (#3244).
// The condition of a `do ... while` loop has the same defect.
const RETURNING_LOOP_IMPORT_MSG =
  'Turbopack leaves this import undefined, because the loop body always ends in `return`. ' +
  'Put the `return` in an `if` block instead of after a `continue` guard.';

/** Whether a statement always returns. A final `throw` or `break` does not cause the defect. */
function alwaysReturns(node) {
  switch (node?.type) {
    case 'ReturnStatement':
      return true;
    case 'BlockStatement':
      return node.body.some(alwaysReturns);
    case 'IfStatement':
      return alwaysReturns(node.consequent) && alwaysReturns(node.alternate);
    case 'TryStatement':
      return alwaysReturns(node.finalizer);
    default:
      return false;
  }
}

const noImportAfterReturningLoop = {
  create(context) {
    function inspectImport(node) {
      const [binding] = context.sourceCode.getDeclaredVariables(node);
      for (const { identifier, isTypeReference } of binding.references) {
        // The build erases types, such as `up(node) as Node`.
        if (isTypeReference) continue;
        // A callback inside the update has the same defect, so do not stop at functions.
        for (let child = identifier; child.parent; child = child.parent) {
          const loop = child.parent;
          const reached =
            (loop.type === 'ForStatement' && loop.update === child) ||
            (loop.type === 'DoWhileStatement' && loop.test === child);
          if (reached && alwaysReturns(loop.body))
            context.report({ node: identifier, message: RETURNING_LOOP_IMPORT_MSG });
        }
      }
    }
    return {
      ImportSpecifier: inspectImport,
      ImportDefaultSpecifier: inspectImport,
      ImportNamespaceSpecifier: inspectImport,
    };
  },
};

// Vue chrome passes children to its own components as FUNCTION slots. A JSX child list on a
// component tag reaches Vue as a non-function default slot: Vue normalizes it once and hands
// the same vnodes to every later render. When the component mounts those children again, and a
// server-rendered host has switched Vue to its hydration renderer, the reused vnodes hydrate
// against the wrong DOM (packages/vue/test/hydration-renderer-slots.test.ts).
const VUE_ARRAY_SLOT_MSG =
  'Pass component children as a function slot: <X>{{ default: () => children }}</X>. ' +
  'A JSX child list is a non-function slot, whose reused vnodes break under the hydration ' +
  'renderer. See packages/vue/test/hydration-renderer-slots.test.ts.';

/** Vue built-ins that take raw children, not slots. */
const VUE_RAW_CHILDREN = new Set(['Teleport', 'KeepAlive', 'Suspense', 'Fragment']);

function isComponentTag(name) {
  if (name.type === 'JSXIdentifier')
    return /^[A-Z]/.test(name.name) && !VUE_RAW_CHILDREN.has(name.name);
  return name.type === 'JSXMemberExpression';
}

function isWhitespaceText(child) {
  return child.type === 'JSXText' && child.value.trim() === '';
}

const vueFunctionSlots = {
  create(context) {
    return {
      JSXElement(node) {
        if (!isComponentTag(node.openingElement.name)) return;
        const children = node.children.filter((child) => !isWhitespaceText(child));
        if (children.length === 0) return;
        const only = children.length === 1 ? children[0] : null;
        if (only?.type === 'JSXExpressionContainer' && only.expression.type === 'ObjectExpression')
          return;
        context.report({ node: node.openingElement, message: VUE_ARRAY_SLOT_MSG });
      },
    };
  },
};

export default {
  meta: { name: 'docx' },
  rules: {
    'no-html-sinks': selectorRule([
      {
        selector: "AssignmentExpression[left.property.name='innerHTML']",
        message: NO_HTML_SINK_MSG,
      },
      {
        selector: "AssignmentExpression[left.property.name='outerHTML']",
        message: NO_HTML_SINK_MSG,
      },
      {
        selector: "CallExpression[callee.property.name='insertAdjacentHTML']",
        message: NO_HTML_SINK_MSG,
      },
      {
        selector: "CallExpression[callee.object.name='document'][callee.property.name='write']",
        message: NO_HTML_SINK_MSG,
      },
      // `someWindow.document.write(...)` — the popup variant.
      {
        selector:
          "CallExpression[callee.object.property.name='document'][callee.property.name='write']",
        message: NO_HTML_SINK_MSG,
      },
    ]),

    'no-global-keyframes': selectorRule([
      {
        selector: 'TemplateElement[value.raw=/@(-\\w+-)?keyframes\\s+(?!docx-|hf-)/]',
        message: NO_GLOBAL_KEYFRAMES_MSG,
      },
      {
        selector: 'Literal[value=/@(-\\w+-)?keyframes\\s+(?!docx-|hf-)/]',
        message: NO_GLOBAL_KEYFRAMES_MSG,
      },
    ]),

    'no-varargs-spread': selectorRule([
      {
        selector:
          "CallExpression:not([callee.object.name='Math'])" +
          ":not([callee.property.name='push'])" +
          ":not([callee.property.name='splice'])" +
          ' > SpreadElement',
        message: VARARGS_CALL_MSG,
      },
      // `new Foo(...arr)` is not a CallExpression, so it needs its own selector.
      { selector: 'NewExpression > SpreadElement', message: VARARGS_NEW_MSG },
    ]),

    'vue-function-slots': vueFunctionSlots,

    'no-import-after-returning-loop': noImportAfterReturningLoop,

    'prefer-document-order-index': preferDocumentOrderIndex,

    'review-selection-read': reviewSelectionRead,

    'no-cross-realm-instanceof': selectorRule([
      {
        selector: `BinaryExpression[operator='instanceof'] > Identifier.right[name=${DOM_CONSTRUCTOR}]`,
        message: CROSS_REALM_INSTANCEOF_MSG,
      },
      {
        // `x instanceof view.Element` is the same trap: the node may belong to yet another window.
        selector:
          "BinaryExpression[operator='instanceof'] > MemberExpression.right" +
          `[property.name=${DOM_CONSTRUCTOR}]`,
        message: CROSS_REALM_INSTANCEOF_MSG,
      },
    ]),

    'no-raw-compatibility-mode': selectorRule(
      RAW_COMPATIBILITY_MODE_SELECTORS.map((selector) => ({
        selector,
        message: RAW_COMPATIBILITY_MODE_MSG,
      }))
    ),
  },
};
