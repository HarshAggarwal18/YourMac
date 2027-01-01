import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSurfaceWindow } from '../../system/surface';

/** A sheet that drops down inside a window, like a Mac save or prompt sheet. */
export function Sheet({ children, onCancel }: { children: ReactNode; onCancel: () => void }) {
  const win = useSurfaceWindow();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    win.addEventListener('keydown', onKey, true);
    return () => win.removeEventListener('keydown', onKey, true);
  }, [onCancel, win]);
  return (
    <div className="sheet-backdrop" data-no-drag onPointerDown={(e) => e.stopPropagation()}>
      <div className="sheet" role="dialog">
        {children}
      </div>
    </div>
  );
}

/** A sheet that asks for a line of text. */
export function PromptSheet({
  title,
  message,
  initial = '',
  placeholder,
  okLabel = 'OK',
  selectStem = false,
  onOk,
  onCancel,
  children,
}: {
  title: string;
  message?: string;
  initial?: string;
  placeholder?: string;
  okLabel?: string;
  selectStem?: boolean;
  onOk: (value: string) => void;
  onCancel: () => void;
  children?: ReactNode;
}) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const dot = selectStem ? initial.lastIndexOf('.') : -1;
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial, selectStem]);
  return (
    <Sheet onCancel={onCancel}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (value.trim()) onOk(value.trim());
        }}
      >
        <div className="sheet-title">{title}</div>
        {message && <div className="sheet-message">{message}</div>}
        <input ref={ref} className="field sheet-input" value={value} placeholder={placeholder} onChange={(e) => setValue(e.target.value)} spellCheck={false} />
        {children}
        <div className="sheet-buttons">
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!value.trim()}>
            {okLabel}
          </button>
        </div>
      </form>
    </Sheet>
  );
}
