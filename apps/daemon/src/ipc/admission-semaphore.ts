export interface PermitGrant {
  release(): void;
}

/**
 * Non-blocking server-wide admission semaphore capping total concurrent in-flight IPC requests
 * across all connected sessions. Permits are idempotently guarded so double-release is impossible.
 */
export class AdmissionSemaphore {
  private active = 0;

  constructor(readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new RangeError(
        `AdmissionSemaphore capacity must be a positive integer, got ${String(capacity)}`,
      );
    }
  }

  get inFlightCount(): number {
    return this.active;
  }

  tryAcquire(): PermitGrant | null {
    if (this.active >= this.capacity) {
      return null;
    }

    this.active += 1;
    let released = false;
    return {
      release: () => {
        if (released) {
          return;
        }
        released = true;
        this.active = Math.max(0, this.active - 1);
      },
    };
  }
}
