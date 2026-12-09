// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { useLayoutEffect, useState } from 'react';
import { afterEach, expect, test, vi } from 'vitest';

import { RunControlButton } from '../composer/submission/RunControlButton';
import { useSessionRunActivity } from './useSessionRunActivity';

afterEach(cleanup);

test('retains the manual compaction stop control when layout restores A after visiting B', () => {
  const onStop = vi.fn();
  const ControllerActivity = ({
    sessionKey,
    onActivityChange,
  }: {
    sessionKey: string;
    onActivityChange: ReturnType<typeof useSessionRunActivity>['onActivityChange'];
  }) => {
    useLayoutEffect(() => {
      onActivityChange(sessionKey === 'A', sessionKey, null);
    }, [onActivityChange, sessionKey]);
    return null;
  };
  const Composer = ({ sessionKey }: { sessionKey: string }) => {
    const { isCompacting, onActivityChange } = useSessionRunActivity(sessionKey);
    return (
      <>
        <ControllerActivity sessionKey={sessionKey} onActivityChange={onActivityChange} />
        <RunControlButton
          isRunning={isCompacting}
          isStopping={false}
          canSubmit={false}
          size="normal"
          sendTitle="Send"
          onStop={isCompacting ? onStop : undefined}
          onSend={() => undefined}
        />
      </>
    );
  };
  const view = render(<Composer sessionKey="A" />);
  expect(screen.getByRole('button').getAttribute('disabled')).toBeNull();
  view.rerender(<Composer sessionKey="B" />);
  expect(screen.getByRole('button').getAttribute('disabled')).not.toBeNull();
  view.rerender(<Composer sessionKey="A" />);
  fireEvent.click(screen.getByRole('button'));
  expect(onStop).toHaveBeenCalledOnce();
});

test('isolates old session activity and cleanup from current compaction', () => {
  const { result, rerender } = renderHook(({ sessionKey }) => useSessionRunActivity(sessionKey), {
    initialProps: { sessionKey: 'A' },
  });
  const report = result.current.onActivityChange;
  act(() => report(true, 'A', null));
  rerender({ sessionKey: 'B' });
  expect(result.current.isCompacting).toBe(false);
  act(() => report(true, 'B', null));
  act(() => {
    report(false, 'A', null);
    report(false, 'A', 'run-a');
  });
  expect(result.current.isCompacting).toBe(true);
  act(() => report(false, 'B', null));
  expect(result.current.isCompacting).toBe(false);
});

test('uses confirmed foreground activity only from the currently selected native session', () => {
  const { result, rerender } = renderHook(({ sessionKey }) => useSessionRunActivity(sessionKey), {
    initialProps: { sessionKey: 'A' },
  });
  const report = result.current.onActivityChange;
  act(() => report(false, 'A', 'run-a'));
  expect(result.current.nativeForegroundRunId).toBe('run-a');
  rerender({ sessionKey: 'B' });
  expect(result.current.nativeForegroundRunId).toBeNull();
  act(() => report(false, 'B', 'run-b'));
  expect(result.current.nativeForegroundRunId).toBe('run-b');
  rerender({ sessionKey: 'A' });
  expect(result.current.nativeForegroundRunId).toBeNull();
  act(() => report(false, 'A', null));
  expect(result.current.nativeForegroundRunId).toBeNull();
});

test('retains native-key activity reported in the layout that updates the selected key', () => {
  const ControllerActivity = ({
    onSessionKeyChange,
    onActivityChange,
  }: {
    onSessionKeyChange: (sessionKey: string) => void;
    onActivityChange: ReturnType<typeof useSessionRunActivity>['onActivityChange'];
  }) => {
    useLayoutEffect(() => {
      onSessionKeyChange('native-A');
      onActivityChange(true, 'native-A', null);
    }, [onActivityChange, onSessionKeyChange]);
    return null;
  };
  const Composer = () => {
    const [sessionKey, setSessionKey] = useState('canonical-A');
    const { isCompacting, onActivityChange } = useSessionRunActivity(sessionKey);
    return (
      <>
        <ControllerActivity
          onSessionKeyChange={setSessionKey}
          onActivityChange={onActivityChange}
        />
        <span>{isCompacting ? 'compacting' : 'idle'}</span>
      </>
    );
  };
  render(<Composer />);
  expect(screen.getByText('compacting')).toBeTruthy();
});

test('keeps promotion and a later new conversation separate from the old native key', () => {
  const { result, rerender } = renderHook(({ sessionKey }) => useSessionRunActivity(sessionKey), {
    initialProps: { sessionKey: 'temp-A' },
  });
  act(() => result.current.onActivityChange(true, 'temp-A', null));
  rerender({ sessionKey: 'canonical-A' });
  expect(result.current.isCompacting).toBe(false);
  act(() => result.current.onActivityChange(true, 'canonical-A', null));
  act(() => result.current.onActivityChange(false, 'temp-A', null));
  expect(result.current.isCompacting).toBe(true);
  rerender({ sessionKey: 'temp-B' });
  expect(result.current.isCompacting).toBe(false);
});
