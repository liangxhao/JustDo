import { EngineStartupStage } from '../../../../shared/openclaw/engineStartupProgress';

const NATIVE_GATEWAY_LINE = /^(?:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}(?:Z|[+-]\d{2}:\d{2})) )?\[gateway\] (.+)$/;
const NATIVE_STAGE_START = /^startup phase: ([\w.-]+) starting total=\d+(?:\.\d+)?ms$/;
const NATIVE_STAGE_COMPLETE = /^startup (?:phase|trace): ([\w.-]+) \d+(?:\.\d+)?ms total=\d+(?:\.\d+)?ms(?: [^\r\n]*)?$/;

const startStages = new Map<string, EngineStartupStage>([
  ['state.schema-preflight', EngineStartupStage.CheckingLocalState],
  ['config.auth', EngineStartupStage.PreparingGatewayConfiguration],
  ['plugins.runtime-post-bind', EngineStartupStage.LoadingPlugins],
  ['plugins.runtime-attach', EngineStartupStage.LoadingPlugins],
  ['sidecars.worker-environments', EngineStartupStage.StartingGatewayServices],
  ['sidecars.internal-hooks', EngineStartupStage.StartingGatewayServices],
  ['sidecars.model-runtime', EngineStartupStage.StartingGatewayServices],
]);

const completedStages = new Map<string, EngineStartupStage>([
  ['process.bootstrap', EngineStartupStage.CheckingLocalState],
  ['config.auth', EngineStartupStage.PreparingGatewayServices],
]);

const nativeStageOrder: readonly EngineStartupStage[] = [
  EngineStartupStage.BootstrappingGateway,
  EngineStartupStage.RestartingGateway,
  EngineStartupStage.CheckingLocalState,
  EngineStartupStage.PreparingGatewayConfiguration,
  EngineStartupStage.PreparingGatewayServices,
  EngineStartupStage.OpeningGatewayListener,
  EngineStartupStage.LoadingPlugins,
  EngineStartupStage.StartingGatewayServices,
];

/** Only allowlisted progress lines from the managed Gateway's output are presented. */
export function getGatewayStartupStage(
  line: string,
  current: EngineStartupStage | undefined,
): { stage: EngineStartupStage; observedAt?: number } | undefined {
  if (!current) return undefined;
  const currentIndex = nativeStageOrder.indexOf(current);
  if (currentIndex < 0) return undefined;
  const match = NATIVE_GATEWAY_LINE.exec(line);
  if (!match) return undefined;
  const [, timestamp, message] = match;
  const starting = NATIVE_STAGE_START.exec(message)?.[1];
  const completed = NATIVE_STAGE_COMPLETE.exec(message)?.[1];
  const stage = message === 'starting HTTP server...'
    ? EngineStartupStage.OpeningGatewayListener
    : starting ? startStages.get(starting)
      : completed ? completedStages.get(completed) : undefined;
  if (!stage || nativeStageOrder.indexOf(stage) <= currentIndex) return undefined;
  const observedAt = timestamp ? Date.parse(timestamp) : NaN;
  return { stage, observedAt: Number.isFinite(observedAt) ? Math.min(observedAt, Date.now()) : undefined };
}
