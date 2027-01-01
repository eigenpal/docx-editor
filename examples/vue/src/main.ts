import './styles.css';
import { loadDemoEditor } from '../../shared/demo-catalog';
import { createApp, defineAsyncComponent, defineComponent, h } from 'vue';
import { useDocxSource } from '@docx-editor.dev/vue';
import PreviewBanner from '../../shared/PreviewBanner.vue';

const params = new URLSearchParams(location.search);
const base = import.meta.env.BASE_URL;
const DEFAULT_DOCUMENT = 'sample.docx';
const fixtureParam = params.get('fixture') ?? '';
const documentName = /^[\w.-]+\.docx$/.test(fixtureParam) ? fixtureParam : DEFAULT_DOCUMENT;
const fixtureUrl = `${base}${documentName}`;

const ComposedEditorDemo = defineAsyncComponent({
  loader: () => loadDemoEditor(import('./ComposedEditorDemo.vue')),
  delay: 0,
  errorComponent: () =>
    h(
      'div',
      { class: 'loading', role: 'alert' },
      'Could not load the editor. Reload the page to try again.'
    ),
  loadingComponent: () =>
    h('div', { class: 'loading', role: 'status' }, [
      h('div', { class: 'loading-spinner' }),
      h('span', 'Loading editor...'),
    ]),
});

void (async () => {
  const View =
    params.get('refresh') === '1'
      ? (await import('./RefreshDemo.vue')).default
      : params.get('dialogs') === '1'
        ? (await import('./DialogCustomizationDemo.vue')).default
        : params.get('collaboration') === '1'
          ? (await import('./CollaborationDemo.vue')).default
          : ComposedEditorDemo;
  const App = defineComponent(function Demo() {
    // One cancellable download runs alongside the editor import.
    const source = useDocxSource(View === ComposedEditorDemo ? fixtureUrl : null);
    return () =>
      h('div', { style: 'display: flex; flex-direction: column; height: 100vh' }, [
        h(PreviewBanner),
        View === ComposedEditorDemo
          ? h(ComposedEditorDemo, {
              fixtureUrl,
              bytes: source.document.value,
              loadError: source.error.value,
            })
          : h(View, { fixtureUrl }),
      ]);
  });
  createApp(App).mount('#app');
})();
