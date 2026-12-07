export type CoreFulfillmentMethod = 'hub_pickup' | 'local_delivery';

export type CoreEscrowStatus =
  | 'awaiting_payment'
  | 'funded'
  | 'ready_for_pickup'
  | 'out_for_delivery'
  | 'handoff_confirmed'
  | 'released'
  | 'disputed'
  | 'refunded';

export const ESCROW_FEES = {
  buyerFeeRate: 0,
  sellerCommissionRate: 0.05,
  defaultLocalDeliveryFee: 3500,
} as const;

export const ESCROW_OVERDUE_HOURS = {
  funded: 48,
  ready_for_pickup: 72,
  out_for_delivery: 72,
  handoff_confirmed: 24,
} as const;

export const TERMINAL_ESCROW_STATUSES: readonly CoreEscrowStatus[] = [
  'released',
  'refunded',
];

export const ACTIVE_ESCROW_STATUSES: readonly CoreEscrowStatus[] = [
  'funded',
  'ready_for_pickup',
  'out_for_delivery',
  'handoff_confirmed',
];

export type EscrowTransitionActor = 'buyer' | 'admin';

export function validateEscrowTransition(
  fromStatus: CoreEscrowStatus | string | undefined,
  toStatus: CoreEscrowStatus,
  actor: EscrowTransitionActor,
  fulfillmentMethod: CoreFulfillmentMethod
): { ok: true } | { ok: false; error: string } {
  if (!fromStatus || fromStatus === 'awaiting_payment') {
    return { ok: false, error: 'Order is not in a funded escrow state.' };
  }
  if (fromStatus === 'released' || fromStatus === 'refunded') {
    return {
      ok: false,
      error: `Escrow is already settled (${fromStatus}) and cannot transition to ${toStatus}.`,
    };
  }

  switch (toStatus) {
    case 'ready_for_pickup':
      if (actor !== 'admin') {
        return { ok: false, error: 'Only verified campus admins can mark hub pickup readiness.' };
      }
      if (fromStatus !== 'funded') {
        return { ok: false, error: `Cannot mark ready_for_pickup from ${fromStatus}.` };
      }
      if (fulfillmentMethod !== 'hub_pickup') {
        return { ok: false, error: 'Local delivery orders cannot move to ready_for_pickup.' };
      }
      return { ok: true };

    case 'out_for_delivery':
      if (actor !== 'admin') {
        return { ok: false, error: 'Only verified campus admins can dispatch local delivery.' };
      }
      if (fromStatus !== 'funded') {
        return { ok: false, error: `Cannot mark out_for_delivery from ${fromStatus}.` };
      }
      if (fulfillmentMethod !== 'local_delivery') {
        return { ok: false, error: 'Campus hub pickup orders cannot move to out_for_delivery.' };
      }
      return { ok: true };

    case 'handoff_confirmed':
      if (actor !== 'buyer') {
        return { ok: false, error: 'Only the buyer can confirm physical delivery receipt.' };
      }
      if (fromStatus !== 'out_for_delivery') {
        return { ok: false, error: 'Delivery confirmation is only valid while out_for_delivery.' };
      }
      return { ok: true };

    case 'disputed':
      if (
        fromStatus !== 'funded' &&
        fromStatus !== 'ready_for_pickup' &&
        fromStatus !== 'out_for_delivery' &&
        fromStatus !== 'handoff_confirmed'
      ) {
        return { ok: false, error: `Cannot open dispute from ${fromStatus}.` };
      }
      return { ok: true };

    case 'released':
    case 'refunded':
      if (actor !== 'admin') {
        return { ok: false, error: `Only verified campus admins can transition escrow to ${toStatus}.` };
      }
      if (
        fromStatus !== 'funded' &&
        fromStatus !== 'ready_for_pickup' &&
        fromStatus !== 'out_for_delivery' &&
        fromStatus !== 'handoff_confirmed' &&
        fromStatus !== 'disputed'
      ) {
        return { ok: false, error: `Cannot settle order from ${fromStatus}.` };
      }
      return { ok: true };

    default:
      return { ok: false, error: `Unsupported escrow target state: ${toStatus}.` };
  }
}

export interface CalculatedEscrowAmounts {
  itemAmount: number;
  deliveryFee: number;
  buyerFee: number;
  totalCharge: number;
  sellerCommission: number;
  netSellerPayout: number;
}

export function calculateEscrowAmounts(
  itemPrice: number,
  fulfillmentMethod: CoreFulfillmentMethod,
  customDeliveryFee?: number
): CalculatedEscrowAmounts {
  if (!Number.isFinite(itemPrice) || itemPrice <= 0 || itemPrice > 50000000) {
    throw new Error('Item price must be between ₦1 and ₦50,000,000.');
  }
  const normalizedItem = Math.round(itemPrice);
  const deliveryFee =
    fulfillmentMethod === 'local_delivery'
      ? customDeliveryFee && Number.isFinite(customDeliveryFee) && customDeliveryFee > 0
        ? Math.min(100000, Math.round(customDeliveryFee))
        : ESCROW_FEES.defaultLocalDeliveryFee
      : 0;
  const totalCharge = normalizedItem + deliveryFee;
  const sellerCommission = Math.round(normalizedItem * ESCROW_FEES.sellerCommissionRate);
  const netSellerPayout = Math.max(1, normalizedItem - sellerCommission);

  return {
    itemAmount: normalizedItem,
    deliveryFee,
    buyerFee: 0,
    totalCharge,
    sellerCommission,
    netSellerPayout,
  };
}

export function getTimestampMillis(raw: unknown): number | null {
  if (!raw) return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (raw instanceof Date) return raw.getTime();
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (typeof raw === 'object') {
    const obj = raw as {
      toMillis?: () => number;
      seconds?: number;
      _seconds?: number;
    };
    if (typeof obj.toMillis === 'function') {
      return obj.toMillis();
    }
    if (typeof obj.seconds === 'number') {
      return obj.seconds * 1000;
    }
    if (typeof obj._seconds === 'number') {
      return obj._seconds * 1000;
    }
  }
  return null;
}

export interface EscrowOverdueInfo {
  isOverdue: boolean;
  hoursElapsed: number;
  reason: string;
}

export function getEscrowOverdueInfo(
  order: {
    escrowStatus?: string;
    escrowStageUpdatedAt?: unknown;
    updatedAt?: unknown;
    createdAt?: unknown;
  },
  nowMs = Date.now()
): EscrowOverdueInfo {
  const status = order.escrowStatus;
  if (
    status !== 'funded' &&
    status !== 'ready_for_pickup' &&
    status !== 'out_for_delivery' &&
    status !== 'handoff_confirmed'
  ) {
    return { isOverdue: false, hoursElapsed: 0, reason: '' };
  }

  const refMs =
    getTimestampMillis(order.escrowStageUpdatedAt) ??
    getTimestampMillis(order.updatedAt) ??
    getTimestampMillis(order.createdAt);

  if (refMs === null) {
    return { isOverdue: false, hoursElapsed: 0, reason: '' };
  }

  const hoursElapsed = Math.max(0, (nowMs - refMs) / (1000 * 60 * 60));
  const limit = ESCROW_OVERDUE_HOURS[status];
  if (hoursElapsed < limit) {
    return { isOverdue: false, hoursElapsed: Math.floor(hoursElapsed), reason: '' };
  }

  const reasonByStatus: Record<typeof status, string> = {
    funded: `Over ${limit}h in Funded — pending hub drop-off or courier dispatch`,
    ready_for_pickup: `Over ${limit}h at Campus Hub — buyer pickup overdue`,
    out_for_delivery: `Over ${limit}h in transit — confirm delivery or refund`,
    handoff_confirmed: `Over ${limit}h since buyer confirmed delivery — verify PIN or settle`,
  };

  return {
    isOverdue: true,
    hoursElapsed: Math.floor(hoursElapsed),
    reason: reasonByStatus[status],
  };
}

export function maskPickupLocation(rawLocation: string): string {
  const clean = rawLocation.trim();
  if (!clean) return 'Campus Verification Zone';
  const parts = clean
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

  const sanitizedParts = parts
    .map((part) =>
      part
        .replace(
          /\b(room|rm|suite|apt|apartment|flat|block|blk|unit|house|no\.?)\s*[a-z0-9-]+\b/gi,
          ''
        )
        .replace(/^\d+[a-z]?\s+/i, '')
        .trim()
    )
    .filter((p) => p.length >= 2);

  if (sanitizedParts.length >= 2) {
    return `${sanitizedParts.slice(-2).join(', ')} (Exact desk unlocks after payment)`;
  }
  if (sanitizedParts.length === 1) {
    return `${sanitizedParts[0]} Area (Exact desk unlocks after payment)`;
  }
  return 'Campus Verification Zone (Exact desk unlocks after payment)';
}

export function normalizeHostileText(raw: string, maxLength?: number): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw
    .normalize('NFKC')
    // Strip zero-width, soft-hyphen, and bidirectional stealth characters
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u00AD]/g, '')
    // Strip unsafe ASCII control characters while preserving tabs/newlines
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim();
  if (typeof maxLength === 'number' && maxLength > 0) {
    return cleaned.slice(0, maxLength);
  }
  return cleaned;
}

export function isSafeImageUri(src: string): boolean {
  if (typeof src !== 'string') return false;
  const trimmed = src.trim();
  if (!trimmed || trimmed.length > 200000) return false;
  if (/^\/src\/assets\/images\/[a-zA-Z0-9._-]+\.(jpg|jpeg|png|webp)$/i.test(trimmed)) {
    return true;
  }
  if (/^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    return true;
  }
  return false;
}

export function detectOffPlatformContact(text: string): string | null {
  const value = normalizeHostileText(text);
  if (!value) return null;
  const compactDigits = value.replace(/[\s\-().·•_]/g, '');
  if (/(?:\+?234|0)[789][01]\d{8}/.test(compactDigits) || /\d{10,13}/.test(compactDigits)) {
    return 'Remove phone or account numbers from public text. Contact unlocks only inside paid escrow.';
  }
  if (/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.test(value)) {
    return 'Remove email addresses from public text to keep buyer protection active.';
  }
  if (/(https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|ng|org|net|io|me|ly|co|app)\b)/i.test(value)) {
    return 'Remove external links or URLs. Keep all communication inside bexxchange.';
  }
  if (
    /\b(wa\.me|t\.me|whatsapp|whats\s*app|telegram|instagram|snapchat|dm\s*me|call\s*me|text\s*me|reach\s*me|buzz\s*me)\b/i.test(
      value
    )
  ) {
    return 'Remove off-platform messaging prompts. All handoffs run through bexxchange escrow.';
  }
  if (/(^|\s)@[a-zA-Z0-9_.]{3,}/.test(value)) {
    return 'Remove social media handles (@username) from public text.';
  }
  return null;
}

