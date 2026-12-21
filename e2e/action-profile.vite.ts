import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import example from '../examples/vite/vite.config.ts';

export default defineConfig(async (env) => {
  const config = await example(env);
  const bridge = fileURLToPath(new URL('./action-profile-layout.ts', import.meta.url));
  return {
    ...config,
    plugins: [
      ...(config.plugins ?? []),
      {
        name: 'observe-deferred-layout',
        enforce: 'pre',
        resolveId(source: string, importer: string | undefined) {
          if (
            source === './surface-deferred-layout.ts' &&
            importer?.endsWith('/paginated-surface.ts')
          )
            return bridge;
        },
      },
    ],
  };
});
