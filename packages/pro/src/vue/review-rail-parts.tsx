/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The package builds its React and Vue entries together; this file uses Vue's JSX runtime.
/** @jsxImportSource vue */

import {
  computed,
  defineComponent,
  getCurrentInstance,
  h,
  onMounted,
  onUnmounted,
  ref,
  watch,
  type CSSProperties,
  type PropType,
  type VNode,
} from 'vue';
import {
  isDomNode,
  isElementNode,
  isHTMLElementNode,
  hostWindowOf,
} from '@docx-editor.dev/core/editor';
import {
  Slot,
  useDocxEditor,
  useEditorCommand,
  useEditorEvent,
  useEditorState,
  useTranslation,
} from '@docx-editor.dev/vue';
import { partitionReviewChildren, useSlotMemo } from './review-composition.ts';
import {
  MARKER_STEP,
  reviewDateFormat,
  guardMousedown,
  initialsOf,
  markPart,
} from './review-shared.ts';
import { cardInRailWindow } from '../review/rail-window.ts';
import { repliesOf, reviewRootsOf, sameElements } from '../review/review-roots.ts';
import { ReviewListSlot, type ReviewListTemplate } from './review-list-slot.tsx';
import {
  ReviewReplyScope,
  useRail,
  useReviewLabel,
  type ReviewLabelParams,
} from './review-context.ts';
import type { ReviewItemView } from './useReview.ts';
import {
  ReviewAccept,
  ReviewAuthor,
  ReviewAvatar,
  ReviewBalloonReply,
  ReviewEmpty,
  ReviewReject,
  ReviewRefusal,
  ReviewReplies,
  ReviewSummary,
  ReviewTime,
} from './review-card-parts.tsx';
import {
  ADD_COMMENT_ICON,
  icon,
  markerIconPath,
  resolvedCommentIcon,
  reviewBadge,
} from './review-icons.tsx';
import type { TranslationKey } from '@docx-editor.dev/i18n';
import { revisionItemLabel, revisionLabelKey } from './review-labels.ts';
import { authorAccent, authorCardStyle, authorSlot } from './review-author-styles.ts';
import {
  activeItemNeedsBalloon,
  anchorFromRevisionElement,
  balloonBox,
  remeasureBalloonAnchor,
  markOpenBalloonSites,
  balloonServesRevisionKind,
  findPaintedRevisionElement,
  revisionElementAtPress,
  matchBalloonReviewItem,
  type BalloonAnchor,
} from './review-balloon-anchor.ts';

/**
 * The cards, each positioned at its anchor.
 *
 * The `#item` slot takes over the card, with the item as its `item` prop. The default slot
 * holds a `Card` part, or part overrides for the packaged card.
 *
 * The rail calls a slot for a card when the item of the card changes, when reactive state
 * that the slot reads changes, or when a render function passes another slot function. A
 * template passes a new function on each render, so there the function does not count,
 * unless `v-if` or `v-for` chooses the slot or the slot reads a `v-for` or `v-slot` variable. A slot that
 * reads a variable that is not reactive can show an old value, because a change of that
 * variable does not tell the rail to call the slot. If the slot reads a value that changes,
 * keep the value in a `ref` or another reactive source, or read it inside the card component.
 *
 * @public
 */
export const ReviewList = markPart(
  defineComponent({
    name: 'ReviewList',
    props: {
      stack: { type: Boolean, default: true },
      positions: { type: Object as PropType<ReadonlyMap<string, number>>, default: undefined },
      collapsed: { type: Object as PropType<ReadonlySet<string>>, default: undefined },
      scale: { type: Number, default: 1 },
      offset: { type: Number, default: 0 },
      window: {
        type: Object as PropType<{ top: number; bottom: number } | null>,
        default: null,
      },
      className: String,
      hidden: Boolean,
    },
    setup(props, { slots }) {
      const rail = useRail();
      // One template for every slot, kept while the list's slots and what they read hold.
      const templateOf = useSlotMemo(['default', 'item'], (): ReviewListTemplate => {
        if (slots.item) {
          return {
            item: (entry) => slots.item?.({ item: entry }) ?? [],
            card: undefined,
            empty: undefined,
            rest: [],
          };
        }
        const { parts, rest } = partitionReviewChildren(slots.default?.() ?? [], 'list');
        return { item: null, card: parts.Card, empty: parts.Empty, rest };
      });
      // The replies each mounted card drew last, so a card whose replies hold gets one array.
      let drawnReplies = new Map<string, readonly ReviewItemView[]>();
      return () => {
        if (props.hidden) return null;
        const { review, byId, awaitingLayout } = rail.value;

        const template = templateOf();
        const roots = reviewRootsOf(review.items);

        if (roots.length === 0) {
          if (template.item) return null;
          return template.empty ?? <ReviewEmpty />;
        }

        const replies = new Map<string, readonly ReviewItemView[]>();
        const cards = roots.map((entry) => {
          if (awaitingLayout.has(entry.key)) return null;
          const anchor = props.stack
            ? (props.positions?.get(entry.key) ?? entry.anchorY)
            : entry.anchorY;
          const top =
            anchor === null || anchor === undefined ? null : props.offset + anchor * props.scale;
          // Keep the focused reply through the transient window change at zoom.
          if (!entry.isActive && !cardInRailWindow(props.window, top, entry.key)) return null;
          const next = repliesOf(byId.get(entry.id) ?? entry, byId);
          const drawn = drawnReplies.get(entry.key);
          const kept = drawn && sameElements(drawn, next) ? drawn : next;
          replies.set(entry.key, kept);
          return h(ReviewListSlot, {
            key: entry.key,
            entry,
            top,
            collapsed: props.collapsed?.has(entry.key) ?? false,
            replies: kept,
            template,
          });
        });
        drawnReplies = replies;
        return h(
          'div',
          { class: `docx-review__list${props.className ? ` ${props.className}` : ''}` },
          cards
        );
      };
    },
  }),
  'List'
);

/** @public */
export const ReviewMarkers = markPart(
  defineComponent({
    name: 'ReviewMarkers',
    props: {
      scale: { type: Number, default: 1 },
      offset: { type: Number, default: 0 },
      window: {
        type: Object as PropType<{ top: number; bottom: number } | null>,
        default: null,
      },
      className: String,
      hidden: Boolean,
      icon: {
        type: [Object, Function] as PropType<
          VNode | ((item: ReviewItemView) => VNode | null | undefined)
        >,
        default: undefined,
      },
    },
    setup(props) {
      const rail = useRail();
      const t = useReviewLabel();
      const stacked = computed(() => {
        const entries = reviewRootsOf(rail.value.review.items);
        const tops = new Map<string, number>();
        let cursor = Number.NEGATIVE_INFINITY;
        for (const entry of entries) {
          if (entry.anchorY === null) continue;
          const top = Math.max(props.offset + entry.anchorY * props.scale, cursor);
          tops.set(entry.key, top);
          cursor = top + MARKER_STEP;
        }
        return { roots: entries, stackedTops: tops, bottom: Math.max(0, cursor) };
      });

      return () => {
        if (props.hidden) return null;
        const { review, authorSlots, authorInfo, setExpandedResolvedKey, commentMarkers } =
          rail.value;
        const { roots, stackedTops, bottom } = stacked.value;
        return (
          <div
            style={{ minHeight: `${bottom}px` }}
            class={`docx-review__markers${props.className ? ` ${props.className}` : ''}`}
          >
            {roots.map((entry) => {
              const top = stackedTops.get(entry.key);
              if (top === undefined) return null;
              if (props.window && (top < props.window.top || top > props.window.bottom)) {
                return null;
              }
              const custom = typeof props.icon === 'function' ? props.icon(entry) : props.icon;
              const badge =
                custom == null && commentMarkers === 'initials' && entry.kind === 'comment';
              return (
                <button
                  key={entry.key}
                  type="button"
                  class="docx-review__marker"
                  data-testid="review-marker"
                  data-kind={entry.kind === 'revision' ? entry.revisionKind : entry.kind}
                  {...(badge ? { 'data-marker': 'initials' } : {})}
                  {...(entry.author
                    ? {
                        'data-review-author': entry.author,
                        'data-review-author-slot': authorSlot(
                          authorInfo.get(entry.author),
                          authorSlots.get(entry.author) ?? 0
                        ),
                      }
                    : {})}
                  style={{
                    position: 'absolute',
                    top: `${top}px`,
                    ...(entry.author
                      ? ({
                          '--doc-review-author-current': authorAccent(
                            authorInfo.get(entry.author),
                            authorSlots.get(entry.author) ?? 0
                          ),
                        } as CSSProperties)
                      : {}),
                  }}
                  title={entry.author ? `${entry.author}: ${entry.text}` : entry.text}
                  aria-label={markerLabel(entry, t)}
                  onMousedown={guardMousedown}
                  onClick={() => {
                    if (entry.kind === 'comment' && entry.resolved) {
                      setExpandedResolvedKey(entry.key);
                    }
                    review.setPaneOpen(true);
                    review.setActive(entry.key);
                  }}
                >
                  {custom ??
                    (entry.kind !== 'comment'
                      ? icon(markerIconPath(entry))
                      : badge
                        ? reviewBadge(entry.initials, entry.replyIds.length, entry.resolved)
                        : entry.resolved
                          ? resolvedCommentIcon()
                          : icon(markerIconPath(entry)))}
                </button>
              );
            })}
          </div>
        );
      };
    },
  }),
  'Markers'
);

/** A marker's accessible name: what opening it shows, whose it is, and its thread state. */
function markerLabel(
  entry: ReviewItemView,
  t: (key: TranslationKey, params?: ReviewLabelParams) => string
): string {
  const parts = [
    `${t('review.showPane')}: ${entry.author ? `${entry.author}. ` : ''}${entry.text}`,
  ];
  if (entry.kind === 'comment' && entry.resolved) parts.push(t('review.resolved'));
  if (entry.kind === 'comment' && entry.replyIds.length > 0) {
    parts.push(t('review.replyCount', { count: entry.replyIds.length }));
  }
  return parts.join('. ');
}

/** @public */
export const ReviewAddComment = markPart(
  defineComponent({
    name: 'ReviewAddComment',
    props: {
      top: { type: Number as PropType<number | null>, default: null },
      drafting: { type: Boolean, default: false },
      className: String,
      hidden: Boolean,
    },
    setup(props, { slots }) {
      const rail = useRail();
      const t = useReviewLabel();
      // The same answer the toolbar and menu control give, so the button is absent where a
      // comment is refused, such as in a table of contents row.
      const command = useEditorCommand('review.addComment');
      return () => {
        const { beginDraft, composeTop, readOnly } = rail.value;
        if (props.hidden || props.drafting || composeTop === null || readOnly) return null;
        if (!command.isEnabled.value) return null;
        const shared = {
          type: 'button' as const,
          class: `docx-review__add${props.className ? ` ${props.className}` : ''}`,
          'data-testid': 'review-add-comment',
          style: { position: 'absolute' as const, top: `${composeTop}px` },
          'aria-label': t('common.comment'),
          title: t('common.comment'),
          onMousedown: guardMousedown,
          onClick: beginDraft,
        };
        const custom = slots.default?.();
        if (custom?.length) return h(Slot as never, shared, () => custom);
        return h('button', shared, icon(ADD_COMMENT_ICON));
      };
    },
  }),
  'AddComment'
);

const BalloonTime = defineComponent({
  name: 'BalloonTime',
  props: { raw: { type: String, required: true } },
  setup(props) {
    const translation = useTranslation();
    return () => {
      const when = new Date(props.raw);
      if (Number.isNaN(when.getTime())) return null;
      return (
        <time class="docx-review__time" datetime={props.raw}>
          {reviewDateFormat(translation.lang).format(when)}
        </time>
      );
    };
  },
});

type BalloonEntry = Extract<ReviewItemView, { readonly kind: 'revision' }>;

/**
 * What a change balloon says the change did: the verb, then the words themselves — added
 * words as added, removed words struck, and a replacement as both in one line. Kinds with
 * no words of their own keep the card's summary. The words render as text, never markup.
 */
const BalloonChangeSummary = defineComponent({
  name: 'BalloonChangeSummary',
  props: { entry: { type: Object as PropType<BalloonEntry>, required: true } },
  setup(props) {
    const t = useReviewLabel();
    return () => {
      const entry = props.entry;
      const kind = entry.revisionKind;
      const shared = {
        class: 'docx-review__summary',
        'data-testid': 'review-summary',
        'data-review-selectable': '',
      };
      if (kind === 'replace') {
        return h('div', shared, [
          h('span', { class: 'docx-review__label', 'data-kind': 'replace' }, t('review.replaced')),
          ' ',
          h('del', { class: 'docx-review__removed' }, entry.replacedText ?? ''),
          ' ',
          h('ins', { class: 'docx-review__added' }, entry.text),
        ]);
      }
      const added = kind === 'insert' || kind === 'moveTo';
      if (!added && kind !== 'delete' && kind !== 'moveFrom') return h(ReviewSummary);
      return h('div', shared, [
        h(
          'span',
          { class: 'docx-review__label', 'data-kind': kind },
          revisionItemLabel(entry.item, t)
        ),
        ' ',
        h(
          added ? 'ins' : 'del',
          { class: `docx-review__${added ? 'added' : 'removed'}` },
          entry.text
        ),
      ]);
    };
  },
});

/** A part's root element, or undefined while it renders nothing (`$el` is then a comment). */
function elementOf(node: unknown): HTMLElement | undefined {
  return isElementNode(node) ? (node as HTMLElement) : undefined;
}

/**
 * `DocxEditorReview.Balloon`: the balloon that opens a review item at its text. Takes
 * {@link ReviewBalloonProps}.
 *
 * @public
 */
export const ReviewBalloon = markPart(
  defineComponent({
    name: 'ReviewBalloon',
    props: { className: String, hidden: Boolean },
    setup(props) {
      const instance = getCurrentInstance();
      const rail = useRail();
      const t = useReviewLabel();
      const editorRef = useDocxEditor();
      const anchor = ref<BalloonAnchor | null>(null);
      const navigationAnchorKey = ref<string | null>(null);
      const displayMode = useEditorState((snapshot) => snapshot.reviewDisplayMode ?? 'all-markup');
      watch(displayMode, () => {
        navigationAnchorKey.value = null;
        anchor.value = null;
      });
      // Counts `reviewItemReveal` events. Next/Previous Change and `setActive` fire one on every
      // landing, the active item included, so a balloon the reader closed opens again even
      // though the active key did not move. A caret move fires none.
      const revealCount = ref(0);
      // A change balloon that Next/Previous Change (or an announced `setActive`) opens takes
      // the focus, so a keyboard reader reaches Accept and Reject with Tab; Escape gives it back.
      let focusPending = false;
      const dialogEl = ref<HTMLElement | null>(null);
      useEditorEvent('reviewItemReveal', () => {
        focusPending = rail.value.revisionsIn === 'balloons';
        revealCount.value += 1;
      });
      const hadEntry = ref(false);
      const orphan = ref<BalloonEntry | null>(null);

      // Escape can cancel a change before its first painted frame. ECMA-376
      // w:ins and w:del (CT_RunTrackChange §17.13.5.18 and §17.13.5.14),
      // row w:ins (CT_TrackChange §17.13.5.17), w:rPrChange (CT_RPrChange §17.13.5.31).
      const openOrPending = () => anchor.value !== null || navigationAnchorKey.value !== null;
      // Return focus only when this balloon owns it.
      const returnFocus = (): void => {
        const host = elementOf(instance?.proxy?.$el);
        if (host?.contains(host.ownerDocument.activeElement)) editorRef.value?.focus();
      };
      const close = (): void => {
        if (!openOrPending()) return;
        navigationAnchorKey.value = null;
        focusPending = false;
        anchor.value = null;
        instance?.proxy?.$forceUpdate();
      };

      let balloonCleanup: (() => void) | undefined;
      onMounted(() => {
        const host = getCurrentInstance()?.proxy?.$el ?? instance?.proxy?.$el;
        // A hidden balloon renders nothing, so `$el` is a comment node with nothing to wire.
        if (!isElementNode(host)) return;
        const railEl = host.closest('.docx-review') as HTMLElement | null;
        const scroller = (railEl?.closest('.docx-editor__scroll-container') ??
          railEl?.offsetParent) as HTMLElement | null;
        if (!host || !railEl || !scroller) return;

        const onDown = (event: Event): void => {
          const target = event.target;
          if (!isElementNode(target)) return;
          if (host.contains(target)) return;
          // A press keeps the focus where the reader put it.
          focusPending = false;
          const element = revisionElementAtPress(target, event);
          if (isHTMLElementNode(element) && scroller.contains(element)) {
            const structuralSite = element.classList.contains('docx-table-row--revision');
            if (
              element.dataset.revisionKind === 'format' ||
              structuralSite ||
              rail.value.revisionsIn === 'balloons'
            ) {
              navigationAnchorKey.value = null;
              anchor.value = anchorFromRevisionElement(element, railEl, structuralSite);
              instance?.proxy?.$forceUpdate();
              return;
            }
          }
          close();
        };
        // Typing never happens under a change balloon. The reply line's own input is exempt.
        const onInput = (event: Event): void => {
          if (rail.value.revisionsIn !== 'balloons' || !openOrPending()) return;
          if (isDomNode(event.target) && host.contains(event.target)) return;
          close();
        };
        // Bubble phase, and only when no other control already handled the key.
        // Only a key from this editor counts: the page, a dialog, or another editor keeps its
        // own Escape. A key that ends an IME composition is the input method's.
        const onKey = (event: KeyboardEvent): void => {
          if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
          if (rail.value.revisionsIn !== 'balloons' || !openOrPending()) return;
          if (!isDomNode(event.target) || !scroller.contains(event.target)) return;
          returnFocus();
          close();
        };

        scroller.addEventListener('pointerdown', onDown, true);
        scroller.addEventListener('mousedown', onDown, true);
        scroller.addEventListener('beforeinput', onInput, true);
        host.ownerDocument.addEventListener('keydown', onKey);
        balloonCleanup = () => {
          scroller.removeEventListener('pointerdown', onDown, true);
          scroller.removeEventListener('mousedown', onDown, true);
          scroller.removeEventListener('beforeinput', onInput, true);
          host.ownerDocument.removeEventListener('keydown', onKey);
        };
      });
      onUnmounted(() => balloonCleanup?.());

      const served = computed((): BalloonEntry | null => {
        const current = anchor.value;
        const candidate = current ? matchBalloonReviewItem(current, rail.value.allItems) : null;
        return candidate &&
          balloonServesRevisionKind(candidate.revisionKind, rail.value.revisionsIn)
          ? candidate
          : null;
      });

      // The list updates after the activation. Waiting for isActive can reopen
      // a dismissed balloon or briefly point at the previous change.
      const navigationActive = computed(() => {
        const { unfilteredActivatedKey, allItems } = rail.value;
        return (
          allItems.find((entry) =>
            unfilteredActivatedKey !== null ? entry.key === unfilteredActivatedKey : entry.isActive
          ) ?? null
        );
      });
      const navigationActiveKey = computed(() => navigationActive.value?.key ?? null);
      const navigationNeedsBalloon = computed(
        () =>
          navigationActive.value !== null &&
          activeItemNeedsBalloon(
            navigationActive.value,
            rail.value.review.items,
            rail.value.review.paneOpen,
            rail.value.revisionsIn,
            // Opened on purpose (Next/Previous Change, `setActive`), not by a caret landing.
            rail.value.unfilteredActivatedKey !== null
          )
      );
      watch(
        [navigationActiveKey, navigationNeedsBalloon, () => rail.value.revisionsIn, revealCount],
        ([activeKey, needsBalloon, revisionsIn], _previous, onCleanup) => {
          const active = navigationActive.value;
          const host = elementOf(instance?.proxy?.$el);
          const railEl = host?.closest('.docx-review') as HTMLElement | null;
          const scroller = (railEl?.closest('.docx-editor__scroll-container') ??
            railEl?.offsetParent) as HTMLElement | null;
          // A remote decision removes the active change. Keep the draft and warning.
          if (!needsBalloon && orphan.value) {
            navigationAnchorKey.value = null;
            return;
          }
          if (!activeKey || !active) {
            if (navigationAnchorKey.value === null) return;
            close();
            return;
          }
          if (!needsBalloon) {
            // The caret following a click into the change the balloon already shows keeps it.
            if (revisionsIn === 'balloons' && served.value?.key === active.key) return;
            close();
            return;
          }
          if (!railEl || !scroller) return;
          // Keep an unsent reply even when a click opened this change first.
          if (anchor.value && served.value?.key === active.key) {
            navigationAnchorKey.value = active.key;
            return;
          }
          // Keep Escape in this editor while its old dialog unmounts.
          returnFocus();
          navigationAnchorKey.value = active.key;
          anchor.value = null;
          let cancelled = false;
          const win = hostWindowOf(scroller);
          const frame = win.requestAnimationFrame(() => {
            if (cancelled || navigationAnchorKey.value !== active.key) return;
            const element = findPaintedRevisionElement(scroller, active);
            if (!element) {
              close();
              return;
            }
            anchor.value = anchorFromRevisionElement(
              element,
              railEl,
              element.classList.contains('docx-table-row--revision')
            );
            instance?.proxy?.$forceUpdate();
          });
          onCleanup(() => {
            cancelled = true;
            win.cancelAnimationFrame(frame);
          });
        },
        { flush: 'post' }
      );

      // The balloon stands on painted geometry: measure it again after a repaint, a zoom
      // change, or a resize of the scroll container, or it drifts away from its text.
      const zoom = useEditorState((snapshot) => snapshot.zoom);
      const layoutTick = ref(0);
      useEditorEvent('change', () => {
        layoutTick.value += 1;
      });
      watch(
        [() => anchor.value !== null, zoom, layoutTick],
        ([open], _previous, onCleanup) => {
          if (!open) return;
          const host = elementOf(instance?.proxy?.$el);
          const railEl = host?.closest('.docx-review') as HTMLElement | null;
          const scroller = (railEl?.closest('.docx-editor__scroll-container') ??
            railEl?.offsetParent) as HTMLElement | null;
          if (!railEl || !scroller) return;
          const remeasure = (): void => {
            const current = anchor.value;
            if (!current) return;
            const next = remeasureBalloonAnchor(current, scroller, railEl, served.value);
            if (next === current) return;
            anchor.value = next;
            instance?.proxy?.$forceUpdate();
          };
          // The scroller's own window: a pop-out window measures and animates there.
          const win = hostWindowOf(scroller);
          let frame = win.requestAnimationFrame(remeasure);
          const observer =
            typeof win.ResizeObserver === 'undefined'
              ? null
              : new win.ResizeObserver(() => {
                  win.cancelAnimationFrame(frame);
                  frame = win.requestAnimationFrame(remeasure);
                });
          observer?.observe(scroller);
          onCleanup(() => {
            win.cancelAnimationFrame(frame);
            observer?.disconnect();
          });
        },
        { flush: 'post' }
      );

      // The sites of the open change carry a mark the stylesheet tints, again after each
      // repaint.
      watch(
        [
          () => anchor.value?.revisionId,
          () => anchor.value?.author,
          () => anchor.value?.date,
          () => anchor.value?.formattingKind,
          layoutTick,
        ],
        (_next, _previous, onCleanup) => {
          const current = anchor.value;
          if (!current) return;
          const host = elementOf(instance?.proxy?.$el);
          const railEl = host?.closest('.docx-review') as HTMLElement | null;
          const scroller = (railEl?.closest('.docx-editor__scroll-container') ??
            railEl?.offsetParent) as HTMLElement | null;
          if (scroller) onCleanup(markOpenBalloonSites(scroller, current));
        },
        { flush: 'post' }
      );

      watch(
        [
          () =>
            anchor.value !== null && rail.value.revisionsIn === 'balloons'
              ? served.value?.key
              : undefined,
          revealCount,
        ],
        ([key]) => {
          if (key === undefined || !focusPending) return;
          focusPending = false;
          dialogEl.value?.focus({ preventScroll: true });
        },
        { flush: 'post' }
      );

      // Resolving the decision removes it from the queue; the balloon it was resolved from
      // must not linger over the text the accept just changed. A reply the reader is typing
      // is the exception: the balloon stays on the resolved change and keeps the text, and
      // the reply line says why it cannot be posted.
      let lastServed: BalloonEntry | null = null;
      let replyDraft = false;
      const onReplyDraft = (hasText: boolean): void => {
        replyDraft = hasText;
        if (!hasText && orphan.value) {
          returnFocus();
          close();
        }
      };
      watch(served, (next) => {
        if (next) {
          hadEntry.value = true;
          lastServed = next;
          orphan.value = null;
          return;
        }
        if (hadEntry.value) {
          hadEntry.value = false;
          if (replyDraft && lastServed && rail.value.revisionsIn === 'balloons') {
            orphan.value = lastServed;
            return;
          }
          anchor.value = null;
        }
      });
      watch(anchor, (next) => {
        if (next === null) orphan.value = null;
      });

      return () => {
        if (props.hidden) return null;
        const { review, authorSlots, authorInfo, revisionsIn } = rail.value;
        const current = anchor.value;
        const fallbackKind =
          current?.kind === 'format' ? ('format' as const) : ('structural' as const);
        const matched = served.value ?? orphan.value;
        const orphaned = served.value === null && orphan.value !== null;
        // An unmatched TEXT change has nothing honest to show: its label would claim a structure.
        const unmatchedContent =
          current !== null && !matched && current.kind !== 'format' && !current.structuralSite;
        const changeBalloon = revisionsIn === 'balloons' && matched !== null;
        const box = current ? balloonBox(current, changeBalloon ? 300 : 280) : null;

        const shown = !(
          current === null ||
          displayMode.value !== 'all-markup' ||
          unmatchedContent ||
          (matched && review.items.some((item) => item.id === matched.id) && review.paneOpen)
        );
        // Read out what opened, also when focus stays in the page (a click on the change).
        const announcement =
          shown && changeBalloon && !orphaned && matched && matched.item.kind === 'revision'
            ? t('review.changeAnnouncement', {
                change: revisionItemLabel(matched.item, t),
                author: matched.author || t('comments.unknown'),
                text: matched.text,
              })
            : '';
        const balloonBody =
          !shown || current === null
            ? null
            : h(
                'div',
                {
                  class: 'docx-review__balloon',
                  'data-testid': 'review-balloon',
                  ...(changeBalloon ? { 'data-variant': 'change' } : {}),
                  style: {
                    left: `${box!.left}px`,
                    width: `${box!.width}px`,
                    top: `${current.above ? current.top - 6 : current.bottom + 6}px`,
                    transform: current.above ? 'translateY(-100%)' : undefined,
                  },
                  onMousedown: guardMousedown,
                },
                matched
                  ? h(ReviewReplyScope, { entry: matched, wholeThread: true }, () =>
                      h(
                        'div',
                        {
                          class: 'docx-review__card',
                          'data-testid': 'review-balloon-card',
                          'data-kind': matched.revisionKind ?? 'revision',
                          ...(matched.author
                            ? {
                                'data-review-author': matched.author,
                                'data-review-author-slot': authorSlot(
                                  authorInfo.get(matched.author),
                                  authorSlots.get(matched.author) ?? 0
                                ),
                              }
                            : {}),
                          ...(changeBalloon
                            ? {
                                ref: dialogEl,
                                role: 'dialog',
                                tabindex: -1,
                                'aria-label': t('review.trackedChange'),
                              }
                            : {}),
                          style: authorCardStyle(
                            matched.author,
                            authorInfo.get(matched.author),
                            authorSlots.get(matched.author) ?? 0
                          ),
                          // A change balloon is already open on its change; activating it again
                          // would move the caret out from under the reply line being typed into.
                          ...(changeBalloon || orphaned
                            ? {}
                            : { onClick: () => review.setActive(matched.key) }),
                        },
                        [
                          h('div', { class: 'docx-review__head' }, [
                            h(ReviewAvatar),
                            h('div', { class: 'docx-review__meta' }, [
                              h(ReviewAuthor),
                              h(ReviewTime),
                            ]),
                            matched.kind === 'revision' && !matched.readOnly && !orphaned
                              ? h('div', { class: 'docx-review__actions' }, [
                                  h(ReviewAccept),
                                  h(ReviewReject),
                                ])
                              : null,
                          ]),
                          changeBalloon
                            ? h(BalloonChangeSummary, { entry: matched })
                            : h(ReviewSummary),
                          h(ReviewRefusal),
                          ...(changeBalloon
                            ? [
                                h(ReviewReplies),
                                h(ReviewBalloonReply, {
                                  key: matched.key,
                                  entry: matched,
                                  orphaned,
                                  onDraft: onReplyDraft,
                                }),
                              ]
                            : []),
                        ]
                      )
                    )
                  : h(
                      'div',
                      {
                        class: 'docx-review__card',
                        'data-testid': 'review-balloon-card',
                        'data-kind': fallbackKind,
                        ...(current.author
                          ? {
                              'data-review-author': current.author,
                              'data-review-author-slot': authorSlot(
                                authorInfo.get(current.author),
                                authorSlots.get(current.author) ?? 0
                              ),
                            }
                          : {}),
                        style: authorCardStyle(
                          current.author,
                          authorInfo.get(current.author),
                          authorSlots.get(current.author) ?? 0
                        ),
                      },
                      [
                        h('div', { class: 'docx-review__head' }, [
                          h(
                            'span',
                            { class: 'docx-review__avatar', 'aria-hidden': true },
                            initialsOf(current.author)
                          ),
                          h('div', { class: 'docx-review__meta' }, [
                            h(
                              'span',
                              { class: 'docx-review__author' },
                              current.author || t('comments.unknown')
                            ),
                            current.date ? h(BalloonTime, { raw: current.date }) : null,
                          ]),
                        ]),
                        h('div', { class: 'docx-review__summary' }, [
                          h(
                            'span',
                            { class: 'docx-review__label', 'data-kind': fallbackKind },
                            t(revisionLabelKey(fallbackKind))
                          ),
                        ]),
                      ]
                    )
              );

        return h(
          'div',
          {
            class: `docx-review__balloon-root${props.className ? ` ${props.className}` : ''}`,
          },
          [
            h(
              'span',
              {
                class: 'docx-editor-sr-only',
                'aria-live': 'polite',
                'data-testid': 'review-balloon-live',
              },
              announcement
            ),
            ...(balloonBody === null ? [] : [balloonBody]),
          ]
        );
      };
    },
  }),
  'Balloon'
);
