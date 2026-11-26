import { useEffect, useId, useRef } from 'react';
import { Keyboard, X } from './icons';
import { SHORTCUT_GROUPS } from './commands';

export function ShortcutCheatsheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Progressive fallback for browsers lacking <dialog closedby="any">
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
    const isOutside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    let pressedOutside = false;
    const onDown = (event: PointerEvent) => {
      pressedOutside = isOutside(event);
    };
    const onUp = (event: PointerEvent) => {
      if (pressedOutside && isOutside(event)) dialog.close();
    };
    dialog.addEventListener('pointerdown', onDown);
    dialog.addEventListener('pointerup', onUp);
    return () => {
      dialog.removeEventListener('pointerdown', onDown);
      dialog.removeEventListener('pointerup', onUp);
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="swiss-dialog shortcut-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = '';
        onClose();
      }}
    >
      <header className="swiss-dialog-header">
        <div className="flex items-center gap-2">
          <Keyboard size={16} strokeWidth={1.6} aria-hidden="true" />
          <h1 id={titleId} className="swiss-dialog-title">
            键盘快捷键
          </h1>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label="关闭快捷键速查表"
          onClick={() => dialogRef.current?.close()}
        >
          <X size={15} strokeWidth={1.6} aria-hidden="true" />
        </button>
      </header>
      <div className="shortcut-grid">
        {SHORTCUT_GROUPS.map((group) => (
          <section key={group.title} className="shortcut-section">
            <h2>{group.title}</h2>
            <dl className="shortcut-list">
              {group.items.map((item) => (
                <div key={item.keys} className="shortcut-row">
                  <dt>{item.description}</dt>
                  <dd>
                    <kbd className="swiss-kbd">{item.keys}</kbd>
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <footer className="swiss-dialog-footer">
        <span>中文输入法组合态自动屏蔽单键快捷键，已规避微软拼音与微信冲突热键</span>
        <kbd className="swiss-kbd">Esc</kbd>
      </footer>
    </dialog>
  );
}
