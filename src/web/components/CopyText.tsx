import { useRef, useState } from 'react';

/**
 * A value to copy (redirect URI, invite link, API key): shown as code with a Copy button. Where the clipboard API
 * isn't available (plain HTTP on a LAN address), the text is selected so the visitor can press Ctrl/Cmd+C.
 */
export function CopyText({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'selected'>('idle');
  const ref = useRef<HTMLElement>(null);
  const selectText = () => {
    const el = ref.current;
    const sel = window.getSelection();
    if (!el || !sel) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
  };
  const copy = async () => {
    try {
      if (!navigator.clipboard) throw new Error('no clipboard');
      await navigator.clipboard.writeText(text);
      setState('copied');
      setTimeout(() => setState('idle'), 2000);
    } catch {
      selectText();
      setState('selected');
    }
  };
  return (
    <span className="copy">
      <code ref={ref}>{text}</code>
      <button type="button" className="link" onClick={() => void copy()}>
        {state === 'copied' ? 'Copied' : label}
      </button>
      {state === 'selected' && <span className="muted small">Selected. Press Ctrl+C (⌘C on a Mac) to copy.</span>}
    </span>
  );
}
