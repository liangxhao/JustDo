import { useEffect, useState } from 'react';
import type { WebSearchChange, WebSearchSettings } from '@shared/plugins/web-search.js';

export function useWebSearchSettings(active: boolean) {
  const [settings, setSettings] = useState<WebSearchSettings>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!active || settings) return;
    let current = true;
    setLoadFailed(false);
    void window.harness.webSearchSettings().then(value => {
      if (current) setSettings(value);
    }, () => { if (current) setLoadFailed(true); });
    return () => { current = false; };
  }, [active, attempt, settings]);

  async function save(change: WebSearchChange) {
    setSaving(true);
    try {
      setSettings(await window.harness.webSearchSettings(change));
    } catch (error) {
      const saved = await window.harness.webSearchSettings().catch(() => undefined);
      if (saved) setSettings(saved);
      throw error;
    } finally {
      setSaving(false);
    }
  }

  return { settings, saving, save, loadFailed, retry: () => setAttempt(value => value + 1) };
}

export type WebSearchSettingsControl = ReturnType<typeof useWebSearchSettings>;
