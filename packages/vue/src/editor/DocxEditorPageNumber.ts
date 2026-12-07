import {
  Teleport,
  defineComponent,
  h,
  inject,
  ref,
  watch,
  type CSSProperties,
  type InjectionKey,
  type PropType,
} from 'vue';
import { hostWindowOf } from '@docx-editor.dev/core/editor';
import type { EditorSnapshot } from '@docx-editor.dev/core/contracts/editor';
import { useTranslation } from '../i18n';
import { useDocxEditor } from './context';
import { useNavigationViewportElement } from './navigation/navigation-layout';
import { useEditorState } from './useEditorState';
import { useChromeDark, useChromeScopeClassName } from './color-mode-context';
import { useViewportOverlayHost } from './viewport-context';

const HIDE_DELAY_MS = 600;
// No count while a document opens: its layout is still partial, so a total would be wrong.
const selectTotalPages = (snapshot: EditorSnapshot): number =>
  snapshot.isOpening === true ? 0 : snapshot.page.total;

/** Internal bridge from the batteries-included editor's `t` prop to this composition part. */
export const PageNumberTranslationContext: InjectionKey<((key: string) => string) | null> = Symbol(
  'PageNumberTranslationContext'
);

/** Props for `DocxEditor.PageNumber`. @public */
export interface DocxEditorPageNumberProps {
  className?: string;
  style?: CSSProperties;
}

/**
 * Floating localized page readout for the active `DocxEditorViewport`.
 *
 * It appears while a multi-page document scrolls and fades after 600 ms of inactivity. It is
 * positioned `absolute` against the nearest positioned ancestor, so give the element that holds
 * the viewport `position: relative`.
 *
 * Place it as a sibling of the viewport or inside it. Inside the viewport, it renders into the
 * viewport's parent element, so it stays in view while the pages scroll.
 *
 * @example
 * ```vue
 * <div style="position: relative; height: 100%">
 *   <DocxEditorViewport>
 *     <DocxEditorContent />
 *   </DocxEditorViewport>
 *   <DocxEditorPageNumber />
 * </div>
 * ```
 *
 * @public
 */
export const DocxEditorPageNumber = defineComponent({
  name: 'DocxEditorPageNumber',
  props: {
    className: { type: String, default: undefined },
    style: { type: Object as PropType<CSSProperties>, default: undefined },
  },
  setup(props) {
    const ancestorScope = useChromeScopeClassName();
    const chromeDark = useChromeDark();
    const editorRef = useDocxEditor();
    const viewport = useNavigationViewportElement();
    // Inside the scroll container, an absolute overlay scrolls away with the pages.
    const { inside, target: overlayTarget } = useViewportOverlayHost(viewport);
    const total = useEditorState(selectTotalPages);
    const { t } = useTranslation();
    const translate = inject(PageNumberTranslationContext, null);
    const current = ref(1);
    const visible = ref(false);

    watch(
      [editorRef, total, viewport],
      ([editor, pageTotal, vp], _previous, onCleanup) => {
        visible.value = false;
        if (!editor || !vp || pageTotal <= 1) return;
        const win = hostWindowOf(vp);
        // The chip stays hidden until a scroll, which reads the viewport page. Until then the
        // label shows the snapshot's page, a published read. `getCurrentPage` would finish a
        // pending layout pass here: a new page total often arrives while one is pending, for
        // example when a collaboration room installs its document, and the pass would then
        // run in this task.
        current.value = editor.snapshot().page.current;
        let hideTimer: number | null = null;
        const onScroll = () => {
          current.value = editor.getCurrentPage('viewport');
          visible.value = true;
          if (hideTimer) win.clearTimeout(hideTimer);
          hideTimer = win.setTimeout(() => {
            visible.value = false;
          }, HIDE_DELAY_MS);
        };
        vp.addEventListener('scroll', onScroll, { passive: true });
        onCleanup(() => {
          vp.removeEventListener('scroll', onScroll);
          if (hideTimer) win.clearTimeout(hideTimer);
        });
      },
      { flush: 'post' }
    );

    return () => {
      if (total.value <= 1) return null;
      const target = overlayTarget.value?.host ?? null;
      // The viewport scoped everything inside it; its parent may not be scoped.
      const scopeClassName = target
        ? overlayTarget.value?.scoped
          ? ''
          : `docx-editor ${chromeDark.value ? 'dark ' : ''}`
        : ancestorScope();
      const label = translate
        ? translate('viewer.pageIndicator')
            .replace(/\{current\}/g, String(current.value))
            .replace(/\{total\}/g, String(total.value))
        : t('viewer.pageIndicator', { current: current.value, total: total.value });
      const chip = h(
        'div',
        {
          class: `${scopeClassName}docx-editor-shell__page-indicator-chip docx-editor__page-number${
            props.className ? ` ${props.className}` : ''
          }`,
          style: props.style,
          'data-visible': visible.value ? 'true' : 'false',
          role: 'status',
          ariaLive: 'polite',
        },
        label
      );
      if (!inside) return chip;
      // Before the viewport mounts its parent is unknown; render nothing until it is.
      return target ? h(Teleport, { to: target }, [chip]) : null;
    };
  },
});
