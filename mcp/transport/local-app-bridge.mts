import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

export interface BridgeError extends Error {
  code: string;
  details?: Record<string, unknown>;
}

interface AppSession {
  id: string;
  instanceId: string;
  mode: 'read-only' | 'read-write';
  origin: string;
  queue: BridgeMessage[];
  poll: ((message: BridgeMessage | null) => void) | null;
  lastSeen: number;
}

interface BridgeMessage {
  id: string;
  method: string;
  params: Record<string, unknown>;
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: BridgeError) => void;
  timer: ReturnType<typeof setTimeout>;
  sessionId: string;
}

function bridgeError(code: string, message: string, details?: Record<string, unknown>): BridgeError {
  return Object.assign(new Error(message), { code, ...(details ? { details } : {}) });
}

export class LocalAppBridge {
  readonly port: number;
  private readonly token: string;
  private readonly allowedOrigins: Set<string>;
  private server: Server | null = null;
  private readonly sessions = new Map<string, AppSession>();
  private readonly pending = new Map<string, PendingCall>();

  constructor(options: { token: string; port: number; allowedOrigins: string[] }) {
    this.token = options.token;
    this.port = options.port;
    this.allowedOrigins = new Set(options.allowedOrigins);
  }

  async start(): Promise<void> {
    if (!Number.isInteger(this.port) || this.port < 1024 || this.port > 65535) {
      throw new Error('LAE_MCP_BRIDGE_PORT must be a TCP port between 1024 and 65535.');
    }
    this.server = createServer((request, response) => void this.handleHttp(request, response));
    await new Promise<void>((resolve, reject) => {
      this.server?.once('error', reject);
      this.server?.listen(this.port, '127.0.0.1', () => resolve());
    });
  }

  status(): {
    bridge: { host: string; port: number; tokenConfigured: boolean };
    instances: Array<{ instanceId: string; mode: string; lastSeen: string }>;
  } {
    this.expireSessions();
    return {
      bridge: { host: '127.0.0.1', port: this.port, tokenConfigured: this.token.length >= 32 },
      instances: [...this.sessions.values()].map(({ instanceId, mode, lastSeen }) => ({
        instanceId,
        mode,
        lastSeen: new Date(lastSeen).toISOString(),
      })),
    };
  }

  async request<T>(method: string, params: Record<string, unknown>, write: boolean): Promise<T> {
    this.expireSessions();
    if (this.token.length < 32) {
      throw bridgeError(
        'LAE_MCP_NOT_CONFIGURED',
        'Set LAE_MCP_TOKEN to a random secret of at least 32 characters.',
      );
    }
    const requestedInstance = typeof params['instanceId'] === 'string' ? params['instanceId'] : undefined;
    const sessions = [...this.sessions.values()].filter(
      (session) => !requestedInstance || session.instanceId === requestedInstance,
    );
    if (sessions.length === 0) {
      throw bridgeError(
        'LAE_APP_UNAVAILABLE',
        requestedInstance
          ? 'The requested LAE instance is not connected.'
          : 'No LAE instance is connected. Enable MCP access in LAE Preferences and keep the application open.',
      );
    }
    if (sessions.length > 1) {
      throw bridgeError(
        'LAE_INSTANCE_AMBIGUOUS',
        'More than one LAE instance is connected. Pass instanceId from lae_get_status.',
        { instanceIds: sessions.map((session) => session.instanceId) },
      );
    }
    const session = sessions[0]!;
    if (write && session.mode !== 'read-write') {
      throw bridgeError('LAE_READ_ONLY', 'This LAE instance is in read-only MCP mode.');
    }
    const id = randomUUID();
    const message = { id, method, params: stripInstanceId(params) };
    session.lastSeen = Date.now();
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(bridgeError('LAE_TIMEOUT', 'LAE did not answer the command within 120 seconds.'));
      }, 120_000);
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject, timer, sessionId: session.id });
      if (session.poll) {
        const poll = session.poll;
        session.poll = null;
        poll(message);
      } else {
        session.queue.push(message);
      }
    });
  }

  async close(): Promise<void> {
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(bridgeError('LAE_CONNECTION_CLOSED', 'The MCP bridge is shutting down.'));
    }
    this.pending.clear();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()) ?? resolve());
  }

  private async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const origin = request.headers.origin ?? 'null';
    if (!this.allowedOrigins.has(origin)) {
      sendJson(response, 403, { code: 'ORIGIN_DENIED', message: 'Origin is not allowed.' });
      return;
    }
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
    response.setHeader('Access-Control-Max-Age', '300');
    if (request.method === 'OPTIONS') {
      response.writeHead(204).end();
      return;
    }
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === '/health') {
      sendJson(response, 200, { ok: true, server: 'light-after-effect-mcp' });
      return;
    }
    if (!this.authorized(request)) {
      sendJson(response, 401, { code: 'UNAUTHORIZED', message: 'Valid LAE MCP bearer token required.' });
      return;
    }
    try {
      if (request.method === 'POST' && url.pathname === '/bridge/register') {
        const body = await readBody(request);
        const instanceId = stringField(body, 'instanceId', 128);
        const mode = body['mode'];
        if (mode !== 'read-only' && mode !== 'read-write')
          throw bridgeError('INVALID_MODE', 'MCP mode must be read-only or read-write.');
        const id = randomUUID();
        this.sessions.set(id, { id, instanceId, mode, origin, queue: [], poll: null, lastSeen: Date.now() });
        sendJson(response, 201, { sessionId: id });
        return;
      }
      const sessionId = url.searchParams.get('sessionId') ?? '';
      const session = this.sessions.get(sessionId);
      if (!session || session.origin !== origin)
        throw bridgeError('LAE_SESSION_NOT_FOUND', 'The bridge session is no longer available.');
      session.lastSeen = Date.now();
      if (request.method === 'GET' && url.pathname === '/bridge/poll') {
        if (session.poll)
          throw bridgeError('LAE_POLL_ACTIVE', 'A poll is already active for this application.');
        const next = session.queue.shift();
        if (next) sendJson(response, 200, next);
        else {
          const timer = setTimeout(() => {
            if (session.poll) {
              session.poll = null;
              sendJson(response, 204, null);
            }
          }, 10_000);
          session.poll = (message) => {
            clearTimeout(timer);
            if (message) sendJson(response, 200, message);
            else sendJson(response, 204, null);
          };
          response.on('close', () => {
            clearTimeout(timer);
            session.poll = null;
          });
        }
        return;
      }
      if (request.method === 'POST' && url.pathname === '/bridge/reply') {
        const body = await readBody(request);
        if (body['sessionId'] !== session.id)
          throw bridgeError('LAE_SESSION_NOT_FOUND', 'The bridge session is no longer available.');
        const requestId = stringField(body, 'requestId', 128);
        const pending = this.pending.get(requestId);
        if (!pending || pending.sessionId !== session.id)
          throw bridgeError(
            'LAE_REQUEST_NOT_FOUND',
            'The command response is expired or belongs to another instance.',
          );
        this.pending.delete(requestId);
        clearTimeout(pending.timer);
        if (body['error'] && typeof body['error'] === 'object') {
          const error = body['error'] as Record<string, unknown>;
          pending.reject(
            bridgeError(
              String(error['code'] ?? 'LAE_COMMAND_FAILED'),
              String(error['message'] ?? 'LAE rejected the command.'),
            ),
          );
        } else pending.resolve(body['result']);
        sendJson(response, 200, { ok: true });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/bridge/heartbeat') {
        const body = await readBody(request);
        if (body['sessionId'] !== session.id)
          throw bridgeError('LAE_SESSION_NOT_FOUND', 'The bridge session is no longer available.');
        if (body['mode'] === 'read-only' || body['mode'] === 'read-write') session.mode = body['mode'];
        sendJson(response, 200, { ok: true });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/bridge/disconnect') {
        const body = await readBody(request);
        if (body['sessionId'] !== session.id)
          throw bridgeError('LAE_SESSION_NOT_FOUND', 'The bridge session is no longer available.');
        this.removeSession(session.id, 'LAE_ACCESS_DISABLED', 'MCP access was disabled in LAE.');
        sendJson(response, 200, { ok: true });
        return;
      }
      sendJson(response, 404, { code: 'NOT_FOUND', message: 'Unknown bridge endpoint.' });
    } catch (error) {
      const failure = error as Partial<BridgeError>;
      sendJson(response, failure.code ? 400 : 500, {
        code: failure.code ?? 'BRIDGE_FAILURE',
        message: error instanceof Error ? error.message : 'Bridge request failed.',
        ...(failure.details ? { details: failure.details } : {}),
      });
    }
  }

  private authorized(request: IncomingMessage): boolean {
    const provided = request.headers.authorization?.replace(/^Bearer\s+/i, '') ?? '';
    if (this.token.length < 32 || provided.length !== this.token.length) return false;
    return timingSafeEqual(Buffer.from(provided), Buffer.from(this.token));
  }

  private expireSessions(): void {
    const cutoff = Date.now() - 15_000;
    for (const session of this.sessions.values()) {
      if (session.lastSeen < cutoff)
        this.removeSession(session.id, 'LAE_CONNECTION_LOST', 'The LAE application connection was lost.');
    }
  }

  private removeSession(id: string, code: string, message: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    if (session.poll) session.poll(null);
    this.sessions.delete(id);
    for (const [requestId, call] of this.pending) {
      if (call.sessionId !== id) continue;
      clearTimeout(call.timer);
      call.reject(bridgeError(code, message));
      this.pending.delete(requestId);
    }
  }
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  if (response.headersSent || response.destroyed) return;
  if (status === 204) {
    response.writeHead(204).end();
    return;
  }
  const body = JSON.stringify(value);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += data.length;
    if (length > 24_000_000) throw bridgeError('REQUEST_TOO_LARGE', 'Bridge request exceeds 24 MB.');
    chunks.push(data);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw bridgeError('INVALID_JSON', 'Bridge request body must be valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw bridgeError('INVALID_BODY', 'Bridge request body must be a JSON object.');
  return parsed as Record<string, unknown>;
}

function stringField(body: Record<string, unknown>, field: string, maxLength: number): string {
  const value = body[field];
  if (typeof value !== 'string' || value.length < 1 || value.length > maxLength) {
    throw bridgeError(
      'INVALID_ARGUMENT',
      `${field} must be a non-empty string of at most ${maxLength} characters.`,
      { field },
    );
  }
  return value;
}

function stripInstanceId(params: Record<string, unknown>): Record<string, unknown> {
  const { instanceId: _instanceId, ...rest } = params;
  return rest;
}
