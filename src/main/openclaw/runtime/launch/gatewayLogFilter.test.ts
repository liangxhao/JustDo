import { describe, expect, it } from 'vitest';

import { GatewayLogLines, GatewayStdoutLogFilter } from './gatewayLogFilter';

const captureStdout = () => {
  const filter = new GatewayStdoutLogFilter();
  const lines: string[] = [];
  const emit = (line: string) => lines.push(line);
  return {
    push(chunk: Buffer | string) {
      filter.push(chunk, emit);
      return lines.splice(0).join('');
    },
    flush() {
      filter.flush(emit);
      return lines.splice(0).join('');
    },
  };
};

describe('GatewayLogLines', () => {
  it('omits oversized fragmented lines and resumes at the following newline', () => {
    const lines = new GatewayLogLines();
    const output: string[] = [];
    const emit = (line: string) => output.push(line);

    lines.push('x'.repeat(40_000), emit);
    lines.push('x'.repeat(40_000), emit);
    lines.push('untrusted continuation\r\nnext record\nfinal record', emit);
    lines.flush(emit);

    expect(output).toEqual([
      '[GatewayLog] Oversized output line omitted.\n', 'next record\n', 'final record',
    ]);
  });
});

describe('GatewayStdoutLogFilter', () => {
  it('keeps only the first and last thinking event for a run', () => {
    const filter = captureStdout();
    const first = '[ws] → event agent run=run-1 stream=thinking aseq=2\n';
    const middle = '[ws] → event agent run=run-1 stream=thinking aseq=3\n';
    const last = '[ws] → event agent run=run-1 stream=thinking aseq=28\n';
    const lifecycle = '[ws] → event agent run=run-1 stream=lifecycle phase=end\n';

    expect(filter.push(first)).toBe(first);
    expect(filter.push(middle + last)).toBe('');
    expect(filter.push(lifecycle)).toBe(last + lifecycle);
  });

  it('keeps only the first and last item event for a run', () => {
    const filter = captureStdout();
    const timestamp = '2026-07-21T19:17:38.972+08:00 ';
    const prefix =
      `${timestamp}[ws] → event agent seq=per-client clients=2 ` +
      'run=justdo-17846...vluk agent=main session=justdo:session-1 stream=item ';
    const first = `${prefix}aseq=1487\n`;
    const middle = `${prefix}aseq=1488\n`;
    const last = `${prefix}aseq=1493\n`;
    const lifecycle =
      `${timestamp}[ws] → event agent run=justdo-17846...vluk ` +
      'stream=lifecycle phase=end\n';

    expect(filter.push(first + middle + last)).toBe(first);
    expect(filter.push(lifecycle)).toBe(last + lifecycle);
  });

  it('does not let unrelated logs split a buffered stream', () => {
    const filter = captureStdout();
    const first = '[ws] → event agent run=run-1 stream=thinking aseq=2\n';
    const last = '[ws] → event agent run=run-1 stream=thinking aseq=28\n';
    const diagnostic = '[diagnostic] heartbeat: active=1\n';

    expect(filter.push(first + last + diagnostic)).toBe(first + diagnostic);
    expect(filter.flush()).toBe(last);
  });

  it('does not duplicate a single stream event when the run ends', () => {
    const filter = captureStdout();
    const only = '[ws] → event agent run=run-1 stream=thinking aseq=2\n';
    const lifecycle = '[ws] → event agent run=run-1 stream=lifecycle phase=end\n';

    expect(filter.push(only + lifecycle)).toBe(only + lifecycle);
    expect(filter.flush()).toBe('');
  });

  it('handles log lines split across stdout chunks', () => {
    const filter = captureStdout();
    const line = '[ws] → event agent run=run-1 stream=thinking aseq=2\n';

    expect(filter.push(line.slice(0, 25))).toBe('');
    expect(filter.push(line.slice(25))).toBe(line);
  });

  it('decodes a split UTF-8 transport marker before filtering', () => {
    const filter = captureStdout();
    const tick = Buffer.from('[ws] → event tick seq=broadcast clients=2\n');

    expect(filter.push(tick.subarray(0, 6))).toBe('');
    expect(filter.push(tick.subarray(6))).toBe('');
  });

  it('filters timestamped transport events containing ANSI color sequences', () => {
    const filter = captureStdout();
    const timestamp = '2026-07-16T17:21:42.895+08:00 ';
    const first =
      `${timestamp}\u001b[35m[ws]\u001b[0m → event agent seq=per-client clients=3 ` +
      'run=run-1 agent=main session=justdo:session-1 stream=assistant aseq=344 text=All\n';
    const middle =
      `${timestamp}\u001b[35m[ws]\u001b[0m → event agent seq=per-client clients=3 ` +
      'run=run-1 agent=main session=justdo:session-1 stream=assistant aseq=352 text=All tools\n';
    const chat =
      `${timestamp}\u001b[35m[ws]\u001b[0m → event chat seq=per-client clients=3 ` +
      'dropIfSlow=true\n';
    const lifecycle =
      `${timestamp}[ws] → event agent run=run-1 stream=lifecycle phase=end\n`;

    expect(filter.push(first + middle + chat)).toBe(
      `${timestamp}[ws] → event agent seq=per-client clients=3 ` +
        'run=run-1 agent=main session=justdo:session-1 stream=assistant aseq=344 ' +
        'textChars=3 preview="All"\n',
    );
    expect(filter.push(lifecycle)).toBe(
      `${timestamp}[ws] → event agent seq=per-client clients=3 ` +
        'run=run-1 agent=main session=justdo:session-1 stream=assistant aseq=352 ' +
        'textChars=9 preview="All tools"\n' +
        lifecycle,
    );
  });

  it('keeps a bounded assistant text preview', () => {
    const filter = captureStdout();
    const first = '[ws] → event agent run=run-1 stream=assistant aseq=71 text=好\n';
    const middle = '[ws] → event agent run=run-1 stream=assistant aseq=72 text=好的\n';
    const last = '[ws] → event agent run=run-1 stream=assistant aseq=86 text=好的。\n';
    const lifecycle = '[ws] → event agent run=run-1 stream=lifecycle phase=finishing\n';

    expect(filter.push(first + middle + last + lifecycle)).toBe(
      '[ws] → event agent run=run-1 stream=assistant aseq=71 textChars=1 preview="好"\n' +
        '[ws] → event agent run=run-1 stream=assistant aseq=86 textChars=3 preview="好的。"\n' +
        lifecycle,
    );
  });

  it('buffers interleaved runs independently', () => {
    const filter = captureStdout();
    const mainFirst = '[ws] → event agent run=main-run stream=assistant aseq=2 text=主\n';
    const titleFirst = '[ws] → event agent run=title-run stream=assistant aseq=2 text=标\n';
    const mainLast = '[ws] → event agent run=main-run stream=assistant aseq=20 text=主会话\n';
    const titleLast = '[ws] → event agent run=title-run stream=assistant aseq=3 text=标题\n';
    const titleEnd = '[ws] → event agent run=title-run stream=lifecycle phase=end\n';
    const mainEnd = '[ws] → event agent run=main-run stream=lifecycle phase=end\n';

    expect(filter.push(mainFirst + titleFirst + mainLast + titleLast)).toBe(
      '[ws] → event agent run=main-run stream=assistant aseq=2 textChars=1 preview="主"\n' +
        '[ws] → event agent run=title-run stream=assistant aseq=2 textChars=1 preview="标"\n',
    );
    expect(filter.push(titleEnd + mainEnd)).toBe(
      '[ws] → event agent run=title-run stream=assistant aseq=3 textChars=2 preview="标题"\n' +
        titleEnd +
        '[ws] → event agent run=main-run stream=assistant aseq=20 textChars=3 preview="主会话"\n' +
        mainEnd,
    );
  });

  it('flushes older stream tails when interrupted runs accumulate', () => {
    const filter = captureStdout();
    const event = (run: number, sequence: number) =>
      `[ws] → event agent run=run-${run} stream=assistant aseq=${sequence}\n`;
    let streamed = '';

    for (let run = 0; run < 256; run += 1) {
      streamed += filter.push(event(run, 1) + event(run, 2));
    }

    expect(streamed).toContain(event(0, 2));
    expect(streamed).not.toContain(event(255, 2));
    const remaining = filter.flush();
    expect(remaining).not.toContain(event(0, 2));
    expect(remaining).toContain(event(255, 2));
  });

  it('keeps buffered stream tails on their own lines after an unterminated record', () => {
    const filter = new GatewayStdoutLogFilter();
    const lines: string[] = [];
    const emit = (line: string) => lines.push(line);
    const first = '[ws] → event agent run=run-1 stream=thinking aseq=2\n';
    const last = '[ws] → event agent run=run-1 stream=thinking aseq=28\n';

    filter.push(first + last + 'final diagnostic', emit);
    filter.flush(emit);

    expect(lines).toEqual([first, 'final diagnostic', last]);
  });

  it('flushes thinking before assistant starts for the same run', () => {
    const filter = captureStdout();
    const thinkingFirst = '[ws] → event agent run=run-1 stream=thinking aseq=2\n';
    const thinkingLast = '[ws] → event agent run=run-1 stream=thinking aseq=23\n';
    const assistantFirst = '[ws] → event agent run=run-1 stream=assistant aseq=29 text=你\n';

    expect(filter.push(thinkingFirst + thinkingLast + assistantFirst)).toBe(
      thinkingFirst +
        thinkingLast +
        '[ws] → event agent run=run-1 stream=assistant aseq=29 textChars=1 preview="你"\n',
    );
  });

  it('keeps a bounded thinking preview when the runtime provides text', () => {
    const filter = captureStdout();
    const text = '思'.repeat(100);
    const first = `[ws] → event agent run=run-1 stream=thinking aseq=2 text=${text}\n`;

    expect(filter.push(first)).toBe(
      `[ws] → event agent run=run-1 stream=thinking aseq=2 textChars=100 preview="${'思'.repeat(80)}…"\n`,
    );
  });

  it('discards droppable chat and task events and periodic health broadcasts', () => {
    const filter = captureStdout();

    expect(
      filter.push(
        '[ws] → event chat seq=per-client dropIfSlow=true\n' +
          '[ws] → event task seq=per-client clients=1 dropIfSlow=true\n' +
          '[ws] → event tick seq=broadcast clients=2\n' +
          '[ws] → event health seq=broadcast clients=2\n',
      ),
    ).toBe('');
  });

  it('keeps non-droppable task events', () => {
    const filter = captureStdout();
    const task = '[ws] → event task seq=per-client clients=1\n';

    expect(filter.push(task)).toBe(task);
  });

  it('discards routine event-loop health runs across stdout chunks and on flush', () => {
    const filter = captureStdout();
    const timestamp = '2026-10-05T10:37:50.805+08:00 ';
    const line = `${timestamp}\u001b[35m[scheduler]\u001b[0m running event-loop-health\r\n`;

    expect(filter.push(line.slice(0, 45))).toBe('');
    expect(filter.push(line.slice(45))).toBe('');
    expect(filter.push('[scheduler] running event-loop-health')).toBe('');
    expect(filter.flush()).toBe('');
  });

  it('keeps scheduler failures, health warnings, and other job runs', () => {
    const filter = captureStdout();
    const diagnostics =
      '[scheduler] event-loop-health failed: sample unavailable\n' +
      '[gateway] event loop degraded: event_loop_delay\n' +
      '[scheduler] late wake by 61000ms; coalescing 2 due jobs\n' +
      '[scheduler] running event-loop-health-recovery\n' +
      '[scheduler] running event-loop-health failed: sample unavailable\n' +
      '[scheduler] running cron\n';

    expect(filter.push(diagnostics)).toBe(diagnostics);
  });

  it('keeps diagnostics with Windows line endings intact', () => {
    const filter = captureStdout();
    const failure = '[scheduler] event-loop-health failed: sample unavailable\r\n';

    expect(filter.push('[scheduler] running event-loop-health\r\n' + failure)).toBe(failure);
  });

  it('keeps successful and failed polling responses for frequency diagnostics', () => {
    const filter = captureStdout();
    const success = '[ws] ⇄ res ✓ sessions.list 95ms id=request-1\n';
    const failure = '[ws] ⇄ res ✗ sessions.list error=unavailable id=request-2\n';

    expect(filter.push(success + failure)).toBe(success + failure);
  });

  it('keeps plugin summaries while discarding per-plugin loading lines', () => {
    const filter = captureStdout();
    const loading = '[plugins] loading browser from C:\\runtime\\browser\\index.js\n';
    const summary = '[plugins] loaded 4 plugin(s) (4 attempted) in 30.9ms\n';

    expect(filter.push(loading + summary)).toBe(summary);
  });
});
