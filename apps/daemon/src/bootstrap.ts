import { StdinDaemonBootstrapSchema, type StdinDaemonBootstrap } from '@forge/protocol';
import type { Readable } from 'node:stream';

const MAX_BOOTSTRAP_BYTES = 64 * 1024;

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

/**
 * Reads a single UTF-8 JSON bootstrap line from stdin (or custom stream),
 * validates it strictly against StdinDaemonBootstrapSchema, and discards the raw buffer.
 */
export function readStdinBootstrap(
  stream: Readable = process.stdin,
  timeoutMs = 5000,
): Promise<StdinDaemonBootstrap> {
  return new Promise((resolve, reject) => {
    let rawBuffer = '';
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      stream.removeListener('data', onData);
      stream.removeListener('end', onEnd);
      stream.removeListener('error', onError);
      stream.pause();
      rawBuffer = '';
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const finishWithLine = (line: string) => {
      if (settled) return;
      settled = true;
      try {
        const parsed = parseStdinBootstrap(line);
        cleanup();
        resolve(parsed);
      } catch (err: unknown) {
        cleanup();
        reject(err instanceof Error ? err : new Error(String(err), { cause: err }));
      }
    };

    const timer = setTimeout(() => {
      fail(new Error(`Timed out waiting for daemon stdin bootstrap after ${String(timeoutMs)}ms`));
    }, timeoutMs);

    const onData = (chunk: Buffer | string) => {
      const piece = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      rawBuffer += piece;

      if (Buffer.byteLength(rawBuffer, 'utf8') > MAX_BOOTSTRAP_BYTES) {
        fail(new Error('Daemon stdin bootstrap payload exceeded 64 KiB limit'));
        return;
      }

      const newlineIdx = rawBuffer.indexOf('\n');
      if (newlineIdx !== -1) {
        const firstLine = rawBuffer.slice(0, newlineIdx);
        finishWithLine(firstLine);
      }
    };

    const onEnd = () => {
      finishWithLine(rawBuffer);
    };

    const onError = (err: Error) => {
      fail(err);
    };

    stream.on('data', onData);
    stream.on('end', onEnd);
    stream.on('error', onError);
  });
}
