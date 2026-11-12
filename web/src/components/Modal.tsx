import { useEffect, useRef, useState } from 'react';

export type ModalState =
  | { type: 'confirm'; msg: string; title?: string; danger?: boolean; resolve: (v: boolean | string | null) => void }
  | {
      type: 'input';
      msg: string;
      title?: string;
      initial: string;
      danger?: boolean;
      resolve: (v: boolean | string | null) => void;
    };

export default function Modal({ state, onDone }: { state: ModalState; onDone: () => void }) {
  const [v, setV] = useState(state.type === 'input' ? state.initial : '');
  const [sel, setSel] = useState(0); // 0 = OK, 1 = Cancel
  const inputRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.type === 'input') inputRef.current?.select();
    else boxRef.current?.focus();
  }, [state]);

  const finish = (ok: boolean) => {
    state.resolve(state.type === 'confirm' ? ok : ok ? v : null);
    onDone();
  };

  return (
    <div className="modal-backdrop">
      <div
        className={`modal ${state.danger ? 'danger' : ''}`}
        ref={boxRef}
        tabIndex={-1}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') finish(false);
          else if (e.key === 'Enter') finish(sel === 0);
          else if (e.key === 'Tab' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            if (state.type === 'confirm' || e.key === 'Tab') {
              e.preventDefault();
              setSel((s) => 1 - s);
            }
          } else if (state.type === 'confirm' && (e.key === 'y' || e.key === 'Y')) finish(true);
          else if (state.type === 'confirm' && (e.key === 'n' || e.key === 'N')) finish(false);
        }}
      >
        <div className="modal-title">&lt;{state.title ?? (state.type === 'confirm' ? 'Confirm' : 'Input')}&gt;</div>
        <div className="modal-msg">{state.msg}</div>
        {state.type === 'input' && (
          <input
            ref={inputRef}
            className="modal-input"
            value={v}
            onChange={(e) => setV(e.target.value)}
            spellCheck={false}
          />
        )}
        <div className="modal-buttons">
          <button className={sel === 0 ? 'sel' : ''} onClick={() => finish(true)}>
            OK
          </button>
          <button className={sel === 1 ? 'sel' : ''} onClick={() => finish(false)}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
