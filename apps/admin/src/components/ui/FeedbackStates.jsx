import { AlertTriangle, Inbox, LoaderCircle } from "lucide-react";

/** Provides the shared visual structure for admin loading, error, and empty states. */
function State({ icon, label, title, message, action }) {
  return <section className="rounded-card border border-line bg-surface px-6 py-12 text-center" aria-labelledby={`${label}-state-heading`}><div className="mx-auto grid size-11 place-items-center bg-brand-100 text-brand-700" aria-hidden="true">{icon}</div><p className="eyebrow mt-6 text-brand-700">{label}</p><h2 id={`${label}-state-heading`} className="mt-3 font-display text-2xl text-brand-950">{title}</h2><p className="mx-auto mt-3 max-w-md text-sm leading-7 text-muted">{message}</p>{action ? <div className="mt-6">{action}</div> : null}</section>;
}

/** Renders the standard admin loading state. */
export function LoadingState({ title = "Loading view", message = "Preparing operational content." }) { return <State icon={<LoaderCircle className="size-5 animate-spin" />} label="loading" title={title} message={message} />; }
/** Renders a recoverable admin error state with an optional action. */
export function ErrorState({ title = "Unable to load this panel", message = "This is the reusable error and recovery pattern.", action }) { return <State icon={<AlertTriangle className="size-5" />} label="error" title={title} message={message} action={action} />; }
/** Renders an empty admin result with an optional next action. */
export function EmptyState({ title, message, action }) { return <State icon={<Inbox className="size-5" />} label="empty" title={title} message={message} action={action} />; }
