# Constraints


## [2026-12-28T19:47:40.530Z]
Damaged state files (skill list, asset list, hooks) must raise an error. Never read them as empty, because the next save would wipe them.
