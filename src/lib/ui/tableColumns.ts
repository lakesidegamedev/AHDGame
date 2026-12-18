export type TableColumnBreakpoint = "sm" | "md" | "lg" | "xl";

/** Responsive hide class for a table column unless it is the active sort column. */
export function sortableColumnClass(
  activeSort: boolean,
  breakpoint: TableColumnBreakpoint
): string {
  if (activeSort) return "";
  switch (breakpoint) {
    case "sm":
      return "hidden sm:table-cell";
    case "md":
      return "hidden md:table-cell";
    case "lg":
      return "hidden lg:table-cell";
    case "xl":
      return "hidden xl:table-cell";
  }
}
