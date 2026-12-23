// Form controls shared by the sign-up and onboarding screens: a label, a hint and an error tied to the control
// (aria-describedby, aria-invalid), so a screen reader reads all three and the error is never colour alone (UX-11).
import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Field, FieldLabel } from '@/components/ui/field';
import { NativeSelect } from '@/components/ui/native-select';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

const describedBy = (id: string, hint: unknown, error: unknown) => [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;

export function TextField({ label, hint, error, className, ...input }: { label: string; hint?: ReactNode; error?: string } & ComponentProps<'input'>) {
  const id = useId();
  return <div className={cn('text-field', className)} data-invalid={error ? true : undefined}>
    <label htmlFor={id}>{label}</label>
    <Input id={id} aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, hint, error)} {...input} />
    {hint && <p id={`${id}-hint`} className="field-hint">{hint}</p>}
    {error && <p id={`${id}-error`} className="field-error">{error}</p>}
  </div>;
}

export function SelectField({ label, hint, error, className, ...input }: { label: string; hint?: ReactNode; error?: string } & ComponentProps<typeof NativeSelect>) {
  const id = useId();
  return <Field className={cn('text-field', className)} data-invalid={error ? true : undefined}>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <NativeSelect className="w-full" id={id} aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, hint, error)} {...input} />
    {hint && <p id={`${id}-hint`} className="field-hint">{hint}</p>}
    {error && <p id={`${id}-error`} className="field-error">{error}</p>}
  </Field>;
}

/** A checkbox whose label may hold links (the legal texts open in a new tab, so the form keeps what was typed). */
export function CheckField({ children, error, className, ...input }: { children: ReactNode; error?: string } & Omit<ComponentProps<'input'>, 'type' | 'children'>) {
  const id = useId();
  return <div className={cn('check-field', className)} data-invalid={error ? true : undefined}>
    <input id={id} type="checkbox" aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, false, error)} {...input} />
    <label htmlFor={id}>{children}</label>
    {error && <p id={`${id}-error`} className="field-error">{error}</p>}
  </div>;
}

/**
 * Radio cards in a fieldset: one choice, arrow keys move between options (native radios), the legend names the group.
 * An option with `badge` is shown but cannot be chosen (a path that arrives later).
 */
export function ChoiceField<T extends string>({ legend, hint, name, value, options, onChange, error, className }: {
  legend: string; hint?: ReactNode; name: string; value: T | ''; error?: string; className?: string;
  options: { value: T; label: string; description?: ReactNode; badge?: string }[]; onChange: (value: T) => void;
}) {
  const id = useId();
  return <fieldset className={cn('choice-field', className)} aria-describedby={describedBy(id, hint, error)}>
    <legend>{legend}</legend>
    {hint && <p id={`${id}-hint`} className="field-hint">{hint}</p>}
    {/* The option's label names the radio; its description describes it, so the name stays short. */}
    <div className="choice-options">{options.map(option => <label key={option.value} className="choice-option" data-disabled={option.badge ? true : undefined}>
      <input type="radio" name={name} value={option.value} checked={value === option.value} disabled={Boolean(option.badge)} onChange={() => onChange(option.value)} aria-labelledby={`${id}-${option.value}`} aria-describedby={option.description ? `${id}-${option.value}-description` : undefined} />
      <span><strong id={`${id}-${option.value}`}>{option.label}{option.badge && <span className="choice-badge">{option.badge}</span>}</strong>{option.description && <span id={`${id}-${option.value}-description`} className="choice-description">{option.description}</span>}</span>
    </label>)}</div>
    {error && <p id={`${id}-error`} className="field-error">{error}</p>}
  </fieldset>;
}

/** "Perché?": a native disclosure, keyboard and screen-reader friendly without script; `context` tells several apart. */
export function Why({ summary, context, children }: { summary: string; context?: string; children: ReactNode }) {
  return <details className="why"><summary>{summary}{context && <span className="sr-only"> {context}</span>}</summary><div>{children}</div></details>;
}

/** After a refused submit, focus goes to the first wrong control once its error is on screen (UX-11). */
export function useFocusFirstError<T extends HTMLElement = HTMLFormElement>() {
  const form = useRef<T>(null);
  const [request, setRequest] = useState(0);
  useEffect(() => {
    if (!request) return;
    // In document order: a control marked invalid, a radio group with its error (not a fieldset of text fields, such
    // as an invoice line or an address, which holds valid ones too), a block whose button fixes it (a chosen customer,
    // or the submit of a form still open inside it).
    const target = form.current?.querySelector<HTMLElement>('[aria-invalid=true], fieldset:has(.field-error) input:is([type=radio],[type=checkbox]):not(:disabled), [data-invalid] > button, [data-invalid] > form button[type=submit]');
    // In a radio group, the chosen option: focusing another one would read "not checked", and Space would change the answer.
    const chosen = target instanceof HTMLInputElement && target.type === 'radio' ? form.current?.querySelector<HTMLElement>(`input[name="${target.name}"]:checked`) : undefined;
    (chosen ?? target)?.focus();
  }, [request, form]);
  return { form, focusFirstError: () => setRequest(count => count + 1) };
}
