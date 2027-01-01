// Style and numbering builds that the opening stages of one document view share.

import type { OoxmlElement } from '@docx-editor.dev/core/store';
import {
  numberingIndexOf,
  parseNumberingDefinitions,
  type NumberingIndex,
} from './numbering-index.ts';
import type { PictureBulletPixelHeight } from './picture-bullet-pixels.ts';
import type { ThemeFonts } from './run-style.ts';
import { buildStyleCascadeTable, type StyleCascadeTable } from './style-cascade.ts';

/**
 * The last style table and numbering definitions that one document view built.
 *
 * Layout, East Asian font discovery, and list marker faces each read one `w:styles`
 * (`CT_Styles`, ECMA-376 Part 1 §17.7.4.18), one `w:settings` (`CT_Settings`, §17.15.1.78) and
 * one `w:numbering` (`CT_Numbering`, §17.9.16) while a document opens. The canonical tree is
 * frozen, so the same inputs give the same build. Each paragraph keeps what it resolved under
 * one table, so readers with a table each would resolve every list paragraph again in turn.
 *
 * Each build replaces the last. The scope can reuse the definitions while
 * any index holds them. Public builders still return independent objects.
 */
export interface StyleBuildScope {
  /** The table of a font reader: a family does not depend on the hyphenation language. */
  styleCascade(stylesRoot: OoxmlElement | null, themeFonts: ThemeFonts): StyleCascadeTable;
  /** The table of layout, which hyphenates text without a `w:lang` as `defaultLanguage`. */
  layoutStyleCascade(
    stylesRoot: OoxmlElement | null,
    themeFonts: ThemeFonts,
    defaultLanguage: string | null
  ): StyleCascadeTable;
  /** A new index over the shared definitions of `root`, with this call's picture bullets. */
  numberingIndex(
    root: OoxmlElement | null,
    pictureBulletPixelHeight?: PictureBulletPixelHeight
  ): NumberingIndex;
}

interface StyleEntry {
  readonly stylesRoot: OoxmlElement | null;
  readonly themeFonts: ThemeFonts;
  readonly settingsRoot: OoxmlElement | null;
  readonly defaultLanguage: string | null;
  readonly table: StyleCascadeTable;
}

/** The document view or editor session a scope belongs to. */
export interface StyleBuildOwner {
  settingsRoot(): OoxmlElement | null;
}

/** A scope for one owner. Only that owner and the stages it calls hold it. */
export function createStyleBuildScope(owner: StyleBuildOwner): StyleBuildScope {
  let style: StyleEntry | undefined;
  const styleCascade = (
    stylesRoot: OoxmlElement | null,
    themeFonts: ThemeFonts,
    // Undefined takes the table of any language.
    defaultLanguage: string | null | undefined
  ): StyleCascadeTable => {
    const settingsRoot = owner.settingsRoot();
    if (
      style?.stylesRoot === stylesRoot &&
      style.themeFonts === themeFonts &&
      style.settingsRoot === settingsRoot &&
      // Without w:autoHyphenation (§17.15.1.10) the table does not hold the language.
      (defaultLanguage === undefined ||
        style.defaultLanguage === defaultLanguage ||
        !style.table.autoHyphenation)
    )
      return style.table;
    style = undefined;
    const language = defaultLanguage ?? null;
    const table = buildStyleCascadeTable(stylesRoot, themeFonts, settingsRoot, language);
    style = { stylesRoot, themeFonts, settingsRoot, defaultLanguage: language, table };
    return table;
  };
  let numbering:
    | {
        root: WeakRef<OoxmlElement>;
        abstractNums: WeakRef<NumberingIndex['abstractNums']>;
        nums: WeakRef<NumberingIndex['nums']>;
      }
    | undefined;
  return {
    styleCascade: (stylesRoot, themeFonts) => styleCascade(stylesRoot, themeFonts, undefined),
    layoutStyleCascade: styleCascade,
    numberingIndex(root, pictureBulletPixelHeight) {
      if (!root) {
        numbering = undefined;
        return { abstractNums: new Map(), nums: new Map() };
      }
      if (numbering?.root.deref() === root) {
        const abstractNums = numbering.abstractNums.deref();
        const nums = numbering.nums.deref();
        if (abstractNums && nums) {
          return numberingIndexOf(root, { abstractNums, nums }, pictureBulletPixelHeight);
        }
      }
      // Each caller gets a different index for its picture bullet heights.
      // Keep neither the first index nor its definitions alive for the view.
      const index = numberingIndexOf(
        root,
        parseNumberingDefinitions(root),
        pictureBulletPixelHeight
      );
      numbering = {
        root: new WeakRef(root),
        abstractNums: new WeakRef(index.abstractNums),
        nums: new WeakRef(index.nums),
      };
      return index;
    },
  };
}

// Keyed weakly by the view or session that owns the scope: a scope lives only while its owner
// does, and holds no link to any other document.
const scopes = new WeakMap<object, StyleBuildScope>();

/** The scope of `owner`, a document view or editor session. */
export function styleBuildScopeOf(owner: StyleBuildOwner): StyleBuildScope {
  let scope = scopes.get(owner);
  if (!scope) scopes.set(owner, (scope = createStyleBuildScope(owner)));
  return scope;
}
