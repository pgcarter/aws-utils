---
'@bm8/aws-dynamodb-migrate': minor
---

Lock release is now ownership-aware and never masks a failed run.

- Each run stamps a unique `runId` on the lock row, and release deletes the lock
  only if that `runId` still matches. A run whose lock was cleared with
  `unlock --force` and re-taken by another run no longer deletes the newer run's
  lock; it leaves it in place and logs a warning. (#29)
- If a run fails and releasing the lock also fails, the original typed error
  (`MigrationFailedError`, `OutOfOrderError`, …) is what rejects; the release
  failure is logged. After a clean run, a release failure rejects with the new
  `LockReleaseError`, which points at `unlock --force` and carries the underlying
  error on `cause`. (#30)
