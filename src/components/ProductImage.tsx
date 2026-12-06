import React from 'react';
import {
  BedDouble,
  Bike,
  BookOpen,
  Cpu,
  Dumbbell,
  Guitar,
  LampDesk,
  Package,
  Shirt,
  UtensilsCrossed,
  Wrench,
} from 'lucide-react';
import { isSafeImageUri, type ListingCategory } from '../types/marketplace';

interface ProductImageProps {
  src: string;
  alt: string;
  category: ListingCategory;
  title: string;
  className?: string;
}

function getCategoryIcon(category: ListingCategory) {
  switch (category) {
    case 'Electronics':
      return Cpu;
    case 'Course Books':
      return BookOpen;
    case 'Dorm & Desk':
      return LampDesk;
    case 'Furniture & Bedding':
      return BedDouble;
    case 'Bikes & Mobility':
      return Bike;
    case 'Appliances & Kitchen':
      return UtensilsCrossed;
    case 'Lab & Tools':
      return Wrench;
    case 'Instruments':
      return Guitar;
    case 'Sports & Fitness':
      return Dumbbell;
    case 'Fashion & Accessories':
      return Shirt;
    default:
      return Package;
  }
}

export function ProductImage({
  src,
  alt,
  category,
  title,
  className = '',
}: ProductImageProps) {
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    setFailed(false);
  }, [src]);

  const Icon = getCategoryIcon(category);
  const safeSrc = isSafeImageUri(src) ? src : '';

  if (!safeSrc || failed) {
    return (
      <div
        className={`w-full h-full bg-gradient-to-br from-[#EFEFE9] via-[#F7F7F5] to-[#E6E8E2] flex flex-col items-center justify-center p-6 text-center select-none ${className}`}
      >
        <div className="h-12 w-12 rounded-lg bg-card border border-border flex items-center justify-center mb-3 text-primary">
          <Icon className="h-5 w-5" />
        </div>
        <span className="text-xs font-medium text-muted-foreground tracking-wide">
          {category}
        </span>
        <p className="mt-1 text-sm font-semibold text-foreground line-clamp-2 max-w-[220px]">
          {title}
        </p>
      </div>
    );
  }

  return (
    <img
      src={safeSrc}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`w-full h-full object-cover ${className}`}
    />
  );
}
