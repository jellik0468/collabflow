type CompletionProgressProps = {
  completed: number;
  total: number;
  label: string;
  describedBy: string;
  className: string;
};

export function CompletionProgress({ completed, total, label, describedBy, className }: CompletionProgressProps) {
  return <progress className={`completion-progress ${className}`} value={completed} max={total || 1}
    aria-label={label} aria-describedby={describedBy}
    aria-valuetext={total ? `${Math.round(completed / total * 100)}% complete` : "No tasks yet"} />;
}
