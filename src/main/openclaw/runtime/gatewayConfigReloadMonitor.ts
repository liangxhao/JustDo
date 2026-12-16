import { stripVTControlCharacters } from 'node:util';

type GatewayConfigReloadOutcome = 'applied' | 'failed' | 'unconfirmed';

type ReloadRecord = {
  generation: number;
  changedPaths: string[] | null;
  outcome: GatewayConfigReloadOutcome | null;
  restartAccepted: boolean;
  sourceAccepted?: true;
};

export type GatewayConfigReloadKind = 'dynamic' | 'hot' | 'restart';

type ReloadRule = {
  prefix: string;
  kind: GatewayConfigReloadKind;
};

// Hints for correlating native completion logs, never proof of application.
// OpenClaw 9.8 owns the actual transaction and plugin-specific reload policies.
// More-specific rules must precede their parents.
const RELOAD_RULES: ReloadRule[] = [
  { prefix: 'gateway.remote', kind: 'dynamic' },
  { prefix: 'gateway.reload', kind: 'dynamic' },
  { prefix: 'hooks.gmail', kind: 'hot' },
  { prefix: 'hooks', kind: 'hot' },
  { prefix: 'agents.defaults.heartbeat', kind: 'hot' },
  { prefix: 'agents.defaults.sessionStore', kind: 'hot' },
  { prefix: 'agents.defaults.models', kind: 'hot' },
  { prefix: 'agents.defaults.modelPolicy', kind: 'hot' },
  { prefix: 'agents.defaults.model', kind: 'hot' },
  { prefix: 'agents.defaults', kind: 'hot' },
  { prefix: 'models', kind: 'hot' },
  { prefix: 'agents.entries', kind: 'hot' },
  { prefix: 'agents.ownership', kind: 'hot' },
  { prefix: 'agent.heartbeat', kind: 'hot' },
  { prefix: 'cron', kind: 'hot' },
  { prefix: 'mcp.apps', kind: 'restart' },
  { prefix: 'mcp', kind: 'hot' },
  { prefix: 'secrets.egressProxy', kind: 'restart' },
  { prefix: 'plugins.load', kind: 'hot' },
  { prefix: 'plugins.installs', kind: 'hot' },
  { prefix: 'talk.provider', kind: 'hot' },
  { prefix: 'talk.realtime.provider', kind: 'hot' },
  { prefix: 'acp', kind: 'hot' },
  { prefix: 'gateway.publicOrigin', kind: 'hot' },
  { prefix: 'gateway.uploads', kind: 'hot' },
  { prefix: 'gateway.roles', kind: 'hot' },
  { prefix: 'transcripts', kind: 'hot' },
  { prefix: 'approvals', kind: 'hot' },
  { prefix: 'meta', kind: 'dynamic' },
  { prefix: 'identity', kind: 'dynamic' },
  { prefix: 'wizard', kind: 'dynamic' },
  { prefix: 'logging', kind: 'dynamic' },
  { prefix: 'agents', kind: 'dynamic' },
  { prefix: 'tools', kind: 'hot' },
  { prefix: 'bindings', kind: 'dynamic' },
  { prefix: 'audio', kind: 'dynamic' },
  { prefix: 'agent', kind: 'dynamic' },
  { prefix: 'routing', kind: 'dynamic' },
  { prefix: 'messages', kind: 'dynamic' },
  { prefix: 'session', kind: 'dynamic' },
  { prefix: 'talk', kind: 'dynamic' },
  { prefix: 'skills', kind: 'dynamic' },
  { prefix: 'secrets', kind: 'dynamic' },
  { prefix: 'plugins', kind: 'hot' },
  { prefix: 'tui', kind: 'dynamic' },
  { prefix: 'ui', kind: 'dynamic' },
  { prefix: 'gateway', kind: 'restart' },
  { prefix: 'discovery', kind: 'restart' },
];

export const GATEWAY_RESTART_COMPLETION_TIMEOUT_MS = 10 * 60_000;
const CONSOLE_TIMESTAMP_PREFIX = String.raw`^(?:(?:\d{4}-\d\d-\d\dT)?\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)? )?`;
const GATEWAY_READY_LINE_PATTERN = new RegExp(CONSOLE_TIMESTAMP_PREFIX + String.raw`\[gateway\] ready\s*$`);
const GATEWAY_RESTART_LINE_PATTERN = new RegExp(CONSOLE_TIMESTAMP_PREFIX + String.raw`\[gateway\] (?:received SIGUSR[12]; restarting|restart mode: in-process restart(?: \([^()\r\n]*\))?)\s*$`);
const CONFIG_SOURCE_ACCEPTED_PATTERN = /^config source revision \d+ accepted \((file|write)\)\s*$/;
const RELOAD_CONSOLE_PREFIX_PATTERN = new RegExp(CONSOLE_TIMESTAMP_PREFIX + String.raw`\[reload\] `);
const RESTART_ACCEPTED_PREFIX = 'config change requires gateway restart (';
const RESTART_REJECTED_PATTERN = /^gateway restart (?:preparation|recovery emission) failed; reapply the config or restart the Gateway manually\s*$/;
const RELOAD_REJECTED_PATTERN = /^(?:config reload failed:|config reload skipped by writer intent \(|config (?:hot-reload|reload) disabled(?:[ (]|$)|config reload requires gateway restart; hot mode ignoring)/;

const readReloadConsoleMessage = (line: string): string => {
  if (!line.includes('[reload]')) return '';
  const visible = stripVTControlCharacters(line);
  const head = RELOAD_CONSOLE_PREFIX_PATTERN.exec(visible)?.[0];
  return head ? visible.slice(head.length) : '';
};

const matchesPrefix = (configPath: string, prefix: string): boolean =>
  configPath === prefix || configPath.startsWith(`${prefix}.`);

export const classifyGatewayConfigReloadPath = (
  configPath: string,
): GatewayConfigReloadKind => {
  if (/^plugins\.installs\..+\.(installedAt|resolvedAt)$/.test(configPath)) {
    return 'dynamic';
  }
  return (
    RELOAD_RULES.find(rule => matchesPrefix(configPath, rule.prefix))?.kind ?? 'restart'
  );
};

export const parseGatewayConfigReloadPaths = (line: string): string[] | null => {
  const match = line.match(/config change detected; evaluating reload \((.+)\)/);
  if (!match?.[1]) {
    return null;
  }
  return match[1]
    .split(',')
    .map(value => value.trim())
    .filter(Boolean);
};

const parseCompletionPaths = (line: string): string[] => {
  const match = line.match(/\(([^()]*)\)\s*$/);
  return match?.[1]
    ? match[1].replace(/^dynamic reads:\s*/, '')
        .split(',')
        .map(value => value.trim())
        .filter(Boolean)
    : [];
};

export class GatewayConfigReloadMonitor {
  private generation = 0;
  private gatewayLifecycleGeneration = 0;
  private configGenerationAtReady = 0;
  private lastGatewayReadyGeneration = 0;
  private lastGatewayExitGeneration = 0;
  private gatewayRestartPending = false;
  private gatewayReadyConfirmedByProbe = false;
  private lastOversizedDetection = 0;
  private observedOverflowSettlement = 0;
  private unattributedRestart = false;
  private readonly records: ReloadRecord[] = [];
  private readonly listeners = new Set<() => void>();

  getGeneration(): number {
    return this.generation;
  }

  getSettledGeneration(): number | undefined {
    if (this.gatewayRestartPending || this.hasUnattributedRestart() ||
        this.records.some(record => this.isPendingRecord(record))) return undefined;
    return this.generation;
  }

  getGatewayLifecycleGeneration(): number {
    return this.gatewayLifecycleGeneration;
  }

  isGatewayRestartPending(): boolean {
    return this.gatewayRestartPending;
  }

  hasUnattributedRestart(): boolean {
    return this.unattributedRestart;
  }

  observeGatewayExit(): void {
    this.gatewayRestartPending = false;
    this.gatewayReadyConfirmedByProbe = false;
    this.finishUnattributedRestart();
    this.lastGatewayExitGeneration = ++this.gatewayLifecycleGeneration;
    this.notify();
  }

  confirmGatewayReadyFromProbe(generationBeforeStart: number): boolean {
    if (this.gatewayRestartPending || this.hasUnattributedRestart() ||
        this.lastGatewayExitGeneration > generationBeforeStart)
      return false;
    if (this.lastGatewayReadyGeneration <= generationBeforeStart) {
      this.gatewayReadyConfirmedByProbe = true;
      this.recordGatewayReady();
    }
    return true;
  }

  private recordGatewayReady(): void {
    if (!this.finishUnattributedRestart()) {
      for (const record of this.records) {
        if (record.restartAccepted && this.isPendingRecord(record)) record.outcome = 'applied';
      }
    }
    this.gatewayRestartPending = false;
    this.configGenerationAtReady = this.generation;
    this.lastGatewayReadyGeneration = ++this.gatewayLifecycleGeneration;
    this.notify();
  }

  private recordConfigChange(changedPaths: string[] | null): void {
    const generation = ++this.generation;
    if (changedPaths === null) this.lastOversizedDetection = generation;
    this.records.push({
      generation,
      changedPaths,
      // Detection alone can still be followed by a rejected or disabled reload.
      outcome: null,
      restartAccepted: false,
    });
    this.notify();
  }

  private recordRestartAccepted(completionPaths: string[] | null): void {
    const record = this.findPendingRecord(completionPaths, 'restart');
    // Native owns both immediate and workload-deferred restarts. Its next
    // ready marker settles a matched record. Keep separate custody when the
    // notice cannot be matched, without making another record look applied.
    if (record) record.restartAccepted = true;
    else this.unattributedRestart = true;
    this.notify();
  }

  private finishUnattributedRestart(): boolean {
    if (!this.unattributedRestart) return false;
    this.unattributedRestart = false;
    for (const record of this.records) {
      if (record.restartAccepted && this.isPendingRecord(record)) record.outcome = 'unconfirmed';
    }
    return true;
  }

  private retireOversizedDetection(): boolean {
    if (this.unattributedRestart ||
        this.lastOversizedDetection <= Math.max(this.configGenerationAtReady, this.observedOverflowSettlement)) {
      return false;
    }
    // Native settlement ends ambiguous path matching. It is not proof that
    // any particular Main config write took effect.
    this.observedOverflowSettlement = this.generation;
    return true;
  }

  observeOversizedLine(prefix: string): void {
    const message = readReloadConsoleMessage(prefix);
    if (message.startsWith('config change detected; evaluating reload (')) {
      this.recordConfigChange(null);
    } else if (message.startsWith(RESTART_ACCEPTED_PREFIX)) {
      this.recordRestartAccepted(null);
    } else if (RELOAD_REJECTED_PATTERN.test(message) && this.retireOversizedDetection()) {
      this.notify();
    }
  }

  observeLine(line: string): void {
    const reloadMessage = readReloadConsoleMessage(line);
    if (this.unattributedRestart && RESTART_REJECTED_PATTERN.test(reloadMessage)) {
      this.finishUnattributedRestart();
      this.retireOversizedDetection();
      this.notify();
      return;
    }
    if (RELOAD_REJECTED_PATTERN.test(reloadMessage) && this.retireOversizedDetection()) {
      this.notify();
      return;
    }
    const changedPaths = parseGatewayConfigReloadPaths(line);
    if (changedPaths) {
      this.recordConfigChange(changedPaths);
      return;
    }

    if (line.includes('config reload requires gateway restart; hot mode ignoring')) {
      this.completePending('failed', parseCompletionPaths(line), 'restart');
      return;
    }

    if (reloadMessage.startsWith(RESTART_ACCEPTED_PREFIX)) {
      this.recordRestartAccepted(parseCompletionPaths(reloadMessage));
      return;
    }

    if (GATEWAY_RESTART_LINE_PATTERN.test(line)) {
      this.gatewayRestartPending = true;
      this.gatewayReadyConfirmedByProbe = false;
      this.notify();
      return;
    }

    if (GATEWAY_READY_LINE_PATTERN.test(line)) {
      if (!this.gatewayReadyConfirmedByProbe) this.recordGatewayReady();
      return;
    }

    if (
      line.includes('config hot reload applied') ||
      line.includes('config change applied (dynamic reads:')
    ) {
      this.completePending('applied', parseCompletionPaths(line), 'hot');
      return;
    }

    const source = CONFIG_SOURCE_ACCEPTED_PATTERN.exec(reloadMessage)?.[1];
    if (source) {
      const record = this.records.at(-1);
      if (record && record.generation > this.configGenerationAtReady &&
        record.outcome !== 'failed' && !record.restartAccepted && !this.gatewayRestartPending) {
        // Native snapshot-only updates can omit the hot reload completion line.
        // Source acceptance also covers unapplied writes, so request verification.
        if (source === 'file') record.sourceAccepted = true;
        if (this.retireOversizedDetection() || source === 'file') this.notify();
      }
      return;
    }

    if (
      line.includes('config reload failed') ||
      line.includes('config reload skipped by writer intent') ||
      line.includes('config hot-reload disabled') ||
      line.includes('config reload disabled') ||
      line.includes('no SIGUSR1 listener found; restart skipped') ||
      line.includes('gateway startup failed:')
    ) {
      this.completePending('failed');
    }
  }

  waitForReloadAfter(
    generation: number,
    timeoutMs = 30_000,
    verifySourceAcceptance?: () => Promise<boolean>,
    requireVerifiedSource = false,
  ): Promise<boolean> {
    // A hot-completion line can precede native acceptance of the persisted source.
    const getCurrentRecord = (): ReloadRecord | undefined => {
      if (!requireVerifiedSource) return this.records.find(candidate => candidate.generation > generation);
      const latest = this.records.at(-1);
      return latest && latest.generation > generation ? latest : undefined;
    };
    const resolveCurrent = (): boolean | null => {
      const outcome = getCurrentRecord()?.outcome;
      return outcome ? outcome === 'applied' : null;
    };

    const current = resolveCurrent();
    if (current === false || (current === true && !requireVerifiedSource)) {
      return Promise.resolve(current);
    }

    return new Promise(resolve => {
      const initialLifecycle = this.gatewayLifecycleGeneration;
      let settled = false;
      let usingCompletionTimeout = false;
      let usingRestartTimeout = false;
      let observedUnattributedRestart = false;
      let verifyingSourceGeneration: number | undefined;
      let timer: ReturnType<typeof setTimeout>;
      const finish = (result: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.listeners.delete(onChange);
        resolve(result);
      };
      const armTimer = (delayMs: number) => {
        clearTimeout(timer);
        timer = setTimeout(() => finish(false), delayMs);
        timer.unref?.();
      };
      const onChange = () => {
        const record = getCurrentRecord();
        const unattributedRestart = this.hasUnattributedRestart();
        if (observedUnattributedRestart && !unattributedRestart) {
          finish(false);
          return;
        }
        observedUnattributedRestart ||= unattributedRestart;
        if (requireVerifiedSource && (initialLifecycle !== this.gatewayLifecycleGeneration ||
            record?.restartAccepted || unattributedRestart || this.gatewayRestartPending)) {
          finish(false);
          return;
        }
        const result = resolveCurrent();
        if (result === false || (result === true && !requireVerifiedSource)) {
          finish(result);
          return;
        }
        if (!usingRestartTimeout && (record?.restartAccepted || unattributedRestart)) {
          usingRestartTimeout = true;
          armTimer(GATEWAY_RESTART_COMPLETION_TIMEOUT_MS);
        } else if (!usingRestartTimeout && !usingCompletionTimeout && getCurrentRecord()) {
          // Detecting the change can take most of the initial budget (for
          // example, while resolving credentials on Windows). Give the reload
          // its own bounded completion window before requesting a restart.
          usingCompletionTimeout = true;
          armTimer(timeoutMs);
        }
        if (!unattributedRestart && verifySourceAcceptance && record?.sourceAccepted && verifyingSourceGeneration !== record.generation &&
          record.generation === this.generation && !record.restartAccepted && !this.gatewayRestartPending) {
          verifyingSourceGeneration = record.generation;
          const lifecycle = this.gatewayLifecycleGeneration;
          void verifySourceAcceptance().catch(() => false).then(applied => {
            if (settled || record.outcome === 'failed' || record.restartAccepted ||
              this.hasUnattributedRestart() ||
              this.gatewayRestartPending || record.generation !== this.generation ||
              lifecycle !== this.gatewayLifecycleGeneration) return;
            if (requireVerifiedSource) finish(applied);
            if (applied && record.outcome === null) {
              record.outcome = 'applied';
              this.notify();
            }
          });
        }
      };
      armTimer(timeoutMs);
      this.listeners.add(onChange);
      onChange();
    });
  }

  waitForGatewayReadyAfter(
    generation: number,
    timeoutMs = 30_000,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    const resolveCurrent = (): boolean | null => {
      const latestGeneration = Math.max(
        this.lastGatewayReadyGeneration,
        this.lastGatewayExitGeneration,
      );
      if (latestGeneration <= generation) return null;
      if (this.lastGatewayReadyGeneration === latestGeneration) return true;
      if (this.lastGatewayExitGeneration === latestGeneration) return false;
      return null;
    };

    const current = resolveCurrent();
    if (current !== null) {
      return Promise.resolve(current);
    }

    return new Promise(resolve => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout>;
      const finish = (result: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.listeners.delete(onChange);
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      };
      const onAbort = () => finish(false);
      const onChange = () => {
        const result = resolveCurrent();
        if (result !== null) finish(result);
      };
      timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref?.();
      this.listeners.add(onChange);
      signal?.addEventListener('abort', onAbort, { once: true });
      onChange();
    });
  }

  private isPendingRecord(record: ReloadRecord): boolean {
    return record.generation > this.configGenerationAtReady && record.outcome === null &&
      (record.restartAccepted || record.generation > this.observedOverflowSettlement);
  }

  private findPendingRecord(
    completionPaths: string[] | null = [],
    expectedKind?: Exclude<GatewayConfigReloadKind, 'dynamic'>,
  ): ReloadRecord | undefined {
    const pending = this.records.filter(candidate => this.isPendingRecord(candidate));
    // An unknown path can overlap any later completion. Only source acceptance
    // with a verified config read can settle these changes without attribution.
    if (completionPaths === null || pending.some(candidate => candidate.changedPaths === null)) {
      return undefined;
    }
    if (completionPaths.length > 0) {
      const exact = pending.find(candidate =>
        completionPaths.some(completionPath =>
          candidate.changedPaths?.some(
            changedPath =>
              changedPath === completionPath ||
              changedPath.startsWith(`${completionPath}.`) ||
              completionPath.startsWith(`${changedPath}.`),
          ),
        ),
      );
      if (exact) {
        return exact;
      }
    }
    if (expectedKind) {
      const sameKind = pending.find(candidate =>
        candidate.changedPaths?.some(
          configPath => classifyGatewayConfigReloadPath(configPath) === expectedKind,
        ),
      );
      if (sameKind) {
        return sameKind;
      }
    }
    return pending[0];
  }

  private completePending(
    outcome: GatewayConfigReloadOutcome,
    completionPaths: string[] = [],
    expectedKind?: Exclude<GatewayConfigReloadKind, 'dynamic'>,
  ): void {
    const record = this.findPendingRecord(completionPaths, expectedKind);
    if (!record) {
      return;
    }
    record.outcome = outcome;
    this.notify();
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}
