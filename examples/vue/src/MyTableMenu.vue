<script setup lang="ts">
import { inject } from 'vue';
import { DocxEditor, useDocxEditor, type DocxEditorTableMenuProps } from '@docx-editor.dev/vue';
import HeaderRowToggle from './HeaderRowToggle.vue';
import { tableStatusKey } from './table-status';

const props = withDefaults(defineProps<DocxEditorTableMenuProps>(), { preset: true });
const editor = useDocxEditor();
const report = inject(tableStatusKey, () => {});
const TableMenu = DocxEditor.TableMenu;
const { DeleteTableRow, DeleteTableColumn, Item } = TableMenu;

/** An app action: reads the table size from the editor state. */
function showTableSize() {
  const table = editor.value?.snapshot().table;
  if (table) report(`The table has ${table.rows} rows and ${table.columns} columns.`);
}
</script>

<!-- The grip menus without delete rows, with a header-row toggle and an app action. -->
<template>
  <TableMenu v-bind="props">
    <DeleteTableRow hidden />
    <DeleteTableColumn hidden />
    <HeaderRowToggle />
    <Item label="Show table size" @select="showTableSize" />
  </TableMenu>
</template>
