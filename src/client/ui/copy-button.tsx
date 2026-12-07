import { Check, Copy, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button } from './button';

type CopyState = 'idle' | 'copied' | 'failed';

const MESSAGES: Record<CopyState, (label: string) => string> = {
  idle: (label) => label,
  copied: () => 'Copied',
  failed: (label) => `${label} failed`,
};

const ICONS: Record<CopyState, typeof Copy> = {
  idle: Copy,
  copied: Check,
  failed: X,
};

/** Copies text to the clipboard and briefly confirms. */
export function CopyButton({
  text,
  label = 'Copy',
}: {
  text: string;
  label?: string;
}) {
  const [state, setState] = useState<CopyState>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    // Drop any pending reset first, so an earlier success cannot cut this
    // attempt's feedback short.
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard access can be denied or unavailable; say so rather than
      // implying the text was copied.
      setState('failed');
      return;
    }
    setState('copied');
    timer.current = setTimeout(() => setState('idle'), 1500);
  }

  const message = MESSAGES[state](label);
  const Icon = ICONS[state];
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label={message}
      title={message}
      onClick={() => void copy()}
    >
      <Icon size={15} />
    </Button>
  );
}
