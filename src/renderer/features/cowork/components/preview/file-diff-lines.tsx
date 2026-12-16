import type { StructuredPatchHunk } from 'diff';
import { useLanguage } from '@/services/i18n';

export function DiffLines({ hunk, split, fragment = false }: { hunk: StructuredPatchHunk; split: boolean; fragment?: boolean }) {
  const zh = useLanguage() === 'zh';
  let left = hunk.oldStart;
  let right = hunk.newStart;
  const lines = hunk.lines.flatMap((line, index) => {
    const sign = line[0];
    if (sign === '\\') return [];
    return [{
      old: sign === '+' ? undefined : left++,
      next: sign === '-' ? undefined : right++,
      sign, text: line.slice(1), noEnd: hunk.lines[index + 1]?.startsWith('\\'),
    }];
  });
  const cell = (line: typeof lines[number], side?: 'old' | 'next') =>
    <div className="file-line" data-sign={line.sign}
      data-diff-original-line={fragment && line.old !== undefined ? line.old - hunk.oldStart + 1 : undefined}
      data-diff-modified-line={fragment && line.next !== undefined ? line.next - hunk.newStart + 1 : undefined}>
      {!fragment && side !== 'next' && <i>{line.old}</i>}{!fragment && side !== 'old' && <i>{line.next}</i>}
      <b>{line.sign}</b><code>{line.text}{!fragment && line.noEnd && <small>{zh ? '文件末尾无换行' : 'No newline at end of file'}</small>}</code>
    </div>;
  // Pair adjacent replacements. Keep the original sequence in unified mode.
  const rows = [];
  for (let i = 0; i < lines.length;) {
    if (!split || !['-', '+'].includes(lines[i].sign)) {
      const line = lines[i];
      rows.push(<div className="file-pair" key={i++}>
        {split ? <>{cell(line, 'old')}{cell(line, 'next')}</> : cell(line)}
      </div>);
      continue;
    }
    const start = i;
    while (lines[i]?.sign === '-') i++;
    const middle = i;
    while (lines[i]?.sign === '+') i++;
    for (let j = 0; j < Math.max(middle - start, i - middle); j++) {
      rows.push(<div className="file-pair" key={start + j}>
        {start + j < middle ? cell(lines[start + j], 'old') : <div />}
        {middle + j < i ? cell(lines[middle + j], 'next') : <div />}
      </div>);
    }
  }
  return <>
    {!fragment && <div className="file-hunk">@@ -{hunk.oldStart - Number(!hunk.oldLines)},{hunk.oldLines}
      {' +'}{hunk.newStart - Number(!hunk.newLines)},{hunk.newLines} @@</div>}
    {rows}
  </>;
}
