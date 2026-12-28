// Task 9 fix round 1 — table chrome CSS token and property evidence.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';

const repositoryRoot = resolve(import.meta.dir, '../../../../..');
const cssPath = resolve(repositoryRoot, 'packages/core/src/styles/editor.css');

function tableChromeBlock(css: string): string {
  const start = css.indexOf('/* Table chrome — contextual border/fill controls (Task 9). */');
  const end = css.indexOf(
    '/* ============================================================================\n  * LAYOUT TABLE COLUMN RESIZE'
  );
  expect(start).toBeGreaterThanOrEqual(0);
  expect(end).toBeGreaterThan(start);
  return css.slice(start, end);
}

describe('table chrome stylesheet contract (Task 9 fix round 2)', () => {
  test('canonical --doc-destructive aliases resolve only through --doc-* tokens', () => {
    const css = readFileSync(cssPath, 'utf8');
    const root = postcss.parse(css, { from: cssPath });
    const aliases: Record<string, string> = {};
    root.walkRules((rule) => {
      if (rule.selector !== '.docx-editor') return;
      rule.walkDecls((decl) => {
        if (decl.prop === '--doc-destructive' || decl.prop === '--doc-destructive-hover-bg') {
          aliases[decl.prop] = decl.value.trim();
        }
      });
    });
    expect(aliases['--doc-destructive']).toBe('var(--doc-error)');
    expect(aliases['--doc-destructive-hover-bg']).toBe('var(--doc-error-bg)');
    for (const value of Object.values(aliases)) {
      expect(value).toMatch(/^var\(--doc-[a-z0-9-]+\)$/);
      expect(value).not.toMatch(/#[0-9a-f]{3,8}/i);
      expect(value).not.toMatch(/rgba?\(/);
    }
  });

  test('table chrome block uses only --doc-* custom properties in var()', () => {
    const css = readFileSync(cssPath, 'utf8');
    const block = tableChromeBlock(css);
    const root = postcss.parse(block, { from: cssPath });
    const bad: string[] = [];
    root.walkDecls((decl) => {
      const matches = decl.value.matchAll(/var\(\s*(--[^,)]+)/g);
      for (const match of matches) {
        const name = match[1]!;
        if (!name.startsWith('--doc-')) bad.push(`${decl.prop}: var(${name})`);
      }
    });
    expect(bad).toEqual([]);
  });

  test('table chrome block declares focus, disabled, swatch, previews, responsive, motion, destructive', () => {
    const css = readFileSync(cssPath, 'utf8');
    const block = tableChromeBlock(css);
    const root = postcss.parse(block, { from: cssPath });
    const serialized = root.toString();
    for (const fragment of [
      ':focus-visible',
      ':disabled',
      '.docx-table-chrome__swatch',
      '.docx-table-line--single',
      '.docx-table-line--dashed',
      '.docx-table-line--dotted',
      '.docx-table-line--double',
      '.docx-table-line--triple',
      '.docx-table-line--thick',
      '@media (max-width: 640px)',
      '@media (prefers-reduced-motion: reduce)',
      '.docx-table-chrome__destructive-row',
    ]) {
      expect(serialized.includes(fragment), fragment).toBe(true);
    }
    expect(serialized).toMatch(/opacity:\s*0\.3/);
    expect(serialized).toMatch(/outline:\s*2px\s+solid\s+var\(--doc-primary\)/);
  });

  test('table menus overlay the toolbar instead of growing its flex row', () => {
    const css = readFileSync(cssPath, 'utf8');
    const root = postcss.parse(tableChromeBlock(css), { from: cssPath });
    const declarations = new Map<string, string>();
    root.walkRules('.docx-table-chrome__panel', (rule) => {
      rule.walkDecls((decl) => {
        declarations.set(decl.prop, decl.value.trim());
      });
    });
    expect(declarations.get('position')).toBe('absolute');
    expect(declarations.get('top')).toBe('calc(100% + 6px)');
    expect(declarations.get('inset-inline-end')).toBe('0');
    // The panel is ambient chrome, so it takes the chrome band rather than a
    // literal. The band ordering itself is covered by chrome-layering.test.ts.
    expect(declarations.get('z-index')).toBe('var(--doc-z-chrome)');
  });
});

/**
 * The declarations that win on an element with `classes` and ancestors with `ancestorClasses`,
 * from the rules whose selector is one compound of those classes, or a descendant pair. The
 * rules hold only class selectors, so specificity is the class count, then source order.
 */
function winningDeclarations(
  css: string,
  classes: readonly string[],
  ancestorClasses: readonly string[] = []
): Map<string, string> {
  const root = postcss.parse(css, { from: cssPath });
  const own = new Set(classes);
  const ancestors = new Set(ancestorClasses);
  const compound = (text: string, set: Set<string>): string[] | null => {
    const names = text.match(/^(\.[a-z0-9_-]+)+$/i) ? text.slice(1).split('.') : null;
    return names && names.every((name) => set.has(name)) ? names : null;
  };
  const found: Array<{ specificity: number; order: number; prop: string; value: string }> = [];
  let order = 0;
  root.walkRules((rule) => {
    if (rule.parent?.type !== 'root') return;
    for (const selector of rule.selectors) {
      const parts = selector.trim().split(/\s+/);
      const target = compound(parts.at(-1)!, own);
      if (!target) continue;
      const context = parts.slice(0, -1).map((part) => compound(part, ancestors));
      if (context.some((names) => !names)) continue;
      const specificity = target.length + context.reduce((sum, names) => sum + names!.length, 0);
      rule.walkDecls((decl) => {
        found.push({ specificity, order: order++, prop: decl.prop, value: decl.value.trim() });
      });
    }
  });
  found.sort((a, b) => a.specificity - b.specificity || a.order - b.order);
  return new Map(found.map((entry) => [entry.prop, entry.value]));
}

describe('table color popups (#2542)', () => {
  const POPUP = ['docx-toolbar__swatch-popup', 'docx-table-chrome__panel'];

  test('the popup anchors at one inline edge and takes the width of the grid', () => {
    const css = readFileSync(cssPath, 'utf8');
    for (const ancestors of [[], ['docx-toolbar__more-panel']]) {
      const winning = winningDeclarations(css, POPUP, ancestors);
      expect(winning.get('inset-inline-end'), ancestors.join()).toBe('0');
      expect(winning.get('inset-inline-start'), ancestors.join()).toBe('auto');
      expect(winning.get('width'), ancestors.join()).toBe('max-content');
      expect(winning.get('max-width'), ancestors.join()).toBe('calc(100vw - 16px)');
      // The physical insets would not follow a right-to-left interface.
      expect(winning.has('left') || winning.has('right'), ancestors.join()).toBe(false);
    }
  });

  test('the pickers open in the flow of the overflow panel, on a line of their own', () => {
    const css = readFileSync(cssPath, 'utf8');
    const popups = [POPUP, ['docx-toolbar__swatch-popup'], ['docx-table-chrome__panel']];
    for (const popup of popups) {
      expect(winningDeclarations(css, popup).get('position'), popup.join()).toBe('absolute');
      const inPanel = winningDeclarations(css, popup, ['docx-toolbar__more-panel']);
      expect(inPanel.get('position'), popup.join()).toBe('static');
      expect(inPanel.get('flex'), popup.join()).toBe('1 0 100%');
    }
  });

  test('the popup has the padding of the text color popup', () => {
    const css = readFileSync(cssPath, 'utf8');
    const text = winningDeclarations(css, ['docx-toolbar__swatch-popup']);
    expect(winningDeclarations(css, POPUP).get('padding')).toBe(text.get('padding'));
  });
});
