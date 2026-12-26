### Constitutional systems and monarchy abolition

- Expanded `GovernmentType` and `ConstitutionalReformTarget` with `semiPresidential`, `semiConstitutionalMonarchy`, and `absoluteMonarchy` across core system tables, legislation schemas, and constitutional reform enactment (S#368).
- Tracked `monarchyAbolished` and `headOfStateMode` on `countryState` so abolishing a monarchy (including Japan, UK, Canada, Spain, and Sweden) transitions head-of-state mode cleanly to republican and restoring a monarchy clears it (S#187, S#124).
- Added a higher 75% supermajority threshold helper for adopting an `absoluteMonarchy` alongside the standard two-thirds constitutional reform threshold.
