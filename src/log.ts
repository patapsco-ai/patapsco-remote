export interface LogSink {
  appendLine(line: string): void;
}

let sink: LogSink | undefined;

export function setLogSink(next: LogSink | undefined): void {
  sink = next;
}

function timestamp(): string {
  return new Date().toISOString();
}

export function info(msg: string): void {
  sink?.appendLine(`${timestamp()} [INFO] ${msg}`);
}

export function warn(msg: string): void {
  sink?.appendLine(`${timestamp()} [WARN] ${msg}`);
}

export function error(msg: string, err?: unknown): void {
  const detail = err instanceof Error ? `: ${err.message}` : err ? `: ${String(err)}` : '';
  sink?.appendLine(`${timestamp()} [ERROR] ${msg}${detail}`);
}

export function debug(msg: string): void {
  sink?.appendLine(`${timestamp()} [DEBUG] ${msg}`);
}
