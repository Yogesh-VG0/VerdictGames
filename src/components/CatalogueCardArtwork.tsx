import HeroImage from '@/components/ui/HeroImage';
import { cn } from '@/lib/utils';
import { artworkKind } from '@/lib/utils/artwork';

interface CatalogueCardArtworkProps {
  image: string | null;
  imageKind?: 'cover' | 'artwork';
  layout: 'portrait' | 'landscape';
  priority?: boolean;
}

export function OrientedCardImage({ image, imageKind, layout, priority, alt = '', sizes, className, alternate, fallbackClassName }:
  CatalogueCardArtworkProps & { alt?: string; sizes: string; className?: string; alternate?: string; fallbackClassName?: string }) {
  const portrait = layout === 'portrait';
  const kind = imageKind ?? artworkKind(image);
  // A portrait tile reserves the same area for every game. Keep real covers
  // when available and fill that area with a centered crop for wide-only art.
  // Wide thumbnails still show a cover-only image intact.
  const contained = !portrait && kind === 'cover';
  return (
    <>
      {contained && (
        <div aria-hidden="true" className="catalogue-art-backdrop absolute inset-0 bg-surface-2">
          <HeroImage src={image ?? ''} alt="" alternate={alternate} sizes={sizes} />
        </div>
      )}
      <HeroImage
        src={image ?? ''}
        alt={alt}
        alternate={alternate}
        fallbackClassName={fallbackClassName}
        priority={priority}
        sizes={sizes}
        fit={contained ? 'contain' : 'cover'}
        className={cn(!contained && 'motion-safe:group-hover:scale-[1.03] motion-safe:transition-transform duration-200', className)}
      />
    </>
  );
}

export default function CatalogueCardArtwork(props: CatalogueCardArtworkProps & { sizes?: string; alternate?: string }) {
  const portrait = props.layout === 'portrait';
  return (
    <div className={cn('relative overflow-hidden border-b border-border bg-surface-2', portrait ? 'catalogue-poster-frame' : 'aspect-video')}>
      <OrientedCardImage {...props} sizes={props.sizes ?? '(max-width: 639px) 240px, (max-width: 1023px) 288px, 320px'} />
    </div>
  );
}

export function CatalogueCardSkeleton({ compact = false }: { compact?: boolean }) {
  return (
    <div className={cn("overflow-hidden rounded-2xl border border-border bg-surface", compact && "flex items-center")} aria-hidden="true">
      <div className={cn("catalogue-poster-frame shrink-0 bg-surface-2", compact ? "w-24 sm:w-20" : "border-b border-border")} />
      <div className="grid flex-1 gap-2 p-2.5 sm:p-3">
        <div className={cn("w-4/5 rounded bg-surface-2", compact ? "h-5" : "h-10")} />
        <div className="h-4 w-2/3 rounded bg-surface-2" />
        <div className="h-4 w-1/2 rounded bg-surface-2" />
        <div className="h-3 w-1/3 rounded bg-surface-2" />
      </div>
    </div>
  );
}
