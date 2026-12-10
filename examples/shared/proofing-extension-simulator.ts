// A stand-in for browser proofing extensions, for manual and automated tests.
//
// Proofing extensions do not use the browser's spellchecker. They read the text of the focused
// editable element from the DOM, draw their own underlines over it, and apply a fix through one
// of a few browser paths. This simulator does the same, with a small fixed word list, so a test
// can check each path without installing an extension:
//
// - `insert-text-command`: select the word, then `document.execCommand('insertText')`. Most
//   extensions use this path for contenteditable elements.
// - `replacement-input-event`: select the word, then dispatch a synthetic `beforeinput` with
//   `insertReplacementText`. If the page does not handle it, write the text node.
// - `synthetic-paste`: select the word, then dispatch a synthetic `paste` with the fix.
// - `text-node-write`: write the text node and dispatch `input` with no `inputType`. Harper
//   and simple extensions do this.
//
// The word list and the strategies are test data. Nothing here sends text anywhere.

export type ProofingApplyStrategy =
  'insert-text-command' | 'replacement-input-event' | 'synthetic-paste' | 'text-node-write';

export const PROOFING_APPLY_STRATEGIES: readonly ProofingApplyStrategy[] = [
  'insert-text-command',
  'replacement-input-event',
  'synthetic-paste',
  'text-node-write',
];

/** Misspellings the simulator finds, and their fixes. */
export const DEFAULT_CORRECTIONS: Readonly<Record<string, string>> = {
  teh: 'the',
  recieve: 'receive',
  definately: 'definitely',
  speling: 'spelling',
  anothr: 'another',
  misstake: 'mistake',
  seperate: 'separate',
  occured: 'occurred',
};

export interface ProofingIssue {
  readonly word: string;
  readonly fix: string;
  readonly range: Range;
}

export interface AppliedProofingFix {
  readonly word: string;
  readonly fix: string;
  readonly strategy: ProofingApplyStrategy;
  /** Whether the page called `preventDefault()` on the event that carried the fix. */
  readonly pageHandledEvent: boolean;
}

export interface ProofingExtensionSimulator {
  /** Read the editable text and find the misspellings in it, in document order. */
  scan(): ProofingIssue[];
  /**
   * Apply the fix of the first issue for `word` (any issue when absent). `immediate` applies it
   * in the same task as the selection change, before the page sees the selection.
   */
  apply(
    word?: string,
    options?: { readonly immediate?: boolean }
  ): Promise<AppliedProofingFix | null>;
  dispose(): void;
}

export interface ProofingExtensionSimulatorOptions {
  readonly strategy: ProofingApplyStrategy;
  readonly corrections?: Readonly<Record<string, string>>;
  /** Draw underlines that apply a fix on click, as extensions do. Default true. */
  readonly overlay?: boolean;
  readonly document?: Document;
}

const WORD = /\p{L}+/gu;
const INLINE_DISPLAYS = new Set(['inline', 'inline-block', 'contents']);

function editableRoot(doc: Document): HTMLElement | null {
  const active = doc.activeElement as HTMLElement | null;
  if (active?.isContentEditable) return active;
  return doc.querySelector<HTMLElement>('[contenteditable="true"]');
}

/** The nearest ancestor that is not inline: text in two blocks never joins into one word. */
function blockOf(node: Node, root: HTMLElement): Element {
  const view = root.ownerDocument.defaultView!;
  for (let element = node.parentElement; element && element !== root;) {
    if (!INLINE_DISPLAYS.has(view.getComputedStyle(element).display)) return element;
    element = element.parentElement;
  }
  return root;
}

function readIssues(root: HTMLElement, corrections: Readonly<Record<string, string>>) {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) =>
      node.parentElement?.closest('[contenteditable="false"], [aria-hidden="true"]')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  // One flat string per block, with each character's text node and offset.
  const issues: ProofingIssue[] = [];
  let text = '';
  let map: { node: Text; offset: number }[] = [];
  let block: Element | null = null;
  const flush = (): void => {
    for (const match of text.matchAll(WORD)) {
      const fix = corrections[match[0].toLowerCase()];
      if (!fix) continue;
      const start = map[match.index]!;
      const end = map[match.index + match[0].length - 1]!;
      const range = doc.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(end.node, end.offset + 1);
      issues.push({ word: match[0], fix, range });
    }
    text = '';
    map = [];
  };
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const nodeBlock = blockOf(node, root);
    if (nodeBlock !== block) {
      flush();
      block = nodeBlock;
    }
    for (let offset = 0; offset < node.data.length; offset++) map.push({ node, offset });
    text += node.data;
  }
  flush();
  return issues;
}

function select(range: Range): void {
  const selection = range.startContainer.ownerDocument!.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Let the page see the selection change before the fix arrives, as an extension's UI does. */
function settle(doc: Document): Promise<void> {
  return new Promise((resolve) =>
    doc.defaultView!.requestAnimationFrame(() => setTimeout(resolve, 0))
  );
}

// Writers on this path set the caret after the fix and dispatch an `input` with no
// `inputType`, as Harper does. The page must read the change back from the DOM.
function writeTextNodes(range: Range, fix: string): void {
  const doc = range.startContainer.ownerDocument!;
  const host = range.startContainer.parentElement?.closest('[contenteditable="true"]');
  range.deleteContents();
  const node = doc.createTextNode(fix);
  range.insertNode(node);
  const caret = doc.createRange();
  caret.setStartAfter(node);
  caret.collapse(true);
  select(caret);
  host?.dispatchEvent(new InputEvent('input', { bubbles: true }));
}

async function applyIssue(
  issue: ProofingIssue,
  strategy: ProofingApplyStrategy,
  immediate = false
): Promise<AppliedProofingFix> {
  const doc = issue.range.startContainer.ownerDocument!;
  const target = issue.range.startContainer.parentElement!;
  const result = (pageHandledEvent: boolean): AppliedProofingFix => ({
    word: issue.word,
    fix: issue.fix,
    strategy,
    pageHandledEvent,
  });
  if (strategy === 'text-node-write') {
    writeTextNodes(issue.range, issue.fix);
    return result(false);
  }
  select(issue.range);
  if (!immediate) await settle(doc);
  if (strategy === 'insert-text-command') {
    let prevented = false;
    const note = (event: Event) => (prevented = event.defaultPrevented);
    doc.addEventListener('beforeinput', note, { once: true });
    doc.execCommand('insertText', false, issue.fix);
    doc.removeEventListener('beforeinput', note);
    return result(prevented);
  }
  if (strategy === 'replacement-input-event') {
    const data = new DataTransfer();
    data.setData('text/plain', issue.fix);
    const event = new InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      inputType: 'insertReplacementText',
      data: issue.fix,
      dataTransfer: data,
    });
    const handled = !target.dispatchEvent(event);
    if (!handled) writeTextNodes(issue.range, issue.fix);
    return result(handled);
  }
  const data = new DataTransfer();
  data.setData('text/plain', issue.fix);
  const paste = new ClipboardEvent('paste', {
    bubbles: true,
    cancelable: true,
    clipboardData: data,
  });
  return result(!target.dispatchEvent(paste));
}

function drawOverlay(
  doc: Document,
  issues: readonly ProofingIssue[],
  onPick: (issue: ProofingIssue) => void
): HTMLElement {
  // A shadow root, as extensions use, so page styles do not reach the marks.
  const host = doc.createElement('div');
  host.dataset.proofingSimulator = '';
  host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647';
  const shadow = host.attachShadow({ mode: 'open' });
  for (const issue of issues) {
    for (const rect of issue.range.getClientRects()) {
      const mark = doc.createElement('div');
      mark.title = `${issue.word} → ${issue.fix}`;
      mark.style.cssText =
        `position:fixed;left:${rect.left}px;top:${rect.bottom - 3}px;width:${rect.width}px;` +
        'height:3px;background:#1c7c54;pointer-events:auto;cursor:pointer';
      // Keep the editor's focus and selection, as an extension's card does.
      mark.addEventListener('mousedown', (event) => event.preventDefault());
      mark.addEventListener('click', () => onPick(issue));
      shadow.append(mark);
    }
  }
  doc.body.append(host);
  return host;
}

export function installProofingExtensionSimulator(
  options: ProofingExtensionSimulatorOptions
): ProofingExtensionSimulator {
  const doc = options.document ?? document;
  const corrections = options.corrections ?? DEFAULT_CORRECTIONS;
  let overlay: HTMLElement | null = null;
  let frame = 0;
  const scan = (): ProofingIssue[] => {
    const root = editableRoot(doc);
    return root ? readIssues(root, corrections) : [];
  };
  const redraw = (): void => {
    frame = 0;
    overlay?.remove();
    overlay = drawOverlay(doc, scan(), (issue) => void applyIssue(issue, options.strategy));
  };
  // Extensions watch the editable element for changes and redraw.
  const isOverlay = (node: Node): boolean =>
    (node as HTMLElement).dataset?.proofingSimulator !== undefined;
  const observer = new MutationObserver((records) => {
    // The overlay's own insertion and removal is not a change to the text.
    const ownOnly = records.every(
      (record) =>
        record.type === 'childList' &&
        [...record.addedNodes, ...record.removedNodes].every(isOverlay)
    );
    if (!ownOnly && options.overlay !== false && frame === 0)
      frame = doc.defaultView!.requestAnimationFrame(redraw);
  });
  observer.observe(doc.body, { subtree: true, childList: true, characterData: true });
  if (options.overlay !== false) redraw();
  return {
    scan,
    async apply(word, applyOptions) {
      const issue = scan().find((candidate) => word === undefined || candidate.word === word);
      return issue ? applyIssue(issue, options.strategy, applyOptions?.immediate) : null;
    },
    dispose() {
      observer.disconnect();
      if (frame) doc.defaultView!.cancelAnimationFrame(frame);
      overlay?.remove();
    },
  };
}
