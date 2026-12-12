import path from 'node:path';

import { isAppExecutionSessionQuery } from '@app-plugin/sdk/execution-source';
import { permissionFingerprint } from '@runtime-services/sdk/filesystem';

import {
  DEFAULT_FLOW_AGENT,
  FLOW_LIMITS,
  FLOW_RPC,
  type FlowAction,
  viewFlow,
} from '../contracts/flow';
import { isSwarmWorkflowActive } from '../contracts/workflow';
import { interventionAvailability } from '../execution/intervention';
import { parentPolicy } from '../execution/policy';
import { swarmWorkflowSettings } from '../settings';
import type { WorkflowContext } from './context';
import { readWorkflowExecutionSession } from './execution-session';
import { managed, readEntry } from './native-context';
import type { StartAdmission } from './state';

export function registerWorkflowGateway(context: WorkflowContext): void {
  const { api, state, ensure, assertParent, assertParentIdentity, availableAgents, nativeSubagent } = context;
  api.registerGatewayMethod(
    FLOW_RPC.executionSession,
    async ({ params, respond, signal, hasCurrentClientAuthority }) => {
      try {
        if (!isAppExecutionSessionQuery(params)) throw new Error('Invalid execution identity.');
        const isCallerCurrent = () => !signal?.aborted && hasCurrentClientAuthority?.() !== false;
        const executionSession = await readWorkflowExecutionSession(context, params, isCallerCurrent);
        if (!isCallerCurrent()) throw new Error('Execution source caller changed.');
        respond(true, { executionSession });
      } catch {
        respond(false, undefined, {
          code: 'swarm_workflow_error',
          message: 'Execution source is unavailable.',
        });
      }
    },
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    FLOW_RPC.activity,
    ({ params, respond }) => {
      try {
        if (
          params.cursor !== undefined &&
          (typeof params.cursor !== 'string' || !params.cursor || params.cursor.length > 512)
        )
          throw new Error('Invalid activity cursor.');
        const store = ensure().store;
        const page = store.activity(params.cursor as string | undefined);
        respond(true, {
          ...page,
          parentKeys: page.parentKeys.filter(managed),
          snapshot: store.snapshotVersion,
        });
      } catch (error) {
        respond(false, undefined, { code: 'swarm_workflow_error', message: String(error) });
      }
    },
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    FLOW_RPC.summary,
    ({ params, respond }) => {
      try {
        if (
          !Array.isArray(params.parentKeys) ||
          !params.parentKeys.length ||
          params.parentKeys.length > 8 ||
          !params.parentKeys.every(managed)
        )
          throw new Error('Invalid parent identities.');
        respond(true, ensure().store.summary(params.parentKeys as string[]));
      } catch (error) {
        respond(false, undefined, { code: 'swarm_workflow_error', message: String(error) });
      }
    },
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    FLOW_RPC.start,
    async ({ params, respond, signal, hasCurrentClientAuthority }) => {
      try {
        const assertCaller = () => {
          signal?.throwIfAborted();
          if (hasCurrentClientAuthority?.() === false) throw new Error('Flow request caller changed.');
        };
        assertCaller();
        nativeSubagent();
        if (
          !managed(params.parentKey) ||
          typeof params.goal !== 'string' ||
          !params.goal.trim() ||
          params.goal.length > FLOW_LIMITS.goal ||
          (params.concurrency !== undefined &&
            (!Number.isSafeInteger(params.concurrency) ||
              Number(params.concurrency) < 1 ||
              Number(params.concurrency) > 16)) ||
          (params.assignmentRequest !== undefined &&
            (typeof params.assignmentRequest !== 'string' ||
              params.assignmentRequest.length > FLOW_LIMITS.goal)) ||
          typeof params.requestId !== 'string' ||
          !params.requestId ||
          params.requestId.length > 256 ||
          !['auto', 'research', 'review'].includes(String(params.mode))
        )
          throw new Error('Invalid flow request.');
        const parentKey = params.parentKey;
        const generation = state.generation;
        const readParent = async () => {
          const parent = await readEntry(parentKey);
          if (!parent || typeof parent.sessionId !== 'string' || typeof parent.sessionRoot !== 'string' ||
            !path.isAbsolute(parent.sessionRoot) ||
            !['read-only', 'workspace', 'guarded', 'full'].includes(String(parent.permissionMode)))
            throw new Error('Parent session is not ready for flow execution.');
          return {
            parentId: parent.sessionId,
            parentRevision: parent.lifecycleRevision,
            cwd: parent.sessionRoot,
            permissionMode: String(parent.permissionMode),
            policy: parentPolicy(parent),
          };
        };
        let admission: StartAdmission | undefined;
        if (params.admission !== undefined) {
          if (typeof params.admission !== 'string') throw new Error('Invalid native admission.');
          admission = state.startAdmissions.get(params.admission);
          state.startAdmissions.delete(params.admission);
          if (
            !admission ||
            admission.parentKey !== parentKey ||
            admission.requestId !== params.requestId ||
            admission.goal !== params.goal ||
            admission.mode !== params.mode ||
            admission.concurrency !== params.concurrency ||
            admission.generation !== state.generation ||
            admission.expiresAt <= Date.now()
          )
            throw new Error('Native flow admission expired or does not match the request.');
          admission.assertCurrent();
        }
        // Tool requests already carry the parent snapshot from admission.
        const parentSnapshot = admission ?? await readParent();
        if (generation !== state.generation)
          throw new Error('Swarm Workflow service changed before flow creation.');
        if (!admission) assertCaller();
        const current = ensure();
        const agents = await availableAgents();
        if (!agents.some(agent => agent.id === DEFAULT_FLOW_AGENT))
          throw new Error('The default main agent is unavailable.');
        assertCaller();
        const latestParent = await readParent();
        if (generation !== state.generation)
          throw new Error('Swarm Workflow service changed before flow creation.');
        if (admission && admission.expiresAt <= Date.now())
          throw new Error('Native flow admission expired before flow creation.');
        admission?.assertCurrent();
        if (
          admission?.filesystem &&
          permissionFingerprint(api.runtime.config.current(), admission.filesystem.agentIds) !==
            admission.filesystem.policy
        )
          throw new Error('Native filesystem permissions changed before flow creation.');
        if (
          latestParent.parentId !== parentSnapshot.parentId ||
          latestParent.parentRevision !== parentSnapshot.parentRevision ||
          latestParent.cwd !== parentSnapshot.cwd ||
          latestParent.permissionMode !== parentSnapshot.permissionMode ||
          latestParent.policy !== parentSnapshot.policy
        )
          throw new Error('Parent changed before flow creation.');
        assertCaller();
        const result = current.engine.create({
          requestId: params.requestId,
          parentKey,
          parentId: latestParent.parentId,
          agentId: parentKey.split(':')[1],
          agents,
          cwd: latestParent.cwd,
          permissionMode: latestParent.permissionMode,
          policy: latestParent.policy,
          goal: params.goal,
          assignmentRequest:
            typeof params.assignmentRequest === 'string' ? params.assignmentRequest : params.goal,
          mode: String(params.mode),
          ...(typeof params.concurrency === 'number' ? { concurrency: params.concurrency } : {}),
          settings: swarmWorkflowSettings(
            api.runtime.config.current().plugins?.entries?.['swarm-workflow']?.config,
          ),
          controlVersion: 0,
          ...(admission?.filesystem ? { filesystemAdmission: admission.filesystem } : {}),
        });
        respond(true, viewFlow(result));
      } catch (error) {
        respond(false, undefined, { code: 'swarm_workflow_error', message: String(error) });
      }
    },
    { scope: 'operator.admin' },
  );
  api.registerGatewayMethod(
    FLOW_RPC.list,
    ({ params, respond }) => {
      try {
        if (
          !Array.isArray(params.parentKeys) ||
          params.parentKeys.length > 8 ||
          !params.parentKeys.every(managed)
        )
          throw new Error('Invalid parent identities.');
        const flows = ensure().store.forParents(params.parentKeys as string[]);
        respond(true, {
          flows: flows.slice(0, 20).map(viewFlow),
          running: flows.some(isSwarmWorkflowActive),
        });
      } catch (error) {
        respond(false, undefined, { code: 'swarm_workflow_error', message: String(error) });
      }
    },
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    FLOW_RPC.detail,
    ({ params, respond }) => {
      try {
        if (
          !Array.isArray(params.parentKeys) ||
          !params.parentKeys.length ||
          params.parentKeys.length > 8 ||
          !params.parentKeys.every(managed) ||
          typeof params.id !== 'string' ||
          typeof params.nodeId !== 'string'
        )
          throw new Error('Invalid flow detail request.');
        const flow = ensure().store.get(params.id, params.nodeId);
        if (!flow || !(params.parentKeys as string[]).includes(flow.parentKey))
          throw new Error('Flow does not belong to this conversation.');
        const node = flow.nodes.find(item => item.id === params.nodeId);
        if (!node || (node.kind === 'batch' && params.sourceId === undefined))
          throw new Error('Select a batch item to inspect its execution.');
        if (
          params.sourceId !== undefined &&
          (typeof params.sourceId !== 'string' || !node.deps.includes(params.sourceId))
        )
          throw new Error('Flow dependency was not found.');
        respond(true, {
          flowId: flow.id,
          nodeId: node.id,
          sessionKey: node.kind === 'batch' ? '' : node.sessionKey,
          status: node.status,
          error: node.error,
          workingDirectory: node.batchItem?.workspace ?? flow.cwd,
          revision: flow.revision,
          interventions: node.interventions ?? [],
          ...interventionAvailability(flow, node),
          // Launch envelopes are workflow state, not a second native transcript.
          dispatch: node.dispatch,
          submission:
            node.runId || node.endedAt
              ? 'submitted'
              : node.intendedRunId
                ? 'uncertain'
                : 'not_sent',
        });
      } catch (error) {
        respond(false, undefined, { code: 'swarm_workflow_error', message: String(error) });
      }
    },
    { scope: 'operator.read' },
  );
  api.registerGatewayMethod(
    FLOW_RPC.intervene,
    ({ params, respond }) => {
      try {
        if (
          !Array.isArray(params.parentKeys) ||
          !params.parentKeys.length ||
          params.parentKeys.length > 8 ||
          !params.parentKeys.every(managed) ||
          typeof params.id !== 'string' ||
          typeof params.nodeId !== 'string' ||
          !Number.isSafeInteger(params.revision)
        )
          throw new Error('Invalid intervention request.');
        const { store, engine } = ensure();
        const flow = store.get(params.id);
        if (!flow || !(params.parentKeys as string[]).includes(flow.parentKey))
          throw new Error('Flow does not belong to this conversation.');
        assertParent(flow);
        respond(
          true,
          viewFlow(
            engine.intervene(
              params.id,
              params.nodeId,
              params.revision as number,
              params.intervention,
            ),
          ),
        );
      } catch (error) {
        respond(false, undefined, { code: 'swarm_workflow_error', message: String(error) });
      }
    },
    { scope: 'operator.admin' },
  );
  api.registerGatewayMethod(
    FLOW_RPC.control,
    ({ params, respond }) => {
      try {
        if (
          !Array.isArray(params.parentKeys) ||
          params.parentKeys.length > 8 ||
          !params.parentKeys.every(managed) ||
          typeof params.id !== 'string' ||
          !Number.isSafeInteger(params.revision) ||
          typeof params.action !== 'string' ||
          !['pause', 'resume', 'stop', 'retry'].includes(params.action)
        )
          throw new Error('Invalid flow control.');
        const { store: currentStore, engine: currentEngine } = ensure();
        const flow = currentStore.get(params.id);
        if (!flow || !(params.parentKeys as string[]).includes(flow.parentKey))
          throw new Error('Flow does not belong to this conversation.');
        if (['pause', 'stop'].includes(String(params.action))) assertParentIdentity(flow);
        else assertParent(flow);
        respond(
          true,
          viewFlow(
            currentEngine.control(
              params.id,
              params.revision as number,
              params.action as FlowAction,
            ),
          ),
        );
      } catch (error) {
        respond(false, undefined, { code: 'swarm_workflow_error', message: String(error) });
      }
    },
    { scope: 'operator.admin' },
  );
}
