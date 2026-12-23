"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardBody, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Field, Input, Select, fieldDescribedBy } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { formatDate } from "@/lib/utils";
import { useSingleMutation } from "@/lib/use-single-mutation";

import { errorMessage, fieldErrors, otherErrors } from "../format";
import { adminKeys, type Schemas } from "../queries";
import { TempPasswordDialog } from "../temp-password-dialog";

type Member = Schemas["TeamMember"];
type StaffRole = Member["role"];

const ROLE_LABEL: Record<StaffRole, string> = { admin: "Admin", trainer: "Trainer" };
const ROLE_CAN: Record<StaffRole, string> = {
  admin: "can see and change everything: students, fees, content, quizzes and the team",
  trainer:
    "can review resumes and LinkedIn profiles, run their own counselling sessions and approve question-bank content, with no access to students, fees, course content or the team",
};

/** Plain words for the refusals the team routes give. */
export function teamErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "cannot_change_self") {
      return "You cannot change or remove your own access. Ask another admin to do it.";
    }
    if (error.code === "last_admin") {
      return "This is the only active admin. Make someone else an admin first, so the academy is never locked out.";
    }
    if (error.code === "not_staff") {
      return "This person is no longer on the team. The list has been refreshed.";
    }
  }
  return errorMessage(error);
}

/** What a person is after being removed from the team. */
export function removedMessage(name: string, role: Schemas["RoleRevoked"]["role"]): string {
  if (role === "student") {
    return `${name} is no longer on the team. They are now a student and keep their courses.`;
  }
  if (role === "user") {
    return `${name} is no longer on the team. They now have a free account with no courses.`;
  }
  return `${name} is still on the team as ${role === "admin" ? "an admin" : "a trainer"}.`;
}

export const inviteSchema = z.object({
  full_name: z
    .string()
    .trim()
    .min(1, "Enter their full name.")
    .max(120, "Use 120 characters or fewer."),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address.")),
  role: z.enum(["trainer", "admin"]),
});
type InviteValues = z.infer<typeof inviteSchema>;

function InviteForm({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const client = useQueryClient();
  // One key for this form: a double tap or a retry cannot create two accounts.
  const [idempotencyKey] = useState(() => crypto.randomUUID());
  // Held only here, only until the dialog is closed.
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);
  const refresh = () => client.invalidateQueries({ queryKey: adminKeys.team });

  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<InviteValues>({
    resolver: zodResolver(inviteSchema),
    defaultValues: { full_name: "", email: "", role: "trainer" },
  });

  const create = useSingleMutation({
    // The answer carries a one-time password: it is dropped from the request
    // cache the moment this view lets go of it, not kept for minutes.
    gcTime: 0,
    mutationFn: (values: InviteValues) =>
      unwrap(
        api.POST("/api/v1/admin/team", {
          params: { header: { "Idempotency-Key": idempotencyKey } },
          body: values,
        }),
      ),
    onSuccess: (member) => {
      void refresh();
      if (member.temporary_password) {
        setCreated({ email: member.email, password: member.temporary_password });
      } else {
        // A repeat of a request that already worked: the password was shown then.
        toast.success(
          `${member.email} was already added a moment ago. If the password was lost, ask them to use "Forgot password".`,
        );
        onDone();
      }
    },
  });
  const grant = useSingleMutation({
    mutationFn: (values: Pick<InviteValues, "email" | "role">) =>
      unwrap(api.POST("/api/v1/admin/team/grant", { body: values })),
    onSuccess: (member) => {
      void refresh();
      toast.success(
        `${member.full_name || member.email} is now ${
          member.role === "admin" ? "an admin" : "a trainer"
        }. They keep the password they already use.`,
      );
      onDone();
    },
  });

  const emailTaken = create.error instanceof ApiError && create.error.code === "email_in_use";
  // What was sent, so the offer below is about exactly that email and role.
  const tried = create.variables;
  const fromApi = fieldErrors(create.error);
  const nameError = errors.full_name?.message ?? fromApi.full_name;
  const emailError = errors.email?.message ?? fromApi.email;
  const rest = otherErrors(create.error, ["full_name", "email"]);

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={handleSubmit((values) => {
        if (create.isPending) return;
        grant.reset();
        create.mutate(values);
      })}
    >
      {emailTaken ? (
        <Alert tone="warning" title="An account with this email already exists">
          <p>
            You can give that account access instead. The person keeps their name, password and, if
            they are a student, their courses.
          </p>
          <Button
            className="mt-2"
            size="sm"
            loading={grant.isPending}
            onClick={() =>
              tried ? grant.mutate({ email: tried.email, role: tried.role }) : undefined
            }
          >
            Give {ROLE_LABEL[tried?.role ?? "trainer"].toLowerCase()} access to {tried?.email}
          </Button>
        </Alert>
      ) : create.isError ? (
        <Alert tone="danger" title="Could not add this person">
          {errorMessage(create.error)}
          {rest.length > 0 ? (
            <ul className="mt-1 list-disc pl-5">
              {rest.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          ) : null}
        </Alert>
      ) : null}
      {grant.isError ? <Alert tone="danger">{teamErrorMessage(grant.error)}</Alert> : null}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Field id="invite-name" label="Full name" error={nameError}>
          <Input
            id="invite-name"
            autoComplete="off"
            aria-invalid={Boolean(nameError)}
            aria-describedby={fieldDescribedBy("invite-name", undefined, nameError)}
            {...register("full_name")}
          />
        </Field>
        <Field id="invite-email" label="Email" error={emailError}>
          <Input
            id="invite-email"
            type="email"
            inputMode="email"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={Boolean(emailError)}
            aria-describedby={fieldDescribedBy("invite-email", undefined, emailError)}
            {...register("email", {
              onChange: () => (create.isError ? create.reset() : undefined),
            })}
          />
        </Field>
        <Field id="invite-role" label="Role">
          <Select id="invite-role" {...register("role")}>
            <option value="trainer">Trainer</option>
            <option value="admin">Admin</option>
          </Select>
        </Field>
      </div>
      <p className="text-muted text-sm">
        A trainer {ROLE_CAN.trainer}. An admin {ROLE_CAN.admin}. The new person gets a temporary
        password, shown to you once, and must choose their own when they first sign in.
      </p>
      <div>
        <Button type="submit" loading={create.isPending}>
          <UserPlus aria-hidden="true" />
          Add to the team
        </Button>
      </div>
      <TempPasswordDialog
        password={created?.password ?? null}
        who={created?.email ?? ""}
        onClose={() => {
          setCreated(null);
          // The finished request still holds the password: let go of that too.
          create.reset();
          onDone();
        }}
      />
    </form>
  );
}

function MemberActions({ member }: { member: Member }) {
  const toast = useToast();
  const client = useQueryClient();
  const name = member.full_name || member.email;
  const other: StaffRole = member.role === "admin" ? "trainer" : "admin";
  const refresh = () => client.invalidateQueries({ queryKey: adminKeys.team });
  const failed = (error: unknown) => {
    toast.error(teamErrorMessage(error));
    void refresh();
  };

  const change = useSingleMutation({
    mutationFn: () =>
      unwrap(api.POST("/api/v1/admin/team/grant", { body: { user_id: member.id, role: other } })),
    onSuccess: () => {
      toast.success(`${name} is now ${other === "admin" ? "an admin" : "a trainer"}.`);
      return refresh();
    },
    onError: failed,
  });
  const remove = useSingleMutation({
    mutationFn: () =>
      unwrap(
        api.DELETE("/api/v1/admin/team/{user_id}", { params: { path: { user_id: member.id } } }),
      ),
    onSuccess: (result) => {
      toast.success(removedMessage(name, result.role));
      void client.invalidateQueries({ queryKey: adminKeys.students });
      void client.invalidateQueries({ queryKey: adminKeys.overview });
      return refresh();
    },
    onError: failed,
  });

  if (member.is_you) {
    return <span className="text-muted text-sm">You cannot change your own access.</span>;
  }
  return (
    <>
      <ConfirmButton
        size="sm"
        variant="secondary"
        danger={other === "trainer"}
        title={`Make ${name} ${other === "admin" ? "an admin" : "a trainer"}?`}
        description={`From their next request, ${name} ${ROLE_CAN[other]}.`}
        confirmLabel={`Make ${ROLE_LABEL[other].toLowerCase()}`}
        onConfirm={() => change.mutateAsync().catch(() => undefined)}
      >
        Make {ROLE_LABEL[other].toLowerCase()}
      </ConfirmButton>
      <ConfirmButton
        size="sm"
        variant="secondary"
        title={`Remove ${name} from the team?`}
        description={`From their next request, ${name} has no access to the admin area. Their account is not deleted: if they are enrolled in a course they become a student, otherwise they keep a free account. You can add them back later.`}
        confirmLabel="Remove from the team"
        onConfirm={() => remove.mutateAsync().catch(() => undefined)}
      >
        Remove
      </ConfirmButton>
    </>
  );
}

const COLUMNS: Column<Member>[] = [
  {
    id: "name",
    header: "Name",
    primary: true,
    cell: (m) => (
      <span className="flex flex-wrap items-center gap-2">
        {m.full_name || "No name given"}
        {m.is_you ? <Badge tone="accent">You</Badge> : null}
        {m.status === "blocked" ? <Badge tone="danger">Blocked</Badge> : null}
        {m.must_change_password ? <Badge tone="info">Not signed in yet</Badge> : null}
      </span>
    ),
  },
  { id: "email", header: "Email", cell: (m) => <span className="break-words">{m.email}</span> },
  {
    id: "role",
    header: "Role",
    cell: (m) => <Badge tone={m.role === "admin" ? "neutral" : "info"}>{ROLE_LABEL[m.role]}</Badge>,
  },
  { id: "since", header: "Account created", cell: (m) => formatDate(m.created_at) },
];

/** Admins and trainers: who they are, adding one, changing a role, removing access. */
export function TeamScreen() {
  const [formKey, setFormKey] = useState(0);
  const team = useQuery({
    queryKey: adminKeys.team,
    queryFn: () => unwrap(api.GET("/api/v1/admin/team")),
  });

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Team"
        description="The people who run WINGZHub. Admins manage everything. Trainers review resumes and LinkedIn profiles, hold counselling sessions and approve question-bank content."
      />
      <Card>
        <CardHeader>
          <CardTitle>Add a team member</CardTitle>
        </CardHeader>
        <CardBody>
          {/* A fresh form (and a fresh Idempotency-Key) after each person added. */}
          <InviteForm key={formKey} onDone={() => setFormKey((n) => n + 1)} />
        </CardBody>
      </Card>
      <section aria-labelledby="team-list" className="flex flex-col gap-3">
        <h2 id="team-list" className="text-lg font-semibold">
          Current team
        </h2>
        <QueryState
          query={team}
          what="team list"
          isEmpty={(members) => members.length === 0}
          empty={
            <EmptyState title="No team members" description="Add an admin or a trainer above." />
          }
        >
          {(members) => (
            <DataTable
              caption="Admins and trainers"
              columns={COLUMNS}
              rows={members}
              rowKey={(m) => m.id}
              actions={(m) => <MemberActions member={m} />}
            />
          )}
        </QueryState>
      </section>
    </div>
  );
}
