export const EngineStartupStage = {
  SyncingConfiguration: 'syncingConfiguration',
  WaitingForConfiguration: 'waitingForConfiguration',
  PreparingRuntime: 'preparingRuntime',
  BootstrappingGateway: 'bootstrappingGateway',
  CheckingLocalState: 'checkingLocalState',
  PreparingGatewayConfiguration: 'preparingGatewayConfiguration',
  PreparingGatewayServices: 'preparingGatewayServices',
  OpeningGatewayListener: 'openingGatewayListener',
  LoadingPlugins: 'loadingPlugins',
  StartingGatewayServices: 'startingGatewayServices',
  ConfirmingGatewayReadiness: 'confirmingGatewayReadiness',
  VerifyingPermissions: 'verifyingPermissions',
  WaitingToRestart: 'waitingToRestart',
  StoppingGateway: 'stoppingGateway',
  RestartingGateway: 'restartingGateway',
} as const;
export type EngineStartupStage = (typeof EngineStartupStage)[keyof typeof EngineStartupStage];

export const EngineStartupOutcome = {
  Ready: 'ready',
  Failed: 'failed',
  Cancelled: 'cancelled',
} as const;
export type EngineStartupOutcome = (typeof EngineStartupOutcome)[keyof typeof EngineStartupOutcome];

export type EngineStartupStep = Readonly<{
  stage: EngineStartupStage;
  startedAt: number;
  finishedAt?: number;
}>;

export type EngineStartupProgress = Readonly<{
  attemptId: number;
  startedAt: number;
  steps: readonly EngineStartupStep[];
  finishedAt?: number;
  outcome?: EngineStartupOutcome;
}>;
