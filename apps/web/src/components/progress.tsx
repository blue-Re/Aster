import type { ReactNode } from 'react';

export type ProgressTone = 'accent' | 'success' | 'danger';

export function ProgressBar({
  label,
  detail,
  value,
  indeterminate = false,
  compact = false,
  tone = 'accent',
}: {
  label?: ReactNode;
  detail?: ReactNode;
  value?: number | null;
  indeterminate?: boolean;
  compact?: boolean;
  tone?: ProgressTone;
}) {
  const numeric =
    typeof value === 'number' && Number.isFinite(value)
      ? Math.max(0, Math.min(100, Math.round(value)))
      : null;
  const isIndeterminate = indeterminate || numeric === null;
  return (
    <div className={`progress-card${compact ? ' compact' : ''} tone-${tone}`}>
      {(label || detail) && (
        <div className="progress-card-head">
          {label && <span className="progress-card-label">{label}</span>}
          {detail && <span className="progress-card-detail">{detail}</span>}
        </div>
      )}
      <div
        className={`progress-track${isIndeterminate ? ' indeterminate' : ''}`}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={isIndeterminate ? undefined : numeric ?? undefined}
      >
        <span style={isIndeterminate ? undefined : { width: `${numeric ?? 0}%` }} />
      </div>
    </div>
  );
}
