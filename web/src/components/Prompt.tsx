import { useEffect, useMemo, useRef, useState } from 'react';
import type { ApiResource } from '../types';

const EXTRA = ['ns', 'namespace', 'ctx', 'contexts', 'help', 'quit', 'xray', 'pulses', 'pu', 'aliases'];

export default function Prompt({
  mode,
  resources,
  initial,
  onSubmit,
  onCancel,
}: {
  mode: 'cmd' | 'filter';
  resources: ApiResource[];
  initial: string;
  onSubmit: (v: string) => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);

  const words = useMemo(() => {
    const s = new Set<string>(EXTRA);
    for (const r of resources) {
      if (!r.verbs.includes('list')) continue;
      s.add(r.name);
      r.shortNames.forEach((n) => s.add(n));
    }
    return [...s].sort();
  }, [resources]);

  const suggestion = useMemo(() => {
    if (mode !== 'cmd' || !v || v.includes(' ')) return '';
    const m = words.find((w) => w.startsWith(v.toLowerCase()) && w !== v.toLowerCase());
    return m ? m.slice(v.length) : '';
  }, [v, words, mode]);

  return (
    <div className={`prompt ${mode}`}>
      <span className="icon">{mode === 'cmd' ? '🐶>' : '🐩/'}</span>
      <div className="prompt-field">
        <input
          ref={ref}
          value={v}
          spellCheck={false}
          autoComplete="off"
          onChange={(e) => setV(e.target.value)}
          onBlur={onCancel}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onCancel();
            } else if (e.key === 'Enter') {
              e.preventDefault();
              onSubmit(v);
            } else if ((e.key === 'Tab' || e.key === 'ArrowRight') && suggestion) {
              e.preventDefault();
              setV(v + suggestion);
            }
          }}
        />
        <span className="ghost">
          <span className="ghost-typed">{v}</span>
          {suggestion}
        </span>
      </div>
    </div>
  );
}
