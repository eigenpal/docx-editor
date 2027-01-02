<script setup lang="ts">
// A Vue app in the same rooms as `examples/collaboration-hocuspocus`, on the same server.
// `useHocuspocusCollaboration` owns the connection; this file only chooses a room and a person.
import { computed, reactive, ref, watch, watchEffect } from 'vue';
import {
  DocxEditorContent,
  DocxEditorLoadingBar,
  DocxEditorToolbar,
  DocxEditorViewport,
  useFonts,
} from '@docx-editor.dev/vue';
import { packagedFonts } from '@docx-editor.dev/fonts';
import { reviewModule } from '@docx-editor.dev/pro';
import {
  DocxEditorCollaboration,
  DocxEditorCollaborationRoot,
  type CollaborationIdentify,
} from '@docx-editor.dev/pro/vue';
import {
  useHocuspocusCollaboration,
  type UseHocuspocusCollaborationConnectOptions,
} from '@docx-editor.dev/pro/vue/hocuspocus';
import { createCollaborationRoomId } from '@docx-editor.dev/pro/collaboration/hocuspocus';
import { encodeDemoToken } from '../../collaboration-hocuspocus/shared/admission';
import { failureMessage } from '../../collaboration-hocuspocus/shared/failure-message';
import { actorIdFor, PEOPLE, type Person } from '../../collaboration-hocuspocus/src/people';
import { roomToken } from '../../collaboration-hocuspocus/src/room-token';

const SERVER_URL = import.meta.env.VITE_COLLAB_URL ?? 'ws://127.0.0.1:1234';
const SECRET = import.meta.env.VITE_COLLAB_TOKEN ?? 'demo-token';
const MODULES = [reviewModule()];

const fonts = useFonts(packagedFonts());
const invited = new URLSearchParams(location.search).get('room');
const room = ref<UseHocuspocusCollaborationConnectOptions | null>(null);
// The server must see one create request only, so later connects join. See `room-token.ts`.
const tokens = roomToken({
  create: encodeDemoToken(SECRET, { createRoom: true }),
  join: encodeDemoToken(SECRET),
  creating: invited === null,
});

const collaboration = reactive(
  useHocuspocusCollaboration(() => ({ modules: MODULES, room: room.value }))
);

function join(person: Person) {
  room.value = {
    url: SERVER_URL,
    roomId: invited ?? createCollaborationRoomId(),
    token: tokens.token,
    syncedTimeoutMs: 8_000,
    identity: { actorId: actorIdFor(person), name: person.name, color: person.color },
    // The server seeds each new room, so this tab never uploads a document.
    bootstrap: { kind: 'join' },
  };
}

// Name people from the directory, not from the name that each tab publishes.
const identify: CollaborationIdentify = ({ actorId }) => {
  const person = PEOPLE.find(({ id }) => actorId.startsWith(`${id}#`));
  return { name: person?.name ?? 'Guest' };
};

// A reload before the first sync must start a new room, so the address waits for the session.
watch(
  () => collaboration.session,
  (session) => {
    if (!session || !room.value) return;
    tokens.markJoined();
    const url = new URL(location.href);
    url.searchParams.set('room', room.value.roomId);
    history.replaceState(null, '', url);
  }
);

watchEffect((onCleanup) => {
  if (collaboration.unsyncedChanges === 0) return;
  const warn = (event: BeforeUnloadEvent) => event.preventDefault();
  window.addEventListener('beforeunload', warn);
  onCleanup(() => window.removeEventListener('beforeunload', warn));
});

const failure = computed(() =>
  collaboration.error
    ? failureMessage(collaboration.error, {
        serverUrl: SERVER_URL,
        serverCommand: 'bun run dev:collaboration-hocuspocus:server',
      })
    : null
);

const reload = () => location.reload();
</script>

<template>
  <div class="collaboration-demo">
    <form v-if="!room" class="collaboration-demo__message" @submit.prevent>
      <h1>{{ invited ? 'Join the room' : 'Start a room' }}</h1>
      <p>Choose a person. Choose a different person in each browser.</p>
      <button v-for="person in PEOPLE" :key="person.id" type="button" @click="join(person)">
        {{ person.name }}
      </button>
    </form>
    <template v-else>
      <!-- This stays beside an open editor, so a person can still save local work. -->
      <section v-if="failure" class="collaboration-demo__message" role="alert">
        <strong>{{ failure.title }}</strong>
        <p>{{ failure.body }}</p>
        <pre v-if="failure.command">{{ failure.command }}</pre>
        <button v-if="!collaboration.session" type="button" @click="reload">Try again</button>
      </section>
      <DocxEditorCollaborationRoot :collaboration="collaboration" :fonts="fonts" mode="edit">
        <div class="collaboration-demo__people">
          <span>Copy the page address to invite a person.</span>
          <DocxEditorCollaboration.Avatars :identify="identify" />
        </div>
        <DocxEditorToolbar><DocxEditorLoadingBar /></DocxEditorToolbar>
        <DocxEditorViewport style="flex: 1; min-height: 0">
          <DocxEditorContent />
          <DocxEditorCollaboration.CaretLabels :identify="identify" />
        </DocxEditorViewport>
        <template #fallback>
          <p v-if="!failure" class="collaboration-demo__message" role="status">Connecting…</p>
        </template>
      </DocxEditorCollaborationRoot>
    </template>
  </div>
</template>

<style scoped>
.collaboration-demo {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}
.collaboration-demo__message {
  padding: 24px;
}
.collaboration-demo__message button {
  margin-right: 8px;
  padding: 6px 12px;
  border: 1px solid currentcolor;
  border-radius: 6px;
}
.collaboration-demo__people {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 16px;
}
</style>
