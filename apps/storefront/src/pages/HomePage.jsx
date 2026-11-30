import { ArrowRight, CalendarDays, SlidersHorizontal, Utensils } from "lucide-react";
import { storefrontPaths } from "../app/routePaths.js";
import { Container } from "../components/layout/Container.jsx";
import { Button } from "../components/ui/Button.jsx";
import { SectionHeading } from "../components/ui/Surface.jsx";
import { FeaturedMeals } from "../features/content/components/FeaturedMeals.jsx";
import { FeedbackForm } from "../features/content/components/FeedbackForm.jsx";
import { Hero } from "../features/content/components/Hero.jsx";
import { Testimonials } from "../features/content/components/Testimonials.jsx";
import { faqs, nutritionDisclaimer } from "../features/content/config/storefrontContent.js";
import { useBestSellers } from "../features/content/hooks/useBestSellers.js";
import { useMenu } from "../features/menu/hooks/useMenu.js";
import { LaunchCountdown } from "../features/launch-countdown/LaunchCountdown.jsx";

const mealSectionCopy = Object.freeze({
  bestSellers: { eyebrow: "Best sellers", title: "Our customers' favourites.", description: "The meals our customers keep coming back for, with current prices, availability and nutrition." },
  fallback: { eyebrow: "From the kitchen", title: "Meals worth looking forward to.", description: "Discover our meals, with current prices, availability and nutrition." },
});

/** Renders the storefront landing page from live menu and editorial sections. */
export function HomePage() {
  const menu = useMenu();
  const bestSellers = useBestSellers(menu);
  const mealSection = bestSellers.isBestSellers ? mealSectionCopy.bestSellers : mealSectionCopy.fallback;
  return <>
    <Hero products={menu.data} />
    <LaunchCountdown />
    <section className="py-[clamp(4.5rem,9vw,8.75rem)]"><Container><div className="mx-auto grid max-w-5xl gap-14 text-center sm:grid-cols-3 sm:gap-10">{[
      { icon: Utensils, title: "Prepared meals", text: "Explore our current kitchen menu" },
      { icon: SlidersHorizontal, title: "Make it yours", text: "Choose available options and add-ons" },
      { icon: CalendarDays, title: "Goal-based meal plans", text: "Five plans, matched to your goal" },
    ].map(({ icon: Icon, title, text }) => <div key={title} className="flex flex-col items-center"><Icon className="size-6 shrink-0 text-brand-700" strokeWidth={1.3} aria-hidden="true" /><div><p className="label-caps mt-6 text-[0.8125rem] font-medium text-brand-950">{title}</p><p className="mx-auto mt-3 max-w-[16rem] text-sm leading-7 text-muted">{text}</p></div></div>)}</div></Container></section>
    <section className="pb-section pt-[clamp(2rem,4vw,3rem)]"><Container><div className="flex flex-wrap items-end justify-between gap-8"><SectionHeading eyebrow={mealSection.eyebrow} title={mealSection.title} description={mealSection.description} /><Button to={storefrontPaths.menu} variant="link">View the full menu <ArrowRight className="size-4" strokeWidth={1.5} aria-hidden="true" /></Button></div><div className="mt-14"><FeaturedMeals query={menu} products={bestSellers.products} loading={bestSellers.loading} label={bestSellers.isBestSellers ? "best sellers" : "featured meals"} /></div></Container></section>
    <section id="about" className="scroll-mt-24 border-t border-line py-section text-center"><Container><div className="mx-auto max-w-4xl"><p className="eyebrow text-brand-700">About Nuede</p><h2 className="mx-auto mt-8 max-w-[18ch] font-display text-display-md text-brand-950">Food for the way you live.</h2></div><div className="mx-auto mt-10 max-w-4xl space-y-8"><p className="font-display text-display-sm text-brand-950">Nuede brings prepared meals and practical nutrition together in Abuja. We believe choosing food should be a pleasure, with enough information to find what works for your appetite and your day.</p><p className="mx-auto max-w-xl text-[0.9375rem] leading-editorial text-muted">Explore our meals, compare the available nutrition and customize eligible options. Order for today, or choose a goal-based meal plan, and review delivery options at checkout.</p><Button to={storefrontPaths.about} variant="link" className="mt-6">About Nuede</Button></div></Container></section>
    <section className="bg-surface py-section"><Container><SectionHeading align="center" eyebrow="Customer stories" title="From the people at our table." description="Published feedback, shared with care." /><div className="mt-16"><Testimonials /></div></Container></section>
    <section id="faq" className="scroll-mt-24 py-section"><Container className="grid gap-14 lg:grid-cols-[0.75fr_1.25fr] lg:gap-20"><div><SectionHeading eyebrow="Good to know" title="Before you order." description="A few answers to help you choose, plan and check out." /><Button to={storefrontPaths.faq} variant="link" className="mt-10">View all FAQs</Button></div><div className="divide-y divide-line border-y border-line">{faqs.slice(0, 4).map((item) => <details key={item.question} className="group"><summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-6 py-7 text-[1.0625rem] text-brand-950 transition-colors hover:text-brand-700 [&::-webkit-details-marker]:hidden">{item.question}<span className="shrink-0 font-display text-2xl leading-none transition-transform duration-200 group-open:rotate-45" aria-hidden="true">+</span></summary><p className="mb-8 max-w-2xl text-[0.9375rem] leading-editorial text-muted">{item.answer}</p></details>)}</div></Container></section>
    <section id="nutrition-note" className="scroll-mt-24 border-y border-line bg-surface py-[clamp(3.5rem,6vw,5rem)]"><Container className="grid gap-6 lg:grid-cols-[0.75fr_1.25fr] lg:gap-20"><h2 className="font-display text-display-sm text-brand-950">A note on nutrition</h2><p className="max-w-3xl text-[0.9375rem] leading-editorial text-muted">{nutritionDisclaimer}</p></Container></section>
    <Container className="py-section"><div className="mx-auto max-w-3xl"><FeedbackForm /></div></Container>
  </>;
}
