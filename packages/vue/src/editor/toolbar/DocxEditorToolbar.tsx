import {
  computed,
  defineComponent,
  Fragment,
  h,
  provide,
  shallowRef,
  type Component,
  type PropType,
  type VNode,
} from 'vue';
import type { DocxEditorChildren } from '../../docx-editor-children';
import type { EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';
import {
  chartPaneAvailable,
  shapePaneAvailable,
  chromeSlotId,
  formattingBarChromeGroups,
  type ChromeSlotId,
} from '@docx-editor.dev/core/editor';
import { docxSlotOf, unwrapFragment } from '../merge-arrangement';
import { flattenChildren } from '../../lib/flattenChildren';
import { ToolbarWriteLockStatus } from './WriteLockStatus';
import { useEditorState } from '../useEditorState';
import { useChromeDir } from '../../i18n';
import { useChromeScopeClassName } from '../color-mode-context';
import { ScopedByAncestorContext } from '../scope-context';
import { ObjectControlVariantContext } from '../objects/object-controls';
import { useDocxEditor } from '../context';
import { ToolbarContext, useToolbarLabel, type ToolbarTranslate } from './toolbar-context';
import { ToolbarButton, chromeControlForSlot, guardToolbarMousedown } from './ToolbarButton';
import {
  ToolbarOverflow,
  ToolbarOverflowControl,
  ToolbarOverflowItem,
  type ToolbarOverflowSection,
} from './ToolbarOverflow';
import {
  arrangeToolbarGroups,
  collapseOrder,
  TOOLBAR_COLLAPSE_ORDER,
  orderToolbarOverflowSections,
  TOOLBAR_PINNED_GROUPS,
  toolbarGroupItems,
  toolbarGroupsKey,
  toolbarHostPanelShown,
  toolbarShownCount,
  type ToolbarFitGroup,
} from '@docx-editor.dev/core/editor';
import { readToolbarChildren, vnodeFlag, type ToolbarChildren } from './toolbar-children';
import {
  hostGroupText,
  ToolbarHostGroup,
  ToolbarPanelPlacement,
  ToolbarPanelRow,
  ToolbarSlot,
  type DocxEditorToolbarGroupProps,
} from './ToolbarGroup';
import { ToolbarAddComment } from './AddComment';
import {
  warnBuiltInGroupSetting,
  warnReservedGroupId,
  warnSlotOutsideArrangement,
  warnUnknownGroupAnchor,
} from './toolbar-warnings';
import {
  FIXED_ATTRIBUTE,
  GROUP_ATTRIBUTE,
  ITEM_ATTRIBUTE,
  useToolbarOverflow,
} from './useToolbarOverflow';
import {
  ToolbarImageInsert,
  ToolbarImageWrap,
  ToolbarImageAltText,
  type ImageAltTextPartComponent,
  type ImageWrapPartComponent,
} from '../images';
import { ToolbarChartInsert, type ChartInsertPartComponent } from '../charts/ChartInsert';
import { ToolbarImageProperties } from '../images/ImageProperties';
import {
  ToolbarAlignCenter,
  ToolbarAlignJustify,
  ToolbarAlignLeft,
  ToolbarAlignRight,
  ToolbarBold,
  ToolbarBulletList,
  ToolbarClearFormatting,
  ToolbarComments,
  ToolbarHyphenation,
  ToolbarIndent,
  ToolbarItalic,
  ToolbarLeftToRight,
  ToolbarLink,
  ToolbarNumberedList,
  ToolbarOutdent,
  ToolbarRedo,
  ToolbarRightToLeft,
  ToolbarSave,
  ToolbarSeparator,
  ToolbarStrike,
  ToolbarSubscript,
  ToolbarSuperscript,
  ToolbarTableInsert,
  ToolbarUnderline,
  ToolbarUndo,
  type ToolbarPartComponent,
  type ToolbarSlotPartComponent,
} from './parts';
import { ToolbarFontSize, ToolbarZoom } from './steppers';
import { ToolbarLineSpacing } from './LineSpacing';
import { ToolbarFontColor, ToolbarHighlight, type ToolbarColorSplitComponent } from './ColorSplit';
import { ToolbarAlignment, type ToolbarAlignmentComponent } from './Alignment';
import { ToolbarAction } from './ToolbarAction';
import { FontFamily, useFontFamily } from './FontFamily';
import { ParagraphStyle, useParagraphStyle } from './ParagraphStyle';
import {
  CONTENT_CONTROL_SHAPED_PARTS,
  ToolbarContentControlFormFill,
  ToolbarContentControlInspector,
  ToolbarContentControlRemove,
  ToolbarContentControlShowAll,
} from './ContentControlParts';
import { ToolbarTableMergeCells, ToolbarTableSplitCell } from './TableCellStructure';
import {
  TableChromeGroup,
  ToolbarTableBorderColor,
  ToolbarTableBorderStyle,
  ToolbarTableBorderTarget,
  ToolbarTableBorderWidth,
  ToolbarTableCellFill,
  type TableBorderColorNamespace,
  type TableBorderStyleNamespace,
  type TableBorderTargetNamespace,
  type TableBorderWidthNamespace,
  type TableCellFillNamespace,
} from './TableControls';
import { OBJECT_TOOLBAR_PARTS } from '../objects/toolbar-parts';
import { ParagraphDialogHost } from '../paragraph-dialog-host';
import { TableChromeProvider } from './useTableChrome';
import { ToolbarEditingMode } from './EditingMode';
import { ToolbarReviewers } from './Reviewers';
import { ToolbarLanguage } from './Language';

const TABLE_CHROME_SLOTS: readonly ChromeSlotId[] = [
  'table.borderTarget',
  'table.borderColor',
  'table.borderStyle',
  'table.borderWidth',
  'table.cellFill',
  'table.mergeCells',
  'table.splitCell',
];

const TABLE_CONTEXTUAL_GROUP_ID = 'contextual-table';

type ArrangementKey = ChromeSlotId | 'alignment';

interface DefaultEntry {
  readonly slot: ArrangementKey;
  readonly Part: Component;
}

interface DefaultGroup {
  readonly id: string;
  readonly labelKey: string;
  readonly entries: readonly DefaultEntry[];
}

type PartLike = Component;

/** Shaped parts that render as a "⋯" panel row themselves. See `usePanelRow`. */
const PANEL_ROW_SLOTS: ReadonlySet<ArrangementKey> = new Set<ChromeSlotId>([
  'image.insert',
  'image.properties',
  'image.wrap',
  'image.altText',
]);

const SHAPED_PARTS: Partial<Record<ChromeSlotId, PartLike>> = {
  'zoom.level': ToolbarZoom,
  'styles.style': ParagraphStyle,
  'font.family': FontFamily,
  'font.size': ToolbarFontSize,
  'text.color': ToolbarFontColor,
  'text.highlight': ToolbarHighlight,
  'text.link': ToolbarLink,
  'list.lineSpacing': ToolbarLineSpacing,
  'review.editingMode': ToolbarEditingMode,
  'review.authors': ToolbarReviewers,
  'review.language': ToolbarLanguage,
  'file.save': ToolbarSave,
  ...CONTENT_CONTROL_SHAPED_PARTS,
  'table.borderTarget': ToolbarTableBorderTarget,
  'table.borderColor': ToolbarTableBorderColor,
  'table.borderStyle': ToolbarTableBorderStyle,
  'table.borderWidth': ToolbarTableBorderWidth,
  'table.cellFill': ToolbarTableCellFill,
  // Opens a dialog rather than running its slot, so it is drawn like a picker everywhere.
  'table.splitCell': ToolbarTableSplitCell,
  'image.insert': ToolbarImageInsert,
  // Its command needs the values from the dialog, so a plain command button does nothing.
  'image.properties': ToolbarImageProperties,
  'image.wrap': ToolbarImageWrap,
  'insert.chart': ToolbarChartInsert,
  'image.altText': ToolbarImageAltText,
  // The contextual shape and chart groups: the object parts in their compact form.
  ...OBJECT_TOOLBAR_PARTS,
};

const TABLE_CONTEXTUAL_GROUP: DefaultGroup = {
  id: TABLE_CONTEXTUAL_GROUP_ID,
  labelKey: 'formattingBar.groups.table',
  entries: TABLE_CHROME_SLOTS.map((slot) => ({
    slot,
    // Merge is a plain command button; every other table slot has a shaped part.
    Part: slot === 'table.mergeCells' ? ToolbarTableMergeCells : SHAPED_PARTS[slot]!,
  })),
};

const iconPartCache = new Map<ChromeSlotId, PartLike>();
function iconPart(slot: ChromeSlotId): PartLike {
  let part = iconPartCache.get(slot);
  if (!part) {
    part = defineComponent({
      name: `ToolbarIconPart_${slot.replace(/\./g, '_')}`,
      props: { hidden: { type: Boolean, default: undefined } },
      setup(props) {
        return () => h(ToolbarButton, { slotId: slot, hidden: props.hidden });
      },
    });
    iconPartCache.set(slot, part);
  }
  return part;
}

function buildDefaultGroups(
  image: EditorSnapshot['image'],
  direction: boolean,
  panes: { readonly chart: boolean; readonly shape: boolean },
  chart: boolean
): readonly DefaultGroup[] {
  // Each button shows only when a mounted pane or listener takes its own pane.
  const shape = panes.shape && !!image?.shapeFormat;
  const objects = { shapeControls: !!image?.shapeFormat, chartControls: chart };
  return formattingBarChromeGroups(image, {
    direction,
    chart: panes.chart && chart,
    shape,
    ...objects,
  }).map((group) => {
    if (group.id === 'alignment') {
      return {
        id: group.id,
        labelKey: group.labelKey,
        entries: [{ slot: 'alignment' as ArrangementKey, Part: ToolbarAlignment }],
      };
    }
    return {
      id: group.id,
      labelKey: group.labelKey,
      entries: group.controls.map((control) => {
        const slot = chromeSlotId(group, control);
        return { slot: slot as ArrangementKey, Part: SHAPED_PARTS[slot] ?? iconPart(slot) };
      }),
    };
  });
}

const selectToolbarImage = (snapshot: EditorSnapshot) => snapshot.image;
const selectToolbarChart = (snapshot: EditorSnapshot) => snapshot.chart !== null;
const selectWriteLockCode = (snapshot: EditorSnapshot) => snapshot.writeLock?.code ?? '';
const selectToolbarDisabled = (snapshot: EditorSnapshot) =>
  snapshot.isLoading || snapshot.isOpening === true;
const selectTableChromeVisible = (snapshot: EditorSnapshot) => snapshot.table !== null;

function isValueSlot(slot: ArrangementKey): boolean {
  return slot === 'alignment' || slot in SHAPED_PARTS;
}

function slotOfChild(child: VNode): ArrangementKey | null {
  const unwrapped = unwrapFragment(child, slotOfChild);
  if (unwrapped !== null) return unwrapped as ArrangementKey;
  const slot = docxSlotOf(child);
  if (slot) return slot as ArrangementKey;
  const type = child.type;
  if (typeof type === 'object' && type !== null && 'docxToolbarSlot' in type) {
    // A template passes the prop as `slot-id`, a render function as `slotId`.
    const slotId = child.props?.slotId ?? child.props?.['slot-id'];
    return typeof slotId === 'string' ? (slotId as ArrangementKey) : null;
  }
  if (typeof type === 'object' && type !== null && 'docxToolbarPart' in type) {
    // A template passes the prop as `slot-id`, a render function as `slotId`.
    const slotProp = child.props?.slotId ?? child.props?.['slot-id'] ?? child.props?.slot;
    if (typeof slotProp === 'string') return slotProp as ArrangementKey;
  }
  return null;
}

function isHiddenOverride(vnode: VNode | undefined): boolean {
  if (!vnode) return false;
  // A template's bare `hidden` attribute arrives as an empty string.
  return vnodeFlag(vnode.props?.hidden);
}

function walkForTableChromeParts(nodes: VNode[]): boolean {
  for (const node of nodes) {
    const slot = slotOfChild(node);
    if (slot != null && (TABLE_CHROME_SLOTS as readonly string[]).includes(slot)) return true;
    if (node.children) {
      const inner = flattenChildren(node.children);
      if (walkForTableChromeParts(inner)) return true;
    }
  }
  return false;
}

/** @public */
export interface DocxEditorToolbarProps {
  className?: string;
  t?: ToolbarTranslate;
  onSave?: () => void;
  preset?: boolean;
  overflow?: boolean;
  /**
   * `false` hides the status the bar shows while edits at the selection are refused
   * (`snapshot().writeLock`). Default `true`. A `Toolbar.WriteLockStatus` you place shows
   * anyway. The packaged `<DocxEditor>` turns it off while it shows its write-lock notice.
   */
  writeLockStatus?: boolean;
  children?: DocxEditorChildren;
}

/** @public */
export interface DocxEditorToolbarNamespace {
  (props: DocxEditorToolbarProps): VNode;
  readonly Button: typeof ToolbarButton;
  readonly Action: typeof ToolbarAction;
  readonly Separator: typeof ToolbarSeparator;
  /**
   * A group of the preset bar: host content that is measured and collapses into the "⋯"
   * panel, or, with a built-in id, controls added to that group or the group hidden.
   */
  readonly Group: typeof ToolbarHostGroup;
  /** Replaces one built-in slot with arbitrary content, in the slot's place. */
  readonly Slot: typeof ToolbarSlot;
  /** Opens a comment draft on the selection in the review rail. */
  readonly AddComment: typeof ToolbarAddComment;
  /**
   * Why the bar is disabled, while the editor refuses edits at the selection. The preset bar
   * shows it at its end; place it yourself in a bar with `preset` set to false.
   */
  readonly WriteLockStatus: typeof ToolbarWriteLockStatus;
  readonly Undo: ToolbarPartComponent;
  readonly Redo: ToolbarPartComponent;
  readonly Bold: ToolbarPartComponent;
  readonly Italic: ToolbarPartComponent;
  readonly Underline: ToolbarPartComponent;
  readonly Strike: ToolbarPartComponent;
  readonly Link: ToolbarPartComponent;
  readonly ClearFormatting: ToolbarPartComponent;
  readonly Superscript: ToolbarPartComponent;
  readonly Subscript: ToolbarPartComponent;
  readonly Alignment: ToolbarAlignmentComponent;
  readonly AlignLeft: ToolbarPartComponent;
  readonly AlignCenter: ToolbarPartComponent;
  readonly AlignRight: ToolbarPartComponent;
  readonly AlignJustify: ToolbarPartComponent;
  readonly LeftToRight: ToolbarPartComponent;
  readonly RightToLeft: ToolbarPartComponent;
  readonly LineSpacing: ToolbarSlotPartComponent;
  readonly BulletList: ToolbarPartComponent;
  readonly NumberedList: ToolbarPartComponent;
  readonly Outdent: ToolbarPartComponent;
  readonly Indent: ToolbarPartComponent;
  readonly ImageInsert: ToolbarPartComponent;
  readonly ImageWrap: ImageWrapPartComponent;
  /** The Insert chart dropdown (`insert.chart`). */
  readonly ChartInsert: ChartInsertPartComponent;
  readonly ImageAltText: ImageAltTextPartComponent;
  readonly ImageProperties: ToolbarPartComponent;
  readonly TableInsert: ToolbarPartComponent;
  readonly TableBorderTarget: TableBorderTargetNamespace;
  readonly TableBorderColor: TableBorderColorNamespace;
  readonly TableBorderStyle: TableBorderStyleNamespace;
  readonly TableBorderWidth: TableBorderWidthNamespace;
  readonly TableCellFill: TableCellFillNamespace;
  /** Merge the selected cells. */
  readonly TableMergeCells: ToolbarPartComponent;
  /** Open the Split cells dialog. */
  readonly TableSplitCell: ToolbarPartComponent;
  readonly Comments: ToolbarPartComponent;
  readonly FontFamily: typeof FontFamily;
  readonly FontSize: ToolbarSlotPartComponent;
  readonly FontColor: ToolbarColorSplitComponent;
  readonly Highlight: ToolbarColorSplitComponent;
  readonly Zoom: ToolbarSlotPartComponent;
  readonly StylePicker: typeof ParagraphStyle;
  readonly EditingMode: ToolbarSlotPartComponent;
  readonly Reviewers: typeof ToolbarReviewers;
  /** The Language picker (`review.language`); not in the default bar. */
  readonly Language: typeof ToolbarLanguage;
  /** Automatic hyphenation (`layout.hyphenation`), a toggle; not in the default bar. */
  readonly Hyphenation: ToolbarPartComponent;
  readonly Save: ToolbarSlotPartComponent;
  readonly ContentControlShowAll: ToolbarPartComponent;
  readonly ContentControlFormFill: ToolbarPartComponent;
  readonly ContentControlInspector: ToolbarPartComponent;
  readonly ContentControlRemove: ToolbarPartComponent;
}

const DocxEditorToolbarRoot = defineComponent({
  name: 'DocxEditorToolbar',
  props: {
    className: { type: String, default: undefined },
    t: { type: Function as PropType<ToolbarTranslate>, default: undefined },
    onSave: { type: Function as PropType<() => void>, default: undefined },
    preset: { type: Boolean, default: true },
    overflow: { type: Boolean, default: true },
    writeLockStatus: { type: Boolean, default: true },
  },
  setup(props, { slots }) {
    const scopeClassName = useChromeScopeClassName();
    provide(
      ToolbarContext,
      computed(() => ({ t: props.t, onSave: props.onSave }))
    );
    const label = useToolbarLabel();
    const image = useEditorState(selectToolbarImage);
    const editorRef = useDocxEditor();
    const chart = useEditorState(selectToolbarChart);
    const toolbarDisabled = useEditorState(selectToolbarDisabled);
    const tableChromeVisible = useEditorState(selectTableChromeVisible);
    // A right-to-left interface language puts the paragraph direction buttons in the bar.
    const chromeDir = useChromeDir();
    const defaultGroups = computed(() =>
      // Edit chart and Format shape show only when the host can show a side panel.
      buildDefaultGroups(
        image.value,
        chromeDir.value === 'rtl',
        {
          chart: chartPaneAvailable(editorRef.value),
          shape: shapePaneAvailable(editorRef.value),
        },
        chart.value
      )
    );
    const defaultSlots = computed(
      () =>
        new Set(defaultGroups.value.flatMap((group) => group.entries.map((entry) => entry.slot)))
    );
    // Which groups exist depends on the children, which Vue only renders inside `render`. The
    // render writes the answer here and the measuring hook reads it after the render.
    const layout = shallowRef<{
      groups: readonly ToolbarFitGroup[];
      order: readonly string[];
    }>({
      groups: [],
      order: [],
    });
    const measuring = computed(() => props.preset && props.overflow);
    // A lock change re-measures: the status may mount or unmount with it.
    const writeLockCode = useEditorState(selectWriteLockCode);
    const { attach, overflow } = useToolbarOverflow(
      () => measuring.value,
      () => layout.value.groups,
      () => layout.value.order,
      () => writeLockCode.value
    );

    return () => {
      const allKids = flattenChildren(slots.default?.());
      // A part the host placed in a preset bar renders where the bar puts its own, once.
      const placed = props.preset && allKids.some((kid) => kid.type === ToolbarWriteLockStatus);
      const kids = placed ? allKids.filter((kid) => kid.type !== ToolbarWriteLockStatus) : allKids;
      const showWriteLock = props.writeLockStatus || placed;
      let content: VNode | VNode[] | null;

      if (!props.preset) {
        content = kids;
      } else {
        const parsed = readToolbarChildren<ArrangementKey>(
          kids,
          slotOfChild,
          (slot) => defaultSlots.value.has(slot),
          (slot) => (TABLE_CHROME_SLOTS as readonly string[]).includes(slot)
        );
        const { overrides, tableOverrides, appended } = parsed;
        const arranged = arrangeGroups(defaultGroups.value, parsed);
        const collapsible: ToolbarFitGroup[] = [
          ...arranged
            .filter((group) => !group.pinned)
            .map((group) => ({ id: group.id, items: groupItems(group, overrides) })),
          // Table chrome is one unit: its border controls act together on one target.
          ...(tableChromeVisible.value
            ? [{ id: TABLE_CONTEXTUAL_GROUP_ID, items: [TABLE_CONTEXTUAL_GROUP_ID] }]
            : []),
        ];
        const priorities = new Map<string, number>();
        for (const group of arranged) {
          if (group.priority !== undefined) priorities.set(group.id, group.priority);
        }
        const order = collapseOrder(
          collapsible.map((group) => group.id),
          TOOLBAR_COLLAPSE_ORDER,
          priorities
        );
        if (
          toolbarGroupsKey(layout.value.groups) !== toolbarGroupsKey(collapsible) ||
          layout.value.order.join('\u0000') !== order.join('\u0000')
        ) {
          layout.value = { groups: collapsible, order };
        }

        const render = (entry: DefaultEntry) => {
          const override = overrides.get(entry.slot);
          if (override) return override;
          return h(entry.Part);
        };

        const renderTable = (entry: DefaultEntry) => {
          const override = tableOverrides.get(entry.slot);
          if (override) return override;
          return h(entry.Part);
        };

        const bar: VNode[] = [];
        const sections: ToolbarOverflowSection[] = [];
        let drawn = 0;
        for (const group of arranged) {
          // The group's controls in bar order. When the bar runs out of width they leave from
          // the END, one at a time, so the bar keeps a prefix and "⋯" holds the rest.
          const items = groupItems(group, overrides);
          const entryBySlot = new Map<string, DefaultEntry>(
            group.entries.map((entry) => [entry.slot, entry])
          );
          const shown = group.pinned
            ? items.length
            : toolbarShownCount(overflow.value, group.id, items.length);
          const hidden = items.slice(shown);
          if (hidden.length > 0) {
            const rows = hidden.flatMap((item) => {
              const entry = entryBySlot.get(item);
              if (!entry) return [];
              const override = overrides.get(entry.slot);
              // A `Toolbar.Slot` may give its own panel content.
              const panelContent =
                override?.type === ToolbarSlot
                  ? (override.props?.overflowContent ?? override.props?.['overflow-content'])
                  : undefined;
              // Parts that open a dialog, menu, or popover draw their own full-width row,
              // so the whole row presses the control. Their popups stay inside the part.
              const row =
                !override && PANEL_ROW_SLOTS.has(entry.slot) ? (
                  <ToolbarPanelRow>{{ default: () => render(entry) }}</ToolbarPanelRow>
                ) : override || isValueSlot(entry.slot) ? (
                  <ToolbarOverflowControl label={labelOf(label, entry, group.labelKey)}>
                    {{
                      default: () =>
                        typeof panelContent === 'function'
                          ? (panelContent as () => VNode)()
                          : render(entry),
                    }}
                  </ToolbarOverflowControl>
                ) : (
                  <ToolbarOverflowItem slot={entry.slot as ChromeSlotId} />
                );
              return [<Fragment key={entry.slot}>{row}</Fragment>];
            });
            const extra = toolbarHostPanelShown(group.extras.length > 0, hidden)
              ? hostPanelContent(group)
              : null;
            if (extra !== null) rows.push(<Fragment key="host">{extra}</Fragment>);
            if (rows.length > 0) {
              sections.push({
                id: group.id,
                labelKey: group.labelKey,
                ...(group.heading ? { label: hostGroupText(group.heading, label) } : {}),
                children: rows,
              });
            }
          }
          if (shown === 0) continue;
          if (drawn > 0) bar.push(h(ToolbarSeparator, { key: `separator-${group.id}` }));
          drawn += 1;
          bar.push(
            h(
              'div',
              {
                key: group.id,
                class: `docx-toolbar__group${group.className ? ` ${group.className}` : ''}`,
                ...(group.heading
                  ? { role: 'group', 'aria-label': hostGroupText(group.heading, label) }
                  : {}),
                ...(group.pinned ? { [FIXED_ATTRIBUTE]: '' } : { [GROUP_ATTRIBUTE]: group.id }),
              },
              items.slice(0, shown).map((item) => {
                const entry = entryBySlot.get(item);
                return h(
                  'div',
                  { key: item, class: 'docx-toolbar__item', [ITEM_ATTRIBUTE]: item },
                  entry ? [render(entry)] : [...group.extras]
                );
              })
            )
          );
        }

        // The selected object's own groups lead the menu, under the table controls.
        const ordered = orderToolbarOverflowSections(sections);
        const tableOverflowed = overflow.value.has(TABLE_CONTEXTUAL_GROUP_ID);
        if (tableChromeVisible.value && tableOverflowed) {
          const rows = TABLE_CONTEXTUAL_GROUP.entries.flatMap((entry) => {
            const override = tableOverrides.get(entry.slot);
            if (isHiddenOverride(override)) return [];
            return [
              <Fragment key={entry.slot}>
                <ToolbarOverflowControl
                  label={labelOf(label, entry, TABLE_CONTEXTUAL_GROUP.labelKey)}
                >
                  {{ default: () => renderTable(entry) }}
                </ToolbarOverflowControl>
              </Fragment>,
            ];
          });
          if (rows.length > 0) {
            // Keep contextual controls at the top of More. Table pickers render inside the
            // panel, so their trigger must remain visible when opening one temporarily lifts
            // the panel's scroll clipping.
            ordered.unshift({
              id: TABLE_CONTEXTUAL_GROUP.id,
              labelKey: TABLE_CONTEXTUAL_GROUP.labelKey,
              children: rows,
            });
          }
        }

        content = [
          ...bar,
          ...(tableChromeVisible.value && !tableOverflowed
            ? [h(ToolbarSeparator, { key: 'separator-contextual-table' })]
            : []),
          ...(!tableOverflowed
            ? [
                h(
                  'div',
                  {
                    class: 'docx-toolbar__contextual',
                    [GROUP_ATTRIBUTE]: TABLE_CONTEXTUAL_GROUP_ID,
                  },
                  // The provider hears selectionChange before the toolbar snapshot.
                  // Keep the measured wrapper, but insert its controls in the same
                  // render that adds their width to the overflow calculation.
                  tableChromeVisible.value
                    ? h(TableChromeGroup, { overrides: tableOverrides })
                    : undefined
                ),
              ]
            : []),
          // Loose host children never collapse: they have no group, and so no label for a
          // panel section. A host that wants them to collapse puts them in a Toolbar.Group.
          ...(appended.length > 0
            ? [h('div', { class: 'docx-toolbar__group', [FIXED_ATTRIBUTE]: '' }, [...appended])]
            : []),
          ...(showWriteLock ? [h(ToolbarWriteLockStatus)] : []),
          ...(ordered.length > 0 ? [h(ToolbarOverflow, { sections: ordered })] : []),
        ];
      }

      const needsTableProvider = props.preset || walkForTableChromeParts(kids);

      const inner = needsTableProvider
        ? h(TableChromeProvider, null, {
            default: () => (Array.isArray(content) ? content : [content]),
          })
        : content;

      // The host sits INSIDE the toolbar element and teleports the dialog to the body. A
      // host wrapping the element would make this component's root a fragment, and Vue
      // then drops every fallthrough attribute the host passes — `class`, `style`, `id`.
      return h(
        'fieldset',
        {
          ref: (el: unknown) => attach(el as HTMLFieldSetElement | null),
          disabled: toolbarDisabled.value,
          'aria-label': props.t?.('formattingBar.label') ?? label('formattingBar.label'),
          'data-testid': 'docx-toolbar',
          class: `${scopeClassName()}docx-toolbar${props.className ? ` ${props.className}` : ''}`,
          dir: chromeDir.value,
          ...(measuring.value ? { 'data-overflow': '' } : {}),
          onMousedown: guardToolbarMousedown,
        },
        [
          h(ParagraphDialogHost, null, {
            default: () => [h(ToolbarPartScope, null, { default: () => [inner] })],
          }),
        ]
      );
    };
  },
});

/**
 * The bar carries the scope class, and its shape and chart parts render compact. Inside the
 * paragraph dialog host's slot, so the dialog it teleports to the body keeps its own scope.
 */
const ToolbarPartScope = defineComponent({
  name: 'ToolbarPartScope',
  setup(_, { slots }) {
    provide(ScopedByAncestorContext, true);
    provide(ObjectControlVariantContext, 'compact');
    return () => slots.default?.();
  },
});

/**
 * A group's collapsible controls, in bar order (see core's `toolbarGroupItems`). A slot removed
 * with `hidden` takes no place.
 */
function groupItems(
  group: ArrangedGroup,
  overrides: ReadonlyMap<ArrangementKey, VNode>
): readonly string[] {
  const slots = group.entries
    .filter((entry) => !isHiddenOverride(overrides.get(entry.slot)))
    .map((entry) => entry.slot);
  return toolbarGroupItems(slots, group.extras.length > 0);
}

type HostGroupHeading = Pick<DocxEditorToolbarGroupProps, 'id' | 'label' | 'labelKey'>;

/** A group as the preset bar renders it: built-in or host-owned, in bar order. */
interface ArrangedGroup {
  readonly id: string;
  /** Panel heading key of a built-in group. */
  readonly labelKey: string;
  /** A host group's heading props, resolved with the toolbar's `t` at render. */
  readonly heading: HostGroupHeading | undefined;
  readonly entries: readonly DefaultEntry[];
  /** Host content: a host group's children, or controls added to a built-in group. */
  readonly extras: readonly VNode[];
  readonly pinned: boolean;
  readonly priority: number | undefined;
  readonly overflowContent: (() => DocxEditorChildren) | undefined;
  readonly className: string | undefined;
  readonly host: boolean;
}

/**
 * The bar's groups: the built-in ones with their `Toolbar.Group` changes applied, and the
 * host's own groups placed by {@link arrangeToolbarGroups}. A group with nothing left to
 * render (hidden, or every slot hidden and no host content) is dropped, so it leaves no
 * empty box and no separator in the bar or the panel.
 */
function arrangeGroups(
  defaultGroups: readonly DefaultGroup[],
  parsed: ToolbarChildren<ArrangementKey>
): readonly ArrangedGroup[] {
  const specs = new Map(parsed.groups.map((spec) => [spec.id, spec]));
  const builtInIds = new Set(defaultGroups.map((group) => group.id));
  const byId = new Map<string, ArrangedGroup>();
  for (const group of defaultGroups) {
    const spec = specs.get(group.id);
    if (spec) warnBuiltInGroupProps(spec);
    if (spec?.hidden) continue;
    const extras = spec?.children ?? [];
    const visible = group.entries.some(
      (entry) => !isHiddenOverride(parsed.overrides.get(entry.slot))
    );
    if (!visible && extras.length === 0) continue;
    byId.set(group.id, {
      id: group.id,
      labelKey: group.labelKey,
      heading: undefined,
      entries: group.entries,
      extras,
      pinned: spec?.pinned ?? TOOLBAR_PINNED_GROUPS.has(group.id),
      priority: spec?.priority,
      overflowContent: spec?.overflowContent,
      className: spec?.className,
      host: false,
    });
  }
  for (const spec of parsed.groups) {
    if (spec.id === TABLE_CONTEXTUAL_GROUP_ID) warnReservedGroupId(spec.id);
  }
  const hosts = parsed.groups.filter(
    (spec) => !builtInIds.has(spec.id) && spec.id !== TABLE_CONTEXTUAL_GROUP_ID
  );
  for (const spec of hosts) {
    if (spec.hidden || !spec.children || spec.children.length === 0) continue;
    byId.set(spec.id, {
      id: spec.id,
      labelKey: spec.labelKey ?? spec.id,
      heading: { id: spec.id, label: spec.label, labelKey: spec.labelKey },
      entries: [],
      extras: spec.children,
      pinned: spec.pinned === true,
      priority: spec.priority,
      overflowContent: spec.overflowContent,
      className: spec.className,
      host: true,
    });
  }
  const known = [...builtInIds, ...hosts.map((spec) => spec.id)];
  for (const spec of hosts) {
    if (spec.after !== undefined && !known.includes(spec.after)) {
      warnUnknownGroupAnchor(spec.id, spec.after, known);
    }
  }
  for (const child of parsed.appended) {
    // A `Toolbar.Slot` exists only to take a slot's place, so landing here is a mistake.
    if (child.type !== ToolbarSlot) continue;
    const slot = String(child.props?.slotId ?? child.props?.['slot-id']) as ChromeSlotId;
    warnSlotOutsideArrangement(slot, chromeControlForSlot(slot) !== null);
  }
  // Placed over EVERY built-in id, hidden ones included, so `after` still finds its anchor.
  const order = arrangeToolbarGroups(
    defaultGroups.map((group) => group.id),
    hosts.map((spec) => ({ id: spec.id, after: spec.after }))
  );
  return order.flatMap((id) => {
    const group = byId.get(id);
    return group ? [group] : [];
  });
}

/** Props of a built-in `Toolbar.Group` that only a host group uses. */
function warnBuiltInGroupProps(
  spec: Pick<DocxEditorToolbarGroupProps, 'id' | 'label' | 'labelKey' | 'after'>
): void {
  for (const setting of ['label', 'labelKey', 'after'] as const) {
    if (spec[setting] !== undefined) warnBuiltInGroupSetting(spec.id, setting);
  }
}

/** A collapsed group's host content in the panel, or null when it has none. */
function hostPanelContent(group: ArrangedGroup): VNode | null {
  // `overflowContent` renders even without children, so a built-in group can add a panel
  // row of its own.
  if (group.overflowContent) return h(Fragment, null, [group.overflowContent() as VNode]);
  if (group.extras.length === 0) return null;
  return h(ToolbarPanelPlacement, null, { default: () => [...group.extras] });
}

function labelOf(
  label: (key: string) => string,
  entry: DefaultEntry,
  groupLabelKey: string
): string {
  const control = entry.slot === 'alignment' ? null : chromeControlForSlot(entry.slot);
  return label(control?.labelKey ?? groupLabelKey);
}

/** @public */
export const DocxEditorToolbar = Object.assign(DocxEditorToolbarRoot, {
  Button: ToolbarButton,
  Action: ToolbarAction,
  Separator: ToolbarSeparator,
  Group: ToolbarHostGroup,
  Slot: ToolbarSlot,
  AddComment: ToolbarAddComment,
  WriteLockStatus: ToolbarWriteLockStatus,
  Undo: ToolbarUndo,
  Redo: ToolbarRedo,
  Bold: ToolbarBold,
  Italic: ToolbarItalic,
  Underline: ToolbarUnderline,
  Strike: ToolbarStrike,
  Link: ToolbarLink,
  ClearFormatting: ToolbarClearFormatting,
  Superscript: ToolbarSuperscript,
  Subscript: ToolbarSubscript,
  Alignment: ToolbarAlignment,
  AlignLeft: ToolbarAlignLeft,
  AlignCenter: ToolbarAlignCenter,
  AlignRight: ToolbarAlignRight,
  AlignJustify: ToolbarAlignJustify,
  LeftToRight: ToolbarLeftToRight,
  RightToLeft: ToolbarRightToLeft,
  LineSpacing: ToolbarLineSpacing,
  BulletList: ToolbarBulletList,
  NumberedList: ToolbarNumberedList,
  Outdent: ToolbarOutdent,
  Indent: ToolbarIndent,
  ImageInsert: ToolbarImageInsert,
  ImageWrap: ToolbarImageWrap,
  ChartInsert: ToolbarChartInsert,
  ImageAltText: ToolbarImageAltText,
  ImageProperties: ToolbarImageProperties,
  TableInsert: ToolbarTableInsert,
  TableBorderTarget: ToolbarTableBorderTarget,
  TableBorderColor: ToolbarTableBorderColor,
  TableBorderStyle: ToolbarTableBorderStyle,
  TableBorderWidth: ToolbarTableBorderWidth,
  TableCellFill: ToolbarTableCellFill,
  TableMergeCells: ToolbarTableMergeCells,
  TableSplitCell: ToolbarTableSplitCell,
  Comments: ToolbarComments,
  FontFamily,
  FontSize: ToolbarFontSize,
  FontColor: ToolbarFontColor,
  Highlight: ToolbarHighlight,
  Zoom: ToolbarZoom,
  StylePicker: ParagraphStyle,
  EditingMode: ToolbarEditingMode,
  Reviewers: ToolbarReviewers,
  Language: ToolbarLanguage,
  Hyphenation: ToolbarHyphenation,
  Save: ToolbarSave,
  ContentControlShowAll: ToolbarContentControlShowAll,
  ContentControlFormFill: ToolbarContentControlFormFill,
  ContentControlInspector: ToolbarContentControlInspector,
  ContentControlRemove: ToolbarContentControlRemove,
}) as unknown as DocxEditorToolbarNamespace;

export { useFontFamily, useParagraphStyle };
