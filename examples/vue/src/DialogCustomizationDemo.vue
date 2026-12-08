<script setup lang="ts">
import { provide, ref } from 'vue';
import { packagedFonts } from '@docx-editor.dev/fonts';
import { googleFonts } from '@docx-editor.dev/fonts/google';
import { DocxEditor, definePopup, useFonts, type DocxEditorPopups } from '@docx-editor.dev/vue';
import MyPageSetupDialog from './MyPageSetupDialog.vue';
import MyParagraphDialog from './MyParagraphDialog.vue';
import MyTextFormFieldDialog from './MyTextFormFieldDialog.vue';
import MyHyperlinkPopup from './MyHyperlinkPopup.vue';
import MyTableMenu from './MyTableMenu.vue';
import { tableStatusKey } from './table-status';
import '../../shared/dialog-customization.css';

// One font configuration serves both editors.
const fonts = useFonts(packagedFonts(), googleFonts());
const status = ref('');
provide(tableStatusKey, (text) => {
  status.value = text;
});

const popups: DocxEditorPopups = {
  tableMenu: definePopup(MyTableMenu),
  pageSetup: definePopup(MyPageSetupDialog),
  paragraph: definePopup(MyParagraphDialog),
  textFormField: definePopup(MyTextFormFieldDialog),
  hyperlink: definePopup(MyHyperlinkPopup),
};
</script>
<template>
  <main class="dialog-demo">
    <h1>Customize popups</h1>
    <p>
      Open File → Page setup or Format → Paragraph. Insert a link to try custom link actions. Insert
      a table and press a row or column grip to see a custom table menu.
    </p>
    <p role="status">{{ status }}</p>
    <div class="dialog-demo-editors">
      <DocxEditor document="blank" :fonts="fonts" class="brand-indigo" :popups="popups" />
      <DocxEditor document="blank" :fonts="fonts" class="brand-green" :popups="popups" />
    </div>
  </main>
</template>
