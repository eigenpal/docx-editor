const engineChunk = /[\\/](?:packages|@docx-editor\.dev)[\\/]core[\\/]dist[\\/]chunk-/;
const depths = new WeakMap();

// Name the shared ESM chunks in dependency order. A group can capture its
// imports too, so ordering by file hash can merge the entire engine on rebuild.
// The module info object belongs to one build, including in Vite watch mode.
function depth(id, context) {
  const info = context.getModuleInfo(id);
  if (!info) return 0;
  if (depths.has(info)) return depths.get(info);
  depths.set(info, 0);
  let level = 1;
  for (const dependency of info.importedIds) {
    if (engineChunk.test(dependency)) level = Math.max(level, 1 + depth(dependency, context));
  }
  depths.set(info, level);
  return level;
}

// Vite preloads these static imports together. The first edit needs no extra request.
export const editorOutput = {
  codeSplitting: {
    groups: [
      {
        test: engineChunk,
        debugName: 'docx-engine',
        name: (id, context) => 'docx-' + String(depth(id, context)).padStart(2, '0'),
        // A route that only imports a document helper must stay small.
        entriesAware: true,
      },
      // The local demos can also build from TypeScript. Group those sources
      // in dependency order, before the adapter imports the editor.
      ...['store', 'layout', 'binding', 'output', 'automation', 'editor'].map((lane) => ({
        name: 'docx-' + lane,
        test: '/packages/core/src/' + lane + '/',
        entriesAware: true,
      })),
    ],
  },
};
