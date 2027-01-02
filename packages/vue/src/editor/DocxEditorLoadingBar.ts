import {
  defineComponent,
  h,
  mergeProps,
  type CSSProperties,
  type PropType,
  type SlotsType,
  type VNode,
} from 'vue';
import type { EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';
import type { TFunction } from '@docx-editor.dev/i18n';
import type { DocxEditorChildren } from '../docx-editor-children';
import { useTranslation } from '../i18n';
import { useEditorState } from './useEditorState';

const selectProgress = (snapshot: EditorSnapshot): number | null =>
  snapshot.loadingProgress ?? null;
const selectFailed = (snapshot: EditorSnapshot) => snapshot.openFailure != null;

/**
 * What a custom loading bar receives.
 *
 * @public
 */
export interface DocxEditorLoadingBarContext {
  /** How far the document has loaded, from 0 to 1. Above 0 from the start of the load. */
  readonly progress: number;
  /** The packaged accessible name, already translated. */
  readonly label: string;
}

/** Props for `DocxEditorLoadingBar`. @public */
export interface DocxEditorLoadingBarProps {
  /** Appended after the default bar class. Set `color` to change the color of the bar. */
  className?: string;
  style?: CSSProperties;
  t?: TFunction;
  /**
   * Your own bar, in place of the packaged one. The default slot does the same and wins over
   * this prop. It renders only while a document loads, in an element without height below the
   * toolbar, so it does not move the page. Clicks go through it. It replaces the packaged bar,
   * so `className` and `style` do not apply.
   */
  children?: (context: DocxEditorLoadingBarContext) => DocxEditorChildren;
}

/**
 * The thin bar that shows as soon as a long document starts to load, and fills until all its
 * pages are ready (`snapshot().loadingProgress`). Put it in your `DocxEditorToolbar`: it draws
 * along the bottom edge of the toolbar and follows its corners. Anywhere else it is a strip as
 * wide as its container. It takes no space, so the page does not move when the bar shows or
 * goes. Fill the default slot to render your own bar from the same state.
 *
 * @public
 */
export const DocxEditorLoadingBar = defineComponent({
  name: 'DocxEditorLoadingBar',
  inheritAttrs: false,
  props: {
    className: { type: String, default: undefined },
    style: { type: Object as PropType<CSSProperties>, default: undefined },
    t: { type: Function as PropType<TFunction>, default: undefined },
    children: {
      type: Function as PropType<DocxEditorLoadingBarProps['children']>,
      default: undefined,
    },
  },
  slots: Object as SlotsType<{
    /** Your own bar, in place of the packaged one. */
    default?: (context: DocxEditorLoadingBarContext) => VNode[];
  }>,
  setup(props, { attrs, slots }) {
    const loading = useEditorState(selectProgress);
    const failed = useEditorState(selectFailed);
    const { t: ambient } = useTranslation();
    return () => {
      const progress = loading.value;
      const label = (props.t ?? ambient)('loading.label');
      const custom =
        slots.default ?? (typeof props.children === 'function' ? props.children : undefined);
      if (custom)
        return h(
          'div',
          { class: 'docx-loading-bar-host', ...(progress === null ? {} : { 'data-loading': '' }) },
          progress === null ? undefined : [custom({ progress, label })]
        );
      // The element stays when the pages are ready, so the stylesheet can fade it out. The fill
      // is another element then: the next load starts at its own width and does not shrink from
      // full. A document that did not open leaves the fill empty, so it does not look complete.
      return h(
        'div',
        mergeProps(attrs, {
          class: props.className ? `docx-loading-bar ${props.className}` : 'docx-loading-bar',
          ...(props.style ? { style: props.style } : {}),
          ...(progress === null
            ? { 'aria-hidden': true }
            : {
                'data-loading': '',
                role: 'progressbar',
                'aria-label': label,
                'aria-valuemin': 0,
                'aria-valuemax': 100,
                'aria-valuenow': Math.round(progress * 100),
              }),
        }),
        [
          h('div', {
            key: progress === null ? 'ready' : 'loading',
            class: 'docx-loading-bar__fill',
            style: { transform: `scaleX(${progress ?? (failed.value ? 0 : 1)})` },
          }),
        ]
      );
    };
  },
});
