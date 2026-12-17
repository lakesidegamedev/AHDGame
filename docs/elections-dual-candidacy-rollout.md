# US dual candidacy rollout

The world-level `usDualCandidacyEnabled` setting defaults to false. The replacement
indexes are installed and verified during startup before the old candidate guard
is removed. A new world reset also leaves dual filing disabled.

After every older election and turn worker has stopped, use the established
world configuration procedure to set `usDualCandidacyEnabled` to true for the
current world. Verify the replacement candidate indexes and normal filing before
announcing availability. Turning the flag off blocks new pairs while preserving
the nomination cleanup for pairs already admitted.

The activation is a conditional update of the current `gameState` record: match
`_id: "current"` and the operator-verified world epoch, then set
`usDualCandidacyEnabled` to `true`. Treat a non-match as a changed world and stop.
Use the same world-identity condition to set the flag to `false` before rollback.

Before rolling back to code that does not understand dual candidacy, turn the flag
off, end or withdraw every remaining concurrent pair, and verify that no character
has two active candidacies. Drain the new workers before starting old workers.
The old single-candidacy index cannot be recreated while any such pair remains.
An old worker must never resolve elections while a pair exists.
