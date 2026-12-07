import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Lock,
  MapPin,
  ShieldCheck,
  Truck,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../components/ui/button';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { Separator } from '../../components/ui/separator';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '../../components/ui/sheet';
import { PickupLocationAutocomplete } from './PickupLocationAutocomplete';
import {
  initializeEscrowCheckout,
  verifyEscrowPayment,
  type CheckoutInitResponse,
} from '../lib/escrowApi';
import {
  ESCROW_FEES,
  MEETUP_WINDOWS,
  formatNaira,
  maskPickupLocation,
  normalizeHostileText,
  type FulfillmentMethod,
  type Listing,
  type PaymentProvider,
} from '../types/marketplace';

export const PENDING_PAYSTACK_STORAGE_KEY = 'bexxchange_pending_paystack';

export interface PendingPaystackCheckout {
  listingId: string;
  reference: string;
  checkoutToken?: string;
  expectedTotal: number;
  fulfillmentMethod: FulfillmentMethod;
  deliveryAddress: string;
  meetupWindow: string;
}

export function savePendingPaystackCheckout(data: PendingPaystackCheckout) {
  try {
    sessionStorage.setItem(PENDING_PAYSTACK_STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore storage quota errors
  }
}

export function readPendingPaystackCheckout(): PendingPaystackCheckout | null {
  try {
    const raw = sessionStorage.getItem(PENDING_PAYSTACK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingPaystackCheckout>;
    if (!parsed.listingId || !parsed.reference) return null;
    return {
      listingId: parsed.listingId,
      reference: parsed.reference,
      checkoutToken:
        typeof parsed.checkoutToken === 'string' ? parsed.checkoutToken : undefined,
      expectedTotal: Number(parsed.expectedTotal) || 0,
      fulfillmentMethod:
        parsed.fulfillmentMethod === 'local_delivery'
          ? 'local_delivery'
          : 'hub_pickup',
      deliveryAddress: parsed.deliveryAddress || '',
      meetupWindow: parsed.meetupWindow || MEETUP_WINDOWS[0],
    };
  } catch {
    return null;
  }
}

export function clearPendingPaystackCheckout() {
  try {
    sessionStorage.removeItem(PENDING_PAYSTACK_STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export interface FinalizeEscrowOrderPayload {
  orderId: string;
  listing: Listing;
  fulfillmentMethod: FulfillmentMethod;
  deliveryAddress: string;
  meetupWindow: string;
  itemAmount: number;
  deliveryFee: number;
  totalCharge: number;
  sellerCommission: number;
  netSellerPayout: number;
  paymentProvider: PaymentProvider;
  paymentReference: string;
  handoffPin: string;
  handoffPinHash?: string;
  alreadyCommitted?: boolean;
}

export interface ResumedEscrowReceipt {
  orderId: string;
  reference: string;
  handoffPin: string;
  fulfillmentMethod: FulfillmentMethod;
  deliveryAddress: string;
  listing: Listing;
}

interface EscrowCheckoutSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  listing: Listing | null;
  resumedReceipt?: ResumedEscrowReceipt | null;
  onFinalizeOrder: (payload: FinalizeEscrowOrderPayload) => Promise<void>;
  onGoToActivity: () => void;
}

type CheckoutStep = 'fulfillment' | 'payment' | 'funded';

export function EscrowCheckoutSheet({
  open,
  onOpenChange,
  listing,
  resumedReceipt,
  onFinalizeOrder,
  onGoToActivity,
}: EscrowCheckoutSheetProps) {
  const [step, setStep] = React.useState<CheckoutStep>('fulfillment');
  const [fulfillmentMethod, setFulfillmentMethod] =
    React.useState<FulfillmentMethod>('hub_pickup');
  const [deliveryAddress, setDeliveryAddress] = React.useState('');
  const [meetupWindow, setMeetupWindow] = React.useState(MEETUP_WINDOWS[0]);
  const [testChannel, setTestChannel] = React.useState<
    'test_bank_transfer' | 'test_card' | 'test_ussd'
  >('test_bank_transfer');
  const [checkoutSession, setCheckoutSession] =
    React.useState<CheckoutInitResponse | null>(null);
  const [fundedPin, setFundedPin] = React.useState('');
  const [loading, setLoading] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState('');

  React.useEffect(() => {
    if (!open) return;

    if (resumedReceipt) {
      setStep('funded');
      setFulfillmentMethod(resumedReceipt.fulfillmentMethod);
      setDeliveryAddress(resumedReceipt.deliveryAddress);
      setFundedPin(resumedReceipt.handoffPin);
      setCheckoutSession({
        mode: 'paystack',
        orderId: resumedReceipt.orderId,
        reference: resumedReceipt.reference,
        itemAmount: resumedReceipt.listing.price,
        deliveryFee: 0,
        buyerFee: 0,
        totalCharge: resumedReceipt.listing.price,
        sellerCommission: 0,
        netSellerPayout: resumedReceipt.listing.price,
      });
      setErrorMsg('');
      return;
    }

    setStep('fulfillment');
    setFulfillmentMethod('hub_pickup');
    setDeliveryAddress('');
    setMeetupWindow(MEETUP_WINDOWS[0]);
    setTestChannel('test_bank_transfer');
    setCheckoutSession(null);
    setFundedPin('');
    setErrorMsg('');
  }, [open, listing?.id, resumedReceipt]);

  const activeListing = resumedReceipt?.listing ?? listing;
  if (!activeListing) return null;

  const canDeliver = activeListing.allowLocalDelivery !== false;
  const activeDeliveryFee =
    fulfillmentMethod === 'local_delivery'
      ? activeListing.deliveryFee && activeListing.deliveryFee > 0
        ? activeListing.deliveryFee
        : ESCROW_FEES.defaultLocalDeliveryFee
      : 0;
  const estimatedTotal = activeListing.price + activeDeliveryFee;

  const handleContinueToPayment = async () => {
    setErrorMsg('');
    const cleanAddress = normalizeHostileText(deliveryAddress, 200);
    if (fulfillmentMethod === 'local_delivery' && cleanAddress.length < 4) {
      setErrorMsg('Enter your local delivery address to calculate courier drop-off.');
      return;
    }

    setLoading(true);
    try {
      const init = await initializeEscrowCheckout({
        listingId: activeListing.id,
        sellerId: activeListing.sellerId,
        itemPrice: activeListing.price,
        deliveryFee: activeDeliveryFee,
        fulfillmentMethod,
        deliveryAddress:
          fulfillmentMethod === 'local_delivery' ? cleanAddress : '',
        meetupWindow,
      });
      setCheckoutSession(init);
      if (init.mode === 'paystack') {
        savePendingPaystackCheckout({
          listingId: activeListing.id,
          reference: init.reference,
          checkoutToken: init.checkoutToken,
          expectedTotal: init.totalCharge,
          fulfillmentMethod,
          deliveryAddress:
            fulfillmentMethod === 'local_delivery' ? cleanAddress : '',
          meetupWindow,
        });
      }
      setStep('payment');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to start escrow checkout.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyAndLockOrder = async () => {
    if (!checkoutSession) return;
    setErrorMsg('');
    setLoading(true);
    try {
      const verified = await verifyEscrowPayment({
        reference: checkoutSession.reference,
        checkoutToken: checkoutSession.checkoutToken,
        expectedTotal: checkoutSession.totalCharge,
        channel: testChannel,
      });
      if (!verified.verified) {
        throw new Error('Escrow payment could not be verified yet.');
      }

      const srv = verified.session;
      const resolvedPin = srv?.handoffPin ?? '';
      setFundedPin(resolvedPin);
      await onFinalizeOrder({
        alreadyCommitted: Boolean(verified.orderCommitted),
        orderId: srv?.orderId ?? checkoutSession.orderId,
        listing: activeListing,
        fulfillmentMethod: srv?.fulfillmentMethod ?? fulfillmentMethod,
        deliveryAddress:
          srv?.deliveryAddress ??
          (fulfillmentMethod === 'local_delivery' ? deliveryAddress.trim() : ''),
        meetupWindow: srv?.meetupWindow ?? meetupWindow,
        itemAmount: srv?.itemAmount ?? checkoutSession.itemAmount,
        deliveryFee: srv?.deliveryFee ?? checkoutSession.deliveryFee,
        totalCharge: srv?.totalCharge ?? checkoutSession.totalCharge,
        sellerCommission: srv?.sellerCommission ?? checkoutSession.sellerCommission,
        netSellerPayout: srv?.netSellerPayout ?? checkoutSession.netSellerPayout,
        paymentProvider: verified.mode,
        paymentReference: verified.reference,
        handoffPin: resolvedPin,
      });

      clearPendingPaystackCheckout();
      setStep('funded');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to verify escrow payment.'
      );
    } finally {
      setLoading(false);
    }
  };

  const handleCopyPin = async () => {
    if (!fundedPin) return;
    try {
      await navigator.clipboard.writeText(fundedPin);
      toast.success('6-digit handoff PIN copied.');
    } catch {
      toast.info(`Your 6-digit PIN is ${fundedPin}`);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-md overflow-y-auto p-0">
        <SheetHeader className="px-6 pt-6 pb-4 border-b border-border">
          <SheetTitle className="font-heading text-lg font-bold text-foreground">
            {step === 'funded'
              ? 'Escrow Funded & Locked'
              : 'Protected Escrow Checkout'}
          </SheetTitle>
          <SheetDescription className="text-xs text-muted-foreground">
            {step === 'funded'
              ? 'Your funds are safely held until you confirm item handoff.'
              : 'Zero buyer fee. Exact pickup details unlock once payment clears.'}
          </SheetDescription>
        </SheetHeader>

        <div className="p-6 space-y-6">
          {/* Item Snapshot */}
          <div className="space-y-1 pb-4 border-b border-border">
            <div className="flex items-baseline justify-between gap-3">
              <span className="font-heading font-bold text-lg text-foreground tabular-nums">
                {formatNaira(activeListing.price)}
              </span>
              <span className="text-xs font-medium text-muted-foreground">
                {activeListing.conditionGrade} Condition
              </span>
            </div>
            <p className="text-sm font-semibold text-foreground leading-snug">
              {activeListing.title}
            </p>
            <p className="text-xs text-muted-foreground">
              {step === 'funded'
                ? activeListing.pickupLocation
                : maskPickupLocation(activeListing.pickupLocation)}
            </p>
          </div>

          {step === 'fulfillment' && (
            <>
              {/* Fulfillment Choice */}
              <div className="space-y-2.5">
                <Label className="text-xs font-semibold text-foreground">
                  How would you like to receive this item?
                </Label>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setFulfillmentMethod('hub_pickup')}
                    className={`w-full text-left p-3.5 rounded-lg border transition-colors cursor-pointer flex items-start gap-3 ${
                      fulfillmentMethod === 'hub_pickup'
                        ? 'border-primary bg-accent/60'
                        : 'border-border bg-card hover:bg-muted/50'
                    }`}
                  >
                    <MapPin className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-foreground">
                          Campus Hub Pickup
                        </span>
                        <span className="text-xs font-heading font-bold text-primary tabular-nums">
                          Free
                        </span>
                      </div>
                      <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                        Inspect in person at the verified campus desk before sharing your 6-digit PIN.
                      </p>
                    </div>
                  </button>

                  {canDeliver && (
                    <button
                      type="button"
                      onClick={() => setFulfillmentMethod('local_delivery')}
                      className={`w-full text-left p-3.5 rounded-lg border transition-colors cursor-pointer flex items-start gap-3 ${
                        fulfillmentMethod === 'local_delivery'
                          ? 'border-primary bg-accent/60'
                          : 'border-border bg-card hover:bg-muted/50'
                      }`}
                    >
                      <Truck className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-foreground">
                            Local Courier Delivery
                          </span>
                          <span className="text-xs font-heading font-bold text-foreground tabular-nums">
                            +{formatNaira(activeListing.deliveryFee && activeListing.deliveryFee > 0 ? activeListing.deliveryFee : ESCROW_FEES.defaultLocalDeliveryFee)}
                          </span>
                        </div>
                        <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                          Verified item dispatched to your doorstep. Confirm receipt with your 6-digit PIN.
                        </p>
                      </div>
                    </button>
                  )}
                </div>
              </div>

              {fulfillmentMethod === 'hub_pickup' ? (
                <div className="space-y-1.5">
                  <Label htmlFor="escrow-meetup-window" className="text-xs font-semibold">
                    Preferred Campus Hub Window
                  </Label>
                  <Select
                    value={meetupWindow}
                    onValueChange={(val) => val && setMeetupWindow(val)}
                  >
                    <SelectTrigger id="escrow-meetup-window" className="h-10 text-sm">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {MEETUP_WINDOWS.map((win) => (
                        <SelectItem key={win} value={win}>
                          {win}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="escrow-delivery-address" className="text-xs font-semibold">
                    Delivery Address
                  </Label>
                  <PickupLocationAutocomplete
                    id="escrow-delivery-address"
                    value={deliveryAddress}
                    onChange={setDeliveryAddress}
                  />
                </div>
              )}

              {/* Zero Buyer Fee Breakdown */}
              <div className="space-y-2 pt-2 border-t border-border text-sm">
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>Item price</span>
                  <span className="font-heading tabular-nums text-foreground">
                    {formatNaira(activeListing.price)}
                  </span>
                </div>
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>
                    {fulfillmentMethod === 'local_delivery'
                      ? 'Local delivery'
                      : 'Campus hub pickup'}
                  </span>
                  <span className="font-heading tabular-nums text-foreground">
                    {activeDeliveryFee > 0 ? formatNaira(activeDeliveryFee) : '₦0'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>Buyer protection & escrow</span>
                  <span className="font-medium text-primary">Free (₦0)</span>
                </div>
                <Separator />
                <div className="flex items-center justify-between font-semibold text-foreground pt-1">
                  <span>Total into escrow</span>
                  <span className="font-heading text-lg font-bold tabular-nums">
                    {formatNaira(estimatedTotal)}
                  </span>
                </div>
              </div>

              <div className="text-xs text-muted-foreground bg-muted/60 rounded-md p-3 flex items-start gap-2.5">
                <Lock className="h-4 w-4 text-primary shrink-0 mt-0.5" />
                <span>
                  Seller is only paid after you verify the item and share your private 6-digit handoff PIN. Never pay sellers directly outside bexxchange.
                </span>
              </div>

              {errorMsg && (
                <div className="flex items-start gap-2 text-xs text-destructive bg-destructive/10 border border-destructive/20 rounded-md p-3">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{errorMsg}</span>
                </div>
              )}

              <Button
                type="button"
                disabled={loading}
                onClick={() => void handleContinueToPayment()}
                className="w-full h-11 font-medium gap-2 cursor-pointer"
              >
                {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>
                  {loading
                    ? 'Preparing Escrow...'
                    : `Continue to Pay ${formatNaira(estimatedTotal)}`}
                </span>
              </Button>
            </>
          )}

          {step === 'payment' && checkoutSession && (
            <>
              <div className="space-y-3">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Escrow Reference</span>
                  <span className="font-sans font-medium text-foreground tabular-nums">
                    {checkoutSession.reference}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm font-semibold text-foreground">
                  <span>Amount Held in Escrow</span>
                  <span className="font-heading text-xl font-bold tabular-nums">
                    {formatNaira(checkoutSession.totalCharge)}
                  </span>
                </div>
              </div>

              {checkoutSession.mode === 'paystack' && checkoutSession.authorizationUrl ? (
                <div className="space-y-4">
                  <div className="bg-muted/60 rounded-lg p-4 text-xs text-foreground/90 space-y-2 leading-relaxed">
                    <p className="font-semibold text-foreground">
                      Pay securely via Paystack (Transfer, Card, or USSD)
                    </p>
                    <p className="text-muted-foreground">
                      Complete your Naira payment on Paystack. Redirects back to bexxchange resume automatically, or return here and click Verify Payment.
                    </p>
                    <a
                      href={checkoutSession.authorizationUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center justify-center gap-2 w-full h-10 rounded-md bg-primary text-primary-foreground text-xs font-medium hover:opacity-90 transition-opacity mt-1"
                    >
                      <span>Open Paystack Checkout</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>

                  {errorMsg && (
                    <div className="flex items-start gap-2 text-xs text-destructive bg-destructive/10 border border-destructive/20 rounded-md p-3">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{errorMsg}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-2">
                    <Button
                      type="button"
                      disabled={loading}
                      onClick={() => void handleVerifyAndLockOrder()}
                      className="w-full h-11 font-medium gap-2 cursor-pointer"
                    >
                      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                      <span>Verify Paystack Payment & Lock Item</span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={loading}
                      onClick={() => setStep('fulfillment')}
                      className="w-full h-9 text-xs cursor-pointer"
                    >
                      Back to Fulfillment Options
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label className="text-xs font-semibold text-foreground">
                      Select Naira Payment Rail (Test Escrow Mode)
                    </Label>
                    <div className="space-y-2">
                      {[
                        {
                          id: 'test_bank_transfer' as const,
                          label: 'Bank Transfer (Instant NUBAN)',
                        },
                        {
                          id: 'test_card' as const,
                          label: 'Debit Card (Verve / Mastercard / Visa)',
                        },
                        {
                          id: 'test_ussd' as const,
                          label: 'USSD (*737# / *901# / *919#)',
                        },
                      ].map((rail) => (
                        <button
                          key={rail.id}
                          type="button"
                          onClick={() => setTestChannel(rail.id)}
                          className={`w-full text-left px-3.5 py-2.5 rounded-md border text-xs font-medium transition-colors cursor-pointer ${
                            testChannel === rail.id
                              ? 'border-primary bg-accent/60 text-foreground'
                              : 'border-border bg-card text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {rail.label}
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                      Running in Test Escrow Mode. Set PAYSTACK_SECRET_KEY in .env anytime to process live Naira charges.
                    </p>
                  </div>

                  {errorMsg && (
                    <div className="flex items-start gap-2 text-xs text-destructive bg-destructive/10 border border-destructive/20 rounded-md p-3">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{errorMsg}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-2">
                    <Button
                      type="button"
                      disabled={loading}
                      onClick={() => void handleVerifyAndLockOrder()}
                      className="w-full h-11 font-medium gap-2 cursor-pointer"
                    >
                      {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                      <span>
                        {loading
                          ? 'Confirming Escrow...'
                          : `Fund Escrow ${formatNaira(checkoutSession.totalCharge)}`}
                      </span>
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={loading}
                      onClick={() => setStep('fulfillment')}
                      className="w-full h-9 text-xs cursor-pointer"
                    >
                      Back
                    </Button>
                  </div>
                </div>
              )}
            </>
          )}

          {step === 'funded' && checkoutSession && (
            <div className="space-y-5">
              <div className="flex items-start gap-3 bg-accent/60 rounded-lg p-4 border border-border">
                <CheckCircle2 className="h-5 w-5 text-primary shrink-0 mt-0.5" />
                <div className="space-y-1 text-xs">
                  <p className="font-semibold text-sm text-foreground">
                    Payment Protected in Escrow
                  </p>
                  <p className="text-muted-foreground leading-relaxed">
                    Exact handoff details are now unlocked. Share your private 6-digit PIN only when the item is physically in your hands.
                  </p>
                </div>
              </div>

              <div className="border border-border rounded-lg p-4 text-center space-y-2 bg-muted/30">
                <span className="text-xs font-medium text-muted-foreground block">
                  Your Private 6-Digit Handoff PIN
                </span>
                <div className="text-3xl font-heading font-bold tracking-[0.22em] text-foreground tabular-nums">
                  {fundedPin}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleCopyPin()}
                  className="h-8 text-xs gap-1.5 cursor-pointer"
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>Copy PIN</span>
                </Button>
              </div>

              <div className="space-y-2 text-xs border-y border-border py-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">Fulfillment</span>
                  <span className="font-medium text-foreground">
                    {fulfillmentMethod === 'local_delivery'
                      ? 'Local Courier Delivery'
                      : 'Campus Hub Pickup'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">
                    {fulfillmentMethod === 'local_delivery'
                      ? 'Delivery address'
                      : 'Unlocked pickup location'}
                  </span>
                  <span className="font-medium text-foreground text-right max-w-[65%]">
                    {fulfillmentMethod === 'local_delivery'
                      ? deliveryAddress
                      : activeListing.pickupLocation}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted-foreground">Reference</span>
                  <span className="font-sans tabular-nums text-foreground">
                    {checkoutSession.reference}
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <ShieldCheck className="h-4 w-4 text-primary shrink-0" />
                <span>
                  View your PIN anytime or freeze escrow in case of an issue inside My Activity.
                </span>
              </div>

              <Button
                type="button"
                onClick={() => {
                  onOpenChange(false);
                  onGoToActivity();
                }}
                className="w-full h-11 font-medium cursor-pointer"
              >
                Open My Activity & Escrow Timeline
              </Button>
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}
