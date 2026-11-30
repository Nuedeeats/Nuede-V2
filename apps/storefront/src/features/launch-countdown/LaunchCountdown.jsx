import { useId } from "react";
import { Container } from "../../components/layout/Container.jsx";
import { launchConfig } from "../../config/launch.js";
import { useLaunchCountdown } from "./useLaunchCountdown.js";
import "./launch-countdown.css";

const units = [["days", "Day"], ["hours", "Hour"], ["minutes", "Minute"], ["seconds", "Second"]];

/** Renders a reserved, non-live countdown below the hero, or a politely announced welcome once launched. */
export function LaunchCountdown() {
  const headingId = useId();
  const remaining = useLaunchCountdown();
  const complete = remaining?.isComplete;
  const summary = remaining && !complete ? `${remaining.days} ${remaining.days === 1 ? "day" : "days"} and ${remaining.hours} ${remaining.hours === 1 ? "hour" : "hours"} until launch` : "";

  return <section id="launch-countdown" className="launch-countdown" aria-labelledby={headingId}>
    <Container className="launch-countdown-layout">
      <div>
        <p className="eyebrow text-brand-700">A date for your diary</p>
        <h2 id={headingId} className="launch-countdown-heading mt-5 font-display text-display-sm text-brand-950">{complete ? "Welcome to Nuede" : "Nuede website officially launches in"}</h2>
        {/* Muted grey fails WCAG AA (4.37:1) on the brand-100 band; this keeps a secondary tone above 4.5:1. */}
        <p className="mt-4 text-sm leading-7 text-brand-950/80">{launchConfig.label}</p>
        <p className="sr-only">{summary}</p>
      </div>
      <div className="launch-countdown-display">
        <p className={complete ? "launch-welcome" : "sr-only"} aria-live="polite" aria-atomic="true">{complete ? "We're live! Welcome to Nuede." : ""}</p>
        {!complete ? <div className="launch-countdown-units" aria-hidden="true">{units.map(([key, label]) => <div key={key} className="launch-countdown-unit">
          <span className="launch-countdown-number">{remaining ? (key === "days" ? remaining[key] : String(remaining[key]).padStart(2, "0")) : "—"}</span>
          <span className="launch-countdown-label">{label}{remaining?.[key] === 1 ? "" : "s"}</span>
        </div>)}</div> : null}
      </div>
    </Container>
  </section>;
}
