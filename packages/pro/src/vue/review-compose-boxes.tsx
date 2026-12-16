/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The package builds its React and Vue entries together; this file uses Vue's JSX runtime.
/** @jsxImportSource vue */

import {
  defineComponent,
  getCurrentInstance,
  h,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type ComputedRef,
  type PropType,
  type VNode,
} from 'vue';
import { isHTMLElementNode } from '@docx-editor.dev/core/editor';
import { useDocxEditor } from '@docx-editor.dev/vue';
import type { TranslationKey } from '@docx-editor.dev/i18n';
import {
  useReviewThread,
  type ReviewCardRailValue,
  type ReviewRailValue,
} from './review-context.ts';
import type { ReviewItemView } from './useReview.ts';
import { useReviewStableId } from './stable-id.ts';
import {
  COMPACT_CARD_WIDTH,
  COMPOSE_KEY,
  guardMousedown,
  initialsOf,
  markPart,
} from './review-shared.ts';
import { authorCardStyle } from './review-author-styles.ts';
import { SEND_ICON, icon } from './review-icons.tsx';
import { reviewRefusalLabelKey, reviewRefusalStore } from '../review/review-refusal.ts';
import type { ReviewWriteRefusal } from '../review/review-refusal.ts';
import { replyDraftKey, replyDrafts } from '../review/comment-edit-drafts.ts';
import {
  focusReviewDraft,
  rememberReviewFieldFocus,
  restoreReviewFieldFocus,
} from '../review/review-field-focus.ts';

interface ComposePartDeps {
  readonly useRail: () => ComputedRef<ReviewRailValue>;
  /** The rail as a part inside a card reads it: nothing in it follows the item list. */
  readonly useCardRail: () => ComputedRef<ReviewCardRailValue>;
  readonly useItem: () => ComputedRef<ReviewItemView | null>;
  readonly useLabel: () => (key: TranslationKey) => string;
}

/** Build the draft and reply compose boxes against the rail's private contexts. */
export function createReviewComposeParts(deps: ComposePartDeps) {
  const ReviewDraftBox = defineComponent({
    name: 'ReviewDraftBox',
    props: {
      top: { type: Number, required: true },
      left: { type: Number as PropType<number | null>, default: null },
      className: String,
      hidden: Boolean,
    },
    setup(props) {
      const rail = deps.useRail();
      const t = deps.useLabel();
      const text = ref('');
      const refused = ref(false);
      // Taken when the comment is refused, so the sentence holds still while it shows.
      const refusedCode = ref<ReviewWriteRefusal['code'] | undefined>(undefined);
      const editorRef = useDocxEditor();
      const fieldId = useReviewStableId('draft');
      let measuredBy: ReviewRailValue['measure'] | null = null;

      onMounted(() => {
        const root = getCurrentInstance()?.proxy?.$el;
        if (isHTMLElementNode(root)) {
          measuredBy = rail.value.measure;
          measuredBy(root, COMPOSE_KEY);
        }
        if (rail.value.readOnly) return;
        const input = isHTMLElementNode(root)
          ? root.querySelector<HTMLInputElement>('[data-testid="review-draft-input"]')
          : null;
        if (input) focusReviewDraft(input);
      });
      onBeforeUnmount(() => {
        measuredBy?.(null, COMPOSE_KEY);
      });

      const submit = () => {
        const { review, endDraft, readOnly } = rail.value;
        if (readOnly || text.value.trim().length === 0) return;
        const landed = review.comment(text.value.trim());
        refused.value = !landed;
        const editor = editorRef.value;
        refusedCode.value = landed || !editor ? undefined : reviewRefusalStore(editor).get()?.code;
        if (landed) {
          text.value = '';
          endDraft();
        }
      };
      // The editor's store drops a refusal once its cause is gone; the notice goes with it.
      watch(
        () => rail.value.review.lastRefusal,
        (refusal) => {
          if (refusal || refusedCode.value === undefined) return;
          refused.value = false;
          refusedCode.value = undefined;
        }
      );

      return () => {
        if (props.hidden) return null;
        const { readOnly, draftAuthor, draftAuthorInfo, draftAuthorSlot } = rail.value;
        return h(
          'div',
          {
            class: `docx-review__slot${props.left === null ? '' : ' docx-review__slot--compact'}${props.className ? ` ${props.className}` : ''}`,
            style: {
              position: 'absolute',
              top: `${props.top}px`,
              ...(props.left === null
                ? {}
                : { left: `${props.left}px`, width: `${COMPACT_CARD_WIDTH}px` }),
            },
          },
          [
            h(
              'div',
              {
                class: 'docx-review__card',
                'data-testid': 'review-draft',
                'data-draft': '',
                ...(draftAuthor
                  ? {
                      'data-review-author': draftAuthor,
                      'data-review-author-slot': draftAuthorSlot,
                    }
                  : {}),
                style: authorCardStyle(draftAuthor ?? undefined, draftAuthorInfo, draftAuthorSlot),
              },
              [
                h(
                  'form',
                  {
                    class: 'docx-review__reply-box',
                    onSubmit: (event: Event) => {
                      event.preventDefault();
                      submit();
                    },
                  },
                  [
                    h(
                      'label',
                      { class: 'docx-editor-sr-only', for: fieldId },
                      t('comments.addComment')
                    ),
                    h('input', {
                      id: fieldId,
                      'data-testid': 'review-draft-input',
                      class: 'docx-review__input',
                      autocomplete: 'off',
                      value: text.value,
                      placeholder: t('comments.addComment'),
                      readonly: readOnly,
                      ...(refused.value ? { 'aria-invalid': true } : {}),
                      onInput: (event: Event) => {
                        if (readOnly) return;
                        refused.value = false;
                        text.value = (event.target as HTMLInputElement).value;
                      },
                      onKeydown: (event: KeyboardEvent) => {
                        if (event.key === 'Escape') {
                          event.preventDefault();
                          rail.value.endDraft();
                          return;
                        }
                        if (readOnly || event.key !== 'Enter') return;
                        event.preventDefault();
                        submit();
                      },
                    }),
                    h('div', { class: 'docx-review__reply-actions' }, [
                      h(
                        'button',
                        {
                          type: 'button',
                          'data-testid': 'review-draft-cancel',
                          class: 'docx-review__text-button',
                          onMousedown: guardMousedown,
                          onClick: () => rail.value.endDraft(),
                        },
                        t('common.cancel')
                      ),
                      h(
                        'button',
                        {
                          type: 'submit',
                          'data-testid': 'review-draft-submit',
                          class: 'docx-review__submit',
                          disabled: readOnly || text.value.trim().length === 0,
                          title: readOnly ? t('editingMode.viewingHint') : undefined,
                        },
                        t('common.comment')
                      ),
                    ]),
                    refused.value
                      ? h(
                          'span',
                          { class: 'docx-review__refused' },
                          t(reviewRefusalLabelKey(refusedCode.value, 'review.commentRefused'))
                        )
                      : null,
                  ]
                ),
              ]
            ),
          ]
        );
      };
    },
  });

  /**
   * The compose box for a new comment. It renders only while a comment draft is open.
   *
   * Use it as a direct child of `DocxEditorReview`, or inside your own content in
   * `<DocxEditorReview :preset="false">`. Without `top`, it sits where the packaged card
   * stack puts it. A rail that renders its own cards passes `top` from its own stack.
   *
   * @public
   */
  const ReviewDraft = markPart(
    defineComponent({
      name: 'ReviewDraft',
      props: {
        /** Rail-local `top` in CSS pixels. Omit it to use the packaged card stack's position. */
        top: { type: Number as PropType<number | undefined>, default: undefined },
        /** Rail-local `left`. Omit it to follow the compact rail; null keeps the column. */
        left: { type: Number as PropType<number | null | undefined>, default: undefined },
        className: String,
        hidden: Boolean,
      },
      setup(props) {
        const rail = deps.useRail();
        return () => {
          if (props.hidden || !rail.value.drafting) return null;
          return h(ReviewDraftBox, {
            top: props.top ?? rail.value.composeTop ?? 0,
            left: props.left === undefined ? rail.value.composeLeft : props.left,
            className: props.className,
          });
        };
      },
    }),
    'Draft'
  );

  /** Cards can unmount on scroll. A balloon owns its own orphaned reply. */
  function useReplyDraft(entryRef: () => ReviewItemView | null, card = false) {
    const rail = deps.useCardRail();
    // A card in the list holds only its replies here, so its own entry stands; the balloon and
    // the compact card hold every item, and the rail's view of the entry wins there.
    const thread = useReviewThread();
    const editorRef = useDocxEditor();
    const draft = ref('');
    const cardKey = () => {
      const entry = card ? entryRef() : null;
      return entry ? replyDraftKey(entry) : undefined;
    };
    if (card) {
      watch(
        [editorRef, cardKey] as const,
        ([editor, key], _, cleanup) => {
          const store = editor && key ? replyDrafts(editor) : null;
          const update = () => {
            draft.value = store && key ? (store.get(key) ?? '') : '';
          };
          update();
          if (store && key) cleanup(store.subscribe(key, update));
        },
        { immediate: true }
      );
    }
    const setDraft = (text: string) => {
      const editor = editorRef.value;
      const key = cardKey();
      if (editor && key) replyDrafts(editor).set(key, text || null);
      else draft.value = text;
    };
    const refused = ref(false);
    // The cause the editor named for the refused reply, when it named one.
    const refusedCode = ref<ReviewWriteRefusal['code'] | undefined>(undefined);
    const submit = (root: ParentNode | null) => {
      const entry = entryRef();
      const { review, readOnly } = rail.value;
      const input = root?.querySelector<HTMLInputElement>('[data-testid="review-reply-input"]');
      const text = (input?.value ?? draft.value).trim();
      const live = entry ? (thread.value.get(entry.id) ?? entry) : null;
      if (!live || readOnly || text.length === 0) return;
      const editor = editorRef.value;
      const result = editor?.replyToReviewItem(live.key, text);
      // Recorded in the editor's refusal store, as the hook's own `reply` records it.
      if (editor && result) reviewRefusalStore(editor).record('reply', live.key, result);
      const landed = editor && result ? result.ok : review.reply(live, text);
      refused.value = !landed;
      refusedCode.value = landed || !editor ? undefined : reviewRefusalStore(editor).get()?.code;
      if (landed) {
        setDraft('');
        if (input) input.value = '';
      }
    };
    // The editor's store drops a refusal once its cause is gone; the notice goes with it.
    watch(
      () => rail.value.review.lastRefusal,
      (refusal) => {
        if (refusal || refusedCode.value === undefined) return;
        refused.value = false;
        refusedCode.value = undefined;
      }
    );
    return { editorRef, cardKey, draft, setDraft, refused, refusedCode, submit };
  }

  /**
   * The compact reply line the open card and the change balloon share: the configured
   * author's avatar, a borderless field, Cancel only while there is text, and a round send
   * button. Enter sends too.
   */
  function renderReplyLine(
    state: ReturnType<typeof useReplyDraft>,
    rail: ComputedRef<ReviewCardRailValue>,
    t: (key: TranslationKey) => string,
    fieldId: string,
    options: { readonly className?: string; readonly onCancel?: () => void } = {}
  ) {
    const { readOnly, draftAuthor, draftAuthorInfo, draftAuthorSlot } = rail.value;
    const { draft, setDraft, refused, submit } = state;
    const editor = state.editorRef.value;
    const key = state.cardKey();
    const focus =
      editor && key
        ? {
            onVnodeMounted: (node: VNode) =>
              restoreReviewFieldFocus(editor, key, node.el as HTMLInputElement),
            onVnodeBeforeUnmount: (node: VNode) =>
              rememberReviewFieldFocus(editor, key, node.el as HTMLInputElement),
          }
        : undefined;
    const avatarUrl = draftAuthorInfo?.style?.avatarUrl;
    const lineOf = (event: Event) =>
      (event.currentTarget as HTMLElement).closest('.docx-review__reply-box');
    return (
      <div
        class={`docx-review__reply-box${options.className ? ` ${options.className}` : ''}`}
        data-reply-line=""
      >
        <label class="docx-editor-sr-only" for={fieldId}>
          {t('comments.replyPlaceholder')}
        </label>
        {draftAuthor ? (
          <span
            class="docx-review__avatar docx-review__reply-avatar"
            data-testid="review-reply-avatar"
            aria-hidden="true"
            style={authorCardStyle(draftAuthor, draftAuthorInfo, draftAuthorSlot)}
          >
            {avatarUrl ? (
              <img
                class="docx-review__avatar-img"
                src={avatarUrl}
                alt=""
                loading="lazy"
                decoding="async"
                referrerpolicy="no-referrer"
              />
            ) : (
              initialsOf(draftAuthor)
            )}
          </span>
        ) : null}
        <input
          id={fieldId}
          data-testid="review-reply-input"
          class="docx-review__input"
          autocomplete="off"
          value={draft.value}
          {...focus}
          placeholder={t('comments.replyPlaceholder')}
          readonly={readOnly}
          {...(refused.value ? { 'aria-invalid': true, 'data-refused': '' } : {})}
          onInput={(event) => {
            if (readOnly) return;
            refused.value = false;
            setDraft((event.target as HTMLInputElement).value);
          }}
          onClick={(event) => event.stopPropagation()}
          onKeydown={(event) => {
            // The first Escape clears a draft, so a stray key never loses it with the card or
            // balloon. On an empty line it closes the card; in a balloon it bubbles to the
            // balloon, which closes itself.
            if (event.key === 'Escape' && !event.isComposing) {
              if (draft.value.length > 0) {
                event.preventDefault();
                (event.currentTarget as HTMLInputElement).value = '';
                setDraft('');
                refused.value = false;
                return;
              }
              if (options.onCancel) {
                event.preventDefault();
                options.onCancel();
                return;
              }
            }
            if (readOnly || event.key !== 'Enter') return;
            event.preventDefault();
            submit(lineOf(event));
          }}
        />
        {draft.value.length > 0 ? (
          <button
            type="button"
            data-testid="review-reply-cancel"
            class="docx-review__text-button"
            onMousedown={guardMousedown}
            onClick={(event) => {
              event.stopPropagation();
              const input = lineOf(event)?.querySelector<HTMLInputElement>(
                '[data-testid="review-reply-input"]'
              );
              if (input) input.value = '';
              setDraft('');
              refused.value = false;
              options.onCancel?.();
            }}
          >
            {t('common.cancel')}
          </button>
        ) : null}
        <button
          type="button"
          data-testid="review-reply-submit"
          class="docx-review__send"
          aria-label={t('review.reply')}
          disabled={readOnly || draft.value.trim().length === 0}
          title={readOnly ? t('editingMode.viewingHint') : t('review.reply')}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            submit(lineOf(event));
          }}
        >
          {icon(SEND_ICON)}
        </button>
        {refused.value ? (
          <span class="docx-review__refused" data-testid="review-reply-refused">
            {t(reviewRefusalLabelKey(state.refusedCode.value, 'review.replyRefused'))}
          </span>
        ) : null}
      </div>
    );
  }

  const ReviewReply = markPart(
    defineComponent({
      name: 'ReviewReply',
      props: {
        className: String,
        hidden: Boolean,
      },
      setup(props, { slots }) {
        const rail = deps.useCardRail();
        const entryRef = deps.useItem();
        const t = deps.useLabel();
        const fieldId = useReviewStableId('reply');
        const state = useReplyDraft(() => entryRef.value, true);

        return () => {
          const entry = entryRef.value;
          if (
            props.hidden ||
            !entry ||
            !entry.isActive ||
            (entry.kind === 'comment' && entry.resolved)
          ) {
            return null;
          }
          const custom = slots.default?.();
          if (custom?.length) return custom;
          return renderReplyLine(state, rail, t, fieldId, {
            ...(props.className ? { className: props.className } : {}),
            onCancel: () => rail.value.review.setActive(null),
          });
        };
      },
    }),
    'Reply'
  );

  /**
   * The change balloon's reply line. Open whenever the balloon is; not a rail part.
   *
   * `orphaned` marks a change that was resolved, for example by another participant, while
   * the reader was typing. The line keeps the text, posts nothing, and says why, so a draft
   * is never dropped without notice. `onDraft` reports whether the line holds text.
   */
  const ReviewBalloonReply = defineComponent({
    name: 'ReviewBalloonReply',
    props: {
      entry: { type: Object as PropType<ReviewItemView>, required: true },
      orphaned: { type: Boolean, default: false },
      onDraft: { type: Function as PropType<(hasText: boolean) => void>, default: undefined },
    },
    setup(props) {
      const rail = deps.useCardRail();
      const t = deps.useLabel();
      const fieldId = useReviewStableId('balloon-reply');
      const state = useReplyDraft(() => (props.orphaned ? null : props.entry));
      watch(
        () => state.draft.value.trim().length > 0,
        (hasText) => props.onDraft?.(hasText),
        { immediate: true }
      );
      return () => [
        renderReplyLine(state, rail, t, fieldId),
        props.orphaned
          ? h(
              'span',
              {
                class: 'docx-review__refused',
                role: 'alert',
                'data-testid': 'review-reply-orphaned',
              },
              t('review.replyTargetResolved')
            )
          : null,
      ];
    },
  });

  return { ReviewDraft, ReviewReply, ReviewBalloonReply };
}
