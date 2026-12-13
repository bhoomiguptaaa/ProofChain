import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';

/**
 * Copies a value to the clipboard and confirms it inline. The label is part of
 * the button so the state change is announced, not just an icon swap.
 */
export default function CopyButton({
  value,
  label = 'Copy',
  className = 'btn btn-ghost btn-sm copy-btn',
  title,
}) {
  const [state, setState] = useState('idle'); // idle | copied | failed
  const timer = useRef(null);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function handleCopy() {
    window.clearTimeout(timer.current);

    try {
      await navigator.clipboard.writeText(String(value ?? ''));
      setState('copied');
    } catch {
      setState('failed');
    }

    timer.current = window.setTimeout(() => setState('idle'), 2000);
  }

  return (
    <button
      type="button"
      className={className}
      onClick={handleCopy}
      title={title || `Copy ${label}`}
      aria-label={`Copy ${label}`}
    >
      {state === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      <span>{state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : 'Copy'}</span>
    </button>
  );
}
