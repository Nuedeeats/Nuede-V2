/** Renders the standard bordered storefront content surface. */
export function Card({ as: Component = "article", className = "", children, ...props }) {
  return <Component className={`rounded-card border border-line bg-surface ${className}`} {...props}>{children}</Component>;
}

/** Renders a compact semantic status or metadata label. */
export function Badge({ tone = "neutral", children }) {
  const tones = {
    neutral: "bg-line/60 text-brand-950",
    success: "bg-brand-100 text-success",
    warning: "bg-amber-50 text-warning",
    danger: "bg-red-50 text-danger",
  };
  return <span className={`label-caps inline-flex min-h-6 items-center px-2.5 text-[0.625rem] font-medium ${tones[tone]}`}>{children}</span>;
}

/** Renders a consistent heading block for page sections. */
export function SectionHeading({ eyebrow, title, description, align = "left" }) {
  return (
    <div className={`${align === "center" ? "mx-auto text-center" : ""} max-w-3xl`}>
      {eyebrow ? <p className="eyebrow text-brand-700">{eyebrow}</p> : null}
      <h2 className={`mt-6 font-display text-display-md text-brand-950 ${align === "center" ? "mx-auto" : ""}`}>{title}</h2>
      {description ? <p className={`mt-6 max-w-xl text-[0.9375rem] leading-editorial text-muted ${align === "center" ? "mx-auto" : ""}`}>{description}</p> : null}
    </div>
  );
}

/** Renders a page-level title block with optional actions. */
export function PageHeader({ eyebrow, title, description, actions }) {
  return (
    <header className="grid justify-items-center gap-10 pb-[clamp(3rem,6vw,5.5rem)] pt-[clamp(2rem,6vw,5rem)] text-center">
      <div className="max-w-4xl">
        {eyebrow ? <p className="eyebrow text-brand-700">{eyebrow}</p> : null}
        <h1 className="mx-auto mt-8 max-w-[16ch] font-display text-display-lg tracking-display text-brand-950">{title}</h1>
        {description ? <p className="mx-auto mt-8 max-w-xl text-[0.9375rem] leading-editorial text-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap justify-center gap-3">{actions}</div> : null}
    </header>
  );
}
