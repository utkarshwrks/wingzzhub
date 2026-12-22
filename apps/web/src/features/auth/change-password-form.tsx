"use client";

import { useActionState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, fieldDescribedBy } from "@/components/ui/field";
import { changePasswordAction, type FormState } from "@/lib/auth/actions";

import { PasswordInput } from "./password-input";

const initial: FormState = {};
const HINT = "At least 10 characters. Do not reuse the password you were given.";

export function ChangePasswordForm() {
  const [state, action, pending] = useActionState(changePasswordAction, initial);
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <Field id="password" label="New password" hint={HINT} error={state.fields?.password}>
        <PasswordInput
          id="password"
          name="password"
          autoComplete="new-password"
          required
          aria-invalid={Boolean(state.fields?.password)}
          aria-describedby={fieldDescribedBy("password", HINT, state.fields?.password)}
        />
      </Field>
      <Field id="confirm" label="Type it again" error={state.fields?.confirm}>
        <PasswordInput
          id="confirm"
          name="confirm"
          autoComplete="new-password"
          required
          aria-invalid={Boolean(state.fields?.confirm)}
          aria-describedby={fieldDescribedBy("confirm", undefined, state.fields?.confirm)}
        />
      </Field>
      <Button type="submit" size="lg" block loading={pending}>
        Save password
      </Button>
    </form>
  );
}
