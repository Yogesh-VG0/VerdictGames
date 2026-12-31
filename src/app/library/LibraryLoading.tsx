import { CatalogueCardSkeleton } from "@/components/CatalogueCardArtwork";

export default function LibraryLoading() {
  return (
    <div role="status" className="mx-auto max-w-[1400px] px-4 py-5">
      <span className="sr-only">Loading your library…</span>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
        {Array.from({ length: 5 }, (_, i) => <CatalogueCardSkeleton key={i} />)}
      </div>
    </div>
  );
}
