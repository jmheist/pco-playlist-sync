import { useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';

/**
 * One section at a time, chosen by tabs (WAI-ARIA tabs pattern). The first tab is the default and leaves no query
 * parameter; an unknown value falls back to it. Choosing a tab changes only its own parameter.
 */
export function Tabs({
  label,
  tabs,
  param = 'tab',
  children,
}: {
  label: string;
  tabs: { key: string; label: string }[];
  param?: string;
  children: (current: string) => ReactNode;
}) {
  const [params, setParams] = useSearchParams();
  const base = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const found = tabs.findIndex((t) => t.key === params.get(param));
  const index = found === -1 ? 0 : found;
  const current = tabs[index]!.key;

  const select = (i: number, focus = false) => {
    const key = tabs[i]!.key;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (i === 0) next.delete(param);
        else next.set(param, key);
        return next;
      },
      { replace: true },
    );
    if (focus) tabRefs.current[i]?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const last = tabs.length - 1;
    const next =
      e.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
      : e.key === 'ArrowLeft' ? (index === 0 ? last : index - 1)
      : e.key === 'Home' ? 0
      : e.key === 'End' ? last
      : null;
    if (next === null) return;
    e.preventDefault();
    select(next, true);
  };

  return (
    <>
      <div className="tabs" role="tablist" aria-label={label}>
        {tabs.map((t, i) => (
          <button
            key={t.key}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${base}-tab-${t.key}`}
            aria-selected={i === index}
            aria-controls={`${base}-panel`}
            tabIndex={i === index ? 0 : -1}
            className="tab"
            onClick={() => select(i)}
            onKeyDown={onKeyDown}
          >
            {t.label}
          </button>
        ))}
      </div>
      <section className="panel" role="tabpanel" tabIndex={0} id={`${base}-panel`} aria-labelledby={`${base}-tab-${current}`}>
        {children(current)}
      </section>
    </>
  );
}
