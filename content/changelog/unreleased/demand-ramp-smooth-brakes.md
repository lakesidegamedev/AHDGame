---
date: 2026-12-05
title: Smooth demand-scale ramp brakes during broad disinflation
summary: Tapers demand-scale ramp glide smoothly below the 0.5 tripwire line, relaxes the extraction utilization brake floor to 0.82, and widens the tail-price deadband when median prices are flat or falling.
tags: [economy, market, demand-ramp]
badges: [patch]
areas: [engine]
---

The M4 demand-scale ramp now tapers its optional glide-above-capacity blend smoothly as mild brake heat builds instead of snapping abruptly to zero on any non-zero heat, while still snapping cleanly to zero at or above the 0.5 tripwire threshold. The extraction utilization brake and plateau gate floor now align at 0.82 (down from 0.90 and 0.88) so healthy extraction markets no longer stall the glidepath, and single-sector p90 price drift uses a wider deadband (+15% instead of +5%) during broad disinflation (when median commodity prices are flat or falling) while preserving full inflation braking whenever median prices rise or tail prices spike sharply.
