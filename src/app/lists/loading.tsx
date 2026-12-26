import { Skeleton } from "@/components/ui/Skeleton";

export default function ListsLoading() {
  return (
    <div role="status" className="max-w-[1400px] mx-auto px-4 py-6 space-y-6">
      <span className="sr-only">Loading game lists</span>
      <div className="space-y-2">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="mt-6 h-11 w-72 max-w-full" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="rounded-2xl border border-border overflow-hidden">
            <Skeleton className="aspect-[3/1] w-full" />
            <div className="p-4 space-y-2">
              <Skeleton className="h-5 w-3/4" />
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
