import { useFormatter, useTranslations } from "next-intl";
import type { nationalServiceFunding } from "@/lib/appropriations/rules/programFunding";
import { currencySymbolSep } from "@/lib/currency/symbolSep";

export function ServiceFunding({
  funding,
  sym,
  label,
}: {
  funding: NonNullable<ReturnType<typeof nationalServiceFunding>>;
  sym: string;
  label: (key: string) => string;
}) {
  const t = useTranslations("appropriations.serviceFunding");
  const status = useTranslations("appropriations.status");
  const services = useTranslations("appropriations.masthead.segments");
  const format = useFormatter();
  const money = (amount: number) =>
    sym + currencySymbolSep(sym) + format.number(amount, { maximumFractionDigits: 2 });
  return (
    <details
      className="rounded-xl border border-card-border bg-card p-4"
      open={funding.status === "shutdown" || funding.status === "partial"}
    >
      <summary className="cursor-pointer font-semibold text-foreground">
        {t("title", { turn: funding.turn })} · {status(funding.status)}
      </summary>
      <p className="my-3 text-body-sm text-muted">{t("note")}</p>
      <div className="overflow-x-auto">
        <table
          className="w-full text-right text-body-sm tabular-nums"
          aria-label={t("title", { turn: funding.turn })}
        >
          <thead>
            <tr className="text-muted">
              <th scope="col" className="text-left">
                {t("service")}
              </th>
              <th scope="col" className="px-3">
                {t("planned")}
              </th>
              <th scope="col">{t("available")}</th>
            </tr>
          </thead>
          <tbody>
            {funding.lines.map((row) => (
              <tr key={row.category} className="border-t border-card-border">
                <th scope="row" className="py-2 text-left font-normal">
                  {services.has(row.category) ? services(row.category) : label(row.category)}
                </th>
                <td className="whitespace-nowrap px-3">{money(row.planned)}</td>
                <td
                  className={
                    row.available !== row.planned
                      ? "whitespace-nowrap font-semibold"
                      : "whitespace-nowrap"
                  }
                >
                  {money(row.available)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
