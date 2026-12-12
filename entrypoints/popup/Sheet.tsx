import { useEffect, useRef, type ReactNode } from 'react';
import { Icon } from './Icon';

export function Sheet({ title, top, onClose, children }: { title: string; top?: boolean; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement;
    ref.current?.querySelector<HTMLElement>('button, input, textarea, select, a[href]')?.focus();
    return () => opener?.focus();
  }, []);
  return <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className={'sheet ' + (top ? 'target-sheet' : '')} role="dialog" aria-modal="true" aria-labelledby="sheet-title" ref={ref} onKeyDown={e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
      if (e.key !== 'Tab') return;
      const items = [...ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]')];
      if (e.shiftKey && document.activeElement === items[0]) { e.preventDefault(); items.at(-1)?.focus(); }
      if (!e.shiftKey && document.activeElement === items.at(-1)) { e.preventDefault(); items[0]?.focus(); }
    }}><header className="sheet-header"><h2 id="sheet-title">{title}</h2><button className="icon-button" aria-label="关闭面板" onClick={onClose}><Icon name="close" size={17}/></button></header><div className="sheet-body">{children}</div></div>
  </div>;
}
