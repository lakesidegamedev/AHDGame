---
date: 2026-12-09
title: Investor view: board explanations and dividend yield
summary: >-
  Company pages, the board tab and the stock list now answer what a share pays,
  when the board changes, and what the board actually does. Board holders are
  named, election timing is shown, and every board section carries a plain
  explanation.
tags: [corporations, stocks, ui]
badges: [minor]
areas: [frontend, backend]
---

## What changed

### Board tab

- Every holder row shows a real name: a character, a company, an imperial character, or a non-player party. Candidates show the character name.
- A "Voting shareholders" list shows each holder, their shares, and their voting power.
- A company's shares are one register row, so its CEO casts that vote. A vote records every holding the player controls: their own shares and each company they run.
- Each seat shows the turn its term ends. The elections section shows which seats are open now, the next term expiry turn, and how many turns away it is.
- One ballot per seat. Vacant seats accept candidates, and a vote lands on the seat it belongs to.
- A "What the board does" card at the top of the tab, in plain sentences.
- A "?" next to every board section heading explains what the section is, what the player can do there, and why it matters.

### Corporation page

- The investor ticket shows the dividend per share at the current rate, the last real payout per share, the yield per turn, and the next board election turn.
- The per-share figure divides the same pool the income statement reports by the same share basis the turn uses to pay holders.
- The charts tab can plot the cash one share earned each turn.

### Stock market list

- Each share price shows its dividend yield per turn, or "No dividend" when the company pays none.

---

instructions">
Unreleased changelog note for the investor view, board explanations and dividend yield change. Player-facing copy uses no em or en dashes.
