export const MemoryManagementIpc = {
  Snapshot: 'memoryManagement:snapshot',
  StopBundledPython: 'memoryManagement:stopBundledPython',
  TrimWorkingSets: 'memoryManagement:trimWorkingSets',
} as const;

export type ProcessMemoryGroup = {
  count: number;
  workingSetBytes: number;
};

export type ChildProcessMemory = {
  pid: number;
  name: string;
  workingSetBytes: number;
};

export type ChildProcessMemoryGroup = ProcessMemoryGroup & {
  processes: readonly ChildProcessMemory[];
};

export const EngineChildProcessKind = {
  Node: 'node',
  BundledPython: 'bundledPython',
  Other: 'other',
} as const;

export type EngineChildProcessKind =
  (typeof EngineChildProcessKind)[keyof typeof EngineChildProcessKind];

export const WorkingSetCleanupScope = {
  Node: EngineChildProcessKind.Node,
  Other: EngineChildProcessKind.Other,
  Children: 'children',
} as const;

export type WorkingSetCleanupScope =
  (typeof WorkingSetCleanupScope)[keyof typeof WorkingSetCleanupScope];

export type MemorySnapshot = {
  desktop: ProcessMemoryGroup;
  engineProcessPresent: boolean;
  engine: {
    workingSetBytes: number;
    children: Record<EngineChildProcessKind, ChildProcessMemoryGroup>;
  } | null;
};

export type MemoryManagementApi = {
  getSnapshot: () => Promise<MemorySnapshot>;
  releaseDesktopCache: () => void;
  stopBundledPython: () => Promise<BundledPythonCleanupResult>;
  trimWorkingSets: (scope: WorkingSetCleanupScope) => Promise<WorkingSetCleanupResult>;
};

export type BundledPythonCleanupResult = { stopped: number; remaining: number };
export type WorkingSetCleanupResult = { accepted: number; failed: number };
