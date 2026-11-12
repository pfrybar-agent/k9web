import type { ReactNode } from 'react';

/**
 * k9s-style bordered box with a centered title on the top border.
 * Title convention: <Frame title={<><b className="t-kind">Pods</b>(<span className="t-ns">default</span>)[<span className="t-count">12</span>]</>} />
 */
export default function Frame({
  title,
  children,
  className,
}: {
  title: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`frame ${className ?? ''}`}>
      <div className="frame-title">
        <span> {title} </span>
      </div>
      <div className="frame-body">{children}</div>
    </div>
  );
}
