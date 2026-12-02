import { startPosixProcessSupervisor } from './process';
import { runPythonOperation } from './runtime';
import type { PythonRunnerRequest, PythonRunnerResponse } from '../../shared/pythonRuntime';

if (process.argv[2] === '--python-process-supervisor') {
  startPosixProcessSupervisor();
} else {
  const reportFatal = (label: string, error: unknown) => {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`[PythonRuntime] ${label}: ${detail}\n`);
    process.exit(1);
  };
  process.on('uncaughtException', error => reportFatal('Uncaught runner exception', error));
  process.on('unhandledRejection', reason => reportFatal('Unhandled runner rejection', reason));

  process.env.ZHIYUAN_PYTHON_RUNNER_ENTRY = process.argv[1];
  const controller = new AbortController();
  let started = false;
  process.on('disconnect', () => {
    controller.abort(new Error('The application closed.'));
  });
  process.on('message', (message: PythonRunnerRequest | { cancel: true }) => {
    if ('cancel' in message) {
      controller.abort(new Error('Python operation cancelled.'));
      return;
    }
    if (started) return;
    started = true;
    void runPythonOperation(message, controller.signal).then(
      result => finish({ success: true, result }),
      error =>
        finish({ success: false, error: error instanceof Error ? error.message : String(error) }),
    );
    function finish(result: PythonRunnerResponse) {
      if (!process.connected || !process.send) return;
      try {
        process.send(result, err => {
          if (err) {
            process.stderr.write(
              `[PythonRuntime] Failed to send IPC response: ${err instanceof Error ? err.message : String(err)}\n`,
            );
            process.exitCode = 1;
          }
          if (process.connected) process.disconnect();
        });
      } catch (err) {
        process.stderr.write(
          `[PythonRuntime] Failed to send IPC response: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        process.exitCode = 1;
        if (process.connected) process.disconnect();
      }
    }
  });
}
