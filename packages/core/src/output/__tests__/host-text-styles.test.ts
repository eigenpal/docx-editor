// The painted document must not take text styles from the host page (#2223). Layout measures
// every run at the document's own formatting, so an inherited host weight, spacing, or case
// moved the painted glyphs away from the caret and highlights.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '@docx-editor.dev/core/layout';
import { DEFAULT_CANVAS_FONT_STACK } from '../../layout/canvas-measurer.ts';
import type { StyleSpanRecord } from '../../layout/semantic-records.ts';
import { elevenPointDefaults } from '../../layout/__tests__/fixtures/eleven-point-defaults.ts';
import { paintSemanticLayout } from '../semantic-paint.ts';
import { browserBoldWideningPx } from '../synthetic-bold-widening.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

function layoutOf(body: string) {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}" xmlns:m="${M}"><w:body>${body}</w:body></w:document>`,
    {
      name: '/word/document.xml',
      contentType: 'app/xml',
    }
  );
  if (!read.ok) throw new Error(read.reason);
  return layoutSemanticDocument(read.part, 1, {
    measurer: createFixedMeasurer(6, 14),
    styleCascade: elevenPointDefaults(),
  });
}

/** A host that sets every inherited text property that moved painted text in a browser. */
function hostileHost(): HTMLElement {
  const host = document.createElement('div');
  host.style.cssText =
    'font-weight: 700; font-style: italic; font-stretch: condensed; font-variant: small-caps;' +
    ' letter-spacing: 3px; word-spacing: 9px; text-transform: uppercase; text-indent: 40px;' +
    ' line-height: 3; text-shadow: 1px 1px red; text-align: right;';
  document.body.append(host);
  return host;
}

function runText(container: HTMLElement, text: string): HTMLElement {
  const span = [...container.querySelectorAll<HTMLElement>('.layout-run-text')].find(
    (candidate) => candidate.textContent === text
  );
  if (!span) throw new Error(`no painted run for ${text}`);
  return span;
}

const FORMATTED =
  '<w:p><w:r><w:t>plain</w:t></w:r>' +
  '<w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r>' +
  '<w:r><w:rPr><w:i/></w:rPr><w:t>italic</w:t></w:r>' +
  '<w:r><w:rPr><w:caps/></w:rPr><w:t>caps</w:t></w:r>' +
  '<w:r><w:rPr><w:spacing w:val="40"/></w:rPr><w:t>spaced</w:t></w:r></w:p>';

describe('host page text styles', () => {
  test('each painted page resets the inherited text properties layout does not measure', () => {
    const host = hostileHost();
    const container = document.createElement('div');
    host.append(container);
    try {
      paintSemanticLayout(container, layoutOf(FORMATTED), { scale: 1 });
      const page = container.querySelector<HTMLElement>('.docx-page')!;
      const computed = getComputedStyle(page);
      expect(computed.fontWeight).toBe('400');
      expect(computed.fontStyle).toBe('normal');
      expect(computed.fontStretch).toBe('normal');
      expect(computed.fontVariant).toBe('normal');
      expect(computed.textTransform).toBe('none');
      expect(computed.textIndent).toBe('0px');
      expect(computed.textAlign).toBe('start');
      expect(computed.textShadow).toBe('none');
      // happy-dom ignores `line-height: normal`, so only assert the host value is gone.
      expect(computed.letterSpacing).toBe('0px');
      expect(computed.wordSpacing).toBe('0px');
      expect(computed.lineHeight).not.toBe('3');
    } finally {
      host.remove();
    }
  });

  test('runs keep only the formatting the document gives them', () => {
    const host = hostileHost();
    const container = document.createElement('div');
    host.append(container);
    try {
      paintSemanticLayout(container, layoutOf(FORMATTED), { scale: 1 });
      const plain = getComputedStyle(runText(container, 'plain'));
      expect(plain.fontWeight).toBe('normal');
      expect(plain.fontStyle).toBe('normal');
      expect(plain.textTransform).toBe('none');
      expect(plain.textIndent).toBe('0px');
      expect(getComputedStyle(runText(container, 'bold')).fontWeight).toBe('bold');
      expect(getComputedStyle(runText(container, 'bold')).fontStyle).toBe('normal');
      expect(getComputedStyle(runText(container, 'italic')).fontStyle).toBe('italic');
      expect(getComputedStyle(runText(container, 'italic')).fontWeight).toBe('normal');
      expect(getComputedStyle(runText(container, 'caps')).textTransform).toBe('uppercase');
      expect(runText(container, 'spaced').style.letterSpacing).toBe('2px');
    } finally {
      host.remove();
    }
  });

  test('a host rule that selects spans directly does not change a run weight or style', () => {
    const rule = document.createElement('style');
    rule.textContent =
      'span { font-weight: 900; font-style: oblique; text-transform: uppercase;' +
      ' font-variant: small-caps; }';
    document.head.append(rule);
    const container = document.createElement('div');
    document.body.append(container);
    try {
      paintSemanticLayout(container, layoutOf(FORMATTED), { scale: 1 });
      const plain = getComputedStyle(runText(container, 'plain'));
      expect(plain.fontWeight).toBe('normal');
      expect(plain.fontStyle).toBe('normal');
      expect(plain.textTransform).toBe('none');
      expect(plain.fontVariant).toBe('normal');
      expect(getComputedStyle(runText(container, 'bold')).fontWeight).toBe('bold');
      expect(getComputedStyle(runText(container, 'caps')).textTransform).toBe('uppercase');
      expect(runText(container, 'spaced').style.letterSpacing).toBe('2px');
    } finally {
      container.remove();
      rule.remove();
    }
  });

  test('a host rule that selects painted elements directly does not respace text (#2224)', () => {
    const body =
      '<w:p><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="4000"/></w:tabs></w:pPr>' +
      '<w:r><w:t xml:space="preserve">plain words </w:t></w:r>' +
      '<w:r><w:rPr><w:spacing w:val="40"/></w:rPr><w:t>spaced</w:t></w:r>' +
      '<w:r><w:tab/></w:r><w:r><w:t>9</w:t></w:r></w:p>';
    const rule = document.createElement('style');
    rule.textContent =
      'span, div { letter-spacing: 3px; word-spacing: 9px; text-indent: 40px; text-align: right;' +
      ' font-stretch: condensed; white-space: normal; padding: 0 4px; border: 2px solid red; }';
    document.head.append(rule);
    const container = document.createElement('div');
    document.body.append(container);
    try {
      paintSemanticLayout(container, layoutOf(body), { scale: 1 });
      // One engine sheet, adopted once however often the document paints.
      paintSemanticLayout(container, layoutOf(body), { scale: 1 });
      const engine = document.adoptedStyleSheets.filter((sheet) =>
        [...sheet.cssRules].some((cssRule) => cssRule.cssText.includes('docx-host-guard'))
      );
      expect(engine).toHaveLength(1);
      // happy-dom resolves `inherit` against the host rule, so check the elements that state
      // values: the runs, the leader glyphs, and the line.
      const measured = [
        ...container.querySelectorAll<HTMLElement>('.layout-run-text'),
        ...container.querySelectorAll<HTMLElement>('.docx-tab-leader > span'),
      ];
      expect(measured.length).toBeGreaterThan(3);
      for (const element of measured) {
        const computed = getComputedStyle(element);
        expect(computed.wordSpacing).toBe('0px');
        expect(computed.textIndent).toBe('0px');
        expect(computed.fontStretch).toBe('normal');
        expect(computed.paddingLeft).toBe('0px');
        expect(computed.borderLeftStyle).toBe('none');
        if (element.textContent !== 'spaced' && !element.parentElement?.matches('.docx-tab-leader'))
          expect(computed.letterSpacing).toBe('0px');
      }
      // A value the run sets itself still wins over the engine sheet.
      expect(getComputedStyle(runText(container, 'spaced')).letterSpacing).toBe('2px');
      const line = getComputedStyle(container.querySelector<HTMLElement>('.docx-line')!);
      expect(line.textIndent).toBe('0px');
      expect(line.textAlign).toBe('start');
    } finally {
      container.remove();
      rule.remove();
    }
  });

  test('measured text without model offsets takes the same values as a run', () => {
    // A positional tab paints a tab glyph over a zero-width range, so it has no `data-start`.
    const body =
      '<w:p><w:r><w:t>Left</w:t></w:r><w:r><w:ptab w:relativeTo="margin" w:alignment="right"' +
      ' w:leader="none"/></w:r><w:r><w:t>Right</w:t></w:r></w:p>';
    const rule = document.createElement('style');
    rule.textContent = 'span { padding: 0 5px; margin: 0 4px; letter-spacing: 3px; }';
    document.head.append(rule);
    const container = document.createElement('div');
    document.body.append(container);
    try {
      paintSemanticLayout(container, layoutOf(body), { scale: 1 });
      const unaddressed = [
        ...container.querySelectorAll<HTMLElement>('.docx-line > span:not([data-start])'),
      ].filter((element) => element.dataset.docxMarker === undefined);
      expect(unaddressed.length).toBeGreaterThan(0);
      for (const element of unaddressed) {
        const computed = getComputedStyle(element);
        expect(computed.paddingLeft).toBe('0px');
        expect(computed.marginRight).toBe('0px');
        expect(computed.letterSpacing).toBe('0px');
      }
    } finally {
      container.remove();
      rule.remove();
    }
  });

  test('a host that replaces the adopted sheets gets the engine sheet back on the next paint', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const engineSheets = () =>
      document.adoptedStyleSheets.filter((sheet) =>
        [...sheet.cssRules].some((cssRule) => cssRule.cssText.includes('docx-host-guard'))
      );
    try {
      paintSemanticLayout(container, layoutOf(FORMATTED), { scale: 1 });
      expect(engineSheets()).toHaveLength(1);
      document.adoptedStyleSheets = [];
      paintSemanticLayout(container, layoutOf(FORMATTED), { scale: 1 });
      expect(engineSheets()).toHaveLength(1);
    } finally {
      container.remove();
    }
  });

  test('a page painted inside a shadow root gets the engine sheet there too', () => {
    const host = document.createElement('div');
    document.body.append(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const container = document.createElement('div');
    shadow.append(container);
    try {
      paintSemanticLayout(container, layoutOf(FORMATTED), { scale: 1 });
      const engine = shadow.adoptedStyleSheets.filter((sheet) =>
        [...sheet.cssRules].some((cssRule) => cssRule.cssText.includes('docx-host-guard'))
      );
      expect(engine).toHaveLength(1);
    } finally {
      host.remove();
    }
  });

  test('a run without a font family states the face layout measured it in', () => {
    const read = readOoxmlPart(
      `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>bare</w:t></w:r></w:p></w:body></w:document>`,
      { name: '/word/document.xml', contentType: 'app/xml' }
    );
    if (!read.ok) throw new Error(read.reason);
    const layout = layoutSemanticDocument(read.part, 1, { measurer: createFixedMeasurer(6, 14) });
    const rule = document.createElement('style');
    rule.textContent = 'span { font-family: "Host Face"; }';
    document.head.append(rule);
    const container = document.createElement('div');
    document.body.append(container);
    try {
      paintSemanticLayout(container, layout, { scale: 1 });
      expect(getComputedStyle(runText(container, 'bare')).fontFamily).toBe(
        DEFAULT_CANVAS_FONT_STACK
      );
    } finally {
      container.remove();
      rule.remove();
    }
  });

  test('tab leaders take no host weight, style, or case', () => {
    const leader =
      '<w:p><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="4000"/></w:tabs></w:pPr>' +
      '<w:r><w:t>Leader</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>9</w:t></w:r></w:p>';
    const host = hostileHost();
    const container = document.createElement('div');
    host.append(container);
    try {
      paintSemanticLayout(container, layoutOf(leader), { scale: 1 });
      const page = container.querySelector<HTMLElement>('.docx-page')!;
      for (const element of page.querySelectorAll<HTMLElement>('span')) {
        const computed = getComputedStyle(element);
        expect(['normal', '400']).toContain(computed.fontWeight);
        expect(computed.fontStyle).toBe('normal');
        expect(computed.textTransform).toBe('none');
      }
    } finally {
      host.remove();
    }
  });

  test('a page left unbuilt carries the same reset, so building it later changes nothing', () => {
    const container = document.createElement('div');
    const breaks = '<w:p><w:r><w:t>a</w:t></w:r><w:r><w:br w:type="page"/></w:r></w:p>';
    paintSemanticLayout(container, layoutOf(breaks + breaks), {
      scale: 1,
      materialize: new Set([0]),
    });
    const shells = [...container.querySelectorAll<HTMLElement>('.docx-page')].filter(
      (page) => page.dataset.materialized === 'false'
    );
    expect(shells.length).toBeGreaterThan(0);
    for (const shell of shells) {
      expect(shell.style.getPropertyValue('font-weight')).toBe('400');
      expect(shell.style.getPropertyValue('text-transform')).toBe('none');
    }
  });

  test('the bold widening probe on the host body takes the same reset', () => {
    const probes: HTMLElement[] = [];
    const body = document.body;
    const append = body.append.bind(body);
    body.append = (...nodes: (Node | string)[]) => {
      for (const node of nodes) if (node instanceof HTMLElement) probes.push(node);
      append(...nodes);
    };
    body.style.textTransform = 'uppercase';
    body.style.letterSpacing = '4px';
    try {
      const element = document.createElement('span');
      element.style.fontSize = '15px';
      element.style.fontFamily = 'Host Reset Probe Face';
      browserBoldWideningPx(element, { text: 'Probe' } as unknown as StyleSpanRecord);
      expect(probes.length).toBeGreaterThan(0);
      for (const probe of probes) {
        expect(probe.style.getPropertyValue('text-transform')).toBe('none');
        expect(probe.style.getPropertyValue('word-spacing')).toBe('0px');
        expect(probe.style.getPropertyValue('text-rendering')).toBe('geometricPrecision');
        expect(probe.style.getPropertyValue('text-indent')).toBe('0px');
      }
    } finally {
      body.append = append;
      body.style.textTransform = '';
      body.style.letterSpacing = '';
    }
  });
});
