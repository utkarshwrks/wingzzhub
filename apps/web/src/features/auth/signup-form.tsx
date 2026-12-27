"use client";

import { useActionState, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, fieldDescribedBy } from "@/components/ui/field";
import { signInWithGoogleAction, signUpAction, type FormState } from "@/lib/auth/actions";

import { GoogleIcon } from "./google-icon";
import { PasswordInput } from "./password-input";
import { Turnstile } from "./turnstile";

const initial: FormState = {};
const PASSWORD_HINT = "At least 10 characters.";
const REFERRAL_HINT = "If you were given a code, enter it for a discount on your course fee.";

export function SignupForm({
  googleEnabled,
  referralCode = "",
  message,
}: {
  googleEnabled: boolean;
  /** A code to start with, from a shared sign-up link. */
  referralCode?: string;
  /** A problem to show above the form, e.g. after a refused Google sign-up. */
  message?: string;
}) {
  const [state, action, pending] = useActionState(signUpAction, initial);
  // Held here so the Google button, a separate form, can send it too.
  const [code, setCode] = useState(referralCode);

  if (state.notice) {
    return (
      <Alert tone="success" title="Almost there">
        {state.notice}
      </Alert>
    );
  }

  const problem = state.error ?? message;

  return (
    <div className="flex flex-col gap-5">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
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
        <Field
          id="referralCode"
          label="Referral code"
          optional
          hint={REFERRAL_HINT}
          error={state.fields?.referralCode}
        >
          <Input
            id="referralCode"
            name="referralCode"
            value={code}
            onChange={(event) => setCode(event.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            autoCorrect="off"
            spellCheck={false}
            maxLength={40}
            aria-invalid={Boolean(state.fields?.referralCode)}
            aria-describedby={fieldDescribedBy(
              "referralCode",
              REFERRAL_HINT,
              state.fields?.referralCode,
            )}
          />
        </Field>
        <Turnstile />
        <Button type="submit" size="lg" block loading={pending}>
          Create account
        </Button>
      </form>
      {googleEnabled ? (
        <form action={signInWithGoogleAction}>
          <input type="hidden" name="referralCode" value={code} />
          <Button type="submit" variant="secondary" size="lg" block>
            <GoogleIcon />
            Continue with Google
          </Button>
        </form>
      ) : null}
    </div>
  );
}
