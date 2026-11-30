import nuedeLogo from "@nuede/config/nuede-logo.svg";
import { Menu, ShoppingBasket } from "lucide-react";
import { useState } from "react";
import { Link, NavLink } from "react-router-dom";

import { storefrontNavigation, storefrontPaths } from "../../app/routePaths.js";
import { CartDialog } from "../../features/cart/components/CartDialog.jsx";
import { useCart } from "../../features/cart/context/cartContext.js";
import { Dialog } from "../ui/Dialog.jsx";
import { IconButton } from "../ui/Button.jsx";
import { Container } from "./Container.jsx";

/** Renders the linked Nuede wordmark; multiply blends the artwork's white JPEG background into the canvas header. */
function Brand() {
  return (
    <Link className="inline-flex min-h-11 items-center gap-2 text-brand-950 [&_img]:mix-blend-multiply" to={storefrontPaths.home} aria-label="Nuede home">
      <img src={nuedeLogo} alt="Nuede" width="374" height="112" className="h-auto w-32 shrink-0" />
    </Link>
  );
}

/** Renders a route-aware link and closes mobile navigation after selection. */
function NavigationLink({ item, onNavigate, mobile = false }) {
  return (
    <NavLink
      to={item.path}
      end={item.end}
      onClick={onNavigate}
      className={({ isActive }) => `${mobile ? "flex min-h-14 items-center border-b border-line font-display text-2xl" : "label-caps relative inline-flex min-h-11 items-center text-xs after:absolute after:inset-x-0 after:bottom-2 after:h-px after:origin-center after:bg-brand-950 after:transition-transform after:duration-200 after:ease-out"} transition-colors ${isActive ? `text-brand-950 ${mobile ? "" : "font-medium after:scale-x-100"}` : `${mobile ? "text-brand-950 hover:text-brand-700" : "text-muted hover:text-brand-700 after:scale-x-0"}`}`}
    >
      {item.label}
    </NavLink>
  );
}

/** Renders responsive storefront navigation, saved count, and cart controls. */
export function StorefrontHeader() {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const { itemCount } = useCart();

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-canvas">
      <Container className="grid min-h-20 grid-cols-[1fr_auto_1fr] items-center gap-4 xl:min-h-24">
        {/* Left column: inline navigation on wide screens, the menu button below that. */}
        <div className="flex items-center">
          <IconButton className="xl:hidden" label="Open navigation menu" aria-expanded={mobileOpen} onClick={() => setMobileOpen(true)}>
            <Menu className="size-5" aria-hidden="true" />
          </IconButton>
          <nav className="hidden items-center gap-7 xl:flex 2xl:gap-9" aria-label="Primary navigation">
            {storefrontNavigation.map((item) => <NavigationLink key={item.path} item={item} />)}
            <NavLink className="label-caps inline-flex min-h-11 items-center text-xs text-muted transition-colors hover:text-brand-700" to={storefrontPaths.about}>About</NavLink>
            <NavLink className="label-caps inline-flex min-h-11 items-center text-xs text-muted transition-colors hover:text-brand-700" to={storefrontPaths.faq}>FAQ</NavLink>
          </nav>
        </div>
        <Brand />
        <div className="flex items-center justify-end">
          <button className="group label-caps inline-flex min-h-12 items-center gap-3 rounded-control border border-brand-950 px-3 text-xs font-medium text-brand-950 transition-colors hover:bg-brand-950 hover:text-white sm:px-5" type="button" onClick={() => setCartOpen(true)} aria-label={`Open basket, ${itemCount} ${itemCount === 1 ? "item" : "items"}`} aria-haspopup="dialog" aria-expanded={cartOpen}>
            <ShoppingBasket className="size-5 sm:hidden" strokeWidth={1.5} aria-hidden="true" />
            <span className="hidden sm:inline">Basket</span>
            <span className="grid min-w-6 place-items-center bg-brand-950 px-1.5 text-micro font-semibold leading-6 tracking-normal text-brand-pale-yellow transition-colors group-hover:bg-brand-pale-yellow group-hover:text-brand-950" aria-hidden="true">{itemCount}</span>
          </button>
        </div>
      </Container>
      <Dialog open={mobileOpen} onClose={() => setMobileOpen(false)} title="Explore Nuede" description="Choose where you'd like to go">
        <nav className="grid border-t border-line" aria-label="Mobile navigation">
          {storefrontNavigation.map((item) => <NavigationLink key={item.path} item={item} mobile onNavigate={() => setMobileOpen(false)} />)}
          <Link className="flex min-h-14 items-center border-b border-line font-display text-2xl text-brand-950 transition-colors hover:text-brand-700" to={storefrontPaths.about} onClick={() => setMobileOpen(false)}>About</Link>
          <Link className="flex min-h-14 items-center border-b border-line font-display text-2xl text-brand-950 transition-colors hover:text-brand-700" to={storefrontPaths.faq} onClick={() => setMobileOpen(false)}>FAQ</Link>
          <Link className="flex min-h-14 items-center font-display text-2xl text-brand-950 transition-colors hover:text-brand-700" to={storefrontPaths.contact} onClick={() => setMobileOpen(false)}>Contact</Link>
        </nav>
      </Dialog>
      <CartDialog open={cartOpen} onClose={() => setCartOpen(false)} />
    </header>
  );
}
