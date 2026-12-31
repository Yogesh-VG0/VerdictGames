import HeroImage from '@/components/ui/HeroImage';
import { cn } from '@/lib/utils';
import { cardPortraits } from '@/lib/utils/artwork';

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
  const cover = cardPortraits(image, alternate);
  const wide = wideArt && wideArt !== cover.image && /^https:\/\/(?:proxy\.gxcorner\.games\/resizer\/assets\/|media\.rawg\.io\/media\/(?:games|screenshots)\/|images\.ctfassets\.net\/er9ta1axz3q5\/|images\.igdb\.com\/igdb\/image\/upload\/|[a-z.]+\.steamstatic\.com\/)/.test(wideArt);
  const placeholder = <span aria-hidden="true">{title || alt}</span>;
  const fallback = wide && wideArt ? <div data-wide-art="" className="absolute inset-0 overflow-hidden">
    <HeroImage src={wideArt} alt="" sizes="160px" className="scale-125 opacity-60 blur-xl" />
    <HeroImage src={wideArt} alt="" sizes={sizes} fit="contain" fallback={placeholder} fallbackClassName="poster-placeholder" />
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
    <div data-card-art={props.image ? "portrait" : props.wideArt ? "wide" : "missing"} className="catalogue-poster-frame relative overflow-hidden border-b border-border bg-surface-2">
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
