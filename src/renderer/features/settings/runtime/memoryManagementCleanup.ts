import type { EngineChildProcessKind, MemorySnapshot, WorkingSetCleanupScope } from '@shared/app/memoryManagement';

import type { SidebarTabCleanupScope } from '@/features/cowork/components/display/tabs/sidebarTabCleanup';

export const CleanupTarget = {
  All: 'allResources',
  Cache: 'interfaceCache',
} as const;

type CleanupTarget =
  | (typeof CleanupTarget)[keyof typeof CleanupTarget]
  | typeof EngineChildProcessKind.BundledPython
  | SidebarTabCleanupScope
  | WorkingSetCleanupScope;

export type CleanupFeedback = { text: string; failed?: boolean };
export type CleanupStep = readonly [CleanupTarget, () => Promise<CleanupFeedback>];

type CleanupState = {
  active?: CleanupTarget;
  feedback: Partial<Record<CleanupTarget, CleanupFeedback>>;
  completed: number;
};

export function createMemoryManagementCleanup() {
  let state: CleanupState = { feedback: {}, completed: 0 };
  let sampling: Promise<MemorySnapshot> | undefined;
  const listeners = new Set<() => void>();

  const publish = (next: CleanupState) => {
    state = next;
    listeners.forEach(listener => listener());
  };

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    sample() {
      sampling ??= window.electron.memoryManagement.getSnapshot().finally(() => {
        sampling = undefined;
      });
      return sampling;
    },
    async run(target: CleanupTarget, ...steps: CleanupStep[]) {
      if (state.active !== undefined) return;
      publish({ ...state, active: target, feedback: {} });
      await Promise.allSettled(steps.map(async ([kind, run]) => {
        const result = await run();
        publish({ ...state, feedback: { ...state.feedback, [kind]: result } });
      }));
      // A visible page should read again only after any pre-cleanup sample finishes.
      await sampling?.catch(() => undefined);
      publish({ feedback: state.feedback, completed: state.completed + 1 });
    },
  };
}

export type MemoryManagementCleanup = ReturnType<typeof createMemoryManagementCleanup>;
