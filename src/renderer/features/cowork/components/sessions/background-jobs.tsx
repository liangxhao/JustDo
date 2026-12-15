import { useState } from 'react';
import { BoltIcon } from '@heroicons/react/24/outline';

import type { JobAction, JobOutput, JobSummary } from '@shared/cowork/background';
import { useLanguage } from '@/services/i18n';
import './background-jobs.css';

const copy = {
  zh: { title: '后台任务', output: '查看输出', more: '读取后续输出', stop: '停止任务', failed: '操作失败',
    truncated: '部分早期输出已超出保留范围', running: '运行中', stopping: '正在停止', completed: '已完成', killed: '已停止', failedStatus: '失败',
    exitCode: (code: number) => '退出代码 ' + code },
  en: { title: 'Background jobs', output: 'Show output', more: 'Read more output', stop: 'Stop job', failed: 'The operation failed',
    truncated: 'Some earlier output is no longer available', running: 'Running', stopping: 'Stopping', completed: 'Completed',
    killed: 'Stopped', failedStatus: 'Failed', exitCode: (code: number) => 'Exit code ' + code },
};

export function BackgroundJobs({ sessionId, jobs }: { sessionId: string; jobs: JobSummary[] }) {
  const t = copy[useLanguage()];
  const [open, setOpen] = useState(false);
  const [output, setOutput] = useState<{ id: string; data: JobOutput }>();
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  const running = jobs.filter(job => job.status === 'running' || job.status === 'stopping').length;

  async function act(job: JobSummary, type: JobAction['type']) {
    setPending(true);
    setError(false);
    try {
      const owner = { sessionId: job.sessionId, id: job.id };
      const previous = output?.id === job.id ? output.data : undefined;
      const next = await window.harness.background(sessionId, type === 'stop' ? { ...owner, type } :
        { ...owner, type, offset: previous?.offset ?? 0 });
      if (next) setOutput({ id: job.id, data: { ...next, lossy: next.lossy || !!previous?.lossy,
        text: ((previous?.text ?? '') + next.text).slice(-65536) } });
    } catch { setError(true); }
    finally { setPending(false); }
  }

  return <div className="background-jobs">
    <button type="button" className="icon-button" title={t.title} aria-label={t.title} aria-expanded={open}
      onClick={() => setOpen(!open)}><BoltIcon />{running > 0 && <span>{running}</span>}</button>
    {open && <section aria-label={t.title} className="background-jobs-popover">
      <h3>{t.title}</h3>
      <ul>{jobs.map(job => <li key={job.sessionId + ':' + job.id}>
        <div><strong>{job.label ?? job.kind}</strong> <small>{job.status === 'failed' ? t.failedStatus : t[job.status]}</small></div>
        {job.exitCode !== undefined && <small>{t.exitCode(job.exitCode)}</small>}
        <button type="button" disabled={pending} onClick={() => void act(job, 'read')}>{output?.id === job.id ? t.more : t.output}</button>
        {job.status === 'running' && <button type="button" disabled={pending} onClick={() => void act(job, 'stop')}>{t.stop}</button>}
        {output?.id === job.id && <div>{output.data.lossy && <small>{t.truncated}</small>}<pre>{output.data.text}</pre></div>}
      </li>)}</ul>
      {error && <p role="alert">{t.failed}</p>}
    </section>}
  </div>;
}
