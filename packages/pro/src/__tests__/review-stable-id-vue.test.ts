/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { expect, test } from 'bun:test';
import { createSSRApp, defineComponent, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { useReviewStableId } from '../vue/stable-id.ts';

test('review labels refer to the correct app after hydration', async () => {
  const Probe = defineComponent({
    setup() {
      const field = useReviewStableId('draft');
      return () => h('label', { for: field }, [h('input', { id: field })]);
    },
  });
  const cleanups: (() => void)[] = [];
  try {
    for (const prefix of ['left', 'right']) {
      const server = createSSRApp(Probe);
      server.config.idPrefix = prefix;
      const container = document.createElement('div');
      container.innerHTML = await renderToString(server);
      document.body.appendChild(container);
      const client = createSSRApp(Probe);
      client.config.idPrefix = prefix;
      client.mount(container);
      cleanups.push(() => {
        client.unmount();
        container.remove();
      });
      const field = container.querySelector('input')!;
      const label = container.querySelector('label')!;
      expect(label.htmlFor).toBe(field.id);
      expect(document.getElementById(label.htmlFor)).toBe(field);
      expect(field.id.startsWith(prefix + '-')).toBe(true);
    }
  } finally {
    for (const cleanup of cleanups) cleanup();
  }
});
