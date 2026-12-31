import HeroImage from '@/components/ui/HeroImage';
import { cn } from '@/lib/utils';
import { cardBackdrop, cardPortraits } from '@/lib/utils/artwork';

interface CatalogueCardArtworkProps {
  image: string | null;
  title?: string;
  layout: 'portrait';
  priority?: boolean;
  belowHero?: boolean;
  wideArt?: string | null;
  alternate?: string;
}

export function OrientedCardImage({ image, title, priority, belowHero, alt = '', sizes, className, alternate, wideArt, fallbackClassName }:
  CatalogueCardArtworkProps & { alt?: string; sizes: string; className?: string; fallbackClassName?: string }) {
  const cover = cardPortraits(image, alternate, wideArt);
  const wide = cardBackdrop(wideArt, image, alternate);
  const placeholder = <span aria-hidden="true">{title || alt}</span>;
  const fallback = wide ? <div data-wide-art="" className="@container absolute inset-0 isolate overflow-hidden">
    <div className="absolute inset-0 scale-125 bg-cover bg-center blur-xl opacity-60" aria-hidden="true"
      style={{backgroundImage:'url('+JSON.stringify(wide)+')'}} />
    <div className="absolute inset-x-0 top-[15%] h-[55%]">
      <HeroImage src={wide} alt={alt} sizes={sizes} fit="contain" priority={priority} fallback={placeholder} fallbackClassName="poster-placeholder" />
    </div>
    <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[32%] flex items-center justify-center bg-linear-to-t from-black via-black/60 to-transparent px-[6%]">
      <span className="line-clamp-4 text-center text-[clamp(10px,9cqi,22px)] leading-tight font-black tracking-tight text-balance wrap-anywhere text-white drop-shadow-[0_1px_3px_black]">{title || alt}</span>
    </div>
  </div> : placeholder;
  return (
    <HeroImage
      src={cover.image ?? ''}
      alt={alt}
      alternate={cover.alternate}
      priority={priority}
      background={belowHero && !priority}
      sizes={sizes}
      className={cn('bg-surface-2', cover.image?.includes('/library_') ? 'object-[center_20%]' : 'object-center', className)}
      fallbackClassName={cn(!wide && 'poster-placeholder', fallbackClassName)}
      fallback={fallback}
    />
  );
}

export default function CatalogueCardArtwork(props: CatalogueCardArtworkProps & { sizes?: string }) {
  return (
    <div data-card-art={cardPortraits(props.image, props.alternate, props.wideArt).image ? "portrait" : cardBackdrop(props.wideArt, props.image) ? "wide" : "missing"} className="catalogue-poster-frame relative overflow-hidden border-b border-border bg-surface-2">
      <OrientedCardImage {...props} sizes={props.sizes ?? '(max-width: 639px) 240px, (max-width: 1023px) 288px, 320px'} />
    </div>
  );
}

export function CatalogueCardSkeleton({ compact = false }: { compact?: boolean }) {
  return (
    <div className={cn("overflow-hidden rounded-2xl border border-border bg-surface", compact && "flex items-center")} aria-hidden="true">
      <div className={cn("shrink-0 bg-surface-2", "catalogue-poster-frame", compact ? "w-20 sm:w-28" : "border-b border-border")} />
      <div className="grid flex-1 gap-2 p-2.5 sm:p-3">
        <div className={cn("w-4/5 rounded bg-surface-2", compact ? "h-5" : "h-10")} />
        <div className="h-4 w-2/3 rounded bg-surface-2" />
        <div className="h-4 w-1/2 rounded bg-surface-2" />
        <div className="h-3 w-1/3 rounded bg-surface-2" />
      </div>
    </div>
  );
}
