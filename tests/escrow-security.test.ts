import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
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
} from '../src/lib/escrowCore.ts';
import {
  MemoryBoundedSecurityStore,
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

async function withServer<T>(
  options: CreateServerOptions,
  fn: (baseUrl: string) => Promise<T>
): Promise<T> {
  const app = createApp(options);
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

test('getEscrowOverdueInfo flags overdue stages accurately and ignores settled/disputed', () => {
  const now = Date.UTC(2026, 5, 10, 12, 0, 0);
  const h = 60 * 60 * 1000;

  assert.equal(
    getEscrowOverdueInfo(
      { escrowStatus: 'funded', escrowStageUpdatedAt: now - 47 * h },
      now
    ).isOverdue,
    false
  );
  const fundedOver = getEscrowOverdueInfo(
    { escrowStatus: 'funded', escrowStageUpdatedAt: now - 49 * h },
    now
  );
  assert.equal(fundedOver.isOverdue, true);
  assert.equal(fundedOver.hoursElapsed, 49);

  assert.equal(
    getEscrowOverdueInfo(
      { escrowStatus: 'ready_for_pickup', escrowStageUpdatedAt: now - 71 * h },
      now
    ).isOverdue,
    false
  );
  assert.equal(
    getEscrowOverdueInfo(
      { escrowStatus: 'ready_for_pickup', escrowStageUpdatedAt: now - 73 * h },
      now
    ).isOverdue,
    true
  );
  assert.equal(
    getEscrowOverdueInfo(
      { escrowStatus: 'out_for_delivery', escrowStageUpdatedAt: now - 73 * h },
      now
    ).isOverdue,
    true
  );

  assert.equal(
    getEscrowOverdueInfo(
      { escrowStatus: 'handoff_confirmed', escrowStageUpdatedAt: now - 23 * h },
      now
    ).isOverdue,
    false
  );
  assert.equal(
    getEscrowOverdueInfo(
      { escrowStatus: 'handoff_confirmed', escrowStageUpdatedAt: now - 25 * h },
      now
    ).isOverdue,
    true
  );

  assert.equal(
    getEscrowOverdueInfo(
      { escrowStatus: 'released', escrowStageUpdatedAt: now - 200 * h },
      now
    ).isOverdue,
    false
  );
  assert.equal(
    getEscrowOverdueInfo(
      { escrowStatus: 'refunded', escrowStageUpdatedAt: now - 200 * h },
      now
    ).isOverdue,
    false
  );
  assert.equal(
    getEscrowOverdueInfo(
      { escrowStatus: 'disputed', escrowStageUpdatedAt: now - 200 * h },
      now
    ).isOverdue,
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

  const rawBody = Buffer.from(JSON.stringify({ event: 'charge.success', data: { reference: 'BEX_1' } }));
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

      // Admin passes auth & validation check (400 when title is empty)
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

test('Escrow checkout, buyer isolation, PIN lockout, release, and refund routes enforce security controls', async () => {
  await withServer(
    {
      verifyToken: makeMockVerifyToken(),
      paystackSecretOverride: '',
      hmacSecretOverride: 'test-secret',
    },
    async (baseUrl) => {
      // 1. Buyer initializes checkout
      const initRes = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          listingId: 'item_1',
          sellerId: 'seller_uid',
          itemPrice: 60000,
          fulfillmentMethod: 'hub_pickup',
          deliveryAddress: '',
          meetupWindow: 'Weekdays, 12:00 PM - 2:00 PM',
        }),
      });
      assert.equal(initRes.status, 200);
      const initJson = (await initRes.json()) as {
        orderId: string;
        reference: string;
        handoffPin: string;
        handoffPinHash: string;
        totalCharge: number;
        netSellerPayout: number;
      };
      assert.equal(initJson.totalCharge, 60000);
      assert.equal(initJson.netSellerPayout, 57000);
      assert.ok(initJson.handoffPinHash.startsWith('hmac_v1:'));

      // 2. Cross-buyer verify attempt is blocked (403)
      const crossBuyerVerify = await fetch(`${baseUrl}/api/escrow/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer other-buyer-token',
        },
        body: JSON.stringify({ reference: initJson.reference }),
      });
      assert.equal(crossBuyerVerify.status, 403);

      // 3. Original buyer verify succeeds and returns session metadata
      const buyerVerify = await fetch(`${baseUrl}/api/escrow/verify-payment`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({ reference: initJson.reference }),
      });
      assert.equal(buyerVerify.status, 200);
      const verifiedJson = (await buyerVerify.json()) as {
        verified: boolean;
        session?: { orderId: string; handoffPin: string };
      };
      assert.equal(verifiedJson.verified, true);
      assert.equal(verifiedJson.session?.orderId, initJson.orderId);
      assert.equal(verifiedJson.session?.handoffPin, initJson.handoffPin);

      // 4. Non-admin release rejected (403)
      const nonAdminRelease = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          orderId: initJson.orderId,
          enteredPin: initJson.handoffPin,
          expectedPinHash: initJson.handoffPinHash,
          netSellerPayout: initJson.netSellerPayout,
        }),
      });
      assert.equal(nonAdminRelease.status, 403);

      // 5. Brute-force PIN lockout after 5 wrong guesses
      const wrongPin = initJson.handoffPin === '000000' ? '111111' : '000000';
      for (let i = 1; i <= 4; i++) {
        const wrongRes: globalThis.Response = await fetch(`${baseUrl}/api/escrow/release`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer admin-token',
          },
          body: JSON.stringify({
            orderId: initJson.orderId,
            enteredPin: wrongPin,
            expectedPinHash: initJson.handoffPinHash,
            netSellerPayout: initJson.netSellerPayout,
          }),
        });
        assert.equal(wrongRes.status, 400);
      }
      const fifthWrong = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: initJson.orderId,
          enteredPin: wrongPin,
          expectedPinHash: initJson.handoffPinHash,
          netSellerPayout: initJson.netSellerPayout,
        }),
      });
      assert.equal(fifthWrong.status, 429);

      // Even the right PIN is locked while lockout is active
      const lockedRightPin = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: initJson.orderId,
          enteredPin: initJson.handoffPin,
          expectedPinHash: initJson.handoffPinHash,
          netSellerPayout: initJson.netSellerPayout,
        }),
      });
      assert.equal(lockedRightPin.status, 429);

      // 6. Fresh order succeeds on valid PIN
      const freshPinHash = computePinHmac('ord_fresh', '654321', 'test-secret');
      const okRelease = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: 'ord_fresh',
          enteredPin: '654321',
          expectedPinHash: freshPinHash,
          netSellerPayout: 47500,
        }),
      });
      assert.equal(okRelease.status, 200);
      const okReleaseJson = (await okRelease.json()) as { released: boolean };
      assert.equal(okReleaseJson.released, true);

      // 7. Refund rejects non-admin and succeeds idempotently for admin
      const nonAdminRefund = await fetch(`${baseUrl}/api/escrow/refund`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer seller-token',
        },
        body: JSON.stringify({
          orderId: initJson.orderId,
          paymentReference: initJson.reference,
          paymentProvider: 'test_escrow',
          reason: 'Buyer cancelled overdue pickup',
        }),
      });
      assert.equal(nonAdminRefund.status, 403);

      const adminRefund = await fetch(`${baseUrl}/api/escrow/refund`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: initJson.orderId,
          paymentReference: initJson.reference,
          paymentProvider: 'test_escrow',
          reason: 'Buyer cancelled overdue pickup',
        }),
      });
      assert.equal(adminRefund.status, 200);
      const refundJson = (await adminRefund.json()) as {
        refunded: boolean;
        refundReference: string;
      };
      assert.equal(refundJson.refunded, true);
      assert.ok(refundJson.refundReference.startsWith('RFD_'));
    }
  );
});

test('Live Paystack mode validates webhook HMAC-SHA512, transfer idempotency, and Paystack refunds', async () => {
  const secret = 'sk_test_live_mock_key';
  const fetchCalls: { url: string; body?: string }[] = [];

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    fetchCalls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
    if (url.includes('/transfer')) {
      return new Response(
        JSON.stringify({
          status: true,
          data: { transfer_code: 'TRF_LIVE_001', reference: 'trf_ord_live_1', status: 'success' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url.includes('/refund')) {
      return new Response(
        JSON.stringify({ status: true, data: { id: 991827, status: 'pending' } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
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
      // Webhook rejects invalid signature
      const payloadStr = JSON.stringify({
        event: 'charge.success',
        data: { reference: 'BEX_LIVE_1', status: 'success', amount: 5000000 },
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

      const validSig = crypto.createHmac('sha512', secret).update(payloadStr).digest('hex');
      const goodHook = await fetch(`${baseUrl}/api/escrow/webhook`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-paystack-signature': validSig,
        },
        body: payloadStr,
      });
      assert.equal(goodHook.status, 200);

      // Transfer uses deterministic reference: trf_<orderId>
      const pinHash = computePinHmac('ord_live_1', '246810', 'test-secret');
      const releaseRes = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: 'ord_live_1',
          enteredPin: '246810',
          expectedPinHash: pinHash,
          netSellerPayout: 47500,
          recipientCode: 'RCP_real_nuban_123',
        }),
      });
      assert.equal(releaseRes.status, 200);
      const transferCall = fetchCalls.find((c) => c.url.includes('/transfer'));
      assert(transferCall && transferCall.body);
      const transferBody = JSON.parse(transferCall.body) as { reference: string; amount: number };
      assert.equal(transferBody.reference, 'trf_ord_live_1');
      assert.equal(transferBody.amount, 4750000);

      // Paystack live refund call
      const refundRes = await fetch(`${baseUrl}/api/escrow/refund`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: 'ord_live_refund',
          paymentReference: 'BEX_LIVE_1',
          paymentProvider: 'paystack',
          reason: 'Item failed hub verification',
        }),
      });
      assert.equal(refundRes.status, 200);
      const refundJson = (await refundRes.json()) as {
        mode: string;
        refundReference: string;
      };
      assert.equal(refundJson.mode, 'paystack');
      assert.equal(refundJson.refundReference, 'RFD_991827');
    }
  );
});

test('Firestore rules, split media, and 45k composite indexes preserve security and scale invariants', () => {
  const rules = fs.readFileSync(path.resolve(process.cwd(), 'firestore.rules'), 'utf-8');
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

  assert.match(rules, /allow list:\s*if false;/);
  assert.match(rules, /exists\(\/databases\/\$\(database\)\/documents\/sellerPayouts\/\$\(existing\(\)\.sellerId\)\)/);
  assert.match(rules, /function isOrderMatchingListing\(orderData, listingData\)/);
  assert.match(rules, /function hasNoOffPlatformContact\(text\)/);
  assert.match(rules, /function isSafeImageUri\(img\)/);
  assert.match(rules, /function isValidMediaGallery\(images\)/);
  assert.match(rules, /match \/listingMedia\/\{listingId\}/);
  assert.match(rules, /match \/listingQuestions\/\{questionId\}/);
  assert.match(rules, /!\(existing\(\)\.status in \['completed', 'cancelled'\]\)/);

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
  assert.equal(isSafeImageUri('data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9ImFsZXJ0KDEpIj4='), false);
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
      // 1. Security headers present on config route
      const cfg = await fetch(`${baseUrl}/api/escrow/config`);
      assert.equal(cfg.status, 200);
      assert.equal(cfg.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(cfg.headers.get('x-frame-options'), 'SAMEORIGIN');
      assert.equal(cfg.headers.get('referrer-policy'), 'no-referrer');
      assert.match(cfg.headers.get('content-security-policy') || '', /object-src 'none'/);

      // 2. Cross-origin API call denied (403)
      const corsDenied = await fetch(`${baseUrl}/api/escrow/config`, {
        headers: { Origin: 'https://attacker.example' },
      });
      assert.equal(corsDenied.status, 403);

      // 3. Non-JSON content type denied (415)
      const nonJson = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'text/plain',
          Authorization: 'Bearer buyer-token',
        },
        body: 'listingId=item_1',
      });
      assert.equal(nonJson.status, 415);

      // 4. Oversized >64KB payload denied (413)
      const hugeBody = JSON.stringify({
        listingId: 'item_1',
        sellerId: 'seller_uid',
        itemPrice: 20000,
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

      // 5. Prototype pollution raw JSON rejected (400)
      const protoPollute = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: '{"__proto__":{"isAdmin":true},"listingId":"item_1","sellerId":"seller_uid","itemPrice":20000}',
      });
      assert.equal(protoPollute.status, 400);

      // 6. Unexpected field rejected by strict allowlist (400)
      const extraField = await fetch(`${baseUrl}/api/escrow/checkout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer buyer-token',
        },
        body: JSON.stringify({
          listingId: 'item_1',
          sellerId: 'seller_uid',
          itemPrice: 20000,
          adminOverride: true,
        }),
      });
      assert.equal(extraField.status, 400);

      // Direct unit check on strict validator for nested constructor poison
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

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/transaction/initialize')) {
      capturedPaystackInitBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      const ref = String(capturedPaystackInitBody.reference || 'BEX_REF');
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
            metadata: { buyerId: 'buyer_uid', orderId: 'ord_stateless' },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response(JSON.stringify({ status: false }), { status: 404 });
  }) as typeof fetch;

  let mintedRef = '';
  let mintedToken = '';

  // Instance A initializes checkout with hostile callbackUrl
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
          sellerId: 'seller_uid',
          itemPrice: 50000,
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
      // Hostile callbackUrl was replaced by pinned trusted origin
      assert.equal(capturedPaystackInitBody.callback_url, 'https://bexxchange.campus.edu.ng');
    }
  );

  // Instance B (separate memory, empty recentSessions) verifies via stateless checkoutToken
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
      // Tampered checkoutToken rejected (400)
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

      // Valid stateless token succeeds on Instance B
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
        body: JSON.stringify({
          listingId: 'item_1',
          sellerId: 'seller_uid',
          itemPrice: 10000,
        }),
      });
      assert.equal(checkoutBlocked.status, 503);

      const releaseBlocked = await fetch(`${baseUrl}/api/escrow/release`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer admin-token',
        },
        body: JSON.stringify({
          orderId: 'ord_1',
          enteredPin: '123456',
          expectedPinHash: 'hmac_v1:abc',
          netSellerPayout: 9500,
        }),
      });
      assert.equal(releaseBlocked.status, 503);
    }
  );

  // With explicit ALLOW_TEST_ESCROW staging override enabled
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
        body: JSON.stringify({
          listingId: 'item_1',
          sellerId: 'seller_uid',
          itemPrice: 10000,
        }),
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


