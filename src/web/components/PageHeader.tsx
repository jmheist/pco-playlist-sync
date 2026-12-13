import type { ReactNode } from 'react';

interface Props {
  /** The small spaced-capitals line above the heading. */
  kicker: string;
  title: string;
  lede?: ReactNode;
  /** A button or link on the right. */
  action?: ReactNode;
}

/** The top of every signed-in page: kicker, heading, lede, an optional action and the accent rule. */
export function PageHeader({ kicker, title, lede, action }: Props) {
  return (
    <header className="page-head">
      <div className="page-head-text">
        <p className="kicker">{kicker}</p>
        <h1>{title}</h1>
        {lede && <p className="lede">{lede}</p>}
      </div>
      {action && <div className="page-head-action">{action}</div>}
    </header>
  );
}
