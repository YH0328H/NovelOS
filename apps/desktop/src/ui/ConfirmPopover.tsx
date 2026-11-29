import { useId, useState, type ComponentProps, type ReactNode } from 'react';
import { useToast } from './ToastProvider';

type Props = {
  label: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  disabled?: boolean;
  className?: string;
  message?: string;
  onConfirm: () => void;
};

/** Inline non-blocking two-step confirmation replacing native window.confirm dialogs. */
export function ConfirmButton({
  label,
  confirmLabel = '确认执行',
  cancelLabel = '取消',
  danger = false,
  disabled = false,
  className = 'swiss-btn',
  message,
  onConfirm,
}: Props) {
  const [armed, setArmed] = useState(false);

  if (!armed) {
    return (
      <button
        type="button"
        className={`${className}${danger ? ' is-danger' : ''}`}
        disabled={disabled}
        onClick={() => setArmed(true)}
      >
        {label}
      </button>
    );
  }

  return (
    <span className="confirm-inline-group" role="group" aria-label={`确认${label}`}>
      {message && <span>{message}</span>}
      <button
        type="button"
        className={`swiss-btn${danger ? ' is-danger-solid' : ' is-primary'}`}
        disabled={disabled}
        onClick={() => {
          setArmed(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </button>
      <button
        type="button"
        className="swiss-btn"
        disabled={disabled}
        onClick={() => setArmed(false)}
      >
        {cancelLabel}
      </button>
    </span>
  );
}

export function FormCard({
  heading,
  className,
  children,
  ...props
}: ComponentProps<'section'> & {
  heading: ReactNode;
}) {
  const headingId = useId();
  return (
    <section
      {...props}
      className={className ? `card ${className}` : 'card'}
      aria-labelledby={headingId}
    >
      <h3 id={headingId}>{heading}</h3>
      {children}
    </section>
  );
}

export function useConfirmAction() {
  const toast = useToast();
  const [pendingLeaveAction, setPendingLeaveAction] = useState<{
    message: string;
    action: () => void;
    label: string;
  }>();

  function confirmAction(
    needsConfirmation: boolean,
    message: string,
    action: () => void,
    label = '确认放弃',
  ) {
    if (needsConfirmation) setPendingLeaveAction({ message, action, label });
    else {
      setPendingLeaveAction(undefined);
      action();
    }
  }

  function renderConfirmation(disabled = false) {
    if (!pendingLeaveAction) return null;
    return (
      <div className="confirm-inline-group" role="group" aria-label={pendingLeaveAction.message}>
        <span role="status">{pendingLeaveAction.message}</span>
        <button
          type="button"
          className="swiss-btn is-primary"
          disabled={disabled}
          onClick={() => {
            setPendingLeaveAction(undefined);
            pendingLeaveAction.action();
          }}
        >
          {pendingLeaveAction.label}
        </button>
        <button
          type="button"
          className="swiss-btn"
          onClick={() => {
            setPendingLeaveAction(undefined);
            toast.push('已取消，保留当前编辑。', { tone: 'info' });
          }}
        >
          取消
        </button>
      </div>
    );
  }

  return { confirmAction, renderConfirmation };
}
