---
date: 2026-12-10
title: Staff menu stays on top of the country switcher
summary: Navbar menus open in a layer above every other menu, so Control Panel and the other staff links are no longer hidden behind the country switcher.
tags: [ui, staff]
badges: [patch]
areas: [frontend]
---

## Developer notes

- `NavDropdownShell` now renders its panel through `AnchoredDropdownPanel` (portaled to
  `document.body`, fixed, `z-[70]`) instead of an absolute `z-50` child of the sticky
  navbar, which sat below sibling portals such as the country switcher.
- `useClickOutside` gained `alsoInside`, so a portaled panel still counts as inside and
  clicks in it no longer close themselves.
- `AnchoredDropdownPanel` gained the `w-52`/`w-56` widths used by the navbar menus.
- Regression test asserts the open Staff panel is a direct child of `document.body`.
