// `can` and `exec` agree for formatting and content commands over locked content, under
// document protection, in viewing mode, and while a preview is open (issue #2321).
//
// `lock` (Locking Setting), ECMA-376 §17.5.2.23; `ST_Lock`, §17.18.49: `contentLocked` lets
// the control be deleted but not its contents edited.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import type { EditorCommand } from '@docx-editor.dev/core/contracts/editor';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { setPreviewWriteGuard } from '../refresh-write-guard.ts';
import { stubReviewModule } from './review-test-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function docx(body: string, settings = ''): Uint8Array {
  const type = (name: string) =>
    `application/vnd.openxmlformats-officedocument.wordprocessingml.${name}+xml`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${type('document.main')}"/>` +
        `<Override PartName="/word/styles.xml" ContentType="${type('styles')}"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${type('settings')}"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId2" Type="${R}/styles" Target="styles.xml"/>` +
        `<Relationship Id="rId3" Type="${R}/settings" Target="settings.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>` +
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style></w:styles>'
    ),
    'word/settings.xml': strToU8(`<w:settings xmlns:w="${W}">${settings}</w:settings>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const LOCK = '<w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr>';
const SOURCE =
  '<w:p><w:r><w:rPr><w:b/><w:color w:val="FF0000"/></w:rPr><w:t>Source text</w:t></w:r></w:p>';
// "Before" is offsets 0-6; the locked control holds offsets 6-18.
const INLINE =
  SOURCE +
  `<w:p><w:r><w:t>Before</w:t></w:r><w:sdt>${LOCK}<w:sdtContent>` +
  '<w:r><w:rPr><w:i/></w:rPr><w:t>Locked words</w:t></w:r></w:sdtContent></w:sdt></w:p>';
const BLOCK =
  SOURCE +
  `<w:sdt>${LOCK}<w:sdtContent><w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Locked block</w:t></w:r></w:p></w:sdtContent></w:sdt>`;
const LINKED =
  SOURCE +
  `<w:sdt>${LOCK}<w:sdtContent><w:p><w:hyperlink w:anchor="target"><w:r><w:t>Linked words</w:t></w:r></w:hyperlink></w:p></w:sdtContent></w:sdt>`;
const BIND =
  '<w:sdtPr><w:dataBinding w:xpath="/root/value" w:storeItemID="{11111111-2222-3333-4444-555555555555}"/></w:sdtPr>';
// "Before" is offsets 0-6; the bound control holds offsets 6-17.
const BOUND_INLINE =
  SOURCE +
  `<w:p><w:r><w:t>Before</w:t></w:r><w:sdt>${BIND}<w:sdtContent>` +
  '<w:r><w:t>Bound words</w:t></w:r></w:sdtContent></w:sdt></w:p>';
const BOUND_BLOCK =
  SOURCE +
  `<w:sdt>${BIND}<w:sdtContent><w:p><w:r><w:t>Bound block</w:t></w:r></w:p></w:sdtContent></w:sdt>`;
const PLAIN = SOURCE + '<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Plain words here</w:t></w:r></w:p>';

const FORMAT_COMMANDS = [
  { type: 'toggleMark', mark: 'bold' },
  { type: 'setMarkAttr', mark: 'color', value: '00FF00' },
  { type: 'increaseFontSize' },
  { type: 'clearFormatting' },
  { type: 'pasteFormatting' },
  { type: 'setAlignment', align: 'center' },
  { type: 'setLineSpacing', rule: 'multiple', value: 2 },
  { type: 'setParagraphStyle', styleId: 'Heading1' },
  { type: 'toggleList', kind: 'bullet' },
  { type: 'setIndent', left: 720 },
  { type: 'setParagraphFormat', keepNext: true },
  { type: 'setParagraphDirection', direction: 'rtl' },
  { type: 'adjustIndent', direction: 'increase' },
] as EditorCommand[];

const CONTENT_COMMANDS = [
  { type: 'insertText', text: 'x' },
  { type: 'deleteText' },
  { type: 'cut' },
  { type: 'insertHyperlink', href: 'https://example.com' },
  { type: 'insertHyperlink', href: 'https://example.com', text: 'link' },
  { type: 'removeHyperlink' },
  { type: 'insertBreak', kind: 'line' },
  { type: 'insertBookmark', name: 'mark' },
  { type: 'insertNote', noteKind: 'footnote' },
  { type: 'splitParagraph' },
] as EditorCommand[];

interface Scenario {
  readonly body: string;
  readonly range: readonly [number, number];
  readonly settings?: string;
  readonly mode?: 'view';
  readonly policy?: boolean;
  readonly suggest?: boolean;
  readonly preview?: boolean;
}

const SCENARIOS: Record<string, Scenario> = {
  'a range in a locked inline control': { body: INLINE, range: [8, 13] },
  'a caret in a locked inline control': { body: INLINE, range: [10, 10] },
  'a range in a locked block control': { body: BLOCK, range: [0, 6] },
  'a caret in a link in a locked block control': { body: LINKED, range: [3, 3] },
  'a locked inline control with formatting allowed': { body: INLINE, range: [8, 13], policy: true },
  'a locked block control with formatting allowed': { body: BLOCK, range: [0, 6], policy: true },
  'suggesting in a locked inline control with formatting allowed': {
    body: INLINE,
    range: [8, 13],
    policy: true,
    suggest: true,
  },
  'a caret at the start edge of a locked control': { body: INLINE, range: [6, 6] },
  'a caret at the end edge of a locked control': { body: INLINE, range: [18, 18] },
  'a range that ends at a locked control': { body: INLINE, range: [0, 6] },
  'a range over a whole locked control': { body: INLINE, range: [6, 18] },
  'a range in a data-bound inline control': { body: BOUND_INLINE, range: [8, 13] },
  'a caret in a data-bound inline control': { body: BOUND_INLINE, range: [10, 10] },
  'a range in a data-bound block control': { body: BOUND_BLOCK, range: [0, 5] },
  'a caret in a data-bound block control': { body: BOUND_BLOCK, range: [3, 3] },
  'a caret at the edge of a data-bound control': { body: BOUND_INLINE, range: [6, 6] },
  'a range over a whole data-bound control': { body: BOUND_INLINE, range: [6, 17] },
  'viewing mode': { body: PLAIN, range: [0, 5], mode: 'view' },
  'read-only protection': {
    body: PLAIN,
    range: [0, 5],
    settings: '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>',
  },
  'comments protection': {
    body: PLAIN,
    range: [0, 5],
    settings: '<w:documentProtection w:edit="comments" w:enforcement="1"/>',
  },
  'forms protection': {
    body: PLAIN,
    range: [0, 5],
    settings: '<w:documentProtection w:edit="forms" w:enforcement="1"/>',
  },
  'tracked changes protection': {
    body: PLAIN,
    range: [0, 5],
    settings: '<w:documentProtection w:edit="trackedChanges" w:enforcement="1"/>',
  },
  'an open preview': { body: PLAIN, range: [0, 5], preview: true },
  'plain text': { body: PLAIN, range: [0, 5] },
};

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo();
});

function mount(scenario: Scenario): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: docx(scenario.body, scenario.settings),
    author: 'Reviewer',
    modules: [stubReviewModule()],
    ...(scenario.mode ? { mode: scenario.mode } : {}),
    ...(scenario.policy ? { contentLockPolicy: { allowFormattingInLockedContent: true } } : {}),
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  const ids = editor.surface.session.paragraphIds();
  editor.surface.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 0 },
    head: { paragraphId: ids[0]!, offset: 6 },
  });
  editor.exec({ type: 'copyFormatting' });
  if (scenario.suggest) editor.exec({ type: 'setEditingMode', mode: 'suggesting' });
  const [start, end] = scenario.range;
  editor.surface.setSelection({
    anchor: { paragraphId: ids[1]!, offset: start },
    head: { paragraphId: ids[1]!, offset: end },
  });
  if (scenario.preview) setPreviewWriteGuard(container, true);
  cleanup.push(() => {
    setPreviewWriteGuard(container, false);
    editor.destroy();
    container.remove();
  });
  return editor;
}

/** Commands whose success at a caret arms a format or changes nothing by design. */
function noOpAllowed(command: EditorCommand, scenario: Scenario): boolean {
  const caret = scenario.range[0] === scenario.range[1];
  if (command.type === 'clearFormatting') return true;
  return caret && ['toggleMark', 'setMarkAttr', 'increaseFontSize'].includes(command.type);
}

describe('can and exec agree', () => {
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    test(name, () => {
      for (const command of [...FORMAT_COMMANDS, ...CONTENT_COMMANDS]) {
        const editor = mount(scenario);
        const before = editor.surface!.session.packageRevision();
        const can = editor.can(command);
        const result = editor.exec(command);
        const changed = editor.surface!.session.packageRevision() !== before;
        const label = `${command.type} ${JSON.stringify(command)}`;
        expect({ label, can: can.ok }).toEqual({ label, can: result.ok });
        if (!can.ok && !result.ok)
          expect({ label, code: can.code }).toEqual({ label, code: result.code });
        if (result.ok && !noOpAllowed(command, scenario)) {
          expect({ label, changed }).toEqual({ label, changed: true });
        }
      }
    });
  }
});

describe('data-bound content refusals', () => {
  // `dataBinding` (XML Mapping), ECMA-376 §17.5.2.6: the content mirrors a custom XML node.
  // The reason is the store's own sentence for a bound write (#2338), so `lastRejection`
  // and `snapshot().writeLock` use the same words.
  const bound = { ok: false, code: 'locked', reason: 'this content is bound to data' };

  test('text, paste, and run formatting are refused with the binding as the reason', () => {
    const commands = [
      { type: 'insertText', text: 'x' },
      { type: 'paste', text: 'x' },
      { type: 'deleteText' },
      { type: 'toggleMark', mark: 'bold' },
    ] as EditorCommand[];
    for (const command of commands) {
      const editor = mount(SCENARIOS['a range in a data-bound block control']!);
      expect(editor.can(command)).toEqual(bound);
      expect(editor.exec(command)).toEqual(bound);
    }
  });

  test('paragraph formatting in a data-bound control stays allowed', () => {
    const editor = mount(SCENARIOS['a range in a data-bound block control']!);
    expect(editor.can({ type: 'setAlignment', align: 'center' })).toEqual({ ok: true });
    expect(editor.exec({ type: 'setAlignment', align: 'center' })).toMatchObject({ ok: true });
  });

  test('typing at the edge of a data-bound inline control lands outside it', () => {
    const editor = mount(SCENARIOS['a caret at the edge of a data-bound control']!);
    expect(editor.can({ type: 'insertText', text: 'x' })).toEqual({ ok: true });
    expect(editor.exec({ type: 'insertText', text: 'x' })).toEqual({ ok: true, changed: true });
  });
});

describe('locked content refusals', () => {
  test('paste formatting is refused in a locked control, with the lock as the reason', () => {
    const editor = mount(SCENARIOS['a range in a locked inline control']!);
    const refusal = { ok: false, code: 'locked', reason: 'this content is locked' };
    expect(editor.can({ type: 'pasteFormatting' })).toEqual(refusal);
    expect(editor.exec({ type: 'pasteFormatting' })).toEqual(refusal);
  });

  test('paste formatting at a caret on a control edge is judged on the word it paints', () => {
    // The word after the caret is inside the control, so the paint would write locked text.
    const editor = mount(SCENARIOS['a caret at the start edge of a locked control']!);
    expect(editor.can({ type: 'pasteFormatting' })).toMatchObject({ ok: false, code: 'locked' });
  });

  test('paste formatting passes a lock when the host allows formatting there', () => {
    const editor = mount(SCENARIOS['a locked inline control with formatting allowed']!);
    expect(editor.can({ type: 'pasteFormatting' })).toEqual({ ok: true });
    expect(editor.exec({ type: 'pasteFormatting' })).toEqual({ ok: true, changed: true });
  });

  test('a content edit is refused in locked content even when formatting is allowed', () => {
    const editor = mount(SCENARIOS['a locked inline control with formatting allowed']!);
    for (const command of CONTENT_COMMANDS.filter((c) => c.type !== 'removeHyperlink')) {
      expect(editor.can(command)).toEqual({
        ok: false,
        code: 'locked',
        reason: 'this content is locked',
      });
    }
  });

  test('text typed at the edge of a locked control lands outside it', () => {
    for (const offset of [6, 18]) {
      const editor = mount({ body: INLINE, range: [offset, offset] });
      expect(editor.can({ type: 'insertText', text: 'x' })).toEqual({ ok: true });
      expect(editor.exec({ type: 'insertText', text: 'x' })).toEqual({ ok: true, changed: true });
    }
  });

  test('a removal that covers a whole contentLocked control deletes it', () => {
    // `contentLocked` lets the control be deleted in its entirety, and only so.
    for (const type of ['deleteText', 'cut'] as const) {
      const editor = mount({ body: INLINE, range: [6, 18] });
      expect(editor.can({ type })).toEqual({ ok: true });
      expect(editor.exec({ type })).toEqual({ ok: true, changed: true });
    }
    // Typing over it replaces the control with the typed text (#2402).
    const typedOver = mount({ body: INLINE, range: [6, 18] });
    expect(typedOver.can({ type: 'insertText', text: 'x' })).toEqual({ ok: true });
    expect(typedOver.exec({ type: 'insertText', text: 'x' })).toEqual({ ok: true, changed: true });
  });

  test('a removal that covers a whole sdtContentLocked control is refused', () => {
    const body = INLINE.replace('contentLocked', 'sdtContentLocked');
    const editor = mount({ body, range: [6, 18] });
    const refusal = { ok: false, code: 'locked', reason: 'this content is locked' };
    expect(editor.can({ type: 'deleteText' })).toEqual(refusal);
    expect(editor.exec({ type: 'deleteText' })).toEqual(refusal);
  });

  test('a section break in a locked or bound inline control is refused by can() and exec()', () => {
    // A lock is a refusal, not a wrong call: `locked`, so the refusal notice says why.
    const refusal = {
      ok: false,
      code: 'locked',
      reason: 'a section break cannot be inserted in locked or linked content',
    };
    for (const body of [INLINE, BOUND_INLINE]) {
      for (const kind of ['section', 'sectionContinuous'] as const) {
        const editor = mount({ body, range: [10, 10] });
        expect(editor.can({ type: 'insertBreak', kind })).toEqual(refusal);
        expect(editor.exec({ type: 'insertBreak', kind })).toEqual(refusal);
      }
    }
    // At the control's edge the mark lands outside it.
    const edge = mount({ body: INLINE, range: [6, 6] });
    expect(edge.can({ type: 'insertBreak', kind: 'section' })).toEqual({ ok: true });
  });

  test('remove link is refused where there is no link', () => {
    const editor = mount(SCENARIOS['plain text']!);
    const refusal = {
      ok: false,
      code: 'notFound',
      reason: 'there is no hyperlink at the selection',
    };
    expect(editor.can({ type: 'removeHyperlink' })).toEqual(refusal);
    expect(editor.exec({ type: 'removeHyperlink' })).toEqual(refusal);
  });
});
