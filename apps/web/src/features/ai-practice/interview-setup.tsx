"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Play } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardBody } from "@/components/ui/card";
import { Field, fieldDescribedBy, Input, Select } from "@/components/ui/field";
import { QueryState } from "@/components/ui/query-state";

import {
  aiKeys,
  aiRetry,
  getInterviewOptions,
  startInterview,
  type AiStatus,
  type InterviewOptions,
  type StartInterview,
} from "./api";
import { AiGate, useAiProblems } from "./gate";
import { PrivacyNotice, ProblemAlert, usageFor, usageText, usedText } from "./parts";
import { useGuardedAction } from "./use-guarded-action";

const GENERAL = "";
const CUSTOM_COMPANY = "custom";

interface SetupValues {
  role: string;
  role_other: string;
  company: string;
  company_name: string;
}

export const ROLE_OTHER_MESSAGE = "Use a job title only, without names or numbers.";
export const COMPANY_NAME_MESSAGE = "Use a company name only, without personal names or numbers.";

const LABEL_CHARS = /^[A-Za-z0-9 &/+.-]+$/;
const LABEL_MAX_WORDS = 6;
const LABEL_MAX_DIGITS = 3;

/**
 * Whether a typed job role or company name has the plain shape the API asks
 * for: Latin letters, spaces and `& / + - .`, a few words, and digits only as
 * part of a short token such as "L2". This is a hint while typing. The API
 * checks again, and also refuses things only it can know (the student's own
 * name, wording that reads as an instruction); its message is then shown on
 * the field.
 */
export function isPlainLabel(text: string, maxChars: number): boolean {
  const cleaned = text.replace(/\s+/g, " ").trim();
  const digits = cleaned.replace(/\D/g, "").length;
  return (
    cleaned.length >= 2 &&
    cleaned.length <= maxChars &&
    LABEL_CHARS.test(cleaned) &&
    /[A-Za-z]{2}/.test(cleaned) &&
    cleaned.split(" ").length <= LABEL_MAX_WORDS &&
    !/\d{3,}/.test(cleaned) &&
    digits <= LABEL_MAX_DIGITS
  );
}

function setupSchema(options: InterviewOptions) {
  const label = (max: number, what: string, message: string) =>
    z
      .string()
      .trim()
      .min(2, `Enter ${what} (at least 2 characters).`)
      .max(max, `Use at most ${max} characters.`)
      .refine((value) => isPlainLabel(value, max), message);
  return z
    .object({
      role: z.string().min(1, "Choose a job role."),
      role_other: z.string(),
      company: z.string(),
      company_name: z.string(),
    })
    .superRefine((values, ctx) => {
      if (values.role === options.other_role_key) {
        const checked = label(
          options.other_max_chars,
          "the job role",
          ROLE_OTHER_MESSAGE,
        ).safeParse(values.role_other);
        if (!checked.success) {
          ctx.addIssue({
            code: "custom",
            path: ["role_other"],
            message: checked.error.issues[0]?.message ?? "Enter the job role.",
          });
        }
      }
      if (values.company === CUSTOM_COMPANY) {
        const checked = label(
          options.company_name_max_chars,
          "the company name",
          COMPANY_NAME_MESSAGE,
        ).safeParse(values.company_name);
        if (!checked.success) {
          ctx.addIssue({
            code: "custom",
            path: ["company_name"],
            message: checked.error.issues[0]?.message ?? "Enter the company name.",
          });
        }
      }
    });
}

/** The request body for the chosen role and company. */
export function startBody(values: SetupValues, options: InterviewOptions): StartInterview {
  const other = values.role === options.other_role_key;
  return {
    role: values.role,
    role_other: other ? values.role_other.trim() : null,
    company_id:
      values.company !== GENERAL && values.company !== CUSTOM_COMPANY ? values.company : null,
    company_name: values.company === CUSTOM_COMPANY ? values.company_name.trim() : null,
  };
}

function SetupForm({ status, options }: { status: AiStatus; options: InterviewOptions }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const action = useGuardedAction();
  const [leaving, setLeaving] = useState(false);
  const schema = useMemo(() => setupSchema(options), [options]);
  const {
    register,
    handleSubmit,
    control,
    setError,
    formState: { errors },
  } = useForm<SetupValues>({
    resolver: zodResolver(schema),
    defaultValues: { role: "", role_other: "", company: GENERAL, company_name: "" },
    mode: "onTouched",
  });

  const role = useWatch({ control, name: "role" });
  const company = useWatch({ control, name: "company" });
  const hasOther = options.roles.some((item) => item.key === options.other_role_key);
  const usage = usageFor(status, "mock_interview");
  const noneLeft = usage !== null && usage.remaining !== null && usage.remaining <= 0;

  // Field problems found by the API are shown on the field itself.
  const fields = action.problem?.fields;
  useEffect(() => {
    if (!fields) return;
    for (const name of ["role", "role_other", "company_name"] as const) {
      const message = fields[name];
      if (message) setError(name, { message });
    }
  }, [fields, setError]);

  const start = (values: SetupValues) =>
    action.run("start", async () => {
      const started = await startInterview(startBody(values, options));
      setLeaving(true);
      void queryClient.invalidateQueries({ queryKey: aiKeys.status });
      router.push(`/ai-practice/interview/${started.session_id}`);
    });

  const problem = action.problem;
  const showProblem =
    problem && !(problem.kind === "invalid" && Object.keys(problem.fields).length > 0);

  return (
    <form
      noValidate
      onSubmit={(event) => void handleSubmit(start)(event)}
      className="flex flex-col gap-5"
    >
      <PrivacyNotice />
      <Card>
        <CardBody className="flex flex-col gap-4">
          <p className="text-muted text-sm">
            The interviewer asks up to {status.limits.interview_max_questions} questions, one at a
            time. You can finish early and get feedback after your first answer.
          </p>
          <Field id="ai-role" label="Job role" error={errors.role?.message}>
            <Select
              id="ai-role"
              aria-invalid={errors.role ? true : undefined}
              aria-describedby={fieldDescribedBy("ai-role", undefined, errors.role?.message)}
              {...register("role")}
            >
              <option value="">Choose a role</option>
              {options.roles.map((item) => (
                <option key={item.key} value={item.key}>
                  {item.title}
                </option>
              ))}
              {hasOther ? null : <option value={options.other_role_key}>Other</option>}
            </Select>
          </Field>
          {role === options.other_role_key ? (
            <Field
              id="ai-role-other"
              label="Which role?"
              hint={`A job title only, for example "Customer support executive". No names or numbers. At most ${options.other_max_chars} characters.`}
              error={errors.role_other?.message}
            >
              <Input
                id="ai-role-other"
                maxLength={options.other_max_chars}
                autoComplete="off"
                aria-invalid={errors.role_other ? true : undefined}
                aria-describedby={fieldDescribedBy(
                  "ai-role-other",
                  "hint",
                  errors.role_other?.message,
                )}
                {...register("role_other")}
              />
            </Field>
          ) : null}
          <Field id="ai-company" label="Company" error={errors.company?.message}>
            <Select id="ai-company" {...register("company")}>
              <option value={GENERAL}>General (no particular company)</option>
              {options.companies.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
              <option value={CUSTOM_COMPANY}>Another company (type its name)</option>
            </Select>
          </Field>
          {company === CUSTOM_COMPANY ? (
            <Field
              id="ai-company-name"
              label="Company name"
              hint={`The company's name only. No personal names or numbers. At most ${options.company_name_max_chars} characters.`}
              error={errors.company_name?.message}
            >
              <Input
                id="ai-company-name"
                maxLength={options.company_name_max_chars}
                autoComplete="off"
                aria-invalid={errors.company_name ? true : undefined}
                aria-describedby={fieldDescribedBy(
                  "ai-company-name",
                  "hint",
                  errors.company_name?.message,
                )}
                {...register("company_name")}
              />
            </Field>
          ) : null}
        </CardBody>
      </Card>

      {noneLeft && !problem ? (
        <Alert tone="warning">
          You have used today&apos;s practice sessions. Come back tomorrow. {usedText(usage)}
        </Alert>
      ) : null}
      {showProblem ? (
        <ProblemAlert
          problem={problem}
          waitSeconds={action.waitSeconds}
          onRetry={action.retry}
          retrying={action.pending !== null}
        >
          {problem.kind === "daily_limit" ? <p>{usedText(usage)}</p> : null}
        </ProblemAlert>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          size="lg"
          loading={action.pending !== null || leaving}
          disabled={noneLeft || action.locked}
        >
          <Play aria-hidden="true" />
          Start interview
        </Button>
        <Button asChild variant="secondary" size="lg">
          <Link href="/ai-practice">Not now</Link>
        </Button>
        <p className="text-muted text-sm">{usageText(usage)}</p>
      </div>
    </form>
  );
}

function Setup({ status }: { status: AiStatus }) {
  const toProblem = useAiProblems();
  const options = useQuery({
    queryKey: aiKeys.options,
    queryFn: getInterviewOptions,
    retry: aiRetry,
  });
  const error = options.error;
  useEffect(() => {
    if (error) toProblem(error);
  }, [error, toProblem]);
  return (
    <QueryState query={options} what="interview setup">
      {(loaded) => <SetupForm status={status} options={loaded} />}
    </QueryState>
  );
}

export function InterviewSetupScreen() {
  return <AiGate>{(status) => <Setup status={status} />}</AiGate>;
}
