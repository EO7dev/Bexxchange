import React from 'react';
import type { User } from 'firebase/auth';
import {
  AlertCircle,
  Building2,
  CheckCircle2,
  Clock,
  Copy,
  Edit3,
  KeyRound,
  Loader2,
  Lock,
  MapPin,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Truck,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Textarea } from '../../components/ui/textarea';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '../../components/ui/accordion';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import {
  fetchNigerianBanks,
  type NigerianBankOption,
} from '../lib/escrowApi';
import {
  ESCROW_FEES,
  formatNaira,
  getEscrowOverdueInfo,
  normalizeHostileText,
  type EscrowStatus,
  type Listing,
  type Order,
  type SellerPayoutProfile,
} from '../types/marketplace';

interface MyActivityViewProps {
  user: User | null;
  listings: Listing[];
  orders: Order[];
  sellerPayout: SellerPayoutProfile | null;
  buyerPins: Record<string, string>;
  onSignIn: () => void;
  onSelectListing: (listing: Listing) => void;
  onEditListing: (listing: Listing) => void;
  onDeleteListing: (listing: Listing) => Promise<void>;
  onSavePayout: (bank: {
    bankCode: string;
    bankName: string;
    accountNumber: string;
  }) => Promise<void>;
  onConfirmDelivery: (order: Order) => Promise<void>;
  onFreezeDispute: (
    order: Order,
    reason: string,
    notes: string
  ) => Promise<void>;
  onCompleteOrder: (order: Order) => Promise<void>;
  onCancelOrder: (order: Order) => Promise<void>;
}

const DISPUTE_REASONS = [
  'Item did not match verified photos or specs',
  'Defect or missing accessory noticed at handoff',
  'Pickup desk / courier no-show or delay',
  'Other quality or safety issue',
];

function StatusLabel({ status }: { status: Listing['status'] }) {
  switch (status) {
    case 'verified':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
          <ShieldCheck className="h-3.5 w-3.5" />
          Verified & Live
        </span>
      );
    case 'pending_review':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
          <Clock className="h-3.5 w-3.5" />
          Pending Admin Review
        </span>
      );
    case 'rejected':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-destructive">
          <AlertCircle className="h-3.5 w-3.5" />
          Revision Requested
        </span>
      );
    case 'reserved':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Lock className="h-3.5 w-3.5" />
          Locked in Escrow
        </span>
      );
    case 'sold':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <CheckCircle2 className="h-3.5 w-3.5" />
          Sold
        </span>
      );
  }
}

export function EscrowStatusLabel({ status }: { status: EscrowStatus }) {
  switch (status) {
    case 'awaiting_payment':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <Clock className="h-3.5 w-3.5" />
          Awaiting Payment
        </span>
      );
    case 'funded':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
          <Lock className="h-3.5 w-3.5" />
          Funded in Escrow
        </span>
      );
    case 'ready_for_pickup':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
          <MapPin className="h-3.5 w-3.5" />
          Ready at Campus Hub
        </span>
      );
    case 'out_for_delivery':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-700">
          <Truck className="h-3.5 w-3.5" />
          Out for Local Delivery
        </span>
      );
    case 'handoff_confirmed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
          <CheckCircle2 className="h-3.5 w-3.5" />
          Delivery Confirmed · Pending Payout
        </span>
      );
    case 'released':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-primary">
          <ShieldCheck className="h-3.5 w-3.5" />
          Payout Released
        </span>
      );
    case 'disputed':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-destructive">
          <ShieldAlert className="h-3.5 w-3.5" />
          Frozen · Under Dispute Review
        </span>
      );
    case 'refunded':
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <AlertCircle className="h-3.5 w-3.5" />
          Refunded to Buyer
        </span>
      );
  }
}

export function MyActivityView({
  user,
  listings,
  orders,
  sellerPayout,
  buyerPins,
  onSignIn,
  onSelectListing,
  onEditListing,
  onDeleteListing,
  onSavePayout,
  onConfirmDelivery,
  onFreezeDispute,
  onCompleteOrder,
  onCancelOrder,
}: MyActivityViewProps) {
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [banks, setBanks] = React.useState<NigerianBankOption[]>([]);
  const [loadingBanks, setLoadingBanks] = React.useState(false);
  const [editingBank, setEditingBank] = React.useState(false);
  const [selectedBankCode, setSelectedBankCode] = React.useState('');
  const [accountNumber, setAccountNumber] = React.useState('');
  const [savingBank, setSavingBank] = React.useState(false);
  const [bankError, setBankError] = React.useState('');

  const [disputeOrder, setDisputeOrder] = React.useState<Order | null>(null);
  const [disputeReason, setDisputeReason] = React.useState(DISPUTE_REASONS[0]);
  const [disputeNotes, setDisputeNotes] = React.useState('');
  const [submittingDispute, setSubmittingDispute] = React.useState(false);

  React.useEffect(() => {
    if (!user) return;
    let active = true;
    setLoadingBanks(true);
    fetchNigerianBanks()
      .then((list) => {
        if (active) {
          setBanks(list);
          if (list.length > 0 && !selectedBankCode) {
            setSelectedBankCode(sellerPayout?.bankCode || list[0].code);
          }
        }
      })
      .catch(() => {
        // Seller can still view linked payout or retry
      })
      .finally(() => {
        if (active) setLoadingBanks(false);
      });
    return () => {
      active = false;
    };
  }, [user?.uid]);

  React.useEffect(() => {
    if (sellerPayout?.bankCode) {
      setSelectedBankCode(sellerPayout.bankCode);
    }
  }, [sellerPayout?.bankCode]);

  if (!user) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-16">
        <div className="bg-card border border-border rounded-xl p-8 sm:p-10 text-center space-y-4">
          <h1 className="text-2xl font-bold text-foreground">
            Sign in to view your activity
          </h1>
          <p className="text-sm text-muted-foreground max-w-md mx-auto">
            Access your private 6-digit escrow PINs, track deliveries, manage seller payout bank details, and view verified listings.
          </p>
          <Button type="button" onClick={onSignIn} className="mt-2 cursor-pointer">
            Sign In with Google
          </Button>
        </div>
      </div>
    );
  }

  const myListings = listings.filter((item) => item.sellerId === user.uid);
  const myBuyingOrders = orders.filter((order) => order.buyerId === user.uid);
  const showBankForm = !sellerPayout || editingBank;

  const handleSaveBankClick = async (e: React.FormEvent) => {
    e.preventDefault();
    setBankError('');
    const bank = banks.find((b) => b.code === selectedBankCode);
    if (!bank) {
      setBankError('Select your Nigerian bank.');
      return;
    }
    const cleanAcct = accountNumber.replace(/\D/g, '');
    if (cleanAcct.length !== 10) {
      setBankError('Enter a valid 10-digit NUBAN account number.');
      return;
    }
    setSavingBank(true);
    try {
      await onSavePayout({
        bankCode: bank.code,
        bankName: bank.name,
        accountNumber: cleanAcct,
      });
      setAccountNumber('');
      setEditingBank(false);
    } catch (err) {
      setBankError(
        err instanceof Error ? err.message : 'Unable to verify bank account.'
      );
    } finally {
      setSavingBank(false);
    }
  };

  const handleCopyPin = async (pin: string) => {
    try {
      await navigator.clipboard.writeText(pin);
      toast.success('6-digit handoff PIN copied.');
    } catch {
      toast.info(`Your 6-digit handoff PIN is ${pin}`);
    }
  };

  const handleSubmitDispute = async () => {
    if (!disputeOrder) return;
    setSubmittingDispute(true);
    try {
      const cleanNotes =
        normalizeHostileText(disputeNotes, 1000) ||
        'Buyer requested escrow freeze during handoff.';
      await onFreezeDispute(
        disputeOrder,
        disputeReason,
        cleanNotes
      );
      setDisputeOrder(null);
      setDisputeNotes('');
    } finally {
      setSubmittingDispute(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10 space-y-8">
      <div>
        <p className="text-xs font-medium text-primary">Student Account</p>
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground mt-1">
          My Escrow Orders & Listings
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Signed in as {user.displayName || user.email}
        </p>
      </div>

      <Tabs defaultValue="buying" className="space-y-6">
        <TabsList>
          <TabsTrigger value="buying" className="cursor-pointer">
            Buying & Escrow ({myBuyingOrders.length})
          </TabsTrigger>
          <TabsTrigger value="selling" className="cursor-pointer">
            Selling & Payouts ({myListings.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="buying" className="space-y-4">
          {myBuyingOrders.length === 0 ? (
            <div className="bg-card border border-border rounded-xl p-10 text-center space-y-2">
              <p className="text-base font-semibold text-foreground">
                No escrow orders yet
              </p>
              <p className="text-sm text-muted-foreground">
                Buy any verified item through escrow to unlock exact pickup details and your 6-digit handoff PIN.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {myBuyingOrders.map((order) => {
                const pin = buyerPins[order.id];
                const escrow = order.escrowStatus;
                const overdue = getEscrowOverdueInfo(order);
                const canFreeze =
                  escrow &&
                  [
                    'funded',
                    'ready_for_pickup',
                    'out_for_delivery',
                    'handoff_confirmed',
                  ].includes(escrow);
                const canConfirmLocalDelivery =
                  order.fulfillmentMethod === 'local_delivery' &&
                  escrow === 'out_for_delivery';

                return (
                  <div
                    key={order.id}
                    className="bg-card border border-border rounded-xl p-5 space-y-4"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2.5 text-xs">
                          <span className="font-heading font-bold text-base text-foreground tabular-nums">
                            {formatNaira(order.price)}
                          </span>
                          <span aria-hidden="true" className="text-muted-foreground">
                            ·
                          </span>
                          <span className="font-medium text-primary">
                            {order.conditionGrade} Condition
                          </span>
                          <span aria-hidden="true" className="text-muted-foreground">
                            ·
                          </span>
                          {escrow ? (
                            <EscrowStatusLabel status={escrow} />
                          ) : (
                            <span className="capitalize font-medium text-foreground">
                              {order.status}
                            </span>
                          )}
                        </div>

                        <h3 className="text-base font-semibold text-foreground">
                          {order.listingTitle}
                        </h3>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                          <span className="inline-flex items-center gap-1 text-foreground">
                            {order.fulfillmentMethod === 'local_delivery' ? (
                              <Truck className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            ) : (
                              <MapPin className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            )}
                            {order.fulfillmentMethod === 'local_delivery'
                              ? `Deliver to: ${order.deliveryAddress || order.pickupLocation}`
                              : `Hub Pickup: ${order.pickupLocation}`}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{order.meetupWindow}</span>
                          <span aria-hidden="true">·</span>
                          <span>Seller: {order.sellerName}</span>
                        </div>

                        {escrow && (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground pt-0.5 tabular-nums">
                            <span>
                              Item {formatNaira(order.itemAmount ?? order.price)}
                            </span>
                            {(order.deliveryFee ?? 0) > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Delivery {formatNaira(order.deliveryFee ?? 0)}</span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span>Buyer fee ₦0</span>
                            {order.paymentReference && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Ref {order.paymentReference}</span>
                              </>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Legacy non-escrow reservation controls */}
                      {!escrow && order.status === 'reserved' && (
                        <div className="flex items-center gap-2 shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            disabled={busyId === order.id}
                            onClick={async () => {
                              setBusyId(order.id);
                              try {
                                await onCompleteOrder(order);
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="h-9 cursor-pointer"
                          >
                            Confirm Handoff
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busyId === order.id}
                            onClick={async () => {
                              setBusyId(order.id);
                              try {
                                await onCancelOrder(order);
                              } finally {
                                setBusyId(null);
                              }
                            }}
                            className="h-9 cursor-pointer"
                          >
                            Cancel
                          </Button>
                        </div>
                      )}
                    </div>

                    {/* Private 6-digit Handoff PIN + Escrow Actions */}
                    {escrow && escrow !== 'released' && escrow !== 'refunded' && (
                      <div className="border-t border-border pt-3.5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div className="flex items-center gap-3">
                          <div className="h-9 w-9 rounded-lg bg-muted flex items-center justify-center shrink-0">
                            <KeyRound className="h-4 w-4 text-primary" />
                          </div>
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2.5">
                              <span className="text-xs font-medium text-muted-foreground">
                                Private 6-Digit Handoff PIN:
                              </span>
                              {pin ? (
                                <button
                                  type="button"
                                  onClick={() => void handleCopyPin(pin)}
                                  className="inline-flex items-center gap-1.5 font-heading font-bold text-base tracking-[0.16em] text-foreground tabular-nums hover:text-primary cursor-pointer"
                                >
                                  <span>{pin}</span>
                                  <Copy className="h-3.5 w-3.5 text-muted-foreground" />
                                </button>
                              ) : (
                                <span className="text-xs text-muted-foreground">
                                  Loading PIN...
                                </span>
                              )}
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                              Share this PIN with campus review staff or your rider only after inspecting the item.
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          {canConfirmLocalDelivery && (
                            <Button
                              type="button"
                              size="sm"
                              disabled={busyId === order.id}
                              onClick={async () => {
                                setBusyId(order.id);
                                try {
                                  await onConfirmDelivery(order);
                                } finally {
                                  setBusyId(null);
                                }
                              }}
                              className="h-9 text-xs cursor-pointer"
                            >
                              Confirm Delivery Received
                            </Button>
                          )}

                          {canFreeze && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busyId === order.id}
                              onClick={() => {
                                setDisputeOrder(order);
                                setDisputeReason(DISPUTE_REASONS[0]);
                                setDisputeNotes('');
                              }}
                              className="h-9 text-xs text-destructive hover:text-destructive cursor-pointer"
                            >
                              Report Issue / Freeze Escrow
                            </Button>
                          )}
                        </div>
                      </div>
                    )}

                    {escrow === 'disputed' && (
                      <div className="bg-destructive/5 border border-destructive/20 rounded-md p-3 text-xs text-destructive space-y-0.5">
                        <span className="font-semibold block">
                          Escrow Frozen: {order.disputeReason || 'Under admin review'}
                        </span>
                        {order.disputeNotes && (
                          <span className="text-foreground/80 block">
                            {order.disputeNotes}
                          </span>
                        )}
                      </div>
                    )}

                    {overdue.isOverdue && (
                      <div className="bg-amber-50 border border-amber-200 rounded-md p-3 text-xs text-amber-900 flex items-center gap-2">
                        <Clock className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          Overdue Handoff · {overdue.reason}. Freeze escrow or contact campus review staff if delayed.
                        </span>
                      </div>
                    )}

                    {escrow === 'refunded' && order.refundReference && (
                      <div className="bg-muted rounded-md p-3 text-xs text-muted-foreground tabular-nums">
                        Refund Reference: {order.refundReference}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>

        <TabsContent value="selling" className="space-y-6">
          {/* Seller Bank Payout Setup */}
          <div className="bg-card border border-border rounded-xl p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-sm font-semibold text-foreground">
                  <Building2 className="h-4 w-4 text-primary" />
                  <span>Naira Payout Bank Account (NUBAN)</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Seller payouts are sent directly here once the admin verifies the buyer&apos;s 6-digit handoff PIN (5% platform fee applies; 0% buyer fee).
                </p>
              </div>
              {sellerPayout && !editingBank && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setEditingBank(true)}
                  className="h-8 text-xs shrink-0 cursor-pointer"
                >
                  Change Bank Account
                </Button>
              )}
            </div>

            {sellerPayout && !editingBank && (
              <div className="border border-border rounded-lg p-3.5 bg-muted/30 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="space-y-0.5">
                  <span className="font-semibold text-foreground block">
                    {sellerPayout.accountName}
                  </span>
                  <span className="text-muted-foreground tabular-nums">
                    {sellerPayout.bankName} · {sellerPayout.accountNumberMasked}
                  </span>
                </div>
                <span className="inline-flex items-center gap-1.5 text-primary font-semibold">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Verified Payout Account
                </span>
              </div>
            )}

            {showBankForm && (
              <form
                onSubmit={handleSaveBankClick}
                className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-1 items-end"
              >
                <div className="sm:col-span-5 space-y-1.5">
                  <Label htmlFor="seller-bank-select" className="text-xs font-medium">
                    Bank
                  </Label>
                  <Select
                    value={selectedBankCode}
                    onValueChange={(val) => val && setSelectedBankCode(val)}
                    disabled={loadingBanks || savingBank}
                  >
                    <SelectTrigger id="seller-bank-select" className="h-9 text-xs">
                      <SelectValue
                        placeholder={
                          loadingBanks ? 'Loading Nigerian banks...' : 'Choose bank'
                        }
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {banks.map((bank) => (
                        <SelectItem key={bank.code} value={bank.code}>
                          {bank.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="sm:col-span-4 space-y-1.5">
                  <Label htmlFor="seller-nuban-input" className="text-xs font-medium">
                    10-Digit NUBAN Account Number
                  </Label>
                  <Input
                    id="seller-nuban-input"
                    value={accountNumber}
                    onChange={(e) =>
                      setAccountNumber(e.target.value.replace(/\D/g, '').slice(0, 10))
                    }
                    inputMode="numeric"
                    maxLength={10}
                    placeholder="0123456789"
                    className="h-9 text-xs tabular-nums"
                  />
                </div>

                <div className="sm:col-span-3 flex items-center gap-2">
                  <Button
                    type="submit"
                    disabled={savingBank || loadingBanks}
                    className="h-9 w-full text-xs gap-1.5 cursor-pointer"
                  >
                    {savingBank && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    <span>{savingBank ? 'Verifying...' : 'Verify & Save'}</span>
                  </Button>
                  {sellerPayout && editingBank && (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setEditingBank(false)}
                      className="h-9 text-xs cursor-pointer"
                    >
                      Cancel
                    </Button>
                  )}
                </div>

                {bankError && (
                  <div className="sm:col-span-12 text-xs text-destructive flex items-center gap-1.5">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                    <span>{bankError}</span>
                  </div>
                )}
              </form>
            )}
          </div>

          {myListings.length === 0 ? (
            <div className="bg-card border border-border rounded-xl p-10 text-center space-y-2">
              <p className="text-base font-semibold text-foreground">
                You have not submitted any listings
              </p>
              <p className="text-sm text-muted-foreground">
                Use Sell Item to submit a product for manual verification.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {myListings.map((item) => {
                const linkedOrder = orders.find(
                  (o) => o.listingId === item.id && o.status !== 'cancelled'
                );
                const estNet =
                  linkedOrder?.netSellerPayout ??
                  Math.round(item.price * (1 - ESCROW_FEES.sellerCommissionRate));

                return (
                  <div
                    key={item.id}
                    className="bg-card border border-border rounded-xl p-5 space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="font-heading font-bold text-lg text-foreground tabular-nums">
                            {formatNaira(item.price)}
                          </span>
                          <span aria-hidden="true" className="text-muted-foreground">
                            ·
                          </span>
                          <StatusLabel status={item.status} />
                          <span aria-hidden="true" className="text-muted-foreground">
                            ·
                          </span>
                          <span className="text-xs font-medium text-foreground">
                            {item.conditionGrade}
                          </span>
                        </div>
                        <h3 className="text-base font-semibold text-foreground">
                          {item.title}
                        </h3>
                        <p className="text-xs text-muted-foreground">
                          {item.pickupLocation} · {item.category}
                        </p>

                        {linkedOrder?.escrowStatus && (
                          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs pt-1">
                            <EscrowStatusLabel status={linkedOrder.escrowStatus} />
                            <span aria-hidden="true" className="text-muted-foreground">
                              ·
                            </span>
                            <span className="text-foreground font-medium tabular-nums">
                              Net Seller Payout: {formatNaira(estNet)} (after 5% fee)
                            </span>
                            <span aria-hidden="true" className="text-muted-foreground">
                              ·
                            </span>
                            <span className="text-muted-foreground">
                              {linkedOrder.fulfillmentMethod === 'local_delivery'
                                ? 'Local Delivery'
                                : 'Campus Hub Pickup'}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => onSelectListing(item)}
                          className="h-8 text-xs cursor-pointer"
                        >
                          Preview
                        </Button>
                        {(item.status === 'pending_review' || item.status === 'rejected') && (
                          <>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => onEditListing(item)}
                              className="h-8 text-xs gap-1.5 cursor-pointer"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                              Edit
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busyId === item.id}
                              onClick={async () => {
                                setBusyId(item.id);
                                try {
                                  await onDeleteListing(item);
                                } finally {
                                  setBusyId(null);
                                }
                              }}
                              className="h-8 text-xs text-destructive hover:text-destructive gap-1 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Withdraw
                            </Button>
                          </>
                        )}
                      </div>
                    </div>

                    {(item.inspectionNotes || item.fullDetails) && (
                      <Accordion className="border-t border-border pt-1">
                        <AccordionItem value="feedback" className="border-b-0">
                          <AccordionTrigger className="py-2 text-xs font-medium text-muted-foreground hover:no-underline cursor-pointer">
                            Inspection Notes & Specifications
                          </AccordionTrigger>
                          <AccordionContent className="text-xs text-foreground/90 space-y-2 pb-1">
                            {item.inspectionNotes && (
                              <div className="bg-muted rounded-md p-3">
                                <span className="font-semibold block mb-0.5">
                                  Admin Inspection Notes:
                                </span>
                                {item.inspectionNotes}
                              </div>
                            )}
                            <p className="text-muted-foreground leading-relaxed">
                              {item.fullDetails}
                            </p>
                          </AccordionContent>
                        </AccordionItem>
                      </Accordion>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* Buyer Dispute Freeze Dialog */}
      <Dialog
        open={Boolean(disputeOrder)}
        onOpenChange={(open) => {
          if (!open) setDisputeOrder(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-heading">
              Freeze Escrow & Report Issue
            </DialogTitle>
            <DialogDescription>
              Freezing escrow stops seller payout immediately while campus staff reviews your concern and coordinates a refund or fix.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-1">
            <div className="space-y-1.5">
              <Label htmlFor="dispute-reason-select" className="text-xs font-semibold">
                Reason
              </Label>
              <Select
                value={disputeReason}
                onValueChange={(val) => val && setDisputeReason(val)}
              >
                <SelectTrigger id="dispute-reason-select" className="h-9 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {DISPUTE_REASONS.map((r) => (
                    <SelectItem key={r} value={r}>
                      {r}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="dispute-notes-input" className="text-xs font-semibold">
                Details for Review Admin
              </Label>
              <Textarea
                id="dispute-notes-input"
                rows={3}
                value={disputeNotes}
                onChange={(e) => setDisputeNotes(e.target.value)}
                maxLength={1000}
                placeholder="Describe what did not match during inspection or delivery..."
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setDisputeOrder(null)}
              disabled={submittingDispute}
              className="cursor-pointer"
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void handleSubmitDispute()}
              disabled={submittingDispute}
              className="cursor-pointer"
            >
              {submittingDispute ? 'Freezing...' : 'Freeze Escrow Now'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
