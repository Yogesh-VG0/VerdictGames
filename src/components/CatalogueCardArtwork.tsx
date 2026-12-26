import HeroImage from '@/components/ui/HeroImage';
import { cn } from '@/lib/utils';
import { artworkKind } from '@/lib/utils/artwork';

interface CatalogueCardArtworkProps {
  image: string | null;
  imageKind?: 'cover' | 'artwork';
  layout: 'portrait' | 'landscape';
  priority?: boolean;
  belowHero?: boolean;
}

export function OrientedCardImage({ image, imageKind, layout, priority, belowHero, alt = '', sizes, className, alternate, fallbackClassName }:
  CatalogueCardArtworkProps & { alt?: string; sizes: string; className?: string; alternate?: string; fallbackClassName?: string }) {
  // Prefer a matching asset. In a wide thumbnail, keep a lone poster intact.
  // A landscape scene in a poster slot gets a single, centred focal crop.
  const kind = artworkKind(image) ?? imageKind;
  // Steam capsules are 2:3. Protect title lettering near their top edge
  // when fitting the 3:4 grid. IGDB co2lbd has an encoded 10px matte on 264px.
  const steamPoster = kind === 'cover' && image?.includes('/library_');
  const insetPoster = /^https:\/\/images\.igdb\.com\/igdb\/image\/upload\/t_cover_big(?:_2x)?\/co2lbd\.(?:jpg|webp)$/.test(image ?? '');
  const preservePoster = layout === 'landscape' && kind === 'cover';
  return (
    <HeroImage
      src={image ?? ''}
      alt={alt}
      alternate={alternate}
      fallbackClassName={fallbackClassName}
      priority={priority}
      background={belowHero && !priority}
      sizes={sizes}
      fit={preservePoster ? 'contain' : 'cover'}
      alternateFit={layout === 'landscape' && artworkKind(alternate) === 'cover' ? 'contain' : 'cover'}
      className={cn('bg-surface-2', layout === 'landscape' ? 'object-[60%_center]' : steamPoster ? 'object-[center_20%]' : 'object-center',
        layout === 'portrait' && insetPoster && 'scale-[1.075]', className)}
    />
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

export function CatalogueCardSkeleton({ compact = false, wide = false }: { compact?: boolean; wide?: boolean }) {
  return (
    <div className={cn("overflow-hidden rounded-2xl border border-border bg-surface", compact && "flex items-center")} aria-hidden="true">
      <div className={cn("shrink-0 bg-surface-2", wide ? "aspect-video" : "catalogue-poster-frame", compact ? "w-20 sm:w-28" : "border-b border-border")} />
      <div className="grid flex-1 gap-2 p-2.5 sm:p-3">
        <div className={cn("w-4/5 rounded bg-surface-2", compact ? "h-5" : "h-10")} />
        <div className="h-4 w-2/3 rounded bg-surface-2" />
        <div className="h-4 w-1/2 rounded bg-surface-2" />
        <div className="h-3 w-1/3 rounded bg-surface-2" />
      </div>
    </div>
  );
}
