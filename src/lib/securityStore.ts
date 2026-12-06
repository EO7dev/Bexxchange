import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import type { CoreFulfillmentMethod } from './escrowCore.ts';

export interface WebhookEventRecord {
  event: string;
  reference: string;
  status: string;
  amountKobo?: number;
  receivedAtMs: number;
}

export interface PinAttemptState {
  count: number;
  lockedUntilMs: number;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface PinFailureResult {
  locked: boolean;
  count: number;
  remaining: number;
  lockedUntilMs: number;
}

export interface SealedCheckoutPayload {
  orderId: string;
  reference: string;
  listingId: string;
  buyerId: string;
  sellerId: string;
  fulfillmentMethod: CoreFulfillmentMethod;
  deliveryAddress: string;
  meetupWindow: string;
  itemAmount: number;
  deliveryFee: number;
  totalCharge: number;
  sellerCommission: number;
  netSellerPayout: number;
  handoffPin: string;
  handoffPinHash: string;
  mode: 'paystack' | 'test_escrow';
  exp: number;
}

export interface SecurityStateStore {
  consumeRateLimit(
    key: string,
    maxRequests: number,
    windowMs: number
  ): Promise<RateLimitResult>;
  getPinLockout(orderId: string): Promise<PinAttemptState>;
  recordPinFailure(
    orderId: string,
    maxAttempts: number,
    lockoutMs: number
  ): Promise<PinFailureResult>;
  clearPinFailures(orderId: string): Promise<void>;
  claimPaymentReference(
    reference: string,
    ownerBinding: string,
    ttlMs: number
  ): Promise<{ claimed: boolean; existingBinding?: string }>;
  setWebhookEvent(
    reference: string,
    record: WebhookEventRecord,
    ttlMs: number
  ): Promise<void>;
  getWebhookEvent(reference: string): Promise<WebhookEventRecord | null>;
  setRefundRecord(orderId: string, refundRef: string, ttlMs: number): Promise<void>;
  getRefundRecord(orderId: string): Promise<string | null>;
}

interface BoundedEntry<T> {
  value: T;
  expiresAtMs: number;
}

class BoundedTtlMap<T> {
  private readonly map = new Map<string, BoundedEntry<T>>();
  private readonly maxEntries: number;

  constructor(maxEntries = 10000) {
    this.maxEntries = maxEntries;
  }

  get(key: string, nowMs = Date.now()): T | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expiresAtMs > 0 && entry.expiresAtMs <= nowMs) {
      this.map.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number, nowMs = Date.now()): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    } else if (this.map.size >= this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }
    this.map.set(key, {
      value,
      expiresAtMs: ttlMs > 0 ? nowMs + ttlMs : 0,
    });
  }

  delete(key: string): void {
    this.map.delete(key);
  }
}

export class MemoryBoundedSecurityStore implements SecurityStateStore {
  private readonly rateLimits = new BoundedTtlMap<{ count: number; resetAtMs: number }>(10000);
  private readonly pinAttempts = new BoundedTtlMap<PinAttemptState>(5000);
  private readonly claimedRefs = new BoundedTtlMap<string>(10000);
  private readonly webhooks = new BoundedTtlMap<WebhookEventRecord>(5000);
  private readonly refunds = new BoundedTtlMap<string>(5000);

  async consumeRateLimit(
    key: string,
    maxRequests: number,
    windowMs: number
  ): Promise<RateLimitResult> {
    const nowMs = Date.now();
    const current = this.rateLimits.get(key, nowMs);
    if (!current || current.resetAtMs <= nowMs) {
      this.rateLimits.set(key, { count: 1, resetAtMs: nowMs + windowMs }, windowMs, nowMs);
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - 1),
        retryAfterSeconds: Math.ceil(windowMs / 1000),
      };
    }

    if (current.count >= maxRequests) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.max(1, Math.ceil((current.resetAtMs - nowMs) / 1000)),
      };
    }

    current.count += 1;
    this.rateLimits.set(
      key,
      current,
      Math.max(1000, current.resetAtMs - nowMs),
      nowMs
    );
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - current.count),
      retryAfterSeconds: Math.max(1, Math.ceil((current.resetAtMs - nowMs) / 1000)),
    };
  }

  async getPinLockout(orderId: string): Promise<PinAttemptState> {
    const state = this.pinAttempts.get(orderId);
    if (!state) return { count: 0, lockedUntilMs: 0 };
    return state;
  }

  async recordPinFailure(
    orderId: string,
    maxAttempts: number,
    lockoutMs: number
  ): Promise<PinFailureResult> {
    const nowMs = Date.now();
    const existing = this.pinAttempts.get(orderId, nowMs);
    const nextCount = (existing ? existing.count : 0) + 1;
    const locked = nextCount >= maxAttempts;
    const lockedUntilMs = locked ? nowMs + lockoutMs : 0;
    this.pinAttempts.set(
      orderId,
      { count: nextCount, lockedUntilMs },
      Math.max(lockoutMs, 60 * 60 * 1000),
      nowMs
    );
    return {
      locked,
      count: nextCount,
      remaining: Math.max(0, maxAttempts - nextCount),
      lockedUntilMs,
    };
  }

  async clearPinFailures(orderId: string): Promise<void> {
    this.pinAttempts.delete(orderId);
  }

  async claimPaymentReference(
    reference: string,
    ownerBinding: string,
    ttlMs: number
  ): Promise<{ claimed: boolean; existingBinding?: string }> {
    const existing = this.claimedRefs.get(reference);
    if (existing && existing !== ownerBinding) {
      return { claimed: false, existingBinding: existing };
    }
    this.claimedRefs.set(reference, ownerBinding, ttlMs);
    return { claimed: true };
  }

  async setWebhookEvent(
    reference: string,
    record: WebhookEventRecord,
    ttlMs: number
  ): Promise<void> {
    this.webhooks.set(reference, record, ttlMs);
  }

  async getWebhookEvent(reference: string): Promise<WebhookEventRecord | null> {
    return this.webhooks.get(reference) ?? null;
  }

  async setRefundRecord(orderId: string, refundRef: string, ttlMs: number): Promise<void> {
    this.refunds.set(orderId, refundRef, ttlMs);
  }

  async getRefundRecord(orderId: string): Promise<string | null> {
    return this.refunds.get(orderId) ?? null;
  }
}

function encodeRespCommand(args: string[]): Buffer {
  const chunks: string[] = [`*${args.length}\r\n`];
  for (const arg of args) {
    const byteLen = Buffer.byteLength(arg, 'utf8');
    chunks.push(`$${byteLen}\r\n${arg}\r\n`);
  }
  return Buffer.from(chunks.join(''), 'utf8');
}

function parseRespReply(buf: Buffer): { value: string | number | null; complete: boolean } {
  const str = buf.toString('utf8');
  const firstCrLf = str.indexOf('\r\n');
  if (firstCrLf === -1) return { value: null, complete: false };
  const prefix = str[0];
  const line = str.slice(1, firstCrLf);

  if (prefix === '+' || prefix === '-') {
    if (prefix === '-') throw new Error(`Redis error: ${line}`);
    return { value: line, complete: true };
  }
  if (prefix === ':') {
    return { value: Number(line), complete: true };
  }
  if (prefix === '$') {
    const len = Number(line);
    if (len === -1) return { value: null, complete: true };
    const start = firstCrLf + 2;
    const end = start + len;
    if (buf.length < end + 2) return { value: null, complete: false };
    return { value: buf.subarray(start, end).toString('utf8'), complete: true };
  }
  return { value: line, complete: true };
}

export class RedisSecurityStore implements SecurityStateStore {
  private readonly redisUrl: URL;
  private readonly fallback = new MemoryBoundedSecurityStore();

  constructor(redisUrl: string) {
    this.redisUrl = new URL(redisUrl);
  }

  private async exec(args: string[]): Promise<string | number | null> {
    const isTls = this.redisUrl.protocol === 'rediss:';
    const host = this.redisUrl.hostname;
    const port = Number(this.redisUrl.port) || 6379;
    const password = decodeURIComponent(this.redisUrl.password || '');
    const username = decodeURIComponent(this.redisUrl.username || '');

    return new Promise((resolve, reject) => {
      const socket = isTls
        ? tls.connect({ host, port, servername: host })
        : net.connect({ host, port });

      let settled = false;
      let buffer = Buffer.alloc(0);
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          socket.destroy();
          reject(new Error('Redis command timeout'));
        }
      }, 2500);

      const finish = (err?: Error, val?: string | number | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.end();
        if (err) reject(err);
        else resolve(val ?? null);
      };

      const sendMainCommand = () => {
        socket.write(encodeRespCommand(args));
      };

      let awaitingAuth = Boolean(password);

      socket.on('connect', () => {
        if (password) {
          const authArgs = username ? ['AUTH', username, password] : ['AUTH', password];
          socket.write(encodeRespCommand(authArgs));
        } else {
          sendMainCommand();
        }
      });

      socket.on('data', (chunk: Buffer) => {
        buffer = Buffer.concat([buffer, chunk]);
        try {
          const parsed = parseRespReply(buffer);
          if (!parsed.complete) return;
          if (awaitingAuth) {
            awaitingAuth = false;
            buffer = Buffer.alloc(0);
            sendMainCommand();
            return;
          }
          finish(undefined, parsed.value);
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      });

      socket.on('error', (err) => finish(err));
    });
  }

  async consumeRateLimit(
    key: string,
    maxRequests: number,
    windowMs: number
  ): Promise<RateLimitResult> {
    try {
      const rKey = `bex:rl:${key}`;
      const count = Number(await this.exec(['INCR', rKey]));
      if (count === 1) {
        await this.exec(['PEXPIRE', rKey, String(windowMs)]);
      }
      const ttlMs = Number(await this.exec(['PTTL', rKey]));
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((ttlMs > 0 ? ttlMs : windowMs) / 1000)
      );
      return {
        allowed: count <= maxRequests,
        remaining: Math.max(0, maxRequests - count),
        retryAfterSeconds,
      };
    } catch {
      return this.fallback.consumeRateLimit(key, maxRequests, windowMs);
    }
  }

  async getPinLockout(orderId: string): Promise<PinAttemptState> {
    try {
      const raw = await this.exec(['GET', `bex:pin:${orderId}`]);
      if (typeof raw !== 'string') return { count: 0, lockedUntilMs: 0 };
      return JSON.parse(raw) as PinAttemptState;
    } catch {
      return this.fallback.getPinLockout(orderId);
    }
  }

  async recordPinFailure(
    orderId: string,
    maxAttempts: number,
    lockoutMs: number
  ): Promise<PinFailureResult> {
    try {
      const nowMs = Date.now();
      const existing = await this.getPinLockout(orderId);
      const nextCount = existing.count + 1;
      const locked = nextCount >= maxAttempts;
      const lockedUntilMs = locked ? nowMs + lockoutMs : 0;
      const ttl = Math.max(lockoutMs, 60 * 60 * 1000);
      await this.exec([
        'SET',
        `bex:pin:${orderId}`,
        JSON.stringify({ count: nextCount, lockedUntilMs }),
        'PX',
        String(ttl),
      ]);
      return {
        locked,
        count: nextCount,
        remaining: Math.max(0, maxAttempts - nextCount),
        lockedUntilMs,
      };
    } catch {
      return this.fallback.recordPinFailure(orderId, maxAttempts, lockoutMs);
    }
  }

  async clearPinFailures(orderId: string): Promise<void> {
    try {
      await this.exec(['DEL', `bex:pin:${orderId}`]);
    } catch {
      await this.fallback.clearPinFailures(orderId);
    }
  }

  async claimPaymentReference(
    reference: string,
    ownerBinding: string,
    ttlMs: number
  ): Promise<{ claimed: boolean; existingBinding?: string }> {
    try {
      const key = `bex:ref:${reference}`;
      const setOk = await this.exec(['SET', key, ownerBinding, 'PX', String(ttlMs), 'NX']);
      if (setOk === 'OK') return { claimed: true };
      const existing = await this.exec(['GET', key]);
      if (existing === ownerBinding) return { claimed: true };
      return {
        claimed: false,
        existingBinding: typeof existing === 'string' ? existing : undefined,
      };
    } catch {
      return this.fallback.claimPaymentReference(reference, ownerBinding, ttlMs);
    }
  }

  async setWebhookEvent(
    reference: string,
    record: WebhookEventRecord,
    ttlMs: number
  ): Promise<void> {
    try {
      await this.exec([
        'SET',
        `bex:wh:${reference}`,
        JSON.stringify(record),
        'PX',
        String(ttlMs),
      ]);
    } catch {
      await this.fallback.setWebhookEvent(reference, record, ttlMs);
    }
  }

  async getWebhookEvent(reference: string): Promise<WebhookEventRecord | null> {
    try {
      const raw = await this.exec(['GET', `bex:wh:${reference}`]);
      if (typeof raw !== 'string') return null;
      return JSON.parse(raw) as WebhookEventRecord;
    } catch {
      return this.fallback.getWebhookEvent(reference);
    }
  }

  async setRefundRecord(orderId: string, refundRef: string, ttlMs: number): Promise<void> {
    try {
      await this.exec(['SET', `bex:rfd:${orderId}`, refundRef, 'PX', String(ttlMs)]);
    } catch {
      await this.fallback.setRefundRecord(orderId, refundRef, ttlMs);
    }
  }

  async getRefundRecord(orderId: string): Promise<string | null> {
    try {
      const raw = await this.exec(['GET', `bex:rfd:${orderId}`]);
      return typeof raw === 'string' ? raw : null;
    } catch {
      return this.fallback.getRefundRecord(orderId);
    }
  }
}

export function createDefaultSecurityStore(): SecurityStateStore {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (redisUrl && /^rediss?:\/\//i.test(redisUrl)) {
    return new RedisSecurityStore(redisUrl);
  }
  return new MemoryBoundedSecurityStore();
}

function deriveAesKey(secret: string): Buffer {
  return crypto
    .createHash('sha256')
    .update(`bexxchange-checkout-seal-v1:${secret}`)
    .digest();
}

export function sealCheckoutPayload(
  payload: SealedCheckoutPayload,
  secret: string
): string {
  const key = deriveAesKey(secret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    'v1',
    iv.toString('base64url'),
    encrypted.toString('base64url'),
    tag.toString('base64url'),
  ].join('.');
}

export function unsealCheckoutPayload(
  token: string,
  secret: string,
  nowMs = Date.now()
): SealedCheckoutPayload | null {
  if (typeof token !== 'string' || !token) return null;
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return null;

  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');
    if (iv.length !== 12 || tag.length !== 16) return null;

    const key = deriveAesKey(secret);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const parsed = JSON.parse(decrypted.toString('utf8')) as SealedCheckoutPayload;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.exp !== 'number' || parsed.exp <= nowMs) return null;
    if (
      typeof parsed.orderId !== 'string' ||
      typeof parsed.reference !== 'string' ||
      typeof parsed.buyerId !== 'string'
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const POISON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function hasPrototypePollutionKeys(
  value: unknown,
  depth = 0
): boolean {
  if (depth > 5 || value === null || typeof value !== 'object') {
    return false;
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasPrototypePollutionKeys(item, depth + 1));
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (POISON_KEYS.has(key)) return true;
    const child = (value as Record<string, unknown>)[key];
    if (hasPrototypePollutionKeys(child, depth + 1)) return true;
  }
  return false;
}

export function validateStrictBody(
  body: unknown,
  allowedKeys: readonly string[]
): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object.' };
  }
  if (hasPrototypePollutionKeys(body)) {
    return { ok: false, error: 'Forbidden property name in request payload.' };
  }
  const allowed = new Set(allowedKeys);
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      return { ok: false, error: `Unexpected field "${key}" in request payload.` };
    }
  }
  return { ok: true, data: record };
}
