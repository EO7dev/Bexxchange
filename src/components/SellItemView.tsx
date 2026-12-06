import React from 'react';
import type { User } from 'firebase/auth';
import { ArrowRight, ShieldCheck, Upload, X } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { Label } from '../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { PickupLocationAutocomplete } from './PickupLocationAutocomplete';
import { compressUploadedPhoto } from '../lib/imageUpload';
import {
  CONDITION_OPTIONS,
  ESCROW_FEES,
  FIELD_LIMITS,
  LISTING_CATEGORIES,
  detectOffPlatformContact,
  formatNaira,
  isSafeImageUri,
  normalizeHostileText,
  type ConditionGrade,
  type Listing,
  type ListingCategory,
  type SellerPayoutProfile,
} from '../types/marketplace';

interface SellItemViewProps {
  user: User | null;
  editingListing: Listing | null;
  editingGalleryImages?: string[];
  sellerPayout: SellerPayoutProfile | null;
  onCancelEdit: () => void;
  onGoToActivity: () => void;
  onSignIn: () => void;
  onSubmitListing: (payload: {
    id?: string;
    title: string;
    price: number;
    originalRetailPrice: number;
    category: ListingCategory;
    conditionGrade: ConditionGrade;
    pickupLocation: string;
    allowLocalDelivery: boolean;
    deliveryFee: number;
    images: string[];
    shortSummary: string;
    fullDetails: string;
  }) => Promise<void>;
}

export function SellItemView({
  user,
  editingListing,
  editingGalleryImages,
  sellerPayout,
  onCancelEdit,
  onGoToActivity,
  onSignIn,
  onSubmitListing,
}: SellItemViewProps) {
  const [title, setTitle] = React.useState(editingListing?.title ?? '');
  const [price, setPrice] = React.useState(
    editingListing ? String(editingListing.price) : ''
  );
  const [originalRetailPrice, setOriginalRetailPrice] = React.useState(
    editingListing ? String(editingListing.originalRetailPrice) : ''
  );
  const [category, setCategory] = React.useState<ListingCategory>(
    editingListing?.category ?? 'Electronics'
  );
  const [conditionGrade, setConditionGrade] = React.useState<ConditionGrade>(
    editingListing?.conditionGrade ?? 'Excellent'
  );
  const [pickupLocation, setPickupLocation] = React.useState(
    editingListing?.pickupLocation ?? ''
  );
  const [allowLocalDelivery, setAllowLocalDelivery] = React.useState(
    editingListing?.allowLocalDelivery ?? true
  );
  const [images, setImages] = React.useState<string[]>(
    editingListing?.images ?? []
  );
  const [shortSummary, setShortSummary] = React.useState(
    editingListing?.shortSummary ?? ''
  );
  const [fullDetails, setFullDetails] = React.useState(
    editingListing?.fullDetails ?? ''
  );
  const [errorMsg, setErrorMsg] = React.useState('');
  const [uploadingPhotos, setUploadingPhotos] = React.useState(false);
  const [submitting, setSubmitting] = React.useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (editingListing) {
      setTitle(editingListing.title);
      setPrice(String(editingListing.price));
      setOriginalRetailPrice(String(editingListing.originalRetailPrice));
      setCategory(editingListing.category);
      setConditionGrade(editingListing.conditionGrade);
      setPickupLocation(editingListing.pickupLocation);
      setAllowLocalDelivery(editingListing.allowLocalDelivery ?? true);
      setImages(
        editingGalleryImages && editingGalleryImages.length > 0
          ? editingGalleryImages
          : editingListing.images ?? []
      );
      setShortSummary(editingListing.shortSummary);
      setFullDetails(editingListing.fullDetails);
    } else {
      setTitle('');
      setPrice('');
      setOriginalRetailPrice('');
      setCategory('Electronics');
      setConditionGrade('Excellent');
      setPickupLocation('');
      setAllowLocalDelivery(true);
      setImages([]);
      setShortSummary('');
      setFullDetails('');
    }
    setErrorMsg('');
  }, [editingListing, editingGalleryImages]);

  if (!user) {
    return (
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-16">
        <div className="bg-card border border-border rounded-xl p-8 sm:p-10 text-center space-y-4">
          <div className="mx-auto h-11 w-11 rounded-lg bg-secondary flex items-center justify-center text-primary">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <h1 className="text-2xl font-bold text-foreground">
            Sign in to submit an item for review
          </h1>
          <p className="text-sm text-muted-foreground max-w-md mx-auto leading-relaxed">
            Every student listing enters our manual verification queue so buyers receive verified quality and accurate condition grading.
          </p>
          <Button type="button" onClick={onSignIn} className="mt-2 gap-2 cursor-pointer">
            <span>Sign In with Google</span>
            <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
    );
  }

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setErrorMsg('');

    const remainingSlots = FIELD_LIMITS.maxPhotos - images.length;
    if (remainingSlots <= 0) {
      setErrorMsg(`You can upload a maximum of ${FIELD_LIMITS.maxPhotos} photos.`);
      return;
    }

    const incomingFiles = Array.from(fileList).slice(0, remainingSlots);
    if (fileList.length > remainingSlots) {
      setErrorMsg(
        `Only ${remainingSlots} more photo${remainingSlots === 1 ? '' : 's'} could be added (maximum ${FIELD_LIMITS.maxPhotos}).`
      );
    }

    setUploadingPhotos(true);
    try {
      const processed: string[] = [];
      for (const file of incomingFiles) {
        const compressed = await compressUploadedPhoto(file);
        processed.push(compressed);
      }
      setImages((prev) => [...prev, ...processed].slice(0, FIELD_LIMITS.maxPhotos));
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to process selected image.'
      );
    } finally {
      setUploadingPhotos(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleRemovePhoto = (idxToRemove: number) => {
    setImages((prev) => prev.filter((_, idx) => idx !== idxToRemove));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    const cleanTitle = normalizeHostileText(title, FIELD_LIMITS.titleMax);
    const numericPrice = Number(price);
    const numericRetail = originalRetailPrice ? Number(originalRetailPrice) : 0;
    const cleanPickup = normalizeHostileText(pickupLocation, FIELD_LIMITS.pickupMax);
    const cleanSummary = normalizeHostileText(
      shortSummary,
      FIELD_LIMITS.shortSummaryMax
    );
    const cleanDetails = normalizeHostileText(
      fullDetails,
      FIELD_LIMITS.fullDetailsMax
    );

    if (
      cleanTitle.length < FIELD_LIMITS.titleMin ||
      cleanTitle.length > FIELD_LIMITS.titleMax
    ) {
      setErrorMsg(
        `Title must be between ${FIELD_LIMITS.titleMin} and ${FIELD_LIMITS.titleMax} characters.`
      );
      return;
    }
    if (
      !Number.isFinite(numericPrice) ||
      numericPrice <= 0 ||
      numericPrice > FIELD_LIMITS.priceMax
    ) {
      setErrorMsg(
        `Asking price must be between ${formatNaira(1)} and ${formatNaira(FIELD_LIMITS.priceMax)}.`
      );
      return;
    }
    if (
      !Number.isFinite(numericRetail) ||
      numericRetail < 0 ||
      numericRetail > FIELD_LIMITS.priceMax
    ) {
      setErrorMsg('Original retail price must be a valid positive amount.');
      return;
    }
    if (
      cleanPickup.length < FIELD_LIMITS.pickupMin ||
      cleanPickup.length > FIELD_LIMITS.pickupMax
    ) {
      setErrorMsg('Enter a valid pickup location.');
      return;
    }
    if (images.length < FIELD_LIMITS.minPhotos) {
      setErrorMsg(
        `Please upload at least ${FIELD_LIMITS.minPhotos} photos of your item.`
      );
      return;
    }
    if (images.length > FIELD_LIMITS.maxPhotos) {
      setErrorMsg(`Maximum ${FIELD_LIMITS.maxPhotos} photos allowed.`);
      return;
    }
    if (!images.every((img) => isSafeImageUri(img))) {
      setErrorMsg('Only JPEG, PNG, or WebP product photos are allowed.');
      return;
    }
    if (
      cleanSummary.length < FIELD_LIMITS.shortSummaryMin ||
      cleanSummary.length > FIELD_LIMITS.shortSummaryMax
    ) {
      setErrorMsg(
        `Short summary must be between ${FIELD_LIMITS.shortSummaryMin} and ${FIELD_LIMITS.shortSummaryMax} characters.`
      );
      return;
    }
    if (
      cleanDetails.length < FIELD_LIMITS.fullDetailsMin ||
      cleanDetails.length > FIELD_LIMITS.fullDetailsMax
    ) {
      setErrorMsg(
        `Condition notes & specifications must be between ${FIELD_LIMITS.fullDetailsMin} and ${FIELD_LIMITS.fullDetailsMax} characters.`
      );
      return;
    }

    const contactLeak =
      detectOffPlatformContact(cleanTitle) ||
      detectOffPlatformContact(cleanSummary) ||
      detectOffPlatformContact(cleanDetails) ||
      detectOffPlatformContact(cleanPickup);
    if (contactLeak) {
      setErrorMsg(contactLeak);
      return;
    }

    setSubmitting(true);
    try {
      await onSubmitListing({
        id: editingListing?.id,
        title: cleanTitle,
        price: Math.round(numericPrice),
        originalRetailPrice: Math.round(numericRetail),
        category,
        conditionGrade,
        pickupLocation: cleanPickup,
        allowLocalDelivery,
        deliveryFee: allowLocalDelivery ? ESCROW_FEES.defaultLocalDeliveryFee : 0,
        images,
        shortSummary: cleanSummary,
        fullDetails: cleanDetails,
      });
      if (!editingListing) {
        setTitle('');
        setPrice('');
        setOriginalRetailPrice('');
        setConditionGrade('Excellent');
        setPickupLocation('');
        setAllowLocalDelivery(true);
        setImages([]);
        setShortSummary('');
        setFullDetails('');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to submit listing.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10">
      <div className="space-y-2 mb-8">
        <p className="text-xs font-medium text-primary">
          {editingListing ? 'Revise & Resubmit Listing' : 'Seller Submission'}
        </p>
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-foreground">
          {editingListing
            ? 'Update item for admin re-review'
            : 'List a used item for verification'}
        </h1>
        <p className="text-sm text-muted-foreground leading-relaxed">
          Upload 2 to 6 clear photos, select your item condition, and enter a pickup location. An admin will inspect and verify the item before publishing.
        </p>
      </div>

      {!sellerPayout && (
        <div className="mb-6 bg-card border border-border rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5 text-xs">
            <span className="font-semibold text-foreground block">
              Payout bank verification required before going live
            </span>
            <span className="text-muted-foreground">
              You can submit this item for review now, then verify your Nigerian NUBAN account in My Activity so an admin can publish it.
            </span>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onGoToActivity}
            className="h-8 text-xs shrink-0 cursor-pointer"
          >
            Link Bank Account
          </Button>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="bg-card border border-border rounded-xl p-6 sm:p-8 space-y-6"
      >
        <div className="space-y-4">
          <h2 className="text-sm font-semibold text-foreground border-b border-border pb-2">
            Item Overview
          </h2>

          <div className="space-y-1.5">
            <Label htmlFor="listing-title">Item Title</Label>
            <Input
              id="listing-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={FIELD_LIMITS.titleMax}
              placeholder="e.g. MacBook Air M2, Trek Mountain Bike, or Wooden Frame Bed"
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="listing-price">Asking Price (NGN)</Label>
              <Input
                id="listing-price"
                type="number"
                min={1}
                max={FIELD_LIMITS.priceMax}
                step="1"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                placeholder="450000"
                className="font-sans tabular-nums"
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="listing-retail">Original Retail Price (NGN, Optional)</Label>
              <Input
                id="listing-retail"
                type="number"
                min={0}
                max={FIELD_LIMITS.priceMax}
                step="1"
                value={originalRetailPrice}
                onChange={(e) => setOriginalRetailPrice(e.target.value)}
                placeholder="950000"
                className="font-sans tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="listing-category">Category</Label>
              <Select
                value={category}
                onValueChange={(val) => val && setCategory(val as ListingCategory)}
              >
                <SelectTrigger id="listing-category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {LISTING_CATEGORIES.map((cat) => (
                    <SelectItem key={cat} value={cat}>
                      {cat}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="listing-condition">Condition</Label>
              <Select
                value={conditionGrade}
                onValueChange={(val) =>
                  val && setConditionGrade(val as ConditionGrade)
                }
              >
                <SelectTrigger id="listing-condition">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CONDITION_OPTIONS.map((cond) => (
                    <SelectItem key={cond} value={cond}>
                      {cond}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="listing-pickup">Pickup Location</Label>
            <PickupLocationAutocomplete
              id="listing-pickup"
              value={pickupLocation}
              onChange={setPickupLocation}
            />
            <p className="text-[11px] text-muted-foreground">
              Exact pickup details stay masked from buyers until escrow payment clears.
            </p>
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-lg border border-border bg-muted/30 cursor-pointer">
            <input
              type="checkbox"
              checked={allowLocalDelivery}
              onChange={(e) => setAllowLocalDelivery(e.target.checked)}
              className="h-4 w-4 mt-0.5 accent-[#0A0A0A] rounded cursor-pointer"
            />
            <div className="space-y-0.5 text-xs">
              <span className="font-semibold text-foreground block">
                Allow optional local courier delivery ({formatNaira(ESCROW_FEES.defaultLocalDeliveryFee)} buyer-paid)
              </span>
              <span className="text-muted-foreground block">
                Buyers can choose free Campus Hub Pickup or pay for local delivery. A 5% seller commission is deducted on payout release.
              </span>
            </div>
          </label>

          <div className="space-y-1.5">
            <Label htmlFor="listing-summary">
              Short Summary ({shortSummary.length}/{FIELD_LIMITS.shortSummaryMax})
            </Label>
            <Input
              id="listing-summary"
              value={shortSummary}
              onChange={(e) => setShortSummary(e.target.value)}
              maxLength={FIELD_LIMITS.shortSummaryMax}
              placeholder="e.g. 92% battery capacity, zero screen scratches, includes original charger."
              required
            />
          </div>
        </div>

        {/* Photo Upload Section (2 to 6 photos required) */}
        <div className="space-y-3 pt-2">
          <div className="flex items-center justify-between border-b border-border pb-2">
            <h2 className="text-sm font-semibold text-foreground">
              Product Photos
            </h2>
            <span className="text-xs font-sans tabular-nums text-muted-foreground">
              {images.length} / {FIELD_LIMITS.maxPhotos} uploaded (min {FIELD_LIMITS.minPhotos})
            </span>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => void handleFilesSelected(e.target.files)}
            className="hidden"
            id="product-photo-upload"
          />

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {images.map((src, idx) => (
              <div
                key={idx}
                className="relative aspect-[4/3] rounded-lg overflow-hidden border border-border bg-muted group"
              >
                <img
                  src={src}
                  alt={`Uploaded product photo ${idx + 1}`}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
                <button
                  type="button"
                  onClick={() => handleRemovePhoto(idx)}
                  aria-label={`Remove photo ${idx + 1}`}
                  className="absolute top-2 right-2 h-7 w-7 rounded-md bg-background/90 border border-border text-foreground flex items-center justify-center hover:bg-destructive hover:text-white transition-colors cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}

            {images.length < FIELD_LIMITS.maxPhotos && (
              <label
                htmlFor="product-photo-upload"
                className="aspect-[4/3] rounded-lg border border-dashed border-border bg-muted/40 hover:bg-muted/80 transition-colors flex flex-col items-center justify-center gap-2 p-4 text-center cursor-pointer"
              >
                <Upload className="h-5 w-5 text-primary" />
                <span className="text-xs font-medium text-foreground">
                  {uploadingPhotos ? 'Processing...' : 'Upload Photos'}
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {FIELD_LIMITS.minPhotos}-{FIELD_LIMITS.maxPhotos} photos required
                </span>
              </label>
            )}
          </div>
        </div>

        {/* Detailed Condition Notes & Specifications */}
        <div className="space-y-4 pt-2">
          <h2 className="text-sm font-semibold text-foreground border-b border-border pb-2">
            Condition & Specifications
          </h2>

          <div className="space-y-1.5">
            <Label htmlFor="listing-details">
              Full Description, Wear History & Included Accessories
            </Label>
            <Textarea
              id="listing-details"
              rows={5}
              value={fullDetails}
              onChange={(e) => setFullDetails(e.target.value)}
              maxLength={FIELD_LIMITS.fullDetailsMax}
              placeholder="Describe purchase date, cosmetic marks, battery cycle count, included cables or cases, and any known flaws."
              required
            />
          </div>
        </div>

        {errorMsg && (
          <div className="text-sm text-destructive bg-destructive/10 border border-destructive/20 rounded-md px-4 py-3">
            {errorMsg}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border">
          <p className="text-xs text-muted-foreground">
            Submissions enter <span className="font-medium text-foreground">Pending Review</span> until verified by an admin.
          </p>
          <div className="flex items-center gap-3">
            {editingListing && (
              <Button
                type="button"
                variant="outline"
                onClick={onCancelEdit}
                className="cursor-pointer"
              >
                Cancel Edit
              </Button>
            )}
            <Button
              type="submit"
              disabled={submitting || uploadingPhotos}
              className="px-6 cursor-pointer"
            >
              {submitting
                ? 'Submitting...'
                : editingListing
                ? 'Save & Resubmit for Review'
                : 'Submit for Manual Review'}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
