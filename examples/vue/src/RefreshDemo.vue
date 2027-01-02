<template>
  <div class="docx-editor refresh-demo">
    <DocxEditorRoot :document="bytes" :fonts="fonts" mode="edit">
      <RefreshDemoControls />
      <DocxEditorToolbar><DocxEditorLoadingBar /></DocxEditorToolbar>
      <DocxEditorViewport style="flex: 1; min-height: 0"><DocxEditorContent /></DocxEditorViewport>
    </DocxEditorRoot>
  </div>
</template>
<script setup lang="ts">
import {
  DocxEditorLoadingBar,
  DocxEditorRoot,
  DocxEditorToolbar,
  DocxEditorViewport,
  DocxEditorContent,
  useFonts,
} from '@docx-editor.dev/vue';
import { packagedFonts } from '@docx-editor.dev/fonts';
import { googleFonts } from '@docx-editor.dev/fonts/google';
import { refreshFixture } from '../../shared/refresh-demo-fixture';
import RefreshDemoControls from './RefreshDemoControls.vue';
import '../../shared/refresh-demo.css';
const bytes = refreshFixture();
// Font files give the same line and page breaks for every reader.
const fonts = useFonts(packagedFonts(), googleFonts());
</script>
