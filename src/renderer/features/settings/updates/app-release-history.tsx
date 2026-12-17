import { ArrowPathIcon, ChevronDownIcon, XMarkIcon } from '@heroicons/react/24/outline';
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import { useEffect, useMemo, useRef, useState } from 'react';

import type { AppReleaseHistory } from '@shared/app/appUpdate.js';
import { useLanguage } from '@/services/i18n';

const labels = {
  zh: {
    view: '查看版本历史', title: '版本历史', close: '关闭', loading: '正在读取版本历史…',
    failed: '无法读取版本历史。', retry: '重试', emptyNotes: '此版本没有发布说明。',
  },
  en: {
    view: 'View release history', title: 'Release history', close: 'Close', loading: 'Loading release history…',
    failed: 'Could not load release history.', retry: 'Retry', emptyNotes: 'This version has no release notes.',
  },
};

const releaseMarkdown = new MarkdownIt({ html: false, linkify: false }).disable(['image', 'autolink']);
const releaseTags = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'ul', 'ol', 'li', 'strong', 'em', 's',
  'blockquote', 'pre', 'code', 'hr', 'br', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
];

function ReleaseNotes({ text }: { text: string }) {
  const html = useMemo(() => DOMPurify.sanitize(releaseMarkdown.render(text), {
    ALLOWED_TAGS: releaseTags, ALLOWED_ATTR: ['start'], ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
  }), [text]);
  return <div className="app-release-history-notes" dangerouslySetInnerHTML={{ __html: html }} />;
}

function ReleaseEntry({ release, initiallyOpen, format, emptyNotes }: {
  release: AppReleaseHistory['releases'][number]; initiallyOpen: boolean;
  format: Intl.DateTimeFormat; emptyNotes: string;
}) {
  const [expanded, setExpanded] = useState(initiallyOpen);
  return <details className="app-release-history-entry" open={expanded}
    onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>
      <strong>v{release.version}</strong>
      <time dateTime={release.releaseDate}>{format.format(new Date(release.releaseDate))}</time>
      <ChevronDownIcon aria-hidden="true" />
    </summary>
    {expanded && (release.releaseNotes
      ? <ReleaseNotes text={release.releaseNotes} />
      : <p className="app-release-history-notes">{emptyNotes}</p>)}
  </details>;
}

function ReleaseHistoryDialog({ onClose }: { onClose(): void }) {
  const language = useLanguage();
  const t = labels[language];
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const [history, setHistory] = useState<AppReleaseHistory | null>();
  const [attempt, setAttempt] = useState(0);
  const format = useMemo(() => new Intl.DateTimeFormat(language === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
  }), [language]);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    closeButton.current?.focus();
    return () => node.close();
  }, []);

  useEffect(() => {
    let active = true;
    void window.harness.appUpdate.releaseHistory().then(result => {
      if (active) setHistory(result);
    }).catch(() => {
      if (active) setHistory(null);
    });
    return () => { active = false; };
  }, [attempt]);

  function close() {
    dialog.current?.close();
    onClose();
  }

  return <dialog ref={dialog} id="app-release-history" aria-labelledby="app-release-history-title"
    onKeyDown={event => {
      if (event.key !== 'Escape') return;
      // The nested modal owns Escape before Chromium can cancel the parent dialog.
      event.preventDefault();
      close();
    }}
    onCancel={event => { event.preventDefault(); close(); }}>
    <header className="app-release-history-heading">
      <h2 id="app-release-history-title">{t.title}</h2>
      <button type="button" id="close-app-release-history" ref={closeButton}
        aria-label={t.close} title={t.close} onClick={close}>
        <XMarkIcon aria-hidden="true" />
      </button>
    </header>
    <div className="app-release-history-scroll" aria-busy={history === undefined}>
      {history === undefined && <p className="app-release-history-message" role="status">
        <ArrowPathIcon data-spinning="true" aria-hidden="true" />{t.loading}
      </p>}
      {history === null && <div className="app-release-history-message">
        <p role="alert">{t.failed}</p>
        <button type="button" id="retry-app-release-history" className="primary-action"
          onClick={() => {
            closeButton.current?.focus({ preventScroll: true });
            setHistory(undefined);
            setAttempt(value => value + 1);
          }}>{t.retry}</button>
      </div>}
      {history?.releases.map(release => <ReleaseEntry key={release.version} release={release}
        initiallyOpen={release.version === history.latestVersion} format={format} emptyNotes={t.emptyNotes} />)}
    </div>
  </dialog>;
}

export function ReleaseHistoryControl() {
  const t = labels[useLanguage()];
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" id="app-update-release-history" ref={trigger} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {t.view}<ChevronDownIcon aria-hidden="true" />
    </button>
    {open && <ReleaseHistoryDialog onClose={() => {
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    }} />}
  </>;
}
