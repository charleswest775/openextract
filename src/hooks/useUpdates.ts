import { useCallback, useEffect, useState } from 'react';
import type { UpdatesState } from '../types';

/**
 * Live auto-update state from the main process. `state` is null until loaded, and stays
 * null outside Electron (e.g. the renderer running in a plain browser).
 */
export function useUpdates() {
  const [state, setState] = useState<UpdatesState | null>(null);
  const api = typeof window !== 'undefined' ? window.openextract?.updates : undefined;

  const reload = useCallback(async () => {
    if (api) setState(await api.getState());
  }, [api]);

  useEffect(() => {
    if (!api) return;
    reload();
    const offStatus = api.onStatus(status => setState(s => (s ? { ...s, status } : s)));
    const offChanged = api.onChanged(reload);
    return () => { offStatus(); offChanged(); };
  }, [api, reload]);

  const setAutoCheck = useCallback(async (enabled: boolean) => {
    if (!api) return;
    setState(s => (s ? { ...s, autoCheck: enabled } : s));
    await api.setAutoCheck(enabled);
  }, [api]);

  const askLater = useCallback(async () => {
    if (!api) return;
    setState(s => (s ? { ...s, askLater: true } : s));
    await api.askLater();
  }, [api]);

  return {
    state,
    reload,
    setAutoCheck,
    askLater,
    check: () => api?.check(),
    download: () => api?.download(),
    install: () => api?.install(),
  };
}

export function releaseNotesUrl(releasesUrl: string, version?: string) {
  return version ? `${releasesUrl}/tag/v${version}` : releasesUrl;
}
