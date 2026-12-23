"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { QueryState } from "@/components/ui/query-state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { useSingleMutation } from "@/lib/use-single-mutation";

import { formatDateTime } from "../format";
import type { Schemas } from "../queries";

import { checkSettingValue, settingTitle, withUnit, type Setting } from "./validation";

export const settingsKey = ["admin", "settings"] as const;

/** Why the API refused a value, in words for the field. */
export function settingProblem(error: unknown, setting: Setting): string {
  if (error instanceof ApiError) {
    if (error.kind === "invalid") {
      return `That value was refused. Enter a whole number from ${setting.min_value} to ${setting.max_value}.`;
    }
    if (error.kind === "not_found") return "This setting no longer exists. Reload the page.";
    if (!error.retryable) return error.message;
  }
  return "We could not save that. Check your connection and try again.";
}

/** One setting: what it does, its value and range, and an inline editor. */
export function SettingRow({ setting }: { setting: Setting }) {
  const toast = useToast();
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [touched, setTouched] = useState(false);
  const inputId = `setting-${setting.key}`;
  const check = checkSettingValue(text, setting);

  const save = useSingleMutation({
    mutationFn: (value: number) =>
      unwrap(
        api.PUT("/api/v1/admin/settings/{key}", {
          params: { path: { key: setting.key } },
          body: { value },
        }),
      ),
    onSuccess: (saved) => {
      client.setQueryData<Schemas["SettingList"]>(settingsKey, (list) =>
        list ? { ...list, items: list.items.map((s) => (s.key === saved.key ? saved : s)) } : list,
      );
      setEditing(false);
      toast.success(`Saved: ${withUnit(saved.value, saved.unit)}. It applies from now on.`);
    },
  });

  const error =
    touched && !check.ok
      ? check.message
      : save.isError
        ? settingProblem(save.error, setting)
        : undefined;
  const range = `Allowed: ${setting.min_value} to ${withUnit(setting.max_value, setting.unit)}`;

  function open() {
    setText(String(setting.value));
    setTouched(false);
    save.reset();
    setEditing(true);
  }

  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <h3 className="font-semibold">{settingTitle(setting.key)}</h3>
        <p className="text-sm break-words">{setting.description}</p>
        <p className="text-muted mt-1 text-xs">
          {range}
          {" · "}
          {setting.updated_by_name
            ? `Saved by ${setting.updated_by_name}, ${formatDateTime(setting.updated_at)}`
            : `Not changed yet (set ${formatDateTime(setting.updated_at)})`}
        </p>
      </div>

      {editing ? (
        <form
          noValidate
          className="flex shrink-0 flex-col gap-1.5 sm:w-72"
          onSubmit={(event) => {
            event.preventDefault();
            setTouched(true);
            if (!check.ok) {
              document.getElementById(inputId)?.focus();
              return;
            }
            if (check.value === setting.value) {
              setEditing(false);
              return;
            }
            save.mutate(check.value);
          }}
        >
          <label htmlFor={inputId} className="text-sm font-medium">
            New value{setting.unit ? ` (${setting.unit})` : ""}
          </label>
          <div className="flex gap-2">
            <Input
              id={inputId}
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setTouched(true);
              }}
              aria-invalid={error ? true : undefined}
              aria-describedby={`${inputId}-note`}
              className="w-28 tabular-nums"
            />
            <Button type="submit" loading={save.isPending}>
              Save
            </Button>
            <Button variant="ghost" disabled={save.isPending} onClick={() => setEditing(false)}>
              Cancel
            </Button>
          </div>
          <p
            id={`${inputId}-note`}
            role={error ? "alert" : undefined}
            className={error ? "text-danger text-sm font-medium" : "text-muted text-sm"}
          >
            {error ?? range}
          </p>
        </form>
      ) : (
        <div className="flex shrink-0 items-center gap-3 sm:w-72 sm:justify-end">
          <p className="text-lg font-semibold tabular-nums">
            {withUnit(setting.value, setting.unit)}
          </p>
          <Button
            variant="secondary"
            size="sm"
            className="h-11"
            aria-label={`Change, ${settingTitle(setting.key)}`}
            onClick={open}
          >
            <Pencil aria-hidden="true" />
            Change
          </Button>
        </div>
      )}
    </li>
  );
}

/** The numbers an admin may tune. Each change takes effect at once. */
export function SettingsScreen() {
  const settings = useQuery({
    queryKey: settingsKey,
    queryFn: () => unwrap(api.GET("/api/v1/admin/settings")),
  });
  return (
    <section aria-labelledby="settings-limits" className="flex flex-col gap-3">
      <h2 id="settings-limits" className="text-lg font-semibold">
        Limits
      </h2>
      <p className="text-muted text-sm">
        A change applies to the next booking or practice session. Every change is in the audit log.
      </p>
      <QueryState
        query={settings}
        what="list of settings"
        isEmpty={(data) => data.items.length === 0}
        empty={<p className="text-muted">There are no settings to change.</p>}
      >
        {(data) => (
          <ul className="border-border divide-border bg-surface divide-y rounded-lg border">
            {data.items.map((setting) => (
              <SettingRow key={setting.key} setting={setting} />
            ))}
          </ul>
        )}
      </QueryState>
    </section>
  );
}
