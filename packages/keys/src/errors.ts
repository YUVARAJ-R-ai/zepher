import { LockBusyError } from '@zepher/core/dist/atomic.js';

/** Exit code per problem. Part of the public interface: see docs/os-rise-integration.md. */
export const EXIT_CODES = {
  unexpected: 1,
  usage: 2,
  not_set_up: 3,
  locked: 4,
  not_found: 5,
  damaged: 6,
  not_allowed: 7,
  busy: 8,
  newer_version: 9,
  already_exists: 10,
  keyring_unavailable: 11,
  wrong_password: 12
} as const;

export type KeyErrorCode = keyof typeof EXIT_CODES;

/** Every message is written by us and may name keys and files, but never holds a value. */
export class KeyError extends Error {
  constructor(readonly code: KeyErrorCode, message: string) {
    super(message);
  }
}

/** Other errors can quote file content (JSON.parse does), so their text is dropped. */
export function toKeyError(err: unknown): KeyError {
  if (err instanceof KeyError) return err;
  if (err instanceof LockBusyError) return new KeyError('busy', err.message);
  const code = (err as { code?: unknown } | undefined)?.code;
  if (code === 'ENOSPC') return new KeyError('unexpected', 'The disk is full. Nothing was changed. Free some space and try again.');
  if (code === 'EACCES' || code === 'EPERM') return new KeyError('unexpected', 'No permission to read or write a file Zepher needs. Nothing was changed.');
  return new KeyError('unexpected', `Something unexpected went wrong${typeof code === 'string' ? ` (${code})` : ''}. Nothing was printed, to keep your keys safe.`);
}
