---
date: 2026-12-29
title: Career history keeps the country where each office was held
summary: After a character moves to another country, past offices and their parties now keep the title and party of the country where they were held instead of being relabelled for the character's current country.
tags: [bugfix, profile]
badges: [patch]
areas: [frontend]
---

## What changed

- Profile, character and retired character pages now title each career history office for the country where that office was held, rather than the character's current country. A former Canadian Prime Minister who later moves to the United States keeps "Prime Minister of Canada" and "Government House Leader" on their record.
- Party names on career events now resolve against the event's own party country, so an office held for the Conservative Party of Canada shows the party name instead of a raw party number.
- New Prime Minister appointments now record the appointment's party country and full office title at the time of appointment.
