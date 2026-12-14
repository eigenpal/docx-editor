/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The package builds its React and Vue entries together; this file uses Vue's JSX runtime.
/** @jsxImportSource vue */

import { ReviewCommentRecovery } from './review-comment-recovery.tsx';
import {
  cloneVNode,
  computed,
  defineComponent,
  getCurrentInstance,
  h,
  inject,
  isVNode,
  mergeProps,
  onBeforeUnmount,
  onMounted,
  onUnmounted,
  provide,
  ref,
  shallowRef,
  watch,
  watchEffect,
  type ComputedRef,
  type PropType,
  type VNode,
  type VNodeArrayChildren,
} from 'vue';
import {
  reviewPaneListsItem,
  type ReviewAuthorInfo,
  isDomNode,
  isHTMLElementNode,
  hostDocumentOf,
  hostWindowOf,
} from '@docx-editor.dev/core/editor';
import { pinCommentDraft, type CommentDraftTarget } from '../review/comment-draft-target.ts';
import type { ReviewRevisionKind } from '@docx-editor.dev/core/contracts/editor';
import {
  ReviewRailContext,
  useDocxEditor,
  useEditorEvent,
  useEditorState,
  useReviewAuthors,
  useReviewGutter,
  useChromeDir,
  useTranslation,
  REVIEW_PANE_GUTTER,
  type ReviewRailRegistry,
} from '@docx-editor.dev/vue';
import { useReviewWithRevision, type ReviewItemView, type UseReviewReturn } from './useReview.ts';
import { provideEditorRenderRevision, useEditorRenderRevision } from './useEditorRenderRevision.ts';
import {
  cloneReviewCard,
  listCardTemplate,
  partitionReviewChildren,
  slotNodes,
  useSlotMemo,
} from './review-composition.ts';
import { hasFormattingBalloon } from './review-balloon-anchor.ts';
import {
  COLLAPSE_DISPLACEMENT_PX,
  COLLAPSED_CARD_HEIGHT,
  COMPACT_CARD_WIDTH,
  COMPOSE_KEY,
  DEFAULT_CARD_HEIGHT,
  NO_PLACEMENT_REVIEW_QUERY,
  PAIRED_REVIEW_QUERY,
  RAIL_OVERSCAN,
  guardMousedown,
  selectCommentMarkers,
  selectDocumentAbsent,
  selectDocumentReadOnly,
  selectPaneOpening,
  selectRevisionsIn,
} from './review-shared.ts';
import { useRailWindow } from './use-rail-window.ts';
import { createRailOverflow } from '../review/rail-overflow.ts';
import { revealFocusedReviewField } from '../review/review-field-focus.ts';
import { cardWindowOf, railWindowFollowsScroll } from '../review/rail-window.ts';
import {
  ReviewCardRailKey,
  ReviewContextKey,
  ReviewItemScope,
  keeper,
  useReviewItem,
  type ReviewCardActions,
  type ReviewCardRailValue,
  type ReviewRailValue,
} from './review-context.ts';
import { reviewRootsOf, sameEntries, sameFields } from '../review/review-roots.ts';
import type { ReviewActions } from './review-types.ts';
import { compactCardTop, stackRailCards, withDraftSlot } from '../review/rail-stack.ts';
import { useCardSizer } from './use-review-card-heights.ts';
import { resolveReviewAuthorInfo } from './review-author-styles.ts';
import {
  ReviewAccept,
  ReviewAuthor,
  ReviewAvatar,
  ReviewCard,
  ReviewDelete,
  ReviewDraft,
  ReviewEmpty,
  ReviewReject,
  ReviewRefusal,
  ReviewRefusalAnnouncer,
  ReviewReopen,
  ReviewReplies,
  ReviewReply,
  ReviewResolve,
  ReviewSummary,
  ReviewTime,
} from './review-card-parts.tsx';
import {
  ReviewAddComment,
  ReviewBalloon,
  ReviewList,
  ReviewMarkers,
} from './review-rail-parts.tsx';
import { listenForCommentClicks } from '../review/comment-click-opens-pane.ts';
import { bindReviewRailMetrics, ReviewRailMetricsKey } from './useReviewRailMetrics.ts';
import { isCompactReviewColumn } from '../review/rail-metrics.ts';

function takeRoot(key: string, fallback: VNode, parts: Record<string, VNode>): VNode {
  if (!(key in parts)) return fallback;
  const override = parts[key];
  if (!isVNode(override) || !isVNode(fallback)) return override;
  return cloneVNode(override, mergeProps(fallback.props ?? {}, override.props ?? {}));
}

const ReviewDraftMount = defineComponent({
  name: 'ReviewDraftMount',
  props: {
    top: { type: Number, required: true },
    left: { type: Number as PropType<number | null>, default: null },
  },
  setup(props) {
    return () => h(ReviewDraft, { top: props.top, left: props.left });
  },
});

function buildReviewActions(hook: UseReviewReturn, list: readonly ReviewItemView[]): ReviewActions {
  return {
    items: list,
    activeKey: hook.activeKey.value,
    activatedKey: hook.activatedKey.value,
    setActive: hook.setActive,
    accept: hook.accept,
    reject: hook.reject,
    adopt: hook.adopt,
    resolve: hook.resolve,
    reopen: hook.reopen,
    commentResolutionDisabledReason: hook.commentResolutionDisabledReason.value,
    remove: hook.remove,
    reply: hook.reply,
    edit: hook.edit,
    selectionAnchorY: hook.selectionAnchorY.value,
    comment: hook.comment,
    lastRefusal: hook.lastRefusal.value,
    paneOpen: hook.paneOpen.value,
    setPaneOpen: hook.setPaneOpen,
    ready: hook.ready.value,
  };
}

const ReviewRoot = defineComponent({
  name: 'DocxEditorReview',
  props: {
    className: String,
    asChild: Boolean,
    hidden: Boolean,
    t: {
      type: Function as PropType<(key: string, params?: Record<string, string | number>) => string>,
      default: undefined,
    },
    card: { type: Object as PropType<{ className?: string }>, default: undefined },
    furniture: { type: [Object, Array] as PropType<VNode | VNode[]>, default: undefined },
    preset: { type: Boolean, default: true },
    stack: { type: Boolean, default: true },
    gap: { type: Number, default: 8 },
    filter: {
      type: Function as PropType<(item: ReviewItemView) => boolean>,
      default: undefined,
    },
    structural: { type: Boolean, default: true },
    formatting: { type: Boolean, default: false },
  },
  setup(props, { slots }) {
    const instance = getCurrentInstance();
    const editorRef = useDocxEditor();
    const documentAbsent = useEditorState(selectDocumentAbsent);
    const readOnly = useEditorState(selectDocumentReadOnly);
    // Viewer preferences, live: `setRevisionMarkup` re-renders the rail with the new layout.
    const revisionsIn = useEditorState(selectRevisionsIn);
    const commentMarkers = useEditorState(selectCommentMarkers);
    const editorRevision = useEditorRenderRevision();

    const excludeRevisionKinds = computed((): readonly ReviewRevisionKind[] | undefined => {
      const excluded: ReviewRevisionKind[] = [];
      if (!props.structural) excluded.push('structural');
      if (!props.formatting) excluded.push('format');
      return excluded.length > 0 ? excluded : undefined;
    });

    // The pane lists each half of a replacement as its own card, so each stays reviewable.
    const railQuery = computed(() => ({
      pairReplacements: false,
      excludeRevisionKinds: excludeRevisionKinds.value?.filter((kind) => kind !== 'format'),
    }));

    watch(
      [editorRef, excludeRevisionKinds],
      () => {
        editorRef.value?.setReviewActivationExclusions(excludeRevisionKinds.value ?? null, {
          formattingKinds: ['rPrChange', 'pPrChange'],
        });
      },
      { immediate: true }
    );
    onUnmounted(() => {
      editorRef.value?.setReviewActivationExclusions(null);
    });

    provideEditorRenderRevision(editorRevision);
    // `revisionsIn: 'balloons'` reads replacement pairs so a typed-over range is one decision.
    const allReview = useReviewWithRevision(
      () => (revisionsIn.value === 'balloons' ? PAIRED_REVIEW_QUERY : NO_PLACEMENT_REVIEW_QUERY),
      editorRevision
    );
    const reviewHook = useReviewWithRevision(() => railQuery.value, editorRevision);
    const translation = useTranslation();
    const chromeDir = useChromeDir();
    const bundled = translation.t;
    const label = (key: string, params?: Record<string, string | number>) =>
      props.t?.(key, params) ?? bundled(key as never, params as never);

    const railRef = shallowRef<HTMLElement | null>(null);
    const railRegistry = inject(
      ReviewRailContext,
      shallowRef<ReviewRailRegistry>({
        mounted: 0,
        register: () => () => {},
        registerCommentDraft: () => () => {},
        requestCommentDraft: () => false,
      })
    );
    const mounted = ref(false);
    let unregisterRail: (() => void) | undefined;
    const syncRailRegistration = () => {
      if (!mounted.value || props.hidden) {
        unregisterRail?.();
        unregisterRail = undefined;
        return;
      }
      unregisterRail ??= railRegistry.value.register();
    };
    onMounted(() => {
      mounted.value = true;
      syncRailRegistration();
    });
    watch(() => props.hidden, syncRailRegistration);

    const open = computed(() => reviewHook.paneOpen.value);
    const gutter = useReviewGutter();
    const measuredGutterEnd = ref<number | null>(null);
    const compact = computed(() =>
      isCompactReviewColumn(
        open.value,
        measuredGutterEnd.value ?? gutter.value.inlineEnd,
        REVIEW_PANE_GUTTER
      )
    );
    const expanded = computed(() => open.value && !compact.value);

    // The engine's rule, applied before this rail's own filters. The engine decides whether the
    // pane opens from the same rule over every item, so the rail lists what the engine counts,
    // less what `structural`, `formatting`, and `filter` hide. `railQuery` removes the reply
    // link of a comment on a hidden change, but the balloon still draws that reply under the
    // change, so the rule reads the link from the unfiltered read.
    const unfilteredById = computed(() =>
      revisionsIn.value === 'balloons'
        ? new Map(allReview.items.value.map((entry) => [entry.id, entry]))
        : null
    );
    const items = computed(() =>
      reviewHook.items.value.filter(
        (entry) =>
          reviewPaneListsItem(revisionsIn.value, unfilteredById.value?.get(entry.id) ?? entry) &&
          (props.formatting || !hasFormattingBalloon(entry)) &&
          (!props.filter || props.filter(entry))
      )
    );
    // A revealed card opens a closed pane, as a click on its marker does, unless the pane's
    // `opening` setting leaves that to the host. A change that the balloon serves is not in
    // `items`, so the balloon opens it instead.
    const paneOpening = useEditorState(selectPaneOpening);
    useEditorEvent('reviewItemReveal', ({ key }) => {
      if (props.hidden || paneOpening.value === 'manual') return;
      if (items.value.some((entry) => entry.key === key)) reviewHook.setPaneOpen(true);
    });
    const expandedResolvedKey = ref<string | null>(null);
    watch(
      items,
      (entries) => {
        const key = expandedResolvedKey.value;
        if (
          key !== null &&
          !entries.some((entry) => entry.key === key && entry.kind === 'comment' && entry.resolved)
        ) {
          expandedResolvedKey.value = null;
        }
      },
      { flush: 'sync' }
    );
    const configuredAuthor = useEditorState(() => editorRef.value?.getConfiguredAuthor() ?? null);
    // Kept while its content holds: an edit to one item gives a new list with the same
    // authors, and a new map here would render every card.
    const keepAuthorSlots = keeper<ReadonlyMap<string, number>>(sameEntries);
    const authorSlots = computed(() => {
      const slotsMap = new Map<string, number>();
      for (const entry of items.value) {
        if (entry.author && !slotsMap.has(entry.author)) slotsMap.set(entry.author, slotsMap.size);
      }
      if (configuredAuthor.value && !slotsMap.has(configuredAuthor.value)) {
        slotsMap.set(configuredAuthor.value, slotsMap.size);
      }
      return keepAuthorSlots(slotsMap);
    });
    const roster = useReviewAuthors();
    const syntheticAuthors = new Map<string, ReviewAuthorInfo>();
    const keepAuthorInfo = keeper<ReadonlyMap<string, ReviewAuthorInfo>>(sameEntries);
    const authorInfo = computed(() =>
      keepAuthorInfo(
        resolveReviewAuthorInfo(
          roster.value,
          items.value,
          authorSlots.value,
          editorRef.value,
          syntheticAuthors
        )
      )
    );

    const byId = computed(() => {
      const map = new Map<string, ReviewItemView>();
      for (const entry of allReview.items.value) map.set(entry.id, entry);
      return map;
    });

    // Against every item the rail can show: a host filter, `structural` or `formatting` hides
    // a card without forgetting its height; a deleted item leaves both lists.
    const { heights, observe: observeSlot } = useCardSizer(() => [
      ...reviewHook.items.value,
      ...allReview.items.value,
    ]);

    // Where the rail sits, from the shared `../review/rail-metrics.ts`. The viewport's
    // reserved gutter is read on the same pass, so `compact` follows a style change at once.
    const metrics = bindReviewRailMetrics({
      rail: () => (documentAbsent.value || props.hidden ? null : railRef.value),
      editor: () => editorRef.value,
      trackScroll: () => compact.value,
      remeasure: () => items.value,
      beforeMeasure: (parent) => {
        const reserved = parent
          ? Number.parseFloat(
              hostWindowOf(parent).getComputedStyle(parent).getPropertyValue('--docx-review-gutter')
            )
          : Number.NaN;
        measuredGutterEnd.value = Number.isFinite(reserved) ? reserved : null;
      },
    });
    provide(
      ReviewRailMetricsKey,
      computed(() => ({ ...metrics.value, compact: compact.value }))
    );

    let dismissCleanup: (() => void) | undefined;
    watch(
      [editorRef, documentAbsent, () => props.hidden, railRef],
      () => {
        dismissCleanup?.();
        dismissCleanup = undefined;
        const rail = railRef.value;
        const editor = editorRef.value;
        if (!editor || !rail || documentAbsent.value || props.hidden) return;
        const onMouseDown = (event: MouseEvent): void => {
          const target = event.target;
          if (!isDomNode(target) || rail.contains(target)) return;
          const container = rail.offsetParent as HTMLElement | null;
          if (!container || !container.contains(target)) return;
          const surface = container.querySelector('.docx-paginated-surface');
          if (surface?.contains(target)) return;
          editor.setActiveReviewItem(null);
        };
        const doc = hostDocumentOf(rail);
        doc.addEventListener('mousedown', onMouseDown, true);
        dismissCleanup = () => doc.removeEventListener('mousedown', onMouseDown, true);
      },
      { flush: 'post' }
    );
    onUnmounted(() => dismissCleanup?.());

    // A click on commented text opens the closed pane on its card, as a click on its marker
    // does: a reader's own press, so the `opening` setting does not hold it back.
    let commentClickCleanup: (() => void) | undefined;
    watch(
      [editorRef, documentAbsent, () => props.hidden, railRef],
      () => {
        commentClickCleanup?.();
        commentClickCleanup = undefined;
        const rail = railRef.value;
        const editor = editorRef.value;
        if (!editor || !rail || documentAbsent.value || props.hidden) return;
        commentClickCleanup = listenForCommentClicks(rail, editor, (key) => {
          if (reviewHook.paneOpen.value) return;
          if (items.value.some((entry) => entry.key === key)) reviewHook.setPaneOpen(true);
        });
      },
      { flush: 'post' }
    );
    onUnmounted(() => commentClickCleanup?.());

    // Only what the list renders competes for the column: a threaded reply lives inside its
    // parent's card.
    const roots = computed(() => reviewRootsOf(items.value));
    // The compact card of an active item without a placement sits at the top of the visible
    // band, so that one case follows each scroll frame. Every other rail takes the stepped band.
    const exactBand = computed(() =>
      railWindowFollowsScroll(compact.value, roots.value, reviewHook.activeKey.value)
    );
    const scrollWindow = useRailWindow(
      editorRef,
      railRef,
      () => !documentAbsent.value && !props.hidden,
      () => exactBand.value
    );

    const cardWindow = computed(() =>
      cardWindowOf(scrollWindow.value, heights.value, metrics.value.spacerHeight)
    );
    const selectionRetainer = shallowRef<CommentDraftTarget | null>(null);
    const draftAnchorY = computed(
      () => selectionRetainer.value?.anchorY(reviewHook.selectionAnchorY.value) ?? null
    );
    const releaseRetainedSelection = () => {
      selectionRetainer.value?.release();
      selectionRetainer.value = null;
    };

    watch(
      () => editorRef.value,
      (editor, previous) => {
        if (previous && previous !== editor && selectionRetainer.value?.editor === previous) {
          releaseRetainedSelection();
        }
      }
    );

    const beginDraft = () => {
      const editor = editorRef.value;
      if (!editor || readOnly.value || selectionRetainer.value) return;
      const target = pinCommentDraft(editor, releaseRetainedSelection);
      if (!target) return;
      selectionRetainer.value = target;
      reviewHook.setPaneOpen(true);
      instance?.proxy?.$forceUpdate();
    };
    let unregisterCommentDraft: (() => void) | undefined;
    const syncCommentDraftRegistration = () => {
      if (!mounted.value || props.hidden) {
        unregisterCommentDraft?.();
        unregisterCommentDraft = undefined;
        return;
      }
      unregisterCommentDraft ??= railRegistry.value.registerCommentDraft(beginDraft);
    };
    onMounted(syncCommentDraftRegistration);
    watch(() => props.hidden, syncCommentDraftRegistration);
    const endDraft = () => {
      releaseRetainedSelection();
      editorRef.value?.focus();
      instance?.proxy?.$forceUpdate();
    };

    watch(open, (paneOpen) => {
      if (paneOpen || draftAnchorY.value === null) return;
      releaseRetainedSelection();
    });

    onBeforeUnmount(() => {
      mounted.value = false;
      unregisterRail?.();
      unregisterRail = undefined;
      unregisterCommentDraft?.();
      unregisterCommentDraft = undefined;
      releaseRetainedSelection();
    });

    const composeAnchorY = computed(() => draftAnchorY.value ?? reviewHook.selectionAnchorY.value);

    const stackInput = computed(() => withDraftSlot(roots.value, COMPOSE_KEY, draftAnchorY.value));

    const estimatedHeights = computed(() => {
      const merged = new Map(heights.value);
      for (const entry of roots.value) {
        if (merged.has(entry.key)) continue;
        const textLength =
          entry.text.length + (entry.kind === 'revision' ? (entry.replacedText?.length ?? 0) : 0);
        const lines = Math.min(6, Math.max(1, Math.ceil(textLength / 36)));
        merged.set(entry.key, 64 + lines * 20);
      }
      return merged;
    });

    // The open card stays beside its text; see `stackRailCards`.
    const stackedLayout = computed(() => {
      const { positions, collapsed, overflow, bottom } = stackRailCards(stackInput.value, {
        gap: props.gap,
        scale: metrics.value.scale,
        collapseAfterPx: COLLAPSE_DISPLACEMENT_PX,
        measuredHeights: heights.value,
        heightOf: (key, folded) =>
          folded ? COLLAPSED_CARD_HEIGHT : (estimatedHeights.value.get(key) ?? DEFAULT_CARD_HEIGHT),
        collapsible: (entry) => entry.key !== COMPOSE_KEY,
      });
      return { stacked: positions, collapsedKeys: collapsed, overflow, bottom };
    });

    const space = createRailOverflow();
    watch(
      [
        () => (expanded.value && props.stack ? railRef.value : null),
        () => stackedLayout.value.overflow,
        () => stackedLayout.value.bottom,
        () => metrics.value.top,
      ],
      ([rail, overflow, bottom, top]) =>
        space.update(rail, overflow, bottom > 0 ? top + bottom : 0),
      { flush: 'post' }
    );
    onBeforeUnmount(space.dispose);
    watch(
      [() => metrics.value.scale, compact, draftAnchorY],
      () => revealFocusedReviewField(railRef.value),
      { flush: 'post' }
    );

    const composeTop = computed(() => {
      if (composeAnchorY.value === null) return null;
      return (
        metrics.value.top +
        (compact.value
          ? composeAnchorY.value
          : (stackedLayout.value.stacked.get(COMPOSE_KEY) ?? composeAnchorY.value)) *
          metrics.value.scale
      );
    });

    const reviewActions = computed(() => {
      void reviewHook.commentResolutionDisabledReason.value;
      void reviewHook.selectionAnchorY.value;
      void reviewHook.paneOpen.value;
      void reviewHook.items.value.length;
      return buildReviewActions(reviewHook, items.value);
    });

    const setExpandedResolvedKey = (key: string | null): void => {
      expandedResolvedKey.value = key;
    };
    // What a card reads. None of it follows the item list, and it keeps its identity while
    // its content is equal, so an edit that changes one item renders that item's card and no
    // other.
    const keepCardReview = keeper<ReviewCardActions>(sameFields);
    const keepCardRail = keeper<ReviewCardRailValue>(sameFields);
    const cardRail = computed((): ReviewCardRailValue => {
      const draftAuthor = configuredAuthor.value;
      const {
        items: _items,
        activeKey: _activeKey,
        activatedKey: _activatedKey,
        selectionAnchorY: _selectionAnchorY,
        ...cardActions
      } = reviewActions.value;
      return keepCardRail({
        t: props.t,
        cardClassName: props.card?.className,
        readOnly: readOnly.value,
        review: keepCardReview(cardActions),
        authorSlots: authorSlots.value,
        authorInfo: authorInfo.value,
        draftAuthor,
        draftAuthorInfo: draftAuthor ? authorInfo.value.get(draftAuthor) : undefined,
        draftAuthorSlot: draftAuthor ? (authorSlots.value.get(draftAuthor) ?? 0) : 0,
        beginDraft,
        endDraft,
        expandedResolvedKey: expandedResolvedKey.value,
        setExpandedResolvedKey,
        commentMarkers: commentMarkers.value,
        revisionsIn: revisionsIn.value,
      });
    });
    provide(ReviewCardRailKey, cardRail);

    const currentRailValue = (): ReviewRailValue => ({
      ...cardRail.value,
      composeTop: composeTop.value,
      composeLeft: compact.value ? metrics.value.compactCardLeft : null,
      drafting: draftAnchorY.value !== null,
      review: selectionRetainer.value
        ? {
            ...reviewActions.value,
            comment: (text, author) =>
              selectionRetainer.value?.submit(reviewHook.comment, text, author) ?? false,
          }
        : reviewActions.value,
      allItems: allReview.items.value,
      unfilteredActivatedKey: allReview.activatedKey.value,
      byId: byId.value,
      measure: observeSlot,
    });
    const railValue = shallowRef<ReviewRailValue>(currentRailValue());
    watchEffect(() => {
      railValue.value = currentRailValue();
    });
    watch(
      () => editorRevision.value,
      () => {
        railValue.value = currentRailValue();
        instance?.proxy?.$forceUpdate();
      },
      { flush: 'sync' }
    );

    provide(ReviewContextKey, railValue as unknown as ComputedRef<ReviewRailValue>);

    // The root's children, split once per slot content: a rail that renders for its own state
    // (a scroll step, a measured height) then hands the list the same card template.
    const childrenOf = useSlotMemo(['default', 'item'], () => {
      const defaultNodes = slots.default?.() ?? [];
      const asChildHost =
        props.asChild && defaultNodes.length === 1 && isVNode(defaultNodes[0])
          ? defaultNodes[0]
          : null;
      const { parts, rest } = partitionReviewChildren(asChildHost ? [] : defaultNodes, 'root');
      const listSlots = {
        ...(rest.length > 0 ? { default: () => rest } : {}),
        ...(slots.item ? { item: slots.item } : {}),
      };
      return { asChildHost, parts, rest, listSlots };
    });

    return () => {
      if (props.hidden || documentAbsent.value) return null;
      void editorRevision.value;
      void allReview.items.value;
      void draftAnchorY.value;
      void items.value.length;
      void reviewHook.selectionAnchorY.value;
      void reviewHook.paneOpen.value;
      void reviewHook.commentResolutionDisabledReason.value;
      void composeTop.value;

      const captureRailElement = (vnode: VNode) => {
        railRef.value = isHTMLElementNode(vnode.el) ? vnode.el : null;
      };
      const shared = {
        onVnodeMounted: captureRailElement,
        onVnodeUpdated: captureRailElement,
        onVnodeBeforeUnmount: () => {
          railRef.value = null;
        },
        class: `docx-review${props.className ? ` ${props.className}` : ''}`,
        dir: chromeDir.value,
        'data-testid': 'review-rail',
        'data-count': items.value.length,
        'data-open': expanded.value ? '' : undefined,
        'data-compact': compact.value ? '' : undefined,
        role: 'region' as const,
        'aria-label': label('review.ariaLabel'),
        onMousedown: guardMousedown,
        style:
          metrics.value.left === null
            ? undefined
            : {
                left: `${metrics.value.left}px`,
                right: 'auto',
                '--docx-review-compact-width':
                  compact.value && metrics.value.compactWidth !== undefined
                    ? metrics.value.compactWidth + 'px'
                    : undefined,
              },
      };

      const { asChildHost, parts: rootParts, rest: rootRest, listSlots } = childrenOf();

      const listProps = {
        stack: props.stack,
        positions: stackedLayout.value.stacked,
        collapsed: stackedLayout.value.collapsedKeys,
        scale: metrics.value.scale,
        offset: metrics.value.top,
        window: cardWindow.value,
      };

      const markers = h(ReviewMarkers, {
        scale: metrics.value.scale,
        offset: metrics.value.top,
        window: scrollWindow.value,
      });
      const activeRoot = compact.value
        ? (roots.value.find((entry) => entry.key === reviewHook.activeKey.value) ?? null)
        : null;
      const activeTop =
        activeRoot === null
          ? null
          : activeRoot.anchorY !== null
            ? metrics.value.top + activeRoot.anchorY * metrics.value.scale
            : scrollWindow.value !== null && Number.isFinite(scrollWindow.value.top)
              ? scrollWindow.value.top + RAIL_OVERSCAN + 24
              : null;
      const compactTop = compactCardTop(
        activeTop,
        selectionRetainer.value ? composeTop.value : null,
        (activeRoot && heights.value.get(activeRoot.key)) ?? DEFAULT_CARD_HEIGHT,
        heights.value.get(COMPOSE_KEY) ?? DEFAULT_CARD_HEIGHT,
        props.gap
      );
      // The same card template the List renders: a host's List part (its item slot, its
      // `Card` part, or part overrides plus extra children) must reach the floating card
      // too, or compact silently swaps in the packaged parts the host hid or replaced. With
      // no List template the root's children stand in, as they do for the implicit List.
      const fromList = listCardTemplate(rootParts.List);
      const itemSlot = fromList ? fromList.item : slots.item;
      const listParts = partitionReviewChildren(
        fromList ? slotNodes(fromList.default?.()) : rootRest,
        'list'
      );
      const compactCardInner =
        fromList?.hidden || !activeRoot
          ? null
          : itemSlot
            ? itemSlot({ item: activeRoot })
            : listParts.parts.Card
              ? cloneReviewCard(listParts.parts.Card, props.card?.className)
              : props.preset || fromList
                ? h(
                    ReviewCard,
                    props.card?.className ? { className: props.card.className } : {},
                    () => listParts.rest
                  )
                : null;
      const compactCard =
        activeRoot &&
        compactTop !== null &&
        metrics.value.compactCardLeft !== null &&
        compactCardInner
          ? h(
              ReviewItemScope,
              {
                key: activeRoot.key,
                entry: activeRoot,
                measureKey: activeRoot.key,
                className: 'docx-review__slot--compact',
                testId: 'review-compact-card',
                style: {
                  position: 'absolute',
                  top: `${compactTop}px`,
                  left: `${metrics.value.compactCardLeft}px`,
                  width: `${COMPACT_CARD_WIDTH}px`,
                },
              },
              () => compactCardInner
            )
          : null;

      const body = expanded.value
        ? props.preset || 'List' in rootParts
          ? takeRoot('List', h(ReviewList, listProps, listSlots), rootParts)
          : rootRest
        : props.preset || 'Markers' in rootParts
          ? [takeRoot('Markers', markers, rootParts), compactCard]
          : rootRest;
      const content = [
        expanded.value && props.furniture !== undefined
          ? h('div', { class: 'docx-review__furniture', 'data-testid': 'review-furniture' }, [
              props.furniture,
            ])
          : null,
        body,
        ...(props.preset || 'AddComment' in rootParts
          ? [
              takeRoot(
                'AddComment',
                h(ReviewAddComment, {
                  top: composeTop.value,
                  drafting: draftAnchorY.value !== null,
                }),
                rootParts
              ),
            ]
          : []),
        ...(draftAnchorY.value === null ||
        composeTop.value === null ||
        !open.value ||
        (!props.preset && !('Draft' in rootParts))
          ? []
          : [
              takeRoot(
                'Draft',
                h(ReviewDraftMount, {
                  top: composeTop.value ?? 0,
                  left: compact.value ? metrics.value.compactCardLeft : null,
                }),
                rootParts
              ),
            ]),
        ...(props.preset || 'Balloon' in rootParts
          ? [takeRoot('Balloon', h(ReviewBalloon), rootParts)]
          : []),
        h(ReviewRefusalAnnouncer),
        h(ReviewCommentRecovery),
      ] as VNodeArrayChildren;
      const child = asChildHost;
      if (!child) return h('aside', shared, content);
      const cloned = cloneVNode(child, shared, true);
      if (typeof child.type === 'string') {
        const original = Array.isArray(child.children)
          ? child.children
          : child.children == null
            ? []
            : typeof child.children === 'string' || typeof child.children === 'number'
              ? [child.children]
              : [];
        cloned.children = [...original, ...content] as VNodeArrayChildren;
        cloned.shapeFlag = (cloned.shapeFlag & ~8) | 16;
      } else {
        const childSlots =
          child.children && !Array.isArray(child.children) && typeof child.children === 'object'
            ? (child.children as Record<string, (...args: unknown[]) => unknown>)
            : {};
        const originalDefault = childSlots.default;
        cloned.children = {
          ...childSlots,
          default: (...args: unknown[]) => [
            ...(originalDefault ? [originalDefault(...args)] : []),
            ...content,
          ],
        };
        cloned.shapeFlag = (cloned.shapeFlag & ~24) | 32;
      }
      return cloned;
    };
  },
});

export { useReviewItem };
export type {
  ReviewActionProps,
  ReviewBalloonProps,
  ReviewDraftProps,
  ReviewMarkersProps,
  ReviewPartProps,
  ReviewProps,
} from './review-types.ts';

/**
 * The review rail: comments and tracked changes as a compound component. Requires
 * `reviewModule()` in the editor's modules.
 *
 * PARTS AND SCOPES. The rail reads its parts from its own children, by element type. There are
 * two scopes:
 *
 * - Root parts: `List`, `Markers`, `AddComment`, `Draft`, and `Balloon`. Put them as DIRECT
 *   children of `DocxEditorReview` (fragments are transparent). The rail gives them the geometry
 *   only it can compute: the comment button's and the compose box's `top`, and the markers'
 *   scale and window. A root part inside a wrapper component is not seen as a part. It renders
 *   as ordinary content, without that wiring.
 * - Card parts: `Card`, `Empty`, and the parts inside a card (`Author`, `Summary`, `Accept`,
 *   `Reject`, `Reply`, and the others). Put them inside `DocxEditorReview.List`, or as other
 *   direct children, which become the card template.
 *
 * SLOTS. An `#item` slot on the rail is the `#item` slot of its list. The rail calls a card
 * slot for a card when the item of the card changes, when reactive state that the slot reads
 * changes, or when a render function passes another slot function. A template passes a new
 * function on each render, so there the function does not count, unless `v-if` or `v-for`
 * chooses the slot or the slot reads a `v-for` or `v-slot` variable. A slot that reads a variable that
 * is not reactive can show an old value. If the slot reads a value that changes, keep the
 * value in a `ref` or another reactive source, or read it inside the card component.
 *
 * `:preset="false"` drops the packaged defaults. Root parts you pass still get their wiring, and
 * every other child renders as is inside the rail, where `useReviewRailMetrics()` reads the
 * rail's own measurement. To render your own cards, use `useReview().items`,
 * `useStackedReviewPositions`, and `useReviewRailMetrics`. `Draft` without `top` sits where the
 * packaged card stack puts it, so pass `top` from your own stack.
 *
 * In a browser host, this rail and `useReview()` are the way to build a review UI. For headless,
 * server, or agent pipelines, use `@docx-editor.dev/editor-api`.
 *
 * @see {@link https://www.docx-editor.dev/docs/2.x/recipes/custom-review-cards | Custom cards in the review rail}
 *
 * @public
 */
export const DocxEditorReview = Object.assign(ReviewRoot, {
  List: ReviewList,
  Empty: ReviewEmpty,
  Card: ReviewCard,
  Avatar: ReviewAvatar,
  Author: ReviewAuthor,
  Time: ReviewTime,
  Summary: ReviewSummary,
  Accept: ReviewAccept,
  Reject: ReviewReject,
  Resolve: ReviewResolve,
  Reopen: ReviewReopen,
  Delete: ReviewDelete,
  Refusal: ReviewRefusal,
  Replies: ReviewReplies,
  Reply: ReviewReply,
  Markers: ReviewMarkers,
  AddComment: ReviewAddComment,
  Draft: ReviewDraft,
  Balloon: ReviewBalloon,
});

/** @public */
export type DocxEditorReviewNamespace = typeof DocxEditorReview;
