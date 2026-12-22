"use client";

import { useActionState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, fieldDescribedBy } from "@/components/ui/field";
import { requestPasswordResetAction, type FormState } from "@/lib/auth/actions";

import { Turnstile } from "./turnstile";

const initial: FormState = {};

export function ForgotForm() {
  const [state, action, pending] = useActionState(requestPasswordResetAction, initial);

  if (state.notice) return <Alert tone="success">{state.notice}</Alert>;

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <Field id="email" label="Email" error={state.fields?.email}>
        <Input
          id="email"
          name="email"
          defaultValue={state.values?.email}
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          spellCheck={false}
          required
          aria-invalid={Boolean(state.fields?.email)}
          aria-describedby={fieldDescribedBy("email", undefined, state.fields?.email)}
        />
      </Field>
      <Turnstile />
      <Button type="submit" size="lg" block loading={pending}>
        Send reset link
      </Button>
    </form>
  );
}
