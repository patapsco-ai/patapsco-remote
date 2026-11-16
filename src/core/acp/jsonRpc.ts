export interface JsonRpcTransport {
  send(payload: string): void;
  onMessage(cb: (payload: string) => void): void;
  onClose(cb: (err?: Error) => void): void;
  close(): void;
}

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export type RequestHandler = (params: unknown, id?: unknown) => Promise<unknown> | unknown;
export type NotificationHandler = (params: unknown) => void;

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  method: string;
}

export class RpcError extends Error {
  constructor(readonly code: number, message: string, readonly data?: unknown) {
    super(message);
    this.name = 'RpcError';
  }
}

const PARSE_ERROR = -32700;
const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;

export class JsonRpcPeer {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly requests = new Map<string, RequestHandler>();
  private readonly notifications = new Map<string, NotificationHandler>();
  private orphan?: (msg: Record<string, unknown>) => void;
  private closed?: Error;

  constructor(
    private readonly transport: JsonRpcTransport,
    private readonly onProtocolError?: (message: string) => void,
  ) {
    transport.onMessage((payload) => this.receive(payload));
    transport.onClose((err) => this.fail(err ?? new Error('transport closed')));
  }

  handle(method: string, handler: RequestHandler): void {
    this.requests.set(method, handler);
  }

  notify(method: string, handler: NotificationHandler): void {
    this.notifications.set(method, handler);
  }

  /** Replies to requests this peer never sent (a gateway's own prompt ending). */
  onOrphanResponse(cb: (msg: Record<string, unknown>) => void): void {
    this.orphan = cb;
  }

  respond(id: unknown, result?: unknown, error?: JsonRpcError): void {
    this.reply(id, result, error);
  }

  request<T>(method: string, params?: unknown): Promise<T> {
    if (this.closed) return Promise.reject(this.closed);
    const id = this.nextId++;
    const promise = new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, method });
    });
    this.transport.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    return promise;
  }

  send(method: string, params?: unknown): void {
    if (this.closed) return;
    this.transport.send(JSON.stringify({ jsonrpc: '2.0', method, params }));
  }

  close(): void {
    this.transport.close();
    this.fail(new Error('closed locally'));
  }

  private fail(err: Error): void {
    if (this.closed) return;
    this.closed = err;
    for (const [, p] of this.pending) {
      p.reject(new Error(`${p.method}: ${err.message}`));
    }
    this.pending.clear();
  }

  private receive(payload: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(payload) as Record<string, unknown>;
    } catch {
      this.onProtocolError?.(`unparseable JSON-RPC frame: ${payload.slice(0, 120)}`);
      return;
    }
    if (Array.isArray(msg)) {
      for (const one of msg) this.receive(JSON.stringify(one));
      return;
    }

    const id = msg.id;
    if (typeof msg.method === 'string') {
      void this.dispatch(msg.method, msg.params, id);
      return;
    }
    const pending = typeof id === 'number' ? this.pending.get(id) : undefined;
    if (!pending) {
      if (this.orphan) this.orphan(msg);
      else this.onProtocolError?.(typeof id === 'number' ? `response for unknown id ${id}` : 'response with no usable id');
      return;
    }
    this.pending.delete(id as number);
    if (msg.error) {
      const e = msg.error as JsonRpcError;
      pending.reject(new RpcError(e?.code ?? INTERNAL_ERROR, e?.message || 'rpc error', e?.data));
      return;
    }
    pending.resolve(msg.result);
  }

  private async dispatch(method: string, params: unknown, id: unknown): Promise<void> {
    if (id === undefined || id === null) {
      const handler = this.notifications.get(method);
      if (!handler) { this.onProtocolError?.(`unhandled notification ${method}`); return; }
      try { handler(params); }
      catch (err) { this.onProtocolError?.(`notification ${method} threw: ${describe(err)}`); }
      return;
    }
    const handler = this.requests.get(method);
    if (!handler) {
      this.reply(id, undefined, { code: METHOD_NOT_FOUND, message: `method not found: ${method}` });
      return;
    }
    try {
      this.reply(id, await handler(params, id));
    } catch (err) {
      const code = err instanceof RpcError ? err.code : INTERNAL_ERROR;
      this.reply(id, undefined, { code, message: describe(err) });
    }
  }

  private reply(id: unknown, result?: unknown, error?: JsonRpcError): void {
    if (this.closed) return;
    this.transport.send(JSON.stringify(error
      ? { jsonrpc: '2.0', id, error }
      : { jsonrpc: '2.0', id, result: result ?? null }));
  }
}

function describe(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const RPC_PARSE_ERROR = PARSE_ERROR;
