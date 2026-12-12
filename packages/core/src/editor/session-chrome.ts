// Session chrome: a family of popups the engine opens and a host renders, such as the Field
// Options dialog, a content-control widget, or a table menu. Manual renderers take priority
// over automatic adapter fallbacks.

import type { PopupChromeRegistrationOptions } from './popup-sessions.ts';

/**
 * Manual renderers take priority over automatic adapter fallbacks in either mount order.
 *
 * A session family whose sessions carry a `kind` can scope each registration with
 * `handlers.kinds`; `defaultKinds` is what a registration that names none takes. A session no
 * registration takes is refused, and the engine keeps its own behavior for it.
 */
export function createSessionChrome<Session extends { signal: AbortSignal; cancel(): void }>(
  defaultKinds?: readonly string[]
) {
  type Handlers = {
    readonly onRequest?: (session: Session) => void;
    readonly kinds?: readonly string[];
  };
  const registrations: { handlers: Handlers; fallback: boolean; sessions: Set<Session> }[] = [];
  const takes = (entry: { handlers: Handlers }, session: Session): boolean => {
    const kind = (session as { kind?: unknown }).kind;
    const kinds = entry.handlers.kinds ?? defaultKinds;
    return typeof kind !== 'string' || !kinds || kinds.includes(kind);
  };
  return {
    request(session: Session): boolean {
      // A registration without `onRequest` renders nothing, so it never hides a fallback.
      const candidates = registrations.filter(
        (entry) => entry.handlers.onRequest !== undefined && takes(entry, session)
      );
      const registration =
        [...candidates].reverse().find((entry) => !entry.fallback) ?? candidates.at(-1);
      if (!registration?.handlers.onRequest) return false;
      const { sessions, handlers } = registration;
      sessions.add(session);
      session.signal.addEventListener('abort', () => sessions.delete(session), { once: true });
      handlers.onRequest!(session);
      return true;
    },
    register(handlers: Handlers, options?: PopupChromeRegistrationOptions): () => void {
      const entry = {
        handlers,
        fallback: options?.fallback === true,
        sessions: new Set<Session>(),
      };
      registrations.push(entry);
      return () => {
        const index = registrations.indexOf(entry);
        if (index < 0) return;
        registrations.splice(index, 1);
        for (const session of entry.sessions) session.cancel();
      };
    },
  };
}
