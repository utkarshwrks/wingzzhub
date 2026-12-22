"use client";

import { useActionState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, fieldDescribedBy } from "@/components/ui/field";
import { signInWithGoogleAction, signUpAction, type FormState } from "@/lib/auth/actions";

import { GoogleIcon } from "./google-icon";
import { PasswordInput } from "./password-input";
import { Turnstile } from "./turnstile";

const initial: FormState = {};
const PASSWORD_HINT = "At least 10 characters.";

export function SignupForm({ googleEnabled }: { googleEnabled: boolean }) {
  const [state, action, pending] = useActionState(signUpAction, initial);

  if (state.notice) {
    return (
      <Alert tone="success" title="Almost there">
        {state.notice}
      </Alert>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {state.error ? <Alert tone="danger">{state.error}</Alert> : null}
      <form action={action} className="flex flex-col gap-4" noValidate>
        <Field id="fullName" label="Full name" error={state.fields?.fullName}>
          <Input
            id="fullName"
            name="fullName"
            defaultValue={state.values?.fullName}
            autoComplete="name"
            required
            aria-invalid={Boolean(state.fields?.fullName)}
            aria-describedby={fieldDescribedBy("fullName", undefined, state.fields?.fullName)}
          />
        </Field>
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
        <Field id="password" label="Password" hint={PASSWORD_HINT} error={state.fields?.password}>
          <PasswordInput
            id="password"
            name="password"
            autoComplete="new-password"
            required
            aria-invalid={Boolean(state.fields?.password)}
            aria-describedby={fieldDescribedBy("password", PASSWORD_HINT, state.fields?.password)}
          />
        </Field>
        <Turnstile />
        <Button type="submit" size="lg" block loading={pending}>
          Create account
        </Button>
      </form>
      {googleEnabled ? (
        <form action={signInWithGoogleAction}>
          <Button type="submit" variant="secondary" size="lg" block>
            <GoogleIcon />
            Continue with Google
          </Button>
        </form>
      ) : null}
    </div>
  );
}
