// A paint or a format command that changes nothing in the document records no undo step.
//
// Two lanes made an empty step. A paint at a collapsed caret arms the caret format, and that
// arming was recorded as a caret-format undo step. A write of the properties a run already
// carries rebuilt the part into the same tree, and the store published it as an edit.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { mount, putCaret } from './paginated-surface-fixtures.ts';
import type { PaginatedSurface } from '../paginated-surface.ts';

const BOLD = '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r></w:p>';
const PLAIN = '<w:p><w:r><w:t xml:space="preserve">plain text</w:t></w:r></w:p>';
const EMPTY = '<w:p/>';

const opened: ReturnType<typeof mount>[] = [];
afterEach(() => {
  for (const { surface, container } of opened.splice(0)) {
    surface.destroy();
    container.remove();
  }
});

function open(body: string): PaginatedSurface {
  const host = mount(body);
  opened.push(host);
  return host.surface;
}

function select(surface: PaginatedSurface, paragraph: number, from: number, to: number): void {
  const paragraphId = surface.session.paragraphIds()[paragraph]!;
  surface.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

const xmlOf = (surface: PaginatedSurface) => serializeOoxmlPart(surface.session.part());

describe('the format painter', () => {
  test('a click that only arms the caret records no undo step and stays armed', () => {
    const surface = open(BOLD + EMPTY);
    // Part of a word: a run-level capture.
    select(surface, 0, 0, 2);
    expect(surface.formatPainter.press()).toBe(true);
    const revision = surface.session.packageRevision();
    putCaret(surface, 0, 1);

    expect(surface.formatPainter.apply()).toBe('armed');

    expect(surface.session.packageRevision()).toBe(revision);
    expect(surface.state().canUndo).toBe(false);
    // The armed format is still there for the next characters typed.
    expect(surface.formatting().bold).toBe(true);
    expect(surface.formatPainter.state().mode).toBe('once');
    surface.type('x');
    expect(xmlOf(surface)).toMatch(/<w:b w:val="1"\/>[^]*<w:t>x<\/w:t>/);
  });

  test('painting a word that already has the format records no second undo step', () => {
    const surface = open(BOLD + PLAIN);
    select(surface, 0, 0, 4);
    surface.formatPainter.press();
    putCaret(surface, 1, 1);
    expect(surface.formatPainter.apply()).toBe('painted');
    const painted = xmlOf(surface);
    const revision = surface.session.packageRevision();

    surface.formatPainter.press();
    putCaret(surface, 1, 1);
    // The document takes the write; it only changes nothing. That is a paint, not a refusal,
    // and it spends a single-application arming.
    expect(surface.formatPainter.apply()).toBe('painted');
    expect(surface.formatPainter.state().mode).toBe('off');

    expect(xmlOf(surface)).toBe(painted);
    expect(surface.session.packageRevision()).toBe(revision);
    // One undo takes back the one paint that changed the document.
    surface.undo();
    expect(xmlOf(surface)).not.toContain('<w:b w:val="1"/>');
    expect(surface.state().canUndo).toBe(false);
  });
});

describe('a format command that changes nothing', () => {
  test('bold on text that is already bold records no undo step', () => {
    const surface = open(BOLD);
    select(surface, 0, 0, 4);
    expect(surface.setRunProperty('b')).toBeNull();
    const formatted = xmlOf(surface);
    const revision = surface.session.packageRevision();

    expect(surface.setRunProperty('b')).toBeNull();

    expect(xmlOf(surface)).toBe(formatted);
    expect(surface.session.packageRevision()).toBe(revision);
    surface.undo();
    expect(surface.state().canUndo).toBe(false);
  });

  test('clear formatting on plain text records no undo step', () => {
    const surface = open(PLAIN);
    select(surface, 0, 0, 5);
    surface.clearFormatting();
    expect(surface.state().canUndo).toBe(false);
  });
});
