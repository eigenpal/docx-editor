import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { moveByTabInTable } from '../surface-table-tab.ts';
import { paintRemoteSelections } from '../surface-remote-selection.ts';
import { boxTableDocx, drawingBoxRun, vmlBoxRun } from './textbox-table-fixture.ts';
import { mount, pointer } from './surface-pointer-harness.ts';
import { textboxStoriesInPart } from '../../store/package/textbox-stories.ts';

const NAMES = ['Before', 'A1', 'B1', 'A2', 'B2', 'After'] as const;
type Name = (typeof NAMES)[number];

function open(run: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: boxTableDocx(run) });
  const surface = editor.surface!;
  surface.layout();
  const ids = {} as Record<Name, string>;
  for (const name of NAMES) ids[name] = editor.findMatches(`X${name}`)[0]!.blockId;
  const nameOf = (id: string) => NAMES.find((name) => ids[name] === id) ?? id;
  const caret = (name: Name, offset: number) =>
    surface.setSelection({
      anchor: { paragraphId: ids[name], offset },
      head: { paragraphId: ids[name], offset },
    });
  const head = () => {
    const { head } = surface.state().selection;
    return `${nameOf(head.paragraphId)}@${head.offset}`;
  };
  const enter = () => surface.setActiveScope(editor.findMatches('XA1')[0]!.scope!);
  return {
    editor,
    surface,
    ids,
    caret,
    head,
    enter,
    destroy() {
      editor.destroy();
      container.remove();
    },
  };
}

const documentXml = async (bytes: ArrayBuffer | Uint8Array) =>
  strFromU8(unzipSync(new Uint8Array(bytes))['word/document.xml']!);

for (const [kind, run] of [
  ['DrawingML', drawingBoxRun()],
  ['VML', vmlBoxRun()],
] as const) {
  describe(`a table in a ${kind} text box`, () => {
    test('takes a caret, and typing in a cell edits that cell with undo', async () => {
      const t = open(run);
      try {
        expect(t.editor.findMatches('XA1')[0]!.scope?.kind).toBe('frame');
        expect(t.enter()).toBe(true);
        expect(t.surface.activeScope().kind).toBe('frame');
        t.caret('B1', 3);
        expect(t.editor.exec({ type: 'insertText', text: '+' }).ok).toBe(true);
        expect(t.editor.findMatches('XB1+')).toHaveLength(1);
        expect(t.surface.activeScope().kind).toBe('frame');
        const xml = await documentXml(await t.editor.save());
        // The text stays in its cell, inside the table, inside the box story.
        expect(xml).toMatch(
          /<w:txbxContent>.*<w:tbl>.*<w:tc>.*XA1.*<\/w:tc><w:tc>.*XB1\+.*<\/w:tc>.*<\/w:tbl>.*XAfter.*<\/w:txbxContent>/s
        );
        t.editor.exec({ type: 'undo' });
        expect(t.editor.findMatches('XB1+')).toHaveLength(0);
        expect(t.editor.findMatches('XB1')).toHaveLength(1);
        t.editor.exec({ type: 'redo' });
        expect(t.editor.findMatches('XB1+')).toHaveLength(1);
      } finally {
        t.destroy();
      }
    });

    test('Up and Down move between rows and around the table', () => {
      const t = open(run);
      try {
        expect(t.enter()).toBe(true);
        const press = (name: Name, offset: number, direction: 'up' | 'down') => {
          t.caret(name, offset);
          t.surface.navigate(direction);
          return t.head();
        };
        expect(press('A1', 1, 'down')).toBe('A2@1');
        expect(press('B2', 1, 'up')).toBe('B1@1');
        expect(press('A1', 1, 'up')).toMatch(/^Before@/);
        expect(press('B2', 1, 'down')).toMatch(/^After@/);
        expect(press('Before', 2, 'down')).toBe('A1@2');
        expect(press('After', 2, 'up')).toBe('A2@2');
      } finally {
        t.destroy();
      }
    });

    test('Tab and Shift+Tab select the next and previous cell, and Tab in the last cell adds a row', async () => {
      const t = open(run);
      try {
        expect(t.enter()).toBe(true);
        t.caret('A1', 3);
        expect(moveByTabInTable(t.surface, 'next')).toBe(true);
        expect(t.surface.selectedText()).toBe('XB1');
        expect(moveByTabInTable(t.surface, 'previous')).toBe(true);
        expect(t.surface.selectedText()).toBe('XA1');
        t.caret('B2', 3);
        expect(moveByTabInTable(t.surface, 'next')).toBe(true);
        expect(t.editor.exec({ type: 'insertText', text: 'XA3' }).ok).toBe(true);
        expect(t.surface.activeScope().kind).toBe('frame');
        const xml = await documentXml(await t.editor.save());
        expect(xml).toMatch(
          /<w:txbxContent>.*<w:tbl>(?:.*<w:tr[ >]){3}.*XA3.*<\/w:tbl>.*<\/w:txbxContent>/s
        );
        t.editor.exec({ type: 'undo' });
        t.editor.exec({ type: 'undo' });
        const restored = await documentXml(await t.editor.save());
        expect(restored.match(/<w:tr[ >]/g)).toHaveLength(2);
      } finally {
        t.destroy();
      }
    });
  });
}

test('a right-click on another cell of the box table moves the caret into that cell', () => {
  // The pointer harness pins the pages layer on screen; its body is the box's host paragraph.
  const mounted = mount(`<w:p><w:r><w:t>body</w:t></w:r>${drawingBoxRun()}</w:p>`);
  try {
    const { surface } = mounted;
    const layout = surface.layout();
    const drawing = layout.pages[0]!.anchoredDrawings![0]!;
    const story = drawing.textboxStory!;
    const table = story.fragments.find((block) => block.kind === 'table')!;
    const cell = table.kind === 'table' ? table.rows[1]!.cells[0]! : null;
    const target = cell?.blocks[0];
    if (!cell || target?.kind !== 'paragraph') throw new Error('no second-row cell');
    const boxStory = textboxStoriesInPart(surface.session.part())[0]!;
    const scope = {
      kind: 'frame' as const,
      id: boxStory.root.id,
      drawingNodeId: boxStory.drawingNodeId,
      hostParagraphId: boxStory.hostParagraphId,
    };
    expect(surface.setActiveScope(scope)).toBe(true);
    const first = (story.fragments.find((block) => block.kind === 'table') as typeof table).rows[0]!
      .cells[0]!.blocks[0]!;
    const firstId = first.kind === 'paragraph' ? first.paragraphId : '';
    surface.setSelection({
      anchor: { paragraphId: firstId, offset: 1 },
      head: { paragraphId: firstId, offset: 1 },
    });
    // A point inside the second row's first cell, in page-content coordinates.
    const x = drawing.x + story.contentOffset.x + cell.box.x + 4;
    const y = drawing.y + story.contentOffset.y + cell.box.y + cell.box.height / 2;
    const inside = mounted.container.querySelector(
      '.docx-drawing-textbox[data-docx-textbox-active="true"] .docx-drawing-textbox-content'
    )!;
    inside.dispatchEvent(pointer('pointerdown', x, y, { button: 2 }));
    expect(surface.state().selection.head.paragraphId).toBe(target.paragraphId);
  } finally {
    mounted.surface.destroy();
    mounted.container.remove();
  }
});

test('a remote caret in a cell of a box table paints inside that cell', () => {
  const t = open(drawingBoxRun());
  try {
    const layout = t.surface.layout();
    const drawing = layout.pages[0]!.anchoredDrawings![0]!;
    const story = drawing.textboxStory!;
    const table = story.fragments.find((block) => block.kind === 'table');
    if (table?.kind !== 'table') throw new Error('no table in the box');
    const cell = table.rows[1]!.cells[1]!;
    const at = { nodeId: t.ids.B2, paragraphId: '00000001', offset: 1 };
    const layer = document.createElement('div');
    paintRemoteSelections(
      layer,
      layout,
      [{ actorId: 'peer', name: 'Peer', anchor: at, head: at }],
      {
        scale: 1,
      }
    );
    const caret = layer.querySelector<HTMLElement>('.docx-remote-caret');
    expect(caret).not.toBeNull();
    const left = Number.parseFloat(caret!.style.left);
    const top = Number.parseFloat(caret!.style.top);
    // Painted carets measure from the page, so the content box origin comes first.
    const content = layout.pages[0]!.contentBox;
    const x = content.x + drawing.x + story.contentOffset.x + cell.box.x;
    const y = content.y + drawing.y + story.contentOffset.y + cell.box.y;
    expect(left).toBeGreaterThanOrEqual(x);
    expect(left).toBeLessThanOrEqual(x + cell.box.width);
    expect(top).toBeGreaterThanOrEqual(y - 1);
    expect(top).toBeLessThanOrEqual(y + cell.box.height);
  } finally {
    t.destroy();
  }
});
