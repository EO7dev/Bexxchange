import React from 'react';
import { ArrowRight, MapPin, Search, ShieldCheck, SlidersHorizontal } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select';
import { ProductImage } from './ProductImage';
import {
  CONDITION_OPTIONS,
  LISTING_CATEGORIES,
  formatNaira,
  maskPickupLocation,
  type Listing,
} from '../types/marketplace';

interface MarketplaceViewProps {
  listings: Listing[];
  loading: boolean;
  showingPreviewCatalog: boolean;
  totalVerifiedCount?: number | null;
  hasMore?: boolean;
  loadingMore?: boolean;
  selectedCategory: string;
  selectedCondition: string;
  sortBy: string;
  onCategoryChange: (category: string) => void;
  onConditionChange: (condition: string) => void;
  onSortByChange: (sortBy: string) => void;
  onLoadMore?: () => void;
  onSelectListing: (listing: Listing) => void;
  onGoToSell: () => void;
}

export function MarketplaceView({
  listings,
  loading,
  showingPreviewCatalog,
  totalVerifiedCount,
  hasMore,
  loadingMore,
  selectedCategory,
  selectedCondition,
  sortBy,
  onCategoryChange,
  onConditionChange,
  onSortByChange,
  onLoadMore,
  onSelectListing,
  onGoToSell,
}: MarketplaceViewProps) {
  const [searchQuery, setSearchQuery] = React.useState('');

  const catalogRef = React.useRef<HTMLElement | null>(null);

  const publicListings = React.useMemo(() => {
    const visible = listings.filter((item) =>
      ['verified', 'reserved', 'sold'].includes(item.status)
    );

    const filtered = visible.filter((item) => {
      const matchesCategory =
        selectedCategory === 'All' || item.category === selectedCategory;
      const matchesCondition =
        selectedCondition === 'All' || item.conditionGrade === selectedCondition;
      const q = searchQuery.trim().toLowerCase();
      const matchesQuery =
        !q ||
        item.title.toLowerCase().includes(q) ||
        item.shortSummary.toLowerCase().includes(q) ||
        item.pickupLocation.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q);
      return matchesCategory && matchesCondition && matchesQuery;
    });

    return [...filtered].sort((a, b) => {
      if (sortBy === 'price-asc') return a.price - b.price;
      if (sortBy === 'price-desc') return b.price - a.price;
      const statusWeight = (s: Listing['status']) =>
        s === 'verified' ? 0 : s === 'reserved' ? 1 : 2;
      return statusWeight(a.status) - statusWeight(b.status);
    });
  }, [listings, selectedCategory, selectedCondition, searchQuery, sortBy]);

  const scrollToCatalog = () => {
    catalogRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  return (
    <div className="space-y-12 pb-16">
      {/* Focused Storefront Hero */}
      <section className="border-b border-border bg-card">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 lg:py-14">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-between gap-6 py-2">
              <div className="space-y-4">
                <p className="text-xs font-medium tracking-wide text-primary uppercase">
                  Campus Verified Exchange
                </p>
                <h1 className="text-3xl sm:text-4xl lg:text-[2.75rem] font-bold tracking-tight text-foreground leading-[1.12]">
                  Verified student goods. Inspected before you buy.
                </h1>
                <p className="text-base text-muted-foreground leading-relaxed max-w-xl">
                  Every laptop, textbook, instrument, and lab kit is manually checked and verified by campus review staff before it reaches the catalog.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-4 pt-2">
                <Button
                  type="button"
                  onClick={scrollToCatalog}
                  className="h-11 px-6 gap-2 font-medium cursor-pointer"
                >
                  <span>Browse Verified Goods</span>
                  <ArrowRight className="h-4 w-4" />
                </Button>
                <button
                  type="button"
                  onClick={onGoToSell}
                  className="text-sm font-medium text-foreground underline underline-offset-4 hover:text-primary transition-colors px-2 py-2 cursor-pointer"
                >
                  Submit an Item for Review
                </button>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="relative h-64 sm:h-80 lg:h-full min-h-[290px] rounded-xl overflow-hidden border border-border bg-muted">
                <img
                  src="/src/assets/images/hero_verified_bench_1796396011674.jpg"
                  alt="Campus inspection desk with laptop, engineering textbooks, and brass caliper"
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Buyer Filter Bar & Verified Catalog Grid */}
      <section
        ref={catalogRef}
        aria-label="Verified catalog"
        className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-6"
      >
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-foreground">
              Verified Inventory
            </h2>
            <p className="text-sm text-muted-foreground mt-1">
              {showingPreviewCatalog
                ? 'Showing sample verified catalog. Sign in as admin to sync into live database or list new items.'
                : typeof totalVerifiedCount === 'number' &&
                  selectedCategory === 'All' &&
                  selectedCondition === 'All' &&
                  !searchQuery.trim()
                ? `${totalVerifiedCount.toLocaleString()} verified ${
                    totalVerifiedCount === 1 ? 'item' : 'items'
                  } inspected for pickup.`
                : `${publicListings.length} verified ${
                    publicListings.length === 1 ? 'item' : 'items'
                  } inspected for pickup.`}
            </p>
          </div>

          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="relative w-full sm:w-64">
              <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <Input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search laptops, books, pickup..."
                aria-label="Search verified listings"
                className="pl-9 h-9 bg-card text-sm"
              />
            </div>

            <Select
              value={selectedCondition}
              onValueChange={(val) => val && onConditionChange(val)}
            >
              <SelectTrigger aria-label="Filter by condition" className="h-9 w-full sm:w-44 bg-card text-sm">
                <SlidersHorizontal className="h-3.5 w-3.5 mr-1.5 text-muted-foreground" />
                <SelectValue placeholder="All Conditions" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="All">All Conditions</SelectItem>
                {CONDITION_OPTIONS.map((cond) => (
                  <SelectItem key={cond} value={cond}>
                    {cond} Condition
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select value={sortBy} onValueChange={(val) => val && onSortByChange(val)}>
              <SelectTrigger aria-label="Sort listings" className="h-9 w-full sm:w-44 bg-card text-sm">
                <SelectValue placeholder="Sort by" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="featured">Available First</SelectItem>
                <SelectItem value="price-asc">Price: Low to High</SelectItem>
                <SelectItem value="price-desc">Price: High to Low</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Category Segmented Filter Controls */}
        <div
          role="tablist"
          aria-label="Filter by category"
          className="flex items-center gap-1.5 overflow-x-auto pb-1"
        >
          {['All', ...LISTING_CATEGORIES].map((category) => {
            const active = selectedCategory === category;
            return (
              <button
                key={category}
                role="tab"
                aria-selected={active}
                type="button"
                onClick={() => onCategoryChange(category)}
                className={`px-3.5 py-2 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer ${
                  active
                    ? 'bg-foreground text-background'
                    : 'bg-card border border-border text-muted-foreground hover:text-foreground'
                }`}
              >
                {category}
              </button>
            );
          })}
        </div>

        {/* Product Grid */}
        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div
                key={idx}
                className="bg-card border border-border rounded-xl overflow-hidden animate-pulse"
              >
                <div className="aspect-[4/3] bg-muted" />
                <div className="p-5 space-y-3">
                  <div className="h-6 w-24 bg-muted rounded" />
                  <div className="h-4 w-40 bg-muted rounded" />
                  <div className="h-5 w-full bg-muted rounded" />
                  <div className="h-9 w-full bg-muted rounded mt-2" />
                </div>
              </div>
            ))}
          </div>
        ) : publicListings.length === 0 ? (
          <div className="bg-card border border-border rounded-xl p-12 text-center space-y-3">
            <p className="text-base font-semibold text-foreground">
              No verified items match your current filters
            </p>
            <p className="text-sm text-muted-foreground max-w-md mx-auto">
              Clear your search or condition filter to browse all inspected student listings available on campus.
            </p>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setSearchQuery('');
                onCategoryChange('All');
                onConditionChange('All');
              }}
              className="mt-2 cursor-pointer"
            >
              Reset Filters
            </Button>
          </div>
        ) : (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {publicListings.map((item) => {
                const savings =
                  item.originalRetailPrice > item.price
                    ? Math.round(
                        ((item.originalRetailPrice - item.price) /
                          item.originalRetailPrice) *
                          100
                      )
                    : 0;

                return (
                  <article
                    key={item.id}
                    onClick={() => onSelectListing(item)}
                    className="group bg-card border border-border rounded-xl overflow-hidden flex flex-col justify-between transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md cursor-pointer"
                  >
                    <div>
                      <div className="aspect-[4/3] bg-muted relative overflow-hidden border-b border-border">
                        <ProductImage
                          src={item.images?.[0] ?? ''}
                          alt={item.title}
                          category={item.category}
                          title={item.title}
                          className="transition-transform duration-300 group-hover:scale-[1.02]"
                        />
                      </div>

                      {/* Buyer-First Information Hierarchy */}
                      <div className="p-5 space-y-2.5">
                        <div className="flex items-baseline justify-between gap-2">
                          <div className="flex items-baseline gap-2">
                            <span className="text-2xl font-bold text-foreground tabular-nums font-heading">
                              {formatNaira(item.price)}
                            </span>
                            {savings > 0 && (
                              <span className="text-xs text-muted-foreground tabular-nums">
                                <span className="line-through">
                                  {formatNaira(item.originalRetailPrice)}
                                </span>{' '}
                                · -{savings}%
                              </span>
                            )}
                          </div>
                          {item.status !== 'verified' && (
                            <span className="text-xs font-medium text-muted-foreground capitalize">
                              {item.status}
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <ShieldCheck className="h-3.5 w-3.5 text-primary shrink-0" />
                          <span className="font-semibold text-primary">
                            Verified
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-medium text-foreground">
                            {item.conditionGrade}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{item.category}</span>
                        </div>

                        <h3 className="text-base font-semibold text-foreground leading-snug line-clamp-2 pt-0.5">
                          {item.title}
                        </h3>

                        <div className="text-xs text-muted-foreground space-y-1 pt-0.5">
                          <div className="flex items-center gap-1 text-foreground/85 font-medium">
                            <MapPin className="h-3 w-3 text-muted-foreground shrink-0" />
                            <span className="truncate">
                              {maskPickupLocation(item.pickupLocation)}
                            </span>
                          </div>
                          <p className="line-clamp-1">{item.shortSummary}</p>
                        </div>
                      </div>
                    </div>

                    <div className="px-5 pb-5 pt-1">
                      <Button
                        type="button"
                        variant={item.status === 'verified' ? 'default' : 'outline'}
                        className="w-full h-9 text-xs font-medium cursor-pointer"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSelectListing(item);
                        }}
                      >
                        {item.status === 'verified'
                          ? 'View Details & Buy via Escrow'
                          : 'View Status & Details'}
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>

            {hasMore && onLoadMore && !showingPreviewCatalog && (
              <div className="flex justify-center pt-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={loadingMore}
                  onClick={onLoadMore}
                  className="h-10 px-6 text-xs font-medium cursor-pointer"
                >
                  {loadingMore ? 'Loading More Items...' : 'Load More Items'}
                </Button>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Verification Process Strip */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-4">
        <div className="bg-card border border-border rounded-xl p-6 sm:p-8">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 md:gap-8 divide-y md:divide-y-0 md:divide-x divide-border">
            <div className="space-y-1.5 md:pr-4">
              <p className="text-xs font-heading font-medium tabular-nums text-muted-foreground">01</p>
              <h3 className="text-sm font-semibold text-foreground">
                Student Submits Listing
              </h3>
              <p className="text-sm text-muted-foreground leading-relaxed">
                Sellers upload 2 to 6 photos, set asking price, select pickup location, and state item condition.
              </p>
            </div>
            <div className="space-y-1.5 pt-4 md:pt-0 md:px-6">
              <p className="text-xs font-heading font-medium tabular-nums text-muted-foreground">02</p>
              <h3 className="text-sm font-semibold text-foreground">
                Admin Manual Inspection
              </h3>
              <p className="text-sm text-muted-foreground leading-relaxed">
                Campus staff test functionality, verify authenticity against photos, and confirm condition.
              </p>
            </div>
            <div className="space-y-1.5 pt-4 md:pt-0 md:pl-6">
              <p className="text-xs font-heading font-medium tabular-nums text-muted-foreground">03</p>
              <h3 className="text-sm font-semibold text-foreground">
                Buy With Verified Clarity
              </h3>
              <p className="text-sm text-muted-foreground leading-relaxed">
                Buyers see price, condition, and pickup location upfront, with detailed inspection logs inside Details.
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
