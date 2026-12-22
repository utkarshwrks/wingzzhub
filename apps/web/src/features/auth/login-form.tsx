"use client";

import Link from "next/link";
import { useActionState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, Input, fieldDescribedBy } from "@/components/ui/field";
import { signInAction, signInWithGoogleAction, type FormState } from "@/lib/auth/actions";

import { GoogleIcon } from "./google-icon";
import { PasswordInput } from "./password-input";
import { Turnstile } from "./turnstile";

const initial: FormState = {};

export function LoginForm({
  next,
  message,
  notice,
  googleEnabled,
}: {
  next?: string;
  message?: string;
  notice?: string;
  googleEnabled: boolean;
}) {
  const [state, action, pending] = useActionState(signInAction, initial);
  const problem = state.error ?? message;

  return (
    <div className="flex flex-col gap-5">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      {notice && !problem ? <Alert tone="success">{notice}</Alert> : null}

      <form action={action} className="flex flex-col gap-4" noValidate>
        {next ? <input type="hidden" name="next" value={next} /> : null}
        <Field id="email" label="Email" error={state.fields?.email}>
          <Input
            id="email"
            name="email"
            defaultValue={state.values?.email}
            type="email"
            inputMode="email"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            aria-invalid={Boolean(state.fields?.email)}
            aria-describedby={fieldDescribedBy("email", undefined, state.fields?.email)}
          />
        </Field>
        <Field id="password" label="Password" error={state.fields?.password}>
          <PasswordInput
            id="password"
            name="password"
            autoComplete="current-password"
            required
            aria-invalid={Boolean(state.fields?.password)}
            aria-describedby={fieldDescribedBy("password", undefined, state.fields?.password)}
          />
        </Field>
        <div className="-mt-1 text-right text-sm">
          <Link
            href="/forgot-password"
            className="text-accent font-medium underline underline-offset-4"
          >
            Forgot password?
          </Link>
        </div>
        <Turnstile />
        <Button type="submit" size="lg" block loading={pending}>
          Sign in
        </Button>
      </form>

      {googleEnabled ? (
        <>
          <div className="text-muted flex items-center gap-3 text-sm" role="separator">
            <span className="bg-border h-px flex-1" />
            or
            <span className="bg-border h-px flex-1" />
          </div>
          <form action={signInWithGoogleAction}>
            <Button type="submit" variant="secondary" size="lg" block>
              <GoogleIcon />
              Continue with Google
            </Button>
          </form>
        </>
      ) : null}
    </div>
  );
}
