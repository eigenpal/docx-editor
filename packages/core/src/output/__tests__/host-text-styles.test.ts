// The painted document must not take text styles from the host page (#2223). Layout measures
// every run at the document's own formatting, so an inherited host weight, spacing, or case
// moved the painted glyphs away from the caret and highlights.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '@docx-editor.dev/core/layout';
import type { StyleSpanRecord } from '../../layout/semantic-records.ts';
import { elevenPointDefaults } from '../../layout/__tests__/fixtures/eleven-point-defaults.ts';
import { paintSemanticLayout } from '../semantic-paint.ts';
import { MEASURED_TEXT_PROPERTIES } from '../page-host-isolation.ts';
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
      '<w:r><w:rPr><w:u w:val="single"/><w:strike/></w:rPr><w:t>decorated</w:t></w:r>' +
      '<w:r><w:tab/></w:r><w:r><w:t>9</w:t></w:r></w:p>' +
      '<w:p><m:oMath><m:f><m:num><m:r><m:t>ab</m:t></m:r></m:num>' +
      '<m:den><m:r><m:t>c</m:t></m:r></m:den></m:f></m:oMath></w:p>';
    const rule = document.createElement('style');
    rule.textContent =
      '* { letter-spacing: 3px; word-spacing: 9px; text-indent: 40px; text-align: right;' +
      ' font-stretch: condensed; font-feature-settings: "liga" 0; writing-mode: vertical-rl; }';
    document.head.append(rule);
    const container = document.createElement('div');
    document.body.append(container);
    try {
      paintSemanticLayout(container, layoutOf(body), { scale: 1 });
      const holders = [...container.querySelectorAll<HTMLElement>('.docx-line *')].filter(
        (element) =>
          [...element.childNodes].some(
            (node) => node.nodeType === node.TEXT_NODE && node.textContent !== ''
          )
      );
      // Runs, decoration layers, the tab leader, and the equation parts all hold text.
      expect(holders.length).toBeGreaterThan(5);
      expect(container.querySelector('[data-docx-deco="strike"]')).not.toBeNull();
      expect(container.querySelector('.docx-equation-text')).not.toBeNull();
      // happy-dom resolves `inherit` against the host rule and drops `-webkit-` properties, so
      // read what paint wrote. Every text holder states each measured property inline, and an
      // `inherit` chain ends in a stated value on a run inside the line, never on the line or
      // the page that a host rule could reach through inheritance.
      const measured = MEASURED_TEXT_PROPERTIES.map(([property]) => property).filter(
        (property) => !property.startsWith('-webkit-')
      );
      for (const element of holders)
        for (const property of measured) {
          let owner: HTMLElement | null = element;
          while (owner && owner.style.getPropertyValue(property) === 'inherit')
            owner = owner.parentElement;
          expect([property, owner?.style.getPropertyValue(property) ?? '']).not.toEqual([
            property,
            '',
          ]);
          expect(owner?.classList.contains('docx-line')).toBe(false);
          expect(owner?.closest('.docx-line')).not.toBeNull();
        }
      const plain = container.querySelector<HTMLElement>('.layout-run-text')!;
      expect(plain.style.letterSpacing).toBe('0px');
      expect(plain.style.wordSpacing).toBe('0px');
      expect(plain.style.textIndent).toBe('0px');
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
