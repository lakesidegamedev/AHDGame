import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { AwardedBoardSummary } from "@/lib/governmentContracts/types";

export default function AwardedValueChart({ awards }: { awards: AwardedBoardSummary["awards"] }) {
  return (
    <div className="rounded-xl border border-card-border bg-card p-4">
      <h3 className="mb-2 font-semibold text-foreground">Awarded value over time (line)</h3>
      <ResponsiveContainer width="100%" height={260}>
        <LineChart data={awards}>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis dataKey="turn" />
          <YAxis />
          <Tooltip />
          <Line type="monotone" dataKey="value" stroke="#3b82f6" />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
