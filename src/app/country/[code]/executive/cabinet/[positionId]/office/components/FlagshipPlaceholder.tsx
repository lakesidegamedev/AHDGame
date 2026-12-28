import { SectionCard } from "./dossier/SectionCard";

export function FlagshipPlaceholder({ label }: { label: string }) {
  return (
    <SectionCard title={label} sub="Flagship operations">
      <div className="rounded-lg border border-dashed border-card-border bg-card-muted p-8 text-center">
        <p className="text-body font-medium text-foreground">
          No active {label.toLowerCase()} operations for this portfolio.
        </p>
        <p className="mt-1 text-body-sm text-muted">
          Core portfolio metrics and appointments remain available above.
        </p>
      </div>
    </SectionCard>
  );
}
