import { expect } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { fragmentFromHtml } from '../../packages/core/src/editor/clipboard-fragment-codec.ts';
import {
  readXml,
  textContent,
  type XmlNode,
} from '../../packages/core/src/store/package/xml-reader.ts';
import type { EditorCommand } from '../../packages/core/src/contracts/editor.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { VIEWING_WRITE_LOCK } from '../../packages/core/src/editor/write-lock.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import { monitorPages, pageFixture, TEXT, type PageBudget } from './action-gesture-pages.ts';

// The fixture is eight one-line w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) per
// page, each with one w:r (CT_R, §17.3.2.25) and the w:t (CT_Text, §17.3.3.31)
// "abcdefgh". The expected clipboard text, model text, and offsets come from
// this fixture and the pasted strings.
export const CLIPBOARD = 'handler:surface-input.ts:createClipboardHandlers';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NOTES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes';
const NOTES_PART = '/word/footnotes.xml';
const NOTES_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml';

/** The text of one paragraph in {@link noteFixture}. Each paragraph has its own text. */
export const lineText = (number: number) => `line ${number}.`;
/** The body of one note in {@link noteFixture}. Each note has its own text. */
const noteText = (number: number) => 'note ' + number;

/**
 * {@link pageFixture} with its own text in each paragraph, and with a w:footnoteReference
 * (CT_FtnEdnRef, ECMA-376 Part 1, 17.11.14) at the end of each of the last `noteCount`
 * paragraphs. The plain text spells the note number after the paragraph text.
 */
export const noteFixture = (noteCount: number) => (size: number) => {
  const files = unzipSync(pageFixture(size));
  const edit = (name: string, from: string, to: () => string) => {
    files[name] = strToU8(strFromU8(files[name]!).replaceAll(from, to));
  };
  let line = 0;
  edit('word/document.xml', TEXT + '</w:t></w:r>', () => {
    const note = ++line - (size - noteCount);
    const reference = note > 0 ? `<w:r><w:footnoteReference w:id="${note}"/></w:r>` : '';
    return lineText(line) + '</w:t></w:r>' + reference;
  });
  edit(
    '[Content_Types].xml',
    '</Types>',
    () => `<Override PartName="${NOTES_PART}" ContentType="${NOTES_TYPE}"/></Types>`
  );
  files['word/_rels/document.xml.rels'] = strToU8(
    `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${NOTES}" Target="footnotes.xml"/></Relationships>`
  );
  const notes = Array.from(
    { length: noteCount },
    (_, i) =>
      `<w:footnote w:id="${i + 1}"><w:p><w:r><w:t>${noteText(i + 1)}</w:t></w:r></w:p></w:footnote>`
  );
  files['word/footnotes.xml'] = strToU8(
    `<w:footnotes xmlns:w="${W}">${notes.join('')}</w:footnotes>`
  );
  return zipSync(files);
};

// The target is the last page. A short copy or cut reads at most four
// paragraph IDs. Unspecified counters have a zero limit, and the total for
// other pages is the per-page limit times their number. A copy and a refusal
// publish no layout. A cut and a paste publish one layout each. The monitor
// counts a published layout from its first cache lookup and an order from its
// cache insertion.
export function clipboardLimits(size: number) {
  // A copy finds both ends of the selection in the paragraph order
  // (editor/surface-selection-ops.ts). The paragraph lines are already known, and
  // a paragraph on one page needs no page for its field text.
  const copy = { displayIds: 3 };
  // A cut also repaints and publishes the layout after the delete.
  const cut = { targetReads: 15, perOtherPage: 5, displayIds: 4 };
  // A plain paste repaints and publishes, and searches no paragraph order.
  // A paste at a caret that the user placed first checks that caret for a
  // selected drawing on its own page. The caret that the previous edit left
  // (a cut, a typed character, a replaced range) needs no such check.
  const pasteAtPlacedCaret = { targetReads: 16, perOtherPage: 5 };
  const pasteAfterEdit = { targetReads: 15, perOtherPage: 5 };
  return {
    // A whole-document copy also reads the field text and finds the covered blocks.
    largeCopy: { targetReads: 2, perOtherPage: 2, displayIds: 4 * size + 2 },
    // The text of a paragraph with a note comes from its lines. The first 30 line lookups each
    // pass over the pages, and the later ones share one page index (layout/paragraph-lines.ts).
    // The search for merged paragraphs (layout/line-segments.ts) makes one more pass.
    noteCopy: { targetReads: 32, perOtherPage: 32, displayIds: 4 * size + 2 },
    // A copy that defers its HTML also passes over the pages once to find plain lines
    // (layout/field-copy-text.ts).
    largeNoteCopy: { targetReads: 33, perOtherPage: 33, displayIds: 4 * size + 2 },
    // The next copy already has those lines. Finding a note's number reads no page.
    repeatedNoteCopy: { displayIds: 4 * size + 2 },
    copy,
    // A collapsed copy reads the target page once and one paragraph ID.
    collapsedCopy: { targetReads: 1, displayIds: 1 },
    // A paste with no text and no HTML reads nothing.
    emptyPaste: {},
    cut,
    pasteAtPlacedCaret,
    pasteAfterEdit,
    // The rich paste scans the w14:paraId list (MS-DOCX §2.6.2.3) once, to mint unused IDs
    // (store/package/para-id.ts). The engine caches that list under the body root, so the
    // monitor counts it as modelIds.
    fragmentEvent: { ...pasteAtPlacedCaret, modelIds: size },
    fragmentCommand: { ...pasteAfterEdit, modelIds: size },
    copyCommand: { ...copy, displayIds: 4 },
    cutCommand: { ...cut, displayIds: 3 },
    // The paste command in the check runs after the cut command.
    pasteCommand: pasteAfterEdit,
    // Viewing mode refuses a cut before it reads anything.
    refusedCut: {},
    // A refused paste reads the target page and publishes the refusal.
    refusedPaste: { targetReads: 5, perOtherPage: 3, displayIds: 1 },
  } satisfies Record<string, PageBudget>;
}

// The undo steps that the `finally` block of the running check has not reached.
const unfinished = new Set<() => void>();

/** Run `undo` once, from the check's `finally` block or from closeUnfinished(). */
function undoOnce(undo: () => void) {
  const run = () => {
    if (unfinished.delete(run)) undo();
  };
  unfinished.add(run);
  return run;
}

/**
 * Close what a timed-out check left open. The test runner can start the next test before the
 * `finally` block of that check runs. Until then, its editor still handles each
 * selectionchange of the shared document, and a later check records that handler.
 * Try every step, newest first, and then report each failure.
 */
export function closeUnfinished() {
  const errors: unknown[] = [];
  for (const undo of [...unfinished].reverse()) {
    try {
      undo();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  // The test runner prints the message of an AggregateError, but not the errors in it.
  if (errors.length) throw new AggregateError(errors, 'Cleanup failed: ' + errors.join('; '));
}

/** The flavours of one clipboard write. */
export interface Flavours {
  readonly text: string;
  readonly html: string | null;
}

/**
 * Check both flavours of a copy or a cut: the plain text, and the HTML whose
 * visible text is the same and that carries the editor fragment for a paste.
 */
export function expectFlavours(label: string, flavours: Flavours, text: string) {
  expect(flavours.text, label + ': text/plain').toBe(text);
  const html = flavours.html ?? '';
  expect(html, label + ': text/html is missing').not.toBe('');
  // The generated HTML contains a div with one p per line and no void
  // elements. Read that subset as bounded XML, without creating DOM nodes.
  const parsed = readXml(html);
  const wrapper = parsed.ok && parsed.nodes.length === 1 ? parsed.nodes[0] : undefined;
  const paragraphs =
    wrapper?.type === 'element' && wrapper.name === 'div'
      ? wrapper.children.map((p) =>
          p.type === 'element' && p.name === 'p' ? textContent(p) : null
        )
      : null;
  expect(paragraphs, label + ': HTML paragraphs').toEqual(text.split('\n'));
  expect(fragmentFromHtml(html), label + ': editor fragment in text/html').not.toBeNull();
}

type XmlElement = Extract<XmlNode, { type: 'element' }>;
/** Every element with one of these names inside `node`, in document order. */
const elementsIn = (node: XmlNode, ...names: string[]): XmlElement[] =>
  node.type !== 'element'
    ? []
    : node.children.flatMap((child) => [
        ...(child.type === 'element' && names.includes(child.name) ? [child] : []),
        ...elementsIn(child, ...names),
      ]);
/** The children of the element `name`, which must be the only node in `nodes`. */
function childrenOfOnly(label: string, nodes: readonly XmlNode[], name: string) {
  const [node, ...others] = nodes;
  if (node?.type !== 'element' || node.name !== name || others.length)
    throw new Error(`${label}: expected one ${name} element and nothing beside it`);
  return node.children;
}
function childrenOfRoot(label: string, xml: string, name: string) {
  const parsed = readXml(xml);
  return childrenOfOnly(label, parsed.ok ? parsed.nodes : [], name);
}

/**
 * Check one copy of the whole {@link noteFixture}: the plain text, the visible HTML, and the
 * editor fragment. Each paragraph and each note has its own text, so one that is lost, moved,
 * repeated, or empty fails. So does another block beside them. The HTML check compares only text,
 * links, and note IDs. The fragment check also compares the element names in each body paragraph.
 * It doesn't compare formatting attributes, the elements in a note, or the styles.
 */
export function expectNoteFlavours(
  label: string,
  flavours: Flavours,
  size: number,
  noteCount: number
) {
  // Each paragraph with the number of its note, or 0 for a plain paragraph.
  const lines = Array.from({ length: size }, (_, i) => ({
    text: lineText(i + 1),
    note: Math.max(0, i + 1 - (size - noteCount)),
  }));
  const numbers = Array.from({ length: noteCount }, (_, i) => i + 1);
  expect(flavours.text, label + ': text/plain').toBe(
    lines.map(({ text, note }) => text + (note || '')).join('\n')
  );

  // The wrapper holds one p for each paragraph, then one div with one div for each note.
  const outline = (node: XmlNode) =>
    node.type === 'element'
      ? [node.name, textContent(node), ...elementsIn(node, 'a').map((a) => a.attributes.href)]
      : [node.value];
  const html = childrenOfRoot(label + ': text/html', flavours.html ?? '', 'div');
  expect(html.slice(0, -1).map(outline), label + ': HTML paragraphs').toEqual(
    lines.map(({ text, note }) => (note ? ['p', `${text}[${note}]`, '#_ftn' + note] : ['p', text]))
  );
  const notes = childrenOfOnly(label + ': HTML note list', html.slice(-1), 'div');
  expect(
    notes.map((note) => [...outline(note), note.type === 'element' && note.attributes.id]),
    label + ': HTML notes'
  ).toEqual(numbers.map((n) => ['div', noteText(n), 'ftn' + n]));

  // The fragment is a package. A paste finds the notes through the relationship of the document
  // part and the media type (ECMA-376 Part 1, 11.3.7 and Part 2, 7.2.3.4).
  const fragment = fragmentFromHtml(flavours.html!);
  if (!fragment) throw new Error(label + ': no editor fragment in text/html');
  const files = unzipSync(fragment.bytes);
  const part = (name: string, root: string) =>
    childrenOfRoot(label + ': ' + name, files[name] ? strFromU8(files[name]) : '', root);
  const attributes = (nodes: readonly XmlNode[], name: string, value: string) =>
    nodes.flatMap((node) =>
      node.type === 'element' && node.attributes[name] === value ? [node.attributes] : []
    );
  const links = attributes(part('word/_rels/document.xml.rels', 'Relationships'), 'Type', NOTES);
  expect(
    links.map((link) => link.Target),
    label + ': fragment relationship to the notes'
  ).toEqual(['footnotes.xml']);
  const types = attributes(part('[Content_Types].xml', 'Types'), 'PartName', NOTES_PART);
  expect(
    types.map((type) => type.ContentType),
    label + ': fragment media type of the notes'
  ).toEqual([NOTES_TYPE]);

  // Follow each reference (CT_FtnEdnRef, Part 1, 17.11.14) to the body of its w:footnote
  // (CT_FtnEdn, Part 1, 17.11.10), because the IDs themselves can change.
  const bodies = part('word/footnotes.xml', 'w:footnotes');
  const noteOf = (id: string | undefined) =>
    bodies
      .flatMap((note) =>
        note.type === 'element' && note.attributes['w:id'] === id ? [textContent(note)] : []
      )
      .join(' and ');
  const document = part('word/document.xml', 'w:document');
  const cited = childrenOfOnly(label + ': fragment body', document, 'w:body').map((node) => [
    ...outline(node),
    ...elementsIn(node, 'w:t', 'w:footnoteReference').map((piece) =>
      piece.name === 'w:t' ? textContent(piece) : noteOf(piece.attributes['w:id'])
    ),
  ]);
  expect(cited, label + ': fragment paragraphs and their notes').toEqual(
    lines.map(({ text, note }) => ['w:p', text, text, ...(note ? [noteText(note)] : [])])
  );
  // The first paragraph of each page after the first has w:pageBreakBefore (CT_OnOff, Part 1,
  // 17.3.1.23). It has no text, so only the names show that it is lost.
  const names = (node: XmlNode): string[] =>
    node.type === 'element' ? [node.name, ...node.children.flatMap(names)] : [];
  expect(
    childrenOfOnly(label + ': fragment body', document, 'w:body').map((node) =>
      names(node).join(' ')
    ),
    label + ': fragment elements'
  ).toEqual(
    lines.map(
      ({ note }, i) =>
        (i && i % 8 === 0 ? 'w:p w:pPr w:pageBreakBefore' : 'w:p') +
        ' w:r w:t' +
        (note ? ' w:r w:footnoteReference' : '')
    )
  );
  expect(bodies.length, label + ': fragment notes').toBe(noteCount);
}

/** The engine starts a deferred write from a timer, a frame, and a message. Let each one run. */
async function queuesSettle() {
  for (let round = 0; round < 2; round++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
    await new Promise<void>((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => (port1.close(), resolve());
      port2.postMessage(null);
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/**
 * The last clipboard write, when there are exactly `count` writes so far. The content of a
 * write can take several turns, so count again after two rounds of the queues to find an extra
 * write. A write that starts later is not seen.
 */
export async function expectWrites(
  label: string,
  recorder: Pick<ReturnType<typeof recordClipboard>, 'written'>,
  count: number
) {
  const writes = await recorder.written();
  expect(writes.length, label + ': clipboard writes so far').toBe(count);
  await queuesSettle();
  expect((await recorder.written()).length, label + ': clipboard writes after it').toBe(count);
  return writes[count - 1]!;
}

/** The flavours that a clipboard event wrote to its transfer. */
export function transferFlavours(event: ClipboardEvent): Flavours {
  const data = event.clipboardData!;
  return {
    text: data.getData('text/plain'),
    html: data.types.includes('text/html') ? data.getData('text/html') : null,
  };
}

/** Check that a refused edit published the viewing reason, so the user sees why. */
export function expectViewingRefusal(label: string, reason: string | null | undefined) {
  expect(reason, label + ': refusal reason').toBe(VIEWING_WRITE_LOCK);
}

/**
 * Replace the system clipboard with a recorder, as the engine sees it in a
 * browser. The `rich` lane offers `write` with `ClipboardItem`, as browsers do.
 * The `plain` lane offers only `writeText`. With `refuse`, the browser rejects
 * every write, as it does without a user gesture or permission.
 */
export function recordClipboard(lane: 'rich' | 'plain', refuse = false) {
  const writes: Array<Promise<Flavours>> = [];
  const itemCounts: number[] = [];
  const answer = () =>
    refuse
      ? Promise.reject(new DOMException('Write refused', 'NotAllowedError'))
      : Promise.resolve();
  const blobText = (item: ClipboardItem, type: string) =>
    item.types.includes(type) ? item.getType(type).then((blob) => blob.text()) : null;
  const clipboard: Partial<Clipboard> = {
    writeText: (text: string) => {
      writes.push(Promise.resolve({ text, html: null }));
      return answer();
    },
  };
  if (lane === 'rich')
    clipboard.write = (items: ClipboardItem[]) => {
      itemCounts.push(items.length);
      if (items.length !== 1) return answer();
      const item = items[0]!;
      // A large copy gives the browser a promise for each Blob. Complete the
      // write only when both formats are ready.
      const content = Promise.all([blobText(item, 'text/plain'), blobText(item, 'text/html')]).then(
        ([text, html]) => ({ text: text ?? '', html })
      );
      writes.push(content);
      return content.then(answer);
    };
  const own = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  return {
    /** The number of writes that have started. */
    started: () => writes.length,
    /** Every write so far, after its promises settle. */
    async written() {
      // The engine records or forgets the copy when the write settles.
      await new Promise((resolve) => setTimeout(resolve, 0));
      // The editor catches errors from write() and falls back to plain text.
      // Check the calls here so a fallback cannot hide the original error.
      for (const count of itemCounts) expect(count, 'one ClipboardItem per write').toBe(1);
      return Promise.all(writes);
    },
    restore: undoOnce(() => {
      if (own) Object.defineProperty(navigator, 'clipboard', own);
      else delete (navigator as { clipboard?: unknown }).clipboard;
    }),
  };
}

/** A real ClipboardEvent over a real DataTransfer, as the browser sends it to the pages. */
export function clipboardEvent(type: 'copy' | 'cut' | 'paste', text?: string, html?: string) {
  const clipboardData = new DataTransfer();
  if (text !== undefined) clipboardData.setData('text/plain', text);
  if (html !== undefined) clipboardData.setData('text/html', html);
  return new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true });
}

type ClipboardCommand = Extract<
  EditorCommand,
  { type: 'copy' | 'cut' | 'paste' | 'pasteWithoutFormatting' }
>;

/**
 * Record the clipboard commands of one editor by measured step. A command counts
 * only when it runs through `exec` in a step that passes, and it succeeds. A copy
 * must change nothing. The other commands must change the document. Setup outside
 * a step, a refusal, an error, and an event give no route.
 */
export function clipboardCommands(editor: Pick<ReturnType<typeof createDocxEditor>, 'exec'>) {
  const steps = new Map<string, ReadonlySet<string>>();
  let current: Set<string> | undefined;
  return {
    exec(command: ClipboardCommand) {
      const result = editor.exec(command);
      if (result.ok && result.changed === (command.type !== 'copy'))
        current?.add('command:' + command.type);
      return result;
    },
    /** Keep the commands of a step only when its limits and assertions pass. */
    measured<T>(step: string, run: () => T): T {
      const passed = (current = new Set<string>());
      try {
        const result = run();
        steps.set(step, passed);
        return result;
      } finally {
        current = undefined;
      }
    },
    routes: () => [...new Set([...steps.values()].flatMap((passed) => [...passed]))],
    /** One check name for each step that ran this command, so a lost step is not hidden. */
    checks: (route: string, pageCount: number) =>
      [...steps]
        .filter(([, passed]) => passed.has(route))
        .map(([step]) => step.replaceAll(' ', '-') + '-' + pageCount),
  };
}

/** The pages with painted content. The other pages are empty shells. */
export const paintedPages = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>('.docx-page[data-materialized="true"]')].map((page) =>
    Number(page.dataset.pageIndex)
  );

/**
 * Mount the generated fixture and return the probes that the clipboard checks share. The editor
 * paints every page unless `viewHeight` gives it a viewport. The test DOM has no CSS layout, so
 * state the height.
 */
export function mountClipboard(
  pageCount: number,
  mode: 'edit' | 'view',
  fixture: (size: number) => Uint8Array = pageFixture,
  viewHeight?: number
) {
  const size = pageCount * 8;
  const scroller = document.body.appendChild(document.createElement('div'));
  if (viewHeight !== undefined) {
    scroller.className = 'docx-editor__scroll-container';
    Object.defineProperty(scroller, 'clientHeight', { value: viewHeight });
  }
  const container = scroller.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, document: fixture(size), mode, fonts: [] });
  const surface = editor.surface!;
  const root = container.querySelector<HTMLElement>('.docx-pages')!;
  const ids = surface.session.paragraphIds();
  const target = pageCount - 1;
  const id = (index: number) => ids[target * 8 + index]!;
  const at = (index: number, offset: number) => ({ paragraphId: id(index), offset });
  const modelOrder = () => storyParagraphOrder(surface.session, { kind: 'body' });
  // publishedLayout() does not flush.
  const published = {
    layout: () => surface.publishedLayout(),
    display: (layout: unknown) =>
      documentOrder(layout as ReturnType<typeof surface.publishedLayout>),
    model: modelOrder,
    modelKey: () => surface.session.part().root,
  };
  // Each mounted editor has its own evidence. Another size or mode cannot supply it.
  const commands = clipboardCommands(editor);
  /** Measure one step on the published layout and orders. */
  function measure<T>(
    label: string,
    budget: PageBudget,
    run: () => T,
    test: 'clipboard' | 'clipboard-witness' = 'clipboard'
  ) {
    const layout = surface.publishedLayout();
    const watch = monitorPages(test, layout.pages, documentOrder(layout), modelOrder(), published);
    try {
      const maxOtherReads = budget.maxOtherReads ?? (budget.perOtherPage ?? 0) * (pageCount - 1);
      return commands.measured(label, () =>
        watch.measure(label, { targetPage: target, ...budget, maxOtherReads }, run)
      );
    } finally {
      watch.close();
    }
  }
  const close = undoOnce(() => {
    try {
      editor.destroy();
    } finally {
      scroller.remove();
    }
  });
  return { editor, commands, surface, root, size, id, at, measure, close };
}
