/** A destination may appear several times in one menu, including via its redirect. */
export function pageAlertCounter(alerts: ReadonlyArray<{ page: string }>, companyPage?: string) {
  const counts = new Map<string, number>();
  for (const { page } of alerts) counts.set(page, (counts.get(page) ?? 0) + 1);

  return (hrefs: readonly (string | undefined)[]) => {
    const pages = new Set<string>();
    for (const href of hrefs) {
      if (!href) continue;
      const path = href.split(/[?#]/, 1)[0];
      if (path === "/api/corporations/mine" && companyPage) pages.add(companyPage);
      else pages.add(path);
    }
    let count = 0;
    for (const page of pages) count += counts.get(page) ?? 0;
    return count;
  };
}
