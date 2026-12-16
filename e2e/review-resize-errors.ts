import type { Page } from '@playwright/test';

// Browsers can drop a resize notification even when the cards eventually settle.
// Check the browser error event as well as the final geometry.
export function recordResizeErrors(page: Page) {
  return page.evaluateHandle(() => {
    const messages: string[] = [];
    window.addEventListener('error', (event) => {
      if (event.message.includes('ResizeObserver loop')) messages.push(event.message);
    });
    return messages;
  });
}
