import Link from "next/link";
import type { CountryId } from "@/lib/constants/countriesCore";

interface Props {
  countryId: CountryId;
  countryName: string;
}

export default function CabinetPlaceholder({ countryName }: Props) {
  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-2xl px-4 sm:px-6 py-16 text-center">
        <div className="rounded-2xl border border-card-border bg-card p-12">
          <h1 className="text-heading font-bold text-foreground">Cabinet</h1>
          <p className="mt-3 text-muted">
            No cabinet appointments are open for {countryName} right now.
          </p>
          <Link
            href="/world"
            className="mt-6 inline-block rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:bg-primary/90 transition-colors"
          >
            ← Back to World
          </Link>
        </div>
      </div>
    </div>
  );
}
