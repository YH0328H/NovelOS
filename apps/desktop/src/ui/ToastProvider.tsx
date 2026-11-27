import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Check, X } from './icons';

export type ToastTone = 'info' | 'success' | 'error';

export type ToastItem = {
  id: string;
  message: string;
  tone: ToastTone;
  actionLabel?: string;
  onAction?: () => void;
};

type ToastApi = {
  push: (
    message: string,
    options?: {
      tone?: ToastTone;
      durationMs?: number;
      actionLabel?: string;
      onAction?: () => void;
    },
  ) => void;
};

const ToastContext = createContext<ToastApi>({
  push: () => {},
});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const timers = useRef(new Map<string, number>());

  const dismiss = useCallback((id: string) => {
    const timer = timers.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const push = useCallback<ToastApi['push']>(
    (message, options) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      const tone = options?.tone ?? 'info';
      const duration = options?.durationMs ?? (tone === 'error' ? 5000 : 3200);
      setItems((prev) => [
        ...prev.slice(-3),
        {
          id,
          message,
          tone,
          actionLabel: options?.actionLabel,
          onAction: options?.onAction,
        },
      ]);
      const timer = window.setTimeout(() => dismiss(id), duration);
      timers.current.set(id, timer);
    },
    [dismiss],
  );

  const api = useMemo(() => ({ push }), [push]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      {items.length > 0 && (
        <div className="toast-viewport" role="region" aria-label="系统通知">
          {items.map((item) => (
            <div key={item.id} className={`toast-card is-${item.tone}`} role="status">
              {item.tone === 'success' && <Check size={14} strokeWidth={2} aria-hidden="true" />}
              <span className="toast-message">{item.message}</span>
              {item.actionLabel && item.onAction && (
                <button
                  type="button"
                  className="toast-action"
                  onClick={() => {
                    item.onAction?.();
                    dismiss(item.id);
                  }}
                >
                  {item.actionLabel}
                </button>
              )}
              <button
                type="button"
                className="toast-close"
                aria-label="关闭通知"
                onClick={() => dismiss(item.id)}
              >
                <X size={13} strokeWidth={1.8} aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}
