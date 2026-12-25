import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import { Icon, type IconName } from 'stylesheet/react';

export type ToastKind = 'info' | 'success' | 'error' | 'warning';
export interface Toast {
  id: number;
  kind: ToastKind;
  message: string;
  /** Auto-dismiss after this many ms. 0 = sticky. */
  ttl: number;
}

interface ToastApi {
  show: (message: string, kind?: ToastKind, ttl?: number) => void;
  info: (message: string, ttl?: number) => void;
  success: (message: string, ttl?: number) => void;
  error: (message: string, ttl?: number) => void;
  warning: (message: string, ttl?: number) => void;
}

const TOAST_ICON: Record<ToastKind, IconName> = {
  info: 'info',
  success: 'check',
  warning: 'bell',
  error: 'close',
};

const ToastCtx = createContext<ToastApi | null>(null);

/**
 * Global toast provider. Mounts once at the root; any component can
 * call `useToast()` to surface a transient message.
 *
 * Defaults:
 *  - info / success: 3s
 *  - warning:        4s
 *  - error:          5s (pass ttl=0 for sticky errors)
 */
export function ToastProvider({ children }: { children: ReactNode }): JSX.Element {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seqRef = useRef(0);

  const dismiss = useCallback((id: number): void => {
    setToasts((p) => p.filter((t) => t.id !== id));
  }, []);

  const show = useCallback(
    (message: string, kind: ToastKind = 'info', ttl?: number): void => {
      const id = ++seqRef.current;
      const finalTtl = ttl ?? (kind === 'error' ? 5000 : kind === 'warning' ? 4000 : 3000);
      setToasts((p) => [...p, { id, kind, message, ttl: finalTtl }]);
      if (finalTtl > 0) setTimeout(() => dismiss(id), finalTtl);
    },
    [dismiss],
  );

  const api: ToastApi = {
    show,
    info: (m, ttl) => show(m, 'info', ttl),
    success: (m, ttl) => show(m, 'success', ttl),
    error: (m, ttl) => show(m, 'error', ttl),
    warning: (m, ttl) => show(m, 'warning', ttl),
  };

  return (
    <ToastCtx.Provider value={api}>
      {children}
      <div className="ss-notes ts-notes" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className="ss-note"
            role={t.kind === 'error' ? 'alert' : 'status'}
            onClick={() => dismiss(t.id)}
          >
            <Icon name={TOAST_ICON[t.kind]} />
            <span>{t.message}</span>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastCtx);
  if (!ctx) {
    // Fallback no-op so hook callers don't crash if mounted outside the
    // provider (e.g. tests). All methods are silent.
    return {
      show: () => undefined,
      info: () => undefined,
      success: () => undefined,
      error: () => undefined,
      warning: () => undefined,
    };
  }
  return ctx;
}
