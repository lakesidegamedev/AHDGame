---
date: 2026-12-08
title: Streamline CEO Office, multi-sector capacity building, internal supply placement, and cash flow
summary: >-
  Redesigns the CEO Office Operations table and multi-sector capacity builder, fixes 0% sold for
  internal-supply sectors across all pages, surfaces union offers in corporation notices, splits
  internal supply flows into Commodities, and cleans up the Cash flow and private Overview layouts.
tags: [corporations, ui]
badges: [minor]
areas: [fullstack]
---

## What changed

- Removed the unused section jump buttons at the top of the CEO Office tab while keeping Governance at the bottom.
- Compacted the Internal supply policy bar inside the CEO Office and moved the Internal supply commodity flows table into Operations > Commodities.
- Fixed internal-supply sectors showing red 0% sold across Overview, Sectors, CEO Operations, and Sector Detail by judging placement from external sales plus internal deliveries.
- Redesigned the CEO Operations table with compact plant counts, constantly visible Output, Price, Wage, and Build columns on desktop, row checkboxes, a streamlined single-action bulk bar, and a direct multi-sector Build capacity picker.
- Surfaced active union disputes, pending mediation, and unanswered union offers inside the top Corporation Notices panel and simplified Industrial relations cards.
- Grouped the Cash flow tab into Operating, Investing, and Financing activities alongside a Cash position summary card, removed the corporate group card from Cash flow and Balance sheet, and removed the empty financial void on private corporation Overview pages for outsiders.
