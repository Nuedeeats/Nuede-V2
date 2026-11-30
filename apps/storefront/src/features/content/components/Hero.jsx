import { ArrowLeft, ArrowRight, Pause, Play, Sprout } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { storefrontPaths } from "../../../app/routePaths.js";
import { Container } from "../../../components/layout/Container.jsx";
import { Button, IconButton } from "../../../components/ui/Button.jsx";
import { ProductImage } from "../../menu/components/ProductImage.jsx";

const slides = [
  { id: "menu", title: "Good food. Clear choices. Delivered.", text: "Prepared meals for everyday appetites. Explore the menu, choose your meal and make it yours with available options.", cta: "View menu", to: storefrontPaths.menu, secondary: { label: "Meal plans", to: storefrontPaths.mealPlans } },
  { id: "meal-plans", title: "Find the plan for your goal", text: "Answer two quick questions about your goal and any allergies, and we'll recommend one of five fixed Nuede meal plans.", cta: "Find my plan", to: storefrontPaths.mealPlans, secondary: { label: "View menu", to: storefrontPaths.menu } },
];

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";

/** Returns whether the visitor currently prefers reduced motion. */
function prefersReducedMotion() {
  return window.matchMedia(reducedMotionQuery).matches;
}

/** Subscribes to reduced-motion preference changes and returns the unsubscribe function. */
function subscribeToReducedMotion(onChange) {
  const preference = window.matchMedia(reducedMotionQuery);
  preference.addEventListener("change", onChange);
  return () => preference.removeEventListener("change", onChange);
}

/** Renders the home-page value proposition with a live catalog preview. */
export function Hero({ products = [] }) {
  const [active, setActive] = useState(0);
  const [paused, setPaused] = useState(false);
  const [hovered, setHovered] = useState(false);
  // Reads the current preference, not only later changes. The server snapshot
  // (motion allowed) matches prerendered HTML, so hydration stays consistent and
  // React then re-renders with the visitor's real preference.
  const reducedMotion = useSyncExternalStore(subscribeToReducedMotion, prefersReducedMotion, () => false);
  useEffect(() => {
    if (paused || hovered || reducedMotion) return;
    const timer = window.setInterval(() => { if (!document.hidden) setActive((value) => (value + 1) % slides.length); }, 7000);
    return () => window.clearInterval(timer);
  }, [paused, hovered, reducedMotion]);
  const slide = slides[active];
  const photo = products.filter((product) => product.imageUrl)[active] || products.find((product) => product.imageUrl);
  const choose = (index) => { setActive((index + slides.length) % slides.length); setPaused(true); };
  return <section className="overflow-hidden py-[clamp(3rem,7vw,7rem)]" role="region" aria-roledescription="carousel" aria-label="Nuede highlights" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} onFocusCapture={(event) => { if (!event.target.closest("[data-rotation-control]")) setPaused(true); }}>
    {/* Stacked and centred on small screens; text beside a portrait photo frame from 1024px. */}
    <Container className="grid items-center gap-12 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)] lg:gap-16 xl:gap-24">
      <div className="text-center lg:text-left">
        <p className="eyebrow text-brand-700">Prepared in Abuja</p>
        <h1 className="mx-auto mt-8 max-w-[15ch] font-display text-display-lg tracking-display text-brand-950 lg:mx-0 lg:text-[clamp(2.75rem,4.8vw,4.75rem)]">Prepared meals in Abuja, made for real life.</h1>
        <div className="mx-auto min-h-[19rem] max-w-2xl sm:min-h-[15rem] lg:mx-0 lg:max-w-xl" aria-live={paused ? "polite" : "off"} aria-atomic="true"><h2 key={active} className="hero-enter mt-10 font-display text-2xl leading-snug text-brand-950 sm:text-3xl">{slide.title}</h2><p className="mx-auto mt-5 max-w-xl text-base font-light leading-editorial text-muted lg:mx-0">{slide.text}</p><div className="mt-10 flex flex-wrap justify-center gap-4 lg:justify-start"><Button to={slide.to} size="large">{slide.cta}<ArrowRight className="size-4" strokeWidth={1.5} aria-hidden="true" /></Button><Button to={slide.secondary.to} variant="secondary" size="large">{slide.secondary.label}</Button></div></div>
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3 lg:justify-start"><IconButton label="Previous highlight" onClick={() => choose(active - 1)}><ArrowLeft className="size-4" strokeWidth={1.5} /></IconButton><IconButton label="Next highlight" onClick={() => choose(active + 1)}><ArrowRight className="size-4" strokeWidth={1.5} /></IconButton>{slides.map((item, index) => <button key={item.id} type="button" aria-label={`Show highlight ${index + 1}: ${item.cta}`} aria-current={active === index ? "true" : undefined} onClick={() => choose(index)} className="grid size-11 place-items-center"><span aria-hidden="true" className={`h-0.5 transition-all ${active === index ? "w-8 bg-brand-950" : "w-4 bg-muted"}`} /></button>)}{!reducedMotion ? <IconButton data-rotation-control label={paused ? "Start automatic highlights" : "Pause automatic highlights"} onClick={() => setPaused((value) => !value)}>{paused ? <Play className="size-4" strokeWidth={1.5} /> : <Pause className="size-4" strokeWidth={1.5} />}</IconButton> : null}</div>
      </div>
      <div className="relative mx-auto flex aspect-[4/5] w-full max-w-md items-center justify-center overflow-hidden lg:max-w-none">
        {photo ? <ProductImage key={photo.imageUrl} src={photo.imageUrl} alt={photo.name} eager className="absolute inset-0 h-full w-full bg-canvas! [&_img]:object-contain" /> : <div className="flex size-full flex-col items-center justify-center bg-brand-900 p-10 text-center text-white"><Sprout className="mx-auto size-16 text-brand-pale-yellow" strokeWidth={1.25} aria-hidden="true" /><p className="mt-8 font-display text-display-md">Made for your everyday.</p><p className="label-caps mt-6 text-micro text-white/70">Prepared meals. Thoughtful choices.</p></div>}
      </div>
    </Container>
  </section>;
}
