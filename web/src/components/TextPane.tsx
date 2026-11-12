import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Frame from './Frame';
import { useViewHost, useViewKeys } from '../keys';
import type { Binding } from '../types';

/**
 * Scrollable read-only text viewer used by yaml/describe/text views.
 * - "/" filter (from the view host) highlights matching lines; n / shift+n jump between matches.
 * - j/k/g/G/pgup/pgdn scrolling, w toggles wrap, c copies the text.
 * Extra bindings (e.g. edit, decode) can be passed in `bindings`.
 */
export default function TextPane({
  title,
  text,
  colorize,
  bindings = [],
  loading,
  error,
}: {
  title: ReactNode;
  text: string;
  /** Optional per-line renderer for syntax coloring. */
  colorize?: (line: string) => ReactNode;
  bindings?: Binding[];
  loading?: boolean;
  error?: string | null;
}) {
  const host = useViewHost();
  const scroller = useRef<HTMLDivElement>(null);
  const [wrap, setWrap] = useState(false);
  const [matchIdx, setMatchIdx] = useState(0);
  const lines = useMemo(() => text.split('\n'), [text]);

  const re = useMemo(() => {
    if (!host.filter) return null;
    try {
      return new RegExp(host.filter, 'i');
    } catch {
      return new RegExp(host.filter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    }
  }, [host.filter]);
  const matches = useMemo(
    () => (re ? lines.map((l, i) => (re.test(l) ? i : -1)).filter((i) => i >= 0) : []),
    [lines, re],
  );

  const jumpTo = (line: number) =>
    scroller.current?.querySelector(`[data-line="${line}"]`)?.scrollIntoView({ block: 'center' });

  useEffect(() => {
    setMatchIdx(0);
    if (matches.length) jumpTo(matches[0]);
  }, [matches]);

  const scrollBy = (dy: number) => scroller.current?.scrollBy({ top: dy });
  const page = () => (scroller.current?.clientHeight ?? 400) - 40;

  useViewKeys([
    ...bindings,
    { key: 'c', label: 'Copy', fn: () => navigator.clipboard?.writeText(text) },
    { key: 'w', label: 'Toggle Wrap', fn: () => setWrap((w) => !w) },
    {
      key: 'n',
      label: 'Next Match',
      hidden: true,
      fn: () => {
        if (!matches.length) return;
        const i = (matchIdx + 1) % matches.length;
        setMatchIdx(i);
        jumpTo(matches[i]);
      },
    },
    {
      key: 'shift+n',
      label: 'Prev Match',
      hidden: true,
      fn: () => {
        if (!matches.length) return;
        const i = (matchIdx - 1 + matches.length) % matches.length;
        setMatchIdx(i);
        jumpTo(matches[i]);
      },
    },
    { key: 'j', label: 'Down', hidden: true, fn: () => scrollBy(20) },
    { key: 'down', label: 'Down', hidden: true, fn: () => scrollBy(20) },
    { key: 'k', label: 'Up', hidden: true, fn: () => scrollBy(-20) },
    { key: 'up', label: 'Up', hidden: true, fn: () => scrollBy(-20) },
    { key: 'g', label: 'Top', hidden: true, fn: () => scroller.current?.scrollTo({ top: 0 }) },
    { key: 'shift+g', label: 'Bottom', hidden: true, fn: () => scroller.current?.scrollTo({ top: 1e9 }) },
    { key: 'pgdn', label: 'Page Down', hidden: true, fn: () => scrollBy(page()) },
    { key: 'ctrl+f', label: 'Page Down', hidden: true, fn: () => scrollBy(page()) },
    { key: 'pgup', label: 'Page Up', hidden: true, fn: () => scrollBy(-page()) },
    { key: 'ctrl+b', label: 'Page Up', hidden: true, fn: () => scrollBy(-page()) },
  ]);

  const fullTitle = (
    <>
      {title}
      {host.filter && (
        <span className="t-filter">
          {' '}
          &lt;/{host.filter}&gt; [{matches.length ? matchIdx + 1 : 0}:{matches.length}]
        </span>
      )}
    </>
  );

  return (
    <Frame title={fullTitle}>
      <div ref={scroller} className={`textpane ${wrap ? 'wrap' : ''}`}>
        {loading && <div className="dim">Loading…</div>}
        {error && <div className="err">{error}</div>}
        {!loading &&
          !error &&
          lines.map((l, i) => (
            <div
              key={i}
              data-line={i}
              className={`tl ${re && re.test(l) ? (matches[matchIdx] === i ? 'match cur' : 'match') : ''}`}
            >
              {colorize ? colorize(l) : l || ' '}
            </div>
          ))}
      </div>
    </Frame>
  );
}
