/**
 * The naval and air picture at a front.
 *
 * Four named figures, not one score. A commander losing a war needs to know WHICH of the
 * sky, the sea, the sorties, or the enemy's supply is the problem, because those have
 * different answers: contest the air, move the fleet, fly close air support, or strike
 * behind the line.
 *
 * Enemy strength appears only as a band. Force composition is fogged in this game by
 * design, and the air band is the one read the record gives.
 */
import type { NavalAirPanel as NavalAirPanelData } from "./conflictRecordView";
import { formatCount, formatPercent } from "@/lib/ui/numbers";
import { toneText } from "@/lib/ui/tone";
import { Card } from "@/components/ui/Card";

export function NavalAirPanel({ data }: { data: NavalAirPanelData }) {
  return (
    <Card aria-labelledby="navair-heading">
      <h3 id="navair-heading" className="text-body-lg font-semibold text-foreground">
        Air and sea
      </h3>

      <p className="mt-2 text-body text-foreground">{data.airBand}</p>

      <dl className="mt-4 grid grid-cols-2 gap-3 text-body sm:grid-cols-4">
        <Figure label="Air superiority" value={formatPercent(Math.round(data.airSuperiority), 0)} />
        <Figure label="Sea control" value={formatPercent(Math.round(data.seaControl), 0)} />
        <Figure
          label="Close air support"
          value={data.casWeight > 0 ? `+${formatCount(Math.round(data.casWeight))}` : "None flown"}
        />
        <Figure
          label="Enemy supply cut"
          value={
            data.interdiction > 0 ? formatPercent(Math.round(data.interdiction * 100), 0) : "None"
          }
        />
      </dl>

      {data.recentActions.length > 0 && (
        <div className="mt-4 border-t border-card-border pt-3">
          <h4 className="text-body-sm font-semibold uppercase tracking-wide text-muted">
            Air and sea actions
          </h4>
          <ul className="mt-2 space-y-1.5 text-body-sm text-foreground">
            {data.recentActions.map((a, i) => (
              <li key={`${a.turn}-${a.regionName}-${a.kind ?? "surface"}-${i}`}>
                <span className="font-medium text-muted tabular-nums">T{a.turn}</span>{" "}
                {a.regionName}: {describeAction(a)}
                {a.sunk.length > 0 && (
                  <span className={toneText("loss")}> Lost: {a.sunk.join(", ")}.</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <p className="mt-3 text-body-sm text-muted">
        {data.marinesSustained
          ? "Your marines here are supplied across the water and fight at full strength."
          : "Too little sea control to supply your marines here. They fight as light infantry."}
      </p>
    </Card>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-card-border bg-background/50 p-3">
      <dt className="text-body-sm text-muted">{label}</dt>
      <dd className="mt-0.5 text-body font-semibold tabular-nums text-foreground">{value}</dd>
    </div>
  );
}

function describeAction(a: NavalAirPanelData["recentActions"][number]): string {
  switch (a.kind) {
    case "air":
      return `${a.winner} held the sky`;
    case "strike_naval":
      return `anti-ship strike, ${a.winner} prevailed`;
    case "strike_airbase":
      return `airfield strike, ${a.winner} prevailed`;
    default:
      return `${a.winner} held the water`;
  }
}
