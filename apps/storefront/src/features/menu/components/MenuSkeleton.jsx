/** Renders the accessible loading skeleton used while menu products resolve. */
export function MenuSkeleton() {
  return (
    <div className="mt-10" role="status" aria-label="Loading the menu">
      <span className="sr-only">Loading the menu.</span>
      <div className="grid gap-x-10 gap-y-16 sm:grid-cols-2 lg:grid-cols-3 xl:gap-x-12">
        {Array.from({ length: 6 }, (_, index) => (
          <div key={index} aria-hidden="true">
            <div className="aspect-[4/5] animate-pulse bg-brand-100" />
            <div className="space-y-3 pt-7"><div className="h-3 w-24 animate-pulse bg-line" /><div className="h-6 w-3/4 animate-pulse bg-line" /><div className="h-4 w-full animate-pulse bg-line" /><div className="h-4 w-5/6 animate-pulse bg-line" /><div className="mt-6 h-12 animate-pulse bg-line" /></div>
          </div>
        ))}
      </div>
    </div>
  );
}
