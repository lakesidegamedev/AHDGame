import { Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts";
import type { ContractorStanding } from "@/lib/governmentContracts/types";

function formatCompactContractValue(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000_000) return `${(value / 1_000_000_000).toFixed(1)}B`;
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  return value.toLocaleString();
}

export default function ContractorShareChart({
  contractors,
}: {
  contractors: ContractorStanding[];
}) {
  return (
    <div className="rounded-xl border border-card-border bg-card p-4">
      <h3 className="mb-2 font-semibold text-foreground">Contractor share (pie)</h3>
      <ResponsiveContainer width="100%" height={260}>
        <PieChart>
          <Pie
            data={contractors}
            dataKey="value"
            nameKey="name"
            cx="50%"
            cy="50%"
            outerRadius={90}
            label={(props: { value?: number }) => formatCompactContractValue(props.value ?? 0)}
          >
            {contractors.map((_, i) => (
              <Cell
                key={i}
                fill={
                  [
                    "#3b82f6",
                    "#10b981",
                    "#f59e0b",
                    "#ef4444",
                    "#8b5cf6",
                    "#ec4899",
                    "#14b8a6",
                    "#f97316",
                    "#6366f1",
                    "#84cc16",
                  ][i % 10]
                }
              />
            ))}
          </Pie>
          <Tooltip formatter={(value: unknown) => formatCompactContractValue(Number(value))} />
          <Legend />
        </PieChart>
      </ResponsiveContainer>
    </div>
  );
}
