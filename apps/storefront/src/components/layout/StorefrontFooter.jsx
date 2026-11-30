import nuedeLogo from "@nuede/config/nuede-logo.svg";
import { Mail } from "lucide-react";
import { Link } from "react-router-dom";
import { storefrontPaths } from "../../app/routePaths.js";
import { getContactContent } from "../../features/content/config/storefrontContent.js";
import { InstagramIcon, WhatsAppIcon } from "../ui/ContactBrandIcons.jsx";
import { Container } from "./Container.jsx";

const contact = getContactContent(import.meta.env);
const contactIcons = { whatsapp: WhatsAppIcon, email: Mail, instagram: InstagramIcon };
const iconLinks = contact.links.filter((link) => contactIcons[link.kind]);
const footerLink = "text-sm text-white/70 transition-colors hover:text-brand-pale-yellow";

/** Renders service information and contact icons; missing/invalid destinations and empty rows are omitted. */
export function StorefrontFooter() {
  return <footer id="contact" className="on-dark scroll-mt-24 bg-brand-950 pt-[clamp(4.5rem,9vw,8rem)] pb-12 text-white">
    <Container className="grid gap-14 md:grid-cols-[1.4fr_1fr_1fr]">
      {/* The supplied logo artwork sits on a white plate so it reads on the dark footer. */}
      <div className="max-w-sm"><Link to="/" aria-label="Nuede home" className="inline-flex items-center gap-2 bg-surface px-4 py-3 text-brand-950"><img src={nuedeLogo} alt="Nuede" width="374" height="112" className="h-auto w-32 shrink-0" /></Link><p className="mt-8 text-sm leading-7 text-white/70">Prepared meals, clear nutrition and thoughtful choices for your everyday.</p><p className="mt-3 text-sm leading-7 text-white/70">{contact.serviceArea}</p></div>
      <nav aria-label="Footer navigation"><h2 className="eyebrow text-brand-pale-yellow">Explore</h2><div className="mt-6 grid gap-3.5"><Link className={footerLink} to={storefrontPaths.menu}>Menu</Link><Link className={footerLink} to={storefrontPaths.mealPlans}>Meal Plans</Link><Link className={footerLink} to={storefrontPaths.highProtein}>High-Protein Meals</Link><Link className={footerLink} to={storefrontPaths.deliveryAbuja}>Abuja Delivery</Link><Link className={footerLink} to={storefrontPaths.about}>About Nuede</Link><Link className={footerLink} to={storefrontPaths.faq}>FAQ</Link></div></nav>
      <div>
        <h2 className="eyebrow text-brand-pale-yellow">Get in touch</h2>
        {iconLinks.length ? <ul aria-label="Contact links" className="mt-6 flex gap-3">
          {iconLinks.map((link) => {
            const Icon = contactIcons[link.kind];
            return <li key={link.kind}><a
              className="inline-flex size-11 items-center justify-center border border-white/40 text-white transition-colors hover:border-brand-pale-yellow hover:bg-brand-pale-yellow hover:text-brand-950 focus-visible:border-brand-pale-yellow focus-visible:bg-transparent focus-visible:text-brand-pale-yellow focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-brand-pale-yellow"
              href={link.href}
              aria-label={link.ariaLabel}
              title={link.ariaLabel}
              target={link.external ? "_blank" : undefined}
              rel={link.external ? "noopener noreferrer" : undefined}
            ><Icon className="size-5" aria-hidden="true" /></a></li>;
          })}
        </ul> : null}
        {contact.hours ? <p className="mt-6 text-sm leading-7 text-white/70">Business hours: {contact.hours}</p> : null}
      </div>
    </Container><Container className="mt-16"><p className="border-t border-white/15 pt-8 text-xs text-white/70">© {new Date().getFullYear()} Nuede · Abuja</p></Container>
  </footer>;
}
