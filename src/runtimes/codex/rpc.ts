import { validateNativeResponse } from '../../core/requests/validation.js';
import { EventEmitter } from 'node:events';
import { homedir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';

export type RpcMessage = {
  id?: number | string;
  method?: string;
  params?: any;
  result?: any;
  error?: { code: number; message: string };
};
export class RpcError extends Error {
  constructor(
    public code: number,
    message: string,
  ) {
    super(message);
  }
}
/** Connect to the existing daemon; never create a second runtime. */
export class CodexRpc extends EventEmitter {
  version?: string;
  private socket?: WebSocket;
  private ready = false;
  private path?: string;
  // Large command output must never tear down the socket owning native requests.
  async history(method: 'thread/turns/list' | 'thread/read', params: unknown) {
    if (!this.connected || !this.path) throw Error('Codex is disconnected');
    const reader = new CodexRpc();
    try {
      await reader.connect(this.path);
      return await reader.call(method, params);
    } finally {
      await reader.close();
    }
  }
  private nextId = 0;
  private nativeRequests = new Map<string, RpcMessage>();
  private pending = new Map<
    number,
    { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  get connected() {
    return this.ready && this.socket?.readyState === WebSocket.OPEN;
  }
  async connect(
    socketPath = join(
      process.env.CODEX_HOME || join(homedir(), '.codex'),
      'app-server-control/app-server-control.sock',
    ),
  ) {
    if (this.socket) throw new Error('Already connected');
    const ws = new WebSocket(`ws+unix://${socketPath}:/`, {
      maxPayload: 32 * 1024 * 1024,
      handshakeTimeout: 5000,
    });
    this.socket = ws;
    this.path = socketPath;
    let fault: string | undefined;
    let alive = true;
    ws.on('pong', () => {
      alive = true;
    });
    const heartbeat = setInterval(() => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (!alive) {
        fault = 'heartbeat_timeout';
        ws.terminate();
        return;
      }
      alive = false;
      ws.ping();
    }, 30000);
    heartbeat.unref();
    ws.on('message', (raw) => {
      let message: RpcMessage;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        ws.close(1002);
        return;
      }
      if (message.method) {
        if (
          message.id !== undefined &&
          ['item/commandExecution/requestApproval', 'item/tool/requestUserInput'].includes(
            message.method,
          )
        )
          this.nativeRequests.set(JSON.stringify(message.id), message);
        if (message.method === 'serverRequest/resolved')
          this.nativeRequests.delete(JSON.stringify(message.params?.requestId));
        this.emit(message.id === undefined ? 'notification' : 'request', message);
        return;
      }
      const pending = this.pending.get(message.id as number);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id as number);
      message.error
        ? pending.reject(new RpcError(message.error.code, message.error.message))
        : pending.resolve(message.result);
    });
    ws.on('error', (e: NodeJS.ErrnoException) => {
      fault = e.code;
    }); // connect rejects; close rejects all in-flight requests
    ws.on('close', (code) => {
      clearInterval(heartbeat);
      this.ready = false;
      this.version = undefined;
      if (this.socket === ws) this.socket = undefined;
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(new Error('Codex disconnected; delivery may be unknown'));
      }
      this.pending.clear();
      this.nativeRequests.clear();
      this.emit('disconnected', { code, fault });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        ws.once('open', resolve);
        ws.once('error', reject);
      });
      const info = await this.request('initialize', {
        clientInfo: { name: 'pigeon', version: '0.1.0' },
        capabilities: { experimentalApi: true, requiredHumanApproval: true },
      });
      ws.send(JSON.stringify({ method: 'initialized' }));
      this.ready = true;
      this.version = /^(?:pigeon|codex[^/]*)\/([\d.]+)/.exec(info.userAgent || '')?.[1];
      return info;
    } catch (e) {
      ws.terminate();
      throw e;
    }
  }
  call(method: string, params: unknown, timeout = 15000): Promise<any> {
    if (!this.connected) return Promise.reject(new Error('Codex is disconnected'));
    return this.request(method, params, timeout);
  }
  private request(method: string, params: unknown, timeout = 15000): Promise<any> {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out; delivery may be unknown`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket!.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }
  send(message: RpcMessage) {
    if (!this.connected) throw new Error('Codex is disconnected');
    const response = message.method === undefined && Object.hasOwn(message, 'result');
    const key = JSON.stringify(message.id);
    if (response) {
      const request = this.nativeRequests.get(key);
      if (!request) throw Error('No pending native request on this connection');
      validateNativeResponse(request.method!, request.params, message.result);
    }
    this.socket!.send(JSON.stringify(message));
    if (response) this.nativeRequests.delete(key);
  }
  respond(id: string | number, result: unknown) {
    this.send({ id, result });
  }
  async close() {
    const ws = this.socket;
    if (!ws) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => ws.terminate(), 1000);
      ws.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.close();
    });
  }
}
