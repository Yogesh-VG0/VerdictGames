"use client";

import { useState, type CSSProperties, type ReactNode, type SyntheticEvent } from "react";
import Image, { type ImageProps } from "next/image";
import { cn } from "@/lib/utils";
import { providerImageLoader, supportsProviderImageLoader } from '@/lib/utils/image-loader';

type SafeImageProps = ImageProps & {
  fallback?: ReactNode;
  notifyAfterOriginal?: boolean;
  fallbackClassName?: string;
};

function resolveNativeSrc(src: ImageProps["src"]): string {
  if (typeof src === "string") {
    return src;
  }

  if ("src" in src) {
    return src.src;
  }

  return src.default.src;
}

function SafeImageContent({
  src,
  alt,
  className,
  fallback,
  fallbackClassName,
  nativeSrc,
  notifyAfterOriginal,
  fill,
  width,
  height,
  loading,
  fetchPriority,
  priority,
  preload,
  style,
  onLoad,
  onError,
  unoptimized,
  loader,
  ...rest
}: SafeImageProps & { nativeSrc: string }) {
  const [useNativeFallback, setUseNativeFallback] = useState(false);
  const [nativeFailed, setNativeFailed] = useState(false);
  const providerSupported = supportsProviderImageLoader(nativeSrc);
  const resolvedUnoptimized = unoptimized ?? (/^https?:\/\//i.test(nativeSrc) && !providerSupported);

  if (!nativeSrc || nativeFailed) {
    if (!fallback) {
      return null;
    }

    return (
      <div className={cn(fill ? "absolute inset-0" : undefined, fallbackClassName)}>
        {fallback}
      </div>
    );
  }

  if (useNativeFallback) {
    return (
      /* eslint-disable-next-line @next/next/no-img-element */
      <img
        src={nativeSrc}
        alt={alt}
        width={typeof width === "number" ? width : undefined}
        height={typeof height === "number" ? height : undefined}
        className={cn(fill ? "absolute inset-0 w-full h-full" : undefined, className)}
        loading={priority || preload ? "eager" : loading ?? "lazy"}
        fetchPriority={fetchPriority ?? (priority || preload ? "high" : "auto")}
        decoding="async"
        style={style as CSSProperties | undefined}
        onLoad={(event) => onLoad?.(event)}
        onError={(event) => {
          onError?.(event as unknown as SyntheticEvent<HTMLImageElement, Event>);
          setNativeFailed(true);
        }}
      />
    );
  }

  return (
    <Image
      src={src}
      alt={alt}
      className={className}
      fill={fill}
      width={width}
      height={height}
      loading={loading}
      priority={priority}
      preload={preload}
      fetchPriority={fetchPriority ?? (priority ? "high" : undefined)}
      loader={loader ?? (providerSupported ? providerImageLoader : undefined)}
      unoptimized={resolvedUnoptimized}
      style={style}
      onLoad={onLoad}
      onError={(event) => {
        // A direct image can already be the original. Do not request the same
        // unavailable asset twice before showing saved art or the title.
        const original = resolvedUnoptimized || event.currentTarget.currentSrc === nativeSrc;
        if (original || !notifyAfterOriginal) onError?.(event);
        if (original) setNativeFailed(true);
        else setUseNativeFallback(true);
      }}
      {...rest}
    />
  );
}

export default function SafeImage(props: SafeImageProps) {
  const nativeSrc = resolveNativeSrc(props.src);

  return <SafeImageContent key={nativeSrc} nativeSrc={nativeSrc} {...props} />;
}
