"use client";

import { useMutation } from "@tanstack/react-query";
import { Ban, CircleCheck, KeyRound } from "lucide-react";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

import { errorMessage } from "./format";
import { TempPasswordDialog } from "./temp-password-dialog";

type StudentDetail = components["schemas"]["StudentDetail"];

/** Block or unblock a student, and reset their password. */
export function StudentActions({
  id,
  name,
  email,
  blocked,
  onChanged,
}: {
  id: string;
  name: string;
  email: string;
  blocked: boolean;
  /** Called with the student as the API now has them. */
  onChanged: (student: StudentDetail) => void;
}) {
  const toast = useToast();
  // Held only here, only until the dialog is closed.
  const [password, setPassword] = useState<string | null>(null);
  const path = { params: { path: { student_id: id } } };

  const block = useMutation({
    mutationFn: () =>
      unwrap(api.POST("/api/v1/admin/students/{student_id}/block", { ...path, body: {} })),
    onSuccess: (student) => {
      toast.success(`${name} is blocked. Their access ended at once.`);
      onChanged(student);
    },
  });
  const unblock = useMutation({
    mutationFn: () => unwrap(api.POST("/api/v1/admin/students/{student_id}/unblock", path)),
    onSuccess: (student) => {
      toast.success(`${name} can sign in again.`);
      onChanged(student);
    },
  });
  const resetPassword = useMutation({
    // The answer carries a one-time password: it is dropped from the request
    // cache the moment this view lets go of it, not kept for minutes.
    gcTime: 0,
    mutationFn: () => unwrap(api.POST("/api/v1/admin/students/{student_id}/reset-password", path)),
    onSuccess: (result) => setPassword(result.temporary_password),
  });

  const failure = block.error ?? unblock.error ?? resetPassword.error;
  // A failure closes the dialog and is shown in the card, where it can be read.
  const quietly = (run: () => Promise<unknown>) => () => run().catch(() => undefined);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign-in and access</CardTitle>
      </CardHeader>
      <CardBody className="flex flex-col gap-3">
        {failure ? <Alert tone="danger">{errorMessage(failure)}</Alert> : null}
        {blocked ? (
          <Alert tone="warning" live={false} title="This student is blocked">
            They cannot sign in or open anything until you unblock them. Their data is kept.
          </Alert>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {blocked ? (
            <Button
              loading={unblock.isPending}
              onClick={() => {
                block.reset();
                unblock.mutate();
              }}
            >
              <CircleCheck aria-hidden="true" />
              Unblock
            </Button>
          ) : (
            <ConfirmButton
              title={`Block ${name}?`}
              description="Their access ends at once: they are signed out everywhere and cannot sign in until you unblock them. Their courses, payments and submissions are kept."
              confirmLabel="Block student"
              onConfirm={quietly(() => {
                unblock.reset();
                return block.mutateAsync();
              })}
            >
              <Ban aria-hidden="true" />
              Block student
            </ConfirmButton>
          )}
          <ConfirmButton
            variant="secondary"
            title={`Reset the password for ${name}?`}
            description="Their current password stops working and they are signed out everywhere. You get a new temporary password to share with them, shown once. They must choose their own password when they next sign in."
            confirmLabel="Reset password"
            onConfirm={quietly(() => resetPassword.mutateAsync())}
          >
            <KeyRound aria-hidden="true" />
            Reset password
          </ConfirmButton>
        </div>
        <TempPasswordDialog
          password={password}
          who={email}
          onClose={() => {
            setPassword(null);
            resetPassword.reset();
          }}
        />
      </CardBody>
    </Card>
  );
}
