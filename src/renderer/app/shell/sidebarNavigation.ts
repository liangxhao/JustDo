export const SidebarView = {
  Home: 'cowork',
  ExternalSessions: 'externalSessions',
  ScheduledTasks: 'scheduledTasks',
  Plugins: 'plugins',
  Memory: 'memory',
  Workboard: 'workboard',
} as const;

export type SidebarView = (typeof SidebarView)[keyof typeof SidebarView];
export type SidebarFeatureId =
  | typeof SidebarView.ExternalSessions
  | typeof SidebarView.Memory
  | typeof SidebarView.Workboard;

export const isSessionListView = (view: SidebarView): boolean =>
  view === SidebarView.Home || view === SidebarView.ExternalSessions;

export const normalizeSidebarPins = (
  value: unknown,
  externalSessionsPinConfigured?: boolean,
): SidebarFeatureId[] => {
  const pins = Array.isArray(value)
    ? [...new Set(value)].filter(
        (id): id is SidebarFeatureId =>
          id === SidebarView.ExternalSessions || id === SidebarView.Memory || id === SidebarView.Workboard,
      )
    : [];
  return externalSessionsPinConfigured || pins.includes(SidebarView.ExternalSessions)
    ? pins
    : [SidebarView.ExternalSessions, ...pins];
};
