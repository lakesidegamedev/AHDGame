export function gameHref(word: string) {
  if (!word.startsWith("https://")) return;
  try {
    const url = new URL(word);
    if (
      url.username ||
      url.password ||
      url.port ||
      !["ahousedividedgame.com", "www.ahousedividedgame.com"].includes(url.hostname)
    )
      return;
    if (url.pathname.startsWith("//") || word.includes("\\")) return;
    if (url.pathname.toLowerCase().includes("%2f") || url.pathname.toLowerCase().includes("%5c"))
      return;
    const section = url.pathname.split("/")[1];
    if (
      ![
        "actions",
        "character",
        "congress",
        "corporation",
        "corporations",
        "country",
        "elections",
        "news",
        "notifications",
        "parties",
        "politician",
        "portfolio",
        "profile",
        "state",
        "stockmarket",
        "wiki",
        "world",
      ].includes(section)
    )
      return;
    const path = url.pathname + url.search + url.hash;
    return path.length <= 300 ? path : undefined;
  } catch {
    return;
  }
}
