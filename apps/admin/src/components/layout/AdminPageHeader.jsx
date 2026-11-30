/** Renders a consistent admin page title, description, and action area. */
export function AdminPageHeader({ eyebrow, title, description, actions }) {
  return <header className="flex flex-col gap-6 border-b border-line pb-8 sm:flex-row sm:items-end sm:justify-between"><div><p className="eyebrow text-brand-700">{eyebrow}</p><h1 className="mt-4 font-display text-[clamp(2rem,3.6vw,3rem)] leading-[1.08] text-brand-950">{title}</h1>{description ? <p className="mt-4 max-w-2xl text-sm leading-7 text-muted">{description}</p> : null}</div>{actions ? <div className="flex flex-wrap gap-3">{actions}</div> : null}</header>;
}
