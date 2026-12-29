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
 * The last font style table and numbering definitions that one document view built.
 *
 * Layout, East Asian font discovery, and list marker faces each read one `w:styles`
 * (`CT_Styles`, ECMA-376 Part 1 §17.7.4.18) and one `w:numbering` (`CT_Numbering`, §17.9.16)
 * while a document opens. The canonical tree is frozen, so the same inputs give the same build.
 *
 * Each build replaces the last. The scope can reuse the definitions while
 * any index holds them. Public builders still return independent objects.
 */
export interface StyleBuildScope {
  /** Only the font readers use this table. Layout also reads the
   * language and w:settings (CT_Settings, §17.15.1.78) separately. */
  styleCascade(stylesRoot: OoxmlElement | null, themeFonts: ThemeFonts): StyleCascadeTable;
  /** A new index over the shared definitions of `root`, with this call's picture bullets. */
  numberingIndex(
    root: OoxmlElement | null,
    pictureBulletPixelHeight?: PictureBulletPixelHeight
  ): NumberingIndex;
}

interface StyleEntry {
  readonly stylesRoot: OoxmlElement | null;
  readonly themeFonts: ThemeFonts;
  readonly table: StyleCascadeTable;
}

/** A scope for one owner. Only that owner and the stages it calls hold it. */
export function createStyleBuildScope(): StyleBuildScope {
  let style: StyleEntry | undefined;
  let numbering:
    | {
        root: WeakRef<OoxmlElement>;
        abstractNums: WeakRef<NumberingIndex['abstractNums']>;
        nums: WeakRef<NumberingIndex['nums']>;
      }
    | undefined;
  return {
    styleCascade(stylesRoot, themeFonts) {
      if (style?.stylesRoot === stylesRoot && style.themeFonts === themeFonts) return style.table;
      style = undefined;
      const table = buildStyleCascadeTable(stylesRoot, themeFonts);
      style = { stylesRoot, themeFonts, table };
      return table;
    },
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
export function styleBuildScopeOf(owner: object): StyleBuildScope {
  let scope = scopes.get(owner);
  if (!scope) scopes.set(owner, (scope = createStyleBuildScope()));
  return scope;
}
