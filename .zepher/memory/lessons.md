# Lessons Learned


## [2026-12-28T19:47:40.730Z]
Git passes GIT_DIR to commit hooks, so tests that call git would change the real repository. vitest.global-setup.ts removes all GIT_ variables.
