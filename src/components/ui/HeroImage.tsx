"use client";

import { useState, type ReactNode } from "react";
import { Gamepad2 } from "lucide-react";
import { cn } from "@/lib/utils";
import SafeImage from "@/components/ui/SafeImage";
import { isProviderHeroArtwork } from '@/lib/utils/artwork-policy.mjs';
import { cloudinaryHeroImageLoader, igdbHeroImageLoader, isCloudinaryHeroArtwork } from '@/lib/utils/image-loader';

/**
 * Resilient hero image component.
 * Uses next/image for optimization when the domain is whitelisted.
 * Falls back to a raw <img> tag if next/image fails (e.g. unknown domain).
 * This lets admins set arbitrary header image URLs without breaking the hero.
 */
type HeroImageProps = {
  src: string;
  alt: string;
  priority?: boolean;
  eager?: boolean;
  background?: boolean;
  screenshotTab?: boolean;
  revealAfterDecode?: boolean;
  alternate?: string;
  className?: string;
  sizes?: string;
  fit?: 'cover' | 'contain';
  alternateFit?: 'cover' | 'contain';
  fallback?: ReactNode;
  fallbackClassName?: string;
};

function HeroImageContent({
  src,
  alt,
  priority = false,
  eager = false,
  background = false,
  screenshotTab,
  revealAfterDecode = false,
  alternate,
  className,
  sizes = "100vw",
  fit = 'cover',
  alternateFit,
  fallback,
  fallbackClassName,
}: HeroImageProps) {
  const [useAlternate, setUseAlternate] = useState(false);
  const [decodedSrc, setDecodedSrc] = useState<string>();
  const activeSrc = useAlternate && alternate ? alternate : src;
  const cloudinary = isCloudinaryHeroArtwork(activeSrc);
  if (!src) {
    return (
      <div
        className={cn(
          "absolute inset-0 flex items-center justify-center bg-gradient-to-br from-accent/10 via-surface-2 to-pixel-cyan/10",
          fallbackClassName
        )}
      >
        {fallback ?? <Gamepad2 className="w-8 h-8 text-accent/35" />}
      </div>
    );
  }

  return (
    <SafeImage
      src={activeSrc}
      screenshotTab={screenshotTab}
      alt={alt}
      fill
      className={cn("object-cover", revealAfterDecode && decodedSrc !== activeSrc && "opacity-0", className)}
      style={{ objectFit: useAlternate && alternateFit ? alternateFit : fit }}
      sizes={sizes}
      preload={priority && !eager && !revealAfterDecode && !useAlternate}
      loading={eager || revealAfterDecode ? "eager" : undefined}
      fetchPriority={background ? "low" : eager ? "high" : undefined}
      loader={cloudinary ? cloudinaryHeroImageLoader
        : activeSrc.startsWith('https://images.igdb.com/') && isProviderHeroArtwork(activeSrc) ? igdbHeroImageLoader : undefined}
      unoptimized={cloudinary ? false : undefined}
      onLoad={revealAfterDecode ? event => {
        const image = event.currentTarget;
        void image.decode().then(() => {
          if (image.isConnected) setDecodedSrc(activeSrc);
        }, () => {
          if (image.isConnected && image.complete && image.naturalWidth > 0) setDecodedSrc(activeSrc);
        });
      } : undefined}
      onError={alternate && !useAlternate ? () => setUseAlternate(true) : undefined}
      quality={85}
      fallback={fallback ?? <Gamepad2 className="w-8 h-8 text-accent/35" />}
      fallbackClassName={cn(
        "absolute inset-0 flex items-center justify-center bg-gradient-to-br from-accent/10 via-surface-2 to-pixel-cyan/10",
        fallbackClassName
      )}
    />
  );
}

export default function HeroImage(props: HeroImageProps) {
  return <HeroImageContent key={props.src} {...props} />;
}
