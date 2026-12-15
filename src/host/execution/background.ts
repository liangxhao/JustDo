import type { Context } from '@deepseek-ai/cordis';
import { JobId, type JobView } from '@deepseek-ai/dsh-jobs';
import LocalJobs from '@deepseek-ai/dsh-jobs-local';
import { SessionId } from '@deepseek-ai/dsh-session';
import * as JobTools from '@deepseek-ai/dsh-tool-jobs';

import type { JobAction, JobOutput, JobSummary } from '../../shared/cowork/background.js';

export async function installBackgroundJobs(ctx: Context) {
  await ctx.plugin(LocalJobs, { maxConcurrentJobsPerOwner: 4 });
  await ctx.plugin(JobTools);
}

export function backgroundJobs(ctx: Context, sessions: readonly string[]): JobSummary[] {
  if (!ctx.get('jobs')) return [];
  return sessions.flatMap(sessionId => ctx.jobs.list(SessionId(sessionId)).filter(job => job.owner === sessionId)
    .map(job => projectJob(sessionId, job)));
}

export function projectJob(sessionId: string, job: JobView): JobSummary {
  return { sessionId, id: job.id, kind: job.kind, label: job.label, status: job.status, exitCode: job.exitCode };
}

export function jobAction(ctx: Context, action: JobAction): JobOutput | undefined {
  if (!ctx.get('jobs')) throw new Error('Jobs are unavailable');
  const owner = SessionId(action.sessionId);
  const id = JobId(action.id);
  if (ctx.jobs.get(id, owner).owner !== owner) throw new Error('Job does not belong to this conversation');
  if (action.type === 'stop') {
    ctx.jobs.kill(id, owner, 'Stopped by user');
    return;
  }
  const result = ctx.jobs.readAt(id, action.offset, owner);
  return { text: result.chunks.map(chunk => chunk.text).join(''), offset: result.next, lossy: result.lossy };
}
