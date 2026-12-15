import { useEffect, useId, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';

/**
 * One section at a time, chosen by tabs (WAI-ARIA tabs pattern). The first tab is the default and leaves no query
 * parameter; an unknown value falls back to it. Choosing a tab changes only its own parameter.
 *
 * With `keepMounted`, a panel is rendered the first time its tab is opened and then stays rendered, `hidden` while
 * another tab is open, so state in it (a one-time secret, unsaved edits) survives a switch of tab. A tab never
 * opened loads nothing. Otherwise only the selected panel is rendered.
 * `dropOnLeave` lists parameters that belong to one tab and are removed when another is chosen.
 */
export function Tabs({
  label,
  tabs,
  param = 'tab',
  keepMounted = false,
  dropOnLeave = {},
  children,
}: {
  label: string;
  tabs: { key: string; label: string }[];
  param?: string;
  keepMounted?: boolean;
  /** Query parameters to remove when leaving a tab, keyed by that tab (e.g. an error shown only there). */
  dropOnLeave?: Record<string, string[]>;
  children: (current: string) => ReactNode;
}) {
  const [params, setParams] = useSearchParams();
  const base = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const found = tabs.findIndex((t) => t.key === params.get(param));
  const index = found === -1 ? 0 : found;
  const current = tabs[index]!.key;
  const opened = useRef(new Set<string>());
  opened.current.add(current);

  // On a narrow screen the row scrolls sideways: bring the selected tab into view when it first appears.
  useEffect(() => {
    tabRefs.current[index]?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, []);

  const select = (i: number, focus = false) => {
    const key = tabs[i]!.key;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (key !== current) for (const k of dropOnLeave[current] ?? []) next.delete(k);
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
            aria-controls={`${base}-panel-${t.key}`}
            tabIndex={i === index ? 0 : -1}
            className="tab"
            onClick={() => select(i)}
            onKeyDown={onKeyDown}
          >
            {t.label}
          </button>
        ))}
      </div>
      {(keepMounted ? tabs.map((t) => t.key) : [current]).map((key) => (
        <section
          key={key}
          className="panel"
          role="tabpanel"
          tabIndex={0}
          id={`${base}-panel-${key}`}
          aria-labelledby={`${base}-tab-${key}`}
          hidden={key !== current}
        >
          {opened.current.has(key) && children(key)}
        </section>
      ))}
    </>
  );
}
