import { Injectable, signal } from '@angular/core';

export interface McpBridgeCommand {
  id: string;
  method: string;
  params: Record<string, unknown>;
}

export interface McpBridgeReply {
  result?: unknown;
  error?: { code: string; message: string };
}

export type McpCommandHandler = (method: string, params: Record<string, unknown>) => Promise<unknown>;

@Injectable({ providedIn: 'root' })
export class McpBridgeClient {
  readonly connected = signal(false);
  readonly statusMessage = signal('');
  private readonly baseUrl = 'http://127.0.0.1:18765';
  private token = '';
  private sessionId: string | null = null;
  private mode: 'read-only' | 'read-write' = 'read-only';
  private handler: McpCommandHandler | null = null;
  private controller: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;
  private readonly instanceId = crypto.randomUUID();

  connect(token: string, mode: 'read-only' | 'read-write', handler: McpCommandHandler): void {
    this.disconnect();
    if (token.length < 32) {
      this.statusMessage.set('Invalid MCP token.');
      return;
    }
    this.token = token;
    this.mode = mode;
    this.handler = handler;
    this.controller = new AbortController();
    this.loopPromise = this.run(this.controller.signal);
  }

  async setMode(mode: 'read-only' | 'read-write'): Promise<void> {
    this.mode = mode;
    if (this.sessionId) {
      await this.post('/bridge/heartbeat', { sessionId: this.sessionId, mode }).then(() => undefined);
    }
  }

  disconnect(): void {
    if (this.sessionId) {
      void this.post('/bridge/disconnect', { sessionId: this.sessionId }, true).catch(() => undefined);
    }
    this.controller?.abort();
    this.controller = null;
    this.sessionId = null;
    this.handler = null;
    this.connected.set(false);
    this.statusMessage.set('Disconnected');
  }

  private async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        if (!this.sessionId) await this.register(signal);
        this.connected.set(true);
        this.statusMessage.set('Connected');
        const command = await this.poll(signal);
        if (command) await this.execute(command);
        await this.heartbeat(signal);
      } catch (error) {
        if (signal.aborted) break;
        this.connected.set(false);
        this.statusMessage.set(error instanceof Error ? error.message : 'Bridge connection failed.');
        this.sessionId = null;
        await delay(1200, signal);
      }
    }
    this.connected.set(false);
  }

  private async register(signal: AbortSignal): Promise<void> {
    const data = (await this.post(
      '/bridge/register',
      {
        instanceId: this.getInstanceId(),
        mode: this.mode,
      },
      false,
      signal,
    )) as { sessionId?: unknown };
    if (typeof data.sessionId !== 'string')
      throw new Error('MCP bridge registration returned no session ID.');
    this.sessionId = data.sessionId;
  }

  private async poll(signal: AbortSignal): Promise<McpBridgeCommand | null> {
    const url = new URL('/bridge/poll', this.baseUrl);
    url.searchParams.set('sessionId', this.sessionId ?? '');
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${this.token}` },
      signal,
    });
    if (response.status === 204) return null;
    const value = (await parseResponse(response)) as Partial<McpBridgeCommand>;
    if (typeof value.id !== 'string' || typeof value.method !== 'string' || !isRecord(value.params)) {
      throw new Error('MCP bridge sent an invalid command.');
    }
    return value as McpBridgeCommand;
  }

  private async execute(command: McpBridgeCommand): Promise<void> {
    let heartbeatInFlight = false;
    const heartbeatTimer = setInterval(() => {
      if (!this.sessionId || heartbeatInFlight) return;
      heartbeatInFlight = true;
      void this.heartbeat()
        .catch((error: unknown) => {
          if (this.sessionId) {
            this.connected.set(false);
            this.statusMessage.set(error instanceof Error ? error.message : 'Bridge heartbeat failed.');
          }
        })
        .finally(() => {
          heartbeatInFlight = false;
        });
    }, 5_000);
    try {
      if (!this.handler) throw new Error('MCP command handler is not available.');
      const result = await this.handler(command.method, command.params);
      await this.post('/bridge/reply', { sessionId: this.sessionId, requestId: command.id, result });
    } catch (error) {
      await this.post('/bridge/reply', {
        sessionId: this.sessionId,
        requestId: command.id,
        error: {
          code:
            error instanceof Error && 'code' in error
              ? String((error as Error & { code: unknown }).code)
              : 'LAE_COMMAND_FAILED',
          message: error instanceof Error ? error.message : 'LAE rejected the command.',
        },
      }).catch(() => undefined);
    } finally {
      clearInterval(heartbeatTimer);
    }
  }

  private async heartbeat(signal?: AbortSignal): Promise<void> {
    if (!this.sessionId) return;
    await this.post('/bridge/heartbeat', { sessionId: this.sessionId, mode: this.mode }, false, signal);
  }

  private async post(
    path: string,
    body: Record<string, unknown>,
    allowDisconnected = false,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const url = new URL(path, this.baseUrl);
    if (typeof body['sessionId'] === 'string') url.searchParams.set('sessionId', body['sessionId']);
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
    if (allowDisconnected && (response.status === 404 || response.status === 401)) return null;
    return parseResponse(response);
  }

  private getInstanceId(): string {
    return this.instanceId;
  }
}

async function parseResponse(response: Response): Promise<unknown> {
  let value: unknown;
  try {
    value = response.status === 204 ? null : await response.json();
  } catch {
    value = null;
  }
  if (!response.ok) {
    const record = isRecord(value) ? value : {};
    throw new Error(
      typeof record['message'] === 'string' ? record['message'] : `MCP bridge HTTP ${response.status}.`,
    );
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener('abort', finish, { once: true });
  });
}
