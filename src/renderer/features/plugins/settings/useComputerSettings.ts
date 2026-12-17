import { useEffect, useState } from 'react';

export function useComputerSettings(active: boolean) {
  const [enabled, setEnabled] = useState<boolean>();
  const [failure, setFailure] = useState<'load' | 'save'>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!active || enabled !== undefined) return;
    let current = true;
    void window.harness.computer().then(value => {
      if (!current) return;
      setEnabled(value.enabled);
      setFailure(undefined);
    }, () => { if (current) setFailure('load'); });
    return () => { current = false; };
  }, [active, enabled]);

  async function update(value: boolean) {
    setSaving(true);
    setFailure(undefined);
    try { setEnabled((await window.harness.computer({ enabled: value })).enabled); }
    catch {
      const saved = await window.harness.computer().catch(() => undefined);
      if (saved) setEnabled(saved.enabled);
      setFailure('save');
    }
    finally { setSaving(false); }
  }

  return { enabled, failure, saving, supported: navigator.userAgent.includes('Windows'), update };
}

export type ComputerSettingsControl = ReturnType<typeof useComputerSettings>;
