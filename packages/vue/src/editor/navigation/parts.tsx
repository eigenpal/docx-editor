import {
  computed,
  defineComponent,
  onMounted,
  ref,
  watch,
  type CSSProperties,
  type PropType,
} from 'vue';
import type { TextMatch } from '@docx-editor.dev/core/contracts/editor';
import { MaterialSymbol } from '../../components/ui/Icons';
import { selectDocumentAbsent } from '../document-presence';
import { useEditorState } from '../useEditorState';
import { usePlatformShortcut } from '../usePlatformShortcut';
import { useLiveNavigationContext } from './navigation-context';
import { ReplaceSection, ReplaceToggle } from './parts-replace';
import { findKeyShortcuts, goToKeyShortcuts, goToShortcutLabel } from './navigation-keys';
import type { NavigationTab as NavigationTabId } from './useNavigationPane';

import type { DocxEditorChildren } from '../../docx-editor-children';
import { isComposingKeyEvent } from '@docx-editor.dev/core/editor';

/** Shared props for the pane's structural parts. @public */
export interface NavigationPartProps {
  className?: string;
  style?: CSSProperties;
  children?: DocxEditorChildren;
}

/** @public */
export interface NavigationTabProps extends NavigationPartProps {
  value: NavigationTabId;
}

const TABS: NavigationTabId[] = ['headings', 'find', 'goto'];

const cx = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join(' ');

/** @public */
export const NavigationHeader = defineComponent({
  name: 'NavigationHeader',
  props: {
    className: { type: String, default: undefined },
    style: { type: Object as PropType<CSSProperties>, default: undefined },
  },
  setup(props, { slots }) {
    return () => (
      <div class={cx('docx-nav__header', props.className)} style={props.style}>
        {slots.default?.() ?? (
          <>
            <NavigationClose />
            <NavigationTitle />
          </>
        )}
      </div>
    );
  },
});

/** @public */
export const NavigationClose = defineComponent({
  name: 'NavigationClose',
  props: {
    className: { type: String, default: undefined },
    style: { type: Object as PropType<CSSProperties>, default: undefined },
  },
  setup(props, { slots }) {
    // Live: `t` and the intents follow the pane's props without a remount.
    const nav = useLiveNavigationContext('Close');
    const t = (key: string, params?: Record<string, string | number>) => nav.t(key, params);
    const intents = {
      toggle: () => nav.intents.toggle(),
      close: () => nav.intents.close(),
      picked: () => nav.intents.picked(),
    };
    return () => (
      <button
        type="button"
        class={cx('docx-nav__close', props.className)}
        style={props.style}
        aria-label={t('navigation.closeAriaLabel')}
        title={t('navigation.closeTitle')}
        onClick={intents.close}
      >
        {slots.default?.() ?? <MaterialSymbol name="arrow_back" size={20} />}
      </button>
    );
  },
});

/** @public */
export const NavigationTitle = defineComponent({
  name: 'NavigationTitle',
  props: {
    className: { type: String, default: undefined },
    style: { type: Object as PropType<CSSProperties>, default: undefined },
  },
  setup(props, { slots }) {
    // Live: `t` and the intents follow the pane's props without a remount.
    const nav = useLiveNavigationContext('Title');
    const t = (key: string, params?: Record<string, string | number>) => nav.t(key, params);
    return () => (
      <h2 class={cx('docx-nav__title', props.className)} style={props.style}>
        {slots.default?.() ?? t('navigation.title')}
      </h2>
    );
  },
});

/** @public */
export const NavigationTabs = defineComponent({
  name: 'NavigationTabs',
  props: {
    className: { type: String, default: undefined },
    style: { type: Object as PropType<CSSProperties>, default: undefined },
  },
  setup(props, { slots }) {
    // Live: `t` and the intents follow the pane's props without a remount.
    const nav = useLiveNavigationContext('Tabs');
    const { pane } = nav;
    const t = (key: string, params?: Record<string, string | number>) => nav.t(key, params);
    const onKeyDown = (event: KeyboardEvent) => {
      const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (delta === 0) return;
      event.preventDefault();
      const index = TABS.indexOf(pane.tab.value);
      pane.setTab(TABS[(index + delta + TABS.length) % TABS.length]!);
    };
    return () => (
      <div
        class={cx('docx-nav__tabs', props.className)}
        style={props.style}
        role="tablist"
        aria-label={t('navigation.title')}
        onKeydown={onKeyDown}
      >
        {slots.default?.() ?? TABS.map((value) => <NavigationTab key={value} value={value} />)}
      </div>
    );
  },
});

/** @public */
export const NavigationTab = defineComponent({
  name: 'NavigationTab',
  props: {
    value: { type: String as PropType<NavigationTabId>, required: true },
    className: { type: String, default: undefined },
    style: { type: Object as PropType<CSSProperties>, default: undefined },
  },
  setup(props, { slots }) {
    // Live: `t` and the intents follow the pane's props without a remount.
    const nav = useLiveNavigationContext('Tab');
    const { pane } = nav;
    const t = (key: string, params?: Record<string, string | number>) => nav.t(key, params);
    const shortcut = usePlatformShortcut();
    return () => {
      const selected = pane.tab.value === props.value;
      // The Go to tab names its shortcut while it is bound.
      const goToTitle =
        props.value === 'goto' && nav.goToShortcut
          ? t('navigation.goTo.tabTitle', { shortcut: shortcut(goToShortcutLabel()) })
          : undefined;
      return (
        <button
          type="button"
          role="tab"
          data-docx-nav-tab={props.value}
          id={`${nav.paneId}-tab-${props.value}`}
          aria-selected={selected}
          aria-controls={`${nav.paneId}-panel-${props.value}`}
          tabindex={selected ? 0 : -1}
          class={cx('docx-nav__tab', selected && 'docx-nav__tab--selected', props.className)}
          style={props.style}
          {...(goToTitle ? { title: goToTitle, 'aria-keyshortcuts': goToKeyShortcuts() } : {})}
          onClick={() => pane.setTab(props.value)}
        >
          {slots.default?.() ?? t(`navigation.tabs.${props.value}`)}
        </button>
      );
    };
  },
});

const SearchBox = defineComponent({
  name: 'SearchBox',
  props: {
    value: { type: String, required: true },
    onChange: { type: Function as PropType<(next: string) => void>, required: true },
    onClear: { type: Function as PropType<() => void>, required: true },
    placeholder: { type: String, required: true },
    label: { type: String, required: true },
    clearLabel: { type: String, required: true },
    autoFocus: { type: Boolean, default: undefined },
    /** Enter and Shift+Enter, with `backward` true for Shift. */
    onEnter: { type: Function as PropType<(backward: boolean) => void>, default: undefined },
  },
  setup(props) {
    // The find panel stays mounted (hidden or inert) so a typed query survives a close.
    // HTML autofocus only runs on first mount, which is the closed pane — focus when
    // the field actually becomes the visible target.
    const inputRef = ref<HTMLInputElement | null>(null);
    const focusIfRequested = () => {
      if (props.autoFocus) inputRef.value?.focus();
    };
    onMounted(focusIfRequested);
    watch(() => props.autoFocus, focusIfRequested, { flush: 'post' });
    return () => (
      <div class="docx-nav__searchbox">
        <MaterialSymbol name="search" size={18} className="docx-nav__search-icon" />
        <input
          ref={inputRef}
          type="search"
          class="docx-nav__search-input"
          value={props.value}
          placeholder={props.placeholder}
          aria-label={props.label}
          autofocus={props.autoFocus}
          onInput={(event) => props.onChange((event.target as HTMLInputElement).value)}
          onKeydown={(event: KeyboardEvent) => {
            if (!props.onEnter || event.key !== 'Enter' || isComposingKeyEvent(event)) return;
            event.preventDefault();
            props.onEnter(event.shiftKey);
          }}
        />
        {props.value.length > 0 && (
          <button
            type="button"
            class="docx-nav__search-clear"
            aria-label={props.clearLabel}
            onClick={props.onClear}
          >
            <MaterialSymbol name="close" size={16} />
          </button>
        )}
      </div>
    );
  },
});

/** @public */
export const NavigationHeadings = defineComponent({
  name: 'NavigationHeadings',
  props: {
    className: { type: String, default: undefined },
    style: { type: Object as PropType<CSSProperties>, default: undefined },
  },
  setup(props) {
    // Live: `t` and the intents follow the pane's props without a remount.
    const nav = useLiveNavigationContext('Headings');
    const { pane, outline } = nav;
    const t = (key: string, params?: Record<string, string | number>) => nav.t(key, params);
    const intents = {
      toggle: () => nav.intents.toggle(),
      close: () => nav.intents.close(),
      picked: () => nav.intents.picked(),
    };
    const filter = ref('');
    const documentAbsent = useEditorState(selectDocumentAbsent);
    const items = computed(() => {
      const needle = filter.value.trim().toLowerCase();
      if (needle.length === 0) return outline.items.value;
      return outline.items.value.filter((item) => item.heading.text.toLowerCase().includes(needle));
    });
    return () => {
      const hidden = pane.tab.value !== 'headings';
      return (
        <div
          class={cx('docx-nav__panel', props.className)}
          style={props.style}
          role="tabpanel"
          data-docx-nav-panel="headings"
          id={`${nav.paneId}-panel-headings`}
          aria-labelledby={`${nav.paneId}-tab-headings`}
          hidden={hidden}
        >
          <SearchBox
            value={filter.value}
            onChange={(next) => {
              filter.value = next;
            }}
            onClear={() => {
              filter.value = '';
            }}
            placeholder={t('navigation.find.placeholder')}
            label={t('navigation.find.inputAriaLabel')}
            clearLabel={t('navigation.find.clearAriaLabel')}
          />
          {documentAbsent.value ? null : outline.isEmpty.value ? (
            <p class="docx-nav__empty">{t('navigation.headings.noHeadings')}</p>
          ) : items.value.length === 0 ? (
            <p class="docx-nav__empty">{t('navigation.find.noResults')}</p>
          ) : (
            <ul class="docx-nav__list">
              {items.value.map((item, index) => (
                <li key={`${item.heading.blockId}-${index}`}>
                  <button
                    type="button"
                    class={cx(
                      'docx-nav__heading',
                      outline.selectedBlockId.value === item.heading.blockId &&
                        'docx-nav__heading--current'
                    )}
                    style={{ paddingInlineStart: `${8 + item.depth * 14}px` }}
                    title={item.heading.text}
                    onClick={() => {
                      outline.goTo(item.heading.blockId);
                      intents.picked();
                    }}
                  >
                    {/* Document text keeps its own direction inside the pane's (`bdi`). */}
                    <bdi>{item.heading.text}</bdi>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      );
    };
  },
});

const ResultRow = defineComponent({
  name: 'ResultRow',
  props: {
    match: { type: Object as PropType<TextMatch>, required: true },
    active: { type: Boolean, required: true },
    onSelect: { type: Function as PropType<() => void>, required: true },
  },
  setup(props) {
    return () => (
      <li>
        <button
          type="button"
          class={cx('docx-nav__result', props.active && 'docx-nav__result--active')}
          aria-current={props.active ? 'true' : undefined}
          onClick={props.onSelect}
        >
          <span class="docx-nav__result-text">
            <bdi>
              {props.match.contextBefore}
              <mark class="docx-nav__result-hit">{props.match.text}</mark>
              {props.match.contextAfter}
            </bdi>
          </span>
        </button>
      </li>
    );
  },
});

/** @public */
export const NavigationFind = defineComponent({
  name: 'NavigationFind',
  props: {
    className: { type: String, default: undefined },
    style: { type: Object as PropType<CSSProperties>, default: undefined },
  },
  setup(props) {
    // Live: `t` and the intents follow the pane's props without a remount.
    const nav = useLiveNavigationContext('Find');
    const { pane, search } = nav;
    const t = (key: string, params?: Record<string, string | number>) => nav.t(key, params);
    const intents = {
      toggle: () => nav.intents.toggle(),
      close: () => nav.intents.close(),
      picked: () => nav.intents.picked(),
    };
    return () => {
      const hidden = pane.tab.value !== 'find';
      const autoFocus = pane.open.value && !hidden;
      const hasQuery = search.query.value.trim().length > 0;
      const counter =
        search.matches.value.length === 0
          ? null
          : search.activeIndex.value < 0
            ? t(
                search.truncated.value ? 'navigation.find.totalTruncated' : 'navigation.find.total',
                {
                  total: search.matches.value.length,
                }
              )
            : t(
                search.truncated.value
                  ? 'navigation.find.counterTruncated'
                  : 'navigation.find.counter',
                {
                  current: search.activeIndex.value + 1,
                  total: search.matches.value.length,
                }
              );
      return (
        <div
          class={cx('docx-nav__panel', props.className)}
          style={props.style}
          role="tabpanel"
          data-docx-nav-panel="find"
          id={`${nav.paneId}-panel-find`}
          aria-labelledby={`${nav.paneId}-tab-find`}
          hidden={hidden}
        >
          <SearchBox
            value={search.query.value}
            onChange={search.setQuery}
            onClear={search.clear}
            placeholder={t('navigation.find.placeholder')}
            label={t('navigation.find.inputAriaLabel')}
            clearLabel={t('navigation.find.clearAriaLabel')}
            autoFocus={autoFocus}
            onEnter={(backward: boolean) => {
              // Enter runs a query still waiting for its debounce, then moves to a match.
              if (search.isPending.value) search.find(search.query.value);
              if (backward) search.previous();
              else search.next();
            }}
          />
          <div class="docx-nav__options-row">
            <div
              class="docx-nav__options"
              role="group"
              aria-label={t('navigation.find.optionsAriaLabel')}
            >
              <label class="docx-nav__option">
                <input
                  type="checkbox"
                  checked={search.matchCase.value}
                  onChange={(event) =>
                    search.setMatchCase((event.target as HTMLInputElement).checked)
                  }
                />
                {t('navigation.find.matchCase')}
              </label>
              <label class="docx-nav__option">
                <input
                  type="checkbox"
                  checked={search.wholeWord.value}
                  onChange={(event) =>
                    search.setWholeWord((event.target as HTMLInputElement).checked)
                  }
                />
                {t('navigation.find.wholeWord')}
              </label>
            </div>
            <ReplaceToggle />
          </div>
          <ReplaceSection />
          <div class="docx-nav__resultbar">
            <span class="docx-nav__count" aria-live="polite">
              {!hasQuery
                ? ''
                : search.isPending.value
                  ? t('navigation.find.searching')
                  : (counter ?? t('navigation.find.noResults'))}
            </span>
            <span class="docx-nav__steppers">
              <button
                type="button"
                class="docx-nav__stepper"
                aria-label={t('navigation.find.previousAriaLabel')}
                disabled={search.matches.value.length === 0}
                onClick={search.previous}
              >
                <MaterialSymbol name="keyboard_arrow_up" size={18} />
              </button>
              <button
                type="button"
                class="docx-nav__stepper"
                aria-label={t('navigation.find.nextAriaLabel')}
                disabled={search.matches.value.length === 0}
                onClick={search.next}
              >
                <MaterialSymbol name="keyboard_arrow_down" size={18} />
              </button>
            </span>
          </div>
          {search.matches.value.length > 0 && (
            <ul class="docx-nav__list" aria-label={t('navigation.find.resultsAriaLabel')}>
              {search.matches.value.map((match, index) => (
                <ResultRow
                  key={`${match.blockId}-${match.start}-${index}`}
                  match={match}
                  active={index === search.activeIndex.value}
                  onSelect={() => {
                    search.goTo(index);
                    intents.picked();
                  }}
                />
              ))}
            </ul>
          )}
        </div>
      );
    };
  },
});

/** @public */
export const NavigationToggle = defineComponent({
  name: 'NavigationToggle',
  props: {
    className: { type: String, default: undefined },
    style: { type: Object as PropType<CSSProperties>, default: undefined },
  },
  setup(props, { slots }) {
    // Read in render, not destructured here: `t` and `findShortcut` are pane props that a
    // host can change while the disc stays mounted.
    const context = useLiveNavigationContext('Toggle');
    const shortcut = usePlatformShortcut();
    return () => {
      const { pane, intents, findShortcut, t } = context;
      const label = shortcut('Ctrl+F');
      return (
        <button
          type="button"
          class={cx('docx-nav__toggle', props.className)}
          style={props.style}
          aria-label={t('navigation.openAriaLabel')}
          aria-expanded={pane.open.value}
          // Names the Find shortcut, the one way to open the pane besides this disc, only
          // while it is bound.
          aria-keyshortcuts={findShortcut ? findKeyShortcuts(label) : undefined}
          title={
            findShortcut
              ? // The resolved label goes in as a parameter, never as catalog text: a translated
                // modifier (German "Strg") would name a key that does not open Find on macOS.
                t('navigation.openShortcutTitle', { shortcut: label })
              : t('navigation.openTitle')
          }
          onMousedown={(event) => event.preventDefault()}
          onClick={intents.toggle}
        >
          {slots.default?.() ?? <MaterialSymbol name="toc" size={20} />}
        </button>
      );
    };
  },
});
