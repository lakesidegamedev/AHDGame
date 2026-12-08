---
date: 2026-12-08
title: Streamlined corporation overview, unified notices, and full-width sectors table
summary: >-
  Consolidated corporation alerts into one notices box, cleaned up the masthead
  and Operations sidebar, moved Autopilot into CEO Office, and widened the
  Overview sectors table so desktop rows fit without sideways scrolling.
tags: [corporations, ui]
badges: [minor]
areas: [frontend]
---

## What changed

- **Unified corporation notices**: Antitrust orders, bond maturities, unpaid cash arrears, nationalization notices, government contract opportunities, and pending autopilot items now live in one scannable notices box instead of separate banners.
- **Cleaner masthead**: Removed the redundant Bulk pricing button, moved Shareholder resolutions into Ownership > Shares, and tucked Settings into the top-right identity row.
- **Simpler Overview**: Removed the Simple/Pro switch, the "What grows this corporation" block, and the duplicate Editorial stance panel (still on Media sector pages). Moved Autopilot controls into CEO Office with a quiet status pill in the masthead when enabled. Mobile and tablet viewports continue using the responsive masthead summary, collapsible sidebar sections, mobile sector cards below 768px, and progressive table columns at tablet widths.
- **Operations sidebar**: Replaced multi-line parentheticals with compact 1-line figures, tooltips, and a collapsed quality pillars toggle.
- **Full-width Sectors table**: Spans the full desktop width with uniform text-left / numeric-right alignment, compact 1-2 line Plants cells, and single-line Running / Sold figures with zero horizontal scrolling.
