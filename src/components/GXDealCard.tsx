"use client";

import Link from "next/link";
import { motion } from "framer-motion";
import { ExternalLink } from "lucide-react";
import { OrientedCardImage } from "@/components/CatalogueCardArtwork";
import type { GXDeal } from "@/lib/types";
import { cn } from "@/lib/utils";
import { hasComparablePrice, offerDiscount } from "@/lib/utils/deal-order";

interface GXDealCardProps {
  deal: GXDeal;
  priority?: boolean;
}

export default function GXDealCard({ deal, priority = false }: GXDealCardProps) {
  const discount = offerDiscount(deal);
  const gameHref = deal.gameSlug ? `/game/${deal.gameSlug}` : null;
  // Bundle deals go directly to the store — they have no meaningful internal page
  const isBundle = deal.isPromotion || deal.dealType === 'bundle';
  const cardHref = isBundle ? (deal.buyUrl ?? gameHref) : (gameHref ?? deal.buyUrl);
  const isExternal = Boolean(cardHref && (!gameHref || isBundle));

  const currency = deal.currency;
  const format = (price: number | null | undefined) => price != null && Number.isFinite(price) && price >= 0 && hasComparablePrice(deal) && currency
    ? new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'code' }).format(price) : null;
  const priceLabel = format(deal.price);
  const originalPrice = discount > 0 ? format(deal.originalPrice) : null;

  const imageContent = (
    <div className="relative catalogue-poster-frame overflow-hidden">
      {deal.cover ? (
        <OrientedCardImage layout="portrait"
          image={deal.cover}
          alt={deal.title}
          sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 20vw"
          className="transition-transform duration-200 motion-safe:group-hover:scale-[1.03]"
          priority={priority}
          fallbackClassName="bg-surface-2"
        />
      ) : (
        <div className="w-full h-full bg-surface-2 flex items-center justify-center">
          <span className="text-tertiary text-sm">No Image</span>
        </div>
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent opacity-60 group-hover:opacity-80 transition-opacity duration-300" />

      {discount > 0 && (
        <div className="absolute top-2.5 right-2.5 rounded-xl px-2.5 py-1 bg-[#4ade80] text-black text-xs font-bold border border-white/10">
          {deal.advertisedDiscount ? 'Listed ' : ''}−{discount}%
        </div>
      )}

      {deal.badge && !deal.advertisedDiscount && !discount && deal.isPromotion && (
        <div className="absolute top-2.5 left-2.5">
          <span className="text-[10px] text-white/90 bg-accent/80 backdrop-blur-md px-2 py-0.5 rounded-lg font-bold border border-white/10 uppercase tracking-wider">
            {deal.badge}
          </span>
        </div>
      )}
    </div>
  );

  return (
    <motion.div
      whileHover={{ y: -4 }}
      whileTap={{ scale: 0.98 }}
      transition={{ duration: 0.3, ease: "easeOut" }}
      className="flex h-full flex-col group rounded-2xl border border-border bg-surface overflow-hidden card-shimmer hover:border-accent/30 hover:shadow-[0_0_30px_-8px_rgba(168,85,247,0.15)] transition-all duration-500"
    >
      {cardHref && isExternal ? (
        <a href={cardHref} aria-label={`View offer for ${deal.title} (opens in a new tab)`} target="_blank" rel="noopener noreferrer" className="block">{imageContent}</a>
      ) : cardHref ? (
        <Link href={cardHref} aria-label={`View ${deal.title}`} prefetch={false} className="block">{imageContent}</Link>
      ) : (
        imageContent
      )}

      <div className="p-3.5 flex-1 flex flex-col gap-1.5">
        {cardHref && isExternal ? (
          <a
            href={cardHref}
            target="_blank"
            rel="noopener noreferrer"
            className="py-1 -my-1 text-sm font-semibold text-foreground leading-tight [overflow-wrap:anywhere] group-hover:text-accent transition-colors"
          >
            {deal.title}
          </a>
        ) : cardHref ? (
          <Link
            href={cardHref}
            prefetch={false}
            className="py-1 -my-1 text-sm font-semibold text-foreground leading-tight [overflow-wrap:anywhere] group-hover:text-accent transition-colors"
          >
            {deal.title}
          </Link>
        ) : (
          <div className="py-1 -my-1 text-sm font-semibold text-foreground leading-tight [overflow-wrap:anywhere] group-hover:text-accent transition-colors">
            {deal.title}
          </div>
        )}

        <div className="min-h-5 text-xs font-medium text-secondary break-words">
          {deal.storeName || deal.genres[0]}
        </div>

        {/* Get Deal CTA — always links to external store */}
        <div className="text-xs text-secondary">
          {deal.isPromotion ? 'Store promotion' : priceLabel ? (
            <><span className="font-semibold text-foreground">{priceLabel}</span>{originalPrice && <del className="ml-2">{originalPrice}</del>}</>
          ) : 'Price at store'}
        </div>
        {deal.buyUrl && (
          <a
            href={deal.buyUrl}
            aria-label={[(discount > 0 ? "View Offer" : "Check Store"), deal.title, deal.storeName].filter(Boolean).join(" · ")}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className={cn(
              "mt-auto flex min-h-11 items-center justify-center gap-1.5 w-full px-1 py-2 rounded-xl text-xs font-bold transition-all duration-200",
              "bg-pixel-green/15 text-pixel-green border border-pixel-green/20",
              "hover:bg-action hover:text-action-foreground hover:border-pixel-green"
            )}
          >
            <ExternalLink aria-hidden="true" className="hidden sm:block w-3 h-3" />
            {discount > 0 ? 'View Offer' : 'Check Store'}
          </a>
        )}
      </div>
    </motion.div>
  );
}
