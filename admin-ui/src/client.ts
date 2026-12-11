import { useCallback, useEffect, useState } from 'react';

/** Called when the session is over, so that the login page shows. */
let onLoggedOut = () => {};
export function whenLoggedOut(run: () => void): void {
  onLoggedOut = run;
}

async function call<T>(method: string, path: string, body?: object): Promise<T> {
  const response = await fetch(`/admin/api/${path}`, {
    method,
    ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  }).catch(() => {
    throw new Error('The server cannot be reached');
  });
  const text = await response.text();
  if (!response.ok) {
    if (response.status === 401 && path !== 'session') onLoggedOut();
    throw new Error(messageIn(text) ?? `The server answered ${response.status}`);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

function messageIn(text: string): string | undefined {
  try {
    return (JSON.parse(text) as { message?: string }).message;
  } catch {
    return undefined;
  }
}

export const get = <T>(path: string) => call<T>('GET', path);
export const post = <T = void>(path: string, body?: object) => call<T>('POST', path, body);

export interface Loaded<T> {
  data: T | undefined;
  error: string | undefined;
  loading: boolean;
  reload: () => Promise<void>;
}

/** Reads this address now, when it changes, and every so many seconds if asked to. null reads nothing. */
export function useLoad<T>(path: string | null, everySeconds?: number): Loaded<T> {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: string; loading: boolean }>({ path, loading: path !== null });

  // Nothing here touches what another address has put there meanwhile.
  const load = useCallback(async () => {
    if (path === null) return;
    setState((now) => (now.path === path ? { ...now, loading: true } : now));
    let result: { data: T } | { error: string };
    try {
      result = { data: await get<T>(path) };
    } catch (error) {
      result = { error: (error as Error).message };
    }
    setState((now) => (now.path === path ? { data: now.data, ...result, path, loading: false } : now));
  }, [path]);

  useEffect(() => {
    setState({ path, loading: path !== null });
    void load();
    if (!everySeconds) return;
    const timer = setInterval(() => void load(), everySeconds * 1000);
    return () => clearInterval(timer);
  }, [load, path, everySeconds]);

  return { data: state.data, error: state.error, loading: state.loading, reload: load };
}
