/** Renders the shared bordered admin content surface using any semantic element. */
export function Panel({ as: Component = "section", className = "", children, ...props }) { return <Component className={`rounded-card border border-line bg-surface ${className}`} {...props}>{children}</Component>; }

/** Renders one dashboard metric with supporting detail and optional trend. */
export function MetricCard({ label, value, detail, trend }) { return <Panel className="p-6"><p className="label-caps text-micro font-medium text-muted">{label}</p><p className="mt-4 font-display text-[2.25rem] leading-none text-brand-950">{value}</p><div className="mt-4 flex items-center justify-between gap-3 text-xs"><span className="text-muted">{detail}</span>{trend ? <span className="font-semibold text-success">{trend}</span> : null}</div></Panel>; }

/** Renders a compact semantic status label using the requested visual tone. */
export function StatusBadge({ tone = "neutral", children }) { const tones = { neutral: "bg-line/60 text-brand-950", success: "bg-brand-100 text-success", warning: "bg-amber-50 text-warning", danger: "bg-red-50 text-danger" }; return <span className={`label-caps inline-flex min-h-6 items-center px-2.5 text-[0.625rem] font-medium ${tones[tone]}`}>{children}</span>; }

/** Groups admin list filters in the shared responsive toolbar surface. */
export function FilterBar({ children }) { return <div className="flex flex-col gap-3 rounded-card border border-line bg-surface p-4 sm:flex-row sm:flex-wrap sm:items-end">{children}</div>; }
