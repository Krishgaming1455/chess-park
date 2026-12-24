import type { LucideIcon } from 'lucide-react';

interface PlaceholderPageProps {
  icon: LucideIcon;
  title: string;
  phase: string;
  description: string;
}

export function PlaceholderPage({
  icon: Icon,
  title,
  phase,
  description,
}: PlaceholderPageProps) {
  return (
    <section className="rounded-xl border border-border-subtle bg-surface-panel p-6 sm:p-8">
      <div className="flex items-start gap-4">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
          <Icon className="h-5 w-5" />
        </div>
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold text-ink-primary">{title}</h1>
            <span className="rounded-full border border-border-subtle bg-surface-elevated px-2.5 py-0.5 text-xs font-medium text-ink-secondary">
              {phase}
            </span>
          </div>
          <p className="max-w-2xl text-sm leading-relaxed text-ink-secondary">
            {description}
          </p>
        </div>
      </div>
    </section>
  );
}
