import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import type { DecodedIdToken } from 'firebase-admin/auth';
import type { Request } from 'express';
import {
  calculateEscrowAmounts,
  detectOffPlatformContact,
  getEscrowOverdueInfo,
  isSafeImageUri,
  maskPickupLocation,
  normalizeHostileText,
  validateEscrowTransition,
} from '../src/lib/escrowCore.ts';
import {
  InMemoryFirestoreGateway,
  FirestoreGatewayError,
  type FirestoreWriteOp,
} from '../src/lib/firestoreGateway.ts';
import {
  MemoryBoundedSecurityStore,
  RedisSecurityStore,
  sealCheckoutPayload,
  unsealCheckoutPayload,
  validateStrictBody,
} from '../src/lib/securityStore.ts';
import {
  computeLegacyPinSha256,
  computePinHmac,
  createApp,
  isPlaceholderSecret,
  verifyPaystackWebhookSignature,
  verifyPinDigest,
  type CreateServerOptions,
} from '../server.ts';

function fakeToken(uid: string, email: string): DecodedIdToken {
  return {
    uid,
    email,
    email_verified: true,
    aud: 'test',
    auth_time: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
    firebase: { identities: {}, sign_in_provider: 'google.com' },
    iat: Math.floor(Date.now() / 1000),
    iss: 'https://securetoken.google.com/test',
    sub: uid,
  };
}

function makeMockVerifyToken() {
  return async (req: Request): Promise<DecodedIdToken> => {
    const auth = req.headers.authorization || '';
    if (auth === 'Bearer admin-token') {
      return fakeToken('admin_uid', 'seanorugbo4@gmail.com');
    }
    if (auth === 'Bearer buyer-token') {
      return fakeToken('buyer_uid', 'buyer@student.edu.ng');
    }
    if (auth === 'Bearer other-buyer-token') {
      return fakeToken('other_uid', 'other@student.edu.ng');
    }
    if (auth === 'Bearer seller-token') {
      return fakeToken('seller_uid', 'seller@student.edu.ng');
    }
    throw new Error('Missing or invalid bearer token.');
  };
}

function seedMarketplaceGateway(
  gateway = new InMemoryFirestoreGateway()
): InMemoryFirestoreGateway {
  gateway.seed('listings', 'item_1', {
    id: 'item_1',
    title: 'Apple MacBook Air M2 256GB',
    price: 60000,
    conditionGrade: 'Excellent',
    pickupLocation: 'Main Library Hub, Campus',
    allowLocalDelivery: true,
    deliveryFee: 3500,
    sellerId: 'seller_uid',
    sellerName: 'Chidi S.',
    status: 'verified',
    buyerId: '',
    buyerName: '',
  });
  gateway.seed('listings', 'listing_hub_1', {
    id: 'listing_hub_1',
    title: 'Sony WH-1000XM5 Headphones',
    price: 50000,
    conditionGrade: 'Mint',
    pickupLocation: 'Science Quad Hub',
    allowLocalDelivery: false,
    deliveryFee: 0,
    sellerId: 'seller_uid',
    sellerName: 'Chidi S.',
    status: 'verified',
    buyerId: '',
    buyerName: '',
  });
  gateway.seed('listings', 'listing_hub_2', {
    id: 'listing_hub_2',
    title: 'iPad Air 5th Gen',
    price: 50000,
    conditionGrade: 'Excellent',
    pickupLocation: 'Engineering Hall Hub',
    allowLocalDelivery: true,
    deliveryFee: 2500,
    sellerId: 'seller_uid',
    sellerName: 'Chidi S.',
    status: 'verified',
    buyerId: '',
    buyerName: '',
  });
  gateway.seed('sellerPayouts', 'seller_uid', {
    uid: 'seller_uid',
    bankName: 'Guaranty Trust Bank (GTBank)',
    bankCode: '058',
    accountNumberMasked: '******7890',
    accountName: 'CHIDI SELLER',
    recipientCode: 'RCP_real_nuban_123',
  });
  return gateway;
}

async function withServer<T>(
  options: CreateServerOptions,
  fn: (baseUrl: string) => Promise<T>
): Promise<T> {
  const app = createApp({
    firestoreGateway: options.firestoreGateway ?? seedMarketplaceGateway(),
    ...options,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address();
  assert(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    return await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

function encodeRespReply(value: unknown): Buffer {
  if (value === null || value === undefined) {
    return Buffer.from('$-1\r\n', 'utf8');
  }
  if (typeof value === 'number') {
    return Buffer.from(`:${Math.trunc(value)}\r\n`, 'utf8');
  }
  if (typeof value === 'string') {
    const buf = Buffer.from(value, 'utf8');
    return Buffer.concat([
      Buffer.from(`$${buf.length}\r\n`, 'utf8'),
      buf,
      Buffer.from('\r\n', 'utf8'),
    ]);
  }
  if (Array.isArray(value)) {
    const parts: Buffer[] = [Buffer.from(`*${value.length}\r\n`, 'utf8')];
    for (const item of value) {
      parts.push(encodeRespReply(item));
    }
    return Buffer.concat(parts);
  }
  return Buffer.from(`+OK\r\n`, 'utf8');
}

function tryParseRespArray(
  buf: Buffer
): { complete: boolean; args?: string[]; rest?: Buffer } {
  const str = buf.toString('utf8');
  if (!str.startsWith('*')) return { complete: false };
  const firstCr = str.indexOf('\r\n');
  if (firstCr === -1) return { complete: false };
  const count = Number(str.slice(1, firstCr));
  if (!Number.isFinite(count) || count < 0) return { complete: false };

  let pos = Buffer.byteLength(str.slice(0, firstCr + 2), 'utf8');
  const args: string[] = [];
  for (let i = 0; i < count; i++) {
    if (pos >= buf.length || buf[pos] !== 0x24) return { complete: false };
    const lineEnd = buf.indexOf('\r\n', pos);
    if (lineEnd === -1) return { complete: false };
    const len = Number(buf.subarray(pos + 1, lineEnd).toString('utf8'));
    const dataStart = lineEnd + 2;
    const dataEnd = dataStart + len;
    if (buf.length < dataEnd + 2) return { complete: false };
    args.push(buf.subarray(dataStart, dataEnd).toString('utf8'));
    pos = dataEnd + 2;
  }
  return { complete: true, args, rest: buf.subarray(pos) };
}

async function withMockRedisServer<T>(
  fn: (redisUrl: string) => Promise<T>
): Promise<T> {
  const kv = new Map<string, { val: string; expiresAtMs: number }>();

  const getAlive = (key: string, nowMs = Date.now()) => {
    const entry = kv.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs > 0 && entry.expiresAtMs <= nowMs) {
      kv.delete(key);
      return null;
    }
    return entry;
  };

  const server = net.createServer((socket) => {
    let buffer: Buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length > 0) {
        const parsed = tryParseRespArray(buffer);
        if (!parsed.complete || !parsed.args) break;
        buffer = parsed.rest ?? Buffer.alloc(0);
        const args = parsed.args;
        const cmd = (args[0] || '').toUpperCase();
        const nowMs = Date.now();

        if (cmd === 'PING') {
          socket.write(Buffer.from('+PONG\r\n', 'utf8'));
        } else if (cmd === 'GET') {
          const entry = getAlive(args[1], nowMs);
          socket.write(encodeRespReply(entry ? entry.val : null));
        } else if (cmd === 'DEL') {
          const deleted = kv.delete(args[1]) ? 1 : 0;
          socket.write(encodeRespReply(deleted));
        } else if (cmd === 'SET') {
          const key = args[1];
          const val = args[2];
          let pxMs = 0;
          let nx = false;
          for (let i = 3; i < args.length; i++) {
            const flag = (args[i] || '').toUpperCase();
            if (flag === 'PX' && args[i + 1]) {
              pxMs = Number(args[i + 1]);
              i += 1;
            } else if (flag === 'NX') {
              nx = true;
            }
          }
          if (nx && getAlive(key, nowMs)) {
            socket.write(encodeRespReply(null));
          } else {
            kv.set(key, { val, expiresAtMs: pxMs > 0 ? nowMs + pxMs : 0 });
            socket.write(Buffer.from('+OK\r\n', 'utf8'));
          }
        } else if (cmd === 'EVAL') {
          // Args: EVAL script numkeys key1 ...argv
          const key = args[3] || '';
          if (key.startsWith('bex:rl:')) {
            const windowMs = Number(args[4]);
            const existing = getAlive(key, nowMs);
            if (!existing) {
              kv.set(key, { val: '1', expiresAtMs: nowMs + windowMs });
              socket.write(encodeRespReply([1, windowMs]));
            } else {
              const next = Number(existing.val) + 1;
              existing.val = String(next);
              const ttl = Math.max(1, existing.expiresAtMs - nowMs);
              socket.write(encodeRespReply([next, ttl]));
            }
          } else if (key.startsWith('bex:pin:')) {
            const reqNow = Number(args[4]);
            const maxAttempts = Number(args[5]);
            const lockoutMs = Number(args[6]);
            const ttlMs = Number(args[7]);
            const existing = getAlive(key, reqNow);
            let count = 0;
            let lockedUntil = 0;
            if (existing) {
              const m = existing.val.match(/^(\d+):(\d+)$/);
              if (m) {
                count = Number(m[1]);
                lockedUntil = Number(m[2]);
              }
            }
            if (lockedUntil > reqNow) {
              socket.write(encodeRespReply([1, count, lockedUntil]));
            } else {
              const nextCount = count + 1;
              const locked = nextCount >= maxAttempts ? 1 : 0;
              const nextLock = locked === 1 ? reqNow + lockoutMs : 0;
              kv.set(key, {
                val: `${nextCount}:${nextLock}`,
                expiresAtMs: reqNow + ttlMs,
              });
              socket.write(encodeRespReply([locked, nextCount, nextLock]));
            }
          } else if (key.startsWith('bex:ref:')) {
            const binding = args[4];
            const ttlMs = Number(args[5]);
            const existing = getAlive(key, nowMs);
            if (!existing) {
              kv.set(key, { val: binding, expiresAtMs: nowMs + ttlMs });
              socket.write(encodeRespReply([1, binding]));
            } else if (existing.val === binding) {
              socket.write(encodeRespReply([1, binding]));
            } else {
              socket.write(encodeRespReply([0, existing.val]));
            }
          } else if (key.startsWith('bex:lock:')) {
            const ownerToken = args[4];
            const existing = getAlive(key, nowMs);
            if (existing && existing.val === ownerToken) {
              kv.delete(key);
              socket.write(encodeRespReply(1));
            } else {
              socket.write(encodeRespReply(0));
            }
          } else {
            socket.write(Buffer.from('-ERR unsupported mock lua key\r\n', 'utf8'));
          }
        } else {
          socket.write(Buffer.from(`-ERR unsupported cmd ${cmd}\r\n`, 'utf8'));
        }
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  const url = `redis://127.0.0.1:${addr.port}`;
  try {
    return await fn(url);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

test('calculateEscrowAmounts enforces 0% buyer fee, 5% seller commission, and delivery rules', () => {
  const hub = calculateEscrowAmounts(50000, 'hub_pickup');
  assert.equal(hub.itemAmount, 50000);
  assert.equal(hub.deliveryFee, 0);
  assert.equal(hub.buyerFee, 0);
  assert.equal(hub.totalCharge, 50000);
  assert.equal(hub.sellerCommission, 2500);
  assert.equal(hub.netSellerPayout, 47500);

  const deliveryDefault = calculateEscrowAmounts(50000, 'local_delivery');
  assert.equal(deliveryDefault.deliveryFee, 3500);
  assert.equal(deliveryDefault.totalCharge, 53500);
  assert.equal(deliveryDefault.netSellerPayout, 47500);

  const deliveryCustom = calculateEscrowAmounts(40000, 'local_delivery', 2000);
  assert.equal(deliveryCustom.deliveryFee, 2000);
  assert.equal(deliveryCustom.totalCharge, 42000);
  assert.equal(deliveryCustom.sellerCommission, 2000);
  assert.equal(deliveryCustom.netSellerPayout, 38000);

  assert.throws(() => calculateEscrowAmounts(0, 'hub_pickup'));
  assert.throws(() => calculateEscrowAmounts(-500, 'hub_pickup'));
  assert.throws(() => calculateEscrowAmounts(60000000, 'hub_pickup'));
});

test('validateEscrowTransition enforces strict state machine and actor authorization', () => {
  assert.equal(validateEscrowTransition('funded', 'ready_for_pickup', 'admin', 'hub_pickup').ok, true);
  assert.equal(validateEscrowTransition('funded', 'ready_for_pickup', 'buyer', 'hub_pickup').ok, false);
  assert.equal(validateEscrowTransition('funded', 'ready_for_pickup', 'admin', 'local_delivery').ok, false);
  assert.equal(validateEscrowTransition('funded', 'out_for_delivery', 'admin', 'local_delivery').ok, true);
  assert.equal(validateEscrowTransition('out_for_delivery', 'handoff_confirmed', 'buyer', 'local_delivery').ok, true);
  assert.equal(validateEscrowTransition('funded', 'handoff_confirmed', 'buyer', 'local_delivery').ok, false);
  assert.equal(validateEscrowTransition('ready_for_pickup', 'disputed', 'buyer', 'hub_pickup').ok, true);
  assert.equal(validateEscrowTransition('disputed', 'released', 'admin', 'hub_pickup').ok, true);
  assert.equal(validateEscrowTransition('disputed', 'refunded', 'admin', 'hub_pickup').ok, true);
  assert.equal(validateEscrowTransition('released', 'refunded', 'admin', 'hub_pickup').ok, false);
  assert.equal(validateEscrowTransition('refunded', 'released', 'admin', 'hub_pickup').ok, false);
  assert.equal(validateEscrowTransition('released', 'disputed', 'buyer', 'hub_pickup').ok, false);
});

test('getEscrowOverdueInfo flags overdue stages accurately and ignores settled/disputed', () => {
  const now = Date.UTC(2026, 5, 10, 12, 0, 0);
  const h = 60 * 60 * 1000;

  assert.equal(
    getEscrowOverdueInfo({ escrowStatus: 'funded', escrowStageUpdatedAt: now - 47 * h }, now).isOverdue,
    false
  );
  const fundedOver = getEscrowOverdueInfo(
    { escrowStatus: 'funded', escrowStageUpdatedAt: now - 49 * h },
    now
  );
  assert.equal(fundedOver.isOverdue, true);
  assert.equal(fundedOver.hoursElapsed, 49);

  assert.equal(
    getEscrowOverdueInfo({ escrowStatus: 'ready_for_pickup', escrowStageUpdatedAt: now - 73 * h }, now)
      .isOverdue,
    true
  );
  assert.equal(
    getEscrowOverdueInfo({ escrowStatus: 'handoff_confirmed', escrowStageUpdatedAt: now - 25 * h }, now)
      .isOverdue,
    true
  );
  assert.equal(
    getEscrowOverdueInfo({ escrowStatus: 'released', escrowStageUpdatedAt: now - 200 * h }, now)
      .isOverdue,
    false
  );
  assert.equal(
    getEscrowOverdueInfo({ escrowStatus: 'refunded', escrowStageUpdatedAt: now - 200 * h }, now)
      .isOverdue,
    false
  );
  assert.equal(
    getEscrowOverdueInfo({ escrowStatus: 'disputed', escrowStageUpdatedAt: now - 200 * h }, now)
      .isOverdue,
    false
  );
});

test('detectOffPlatformContact & maskPickupLocation block contact leaks while keeping clean copy', () => {
  assert.ok(detectOffPlatformContact('Call 08031234567 for fast deal'));
  assert.ok(detectOffPlatformContact('Reach +234 803 123 4567'));
  assert.ok(detectOffPlatformContact('Email me at student@gmail.com'));
  assert.ok(detectOffPlatformContact('Check https://bit.ly/deal123'));
  assert.ok(detectOffPlatformContact('Ping me on whatsapp or @campus_plug'));
  assert.equal(
    detectOffPlatformContact('Does the laptop come with its original 65W charger and box?'),
    null
  );

  const masked = maskPickupLocation('Room 214, Block B, Moremi Hall, Unilag Campus');
  assert.equal(masked.includes('214'), false);
  assert.equal(masked.includes('Moremi Hall'), true);
});

test('HMAC PIN digests and Paystack webhook signatures validate safely', () => {
  const secret = 'unit-test-hmac-secret';
  const digest = computePinHmac('ord_101', '482910', secret);
  assert.ok(digest.startsWith('hmac_v1:'));
  assert.equal(verifyPinDigest('ord_101', '482910', digest, secret), true);
  assert.equal(verifyPinDigest('ord_101', '482911', digest, secret), false);
  assert.equal(verifyPinDigest('ord_101', '482910', digest, 'wrong-secret'), false);

  const legacyDigest = computeLegacyPinSha256('ord_legacy', '123456');
  assert.equal(verifyPinDigest('ord_legacy', '123456', legacyDigest, secret), true);

  const rawBody = Buffer.from(
    JSON.stringify({ event: 'charge.success', data: { reference: 'BEX_1' } })
  );
  const validSig = crypto.createHmac('sha512', secret).update(rawBody).digest('hex');
  assert.equal(verifyPaystackWebhookSignature(rawBody, validSig, secret), true);
  assert.equal(verifyPaystackWebhookSignature(rawBody, 'deadbeef', secret), false);
});

test('AI checklist endpoint requires verified admin bearer token', async () => {
  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      paystackSecretOverride: '',
      hmacSecretOverride: 'test-secret',
    },
    async (baseUrl) => {
      const noAuth = await fetch(`${baseUrl}/api/verification-checklist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: 'MacBook Pro' }),
      });
      assert.equal(noAuth.status, 401);

      const studentAuth = await fetch(`${baseUrl}/api/verification-checklist`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({ title: 'MacBook Pro' }),
      });
      assert.equal(studentAuth.status, 403);

      const adminBadInput = await fetch(`${baseUrl}/api/verification-checklist`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({ title: '' }),
      });
      assert.equal(adminBadInput.status, 400);
    }
  );
});

test('Checkout hides PIN pre-payment, ignores spoofed prices/sellers, and supports idempotencyKey', async () => {
  const gateway = seedMarketplaceGateway();
  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      paystackSecretOverride: '',
      hmacSecretOverride: 'test-secret',
      firestoreGateway: gateway,
    },
    async (baseUrl) => {
      // Spoofed itemPrice=1 and sellerId='attacker_uid' must be overridden from Firestore listing item_1 (₦60,000, seller_uid)
      const init1 = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
          'X-Idempotency-Key': 'idem_checkout_1',
        },
        body: JSON.stringify({
          listingId: 'item_1',
          sellerId: 'attacker_uid',
          itemPrice: 1,
          deliveryFee: 0,
          fulfillmentMethod: 'hub_pickup',
          deliveryAddress: '',
          meetupWindow: 'Weekdays, 12:00 PM - 2:00 PM',
        }),
      });
      assert.equal(init1.status, 200);
      const j1 = (await init1.json()) as Record<string, unknown>;
      assert.equal(j1.totalCharge, 60000);
      assert.equal(j1.netSellerPayout, 57000);
      // Pre-payment checkout MUST NOT expose handoffPin or handoffPinHash
      assert.equal('handoffPin' in j1, false);
      assert.equal('handoffPinHash' in j1, false);

      // Same idempotencyKey returns identical orderId & reference
      const init2 = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
          'X-Idempotency-Key': 'idem_checkout_1',
        },
        body: JSON.stringify({
          listingId: 'item_1',
          fulfillmentMethod: 'hub_pickup',
        }),
      });
      assert.equal(init2.status, 200);
      const j2 = (await init2.json()) as Record<string, unknown>;
      assert.equal(j2.orderId, j1.orderId);
      assert.equal(j2.reference, j1.reference);

      // Seller self-purchase blocked (400)
      const selfBuy = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer seller-token',
        },
        body: JSON.stringify({
          listingId: 'item_1',
          fulfillmentMethod: 'hub_pickup',
        }),
      });
      assert.equal(selfBuy.status, 400);
    }
  );
});

test('Paystack verify rejects 1-naira underpayment, wrong currency, reference mismatch, unpaid tx, and missing checkoutToken', async () => {
  const secret = 'sk_test_verify_strict';
  let nextVerifyPayload: Record<string, unknown> = {};

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/transaction/initialize')) {
      const ref = `BEX_MOCK_${crypto.randomBytes(3).toString('hex')}`;
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            authorization_url: 'https://checkout.paystack.com/pay',
            access_code: 'AC_1',
            reference: ref,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/transaction/verify/')) {
      return new Response(JSON.stringify(nextVerifyPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ status: false }), { status: 404 });
  }) as typeof fetch;

  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      paystackSecretOverride: secret,
      hmacSecretOverride: 'test-secret',
      fetchImpl: mockFetch,
    },
    async (baseUrl) => {
      const initRes = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          listingId: 'listing_hub_1',
          fulfillmentMethod: 'hub_pickup',
        }),
      });
      assert.equal(initRes.status, 200);
      const initJson = (await initRes.json()) as {
        orderId: string;
        reference: string;
        checkoutToken: string;
      };

      // Missing checkoutToken (even with expectedTotal) must fail 400
      const noToken = await fetch(`${baseUrl}/api/escrow/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({ reference: initJson.reference, expectedTotal: 1 }),
      });
      assert.equal(noToken.status, 400);

      // Invalid reference format
      const badRef = await fetch(`${baseUrl}/api/escrow/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          reference: 'bad ref $$$',
          checkoutToken: initJson.checkoutToken,
        }),
      });
      assert.equal(badRef.status, 400);

      // Unpaid/abandoned Paystack status -> 402
      nextVerifyPayload = {
        status: true,
        data: { status: 'abandoned', amount: 5000000, currency: 'NGN', reference: initJson.reference },
      };
      const abandoned = await fetch(`${baseUrl}/api/escrow/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          reference: initJson.reference,
          checkoutToken: initJson.checkoutToken,
        }),
      });
      assert.equal(abandoned.status, 402);

      // Reference mismatch -> 400
      nextVerifyPayload = {
        status: true,
        data: { status: 'success', amount: 5000000, currency: 'NGN', reference: 'BEX_OTHER_REF' },
      };
      const refMismatch = await fetch(`${baseUrl}/api/escrow/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          reference: initJson.reference,
          checkoutToken: initJson.checkoutToken,
        }),
      });
      assert.equal(refMismatch.status, 400);

      // Wrong currency (USD / missing) -> 400
      nextVerifyPayload = {
        status: true,
        data: { status: 'success', amount: 5000000, currency: 'USD', reference: initJson.reference },
      };
      const wrongCurrency = await fetch(`${baseUrl}/api/escrow/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          reference: initJson.reference,
          checkoutToken: initJson.checkoutToken,
        }),
      });
      assert.equal(wrongCurrency.status, 400);

      // 1-naira underpayment (4999900 kobo vs 5000000 required) -> 400 (NO tolerance!)
      nextVerifyPayload = {
        status: true,
        data: { status: 'success', amount: 4999900, currency: 'NGN', reference: initJson.reference },
      };
      const underpaid = await fetch(`${baseUrl}/api/escrow/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          reference: initJson.reference,
          checkoutToken: initJson.checkoutToken,
        }),
      });
      assert.equal(underpaid.status, 400);
    }
  );
});

test('Release & Refund ignore client overrides, block unauthorized dispute overrides, invalidate PINs, and validate recipients', async () => {
  const gateway = seedMarketplaceGateway();
  const h = 60 * 60 * 1000;

  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      paystackSecretOverride: '',
      hmacSecretOverride: 'test-secret',
      firestoreGateway: gateway,
    },
    async (baseUrl) => {
      // 1. Checkout & Verify item_1
      const initRes = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({ listingId: 'item_1', fulfillmentMethod: 'hub_pickup' }),
      });
      const initJson = (await initRes.json()) as {
        orderId: string;
        reference: string;
        checkoutToken: string;
      };

      const verifyRes = await fetch(`${baseUrl}/api/escrow/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          reference: initJson.reference,
          checkoutToken: initJson.checkoutToken,
        }),
      });
      assert.equal(verifyRes.status, 200);
      const verified = (await verifyRes.json()) as {
        orderCommitted: boolean;
        session: { orderId: string; handoffPin: string } & Record<string, unknown>;
      };
      assert.equal(verified.orderCommitted, true);
      assert.equal('handoffPinHash' in verified.session, false);
      const pin = verified.session.handoffPin;
      assert.match(pin, /^\d{6}$/);
      assert.ok(gateway.snapshot('escrowPins', initJson.orderId));

      // Idempotent duplicate verification returns 200 with orderCommitted: true
      const dupVerify = await fetch(`${baseUrl}/api/escrow/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          reference: initJson.reference,
          checkoutToken: initJson.checkoutToken,
        }),
      });
      assert.equal(dupVerify.status, 200);
      assert.equal((await dupVerify.json() as { orderCommitted: boolean }).orderCommitted, true);

      // 2. Non-admin release rejected (403)
      const studentRelease = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer seller-token',
        },
        body: JSON.stringify({ orderId: initJson.orderId, enteredPin: pin }),
      });
      assert.equal(studentRelease.status, 403);

      // 3. Unauthorized dispute override (bypassPinForDispute: true on active non-disputed non-overdue order) -> 403
      const illegalBypass = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: initJson.orderId,
          enteredPin: '',
          bypassPinForDispute: true,
        }),
      });
      assert.equal(illegalBypass.status, 403);

      // 4. Client-spoofed expectedPinHash cannot trick server into accepting wrong PIN
      const wrongPin = pin === '000000' ? '111111' : '000000';
      const spoofHashAttempt = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: initJson.orderId,
          enteredPin: wrongPin,
          expectedPinHash: computePinHmac(initJson.orderId, wrongPin, 'test-secret'),
          netSellerPayout: 9999999,
          recipientCode: 'RCP_ATTACKER',
        }),
      });
      assert.equal(spoofHashAttempt.status, 400);

      // 5. Transition state machine check: buyer cannot set ready_for_pickup (403), admin can!
      const buyerReady = await fetch(`${baseUrl}/api/escrow/transition`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({ orderId: initJson.orderId, nextStage: 'ready_for_pickup' }),
      });
      assert.equal(buyerReady.status, 403);

      const adminReady = await fetch(`${baseUrl}/api/escrow/transition`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({ orderId: initJson.orderId, nextStage: 'ready_for_pickup' }),
      });
      assert.equal(adminReady.status, 200);

      // 6. Valid release succeeds, marks listing sold, and invalidates (deletes) escrowPins/{orderId}
      const okRelease = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({ orderId: initJson.orderId, enteredPin: pin }),
      });
      assert.equal(okRelease.status, 200);
      assert.equal(gateway.snapshot('escrowPins', initJson.orderId), null);
      assert.equal(
        (gateway.snapshot('listings', 'item_1') as { status: string }).status,
        'sold'
      );

      // 7. Refunding an already-released order fails (409); transitioning settled order fails (409)
      const refundReleased = await fetch(`${baseUrl}/api/escrow/refund`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: initJson.orderId,
          paymentReference: initJson.reference,
          paymentProvider: 'test_escrow',
          reason: 'Late claim',
        }),
      });
      assert.equal(refundReleased.status, 409);

      const postReleaseDispute = await fetch(`${baseUrl}/api/escrow/transition`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          orderId: initJson.orderId,
          nextStage: 'disputed',
          disputeReason: 'Too late',
        }),
      });
      assert.equal(postReleaseDispute.status, 409);

      // 8. Overdue order allows admin bypassPinForDispute release
      const overdueOrderId = 'ord_overdue_1';
      gateway.seed('listings', 'listing_overdue', {
        id: 'listing_overdue',
        title: 'Casio Calculator',
        price: 20000,
        conditionGrade: 'Good',
        pickupLocation: 'Main Library Hub',
        sellerId: 'seller_uid',
        sellerName: 'Chidi S.',
        status: 'reserved',
        buyerId: 'buyer_uid',
        buyerName: 'Buyer',
      });
      gateway.seed('orders', overdueOrderId, {
        id: overdueOrderId,
        listingId: 'listing_overdue',
        listingTitle: 'Casio Calculator',
        price: 20000,
        pickupLocation: 'Main Library Hub',
        conditionGrade: 'Good',
        sellerId: 'seller_uid',
        sellerName: 'Chidi S.',
        buyerId: 'buyer_uid',
        buyerName: 'Buyer',
        status: 'reserved',
        meetupWindow: 'Today',
        fulfillmentMethod: 'hub_pickup',
        itemAmount: 20000,
        deliveryFee: 0,
        sellerCommission: 1000,
        netSellerPayout: 19000,
        escrowStatus: 'ready_for_pickup',
        paymentProvider: 'test_escrow',
        paymentReference: 'BEX_OVERDUE_1',
        handoffPinHash: computePinHmac(overdueOrderId, '123456', 'test-secret'),
        escrowStageUpdatedAt: new Date(Date.now() - 80 * h).toISOString(),
      });
      const overdueRelease = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: overdueOrderId,
          enteredPin: '',
          bypassPinForDispute: true,
        }),
      });
      assert.equal(overdueRelease.status, 200);
    }
  );
});

test('Live Paystack mode: webhook replay deduplication, wrong webhook currency, payout/refund concurrency & reconciliation, and invalid payout recipients', async () => {
  const secret = 'sk_test_live_mock_key';
  let transferCallCount = 0;
  let refundCallCount = 0;

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/transfer')) {
      transferCallCount += 1;
      await new Promise((r) => setTimeout(r, 25));
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            transfer_code: `TRF_LIVE_${transferCallCount}`,
            reference: 'trf_ord_live_1',
            status: 'success',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/refund')) {
      refundCallCount += 1;
      await new Promise((r) => setTimeout(r, 25));
      return new Response(
        JSON.stringify({ status: true, data: { id: 991827, status: 'pending' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ status: false, body: init?.body }), { status: 404 });
  }) as typeof fetch;

  const baseGateway = seedMarketplaceGateway();
  const pinHash = computePinHmac('ord_live_1', '246810', 'test-secret');

  baseGateway.seed('orders', 'ord_live_1', {
    id: 'ord_live_1',
    listingId: 'listing_hub_1',
    listingTitle: 'Sony WH-1000XM5 Headphones',
    price: 50000,
    pickupLocation: 'Science Quad Hub',
    conditionGrade: 'Mint',
    sellerId: 'seller_uid',
    sellerName: 'Chidi S.',
    buyerId: 'buyer_uid',
    buyerName: 'Buyer',
    status: 'reserved',
    meetupWindow: 'Today',
    fulfillmentMethod: 'hub_pickup',
    itemAmount: 50000,
    deliveryFee: 0,
    sellerCommission: 2500,
    netSellerPayout: 47500,
    escrowStatus: 'ready_for_pickup',
    paymentProvider: 'paystack',
    paymentReference: 'BEX_LIVE_1',
    handoffPinHash: pinHash,
  });

  // Also test order with test recipient in live mode -> 400
  baseGateway.seed('sellerPayouts', 'seller_bad_rcp', {
    uid: 'seller_bad_rcp',
    bankName: 'Test Bank',
    bankCode: '058',
    accountNumberMasked: '******0000',
    accountName: 'TEST',
    recipientCode: 'RCP_TEST_12345',
  });
  baseGateway.seed('orders', 'ord_bad_recipient', {
    id: 'ord_bad_recipient',
    listingId: 'listing_hub_2',
    listingTitle: 'iPad Air 5th Gen',
    price: 50000,
    pickupLocation: 'Engineering Hall Hub',
    conditionGrade: 'Excellent',
    sellerId: 'seller_bad_rcp',
    sellerName: 'Bad',
    buyerId: 'buyer_uid',
    buyerName: 'Buyer',
    status: 'reserved',
    meetupWindow: 'Today',
    fulfillmentMethod: 'hub_pickup',
    itemAmount: 50000,
    deliveryFee: 0,
    sellerCommission: 2500,
    netSellerPayout: 47500,
    escrowStatus: 'funded',
    paymentProvider: 'paystack',
    paymentReference: 'BEX_BAD_RCP',
    handoffPinHash: computePinHmac('ord_bad_recipient', '246810', 'test-secret'),
  });

  // Order for refund concurrency test
  baseGateway.seed('orders', 'ord_live_refund', {
    id: 'ord_live_refund',
    listingId: 'listing_hub_2',
    listingTitle: 'iPad Air 5th Gen',
    price: 50000,
    pickupLocation: 'Engineering Hall Hub',
    conditionGrade: 'Excellent',
    sellerId: 'seller_uid',
    sellerName: 'Chidi S.',
    buyerId: 'buyer_uid',
    buyerName: 'Buyer',
    status: 'reserved',
    meetupWindow: 'Today',
    fulfillmentMethod: 'hub_pickup',
    itemAmount: 50000,
    deliveryFee: 0,
    sellerCommission: 2500,
    netSellerPayout: 47500,
    escrowStatus: 'disputed',
    paymentProvider: 'paystack',
    paymentReference: 'BEX_LIVE_REFUND_1',
    handoffPinHash: computePinHmac('ord_live_refund', '112233', 'test-secret'),
    disputeReason: 'Item defect',
  });
  baseGateway.seed('escrowPins', 'ord_live_refund', {
    orderId: 'ord_live_refund',
    buyerId: 'buyer_uid',
    sellerId: 'seller_uid',
    pin: '112233',
  });

  // Wrap gateway to simulate a single transient commit failure on ord_live_1 release (tests payout reconciliation!)
  let failOnceOnReleaseCommit = true;
  const wrappedGateway = {
    getDocument: baseGateway.getDocument.bind(baseGateway),
    async commitWrites(writes: FirestoreWriteOp[], authToken: string) {
      if (
        failOnceOnReleaseCommit &&
        writes.some((w) => w.collection === 'orders' && w.id === 'ord_live_1')
      ) {
        failOnceOnReleaseCommit = false;
        throw new FirestoreGatewayError('Transient Firestore outage during release commit.', 502);
      }
      return baseGateway.commitWrites(writes, authToken);
    },
  };

  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      paystackSecretOverride: secret,
      hmacSecretOverride: 'test-secret',
      fetchImpl: mockFetch,
      firestoreGateway: wrappedGateway,
    },
    async (baseUrl) => {
      // 1. Webhook rejects invalid signature (401) & wrong currency (400)
      const payloadStr = JSON.stringify({
        event: 'charge.success',
        data: { id: 4455, reference: 'BEX_LIVE_1', status: 'success', amount: 5000000, currency: 'NGN' },
      });
      const badHook = await fetch(`${baseUrl}/api/escrow/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-paystack-signature': 'invalid_sig',
        },
        body: payloadStr,
      });
      assert.equal(badHook.status, 401);

      const usdHookBody = JSON.stringify({
        event: 'charge.success',
        data: { id: 4456, reference: 'BEX_LIVE_USD', status: 'success', amount: 5000000, currency: 'USD' },
      });
      const usdSig = crypto.createHmac('sha512', secret).update(usdHookBody).digest('hex');
      const usdHook = await fetch(`${baseUrl}/api/escrow/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-paystack-signature': usdSig,
        },
        body: usdHookBody,
      });
      assert.equal(usdHook.status, 400);

      // 2. Valid webhook processed once, replay marked duplicate: true
      const validSig = crypto.createHmac('sha512', secret).update(payloadStr).digest('hex');
      const hook1 = await fetch(`${baseUrl}/api/escrow/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-paystack-signature': validSig,
        },
        body: payloadStr,
      });
      assert.equal(hook1.status, 200);
      assert.equal((await hook1.json() as { duplicate: boolean }).duplicate, false);

      const hookReplay = await fetch(`${baseUrl}/api/escrow/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-paystack-signature': validSig,
        },
        body: payloadStr,
      });
      assert.equal(hookReplay.status, 200);
      assert.equal((await hookReplay.json() as { duplicate: boolean }).duplicate, true);

      // 3. Invalid payout recipient (RCP_TEST_* in live Paystack mode) -> 400
      const badRecipientRes = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: 'ord_bad_recipient',
          enteredPin: '246810',
        }),
      });
      assert.equal(badRecipientRes.status, 400);

      // 4. Payout reconciliation: first attempt succeeds Paystack /transfer then fails Firestore commit (502);
      // second attempt reconciles stored PayoutRecord and commits Firestore WITHOUT calling /transfer again!
      const releaseFailCommit = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: 'ord_live_1',
          enteredPin: '246810',
          netSellerPayout: 9999999,
          recipientCode: 'RCP_TAMPERED',
        }),
      });
      assert.equal(releaseFailCommit.status, 502);
      assert.equal(transferCallCount, 1);

      const releaseReconciled = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({ orderId: 'ord_live_1', enteredPin: '246810' }),
      });
      assert.equal(releaseReconciled.status, 200);
      assert.equal(transferCallCount, 1); // Did NOT double-pay!

      // Sequential retry on already-released order -> 200 idempotent, still 1 transfer
      const releaseIdempotent = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({ orderId: 'ord_live_1', enteredPin: '246810' }),
      });
      assert.equal(releaseIdempotent.status, 200);
      assert.equal(transferCallCount, 1);

      // 5. Concurrent refund requests: only 1 hits Paystack /refund; duplicate gets 409 lock, sequential retry gets 200 idempotent
      const [refA, refB] = await Promise.all([
        fetch(`${baseUrl}/api/escrow/refund`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
          body: JSON.stringify({
            orderId: 'ord_live_refund',
            paymentReference: 'ignored',
            paymentProvider: 'test_escrow',
            reason: 'Item failed hub inspection',
          }),
        }),
        fetch(`${baseUrl}/api/escrow/refund`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
          body: JSON.stringify({
            orderId: 'ord_live_refund',
            paymentReference: 'ignored',
            paymentProvider: 'test_escrow',
            reason: 'Item failed hub inspection',
          }),
        }),
      ]);
      const statuses = [refA.status, refB.status].sort();
      assert.deepEqual(statuses, [200, 409]);
      assert.equal(refundCallCount, 1);
      assert.equal(baseGateway.snapshot('escrowPins', 'ord_live_refund'), null);

      const refRetry = await fetch(`${baseUrl}/api/escrow/refund`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: 'ord_live_refund',
          paymentReference: 'BEX_LIVE_REFUND_1',
          paymentProvider: 'paystack',
          reason: 'Retry check',
        }),
      });
      assert.equal(refRetry.status, 200);
      assert.equal(refundCallCount, 1);

      // Releasing a refunded order must fail 409
      const releaseRefunded = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({ orderId: 'ord_live_refund', enteredPin: '112233' }),
      });
      assert.equal(releaseRefunded.status, 409);
    }
  );
});

test('RedisSecurityStore enforces atomic concurrent PIN failures over real RESP2 TCP and fails closed (503) when Redis is unavailable', async () => {
  await withMockRedisServer(async (redisUrl) => {
    const redisStore = new RedisSecurityStore(redisUrl, 2000);
    const gateway = seedMarketplaceGateway();
    const pinHash = computePinHmac('ord_redis_pin', '778899', 'test-secret');
    gateway.seed('orders', 'ord_redis_pin', {
      id: 'ord_redis_pin',
      listingId: 'item_1',
      listingTitle: 'Apple MacBook Air M2 256GB',
      price: 60000,
      pickupLocation: 'Main Library Hub',
      conditionGrade: 'Excellent',
      sellerId: 'seller_uid',
      sellerName: 'Chidi S.',
      buyerId: 'buyer_uid',
      buyerName: 'Buyer',
      status: 'reserved',
      meetupWindow: 'Today',
      fulfillmentMethod: 'hub_pickup',
      itemAmount: 60000,
      deliveryFee: 0,
      sellerCommission: 3000,
      netSellerPayout: 57000,
      escrowStatus: 'funded',
      paymentProvider: 'test_escrow',
      paymentReference: 'BEX_REDIS_PIN',
      handoffPinHash: pinHash,
    });

    // Fire 5 concurrent PIN failures directly against RedisSecurityStore -> atomic Lua increments to 5 and locks!
    const concurrentFailures = await Promise.all([
      redisStore.recordPinFailure('ord_direct_conc', 5, 15 * 60 * 1000),
      redisStore.recordPinFailure('ord_direct_conc', 5, 15 * 60 * 1000),
      redisStore.recordPinFailure('ord_direct_conc', 5, 15 * 60 * 1000),
      redisStore.recordPinFailure('ord_direct_conc', 5, 15 * 60 * 1000),
      redisStore.recordPinFailure('ord_direct_conc', 5, 15 * 60 * 1000),
    ]);
    assert.equal(concurrentFailures.some((r) => r.locked), true);
    const lockState = await redisStore.getPinLockout('ord_direct_conc');
    assert.equal(lockState.count, 5);
    assert.ok(lockState.lockedUntilMs > Date.now());

    // End-to-end HTTP sequential/concurrent PIN lockout against RedisSecurityStore
    await withServer(
      {
        verifyToken: makeMockVerifyToken(),
        paystackSecretOverride: '',
        hmacSecretOverride: 'test-secret',
        securityStore: redisStore,
        firestoreGateway: gateway,
      },
      async (baseUrl) => {
        for (let i = 0; i < 4; i++) {
          const r = await fetch(`${baseUrl}/api/escrow/release`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: 'Bearer admin-token',
            },
            body: JSON.stringify({ orderId: 'ord_redis_pin', enteredPin: '000000' }),
          });
          assert.equal(r.status, 400);
        }
        const fifth = await fetch(`${baseUrl}/api/escrow/release`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
          body: JSON.stringify({ orderId: 'ord_redis_pin', enteredPin: '000000' }),
        });
        assert.equal(fifth.status, 429);

        // Even the real PIN is locked out with 429
        const rightPinWhileLocked = await fetch(`${baseUrl}/api/escrow/release`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
          body: JSON.stringify({ orderId: 'ord_redis_pin', enteredPin: '778899' }),
        });
        assert.equal(rightPinWhileLocked.status, 429);
      }
    );
  });

  // Closed port Redis URL -> MUST fail closed with 503 (never silent memory fallback)
  const deadPortServer = net.createServer();
  await new Promise<void>((resolve) => deadPortServer.listen(0, '127.0.0.1', () => resolve()));
  const deadPort = (deadPortServer.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => deadPortServer.close(() => resolve()));

  const brokenRedis = new RedisSecurityStore(`redis://127.0.0.1:${deadPort}`, 500);
  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      paystackSecretOverride: 'sk_test_fail_closed',
      hmacSecretOverride: 'test-secret',
      securityStore: brokenRedis,
    },
    async (baseUrl) => {
      const coRes = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({ listingId: 'item_1', fulfillmentMethod: 'hub_pickup' }),
      });
      assert.equal(coRes.status, 503);

      const relRes = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({ orderId: 'ord_any', enteredPin: '123456' }),
      });
      assert.equal(relRes.status, 503);

      const hookBody = JSON.stringify({
        event: 'charge.success',
        data: { id: 1, reference: 'BEX_DOWN', status: 'success', amount: 5000000, currency: 'NGN' },
      });
      const sig = crypto
        .createHmac('sha512', 'sk_test_fail_closed')
        .update(hookBody)
        .digest('hex');
      const hookRes = await fetch(`${baseUrl}/api/escrow/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-paystack-signature': sig,
        },
        body: hookBody,
      });
      assert.equal(hookRes.status, 503);
    }
  );
});

test('Concurrent requests for the same listing and same order prevent double-purchase and payout races', async () => {
  const gateway = seedMarketplaceGateway();
  let releaseCommitCount = 0;
  const timedGateway = {
    getDocument: gateway.getDocument.bind(gateway),
    async commitWrites(writes: FirestoreWriteOp[], authToken: string) {
      if (
        writes.some(
          (w) => w.type !== 'delete' && w.collection === 'orders' && w.data.escrowStatus === 'released'
        )
      ) {
        releaseCommitCount += 1;
      }
      await new Promise((r) => setTimeout(r, 15));
      return gateway.commitWrites(writes, authToken);
    },
  };
  let transferCalls = 0;

  const mockFetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/transfer')) {
      transferCalls += 1;
      await new Promise((r) => setTimeout(r, 30));
      return new Response(
        JSON.stringify({
          status: true,
          data: { transfer_code: 'TRF_CONC_1', reference: 'trf_ord_conc', status: 'success' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ status: false }), { status: 404 });
  }) as typeof fetch;

  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      paystackSecretOverride: '',
      hmacSecretOverride: 'test-secret',
      firestoreGateway: timedGateway,
      fetchImpl: mockFetch,
    },
    async (baseUrl) => {
      // Two buyers initialize checkout for the SAME verified listing listing_hub_1
      const [c1, c2] = await Promise.all([
        fetch(`${baseUrl}/api/escrow/checkout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer buyer-token',
          },
          body: JSON.stringify({ listingId: 'listing_hub_1', fulfillmentMethod: 'hub_pickup' }),
        }),
        fetch(`${baseUrl}/api/escrow/checkout`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer other-buyer-token',
          },
          body: JSON.stringify({ listingId: 'listing_hub_1', fulfillmentMethod: 'hub_pickup' }),
        }),
      ]);
      assert.equal(c1.status, 200);
      assert.equal(c2.status, 200);
      const j1 = (await c1.json()) as { reference: string; checkoutToken: string; orderId: string };
      const j2 = (await c2.json()) as { reference: string; checkoutToken: string; orderId: string };

      // Both verify simultaneously: Firestore optimistic concurrency (expectedUpdateTime) ensures ONLY ONE reserves listing_hub_1!
      const [v1, v2] = await Promise.all([
        fetch(`${baseUrl}/api/escrow/verify-payment`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer buyer-token',
          },
          body: JSON.stringify({ reference: j1.reference, checkoutToken: j1.checkoutToken }),
        }),
        fetch(`${baseUrl}/api/escrow/verify-payment`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer other-buyer-token',
          },
          body: JSON.stringify({ reference: j2.reference, checkoutToken: j2.checkoutToken }),
        }),
      ]);
      const vStatuses = [v1.status, v2.status].sort();
      assert.deepEqual(vStatuses, [200, 409]);

      // Concurrent payout release on same order -> only 1 succeeds and commits once
      const winJson = (await (v1.status === 200 ? v1 : v2).json()) as {
        session: { orderId: string; handoffPin: string };
      };
      const [r1, r2] = await Promise.all([
        fetch(`${baseUrl}/api/escrow/release`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
          body: JSON.stringify({
            orderId: winJson.session.orderId,
            enteredPin: winJson.session.handoffPin,
          }),
        }),
        fetch(`${baseUrl}/api/escrow/release`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
          body: JSON.stringify({
            orderId: winJson.session.orderId,
            enteredPin: winJson.session.handoffPin,
          }),
        }),
      ]);
      assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
      assert.equal(releaseCommitCount, 1);
      assert.equal(transferCalls, 0);
    }
  );

  // Also test concurrent release in live Paystack mode with artificial delay on /transfer
  const liveGateway = seedMarketplaceGateway();
  liveGateway.seed('orders', 'ord_conc', {
    id: 'ord_conc',
    listingId: 'listing_hub_1',
    listingTitle: 'Sony WH-1000XM5 Headphones',
    price: 50000,
    pickupLocation: 'Science Quad Hub',
    conditionGrade: 'Mint',
    sellerId: 'seller_uid',
    sellerName: 'Chidi S.',
    buyerId: 'buyer_uid',
    buyerName: 'Buyer',
    status: 'reserved',
    meetupWindow: 'Today',
    fulfillmentMethod: 'hub_pickup',
    itemAmount: 50000,
    deliveryFee: 0,
    sellerCommission: 2500,
    netSellerPayout: 47500,
    escrowStatus: 'funded',
    paymentProvider: 'paystack',
    paymentReference: 'BEX_CONC_1',
    handoffPinHash: computePinHmac('ord_conc', '556677', 'test-secret'),
  });

  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      paystackSecretOverride: 'sk_test_conc_live',
      hmacSecretOverride: 'test-secret',
      firestoreGateway: liveGateway,
      fetchImpl: mockFetch,
    },
    async (baseUrl) => {
      const [p1, p2] = await Promise.all([
        fetch(`${baseUrl}/api/escrow/release`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
          body: JSON.stringify({ orderId: 'ord_conc', enteredPin: '556677' }),
        }),
        fetch(`${baseUrl}/api/escrow/release`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
          body: JSON.stringify({ orderId: 'ord_conc', enteredPin: '556677' }),
        }),
      ]);
      assert.deepEqual([p1.status, p2.status].sort(), [200, 409]);
      assert.equal(transferCalls, 1);
    }
  );
});

test('Composite indexes and blueprint schema cover escrow and catalog scale queries', () => {
  const blueprint = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf-8')
  ) as {
    entities: Record<string, { properties?: Record<string, unknown> }>;
    firestore: Record<string, unknown>;
  };
  const indexes = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'firestore.indexes.json'), 'utf-8')
  ) as {
    indexes: Array<{ collectionGroup: string; fields: Array<{ fieldPath: string }> }>;
  };

  assert.ok(blueprint.entities.Order?.properties?.refundReference);
  assert.ok(blueprint.entities.Order?.properties?.escrowStageUpdatedAt);
  assert.ok(blueprint.entities.ListingQuestion);
  assert.ok(blueprint.entities.ListingMedia);
  assert.ok(blueprint.firestore['/listingQuestions/{questionId}']);
  assert.ok(blueprint.firestore['/listingMedia/{listingId}']);

  assert.ok(
    indexes.indexes.some(
      (idx) =>
        idx.collectionGroup === 'listings' &&
        idx.fields.some((f) => f.fieldPath === 'category') &&
        idx.fields.some((f) => f.fieldPath === 'createdAt')
    )
  );
  assert.ok(
    indexes.indexes.some(
      (idx) =>
        idx.collectionGroup === 'orders' &&
        idx.fields.some((f) => f.fieldPath === 'buyerId') &&
        idx.fields.some((f) => f.fieldPath === 'createdAt')
    )
  );
  assert.ok(
    indexes.indexes.some(
      (idx) =>
        idx.collectionGroup === 'listingQuestions' &&
        idx.fields.some((f) => f.fieldPath === 'listingId') &&
        idx.fields.some((f) => f.fieldPath === 'createdAt')
    )
  );
});

test('Hostile text normalization & safe image URI allowlist defeat stealth bypasses and SVG/SSRF URIs', () => {
  const stealthPhone = 'Call 080\u200B3123\u200B4567\uFEFF now';
  assert.equal(normalizeHostileText(stealthPhone), 'Call 08031234567 now');
  assert.ok(detectOffPlatformContact(stealthPhone));
  assert.ok(detectOffPlatformContact('Check ｗａ\u200B．ｍｅ/campus'));
  assert.ok(detectOffPlatformContact('Visit \u202Ehttps://bit.ly/deal'));

  assert.equal(isSafeImageUri('/src/assets/images/laptop.jpg'), true);
  assert.equal(isSafeImageUri('data:image/jpeg;base64,/9j/4AAQSkZJRg=='), true);
  assert.equal(isSafeImageUri('data:image/webp;base64,UklGRh4AAABXRUJQ'), true);
  assert.equal(
    isSafeImageUri('data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIj4='),
    false
  );
  assert.equal(isSafeImageUri('javascript:alert(1)'), false);
  assert.equal(isSafeImageUri('https://evil.example/tracker.png'), false);
  assert.equal(isSafeImageUri('/src/assets/images/../../etc/passwd.jpg'), false);
});

test('HTTP security gates reject non-JSON, oversized payloads, prototype pollution, unexpected fields, and untrusted origins', async () => {
  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      paystackSecretOverride: '',
      hmacSecretOverride: 'hostile-gate-secret',
      trustedOriginOverride: 'https://bexxchange.campus.edu.ng',
    },
    async (baseUrl) => {
      const cfg = await fetch(`${baseUrl}/api/escrow/config`);
      assert.equal(cfg.status, 200);
      assert.equal(cfg.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(cfg.headers.get('x-frame-options'), 'SAMEORIGIN');
      assert.equal(cfg.headers.get('referrer-policy'), 'no-referrer');
      assert.match(cfg.headers.get('content-security-policy') || '', /object-src 'none'/);

      const corsDenied = await fetch(`${baseUrl}/api/escrow/config`, {
        headers: { Origin: 'https://attacker.example' },
      });
      assert.equal(corsDenied.status, 403);

      const nonJson = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain',
          Authorization: 'Bearer buyer-token',
        },
        body: 'listingId=item_1',
      });
      assert.equal(nonJson.status, 415);

      const hugeBody = JSON.stringify({
        listingId: 'item_1',
        deliveryAddress: 'A'.repeat(70000),
      });
      const tooBig = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: hugeBody,
      });
      assert.equal(tooBig.status, 413);

      const protoPollute = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: '{"__proto__":{"isAdmin":true},"listingId":"item_1"}',
      });
      assert.equal(protoPollute.status, 400);

      const extraField = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          listingId: 'item_1',
          adminOverride: true,
        }),
      });
      assert.equal(extraField.status, 400);

      const nestedPoison = validateStrictBody(
        JSON.parse('{"deliveryAddress":"Hall","constructor":{"prototype":{"pwn":1}}}'),
        ['deliveryAddress']
      );
      assert.equal(nestedPoison.ok, false);
    }
  );
});

test('Stateless checkoutToken works across independent instances, pins Paystack callback_url, and locks replayed payment references (409)', async () => {
  const secret = 'sk_test_multi_instance_key';
  const signingSecret = 'shared-hmac-secret-across-pods';
  let capturedPaystackInitBody: Record<string, unknown> | null = null;
  let issuedOrderId = '';

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/transaction/initialize')) {
      capturedPaystackInitBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const ref = String(capturedPaystackInitBody.reference || 'BEX_REF');
      issuedOrderId = String(
        (capturedPaystackInitBody.metadata as { orderId?: string } | undefined)?.orderId || ''
      );
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            authorization_url: 'https://checkout.paystack.com/mock-session',
            access_code: 'AC_MOCK_123',
            reference: ref,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/transaction/verify/')) {
      const ref = url.split('/transaction/verify/')[1];
      return new Response(
        JSON.stringify({
          status: true,
          data: {
            status: 'success',
            amount: 5000000,
            currency: 'NGN',
            channel: 'bank_transfer',
            reference: ref,
            metadata: {
              buyerId: 'buyer_uid',
              orderId: issuedOrderId,
              listingId: 'listing_hub_1',
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ status: false }), { status: 404 });
  }) as typeof fetch;

  let mintedRef = '';
  let mintedToken = '';

  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      paystackSecretOverride: secret,
      hmacSecretOverride: signingSecret,
      trustedOriginOverride: 'https://bexxchange.campus.edu.ng',
      fetchImpl: mockFetch,
    },
    async (baseUrlA) => {
      const initRes = await fetch(`${baseUrlA}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          listingId: 'listing_hub_1',
          fulfillmentMethod: 'hub_pickup',
          deliveryAddress: '',
          meetupWindow: 'Friday 2 PM',
          callbackUrl: 'https://evil-phishing.example/redirect',
        }),
      });
      assert.equal(initRes.status, 200);
      const initJson = (await initRes.json()) as { reference: string; checkoutToken: string };
      mintedRef = initJson.reference;
      mintedToken = initJson.checkoutToken;
      assert.ok(mintedToken.startsWith('v1.'));
      assert.ok(capturedPaystackInitBody);
      assert.equal(capturedPaystackInitBody.callback_url, 'https://bexxchange.campus.edu.ng');
    }
  );

  const sharedStoreB = new MemoryBoundedSecurityStore();
  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      paystackSecretOverride: secret,
      hmacSecretOverride: signingSecret,
      securityStore: sharedStoreB,
      fetchImpl: mockFetch,
    },
    async (baseUrlB) => {
      const tampered = await fetch(`${baseUrlB}/api/escrow/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          reference: mintedRef,
          checkoutToken: `${mintedToken.slice(0, -4)}AAAA`,
        }),
      });
      assert.equal(tampered.status, 400);

      const verified = await fetch(`${baseUrlB}/api/escrow/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          reference: mintedRef,
          checkoutToken: mintedToken,
        }),
      });
      assert.equal(verified.status, 200);

      // Different checkout order attempting to replay the same reference gets 409 Conflict
      const replayToken = sealCheckoutPayload(
        {
          orderId: 'ord_replayed_other',
          reference: mintedRef,
          listingId: 'listing_hub_2',
          buyerId: 'buyer_uid',
          sellerId: 'seller_uid',
          fulfillmentMethod: 'hub_pickup',
          deliveryAddress: '',
          meetupWindow: 'Saturday',
          itemAmount: 50000,
          deliveryFee: 0,
          totalCharge: 50000,
          sellerCommission: 2500,
          netSellerPayout: 47500,
          handoffPin: '123456',
          handoffPinHash: 'hmac_v1:deadbeef',
          mode: 'paystack',
          exp: Date.now() + 60000,
        },
        signingSecret
      );
      const replayRes = await fetch(`${baseUrlB}/api/escrow/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          reference: mintedRef,
          checkoutToken: replayToken,
        }),
      });
      assert.equal(replayRes.status, 409);
    }
  );
});

test('Production fails closed (503) when secrets are missing unless explicit staging flag is enabled', async () => {
  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      isProductionOverride: true,
      allowTestEscrowOverride: false,
      paystackSecretOverride: '',
      hmacSecretOverride: '',
    },
    async (baseUrl) => {
      const cfgRes = await fetch(`${baseUrl}/api/escrow/config`);
      assert.equal(cfgRes.status, 200);
      const cfg = (await cfgRes.json()) as { productionBlocked: boolean };
      assert.equal(cfg.productionBlocked, true);

      const checkoutBlocked = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({ listingId: 'item_1' }),
      });
      assert.equal(checkoutBlocked.status, 503);

      const releaseBlocked = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({ orderId: 'ord_1', enteredPin: '123456' }),
      });
      assert.equal(releaseBlocked.status, 503);
    }
  );

  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      isProductionOverride: true,
      allowTestEscrowOverride: true,
      paystackSecretOverride: '',
      hmacSecretOverride: 'staging-hmac-secret',
    },
    async (baseUrl) => {
      const cfgRes = await fetch(`${baseUrl}/api/escrow/config`);
      const cfg = (await cfgRes.json()) as {
        productionBlocked: boolean;
        stagingFallback: boolean;
      };
      assert.equal(cfg.productionBlocked, false);
      assert.equal(cfg.stagingFallback, true);

      const checkoutAllowed = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({ listingId: 'item_1' }),
      });
      assert.equal(checkoutAllowed.status, 200);
    }
  );
});

test('MemoryBoundedSecurityStore enforces rate limits and rejects expired sealed checkout tokens', async () => {
  const store = new MemoryBoundedSecurityStore();
  const r1 = await store.consumeRateLimit('ip:1.2.3.4', 2, 60000);
  const r2 = await store.consumeRateLimit('ip:1.2.3.4', 2, 60000);
  const r3 = await store.consumeRateLimit('ip:1.2.3.4', 2, 60000);
  assert.equal(r1.allowed, true);
  assert.equal(r2.allowed, true);
  assert.equal(r3.allowed, false);
  assert.ok(r3.retryAfterSeconds >= 1);

  const expiredToken = sealCheckoutPayload(
    {
      orderId: 'ord_exp',
      reference: 'BEX_EXP',
      listingId: 'item_1',
      buyerId: 'buyer_uid',
      sellerId: 'seller_uid',
      fulfillmentMethod: 'hub_pickup',
      deliveryAddress: '',
      meetupWindow: 'Today',
      itemAmount: 5000,
      deliveryFee: 0,
      totalCharge: 5000,
      sellerCommission: 250,
      netSellerPayout: 4750,
      handoffPin: '123456',
      handoffPinHash: 'hmac_v1:00',
      mode: 'test_escrow',
      exp: 1000,
    },
    'unit-secret'
  );
  assert.equal(unsealCheckoutPayload(expiredToken, 'unit-secret', 2000), null);
});

test('Placeholder secret detection enables safe Test Escrow and placeholder checklist modes', async () => {
  assert.equal(isPlaceholderSecret(''), true);
  assert.equal(isPlaceholderSecret('PLACEHOLDER_PAYSTACK_SECRET_KEY'), true);
  assert.equal(isPlaceholderSecret('MY_GEMINI_API_KEY'), true);
  assert.equal(isPlaceholderSecret('YOUR_SECRET_HERE'), true);
  assert.equal(isPlaceholderSecret('sk_test_real_1234567890'), false);

  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      isProductionOverride: true,
      allowTestEscrowOverride: true,
      paystackSecretOverride: 'PLACEHOLDER_PAYSTACK_SECRET_KEY',
      hmacSecretOverride: 'PLACEHOLDER_ESCROW_SIGNING_SECRET',
      geminiApiKeyOverride: 'MY_GEMINI_API_KEY',
    },
    async (baseUrl) => {
      const cfgRes = await fetch(`${baseUrl}/api/escrow/config`);
      assert.equal(cfgRes.status, 200);
      const cfg = (await cfgRes.json()) as {
        mode: string;
        paystackEnabled: boolean;
        stagingFallback: boolean;
        productionBlocked: boolean;
      };
      assert.equal(cfg.mode, 'test_escrow');
      assert.equal(cfg.paystackEnabled, false);
      assert.equal(cfg.stagingFallback, true);
      assert.equal(cfg.productionBlocked, false);

      const checklistRes = await fetch(`${baseUrl}/api/verification-checklist`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          title: 'MacBook Air M2',
          category: 'Electronics',
          conditionGrade: 'Excellent',
        }),
      });
      assert.equal(checklistRes.status, 200);
      const checklistJson = (await checklistRes.json()) as {
        mode: string;
        checks: Array<{ id: string; label: string; guidance: string; passed: boolean }>;
      };
      assert.equal(checklistJson.mode, 'placeholder');
      assert.ok(checklistJson.checks.length >= 4);
    }
  );
});
