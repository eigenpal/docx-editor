// Stop typing before calling this. Joining the room and receiving confirmation
// for all local changes are separate events. Neither proves that storage is current.
export function confirmEdits({ provider, session }, timeoutMs) {
  return new Promise((resolve) => {
    const check = () => {
      if (
        session.statusSnapshot().status === 'ready' &&
        provider.isSynced === true &&
        provider.hasUnsyncedChanges === false
      )
        finish(true);
    };
    function finish(confirmed) {
      clearTimeout(timer);
      unsubscribe();
      provider.off('synced', check);
      provider.off('unsyncedChanges', check);
      resolve(confirmed);
    }
    const timer = setTimeout(() => finish(false), timeoutMs);
    const unsubscribe = session.subscribeStatus(check);
    provider.on('synced', check);
    provider.on('unsyncedChanges', check);
    check();
  });
}
