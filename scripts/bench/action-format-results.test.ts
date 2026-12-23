import { expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { mountTestSurface } from '../../packages/core/src/editor/__tests__/large-surface-cleanup.ts';
import type { ChromeSlotId } from '../../packages/core/src/editor/chrome-controls.ts';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import {
  commandForSlot,
  runToolbarCommand,
  toolbarCommandState,
} from '../../packages/core/src/editor/toolbar-commands.ts';
import cases from './action-cases.json';
import { missingResults } from './action-coverage.ts';
import { checked } from './action-evidence.ts';

// Run each formatting command on offsets 1 to 5 in the second of three paragraphs.
// Compare the saved file, the painted text, and the reported state with fixed expectations.
//
// Paragraph commands write w:pPr (CT_PPr, ECMA-376 Part 1, 17.3.1.26): w:jc (17.3.1.13),
// w:bidi (17.3.1.6), w:ind (17.3.1.12), w:spacing (17.3.1.33), w:pStyle (17.3.1.27),
// w:keepNext (17.3.1.15), and w:numPr (17.3.1.19). Text commands write w:rPr (CT_RPr,
// ECMA-376 Part 1, 17.3.2.28): w:b (17.3.2.1), w:i (17.3.2.16), w:u (17.3.2.40), w:strike
// (17.3.2.37), w:vertAlign (17.3.2.42), w:rFonts (17.3.2.26), w:sz (17.3.2.38), w:color
// (17.3.2.6), and w:highlight (17.3.2.15).
const MAIN = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006/';
const TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const DOCUMENT = 'word/document.xml';
const LIST_PARTS = ['[Content_Types].xml', 'word/_rels/document.xml.rels', 'word/numbering.xml'];
const paragraph = (pPr = '', rPr = '') =>
  `<w:p>${pPr && `<w:pPr>${pPr}</w:pPr>`}<w:r>${rPr && `<w:rPr>${rPr}</w:rPr>`}<w:t>abcdefgh</w:t></w:r></w:p>`;

type Editor = ReturnType<typeof createDocxEditor>;
type Command = Parameters<Editor['exec']>[0];
type Fault = (editor: Editor) => void;

function docx(target = paragraph()) {
  const relationships = (id: string, type: string, path: string) =>
    strToU8(
      `<Relationships xmlns="${PACKAGE}relationships"><Relationship Id="${id}" Type="${OFFICE}/${type}" Target="${path}"/></Relationships>`
    );
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${PACKAGE}content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/${DOCUMENT}" ContentType="${TYPE}document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="${TYPE}styles+xml"/></Types>`
    ),
    '_rels/.rels': relationships('rId1', 'officeDocument', DOCUMENT),
    'word/_rels/document.xml.rels': relationships('rId1', 'styles', 'styles.xml'),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${MAIN}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault>` +
        '<w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:sz w:val="32"/></w:rPr></w:style></w:styles>'
    ),
    [DOCUMENT]: strToU8(
      `<w:document xmlns:w="${MAIN}"><w:body>` +
        '<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:i/></w:rPr><w:t>before</w:t></w:r></w:p>' +
        `${target}<w:p><w:r><w:t>after</w:t></w:r></w:p></w:body></w:document>`
    ),
  });
}

interface Step {
  /** A toolbar slot, or a command that no slot in this test sends. */
  run: ChromeSlotId | Command;
  target?: string;
  setup?: ChromeSlotId[];
  /** The saved paragraph properties, and then each run as `text:properties`. */
  saved: string[];
  /** The saved paragraph after a second press of a toggle. */
  off?: string[];
  /** The look of the selected text, and of the other text in the paragraph. */
  look?: string;
  rest?: string;
  marker?: string;
  list?: string;
  read?: object;
  shown?: object;
  pressed?: ChromeSlotId[];
}

// The look of painted text: font, size in points, and each visible mark.
const LOOK = 'Arial 11';
const LEFT: ChromeSlotId[] = ['alignment.left', 'direction.ltr'];
const block = (properties: string) => [properties, 'abcdefgh'];
const text = (properties: string) => ['', 'a', 'bcde:' + properties, 'fgh'];
const indent = (left: number, right = 0, firstLine = 0) => ({ indent: { left, right, firstLine } });
const toggle = (
  run: ChromeSlotId,
  on: string,
  off: string,
  look: string,
  state: Partial<Step>
) => ({
  run,
  saved: text(on),
  off: text(off),
  look,
  pressed: [run, ...LEFT],
  ...state,
});
const align = (run: ChromeSlotId, alignment: string) => ({
  run,
  saved: block(`jc(val=${alignment})`),
  read: { alignment },
  pressed: [run, 'direction.ltr' as const],
});
const item = (
  level: number,
  marker: string,
  list: string,
  slot: ChromeSlotId
): Omit<Step, 'run'> => ({
  saved: block(`numPr(ilvl(val=${level}) numId(val=1))`),
  marker,
  list,
  shown: indent(720 * (level + 1), 0, -360),
  pressed: [slot, ...LEFT],
});
const attribute = (mark: string, attr: string, value: unknown): Command => ({
  type: 'setMarkAttr',
  mark,
  attr,
  value,
});
const DECIMAL = item(0, '1.', 'decimal %1.', 'list.numbered');

const STEPS: Step[] = [
  toggle('text.bold', 'b', 'b(val=0)', LOOK + ' bold', { read: { bold: true } }),
  toggle('text.italic', 'i', 'i(val=0)', LOOK + ' italic', { read: { italic: true } }),
  toggle('text.underline', 'u(val=single)', 'u(val=none)', LOOK + ' underline', {
    read: { underline: true },
  }),
  toggle('text.strike', 'strike', 'strike(val=0)', LOOK + ' line-through', {
    shown: { strike: true },
  }),
  toggle(
    'script.super',
    'vertAlign(val=superscript)',
    'vertAlign(val=baseline)',
    'Arial 7.1 raised',
    { shown: { superscript: true } }
  ),
  toggle('script.sub', 'vertAlign(val=subscript)', 'vertAlign(val=baseline)', 'Arial 7.1 lowered', {
    shown: { subscript: true },
  }),
  // A plain paragraph already reports left alignment. Start from the right to see the change.
  { ...align('alignment.left', 'left'), target: paragraph('<w:jc w:val="right"/>') },
  align('alignment.center', 'center'),
  align('alignment.right', 'right'),
  align('alignment.justify', 'both'),
  {
    run: 'direction.rtl',
    saved: block('bidi'),
    read: { alignment: 'right' },
    shown: { direction: 'rtl' },
    pressed: ['alignment.right', 'direction.rtl'],
  },
  { run: 'direction.ltr', target: paragraph('<w:bidi/>'), saved: block('') },
  { run: 'list.bullet', off: block(''), ...item(0, '•', 'bullet \uf0b7', 'list.bullet') },
  { run: 'list.numbered', off: block(''), ...DECIMAL },
  { run: 'list.indent', saved: block('ind(left=720)'), shown: indent(720) },
  {
    run: 'list.indent',
    setup: ['list.numbered'],
    ...item(1, 'a.', 'lowerLetter %2.', 'list.numbered'),
  },
  {
    run: 'list.outdent',
    target: paragraph('<w:ind w:left="1440"/>'),
    saved: block('ind(left=720)'),
    shown: indent(720),
  },
  { run: 'list.outdent', setup: ['list.numbered', 'list.indent'], ...DECIMAL },
  {
    run: 'format.clear',
    target: paragraph('<w:jc w:val="center"/>', '<w:b/><w:color w:val="FF0000"/>'),
    saved: ['', 'a:b color(val=FF0000)', 'bcde', 'fgh:b color(val=FF0000)'],
    rest: LOOK + ' bold color=#FF0000',
  },
  {
    run: attribute('color', 'val', 'FF0000'),
    saved: text('color(val=FF0000)'),
    look: LOOK + ' color=#FF0000',
    shown: { color: { kind: 'hex', value: 'FF0000' } },
  },
  {
    run: attribute('highlight', 'val', 'yellow'),
    saved: text('highlight(val=yellow)'),
    look: LOOK + ' fill=#ffff00',
    shown: { highlight: 'yellow' },
  },
  {
    run: attribute('fontFamily', 'family', 'Courier New'),
    saved: text('rFonts(ascii=Courier New hAnsi=Courier New)'),
    look: 'Courier New 11',
    read: { fontFamily: 'Courier New' },
  },
  ...(
    [
      [attribute('fontSize', 'val', 40), 40],
      [{ type: 'increaseFontSize' }, 24],
      [{ type: 'decreaseFontSize' }, 20],
    ] as [Command, number][]
  ).map(([run, size]) => ({
    run,
    saved: text(`sz(val=${size})`),
    look: 'Arial ' + size / 2,
    read: { fontSizeHalfPoints: size },
  })),
  {
    run: { type: 'setIndent', left: 720, right: 360, firstLine: -360 },
    saved: block('ind(firstLine=0 hanging=360 left=720 right=360)'),
    shown: indent(720, 360, -360),
  },
  {
    run: { type: 'setLineSpacing', rule: 'multiple', value: 1.5 },
    saved: block('spacing(line=360 lineRule=auto)'),
    shown: { lineSpacing: { rule: 'multiple', value: 1.5 } },
  },
  {
    run: { type: 'setParagraphSpacing', beforePt: 6, afterPt: 12 },
    saved: block('spacing(after=240 afterAutospacing=0 before=120 beforeAutospacing=0)'),
    shown: { spaceBeforePt: 6, spaceAfterPt: 12 },
  },
  {
    run: { type: 'setParagraphStyle', styleId: 'Heading1' },
    saved: block('pStyle(val=Heading1)'),
    look: 'Arial 16',
    read: { styleId: 'Heading1', fontSizeHalfPoints: 32 },
  },
  {
    run: {
      type: 'setParagraphFormat',
      alignment: 'justify',
      spaceBeforePt: 3,
      keepNext: true,
      indentLeftTwips: 360,
    },
    saved: block(
      'keepNext(val=1) spacing(before=60 beforeAutospacing=0) ind(left=360) jc(val=both)'
    ),
    read: { alignment: 'both' },
    shown: { spaceBeforePt: 3, keepNext: true, ...indent(360) },
    pressed: ['alignment.justify', 'direction.ltr'],
  },
];
const HISTORY: Step[] = [
  { run: 'history.undo', setup: ['text.bold'], saved: block('') },
  { ...STEPS[0]!, run: 'history.redo', setup: ['text.bold', 'history.undo'] },
];
const SLOTS = [...new Set(STEPS.map(({ run }) => run))].filter((run) => typeof run === 'string');

const labelOf = ({ run, setup }: Step) =>
  (typeof run === 'string' ? run : JSON.stringify(run)) + (setup ? ' after ' + setup : '');

// Several steps share one route, so the route alone cannot show that one of them is missing.
// Name each of these steps after the command that it runs. action-cases.json lists each name.
function variantOf({ run, list }: Pick<Step, 'run' | 'list'>) {
  if (typeof run !== 'string') return run.type === 'setMarkAttr' ? run.mark : null;
  if (run !== 'list.indent' && run !== 'list.outdent') return null;
  return run.replace('list.', '') + (list ? '-list' : '-paragraph');
}

/** What one state of the document must show. `off` describes a toggle after its second press. */
function expected(step: Step, off = false) {
  const {
    look = LOOK,
    rest = LOOK,
    marker,
    list,
    read,
    shown,
    pressed = LEFT,
  } = off ? ({} as Partial<Step>) : step;
  const saved = off ? step.off! : step.saved;
  const id = (index: number) => '/' + DOCUMENT + '#0.0.' + index;
  return {
    paragraphs: [['jc(val=right)', 'before:i'], saved, ['', 'after']],
    list: list ?? null,
    markers: marker ? [marker] : [],
    painted: [
      `0 before ${LOOK} italic`,
      ...saved.slice(1).map((run) => {
        const words = run.split(':')[0]!;
        return `1 ${words} ${/^(abcdefgh|bcde)$/.test(words) ? look : rest}`;
      }),
      `2 after ${LOOK}`,
    ],
    read: {
      bold: false,
      italic: false,
      underline: false,
      fontFamily: 'Arial',
      fontSizeHalfPoints: 22,
      styleId: 'Normal',
      alignment: 'left',
      ...read,
    },
    shown: {
      strike: false,
      superscript: false,
      subscript: false,
      direction: 'ltr',
      lineSpacing: { rule: 'multiple', value: 1 },
      spaceBeforePt: 0,
      spaceAfterPt: 0,
      keepNext: false,
      ...indent(0),
      ...shown,
    },
    pressed: [...pressed].sort(),
    selection: {
      anchor: { blockId: id(1), offset: 1 },
      head: { blockId: id(1), offset: 5 },
      scope: { kind: 'body' },
    },
  };
}

// Parse saved parts without the engine.
const parse = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');
const children = (element: Element, name: string) =>
  [...element.children].filter((child) => child.localName === name);
function describe(element: Element): string {
  const parts = [
    ...[...element.attributes]
      .map((entry) => entry.name.replace(/^\w+:/, '') + '=' + entry.value)
      .sort(),
    ...[...element.children].map(describe),
  ];
  return element.localName + (parts.length ? '(' + parts.join(' ') + ')' : '');
}
const properties = (element: Element, name: string) =>
  children(element, name)
    .flatMap((entry) => [...entry.children].map(describe))
    .join(' ');

/** The numbering level (w:lvl, ECMA-376 Part 1, 17.9.6) that the middle paragraph uses. */
function listLevel(paragraph: Element, numbering: string | undefined) {
  const at = (name: string) =>
    paragraph.getElementsByTagName('w:' + name)[0]?.getAttribute('w:val');
  if (at('numId') === undefined) return null;
  if (!numbering) throw new Error('No word/numbering.xml');
  const root = parse(numbering).documentElement;
  const find = (from: Element, name: string, key: string, value: string | null | undefined) => {
    const found = children(from, name).find((entry) => entry.getAttribute('w:' + key) === value);
    if (!found) throw new Error(`No w:${name} with w:${key}="${value}"`);
    return found;
  };
  const instance = find(root, 'num', 'numId', at('numId'));
  const definition = children(instance, 'abstractNumId')[0]!.getAttribute('w:val');
  const level = find(
    find(root, 'abstractNum', 'abstractNumId', definition),
    'lvl',
    'ilvl',
    at('ilvl')
  );
  return ['numFmt', 'lvlText']
    .map((name) => children(level, name)[0]!.getAttribute('w:val'))
    .join(' ');
}

function paintedLook(span: HTMLElement) {
  const { style } = span;
  const top = parseFloat(style.top || '0');
  return [
    style.fontFamily.split(',')[0]!.replaceAll('"', ''),
    Number((parseFloat(style.fontSize) * 0.75).toFixed(1)),
    style.fontWeight === 'bold' && 'bold',
    style.fontStyle === 'italic' && 'italic',
    style.textDecorationLine,
    top && (top < 0 ? 'raised' : 'lowered'),
    style.color && 'color=' + style.color,
    style.backgroundColor && 'fill=' + style.backgroundColor,
  ]
    .filter(Boolean)
    .join(' ');
}

/** Add the step name to an exception, and keep the exception as its cause. */
const named = (label: string, error: unknown) =>
  new Error(`${label}: ${(error as Error).message}`, { cause: error });

/** Run `work` and name the step if it throws. A failed assertion already has the label. */
function attempt<T>(label: string, work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw (error as Error).message.startsWith(label) ? error : named(label, error);
  }
}

function open(bytes: Uint8Array, fault?: Fault) {
  const host = document.createElement('div');
  return mountTestSurface(host, (own) => {
    const editor = createDocxEditor({ container: host, document: bytes, fonts: [] });
    own(editor);
    const { surface } = editor;
    if (!surface) throw new Error(editor.snapshot().parseError ?? 'The document did not open');
    const paragraphId = surface.session.paragraphIds()[1]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 1 },
      head: { paragraphId, offset: 5 },
    });
    fault?.(editor);
    // run() uses this list, so it records a route only after exec receives the command. The
    // checks for Viewing and for unavailable actions record a route after its refusal instead.
    const sent: string[] = [];
    const exec = editor.exec.bind(editor);
    editor.exec = (command, options) => {
      sent.push(command.type);
      return exec(command, options);
    };
    return { host, editor, surface, sent };
  });
}
type Opened = ReturnType<typeof open>;

const DONE = { ok: true, changed: true };

/** Run one action. Record its routes only when exec receives one command with this result. */
function run(
  { editor, sent }: Opened,
  action: Step['run'],
  label: string,
  ran?: Set<string>,
  wanted: object = DONE
) {
  sent.length = 0;
  const result = attempt(label, () =>
    typeof action === 'string' ? runToolbarCommand(editor, action) : editor.exec(action)
  );
  // A toolbar slot can refuse before exec. Compare both, so a failure shows the refusal.
  const seen: object = { result, commands: sent.length };
  expect(seen, label).toEqual({ result: wanted, commands: 1 });
  ran?.add('command:' + sent[0]);
  if (typeof action === 'string') ran?.add('toolbar:' + action + ':' + sent[0]);
}

interface State {
  bytes: Uint8Array;
  parts: Record<string, string>;
  view: object;
}

/** Read the document. Name the step when the saved file or the state is not readable. */
async function observe(opened: Opened, label: string): Promise<State> {
  try {
    return await read(opened);
  } catch (error) {
    throw named(label, error);
  }
}

async function read({ host, editor, surface }: Opened): Promise<State> {
  const bytes = new Uint8Array(await editor.save());
  const parts = Object.fromEntries(
    Object.entries(unzipSync(bytes)).map(([name, data]) => [name, strFromU8(data)])
  );
  const paragraphs = [...parse(parts[DOCUMENT]!).getElementsByTagName('w:p')];
  const ids = surface.session.paragraphIds();
  const formatting = editor.snapshot().formatting!;
  const { strike, superscript, subscript, color, highlight, direction, lineSpacing } = formatting;
  const { spaceBeforePt, spaceAfterPt, indent: at, paragraphFlags } = formatting;
  return {
    bytes,
    parts,
    view: {
      paragraphs: paragraphs.map((paragraph) => [
        properties(paragraph, 'pPr'),
        ...children(paragraph, 'r').map((entry) => {
          const style = properties(entry, 'rPr');
          return children(entry, 't')[0]!.textContent + (style && ':' + style);
        }),
      ]),
      list: listLevel(paragraphs[1]!, parts['word/numbering.xml']),
      markers: [...host.querySelectorAll('[data-docx-marker-text]')].map((entry) =>
        entry.getAttribute('data-docx-marker-text')
      ),
      painted: [...host.querySelectorAll<HTMLElement>('[data-paragraph-id][data-start]')].map(
        (span) =>
          `${ids.indexOf(span.dataset.paragraphId!)} ${span.textContent} ${paintedLook(span)}`
      ),
      read: editor.getSelectionFormatting(),
      shown: {
        strike,
        superscript,
        subscript,
        direction,
        lineSpacing,
        spaceBeforePt,
        spaceAfterPt,
        keepNext: paragraphFlags!.keepNext,
        indent: { left: at!.left, right: at!.right, firstLine: at!.firstLine },
        ...(color && { color }),
        ...(highlight && { highlight }),
      },
      pressed: SLOTS.filter((slot) => toolbarCommandState(editor, slot).active).sort(),
      selection: editor.getSelectionRange(),
    },
  };
}

const history = ({ editor }: Opened) => ({
  undo: toolbarCommandState(editor, 'history.undo').enabled,
  redo: toolbarCommandState(editor, 'history.redo').enabled,
});

function start(step: Step, fault?: Fault) {
  const opened = open(docx(step.target), fault);
  for (const slot of step.setup ?? []) run(opened, slot, labelOf(step) + ': setup ' + slot);
  return opened;
}

async function checkResult(step: Step, ran: Set<string>, fault?: Fault) {
  const at = (stage: string) => labelOf(step) + ': ' + stage;
  using opened = start(step, fault);
  const setup = !!step.setup;
  const original = await observe(opened, at('before'));
  const expectReopened = async (state: State, view: object, stage: string) => {
    const label = at(stage + ' reopened');
    using copy = attempt(label, () => open(state.bytes));
    expect((await observe(copy, label)).view, label).toEqual(view);
  };
  expect(history(opened), at('history before')).toEqual({ undo: setup, redo: false });

  let events = 0;
  const stop = opened.editor.on('change', () => events++);
  run(opened, step.run, at('result'), ran);
  stop();
  const edited = await observe(opened, at('edit'));
  const view = expected(step);
  expect(edited.view, at('edit')).toEqual(view);
  // A committed edit sends a change event. The contract does not fix the number of events.
  expect(events, at('change event')).toBeGreaterThan(0);
  ran.add('read:getSelectionFormatting');
  expect(history(opened), at('history after')).toEqual({ undo: true, redo: false });
  // Only a first list can add parts. Every other part keeps its bytes.
  const list = !setup && step.list ? LIST_PARTS : [];
  const changed = (left: State, right: State) =>
    Object.keys({ ...left.parts, ...right.parts })
      .filter((name) => left.parts[name] !== right.parts[name])
      .sort();
  expect(changed(original, edited), at('changed parts')).toEqual([DOCUMENT, ...list].sort());
  await expectReopened(edited, view, 'edit');

  run(opened, 'history.undo', at('Undo result'), ran);
  const undone = await observe(opened, at('Undo'));
  expect(undone.view, at('Undo')).toEqual(original.view);
  // Undo keeps an unused list definition, so that a paragraph never names a missing one.
  expect(changed(original, undone), at('parts after Undo')).toEqual([...list].sort());
  expect(changed(edited, undone), at('parts that Undo restores')).toEqual([DOCUMENT]);
  expect(history(opened), at('history after Undo')).toEqual({ undo: setup, redo: true });
  await expectReopened(undone, original.view, 'Undo');

  run(opened, 'history.redo', at('Redo result'), ran);
  const redone = await observe(opened, at('Redo'));
  expect(redone.view, at('Redo')).toEqual(view);
  expect(changed(edited, redone), at('parts after Redo')).toEqual([]);

  if (!step.off) return;
  const again = new Set<string>();
  run(opened, step.run, at('second press result'), again);
  const off = await observe(opened, at('second press'));
  expect(off.view, at('second press')).toEqual(expected(step, true));
  await expectReopened(off, expected(step, true), 'second press');
  for (const [stage, state] of [
    ['Undo of the second press', edited],
    ['Undo of both presses', original],
  ] as const) {
    run(opened, 'history.undo', at(stage + ' result'), ran);
    expect((await observe(opened, at(stage))).view, at(stage)).toEqual(state.view);
  }
  // The first press records the same routes. Only this name shows that the second press ran.
  checked('second-press-' + labelOf(step), [...again]);
}

// Run `action`, which must refuse, and check that nothing moved.
async function unchanged(opened: Opened, label: string, action: () => void) {
  const before = await observe(opened, label + ': before');
  const position = () => [
    opened.surface.session.revision(),
    opened.editor.snapshot().canUndo,
    opened.editor.snapshot().canRedo,
  ];
  const old = position();
  let events = 0;
  const stop = opened.editor.on('change', () => events++);
  attempt(label, action);
  stop();
  const after = await observe(opened, label + ': document');
  expect(after.view, label + ': document').toEqual(before.view);
  expect(after.parts, label + ': saved parts').toEqual(before.parts);
  expect(position(), label + ': revision and history').toEqual(old);
  expect(events, label + ': change events').toBe(0);
}

async function checkViewing(step: Step, ran: Set<string>, fault?: Fault) {
  const label = labelOf(step) + ': Viewing';
  using opened = start(step, fault);
  const { editor } = opened;
  const slot = typeof step.run === 'string' ? step.run : null;
  const command = slot ? commandForSlot(slot)! : (step.run as Command);
  const locked = { ok: false, code: 'locked' };
  editor.setEditingMode('viewing');
  await unchanged(opened, label, () => {
    expect(editor.can(command), label).toMatchObject(locked);
    expect(editor.exec(command), label).toMatchObject(locked);
    if (!slot) return;
    expect(toolbarCommandState(editor, slot).enabled, label).toBe(false);
    expect(runToolbarCommand(editor, slot), label).toMatchObject(locked);
  });
  // The same action works in Editing, so the mode caused the refusal.
  editor.setEditingMode('editing');
  run(opened, step.run, label + ' to Editing result');
  expect((await observe(opened, label + ' to Editing')).view, label + ' to Editing').toEqual(
    expected(step)
  );
  ran.add('command:' + command.type);
  if (slot) ran.add('toolbar:' + slot + ':' + command.type);
}

// The last three commands refuse a bad value with `unsupported`, and the others use
// `invalidArgs`. This difference is existing behavior. The checks only record it.
const invalid = (run: object, code = 'invalidArgs') => ({ run: run as Command, code });
const INVALID = [
  invalid({ type: 'setAlignment', align: 'middle' }),
  invalid({ type: 'setParagraphDirection', direction: 'up' }),
  invalid(attribute('color', 'val', 'red')),
  invalid(attribute('highlight', 'val', 'pink')),
  invalid(attribute('fontFamily', 'family', '')),
  invalid(attribute('fontSize', 'val', 1)),
  invalid({ type: 'setLineSpacing', rule: 'multiple', value: 0 }),
  invalid({ type: 'setParagraphSpacing', beforePt: -1 }),
  invalid({ type: 'setParagraphStyle', styleId: 'Missing' }),
  invalid({ type: 'setParagraphFormat', spaceAfterPt: -1 }),
  invalid({ type: 'setIndent', left: 1.5 }, 'unsupported'),
  invalid({ type: 'toggleList', kind: 'square' }, 'unsupported'),
  invalid({ type: 'adjustIndent', direction: 'sideways' }, 'unsupported'),
];

async function checkInvalid(
  { run: command, code }: (typeof INVALID)[number],
  ran: Set<string>,
  fault?: Fault
) {
  const label = JSON.stringify(command);
  using opened = open(docx(), fault);
  await unchanged(opened, label, () =>
    run(opened, command, label, ran, expect.objectContaining({ ok: false, code }))
  );
}

// A plain document has nothing to undo, redo, or outdent.
const UNAVAILABLE = ['history.undo', 'history.redo', 'list.outdent'] as const;

async function checkUnavailable(
  slot: (typeof UNAVAILABLE)[number],
  ran: Set<string>,
  fault?: Fault
) {
  using opened = open(docx(), fault);
  await unchanged(opened, slot, () => {
    expect(toolbarCommandState(opened.editor, slot).enabled, slot + ': enabled').toBe(false);
    expect(runToolbarCommand(opened.editor, slot).ok, slot + ': result').toBe(false);
  });
  ran.add('toolbar:' + slot + ':' + commandForSlot(slot)!.type);
}

/** Run one check for each step. Record a shared route under the name of each step that passed. */
async function runSteps<T extends Pick<Step, 'run' | 'list'>>(
  prefix: string,
  steps: readonly T[],
  check: (step: T, ran: Set<string>) => Promise<void>
) {
  const ran = new Set<string>();
  for (const step of steps) {
    const own = new Set<string>();
    await check(step, own);
    const variant = variantOf(step);
    if (variant) checked(prefix + variant, [...own]);
    for (const route of own) ran.add(route);
  }
  return [...ran];
}

test('format commands change only the selection, and the change survives Undo, Redo, and reopening', async () => {
  checked('formatResults', await runSteps('format-', STEPS, checkResult));
}, 60_000);

test('format commands refuse Viewing', async () => {
  checked('formatRefusals', await runSteps('viewing-', [...STEPS, ...HISTORY], checkViewing));
}, 60_000);

test('format commands refuse invalid values', async () => {
  checked('formatInvalidValues', await runSteps('invalid-', INVALID, checkInvalid));
}, 60_000);

test('format commands refuse when there is nothing to undo, redo, or outdent', async () => {
  const ran = new Set<string>();
  for (const slot of UNAVAILABLE) await checkUnavailable(slot, ran);
  checked('formatUnavailable', [...ran]);
}, 60_000);

// The manifest is the expected list. The coverage command makes this comparison with the
// evidence from a run, so it reports a step or a test that someone removes from this file.
test('each case needs its own evidence for a shared route', () => {
  const evidence = new Map<string, Set<string>>();
  for (const [id, scenario] of Object.entries<{
    runner: string;
    routes: string[];
    checks?: string[];
  }>(cases.cases))
    if (scenario.runner === 'format')
      for (const name of scenario.checks ?? [id]) evidence.set(name, new Set(scenario.routes));
  const lost = () => missingResults(cases.cases, new Map([['format', evidence]]));
  expect(lost()).toEqual([]);

  // Highlight, font, and size still ran. Color did not.
  evidence.delete('format-color');
  const color =
    'Missing result check: formatMarkValues command:setMarkAttr. No evidence from format-color';
  expect(lost()).toEqual([color]);
  // Other cases still cover this route.
  evidence.get('formatInvalidValues')!.delete('command:setAlignment');
  expect(lost()).toEqual([
    color,
    'Missing result check: formatInvalidValues command:setAlignment. No evidence from formatInvalidValues',
  ]);
});

// Prove that the checks fail when a command reports a result that it did not produce.
const replaceExec =
  (reply: (command: Command, exec: Editor['exec'], editor: Editor) => ReturnType<Editor['exec']>) =>
  (editor: Editor) => {
    const exec = editor.exec.bind(editor);
    editor.exec = (command) => reply(command, exec, editor);
  };
const stepOf = (slot: ChromeSlotId) => STEPS.find(({ run }) => run === slot)!;
const firstResult = (ran: Set<string>, fault: Fault) => checkResult(STEPS[0]!, ran, fault);
const firstViewing = (ran: Set<string>, fault: Fault) => checkViewing(STEPS[0]!, ran, fault);
const failure = (check: typeof firstResult, fault: Fault) =>
  check(new Set(), fault).then(
    () => new Error('no failure'),
    (error: Error) => error
  );
// Change the package that the editor saves.
const replaceSave = (change: (parts: Record<string, Uint8Array>) => void) => (editor: Editor) => {
  const save = editor.save.bind(editor);
  editor.save = async () => {
    const parts = unzipSync(new Uint8Array(await save()));
    change(parts);
    return zipSync(parts).buffer as ArrayBuffer;
  };
};
test.each([
  [
    'a saved list without its definition',
    (ran: Set<string>, fault: Fault) => checkResult(stepOf('list.bullet'), ran, fault),
    replaceSave((parts) => {
      if (parts['word/numbering.xml'])
        parts['word/numbering.xml'] = strToU8(`<w:numbering xmlns:w="${MAIN}"/>`);
    }),
    'list.bullet: edit: No w:num with w:numId="1"',
  ],
  [
    'a report of the old alignment',
    (ran: Set<string>, fault: Fault) => checkResult(stepOf('alignment.left'), ran, fault),
    (editor: Editor) => {
      const old = editor.getSelectionFormatting();
      const isActive = editor.isActive.bind(editor);
      editor.getSelectionFormatting = () => old;
      editor.isActive = (command, options) =>
        command.type === 'setAlignment' ? command.align === 'right' : isActive(command, options);
    },
    'alignment.left: edit',
  ],
  [
    'an edit that changes nothing',
    firstResult,
    replaceExec(() => ({ ok: true, changed: true })),
    'text.bold: edit',
  ],
  [
    'an Undo that changes nothing',
    firstResult,
    replaceExec((command, exec) =>
      command.type === 'undo' ? { ok: true, changed: true } : exec(command)
    ),
    'text.bold: Undo',
  ],
  [
    'an edit behind a Viewing refusal',
    firstViewing,
    replaceExec((command, exec, editor) => {
      const refusal = exec(command);
      if (command.type !== 'toggleMark' || refusal.ok) return refusal;
      editor.setEditingMode('editing');
      exec(command);
      editor.setEditingMode('viewing');
      return refusal;
    }),
    'text.bold: Viewing: document',
  ],
  [
    'an edit behind an invalid value',
    (ran: Set<string>, fault: Fault) => checkInvalid(INVALID[0]!, ran, fault),
    replaceExec((command, exec) => {
      exec({ type: 'setAlignment', align: 'center' });
      return exec(command);
    }),
    '{"type":"setAlignment","align":"middle"}: document',
  ],
  [
    'an available Undo without an edit',
    (ran: Set<string>, fault: Fault) => checkUnavailable('history.undo', ran, fault),
    (editor: Editor) => {
      editor.can = () => ({ ok: true });
    },
    'history.undo: enabled',
  ],
] as const)('the format checks reject %s', async (_, check, fault, line) => {
  // Compare the complete line. `text.bold: edit` must not accept `text.bold: edit reopened`.
  expect((await failure(check, fault)).message.split('\n')[0]).toBe(line);
});

test('a toolbar slot that refuses before its command shows its name and the reason', async () => {
  const { message } = await failure(
    (ran, fault) => checkResult(stepOf('alignment.center'), ran, fault),
    (editor) => {
      const can = editor.can.bind(editor);
      editor.can = (command, options) =>
        command.type === 'setAlignment'
          ? { ok: false, code: 'unsupported', reason: 'refused by this test' }
          : can(command, options);
    }
  );
  expect(message.split('\n')[0]).toBe('alignment.center: result');
  expect(message).toContain('refused by this test');
});

test('an exception shows the step and keeps its cause', async () => {
  const thrown = new Error('thrown by this test');
  const command = await failure(
    firstResult,
    replaceExec(() => {
      throw thrown;
    })
  );
  expect(command.message).toBe('text.bold: result: thrown by this test');
  expect(command.cause).toBe(thrown);

  // The saved document stays readable, but the editor cannot open the package.
  const reopened = await failure(
    firstResult,
    replaceSave((parts) => {
      parts['[Content_Types].xml'] = strToU8('<');
    })
  );
  const { message } = reopened.cause as Error;
  expect(message).not.toBe('');
  expect(reopened.message).toBe('text.bold: edit reopened: ' + message);
});
