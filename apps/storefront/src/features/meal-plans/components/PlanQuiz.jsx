import { GOALS } from "@nuede/validation/meal-plans";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "../../../components/ui/Button.jsx";
import { allergyDraftFromAnswers, answersFromAllergyDraft } from "../utils/allergyDraft.js";
import { AllergyFields } from "./AllergyFields.jsx";

/**
 * Renders the two-question plan quiz. Step 1 asks for one goal; step 2 asks
 * about allergies. Answers start from `initialAnswers` (the saved selection),
 * and "See my recommendation" reports `{ goal, allergies, otherAllergies }`
 * through `onComplete`. Focus moves to each step's heading when the step
 * changes. "Skip and see all plans" calls `onSkip`, which reveals the plan
 * list (hidden until the quiz is answered or skipped) and moves to it.
 */
export function PlanQuiz({ initialAnswers, answered = false, onComplete, onSkip }) {
  const [step, setStep] = useState(1);
  const [goal, setGoal] = useState(initialAnswers.goal ?? null);
  const [allergyDraft, setAllergyDraft] = useState(() => allergyDraftFromAnswers(initialAnswers, answered));
  const [goalError, setGoalError] = useState("");
  const headingRef = useRef(null);
  const stepChangedByUser = useRef(false);

  useEffect(() => {
    // Only move focus after the customer changes step, never on first render.
    if (stepChangedByUser.current) headingRef.current?.focus();
  }, [step]);

  /** Moves between steps and remembers that focus should follow. */
  function goTo(nextStep) {
    stepChangedByUser.current = true;
    setStep(nextStep);
  }

  /** Advances to step 2, or completes the quiz on step 2. */
  function submit(event) {
    event.preventDefault();
    if (step === 1) {
      if (!goal) { setGoalError("Choose the goal that matters most to you."); return; }
      goTo(2);
      return;
    }
    onComplete({ goal, ...answersFromAllergyDraft(allergyDraft) });
  }

  return (
    <form className="rounded-card border border-line bg-surface p-6 sm:p-12" noValidate onSubmit={submit} aria-labelledby="meal-plan-quiz-step-title">
      <p className="eyebrow text-brand-700">Step {step} of 2</p>
      {step === 1 ? (
        <>
          <h2 id="meal-plan-quiz-step-title" ref={headingRef} tabIndex="-1" className="mt-5 font-display text-display-sm text-brand-950 outline-none">What's your main goal?</h2>
          <p className="mt-4 text-sm leading-7 text-muted">Choose one. We'll recommend a plan, and you can still choose any plan you like.</p>
          <fieldset className="mt-8" aria-labelledby="meal-plan-quiz-step-title" aria-describedby={goalError ? "meal-plan-goal-error" : undefined}>
            <div className="grid gap-2 sm:grid-cols-2">
              {GOALS.map(({ key, label }) => (
                <label key={key} htmlFor={`meal-plan-goal-${key}`} className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-control border px-4 py-3 text-sm transition-colors ${goal === key ? "border-brand-700 bg-brand-100" : "border-line hover:border-brand-700"}`}>
                  <input id={`meal-plan-goal-${key}`} type="radio" name="meal-plan-goal" value={key} checked={goal === key} onChange={() => { setGoal(key); setGoalError(""); }} className="size-4 shrink-0 accent-brand-700" />
                  <span className="font-medium text-brand-950">{label}</span>
                </label>
              ))}
            </div>
            {goalError ? <p id="meal-plan-goal-error" className="mt-3 text-sm font-semibold text-danger" role="alert">{goalError}</p> : null}
          </fieldset>
        </>
      ) : (
        <>
          <h2 id="meal-plan-quiz-step-title" ref={headingRef} tabIndex="-1" className="mt-5 font-display text-display-sm text-brand-950 outline-none">Any food allergies?</h2>
          <div className="mt-4"><AllergyFields idPrefix="meal-plan-quiz-allergy" value={allergyDraft} onChange={setAllergyDraft} labelledBy="meal-plan-quiz-step-title" /></div>
        </>
      )}
      <div className="mt-10 flex flex-wrap items-center gap-3">
        {step === 2 ? <Button variant="secondary" onClick={() => goTo(1)}><ArrowLeft className="size-4" aria-hidden="true" />Back</Button> : null}
        <Button type="submit">{step === 1 ? "Next" : "See my recommendation"}<ArrowRight className="size-4" aria-hidden="true" /></Button>
        <a href="#all-plans" onClick={(event) => { event.preventDefault(); onSkip?.(); }} className="label-caps inline-flex min-h-11 items-center px-2 text-micro font-medium text-brand-700 underline underline-offset-[6px] transition-colors hover:text-brand-950">Skip and see all plans</a>
      </div>
    </form>
  );
}
