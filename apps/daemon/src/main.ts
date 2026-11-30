import { ForgeDaemonRuntime } from './daemon-runtime.js';

async function main(): Promise<void> {
  const runtime = new ForgeDaemonRuntime({
    installSignalHandlers: true,
    onSignalShutdown: () => {
      process.exitCode = 0;
    },
  });

  try {
    await runtime.startFromStdin(process.stdin);
    // Signal parent launcher cleanly on stdout that pipe and RPCs are ready (without leaking secrets)
    process.stdout.write(`${JSON.stringify({ ready: true })}\n`);
  } catch (err: unknown) {
    await runtime.shutdown().catch(() => undefined);
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`Forge daemon failed to start: ${message}\n`);
    process.exitCode = 1;
  }
}

void main();
