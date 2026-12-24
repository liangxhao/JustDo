export type SidebarTabClose = () => void | boolean | Promise<void | boolean>;

export const SidebarTabCleanupScope = {
  All: 'all',
  Browser: 'browser',
  Files: 'files',
  McpApps: 'mcpApps',
} as const;

export type SidebarTabCleanupScope =
  (typeof SidebarTabCleanupScope)[keyof typeof SidebarTabCleanupScope];

export interface SidebarTabCleanupResult {
  closed: number;
  remaining: number;
}

export type SidebarTabCleanupAccess = (
  scope: SidebarTabCleanupScope,
  confirmationDocument: Document,
) => Promise<SidebarTabCleanupResult> | undefined;

type SidebarTabCleanupGroup = {
  closeTabs: readonly SidebarTabClose[];
  closeEditors?: readonly SidebarTabClose[];
};

type SidebarTabCleanupGroups = Record<
  Exclude<SidebarTabCleanupScope, typeof SidebarTabCleanupScope.All> | 'other',
  SidebarTabCleanupGroup
>;

async function closeTab(close: SidebarTabClose): Promise<boolean> {
  try {
    return (await close()) !== false;
  } catch {
    return false;
  }
}

export async function closeSidebarTabs(
  scope: SidebarTabCleanupScope,
  groups: SidebarTabCleanupGroups,
): Promise<SidebarTabCleanupResult> {
  const selected = scope === SidebarTabCleanupScope.All ? Object.values(groups) : [groups[scope]];
  const otherResults = Promise.all(selected.flatMap(group => group.closeTabs).map(closeTab));
  const fileResults: boolean[] = [];
  // File editors use the existing save or discard dialog one at a time.
  for (const close of selected.flatMap(group => group.closeEditors ?? [])) {
    fileResults.push(await closeTab(close));
  }
  const results = [...(await otherResults), ...fileResults];
  const closed = results.filter(Boolean).length;
  return { closed, remaining: results.length - closed };
}
