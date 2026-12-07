import crypto from 'node:crypto';
import net from 'node:net';
import tls from 'node:tls';
import type { CoreFulfillmentMethod } from './escrowCore.ts';

export class SecurityStoreUnavailableError extends Error {
  readonly statusCode = 503;

  constructor(message = 'Distributed security store unavailable. Retry shortly.') {
    super(message);
    this.name = 'SecurityStoreUnavailableError';
  }
}

export interface WebhookEventRecord {
  event: string;
  reference: string;
  status: string;
  currency?: string;
  amountKobo?: number;
  eventId?: string;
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

export interface PayoutRecord {
  transferReference: string;
  mode: 'paystack' | 'test_escrow';
  payoutStatus: string;
  netSellerPayout: number;
  recipientCode: string;
  recordedAtMs: number;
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

export interface CheckoutIdempotencyRecord {
  mode: 'paystack' | 'test_escrow';
  authorizationUrl?: string;
  accessCode?: string;
  orderId: string;
  reference: string;
  checkoutToken: string;
  itemAmount: number;
  deliveryFee: number;
  buyerFee: number;
  totalCharge: number;
  sellerCommission: number;
  netSellerPayout: number;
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
  acquireOperationLock(
    lockKey: string,
    ownerToken: string,
    ttlMs: number
  ): Promise<boolean>;
  releaseOperationLock(lockKey: string, ownerToken: string): Promise<void>;
  recordWebhookDeliveryOnce(dedupeKey: string, ttlMs: number): Promise<boolean>;
  setWebhookEvent(
    reference: string,
    record: WebhookEventRecord,
    ttlMs: number
  ): Promise<void>;
  getWebhookEvent(reference: string): Promise<WebhookEventRecord | null>;
  setCheckoutIdempotency(
    key: string,
    record: CheckoutIdempotencyRecord,
    ttlMs: number
  ): Promise<void>;
  getCheckoutIdempotency(key: string): Promise<CheckoutIdempotencyRecord | null>;
  setPayoutRecord(
    orderId: string,
    record: PayoutRecord,
    ttlMs: number
  ): Promise<void>;
  getPayoutRecord(orderId: string): Promise<PayoutRecord | null>;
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
  private readonly opLocks = new BoundedTtlMap<string>(5000);
  private readonly webhookDedupe = new BoundedTtlMap<string>(10000);
  private readonly webhooks = new BoundedTtlMap<WebhookEventRecord>(5000);
  private readonly checkoutIdem = new BoundedTtlMap<CheckoutIdempotencyRecord>(5000);
  private readonly payouts = new BoundedTtlMap<PayoutRecord>(5000);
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
    if (existing && existing.lockedUntilMs > nowMs) {
      return {
        locked: true,
        count: existing.count,
        remaining: 0,
        lockedUntilMs: existing.lockedUntilMs,
      };
    }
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

  async acquireOperationLock(
    lockKey: string,
    ownerToken: string,
    ttlMs: number
  ): Promise<boolean> {
    const existing = this.opLocks.get(lockKey);
    if (existing && existing !== ownerToken) {
      return false;
    }
    this.opLocks.set(lockKey, ownerToken, ttlMs);
    return true;
  }

  async releaseOperationLock(lockKey: string, ownerToken: string): Promise<void> {
    const existing = this.opLocks.get(lockKey);
    if (existing === ownerToken) {
      this.opLocks.delete(lockKey);
    }
  }

  async recordWebhookDeliveryOnce(dedupeKey: string, ttlMs: number): Promise<boolean> {
    if (this.webhookDedupe.get(dedupeKey)) {
      return false;
    }
    this.webhookDedupe.set(dedupeKey, '1', ttlMs);
    return true;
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

  async setCheckoutIdempotency(
    key: string,
    record: CheckoutIdempotencyRecord,
    ttlMs: number
  ): Promise<void> {
    this.checkoutIdem.set(key, record, ttlMs);
  }

  async getCheckoutIdempotency(key: string): Promise<CheckoutIdempotencyRecord | null> {
    return this.checkoutIdem.get(key) ?? null;
  }

  async setPayoutRecord(
    orderId: string,
    record: PayoutRecord,
    ttlMs: number
  ): Promise<void> {
    this.payouts.set(orderId, record, ttlMs);
  }

  async getPayoutRecord(orderId: string): Promise<PayoutRecord | null> {
    return this.payouts.get(orderId) ?? null;
  }

  async setRefundRecord(orderId: string, refundRef: string, ttlMs: number): Promise<void> {
    this.refunds.set(orderId, refundRef, ttlMs);
  }

  async getRefundRecord(orderId: string): Promise<string | null> {
    return this.refunds.get(orderId) ?? null;
  }
}

export type RespValue = string | number | null | RespValue[];

export function encodeRespCommand(args: string[]): Buffer {
  const chunks: Buffer[] = [Buffer.from(`*${args.length}\r\n`, 'utf8')];
  for (const arg of args) {
    const argBuf = Buffer.from(arg, 'utf8');
    chunks.push(Buffer.from(`$${argBuf.length}\r\n`, 'utf8'));
    chunks.push(argBuf);
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  return Buffer.concat(chunks);
}

export function parseRespReplyAt(
  buf: Buffer,
  offset = 0
): { value: RespValue; nextOffset: number; complete: boolean } {
  if (offset >= buf.length) {
    return { value: null, nextOffset: offset, complete: false };
  }
  const crlfIndex = buf.indexOf('\r\n', offset);
  if (crlfIndex === -1) {
    return { value: null, nextOffset: offset, complete: false };
  }

  const prefix = String.fromCharCode(buf[offset]);
  const line = buf.subarray(offset + 1, crlfIndex).toString('utf8');

  if (prefix === '+') {
    return { value: line, nextOffset: crlfIndex + 2, complete: true };
  }
  if (prefix === '-') {
    throw new Error(`Redis error: ${line}`);
  }
  if (prefix === ':') {
    return { value: Number(line), nextOffset: crlfIndex + 2, complete: true };
  }
  if (prefix === '$') {
    const len = Number(line);
    if (len === -1) {
      return { value: null, nextOffset: crlfIndex + 2, complete: true };
    }
    const start = crlfIndex + 2;
    const end = start + len;
    if (buf.length < end + 2) {
      return { value: null, nextOffset: offset, complete: false };
    }
    return {
      value: buf.subarray(start, end).toString('utf8'),
      nextOffset: end + 2,
      complete: true,
    };
  }
  if (prefix === '*') {
    const count = Number(line);
    if (count === -1) {
      return { value: null, nextOffset: crlfIndex + 2, complete: true };
    }
    const items: RespValue[] = [];
    let cursor = crlfIndex + 2;
    for (let i = 0; i < count; i++) {
      const child = parseRespReplyAt(buf, cursor);
      if (!child.complete) {
        return { value: null, nextOffset: offset, complete: false };
      }
      items.push(child.value);
      cursor = child.nextOffset;
    }
    return { value: items, nextOffset: cursor, complete: true };
  }

  return { value: line, nextOffset: crlfIndex + 2, complete: true };
}

const LUA_CONSUME_RATE_LIMIT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return {count, ttl}
`.trim();

const LUA_RECORD_PIN_FAILURE = `
local raw = redis.call('GET', KEYS[1])
local count = 0
local lockedUntil = 0
local nowMs = tonumber(ARGV[1])
local maxAttempts = tonumber(ARGV[2])
local lockoutMs = tonumber(ARGV[3])
local ttlMs = tonumber(ARGV[4])
if raw then
  local c, l = string.match(raw, "^(%d+):(%d+)$")
  if c and l then
    count = tonumber(c)
    lockedUntil = tonumber(l)
  end
end
if lockedUntil > nowMs then
  return {1, count, lockedUntil}
end
count = count + 1
local locked = 0
if count >= maxAttempts then
  locked = 1
  lockedUntil = nowMs + lockoutMs
else
  lockedUntil = 0
end
redis.call('SET', KEYS[1], tostring(count) .. ':' .. tostring(lockedUntil), 'PX', ttlMs)
return {locked, count, lockedUntil}
`.trim();

const LUA_CLAIM_REFERENCE = `
local existing = redis.call('GET', KEYS[1])
if not existing then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
  return {1, ARGV[1]}
end
if existing == ARGV[1] then
  return {1, existing}
end
return {0, existing}
`.trim();

const LUA_RELEASE_LOCK = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
`.trim();

export class RedisSecurityStore implements SecurityStateStore {
  private readonly redisUrl: URL;
  private readonly timeoutMs: number;

  constructor(redisUrl: string, timeoutMs = 2500) {
    this.redisUrl = new URL(redisUrl);
    this.timeoutMs = timeoutMs;
  }

  private async exec(args: string[]): Promise<RespValue> {
    const isTls = this.redisUrl.protocol === 'rediss:';
    const host = this.redisUrl.hostname;
    const port = Number(this.redisUrl.port) || 6379;
    const password = decodeURIComponent(this.redisUrl.password || '');
    const username = decodeURIComponent(this.redisUrl.username || '');

    try {
      return await new Promise<RespValue>((resolve, reject) => {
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
        }, this.timeoutMs);

        const finish = (err?: Error, val?: RespValue) => {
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
            const parsed = parseRespReplyAt(buffer, 0);
            if (!parsed.complete) return;
            if (awaitingAuth) {
              awaitingAuth = false;
              buffer = buffer.subarray(parsed.nextOffset);
              sendMainCommand();
              if (buffer.length > 0) {
                const second = parseRespReplyAt(buffer, 0);
                if (second.complete) {
                  finish(undefined, second.value);
                }
              }
              return;
            }
            finish(undefined, parsed.value);
          } catch (err) {
            finish(err instanceof Error ? err : new Error(String(err)));
          }
        });

        socket.on('error', (err) => finish(err));
      });
    } catch (err) {
      throw new SecurityStoreUnavailableError(
        err instanceof Error
          ? `Distributed security store error: ${err.message}`
          : 'Distributed security store unavailable.'
      );
    }
  }

  async consumeRateLimit(
    key: string,
    maxRequests: number,
    windowMs: number
  ): Promise<RateLimitResult> {
    const rKey = `bex:rl:${key}`;
    const reply = await this.exec([
      'EVAL',
      LUA_CONSUME_RATE_LIMIT,
      '1',
      rKey,
      String(windowMs),
    ]);
    if (!Array.isArray(reply) || reply.length < 2) {
      throw new SecurityStoreUnavailableError('Unexpected Redis rate limit reply.');
    }
    const count = Number(reply[0]);
    const ttlMs = Number(reply[1]);
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((ttlMs > 0 ? ttlMs : windowMs) / 1000)
    );
    return {
      allowed: count <= maxRequests,
      remaining: Math.max(0, maxRequests - count),
      retryAfterSeconds,
    };
  }

  async getPinLockout(orderId: string): Promise<PinAttemptState> {
    const raw = await this.exec(['GET', `bex:pin:${orderId}`]);
    if (typeof raw !== 'string') return { count: 0, lockedUntilMs: 0 };
    const match = raw.match(/^(\d+):(\d+)$/);
    if (!match) return { count: 0, lockedUntilMs: 0 };
    return {
      count: Number(match[1]),
      lockedUntilMs: Number(match[2]),
    };
  }

  async recordPinFailure(
    orderId: string,
    maxAttempts: number,
    lockoutMs: number
  ): Promise<PinFailureResult> {
    const nowMs = Date.now();
    const ttlMs = Math.max(lockoutMs, 60 * 60 * 1000);
    const reply = await this.exec([
      'EVAL',
      LUA_RECORD_PIN_FAILURE,
      '1',
      `bex:pin:${orderId}`,
      String(nowMs),
      String(maxAttempts),
      String(lockoutMs),
      String(ttlMs),
    ]);
    if (!Array.isArray(reply) || reply.length < 3) {
      throw new SecurityStoreUnavailableError('Unexpected Redis PIN counter reply.');
    }
    const locked = Number(reply[0]) === 1;
    const count = Number(reply[1]);
    const lockedUntilMs = Number(reply[2]);
    return {
      locked,
      count,
      remaining: Math.max(0, maxAttempts - count),
      lockedUntilMs,
    };
  }

  async clearPinFailures(orderId: string): Promise<void> {
    await this.exec(['DEL', `bex:pin:${orderId}`]);
  }

  async claimPaymentReference(
    reference: string,
    ownerBinding: string,
    ttlMs: number
  ): Promise<{ claimed: boolean; existingBinding?: string }> {
    const reply = await this.exec([
      'EVAL',
      LUA_CLAIM_REFERENCE,
      '1',
      `bex:ref:${reference}`,
      ownerBinding,
      String(ttlMs),
    ]);
    if (!Array.isArray(reply) || reply.length < 2) {
      throw new SecurityStoreUnavailableError('Unexpected Redis claim reply.');
    }
    const ok = Number(reply[0]) === 1;
    const binding = typeof reply[1] === 'string' ? reply[1] : undefined;
    return ok ? { claimed: true } : { claimed: false, existingBinding: binding };
  }

  async acquireOperationLock(
    lockKey: string,
    ownerToken: string,
    ttlMs: number
  ): Promise<boolean> {
    const reply = await this.exec([
      'SET',
      `bex:lock:${lockKey}`,
      ownerToken,
      'PX',
      String(ttlMs),
      'NX',
    ]);
    return reply === 'OK';
  }

  async releaseOperationLock(lockKey: string, ownerToken: string): Promise<void> {
    await this.exec([
      'EVAL',
      LUA_RELEASE_LOCK,
      '1',
      `bex:lock:${lockKey}`,
      ownerToken,
    ]);
  }

  async recordWebhookDeliveryOnce(dedupeKey: string, ttlMs: number): Promise<boolean> {
    const reply = await this.exec([
      'SET',
      `bex:whd:${dedupeKey}`,
      '1',
      'PX',
      String(ttlMs),
      'NX',
    ]);
    return reply === 'OK';
  }

  async setWebhookEvent(
    reference: string,
    record: WebhookEventRecord,
    ttlMs: number
  ): Promise<void> {
    await this.exec([
      'SET',
      `bex:wh:${reference}`,
      JSON.stringify(record),
      'PX',
      String(ttlMs),
    ]);
  }

  async getWebhookEvent(reference: string): Promise<WebhookEventRecord | null> {
    const raw = await this.exec(['GET', `bex:wh:${reference}`]);
    if (typeof raw !== 'string') return null;
    return JSON.parse(raw) as WebhookEventRecord;
  }

  async setCheckoutIdempotency(
    key: string,
    record: CheckoutIdempotencyRecord,
    ttlMs: number
  ): Promise<void> {
    await this.exec([
      'SET',
      `bex:co:${key}`,
      JSON.stringify(record),
      'PX',
      String(ttlMs),
    ]);
  }

  async getCheckoutIdempotency(key: string): Promise<CheckoutIdempotencyRecord | null> {
    const raw = await this.exec(['GET', `bex:co:${key}`]);
    if (typeof raw !== 'string') return null;
    return JSON.parse(raw) as CheckoutIdempotencyRecord;
  }

  async setPayoutRecord(
    orderId: string,
    record: PayoutRecord,
    ttlMs: number
  ): Promise<void> {
    await this.exec([
      'SET',
      `bex:pay:${orderId}`,
      JSON.stringify(record),
      'PX',
      String(ttlMs),
    ]);
  }

  async getPayoutRecord(orderId: string): Promise<PayoutRecord | null> {
    const raw = await this.exec(['GET', `bex:pay:${orderId}`]);
    if (typeof raw !== 'string') return null;
    return JSON.parse(raw) as PayoutRecord;
  }

  async setRefundRecord(orderId: string, refundRef: string, ttlMs: number): Promise<void> {
    await this.exec(['SET', `bex:rfd:${orderId}`, refundRef, 'PX', String(ttlMs)]);
  }

  async getRefundRecord(orderId: string): Promise<string | null> {
    const raw = await this.exec(['GET', `bex:rfd:${orderId}`]);
    return typeof raw === 'string' ? raw : null;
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
