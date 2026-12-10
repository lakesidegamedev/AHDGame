export function WorldNavBadge({
  count,
  placement = "row",
}: {
  count?: number;
  placement?: "row" | "tab";
}) {
  if (!count || count <= 0) return null;
  return (
    <span
      className={`${
        placement === "tab" ? "ml-1.5" : "ml-auto"
      } inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-error px-1 text-[10px] font-semibold leading-none tabular-nums text-white`}
      aria-label={`${count} need your response`}
    >
      {count > 9 ? "9+" : count}
    </span>
  );
}
