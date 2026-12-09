import { warnDeprecatedSlotProp, warnMissingSlotId } from './menu-warnings';
import {
  computed,
  defineComponent,
  inject,
  provide,
  h,
  isVNode,
  ref,
  type PropType,
  type VNode,
} from 'vue';
import type { DocxEditorChildren } from '../../docx-editor-children';
import { flattenChildren } from '../../lib/flattenChildren';
import { useStableDocxId } from '../../lib/stable-id';
import { docxSlotOf, mergeArrangement, unwrapFragment } from '../merge-arrangement';
import {
  isComposingKeyEvent,
  chromeSlotIsToggle,
  CHROME_MENUS,
  chromeProbeForSlot,
  commandForSlot,
  type ChromeMenuEntry,
  type ChromeMenuId,
  type ChromeSlotId,
  hostDocumentOf,
} from '@docx-editor.dev/core/editor';
import { useEditorCommand } from '../useEditorCommand';
import { chromeControlForSlot, chromeIcon, guardToolbarMousedown } from '../toolbar/ToolbarButton';
import {
  MenuRowTabIndexContext,
  MENU_OVERFLOW_ID,
  useMenuContext,
  useMenuLabel,
  useMenuOverflow,
} from './menu-context';
import type { MenuContextValue, MenuId } from './menu-context';
import { menuOverflowPlacement } from './menu-overflow-state';
import { useMenuPanelPlacement } from './menu-panel-placement';
import { usePlatformShortcut } from '../usePlatformShortcut';
import { focusBy, focusEdge, panelItems } from './menu-keyboard';
import { useImageInsertOptional } from '../images/ImageInsert';
import { MenuPageNumbers, MenuWatermark } from './menu-watermark';
import { MenuBookmark, MenuGoToBookmarkRow } from './menu-bookmark';
import { MenuLinkRow } from './menu-link-row';
//
// A row is PRESENTATION over a chrome slot: the icon, the label and the enabled state all
// come from the registry entry the row names, exactly like a toolbar button, so the same
// capability cannot describe itself differently in two places. What differs is the shape
// (icon, label, right-aligned shortcut, submenu caret) and the fact that selecting a row
// closes the menu.
//
// Host actions read their handlers from the menu context. Editing rows use engine commands.

/** Vue reserves `slot` for vnode slots; MenuRow accepts `rowSlot` and paints `data-slot`. */
export function menuRowSlot(id: string): { rowSlot: string } {
  return { rowSlot: id };
}

// ─────────────────────────────────────────────────────────────────────────────
// The generic row
// ─────────────────────────────────────────────────────────────────────────────

/** Props for `DocxEditor.Menu.Row`: one presentational menu row. @public */
export interface MenuRowProps {
  /** Material Symbols paths, rendered as inline SVG in the row's icon column. */
  icon?: DocxEditorChildren;
  /** Right-aligned shortcut text (already resolved). */
  shortcut?: string;
  disabled?: boolean;
  /**
   * Tooltip. Set it for the ENGINE's disabled reason and nothing else — a menu row's text
   * is already visible, so a tooltip repeating it is noise, and inventing a reason for a
   * refusal the engine explained is the thing this codebase does not do.
   */
  title?: string;
  /**
   * Checked state, for a row that TOGGLES (bold on bold text). Leave undefined on a row
   * that just acts: `menuitemcheckbox` with `aria-checked="false"` announces "not
   * selected" on a Page break row, which is a claim about state it does not have.
   */
  active?: boolean;
  /**
   * Present on a row belonging to a MUTUALLY EXCLUSIVE set (the four alignments), which
   * makes it `menuitemradio` rather than `menuitemcheckbox`. Four independent checkboxes
   * is a different claim from one-of-four, and a screen reader reads it as such.
   */
  selected?: true;
  /** Stable marker for hosts, tests and e2e — pass via {@link menuRowSlot}. */
  rowSlot?: string;
  /** React parity alias for {@link rowSlot}. */
  slot?: string;
  /** @deprecated Pass {@link rowSlot} — `data-slot` does not bind through Vue TSX spread. */
  'data-slot'?: string;
  /** Row activation handler. Prefer this name — Vue TSX treats `onSelect` as a listener. */
  selectHandler?: () => void;
  onSelect?: () => void;
  className?: string;
  children?: DocxEditorChildren;
}

/**
 * One menu row: icon column, label, shortcut column.
 *
 * The icon column is reserved even when a row has no icon, so labels line up down the
 * panel the way word-processor menus do.
 *
 * @public
 */
export const MenuRow = defineComponent({
  name: 'MenuRow',
  props: {
    icon: { type: null as unknown as PropType<VNode>, default: undefined },
    shortcut: { type: String, default: undefined },
    disabled: { type: Boolean, default: undefined },
    title: { type: String, default: undefined },
    active: { type: Boolean, default: undefined },
    selected: { type: Boolean, default: undefined },
    rowSlot: { type: String, default: undefined },
    slot: { type: String, default: undefined },
    'data-slot': { type: String, default: undefined },
    selectHandler: { type: Function as PropType<() => void>, default: undefined },
    onSelect: { type: Function as PropType<() => void>, default: undefined },
    className: { type: String, default: undefined },
  },
  setup(props, { slots }) {
    const reasonId = useStableDocxId('menu-reason');
    const labelId = useStableDocxId('menu-label');
    const shortcutId = useStableDocxId('menu-shortcut');
    const tabIndex = inject(MenuRowTabIndexContext, -1);
    const shortcutText = usePlatformShortcut();
    // `aria-disabled`, NOT the native attribute. A natively-disabled button leaves the tab
    // order and stops firing pointer events, so its `title` never renders and a screen
    // reader walking the menu skips the row entirely — which is the whole "present and
    // disabled, with the reason" design delivering nothing to the users who most need it.
    // The APG says a disabled menu item stays focusable for exactly this reason. The reason
    // itself rides `aria-describedby`, so it is ANNOUNCED rather than hover-only.
    // Name the row by its label and shortcut only. A name from content also takes the
    // disabled reason, which is already the description (`aria-describedby`).
    return () => {
      const { icon, shortcut, disabled, title, active, selected, className } = props;
      const onSelect = props.selectHandler ?? props.onSelect;
      const dataSlot =
        props.rowSlot ?? props.slot ?? (props as MenuRowProps)['data-slot'] ?? undefined;
      const describe = disabled && title ? reasonId : undefined;
      const labelledBy = shortcut ? `${labelId} ${shortcutId}` : labelId;
      const role =
        active === undefined
          ? 'menuitem'
          : selected === undefined
            ? 'menuitemcheckbox'
            : 'menuitemradio';
      return (
        <button
          type="button"
          role={role}
          class={`docx-toolbar__menu-item docx-menubar__item${className ? ` ${className}` : ''}`}
          // Popup rows use arrow keys. Direct menubar actions remain reachable by Tab.
          tabindex={tabIndex}
          {...(dataSlot ? { 'data-slot': dataSlot } : {})}
          {...(active ? { 'data-active': '' } : {})}
          {...(disabled ? { 'data-disabled': '', 'aria-disabled': true } : {})}
          {...(active !== undefined ? { 'aria-checked': active } : {})}
          aria-labelledby={labelledBy}
          {...(describe ? { 'aria-describedby': describe } : {})}
          {...(title ? { title } : {})}
          onMousedown={guardToolbarMousedown}
          onClick={disabled ? undefined : onSelect}
        >
          <span class="docx-menubar__item-icon" aria-hidden="true">
            {icon}
          </span>
          <span id={labelId} class="docx-menubar__item-label">
            {slots.default?.()}
          </span>
          {/* The chord is one accelerator in the engine (`event.metaKey || event.ctrlKey`),
              so a Mac reader presses ⌘ where a Windows reader presses Ctrl. The catalogue
              can only state one spelling; `platformShortcut` makes the printed one match
              the keyboard. */}
          {shortcut ? (
            <span id={shortcutId} class="docx-menubar__item-shortcut">
              {shortcutText(shortcut)}
            </span>
          ) : null}
          {describe ? (
            <span id={reasonId} class="docx-editor-sr-only">
              {title}
            </span>
          ) : null}
        </button>
      );
    };
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// Grouping
// ─────────────────────────────────────────────────────────────────────────────

/** Props for `DocxEditor.Menu.Group`: a titled section of rows. @public */
export interface MenuGroupProps {
  /** Literal heading, already resolved. Wins over {@link labelKey}. */
  label?: string;
  /** i18n key of the heading. */
  labelKey?: string;
  className?: string;
  hidden?: boolean;
  children?: DocxEditorChildren;
}

/**
 * A named section inside a panel: a visible heading and the rows under it.
 *
 * A separator says rows are apart; a group says what they are, which is what a panel needs
 * once a product adds rows beside the packaged ones. `role="group"` nests legally inside a
 * menu, keeps its rows owned by it, and takes the heading as its accessible name — so the
 * visible heading is decoration and is hidden from the tree.
 *
 * @public
 */
export const MenuGroup = defineComponent({
  name: 'MenuGroup',
  props: {
    labelKey: { type: String, default: undefined },
    literal: { type: String, default: undefined },
    className: { type: String, default: undefined },
    hidden: { type: Boolean, default: undefined },
  },
  setup(props, { slots }) {
    const label = useMenuLabel();
    return () => {
      if (props.hidden) return null;
      const text =
        props.literal ?? (props.labelKey === undefined ? undefined : label(props.labelKey));
      return (
        <div
          role="group"
          class={`docx-menubar__group${props.className ? ` ${props.className}` : ''}`}
          {...(text ? { 'aria-label': text } : {})}
        >
          {text ? (
            <div class="docx-menubar__group-label" aria-hidden="true">
              {text}
            </div>
          ) : null}
          {slots.default?.()}
        </div>
      );
    };
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// Slot-driven row
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Props for `DocxEditor.Menu.Item`: one chrome slot as a menu row. Set `slotId`. A row with
 * neither `slotId` nor the deprecated `slot` renders nothing, with a development warning.
 * An interface, so a host can extend it.
 *
 * @public
 */
export interface MenuItemProps extends MenuItemBaseProps {
  /** The chrome slot this row drives (`'text.bold'`, `'insert.pageBreak'`, …). */
  slotId?: ChromeSlotId;
  /** @deprecated Use `slotId`. Still read in this release, with a development warning. */
  slot?: ChromeSlotId;
}

/** The props every `Menu.Item` takes besides the slot it names. @public */
export interface MenuItemBaseProps {
  /** Plain-label i18n key, overriding the slot's tooltip-shaped one. */
  labelKey?: string;
  /** i18n key of the shortcut shown in the right column. */
  shortcutKey?: string;
  className?: string;
  /**
   * Render nothing: inside a packaged menu this removes the row in place. A named row part
   * with `hidden`, such as `<ContextMenu.Cut hidden />`, is shorthand for this override
   * with that row's `slotId`.
   */
  hidden?: boolean;
}

/** The slot a menu row names: `slotId`, else the deprecated `slot`. @internal */
export function menuItemSlotId(props: {
  readonly slotId?: ChromeSlotId | undefined;
  readonly slot?: ChromeSlotId | undefined;
}): ChromeSlotId | undefined {
  if (props.slotId) return props.slotId;
  if (props.slot) {
    warnDeprecatedSlotProp(props.slot);
    return props.slot;
  }
  warnMissingSlotId();
  return undefined;
}

/** {@link menuItemSlotId} read off a vnode, whose template props may be kebab-case. @internal */
export function menuItemSlotIdOfVNode(child: VNode): ChromeSlotId | undefined {
  const props = (child.props ?? {}) as Record<string, unknown>;
  const slotId = props.slotId ?? props['slot-id'];
  const slot = props.slot;
  return menuItemSlotId({
    ...(typeof slotId === 'string' ? { slotId: slotId as ChromeSlotId } : {}),
    ...(typeof slot === 'string' ? { slot: slot as ChromeSlotId } : {}),
  });
}

/**
 * One chrome slot as a live menu row: enabled and active from the engine's
 * can-before-exec answer, labelled and iconed from the registry. Selecting it runs the
 * slot's command and closes the menu.
 *
 * @public
 */
export const MenuItem = defineComponent({
  name: 'MenuItem',
  props: {
    slotId: { type: String as PropType<ChromeSlotId>, default: undefined },
    slot: { type: String as PropType<ChromeSlotId>, default: undefined },
    labelKey: { type: String, default: undefined },
    shortcutKey: { type: String, default: undefined },
    className: { type: String, default: undefined },
    hidden: { type: Boolean, default: undefined },
  },
  setup(props) {
    const slotId = computed(() => menuItemSlotId(props) ?? ('' as ChromeSlotId));
    const slotCmd = useEditorCommand(slotId as unknown as ChromeSlotId);
    const menuContext = useMenuContext();
    const label = useMenuLabel();
    return () => {
      if (props.hidden || !slotId.value) return null;
      const slot = slotId.value;
      // `text.link` runs no command; it opens the link popover.
      if (slot === 'text.link') {
        return (
          <MenuLinkRow
            labelKey={props.labelKey}
            shortcutKey={props.shortcutKey}
            className={props.className}
          />
        );
      }
      const { setOpenMenu } = menuContext.value;
      const control = chromeControlForSlot(slot);
      const text = label(props.labelKey ?? control?.labelKey ?? slot);
      // Checked-ness only where it is meaningful — the ENGINE's rule, the same one
      // `ToolbarButton` applies to `aria-pressed`: marks and alignment toggle, a break insert
      // does not, and the format painter does even though no single command describes its
      // press.
      const isToggle = chromeSlotIsToggle(slot);
      // The four alignments are one-of-four, not four independent toggles.
      const isRadio = ['setAlignment', 'setParagraphDirection', 'setReviewDisplayMode'].includes(
        commandForSlot(slot)?.type ?? ''
      );
      return (
        <MenuRow
          {...menuRowSlot(slot)}
          icon={chromeIcon(control?.paths) ?? undefined}
          {...(props.shortcutKey ? { shortcut: label(props.shortcutKey) } : {})}
          disabled={!slotCmd.isEnabled.value}
          {...(slotCmd.disabledReason.value ? { title: slotCmd.disabledReason.value } : {})}
          {...(isToggle ? { active: slotCmd.isActive.value } : {})}
          {...(isRadio ? { selected: true as const } : {})}
          {...(slotCmd.value.value !== null ? { 'data-value': slotCmd.value.value } : {})}
          selectHandler={() => {
            slotCmd.execute();
            setOpenMenu(null);
          }}
          {...(props.className ? { className: props.className } : {})}
        >
          {{ default: () => text }}
        </MenuRow>
      );
    };
  },
});

// The marker the panel's in-place override reads. `MenuItem` is generic, so its row
// identity is its `slot` PROP; the pinned parts below carry a fixed `docxSlot` static.
// Never displayName, which minifies away.
MenuItem.docxMenuRow = true as const;

// ─────────────────────────────────────────────────────────────────────────────
// The three host-boundary rows: open, save, page setup
// ─────────────────────────────────────────────────────────────────────────────

/** Props for the pinned File rows. @public */
export interface MenuActionProps {
  className?: string;
  hidden?: boolean;
}

/**
 * A row whose action comes from the menu context rather than from a command, with the
 * slot still supplying label, icon and shortcut. Disabled when the root resolved no
 * handler, which is the honest state: the capability exists, this chrome cannot reach it.
 */
function defineActionRow(
  slot: ChromeSlotId,
  labelKey: string | undefined,
  shortcutKey: string | undefined,
  pick: (context: MenuContextValue) => (() => void) | undefined,
  showShortcut: (context: MenuContextValue) => boolean = () => true
) {
  const Part = defineComponent({
    name: `MenuAction_${slot}`,
    props: {
      className: { type: String, default: undefined },
      hidden: { type: Boolean, default: undefined },
    },
    setup(props) {
      const menuContext = useMenuContext();
      const label = useMenuLabel();
      return () => {
        const context = menuContext.value;
        const handler = pick(context);
        if (props.hidden) return null;
        const control = chromeControlForSlot(slot);
        const text = label(labelKey ?? control?.labelKey ?? slot);
        const shortcut = shortcutKey && showShortcut(context) ? shortcutKey : undefined;
        return (
          <MenuRow
            {...menuRowSlot(slot)}
            icon={chromeIcon(control?.paths) ?? undefined}
            {...(shortcut ? { shortcut: label(shortcut) } : {})}
            disabled={!handler}
            selectHandler={() => {
              handler?.();
              context.setOpenMenu(null);
            }}
            {...(props.className ? { className: props.className } : {})}
          >
            {{ default: () => text }}
          </MenuRow>
        );
      };
    },
  });
  return Object.assign(Part, { docxSlot: slot });
}

export const MenuOpen = defineActionRow(
  'file.open',
  'toolbar.open',
  'toolbar.openShortcut',
  (context) => context.onOpen
);
export const MenuSave = defineActionRow(
  'file.save',
  'toolbar.save',
  'toolbar.saveShortcut',
  (context) => context.onSave
);

/** Exports continuous Markdown through the menu handler. @public */
export const MenuExportMarkdown = defineActionRow(
  'file.exportMarkdown',
  undefined,
  undefined,
  (context) => (context.onExport ? () => context.onExport?.('markdown') : undefined)
);
/** Exports PDF through the menu handler. @public */
export const MenuExportPdf = defineActionRow('file.exportPdf', undefined, undefined, (context) =>
  context.onExport ? () => context.onExport?.('pdf') : undefined
);
/** Prints through the menu's PDF handler. @public */
export const MenuPrint = defineActionRow(
  'file.print',
  undefined,
  'toolbar.printShortcut',
  (context) => context.onPrint,
  (context) => context.printShortcut === true
);

/**
 * Page setup. Unlike open and save, the ENGINE has an opinion here — `setPageSetup` is a
 * real command, it just needs the dialog's values — so the row asks through the slot's
 * probe and is disabled with the engine's own words on a document it cannot rewrite.
 */
const MenuPageSetupImpl = defineComponent({
  name: 'MenuPageSetupImpl',
  props: {
    className: { type: String, default: undefined },
    hidden: { type: Boolean, default: undefined },
  },
  setup(props) {
    const command = useEditorCommand(chromeProbeForSlot('file.pageSetup')!);
    const menuContext = useMenuContext();
    const label = useMenuLabel();
    return () => {
      if (props.hidden) return null;
      const context = menuContext.value;
      const engineOk = command.isEnabled.value;
      const engineReason = command.disabledReason.value;
      const control = chromeControlForSlot('file.pageSetup');
      const text = label(control?.labelKey ?? 'file.pageSetup');
      const enabled = engineOk && !!context.onPageSetup;
      return (
        <MenuRow
          {...menuRowSlot('file.pageSetup')}
          icon={chromeIcon(control?.paths) ?? undefined}
          disabled={!enabled}
          {...(engineReason ? { title: engineReason } : {})}
          selectHandler={() => {
            context.onPageSetup?.();
            context.setOpenMenu(null);
          }}
          {...(props.className ? { className: props.className } : {})}
        >
          {{ default: () => text }}
        </MenuRow>
      );
    };
  },
});

/**
 * The Paragraph dialog, from the menu bar. The Vue twin of the React row.
 *
 * A second route on purpose. Its natural home is the line-spacing menu, but that control
 * collapses into the toolbar's overflow panel on a narrow window and its submenu opens
 * clipped — so a feature reachable only from there disappears entirely at around 1100px.
 * The menu bar does not collapse.
 */
const MenuParagraphDialogImpl = defineComponent({
  name: 'MenuParagraphDialogImpl',
  props: {
    className: { type: String, default: undefined },
    hidden: { type: Boolean, default: undefined },
  },
  setup(props) {
    const command = useEditorCommand(chromeProbeForSlot('paragraph.dialog')!);
    const menuContext = useMenuContext();
    const label = useMenuLabel();
    return () => {
      if (props.hidden) return null;
      const context = menuContext.value;
      const engineOk = command.isEnabled.value;
      const engineReason = command.disabledReason.value;
      const control = chromeControlForSlot('paragraph.dialog');
      const text = label('dialogs.paragraph.menuRow');
      const enabled = engineOk && !!context.onParagraphDialog;
      return (
        <MenuRow
          {...menuRowSlot('paragraph.dialog')}
          icon={chromeIcon(control?.paths) ?? undefined}
          disabled={!enabled}
          {...(engineReason ? { title: engineReason } : {})}
          selectHandler={() => {
            context.onParagraphDialog?.();
            context.setOpenMenu(null);
          }}
          {...(props.className ? { className: props.className } : {})}
        >
          {{ default: () => text }}
        </MenuRow>
      );
    };
  },
});

export const MenuParagraphDialog = Object.assign(MenuParagraphDialogImpl, {
  docxSlot: 'paragraph.dialog' as const,
});

export const MenuPageSetup = Object.assign(MenuPageSetupImpl, {
  docxSlot: 'file.pageSetup' as ChromeSlotId,
});

const MenuImageInsertImpl = defineComponent({
  name: 'MenuImageInsertImpl',
  props: {
    className: { type: null as unknown as PropType<unknown>, default: undefined },
    hidden: { type: null as unknown as PropType<unknown>, default: undefined },
  },
  setup(props) {
    // Optional, like every other row's graceful degrade: a menu mounted outside
    // `DocxEditor.Root` (no `ImageInsertProvider`) renders the row present-and-disabled
    // instead of throwing during setup. Read through the context object in render —
    // `isEnabled`/`disabledReason` are live getters, and destructuring them here would
    // freeze the row's enabled state at mount.
    const insert = useImageInsertOptional();
    const menuContext = useMenuContext();
    const label = useMenuLabel();
    return () => {
      if (props.hidden) return null;
      const context = menuContext.value;
      const control = chromeControlForSlot('image.insert');
      const text = label(control?.labelKey ?? 'toolbar.image');
      const isEnabled = insert?.isEnabled ?? false;
      const disabledReason = insert?.disabledReason ?? null;
      return (
        <MenuRow
          {...menuRowSlot('image.insert')}
          icon={chromeIcon(control?.paths) ?? undefined}
          disabled={!isEnabled}
          {...(disabledReason ? { title: disabledReason } : {})}
          selectHandler={() => {
            insert?.openFilePicker();
            context.setOpenMenu(null);
          }}
          {...(props.className ? { className: props.className } : {})}
        >
          {{ default: () => text }}
        </MenuRow>
      );
    };
  },
});

export const MenuImageInsert = Object.assign(MenuImageInsertImpl, {
  docxSlot: 'image.insert' as ChromeSlotId,
});

import { MenuSubmenu, MenuTablePicker } from './menu-flyouts';
import { MenuValuePicker } from './menu-chart';
export { MenuSubmenu, MenuTableGrid } from './menu-flyouts';
export type { MenuSubmenuBaseProps, MenuSubmenuProps, MenuTableGridProps } from './menu-flyouts';

// ─────────────────────────────────────────────────────────────────────────────
// Separator, and the registry-driven entry renderer
// ─────────────────────────────────────────────────────────────────────────────

/** Props for `DocxEditor.Menu.Separator`. @public */
export interface MenuSeparatorProps {
  className?: string;
}

/** A horizontal rule between groups of rows. @public */
export const MenuSeparator = defineComponent({
  name: 'MenuSeparator',
  props: {
    className: { type: String, default: undefined },
  },
  setup(props) {
    return () => (
      <div
        role="separator"
        class={`docx-toolbar__menu-separator${props.className ? ` ${props.className}` : ''}`}
      />
    );
  },
});

/**
 * One registry entry as its row.
 *
 * The three host-boundary slots route to their pinned parts rather than to the generic
 * `MenuItem`, because a command-driven row would render them permanently disabled — the
 * engine reports, correctly, that neither open nor save is a command.
 */
export const MenuEntry = defineComponent({
  name: 'MenuEntry',
  props: {
    entry: { type: Object as PropType<ChromeMenuEntry>, required: true },
  },
  setup(props, { slots }) {
    return () => {
      const entry = props.entry;
      if (entry.kind === 'separator') return <MenuSeparator />;
      if (entry.kind === 'submenu') {
        return (
          <MenuSubmenu labelKey={entry.labelKey} paths={entry.paths}>
            {{
              default: () =>
                slots.default?.() ??
                entry.items.map((item, index) => <MenuEntry key={index} entry={item} />),
            }}
          </MenuSubmenu>
        );
      }
      if (entry.slot === 'file.open') return <MenuOpen />;
      if (entry.slot === 'file.save') return <MenuSave />;
      if (entry.slot === 'file.exportMarkdown') return <MenuExportMarkdown />;
      if (entry.slot === 'file.exportPdf') return <MenuExportPdf />;
      if (entry.slot === 'file.print') return <MenuPrint />;
      if (entry.slot === 'file.pageSetup') return <MenuPageSetup />;
      if (entry.slot === 'paragraph.dialog') return <MenuParagraphDialog />;
      if (entry.slot === 'insert.watermark') return <MenuWatermark />;
      if (entry.slot === 'insert.pageNumbers') return <MenuPageNumbers />;
      if (entry.slot === 'insert.bookmark') return <MenuBookmark />;
      if (entry.slot === 'insert.goToBookmark') return <MenuGoToBookmarkRow />;
      if (entry.slot === 'image.insert') return <MenuImageInsert />;
      if (entry.picker === 'tableGrid') return <MenuTablePicker entry={entry} />;
      if (entry.picker) return <MenuValuePicker entry={entry} />; // Chart types or languages.
      return (
        <MenuItem
          slotId={entry.slot}
          {...(entry.labelKey ? { labelKey: entry.labelKey } : {})}
          {...(entry.shortcutKey ? { shortcutKey: entry.shortcutKey } : {})}
        />
      );
    };
  },
});

function rowKeyOfChild(child: VNode): string | null {
  if (!isVNode(child)) return null;
  const unwrapped = unwrapFragment(child, rowKeyOfChild);
  if (unwrapped !== null) return unwrapped;
  const slot = docxSlotOf(child);
  if (slot) return slot;
  const type = child.type as { docxMenuRow?: unknown };
  if (typeof type === 'object' && type !== null && type.docxMenuRow === true) {
    return menuItemSlotIdOfVNode(child) ?? null;
  }
  return null;
}

/** The row key of one registry entry. Separators and submenus are positional, not keyed. */
function rowKeyOfEntry(entry: ChromeMenuEntry, index: number): string {
  if (entry.kind === 'item') return entry.slot;
  if (entry.kind === 'submenu') return `submenu:${entry.labelKey}`;
  return `separator:${index}`;
}

/**
 * A panel's rows: the registry's arrangement with the host's row children merged IN PLACE.
 *
 * The same contract the toolbar root has, one level down, and for the same reason. Without
 * it, changing ONE row of the Insert menu meant re-listing every row — so a host that
 * wanted a different Image handler inherited responsibility for the break submenu, the
 * table picker and the table-of-contents row forever, and silently stopped tracking the
 * registry the day a row was added.
 *
 * `preset={false}` still renders children verbatim: when the ORDER is the point, stating it
 * is clearer than merging into it.
 */
function mergePanel(
  entries: readonly ChromeMenuEntry[] | undefined,
  children: VNode[],
  preset: boolean
): VNode[] {
  return mergeArrangement({
    entries: entries ?? [],
    children,
    preset,
    keyOfEntry: rowKeyOfEntry,
    keyOfChild: rowKeyOfChild,
    childrenOfEntry: (entry) => (entry.kind === 'submenu' ? entry.items : undefined),
    renderEntry: (entry, _index, nested) =>
      h(MenuEntry, { entry }, nested ? { default: () => nested } : undefined),
  }) as VNode[];
}

// ─────────────────────────────────────────────────────────────────────────────
// One menu: trigger + panel
// ─────────────────────────────────────────────────────────────────────────────

/** Props for `DocxEditor.Menu.Menu` and the five pinned menu parts. @public */
export interface MenuProps {
  /** Which menu this is. Only one panel in the bar is open at a time, keyed on this. */
  id: MenuId;
  /** i18n key of the trigger label. Defaults to the registry's. */
  labelKey?: string;
  /**
   * Literal trigger label, already resolved. Wins over `labelKey`, and is what a
   * host-defined menu uses — its name is not in our catalogue and never will be.
   */
  label?: string;
  /**
   * Icon shown before the trigger's label.
   *
   * OPT-IN and unset by default, because word processors do not put icons on a menu bar and
   * the packaged bar should look like the thing it is imitating. It exists because every
   * other control in this library takes one — toolbar parts, menu rows — and a product with
   * its own visual language should not have to rebuild the trigger to add a glyph to it.
   *
   * Decorative: the label is the accessible name, so the icon is hidden from assistive tech.
   */
  icon?: DocxEditorChildren;
  className?: string;
  /** Render nothing — inside the default bar this removes the menu. */
  hidden?: boolean;
  /**
   * `false` renders `children` verbatim as the whole panel. Default `true`: the panel is
   * the registry's rows for this menu, with a row child REPLACING the row it names in
   * place (`hidden` removes it) and any other child appended. Use `false` when the order
   * matters and you want to state it yourself.
   */
  preset?: boolean;
  /** Panel content. */
  children?: DocxEditorChildren;
}

/**
 * One menu of the bar: a trigger and the panel it opens.
 *
 * Bar behaviour is Docs': a click opens, a second click closes, and while ANY menu is
 * open, moving the pointer over a different trigger switches to it without a click.
 *
 * @public
 */
export const Menu = defineComponent({
  name: 'Menu',
  props: {
    id: { type: String, required: true },
    labelKey: { type: String, default: undefined },
    label: { type: String, default: undefined },
    icon: { type: null as unknown as PropType<VNode>, default: undefined },
    className: { type: String, default: undefined },
    hidden: { type: Boolean, default: undefined },
    preset: { type: Boolean, default: true },
  },
  setup(props, { slots }) {
    provide(MenuRowTabIndexContext, -1);
    const menuContext = useMenuContext();
    const menuOverflow = useMenuOverflow();
    const label = useMenuLabel();
    const panelId = useStableDocxId('menu-panel');
    const triggerRef = ref<HTMLButtonElement | null>(null);
    const panelRef = ref<HTMLDivElement | null>(null);
    const openedByKey = ref(false);
    const switchedByHover = ref(false);
    const isMore = () => (props.id as string) === MENU_OVERFLOW_ID;
    const panelStyle = useMenuPanelPlacement(
      () => isMore() && menuContext.value.openMenu === props.id,
      triggerRef,
      panelRef
    );

    const closeToTrigger = () => {
      menuContext.value.setOpenMenu(null);
      triggerRef.value?.focus();
    };

    return () => {
      if (props.hidden) return null;
      const { openMenu, setOpenMenu, activeMenu, opening } = menuContext.value;
      const registry = CHROME_MENUS.find((menu) => menu.id === props.id);
      const open = openMenu === props.id;
      const text = props.label ?? label(props.labelKey ?? registry?.labelKey ?? props.id);
      // A menu that does not fit renders as a submenu row of the "⋯" menu instead of the bar.
      const placement = menuOverflowPlacement(menuOverflow.value, props.id, activeMenu);
      if (placement.skip) return null;
      if (placement.asSubmenu) {
        return (
          <MenuSubmenu labelKey={props.labelKey ?? registry?.labelKey ?? props.id} label={text}>
            {{
              default: () =>
                mergePanel(
                  registry?.entries,
                  flattenChildren(slots.default?.() ?? []),
                  props.preset
                ),
            }}
          </MenuSubmenu>
        );
      }
      const iconOnly = placement.iconOnly;
      const rows = mergePanel(
        registry?.entries,
        flattenChildren(slots.default?.() ?? []),
        props.preset
      );

      return (
        <div
          role="none"
          class={`docx-menubar__menu-root${props.className ? ` ${props.className}` : ''}`}
          data-menu={props.id}
          {...placement.rootAttributes}
        >
          <button
            ref={triggerRef}
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={open}
            aria-controls={open ? panelId : undefined}
            class="docx-menubar__trigger"
            disabled={opening === true}
            tabindex={placement.tabStop ? 0 : -1}
            {...(open ? { 'data-open': '' } : {})}
            // The "⋯" trigger shows only its icon, so its name goes on the element.
            {...(iconOnly ? { 'aria-label': text, title: text } : {})}
            onMousedown={guardToolbarMousedown}
            onKeydown={(event) => {
              if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openedByKey.value = true;
                setOpenMenu(props.id);
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                openedByKey.value = true;
                setOpenMenu(props.id);
              } else if (event.key === 'Escape' && open) {
                event.preventDefault();
                closeToTrigger();
              }
            }}
            onClick={() => {
              if (switchedByHover.value) {
                switchedByHover.value = false;
                return;
              }
              setOpenMenu(open ? null : props.id);
            }}
            onMouseenter={() => {
              if (openMenu !== null && openMenu !== props.id) {
                switchedByHover.value = true;
                setOpenMenu(props.id);
              }
            }}
            onMouseleave={() => {
              switchedByHover.value = false;
            }}
          >
            {props.icon ? (
              <span class="docx-menubar__trigger-icon" aria-hidden="true">
                {props.icon}
              </span>
            ) : null}
            {iconOnly ? null : text}
          </button>
          {open ? (
            <div
              ref={(node) => {
                panelRef.value = node as HTMLDivElement | null;
                if (node && openedByKey.value) {
                  openedByKey.value = false;
                  focusEdge(panelItems(node as HTMLDivElement), 'first');
                }
              }}
              id={panelId}
              role="menu"
              aria-label={text}
              style={(panelStyle.value ?? undefined) as Record<string, string> | undefined}
              class="docx-toolbar__menu docx-menubar__menu"
              onKeydown={(event) => {
                const panel = panelRef.value;
                if (!panel) return;
                const items = panelItems(panel);
                const focused = hostDocumentOf(panel).activeElement;
                if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  focusBy(items, focused, 1);
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault();
                  focusBy(items, focused, -1);
                } else if (event.key === 'Home') {
                  event.preventDefault();
                  focusEdge(items, 'first');
                } else if (event.key === 'End') {
                  event.preventDefault();
                  focusEdge(items, 'last');
                } else if (event.key === 'Escape' && !isComposingKeyEvent(event)) {
                  event.preventDefault();
                  event.stopPropagation();
                  closeToTrigger();
                } else if (event.key === 'Tab') {
                  setOpenMenu(null);
                }
              }}
            >
              {rows}
            </div>
          ) : null}
        </div>
      );
    };
  },
});

/** A menu pinned to one registry id, for `DocxEditor.Menu.File` and friends. @public */
export interface MenuPartComponent {
  (props: Omit<MenuProps, 'id'>): VNode;
  readonly docxMenu: ChromeMenuId;
}

function defineMenu(id: ChromeMenuId): MenuPartComponent {
  const Part = defineComponent({
    name: `Menu_${id}`,
    inheritAttrs: false,
    setup(_, { attrs, slots }) {
      return () =>
        h(Menu, { id, ...attrs }, slots.default ? { default: slots.default } : undefined);
    },
  });
  return Object.assign(Part, { docxMenu: id }) as unknown as MenuPartComponent;
}

export const MenuFile = defineMenu('file');
export const MenuFormat = defineMenu('format');
export const MenuInsert = defineMenu('insert');
