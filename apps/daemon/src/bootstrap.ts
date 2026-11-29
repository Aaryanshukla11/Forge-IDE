import { StdinDaemonBootstrapSchema, type StdinDaemonBootstrap } from '@forge/protocol';

/**
 * Parses the single UTF-8 line bootstrap payload delivered on daemon startup.
 * Throws if malformed or missing required tokens.
 */
export function parseStdinBootstrap(rawInput: string): StdinDaemonBootstrap {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Empty daemon bootstrap payload');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err: unknown) {
    throw new Error(
      `Malformed JSON in bootstrap payload: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }

  return StdinDaemonBootstrapSchema.parse(parsed);
}
