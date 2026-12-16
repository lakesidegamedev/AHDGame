import { Skeleton } from "@/components/ui/Skeleton";

export default function RootLoading() {
  return (
    <div className="mx-auto max-w-7xl px-4 py-8">
      <p role="status" className="sr-only">
        Loading page…
      </p>
      <div className="grid gap-8">
        <div className="grid gap-6 lg:grid-cols-5">
          <div className="space-y-4 lg:col-span-3">
            <Skeleton className="h-10 w-3/4" />
            <Skeleton className="h-10 w-1/2" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <div className="flex gap-3 pt-2">
              <Skeleton className="h-10 w-32" />
              <Skeleton className="h-10 w-32" />
            </div>
          </div>
          <div className="lg:col-span-2">
            <Skeleton className="aspect-square w-full rounded-2xl" />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 border-y border-card-border py-4 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="space-y-2 px-4">
              <Skeleton className="h-3 w-20 max-w-full" />
              <Skeleton className="h-6 w-32 max-w-full" />
              <Skeleton className="h-3 w-24 max-w-full" />
            </div>
          ))}
        </div>

        <div className="space-y-6">
          <Skeleton className="h-8 w-48" />
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <div key={i} className="space-y-3 rounded-xl border border-card-border p-4">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-5 w-full" />
                <Skeleton className="h-4 w-5/6" />
                <Skeleton className="h-4 w-4/6" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
