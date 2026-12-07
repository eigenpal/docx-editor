<script setup lang="ts">
import { provide, ref } from 'vue';
import { DocxEditor, definePopup, type DocxEditorPopups } from '@docx-editor.dev/vue';
import MyPageSetupDialog from './MyPageSetupDialog.vue';
import MyParagraphDialog from './MyParagraphDialog.vue';
import MyTextFormFieldDialog from './MyTextFormFieldDialog.vue';
import MyHyperlinkPopup from './MyHyperlinkPopup.vue';
import MyTableMenu from './MyTableMenu.vue';
import { tableStatusKey } from './table-status';
import '../../shared/dialog-customization.css';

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
      <DocxEditor document="blank" class="brand-indigo" :popups="popups" />
      <DocxEditor document="blank" class="brand-green" :popups="popups" />
    </div>
  </main>
</template>
