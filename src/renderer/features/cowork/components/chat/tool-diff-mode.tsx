import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

interface ToolDiffModes {
  splitTools: ReadonlySet<string>;
  setSplit(toolIdentity: string, split: boolean): void;
}

const ToolDiffMode = createContext<ToolDiffModes>({ splitTools: new Set(), setSplit: () => {} });

export function ToolDiffModeProvider({ children }: { children: ReactNode }) {
  const [splitTools, setSplitTools] = useState<ReadonlySet<string>>(() => new Set());
  const modes = useMemo<ToolDiffModes>(() => ({
    splitTools,
    setSplit(toolIdentity, split) {
      setSplitTools(current => {
        if (current.has(toolIdentity) === split) return current;
        const next = new Set(current);
        if (split) next.add(toolIdentity);
        else next.delete(toolIdentity);
        return next;
      });
    },
  }), [splitTools]);
  return <ToolDiffMode.Provider value={modes}>{children}</ToolDiffMode.Provider>;
}

export function useToolDiffMode(toolIdentity: string) {
  const { splitTools, setSplit } = useContext(ToolDiffMode);
  return { split: splitTools.has(toolIdentity), setSplit: (split: boolean) => setSplit(toolIdentity, split) };
}
