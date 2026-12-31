---
date: 2026-12-30
title: Producers in a short home market can ask a higher price
summary: >-
  An automatic producer price now responds to unfilled demand in the producer's
  own country, not only to the world market.
tags: [economy]
badges: [patch]
areas: [backend]
---

A producer that sells on the world market sets its automatic asking price from the
world price, so a site in a country whose own buyers are going unfilled kept asking
the world price while domestic buyers were paying far more. When such a site sold
out, the automatic price now reads both the world market and its home country's
unfilled demand, and steps up towards the higher of the two, within the same price
ceiling. The change applies only while the site is selling out and never moves a
manual or cost-plus price.
