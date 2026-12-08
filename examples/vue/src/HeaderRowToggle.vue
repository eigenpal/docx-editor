<script setup lang="ts">
import { DocxEditor, useTableMenuSession } from '@docx-editor.dev/vue';

// Rendered inside the menu, so it reads the open session. The menu serves rows, columns,
// and tables; this row shows on the row grip's menu only.
const session = useTableMenuSession();
const { RepeatHeaderRow } = DocxEditor.TableMenu;
</script>

<template>
  <RepeatHeaderRow v-if="session?.kind === 'row'" />
</template>
