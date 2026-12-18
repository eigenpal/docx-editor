// A measurement update that keeps the layout still replaces the measurer everywhere.
//
// A font answer that changes no face of the laid-out text keeps the producer, and the surface
// keeps its layout (`laid-out-font-reuse.ts`). The editor then releases the shaping of the
// measurer before it. Headers and footers lay out through their own source, which holds a
// measurer: it must measure with the new one, never with the released one. A paused layout pass
// also holds the measurer it started with, so it finishes before the update.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createFixedMeasurer, type TextMeasurer } from '../../layout/index.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { docx, paragraph, putCaret } from './paginated-surface-fixtures.ts';
import { setDeferredLayoutForTest } from '../surface-deferred-layout.ts';
import { laidOutFontFacesOf, updateSurfaceMeasurement } from '../surface-measurement.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** Three pages of body paragraphs and a header with a PAGE field (ECMA-376 Part 1 §17.16.5.44). */
function documentWithHeader(pageHeight = 15840, field = 'PAGE'): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/header" Target="header1.xml"/></Relationships>`
    ),
    'word/header1.xml': strToU8(
      `<w:hdr xmlns:w="${W}"><w:p><w:r><w:t xml:space="preserve">Sheet </w:t></w:r><w:fldSimple w:instr="${field}"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p></w:hdr>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${'<w:p><w:r><w:t>Body text</w:t></w:r></w:p>'.repeat(120)}` +
        `<w:sectPr><w:headerReference w:type="default" r:id="rId1"/><w:pgSz w:w="12240" w:h="${pageHeight}"/>` +
        '<w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>'
    ),
  });
}

/** A fixed measurer that fails once its shaping is released, as a real one does. */
function releasable(): { readonly measurer: TextMeasurer; release(): void; used(): number } {
  const fixed = createFixedMeasurer();
  let released = false;
  let usedAfterRelease = 0;
  const guard = (): void => {
    if (released) usedAfterRelease += 1;
  };
  return {
    measurer: {
      measure: (text, style) => (guard(), fixed.measure(text, style)),
      lineMetrics: (style, text) => (guard(), fixed.lineMetrics(style, text)),
    },
    release: () => (released = true),
    used: () => usedAfterRelease,
  };
}

// PAGE (§17.16.5.44) updates a new page. NUMPAGES (§17.16.5.42) also
// updates w:fldSimple (CT_SimpleField, §17.16.19) on retained header pages.
test.each(['PAGE', 'NUMPAGES'])(
  '%s measures with the new measurer after an update that keeps the layout',
  (field) => {
    const container = document.createElement('div');
    const first = releasable();
    const result = mountPaginatedSurface(container, documentWithHeader(15840, field), {
      scale: 1,
      measurer: first.measurer,
      producer: 'shaped:one',
    });
    if (!result.ok) throw new Error(result.reason);
    const { surface } = result;
    try {
      const layout = surface.layout();
      updateSurfaceMeasurement(surface, {
        measurer: releasable().measurer,
        producer: 'shaped:one',
        fontAlias: undefined,
        defaultFontFamily: undefined,
      });
      first.release();
      expect(surface.layout()).toBe(layout);

      // An edit after the update is an incremental pass: the earlier pages stay.
      const paragraphId = surface.session.paragraphIds()[100]!;
      surface.setSelection({
        anchor: { paragraphId, offset: 4 },
        head: { paragraphId, offset: 4 },
      });
      surface.type('x');
      surface.flushPendingInput();
      expect(surface.state().perf.fullPasses).toBe(1);
      expect(surface.layout().pages[0]).toBe(layout.pages[0]);

      // A page break adds a sheet, whose header shows another page number and lays out again.
      const pages = layout.pages.length;
      surface.insertPageBreak();
      surface.flushPendingInput();
      expect(surface.layout().pages.length).toBe(pages + 1);
      expect(first.used()).toBe(0);
    } finally {
      surface.destroy();
    }
  }
);

test('a new producer can return to a measurer that a retained header used before', () => {
  const container = document.createElement('div');
  const first = releasable();
  const second = releasable();
  const result = mountPaginatedSurface(container, documentWithHeader(15840, 'NUMPAGES'), {
    scale: 1,
    measurer: first.measurer,
    producer: 'shaped:one',
  });
  if (!result.ok) throw new Error(result.reason);
  const { surface } = result;
  try {
    const defaults = { fontAlias: undefined, defaultFontFamily: undefined };
    updateSurfaceMeasurement(surface, {
      ...defaults,
      measurer: second.measurer,
      producer: 'shaped:one',
    });
    updateSurfaceMeasurement(surface, {
      ...defaults,
      measurer: first.measurer,
      producer: 'shaped:two',
    });
    second.release();
    const pages = surface.layout().pages.length;
    const point = { paragraphId: surface.session.paragraphIds()[100]!, offset: 4 };
    surface.setSelection({ anchor: point, head: point });
    surface.insertPageBreak();
    surface.flushPendingInput();
    expect(surface.layout().pages.length).toBe(pages + 1);
    expect(second.used()).toBe(0);
  } finally {
    surface.destroy();
  }
});

test('a paused background pass finishes before the faces of the layout are read', async () => {
  // Short pages and a one-page screen leave the later pages of an edit to a background pass.
  const restore = setDeferredLayoutForTest(1, 0);
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 1000 });
  const container = document.createElement('div');
  scroller.append(container);
  document.body.append(scroller);
  const first = releasable();
  const result = mountPaginatedSurface(container, documentWithHeader(4000), {
    scale: 1,
    measurer: first.measurer,
    producer: 'shaped:one',
  });
  if (!result.ok) throw new Error(result.reason);
  const { surface } = result;
  try {
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: 4 },
      head: { paragraphId, offset: 4 },
    });
    surface.splitParagraph();
    expect(container.hasAttribute('data-docx-layout-pending')).toBe(true);

    // The editor reads the faces, then installs the new measurer and releases the old one.
    laidOutFontFacesOf(surface);
    expect(container.hasAttribute('data-docx-layout-pending')).toBe(false);
    updateSurfaceMeasurement(surface, {
      measurer: releasable().measurer,
      producer: 'shaped:one',
      fontAlias: undefined,
      defaultFontFamily: undefined,
    });
    first.release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(first.used()).toBe(0);
  } finally {
    surface.destroy();
    scroller.remove();
    restore();
  }
});

test('vertical navigation uses the replacement measurer at the time of the key press', () => {
  const first = createFixedMeasurer(3);
  let reads = 0;
  const opened = mountPaginatedSurface(
    document.createElement('div'),
    docx(paragraph('aaaaaaaaaa') + paragraph('bbbbbbbbbb') + '<w:sectPr/>'),
    {
      measurer: {
        ...first,
        measure(text, style) {
          reads++;
          return first.measure(text, style) * (text.includes('b') ? 4 : 1);
        },
      },
    }
  );
  if (!opened.ok) throw new Error(opened.reason);
  const surface = opened.surface;
  try {
    updateSurfaceMeasurement(surface, { measurer: createFixedMeasurer(12) });
    putCaret(surface, 5);
    reads = 0;
    surface.navigate('down');
    expect(surface.state().selection.head.offset).toBe(5);
    expect(reads).toBe(0);
  } finally {
    surface.destroy();
  }
});
