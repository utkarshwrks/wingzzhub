"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Copy,
  Link2,
  Pencil,
  Plus,
  Power,
  Sparkles,
  TicketPercent,
  Trash2,
  Users,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-dialog";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { DataTable, type Column } from "@/components/ui/table";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { discountLabel } from "@/lib/referral";
import { formatDate } from "@/lib/utils";

import { applyFieldErrors, messageOf } from "../content/shared/api-errors";
import { SelectField, TextField, TextareaField } from "../content/shared/fields";
import { formatInr } from "../format";

import {
  CODE_STATUS,
  codeDiscount,
  generateCode,
  redemptionOutcome,
  referralCodeSchema,
  signupLink,
  toCreateBody,
  toUpdateBody,
  usesLine,
  validityLine,
  valuesOf,
  type Redemption,
  type ReferralCode,
  type ReferralCodeValues,
} from "./logic";

const codesKey = ["admin", "referral-codes"] as const;
const PEOPLE_PAGE = 10;

/** Referral codes: create, generate, edit, switch off, and see who signed up with each. */
export function ReferralsScreen() {
  const client = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState<{ code: ReferralCode | null } | null>(null);
  const [people, setPeople] = useState<ReferralCode | null>(null);

  const query = useQuery({
    queryKey: codesKey,
    queryFn: () => unwrap(api.GET("/api/v1/admin/referral-codes")),
  });
  const refresh = () => client.invalidateQueries({ queryKey: codesKey });

  const save = async (values: ReferralCodeValues) => {
    const editing = form?.code ?? null;
    if (editing) {
      await unwrap(
        api.PATCH("/api/v1/admin/referral-codes/{code_id}", {
          params: { path: { code_id: editing.id } },
          body: toUpdateBody(values),
        }),
      );
      toast.success("Saved. People who already signed up with it keep their discount.");
    } else {
      const created = await unwrap(
        api.POST("/api/v1/admin/referral-codes", { body: toCreateBody(values) }),
      );
      toast.success(`Code ${created.code} is ready to share.`);
    }
    await refresh();
    setForm(null);
  };

  const act = async (work: () => Promise<unknown>, done: string) => {
    try {
      await work();
      await refresh();
      toast.success(done);
    } catch (error) {
      toast.error(messageOf(error));
      throw error;
    }
  };

  const setActive = (code: ReferralCode, next: boolean) =>
    act(
      () =>
        unwrap(
          api.PATCH("/api/v1/admin/referral-codes/{code_id}", {
            params: { path: { code_id: code.id } },
            body: { is_active: next },
          }),
        ),
      next ? `${code.code} is switched on.` : `${code.code} is switched off.`,
    ).catch(() => undefined);

  const remove = (code: ReferralCode) =>
    act(
      () =>
        unwrap(
          api.DELETE("/api/v1/admin/referral-codes/{code_id}", {
            params: { path: { code_id: code.id } },
          }),
        ),
      `${code.code} was deleted.`,
    );

  const copy = async (text: string, done: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(done);
    } catch {
      toast.error("Could not copy. Select the text and copy it yourself.");
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Referral codes"
        description="A person enters a code when they sign up. Its discount comes off their first course fee when you enrol them."
        actions={
          <Button onClick={() => setForm({ code: null })}>
            <Plus aria-hidden="true" />
            New code
          </Button>
        }
      />

      <QueryState
        query={query}
        what="referral codes"
        isEmpty={(codes) => codes.length === 0}
        empty={
          <EmptyState
            icon={<TicketPercent aria-hidden="true" />}
            title="No referral codes yet"
            description="Create a code, share it or its sign-up link, and see here who used it."
            action={<Button onClick={() => setForm({ code: null })}>New code</Button>}
          />
        }
      >
        {(codes) => (
          <ul className="flex flex-col gap-3" aria-label="Referral codes">
            {codes.map((code) => (
              <li key={code.id}>
                <CodeRow
                  code={code}
                  onCopyCode={() => copy(code.code, `Copied ${code.code}.`)}
                  onCopyLink={() =>
                    copy(signupLink(window.location.origin, code.code), "Copied the sign-up link.")
                  }
                  onPeople={() => setPeople(code)}
                  onEdit={() => setForm({ code })}
                  onToggle={() => setActive(code, !code.is_active)}
                  onDelete={() => remove(code)}
                />
              </li>
            ))}
          </ul>
        )}
      </QueryState>

      <Dialog open={form !== null} onOpenChange={(open) => (open ? undefined : setForm(null))}>
        {form ? (
          <DialogContent title={form.code ? `Edit ${form.code.code}` : "New referral code"}>
            <CodeForm code={form.code ?? undefined} onSubmit={save} />
          </DialogContent>
        ) : null}
      </Dialog>

      <Dialog open={people !== null} onOpenChange={(open) => (open ? undefined : setPeople(null))}>
        {people ? (
          <DialogContent
            title={`Signed up with ${people.code}`}
            description={`${usesLine(people)} · ${formatInr(people.discount_total)} taken off fees so far`}
          >
            <PeopleList code={people} />
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

function CodeRow({
  code,
  onCopyCode,
  onCopyLink,
  onPeople,
  onEdit,
  onToggle,
  onDelete,
}: {
  code: ReferralCode;
  onCopyCode: () => void;
  onCopyLink: () => void;
  onPeople: () => void;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => Promise<unknown>;
}) {
  const status = CODE_STATUS[code.status];
  const used = code.redemptions > 0;
  return (
    <div className="border-border bg-surface rounded-lg border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="font-mono text-lg font-semibold tracking-wider break-all">{code.code}</p>
        <Badge tone={status.tone}>{status.label}</Badge>
        <Badge tone="accent">{codeDiscount(code)}</Badge>
      </div>
      <p className="text-muted mt-1 text-sm">
        {[usesLine(code), validityLine(code)].join(" · ")}
        {code.applied > 0
          ? ` · ${formatInr(code.discount_total)} taken off ${code.applied} fee${code.applied === 1 ? "" : "s"}`
          : ""}
      </p>
      {code.note ? (
        <p className="mt-1 text-sm break-words whitespace-pre-wrap">{code.note}</p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="secondary"
          aria-label={`Copy code ${code.code}`}
          onClick={onCopyCode}
        >
          <Copy aria-hidden="true" />
          Copy code
        </Button>
        <Button
          size="sm"
          variant="secondary"
          aria-label={`Copy the sign-up link for ${code.code}`}
          onClick={onCopyLink}
        >
          <Link2 aria-hidden="true" />
          Copy sign-up link
        </Button>
        <Button
          size="sm"
          variant="secondary"
          aria-label={`See who signed up with ${code.code}`}
          onClick={onPeople}
        >
          <Users aria-hidden="true" />
          Sign-ups
        </Button>
        <Button size="sm" variant="secondary" aria-label={`Edit ${code.code}`} onClick={onEdit}>
          <Pencil aria-hidden="true" />
          Edit
        </Button>
        <Button
          size="sm"
          variant="secondary"
          aria-label={`${code.is_active ? "Switch off" : "Switch on"} ${code.code}`}
          onClick={onToggle}
        >
          <Power aria-hidden="true" />
          {code.is_active ? "Switch off" : "Switch on"}
        </Button>
        {used ? null : (
          <ConfirmButton
            size="sm"
            variant="secondary"
            aria-label={`Delete ${code.code}`}
            title={`Delete ${code.code}?`}
            description="Nobody has signed up with this code yet. Deleting it cannot be undone. To stop it for now and keep it, switch it off instead."
            confirmLabel="Delete"
            onConfirm={onDelete}
          >
            <Trash2 aria-hidden="true" />
            Delete
          </ConfirmButton>
        )}
      </div>
    </div>
  );
}

function CodeForm({
  code,
  onSubmit,
}: {
  code?: ReferralCode;
  onSubmit: (values: ReferralCodeValues) => Promise<unknown>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    setValue,
    control,
    formState: { errors, isSubmitting },
  } = useForm<ReferralCodeValues>({
    resolver: zodResolver(referralCodeSchema),
    defaultValues: valuesOf(code),
  });
  const type = useWatch({ control, name: "discount_type" });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    try {
      await onSubmit(values);
    } catch (error) {
      const placed = applyFieldErrors(error, setError, {
        code: "code",
        discount_type: "discount_type",
        discount_value: "discount_value",
        max_redemptions: "max_redemptions",
        starts_on: "starts_on",
        expires_on: "expires_on",
        note: "note",
      });
      if (!placed) setProblem(messageOf(error));
    }
  });

  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      {code ? (
        <Alert tone="info" live={false}>
          The code itself cannot change. Changes apply to people who sign up from now on:{" "}
          {code.redemptions > 0
            ? `the ${code.redemptions} who already used it keep the discount they signed up with.`
            : "nobody has used it yet."}
        </Alert>
      ) : (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <TextField
            id="referral-code"
            label="Code"
            hint="4 to 20 letters and numbers. Capitals or small letters are the same."
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={20}
            fieldClassName="sm:flex-1"
            className="font-mono tracking-wider uppercase"
            error={errors.code?.message}
            {...register("code")}
          />
          <Button
            variant="secondary"
            onClick={() =>
              setValue("code", generateCode(), { shouldValidate: true, shouldDirty: true })
            }
          >
            <Sparkles aria-hidden="true" />
            Generate
          </Button>
        </div>
      )}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <SelectField
          id="referral-type"
          label="Discount"
          error={errors.discount_type?.message}
          {...register("discount_type")}
        >
          <option value="percent">Percentage of the course fee</option>
          <option value="amount">Fixed amount in rupees</option>
        </SelectField>
        <TextField
          id="referral-value"
          label={type === "percent" ? "Percent off" : "Rupees off (₹)"}
          inputMode="decimal"
          autoComplete="off"
          placeholder={type === "percent" ? "10" : "500"}
          error={errors.discount_value?.message}
          {...register("discount_value")}
        />
      </div>
      <TextField
        id="referral-max"
        label="How many people can use it"
        optional
        hint="Empty means no limit."
        inputMode="numeric"
        autoComplete="off"
        error={errors.max_redemptions?.message}
        {...register("max_redemptions")}
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <TextField
          id="referral-starts"
          label="First day"
          optional
          type="date"
          error={errors.starts_on?.message}
          {...register("starts_on")}
        />
        <TextField
          id="referral-expires"
          label="Last day"
          optional
          type="date"
          hint="Empty means it does not expire."
          error={errors.expires_on?.message}
          {...register("expires_on")}
        />
      </div>
      <TextareaField
        id="referral-note"
        label="Note for the team"
        optional
        hint="Who the code is for, or where it was shared. Students never see this."
        rows={2}
        error={errors.note?.message}
        {...register("note")}
      />
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="secondary">Cancel</Button>
        </DialogClose>
        <Button type="submit" loading={isSubmitting}>
          {code ? "Save changes" : "Create code"}
        </Button>
      </div>
    </form>
  );
}

const PEOPLE_COLUMNS: Column<Redemption>[] = [
  {
    id: "name",
    header: "Name",
    primary: true,
    cell: (r) =>
      r.role === "student" ? (
        <Link
          href={`/admin/students/${r.user_id}`}
          className="text-accent font-semibold underline underline-offset-4"
        >
          {r.full_name || "No name given"}
        </Link>
      ) : (
        r.full_name || "No name given"
      ),
  },
  { id: "email", header: "Email", cell: (r) => <span className="break-all">{r.email}</span> },
  { id: "when", header: "Signed up", cell: (r) => formatDate(r.redeemed_at) },
  {
    id: "discount",
    header: "Discount",
    cell: (r) => (
      <span>
        {discountLabel(r.discount_type, r.discount_value)}
        <span className="text-muted"> · {redemptionOutcome(r, formatInr)}</span>
      </span>
    ),
  },
];

function PeopleList({ code }: { code: ReferralCode }) {
  const [page, setPage] = useState(1);
  const people = useQuery({
    queryKey: [...codesKey, code.id, "people", page],
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/referral-codes/{code_id}/redemptions", {
          params: {
            path: { code_id: code.id },
            query: { limit: PEOPLE_PAGE, offset: (page - 1) * PEOPLE_PAGE },
          },
        }),
      ),
    placeholderData: keepPreviousData,
  });
  return (
    <QueryState
      query={people}
      what="list of sign-ups"
      isEmpty={(data) => data.page.total === 0}
      empty={
        <p className="text-muted text-sm">
          Nobody has signed up with this code yet. Free accounts appear here after their first
          sign-in.
        </p>
      }
    >
      {(data) => (
        <div className="flex flex-col gap-3">
          <DataTable
            caption={`People who signed up with ${code.code}`}
            columns={PEOPLE_COLUMNS}
            rows={data.items}
            rowKey={(r) => r.user_id}
          />
          <Pagination page={page} pageSize={PEOPLE_PAGE} total={data.page.total} onPage={setPage} />
        </div>
      )}
    </QueryState>
  );
}
