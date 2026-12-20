---
date: 2026-12-20
title: Header search results open on the first click
summary: Clicking a suggestion in the header search dropdown now opens that page instead of the dropdown closing and dropping the click.
tags: [search, navigation]
badges: [patch]
areas: [frontend]
---

## Developer notes

- The portaled UniversalSearch results panel is marked with a DOM attribute that the navbar outside-click handlers ignore. On the mobile dock layout the outside-click handler unmounted the search on mousedown, so the click never reached the result button.
