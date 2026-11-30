import { Star } from "lucide-react";
import { Button } from "../../../components/ui/Button.jsx";
import { EmptyState, ErrorState, LoadingState } from "../../../components/ui/FeedbackStates.jsx";
import { useTestimonials } from "../hooks/useContent.js";
import { ScrollCarousel } from "./ScrollCarousel.jsx";

/** Loads and renders published customer testimonials with explicit feedback states. */
export function Testimonials() {
  const query = useTestimonials();
  if (query.isPending) return <LoadingState title="Loading testimonials" message="Getting the latest published customer stories." />;
  if (query.isError) return <ErrorState title="Testimonials are unavailable" message="Please try again in a moment." action={<Button onClick={() => query.refetch()}>Try again</Button>} />;
  if (!query.data.length) return <EmptyState title="Customer stories are on their way" message="Have something to share? Send us your feedback below." />;
  return <ScrollCarousel label="testimonials">{query.data.map((item) => <figure key={item.id} className="m-0 flex w-[85%] shrink-0 snap-start flex-col border-t border-line pt-8 sm:w-[calc((100%-2rem)/2)] lg:w-[calc((100%-6rem)/3)]">
    <div className="flex items-center gap-2 text-brand-700"><Star className="size-4" strokeWidth={1.5} aria-hidden="true" /><span className="label-caps text-micro font-medium">{item.rating} out of 5</span></div>
    <blockquote className="mt-6 flex-1 whitespace-pre-wrap break-words font-display text-[clamp(1.25rem,1.8vw,1.5rem)] leading-normal text-brand-950">{item.message}</blockquote><figcaption className="label-caps mt-8 break-words text-micro text-muted">{item.customer_name}</figcaption>
  </figure>)}</ScrollCarousel>;
}
