"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox, Field, fieldDescribedBy, Input, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/errors";
import { useSingleMutation } from "@/lib/use-single-mutation";

import { fieldErrors } from "../format";

import { counsellingKeys, hoursApi, type Scope, type TrainerProfile } from "./api";
import { MEETING_LINK_REQUIRED, profileSchema, staffProblem, type ProfileValues } from "./rules";

const BIO_HINT = "Students see this when they choose a trainer.";
const LINK_HINT =
  "The video call link for your sessions, for example https://meet.google.com/abc-defg-hij. It must start with https:// and is shown only to a student who has booked.";

/** Bio, meeting link and whether bookings are open, for one trainer. */
export function ProfileForm({ scope, profile }: { scope: Scope; profile: TrainerProfile }) {
  const toast = useToast();
  const client = useQueryClient();
  const own = scope.kind === "self";
  const {
    register,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isDirty },
  } = useForm<ProfileValues>({
    resolver: zodResolver(profileSchema),
    defaultValues: {
      bio: profile.bio,
      meeting_url: profile.meeting_url ?? "",
      accepts_bookings: profile.accepts_bookings,
    },
    mode: "onTouched",
  });

  const save = useSingleMutation({
    mutationFn: (values: ProfileValues) =>
      hoursApi(scope).saveProfile({
        bio: values.bio.trim(),
        meeting_url: values.meeting_url.trim() || null,
        accepts_bookings: values.accepts_bookings,
      }),
    onSuccess: (saved) => {
      client.setQueryData(counsellingKeys.profile(scope), saved);
      void client.invalidateQueries({ queryKey: counsellingKeys.trainers });
      reset({
        bio: saved.bio,
        meeting_url: saved.meeting_url ?? "",
        accepts_bookings: saved.accepts_bookings,
      });
      toast.success(
        saved.accepts_bookings
          ? "Saved. Bookings are open."
          : "Saved. Bookings are closed, so students see no times.",
      );
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === "meeting_link_required") {
        setError("meeting_url", { message: MEETING_LINK_REQUIRED }, { shouldFocus: true });
        return;
      }
      const fields = fieldErrors(error);
      if (fields.meeting_url) {
        setError(
          "meeting_url",
          {
            message:
              "This link was not accepted. Use a full https:// link that goes straight to the meeting site, with no @ sign before the site name.",
          },
          { shouldFocus: true },
        );
      }
      if (fields.bio) setError("bio", { message: fields.bio });
    },
  });

  const shownOnField = Boolean(errors.meeting_url ?? errors.bio);
  const formError = save.isError && !shownOnField ? staffProblem(save.error) : null;
  const linkError = errors.meeting_url?.message;
  const bioError = errors.bio?.message;

  return (
    <form
      noValidate
      onSubmit={(event) => void handleSubmit((values) => save.mutate(values))(event)}
      className="flex flex-col gap-4"
    >
      {formError ? <Alert tone="danger">{formError}</Alert> : null}
      <Field id="trainer-bio" label="About" optional hint={BIO_HINT} error={bioError}>
        <Textarea
          id="trainer-bio"
          rows={4}
          aria-invalid={bioError ? true : undefined}
          aria-describedby={fieldDescribedBy("trainer-bio", BIO_HINT, bioError)}
          {...register("bio")}
        />
      </Field>
      <Field id="trainer-link" label="Meeting link" hint={LINK_HINT} error={linkError}>
        <Input
          id="trainer-link"
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="https://"
          aria-invalid={linkError ? true : undefined}
          aria-describedby={fieldDescribedBy("trainer-link", LINK_HINT, linkError)}
          {...register("meeting_url")}
        />
      </Field>
      <Checkbox
        label="Accept bookings"
        description={
          own
            ? "When this is on, students can book your open times. It needs a meeting link and weekly hours."
            : "When this is on, students can book this trainer's open times. It needs a meeting link and weekly hours."
        }
        {...register("accepts_bookings")}
      />
      {profile.accepts_bookings && profile.weekly_windows === 0 ? (
        <Alert tone="warning" live={false}>
          Bookings are on, but there are no weekly hours yet, so students see no times. Add hours
          below.
        </Alert>
      ) : null}
      <div>
        <Button type="submit" loading={save.isPending} disabled={!isDirty && !save.isError}>
          Save profile
        </Button>
      </div>
    </form>
  );
}
