import * as React from "react";
import type { FieldValues, Path, UseFormReturn } from "react-hook-form";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/services/api";
import { cn } from "@/utils/cn";

export function Field({
  label,
  error,
  hint,
  htmlFor,
  className,
  children,
}: {
  label: string;
  error?: string;
  hint?: string;
  htmlFor?: string;
  className?: string;
  children: React.ReactNode;
}) {
  // Link the label to its control even when no id was given (accessibility; also getByLabel in tests).
  const autoId = React.useId();
  let control = children;
  let target = htmlFor;
  if (!target && React.isValidElement<{ id?: string }>(children)) {
    target = children.props.id ?? autoId;
    if (!children.props.id) control = React.cloneElement(children, { id: target });
  }
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={target}>{label}</Label>
      {control}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

export function FormError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <div role="alert" className="rounded-2xl border border-destructive/30 bg-destructive/5 px-4 py-2.5 text-sm text-destructive">
      {message}
    </div>
  );
}

/**
 * Maps server field errors onto React Hook Form fields. Returns a message for errors that
 * don't belong to a visible field, so the caller can show it at form level.
 */
export function applyServerErrors<T extends FieldValues>(
  form: UseFormReturn<T>,
  error: unknown,
  known: readonly string[],
): string | undefined {
  if (!(error instanceof ApiError)) {
    toast.error("Something went wrong. Please try again.");
    return "Something went wrong. Please try again.";
  }
  let leftover: string | undefined;
  for (const [field, messages] of Object.entries(error.fields)) {
    if (known.includes(field)) form.setError(field as Path<T>, { type: "server", message: messages[0] });
    else leftover = leftover ?? messages[0];
  }
  if (!Object.keys(error.fields).length) leftover = error.message;
  return leftover;
}

/** Converts empty strings to null for optional numeric/decimal fields before submit. */
export function blankToNull<T extends Record<string, unknown>>(values: T, keys: (keyof T)[]): T {
  const out = { ...values };
  for (const k of keys) if (out[k] === "") (out as Record<string, unknown>)[k as string] = null;
  return out;
}
