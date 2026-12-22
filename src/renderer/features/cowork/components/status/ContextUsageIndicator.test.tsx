// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { i18nService } from '@/services/i18n';

import ContextUsageIndicator from './ContextUsageIndicator';

const usage = {
  usedTokens: 41_600,
  contextTokens: 180_000,
  percentage: 23,
  approximate: false,
  overflowed: false,
};

beforeEach(() => {
  i18nService.setLanguage('en', { persist: false });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ContextUsageIndicator', () => {
  it('keeps context details hidden until the indicator is hovered', async () => {
    vi.useFakeTimers();
    render(<ContextUsageIndicator {...usage} />);

    const indicator = screen.getByRole('button', {
      name: 'Context usage: 23%, Used 41.6k, Total context 180k',
    });
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.mouseEnter(indicator.parentElement!);
    await vi.advanceTimersByTimeAsync(300);

    const tooltip = screen.getByRole('tooltip');
    expect(tooltip.parentElement).toBe(document.body);
    const details = within(tooltip);
    expect(details.getByText('23%')).toBeTruthy();
    expect(details.getByText('41.6k')).toBeTruthy();
    expect(details.getByText('Total context')).toBeTruthy();
    expect(details.getByText('180k')).toBeTruthy();
  });

  it('shows context details when the indicator receives keyboard focus', async () => {
    vi.useFakeTimers();
    render(
      <ContextUsageIndicator
        {...usage}
        usedTokens={180_000}
        percentage={100}
        approximate
        overflowed
      />,
    );

    const indicator = screen.getByRole('button');
    fireEvent.focus(indicator);
    await vi.advanceTimersByTimeAsync(300);

    const details = within(screen.getByRole('tooltip'));
    expect(details.getByText('~100%')).toBeTruthy();
    expect(details.getByText('~180k+')).toBeTruthy();
    expect(details.getByText('Total context')).toBeTruthy();

    fireEvent.blur(indicator);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('keeps the tooltip visible while either hover or focus remains active', async () => {
    vi.useFakeTimers();
    render(<ContextUsageIndicator {...usage} />);

    const indicator = screen.getByRole('button');
    const tooltipTrigger = indicator.parentElement!;
    fireEvent.mouseEnter(tooltipTrigger);
    fireEvent.focus(indicator);
    await vi.advanceTimersByTimeAsync(300);

    fireEvent.mouseLeave(tooltipTrigger);
    expect(screen.queryByRole('tooltip')).not.toBeNull();

    fireEvent.blur(indicator);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('cancels delayed display after hover and focus both end', async () => {
    vi.useFakeTimers();
    render(<ContextUsageIndicator {...usage} />);

    const indicator = screen.getByRole('button');
    const tooltipTrigger = indicator.parentElement!;
    fireEvent.mouseEnter(tooltipTrigger);
    fireEvent.focus(indicator);
    fireEvent.mouseLeave(tooltipTrigger);
    fireEvent.blur(indicator);
    await vi.advanceTimersByTimeAsync(300);

    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('opens the context panel, focuses its action and returns focus on Escape', () => {
    render(<ContextUsageIndicator {...usage} onCompact={vi.fn()} />);
    const indicator = screen.getByRole('button', { name: /^Context usage/ });
    fireEvent.click(indicator);

    const panel = screen.getByRole('dialog', { name: 'Context usage' });
    const compact = within(panel).getByRole('button', { name: 'Compact context' });
    expect(indicator.getAttribute('aria-controls')).toBe(panel.id);
    expect(within(panel).getByText('41.6k')).toBeTruthy();
    expect(document.activeElement).toBe(compact);

    fireEvent.keyDown(compact, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(indicator);
  });

  it.each([
    [125, '100 100'],
    [-10, '0 100'],
    [Number.NaN, '0 100'],
  ])('normalizes a %s ring percentage', (percentage, expectedDasharray) => {
    const { container } = render(<ContextUsageIndicator {...usage} percentage={percentage} />);

    expect(container.querySelectorAll('circle')[1]?.getAttribute('stroke-dasharray')).toBe(
      expectedDasharray,
    );
  });
});
