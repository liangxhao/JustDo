type Subscribe = (listener: () => void) => (() => void) | undefined;

export function observeExtensionRemoval(
  subscribe: Subscribe | undefined,
  ownsGateway: () => boolean,
  directoryRemoved: () => boolean,
  confirm: () => Promise<boolean>,
): Promise<boolean> {
  if (!subscribe) return confirm();
  return new Promise(resolve => {
    let dispose: (() => void) | undefined;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    let reading = false;
    let changedDuringRead = false;
    const finish = (confirmed: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(deadline);
      dispose?.();
      resolve(confirmed);
    };
    const check = () => {
      if (finished) return;
      if (!ownsGateway()) {
        finish(false);
        return;
      }
      if (!directoryRemoved()) return;
      if (reading) {
        changedDuringRead = true;
        return;
      }
      reading = true;
      void confirm().then(confirmed => {
        reading = false;
        if (confirmed) finish(true);
        else if (changedDuringRead) {
          changedDuringRead = false;
          check();
        }
      }, () => finish(false));
    };
    dispose = subscribe(check);
    if (!dispose) {
      void confirm().then(finish, () => finish(false));
      return;
    }
    deadline = setTimeout(() => finish(false), 60_000);
    deadline.unref?.();
    // Subscribe before the first read to avoid missing a concurrent commit.
    check();
  });
}
