import { ChevronRightIcon } from '@heroicons/react/24/outline';
import { Fragment, useLayoutEffect, useRef, useState } from 'react';

export function workspaceName(workspace: string) {
  return workspace.split(/[\\/]+/).filter(Boolean).at(-1) ?? workspace;
}

const separatorWidth = 20;
const expandWidth = 24;

function fitPath(widths: number[], available: number) {
  const last = widths.length - 1;
  const total = widths.reduce((sum, width) => sum + width, last * separatorWidth);
  if (total <= available) return { tail: 1, truncate: false };
  for (let tail = 2; tail <= last; tail++) {
    const remaining = widths.slice(tail).reduce((sum, width) => sum + width, widths[0] + expandWidth);
    if (remaining + (widths.length - tail + 1) * separatorWidth <= available) return { tail, truncate: false };
  }
  return { tail: Math.max(1, last), truncate: true };
}

function FileName({ name, truncate }: { name: string; truncate: boolean }) {
  if (!truncate) return <strong>{name}</strong>;
  const cut = name.lastIndexOf('.');
  const extension = cut > 0 ? name.slice(cut) : '';
  const stem = [...(cut > 0 ? name.slice(0, cut) : name)];
  return <strong className="file-breadcrumb-name" title={name}>
    <span>{stem.slice(0, -4).join('')}</span><span>{stem.slice(-4).join('')}</span><span>{extension}</span>
  </strong>;
}

function Separator() {
  return <span className="file-breadcrumb-separator" aria-hidden="true"><ChevronRightIcon /></span>;
}

export function FileBreadcrumb({ workspace, path, expandLabel, reveal }: {
  workspace: string; path: string; expandLabel: string; reveal(path: string): void;
}) {
  const parts = [workspaceName(workspace), ...path.split('/')];
  const last = parts.length - 1;
  const fullPath = workspace.replace(/[\\/]+$/, '') + (workspace.includes('\\') ? '\\' + path.replace(/\//g, '\\') : '/' + path);
  const bar = useRef<HTMLElement>(null);
  const measurement = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [layout, setLayout] = useState({ tail: 1, truncate: false });
  useLayoutEffect(() => {
    const node = bar.current;
    const labels = measurement.current;
    if (!node || !labels) return;
    function measure() {
      if (!node || !labels || !node.clientWidth) return;
      const available = node.clientWidth - 24;
      const next = fitPath(Array.from(labels.children, child => child.getBoundingClientRect().width), available);
      setLayout(current => current.tail === next.tail && current.truncate === next.truncate ? current : next);
    }
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(labels);
    return () => observer.disconnect();
  }, [workspace, path]);

  function showFullPath() {
    const bounds = trigger.current?.getBoundingClientRect();
    const details = dialog.current;
    if (!bounds || !details) return;
    const width = Math.min(window.innerWidth - 16, 440);
    details.style.left = Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8)) + 'px';
    details.style.width = width + 'px';
    details.showModal();
    details.style.top = Math.max(8, Math.min(bounds.bottom + 6, window.innerHeight - details.offsetHeight - 8)) + 'px';
  }

  function openFolder(index: number) {
    dialog.current?.close();
    reveal(parts.slice(1, index + 1).join('/'));
  }

  return <nav ref={bar} className="file-breadcrumbs" title={fullPath} aria-label={fullPath}>
    <div ref={measurement} className="file-breadcrumb-measure" aria-hidden="true">
      {parts.map((part, index) => index === last ? <strong key={index}>{part}</strong> : <span key={index}>{part}</span>)}
    </div>
    <button type="button" className="file-breadcrumb-root" data-truncate={layout.truncate}
      onClick={() => openFolder(0)}>{parts[0]}</button>
    <Separator />
    {layout.tail > 1 && <>
      <button ref={trigger} type="button" className="file-breadcrumb-expand" aria-label={expandLabel} title={expandLabel}
        aria-haspopup="dialog" onClick={showFullPath}>…</button><Separator />
      <dialog ref={dialog} className="file-breadcrumb-dialog" aria-label={expandLabel} onClick={event => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
          event.currentTarget.close();
        }
      }}>
        <div>{fullPath}</div>
        <ol>{parts.map((part, index) => <li key={index} style={{ paddingLeft: Math.min(index, 6) * 8 }}>
          {index > 0 && <ChevronRightIcon aria-hidden="true" />}
          {index === last ? <strong>{part}</strong> : <button onClick={() => openFolder(index)}>{part}</button>}
        </li>)}</ol>
      </dialog>
    </>}
    {parts.slice(layout.tail).map((part, offset) => {
      const index = layout.tail + offset;
      return <Fragment key={index}>{offset > 0 && <Separator />}
        {index === last ? <FileName name={part} truncate={layout.truncate} /> :
          <button type="button" title={part} onClick={() => openFolder(index)}>{part}</button>}
      </Fragment>;
    })}
  </nav>;
}
