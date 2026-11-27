import { useState } from 'react';

type Props = {
  label: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  disabled?: boolean;
  className?: string;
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
