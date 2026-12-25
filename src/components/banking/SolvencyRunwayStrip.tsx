"use client";

import Link from "next/link";
import type { SolvencyRunway } from "@/lib/banking/rules/solvencyRunway";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { formatBankMoney } from "./formatBankMoney";

export interface RunwayStripBank {
  corporationId: string;
  name: string;
  currency: CurrencyCode;
  href: string;
  solvencyRunway?: SolvencyRunway;
}

const STATUS_STYLE = {
  healthy: "border-success/35 bg-success/10 text-success",
  watch: "border-warning/40 bg-warning/10 text-warning",
  cure_countdown: "border-error/45 bg-error/10 text-error",
} as const;

const STATUS_LABEL = {
  healthy: "Healthy",
  watch: "Watch",
  cure_countdown: "Cure countdown",
} as const;

/**
 * Banking Hub early-warning strip showing liquidity & capital runway status
 * across chartered private banks before they hit the 12-turn insolvency cliff.
 */
export function SolvencyRunwayStrip({ banks }: { banks: readonly RunwayStripBank[] }) {
  const assessed = banks.filter((b): b is RunwayStripBank & { solvencyRunway: SolvencyRunway } =>
    Boolean(b.solvencyRunway)
  );
  if (assessed.length === 0) return null;

  const cureBanks = assessed.filter((b) => b.solvencyRunway.status === "cure_countdown");
  const watchBanks = assessed.filter((b) => b.solvencyRunway.status === "watch");
  const healthyCount = assessed.length - cureBanks.length - watchBanks.length;
  const alerted = [...cureBanks, ...watchBanks].sort(
    (a, b) => (a.solvencyRunway.minRunwayTurns ?? 999) - (b.solvencyRunway.minRunwayTurns ?? 999)
  );

  return (
    <section
      aria-label="Bank solvency and liquidity runway"
      className="rounded-xl border border-card-border bg-card px-4 py-3 shadow-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-body-sm font-semibold text-foreground">
            Banking system solvency &amp; liquidity runway
          </h2>
          <p className="text-caption text-muted">
            Early-warning buffer monitor before banks reach the 12-turn insolvency cure cliff.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 font-mono text-caption">
          <span className={`rounded-full border px-2 py-0.5 font-semibold ${STATUS_STYLE.healthy}`}>
            {healthyCount} Healthy
          </span>
          <span className={`rounded-full border px-2 py-0.5 font-semibold ${STATUS_STYLE.watch}`}>
            {watchBanks.length} Watch
          </span>
          <span
            className={`rounded-full border px-2 py-0.5 font-semibold ${STATUS_STYLE.cure_countdown}`}
          >
            {cureBanks.length} Cure countdown
          </span>
        </div>
      </div>

      {alerted.length > 0 && (
        <ul className="mt-2.5 divide-y divide-card-border border-t border-card-border pt-2">
          {alerted.slice(0, 5).map((bank) => {
            const rw = bank.solvencyRunway;
            return (
              <li
                key={bank.corporationId}
                className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-body-sm"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-full border px-2 py-px font-mono text-caption font-semibold ${STATUS_STYLE[rw.status]}`}
                  >
                    {STATUS_LABEL[rw.status]}
                  </span>
                  <Link href={bank.href} className="font-medium text-foreground hover:underline">
                    {bank.name}
                  </Link>
                  <span className="text-caption text-muted">{rw.summary}</span>
                </div>
                <div className="flex items-center gap-3 font-mono text-caption tabular-nums text-muted">
                  <span>
                    Liq buffer {formatBankMoney(rw.liquidityBuffer, bank.currency)}
                    {rw.liquidityRunwayTurns !== null ? ` (~${rw.liquidityRunwayTurns}t)` : ""}
                  </span>
                  <span>
                    Equity {formatBankMoney(rw.capitalBuffer, bank.currency)}
                    {rw.capitalRunwayTurns !== null ? ` (~${rw.capitalRunwayTurns}t)` : ""}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
