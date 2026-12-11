import { App, Button, type ButtonProps } from 'antd';
import { useState } from 'react';

/** Does something, says when it went wrong, and then shows the result. */
export function useAct(reload: () => Promise<void>) {
  const { message } = App.useApp();
  return async (action: () => Promise<unknown>, done?: string): Promise<boolean> => {
    try {
      const said = await action();
      const text = typeof said === 'string' ? said : done;
      if (text) void message.success(text);
      await reload();
      return true;
    } catch (error) {
      void message.error((error as Error).message);
      await reload();
      return false;
    }
  };
}

/** A button that cannot be pressed again until it is done. */
export function ActionButton({ onAct, ...props }: Omit<ButtonProps, 'onClick' | 'loading'> & { onAct: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      {...props}
      loading={busy}
      onClick={() => {
        setBusy(true);
        void onAct().finally(() => setBusy(false));
      }}
    />
  );
}

/** Copies text, also where the browser allows no clipboard, as over plain http. */
export async function copy(text: string): Promise<string> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.append(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    if (!copied) throw new Error(`Copy this yourself: ${text}`);
  }
  return 'Copied';
}
