import { MAX_NDJSON_FRAME_BYTES } from '@forge/protocol';

const NEWLINE_BYTE = 0x0a;
const CARRIAGE_RETURN_BYTE = 0x0d;

export type NdjsonFrameErrorCode = 'FRAME_TOO_LARGE' | 'INVALID_UTF8';

export class NdjsonFrameError extends Error {
  readonly code: NdjsonFrameErrorCode;

  constructor(code: NdjsonFrameErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'NdjsonFrameError';
    this.code = code;
  }
}

export interface NdjsonByteFramerOptions {
  maxFrameBytes?: number | undefined;
  onFrame: (rawLine: string, byteLength: number) => void;
  onError: (error: NdjsonFrameError) => void;
}

/**
 * Byte-oriented incremental NDJSON framer.
 *
 * Slices incoming raw `Buffer` streams exclusively on LF (`0x0A`) bytes before decoding UTF-8 so
 * multi-byte characters split across transport reads are never corrupted and each individual frame's
 * byte length is bounded independently of aggregate chunk size.
 */
export class NdjsonByteFramer {
  private readonly maxFrameBytes: number;
  private readonly onFrame: (rawLine: string, byteLength: number) => void;
  private readonly onError: (error: NdjsonFrameError) => void;
  private readonly decoder = new TextDecoder('utf-8', { fatal: true });
  private pendingChunks: Buffer[] = [];
  private pendingBytes = 0;
  private aborted = false;

  constructor(options: NdjsonByteFramerOptions) {
    this.maxFrameBytes = options.maxFrameBytes ?? MAX_NDJSON_FRAME_BYTES;
    this.onFrame = options.onFrame;
    this.onError = options.onError;
  }

  get bufferedBytes(): number {
    return this.pendingBytes;
  }

  get isAborted(): boolean {
    return this.aborted;
  }

  push(chunk: Buffer): boolean {
    if (this.aborted || chunk.length === 0) {
      return !this.aborted;
    }

    let offset = 0;
    while (offset < chunk.length) {
      const newlineIdx = chunk.indexOf(NEWLINE_BYTE, offset);
      if (newlineIdx === -1) {
        const remainder = offset === 0 ? chunk : chunk.subarray(offset);
        const totalPending = this.pendingBytes + remainder.length;
        if (totalPending > this.maxFrameBytes) {
          this.fail(
            new NdjsonFrameError(
              'FRAME_TOO_LARGE',
              `NDJSON incomplete frame exceeded maximum allowed size (${String(this.maxFrameBytes)} bytes)`,
            ),
          );
          return false;
        }
        // Copy partial remainder so pooled transport slab buffers are not retained across reads.
        this.pendingChunks.push(Buffer.from(remainder));
        this.pendingBytes = totalPending;
        break;
      }

      const segment = chunk.subarray(offset, newlineIdx);
      const wireFrameBytes = this.pendingBytes + segment.length;
      offset = newlineIdx + 1;

      if (wireFrameBytes > this.maxFrameBytes) {
        this.fail(
          new NdjsonFrameError(
            'FRAME_TOO_LARGE',
            `NDJSON frame exceeded maximum allowed size (${String(this.maxFrameBytes)} bytes)`,
          ),
        );
        return false;
      }

      let frameBuf: Buffer;
      if (this.pendingChunks.length === 0) {
        frameBuf = segment;
      } else {
        this.pendingChunks.push(segment);
        frameBuf = Buffer.concat(this.pendingChunks, wireFrameBytes);
        this.pendingChunks = [];
        this.pendingBytes = 0;
      }

      // Strip at most one trailing CR (`0x0D`) if framed with CRLF.
      if (frameBuf.length > 0 && frameBuf[frameBuf.length - 1] === CARRIAGE_RETURN_BYTE) {
        frameBuf = frameBuf.subarray(0, frameBuf.length - 1);
      }

      if (frameBuf.length === 0) {
        continue;
      }

      let decoded: string;
      try {
        decoded = this.decoder.decode(frameBuf);
      } catch (err: unknown) {
        this.fail(
          new NdjsonFrameError('INVALID_UTF8', 'Malformed UTF-8 byte sequence in NDJSON frame', {
            cause: err,
          }),
        );
        return false;
      }

      this.onFrame(decoded, frameBuf.length);
      if (this.hasAborted()) {
        return false;
      }
    }

    return !this.aborted;
  }

  private hasAborted(): boolean {
    return this.aborted;
  }

  dispose(): void {
    this.aborted = true;
    this.pendingChunks = [];
    this.pendingBytes = 0;
  }

  private fail(error: NdjsonFrameError): void {
    if (this.aborted) {
      return;
    }
    this.dispose();
    this.onError(error);
  }
}
