import { defineConfig } from '@playwright/test';
import editorSmoke from './editor-smoke.config.ts';

// Keep the required lane explicit: other editor specs have their own server and
// fixture requirements. These cover both adapters and the main editing paths.
export default defineConfig(editorSmoke, {
  testMatch: [
    'adapter-render.smoke.spec.ts',
    'browser-first-tree.smoke.spec.ts',
    'clipboard-roundtrip.interaction.spec.ts',
    'document-refresh.interaction.spec.ts',
    'document-refresh-highlights.interaction.spec.ts',
    'field-result-selection.interaction.spec.ts',
    'field-update-selection.interaction.spec.ts',
    'font-remount-focus.interaction.spec.ts',
    'footer-textbox-space.interaction.spec.ts',
    'formtext-selection.interaction.spec.ts',
    'host-text-styles.interaction.spec.ts',
    'host-window.interaction.spec.ts',
    'image-drop.interaction.spec.ts',
    'minimum-font-size.interaction.spec.ts',
    'table-editing.interaction.spec.ts',
    'text-form-field-save.interaction.spec.ts',
    'toc-formatting.interaction.spec.ts',
    'toolbar-overflow-pickers.interaction.spec.ts',
    'vue.interaction.spec.ts',
  ],
  use: { trace: 'retain-on-failure' },
});
