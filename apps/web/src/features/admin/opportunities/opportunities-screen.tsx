"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Handshake, Plus, RefreshCw } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Checkbox } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { useToast } from "@/components/ui/toast";
import { api, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { cn } from "@/lib/utils";

import { messageOf } from "../content/shared/api-errors";
import { SelectField, TextField, TextareaField } from "../content/shared/fields";
import { PublishBadge, PublishButton } from "../content/shared/publish";
import { formatDateTime } from "../format";
import { SearchBox } from "../search-box";
import { DeleteButton, EditButton, FormButtons, Row, saveForm } from "../weekly/shared";

import {
  bodyOf,
  KIND_LABEL,
  KINDS,
  LEVEL_LABEL,
  LEVELS,
  openingSchema,
  syncProblem,
  valuesOf,
  type Opening,
  type OpeningValues,
} from "./forms";

type Listing = components["schemas"]["AdminListing"];
type View = "openings" | "sources" | "listings";

const PAGE_SIZE = 25;
const CLOSED_REASON: Record<string, string> = {
  gone: "no longer at the source",
  old: "older than 45 days",
  closing_date: "closing date passed",
  staff: "closed by staff",
  cap: "over the limit on open listings",
};

/**
 * Academy openings for all staff; the outside sources and their listings for
 * admins. Every listing students see is either posted here by staff or
 * comes from an official source. None is invented.
 */
export function OpportunitiesScreen({ isAdmin }: { isAdmin: boolean }) {
  const [view, setView] = useState<View>("openings");
  const views: { key: View; label: string }[] = [
    { key: "openings", label: "Academy openings" },
    ...(isAdmin
      ? ([
          { key: "sources", label: "Sources and sync" },
          { key: "listings", label: "All listings" },
        ] as const)
      : []),
  ];
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Internships and jobs"
        description="Openings the academy posts itself, and the official sources that real listings are fetched from. Students see open, published listings only."
      />
      {views.length > 1 ? (
        <div role="group" aria-label="Sections" className="flex flex-wrap gap-2">
          {views.map((item) => (
            <button
              key={item.key}
              type="button"
              aria-pressed={view === item.key}
              onClick={() => setView(item.key)}
              className={cn(
                "border-border-strong bg-surface min-h-11 rounded-full border px-4 text-sm font-semibold",
                view === item.key && "border-accent bg-accent-soft text-on-accent-soft",
              )}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
      {view === "openings" ? <Openings canDelete={isAdmin} /> : null}
      {view === "sources" && isAdmin ? <Sources /> : null}
      {view === "listings" && isAdmin ? <Listings /> : null}
    </div>
  );
}

function Openings({ canDelete }: { canDelete: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<{ opening: Opening | null } | null>(null);

  const query = useQuery({
    queryKey: ["staff", "openings", search, page] as const,
    placeholderData: keepPreviousData,
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/opportunities/openings", {
          params: {
            query: { q: search || undefined, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
          },
        }),
      ),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["staff", "openings"] });
  const path = (opening: Opening) => ({ params: { path: { opening_id: opening.id } } });
  const act = async (run: () => Promise<unknown>, done: string) => {
    try {
      await run();
      await refresh();
      toast.success(done);
    } catch (error) {
      toast.error(messageOf(error));
      throw error;
    }
  };
  const patch = (opening: Opening, body: components["schemas"]["UpdateOpening"], done: string) =>
    void act(
      () =>
        unwrap(
          api.PATCH("/api/v1/staff/opportunities/openings/{opening_id}", {
            ...path(opening),
            body,
          }),
        ),
      done,
    ).catch(() => undefined);

  const save = async (values: OpeningValues) => {
    const editing = form?.opening ?? null;
    if (editing) {
      await unwrap(
        api.PATCH("/api/v1/staff/opportunities/openings/{opening_id}", {
          ...path(editing),
          body: bodyOf(values),
        }),
      );
    } else {
      await unwrap(
        api.POST("/api/v1/staff/opportunities/openings", {
          body: { ...bodyOf(values), is_published: false },
        }),
      );
    }
    await refresh();
    toast.success(editing ? "Saved." : "The opening was added as a draft.");
    setForm(null);
  };

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <SearchBox
          id="opening-search"
          label="Search openings"
          placeholder="Search by title or company"
          value={search}
          onSearch={(text) => {
            setSearch(text);
            setPage(1);
          }}
          className="max-w-md grow"
        />
        <Button onClick={() => setForm({ opening: null })}>
          <Plus aria-hidden="true" />
          Add opening
        </Button>
      </div>
      <QueryState
        query={query}
        what="the openings"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<Handshake aria-hidden="true" />}
            title={search ? "No openings match your search" : "No academy openings yet"}
            description={
              search
                ? "Try a different word."
                : "Add an internship or job a company has shared with the academy. Post real openings only."
            }
          />
        }
      >
        {(data) => (
          <>
            <ul className="flex flex-col gap-3">
              {data.items.map((opening) => (
                <li key={opening.id}>
                  <Row>
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 font-semibold break-words">{opening.title}</p>
                      <PublishBadge published={opening.is_published} />
                      {opening.status === "closed" ? <Badge tone="warning">Closed</Badge> : null}
                      {opening.is_hidden ? <Badge tone="danger">Hidden by an admin</Badge> : null}
                      {opening.is_live ? <Badge tone="success">Students can see it</Badge> : null}
                    </div>
                    <p className="mt-1 text-sm break-words">
                      {opening.company} · {KIND_LABEL[opening.kind]} · {opening.location}
                      {opening.salary_text ? ` · ${opening.salary_text}` : ""}
                    </p>
                    <p className="text-muted mt-1 text-sm">
                      Closes {formatDateTime(opening.closes_at)}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <EditButton name={opening.title} onClick={() => setForm({ opening })} />
                      <PublishButton
                        published={opening.is_published}
                        name={opening.title}
                        onToggle={(next) =>
                          patch(
                            opening,
                            { is_published: next },
                            next ? "Published." : "Back to draft.",
                          )
                        }
                      />
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label={`${opening.status === "open" ? "Close" : "Reopen"} ${opening.title}`}
                        onClick={() =>
                          patch(
                            opening,
                            { closed: opening.status === "open" },
                            opening.status === "open" ? "Closed." : "Reopened.",
                          )
                        }
                      >
                        {opening.status === "open" ? "Close" : "Reopen"}
                      </Button>
                      <DeleteButton
                        canDelete={canDelete}
                        name={opening.title}
                        what="opening"
                        onDelete={() =>
                          act(
                            () =>
                              unwrap(
                                api.DELETE(
                                  "/api/v1/staff/opportunities/openings/{opening_id}",
                                  path(opening),
                                ),
                              ),
                            "The opening was deleted.",
                          )
                        }
                      />
                    </div>
                  </Row>
                </li>
              ))}
            </ul>
            <Pagination page={page} pageSize={PAGE_SIZE} total={data.page.total} onPage={setPage} />
          </>
        )}
      </QueryState>
      <Dialog open={form !== null} onOpenChange={(open) => (open ? undefined : setForm(null))}>
        {form ? (
          <DialogContent title={form.opening ? "Edit opening" : "Add opening"}>
            <OpeningForm opening={form.opening ?? undefined} onSubmit={save} />
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}

function OpeningForm({
  opening,
  onSubmit,
}: {
  opening?: Opening;
  onSubmit: (values: OpeningValues) => Promise<unknown>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<OpeningValues>({
    resolver: zodResolver(openingSchema),
    defaultValues: valuesOf(opening),
  });
  const submit = handleSubmit((values) =>
    saveForm(() => onSubmit(values), setError, setProblem, {
      title: "title",
      company: "company",
      kind: "kind",
      seniority: "level",
      location: "location",
      salary_text: "salary_text",
      skills: "skills",
      description: "description",
      apply_url: "apply_url",
      apply_email: "apply_email",
      closes_at: "closes_on",
    }),
  );
  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <TextField
        id="o-title"
        label="Title"
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      <TextField
        id="o-company"
        label="Company"
        autoComplete="off"
        error={errors.company?.message}
        {...register("company")}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField id="o-kind" label="Type" error={errors.kind?.message} {...register("kind")}>
          {KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {KIND_LABEL[kind]}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="o-level"
          label="Level"
          error={errors.level?.message}
          {...register("level")}
        >
          {LEVELS.map((level) => (
            <option key={level} value={level}>
              {LEVEL_LABEL[level]}
            </option>
          ))}
        </SelectField>
      </div>
      <TextField
        id="o-location"
        label="Location"
        hint="The city, or Remote."
        autoComplete="off"
        error={errors.location?.message}
        {...register("location")}
      />
      <Checkbox label="This can be done remotely" {...register("is_remote")} />
      <TextField
        id="o-salary"
        label="Stipend or salary"
        optional
        hint="As the company states it, for example Rs 10,000 a month."
        autoComplete="off"
        error={errors.salary_text?.message}
        {...register("salary_text")}
      />
      <TextField
        id="o-skills"
        label="Skills"
        optional
        hint="Separated by commas. Used for matching."
        autoComplete="off"
        error={errors.skills?.message}
        {...register("skills")}
      />
      <TextareaField
        id="o-description"
        label="Description"
        hint="Plain text. Used for matching and shown to students."
        rows={6}
        error={errors.description?.message}
        {...register("description")}
      />
      <TextField
        id="o-apply-url"
        label="Link to apply"
        optional
        hint="A full https:// link to the company's own page. Enter this or an email address."
        inputMode="url"
        autoComplete="off"
        error={errors.apply_url?.message}
        {...register("apply_url")}
      />
      <TextField
        id="o-apply-email"
        label="Email to apply to"
        optional
        inputMode="email"
        autoComplete="off"
        error={errors.apply_email?.message}
        {...register("apply_email")}
      />
      <TextField
        id="o-closes"
        label="Closing date"
        type="date"
        hint="The opening disappears from students after this day."
        error={errors.closes_on?.message}
        {...register("closes_on")}
      />
      <FormButtons saving={isSubmitting} label={opening ? "Save changes" : "Add opening"} />
    </form>
  );
}

function Sources() {
  const client = useQueryClient();
  const toast = useToast();
  const [syncing, setSyncing] = useState(false);
  const query = useQuery({
    queryKey: ["admin", "opportunities", "overview"] as const,
    queryFn: () => unwrap(api.GET("/api/v1/admin/opportunities/overview")),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["admin", "opportunities"] });

  async function syncNow() {
    setSyncing(true);
    try {
      const done = await unwrap(api.POST("/api/v1/admin/opportunities/sync"));
      await refresh();
      const failed = done.results.find((result) => result.status === "failed");
      const busy = done.results.find((result) => result.status === "busy");
      const added = done.results.reduce((sum, result) => sum + result.added, 0);
      const updated = done.results.reduce((sum, result) => sum + result.updated, 0);
      if (failed) toast.error(syncProblem(failed.error) ?? "The sync failed.");
      else if (busy) toast.success("A sync is already running. Look again in a minute.");
      else if (done.results.length === 0) toast.success("No source is switched on.");
      else toast.success(`Synced: ${added} added, ${updated} updated.`);
    } catch (error) {
      toast.error(messageOf(error));
    } finally {
      setSyncing(false);
    }
  }

  async function enable(key: string, next: boolean) {
    try {
      await unwrap(
        api.PUT("/api/v1/admin/opportunities/sources/{source_key}", {
          params: { path: { source_key: key } },
          body: { is_enabled: next },
        }),
      );
      await refresh();
      toast.success(next ? "Switched on." : "Switched off.");
    } catch (error) {
      toast.error(messageOf(error));
    }
  }

  return (
    <QueryState query={query} what="the job sources">
      {(data) => (
        <div className="flex flex-col gap-4">
          {!data.worker_configured ? (
            <Alert tone="warning" title="The scheduled sync is not set up">
              Listings are refreshed only when you press Sync now, and uploaded resumes are not
              read. Set JOBS_WORKER_KEY on the API host (see the deployment guide).
            </Alert>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm">
              {data.live} listings shown to students · {data.open} open of at most {data.max_open} ·{" "}
              {data.profiles_in_use} of {data.profiles} career profiles in use
              {data.waiting_for_index > 0
                ? ` · ${data.waiting_for_index} waiting to be indexed`
                : ""}
              {data.readings_waiting > 0
                ? ` · ${data.readings_waiting} resumes waiting to be read`
                : ""}
            </p>
            <Button variant="secondary" loading={syncing} onClick={() => void syncNow()}>
              <RefreshCw aria-hidden="true" />
              Sync now
            </Button>
          </div>
          <ul className="flex flex-col gap-3">
            {data.sources.map((source) => {
              const problem = syncProblem(source.last_error);
              const slot = source.key === "adzuna";
              return (
                <li key={source.key}>
                  <Row>
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="font-semibold">{source.name}</p>
                      <Badge tone={source.is_enabled ? "success" : "neutral"}>
                        {source.is_enabled ? "On" : "Off"}
                      </Badge>
                      <Badge>{source.open} open</Badge>
                      {source.hidden > 0 ? (
                        <Badge tone="warning">{source.hidden} hidden</Badge>
                      ) : null}
                    </div>
                    {slot ? (
                      <p className="text-muted mt-1 text-sm">
                        An empty slot for one more official jobs API. It stays off until the
                        provider&apos;s terms are checked and its keys are added (see the AI and
                        search guide).
                      </p>
                    ) : source.key === "academy" ? (
                      <p className="text-muted mt-1 text-sm">
                        Openings staff post under Academy openings. Switched off, students stop
                        seeing them.
                      </p>
                    ) : (
                      <p className="text-muted mt-1 text-sm">
                        {source.last_ok_at
                          ? `Last good sync ${formatDateTime(source.last_ok_at)}: ${source.last_added} added, ${source.last_updated} updated, ${source.last_closed} closed, ${source.last_rejected} rejected.`
                          : "Not synced yet."}
                      </p>
                    )}
                    {problem ? (
                      <Alert tone="warning" className="mt-2" live={false}>
                        {problem} Last tried {formatDateTime(source.last_finished_at)}.
                      </Alert>
                    ) : null}
                    {slot ? null : (
                      <div className="mt-3">
                        <Button
                          size="sm"
                          variant="secondary"
                          aria-label={`Switch ${source.is_enabled ? "off" : "on"} ${source.name}`}
                          onClick={() => void enable(source.key, !source.is_enabled)}
                        >
                          {source.is_enabled ? "Switch off" : "Switch on"}
                        </Button>
                      </div>
                    )}
                  </Row>
                </li>
              );
            })}
          </ul>
          {data.runs.length > 0 ? (
            <div>
              <h2 className="font-semibold">Recent runs</h2>
              <ul className="mt-2 flex flex-col gap-1 text-sm">
                {data.runs.slice(0, 10).map((run) => (
                  <li key={`${run.source}-${run.finished_at}`} className="break-words">
                    {formatDateTime(run.finished_at)} · {run.source} ·{" "}
                    {run.ok
                      ? `${run.added} added, ${run.updated} updated, ${run.closed} closed, ${run.rejected} rejected`
                      : (syncProblem(run.error) ?? "failed")}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      )}
    </QueryState>
  );
}

function Listings() {
  const client = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [hiddenOnly, setHiddenOnly] = useState(false);
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: ["admin", "opportunities", "listings", search, hiddenOnly, page] as const,
    placeholderData: keepPreviousData,
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/admin/opportunities/listings", {
          params: {
            query: {
              q: search || undefined,
              hidden: hiddenOnly ? true : undefined,
              limit: PAGE_SIZE,
              offset: (page - 1) * PAGE_SIZE,
            },
          },
        }),
      ),
  });

  async function hide(listing: Listing, next: boolean) {
    try {
      await unwrap(
        api.PUT("/api/v1/admin/opportunities/listings/{job_id}/hidden", {
          params: { path: { job_id: listing.id } },
          body: { hidden: next },
        }),
      );
      await client.invalidateQueries({ queryKey: ["admin", "opportunities"] });
      toast.success(next ? "Hidden from students." : "Shown to students again.");
    } catch (error) {
      toast.error(messageOf(error));
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-end gap-4">
        <SearchBox
          id="listing-search"
          label="Search listings"
          placeholder="Search by title or company"
          value={search}
          onSearch={(text) => {
            setSearch(text);
            setPage(1);
          }}
          className="max-w-md grow"
        />
        <Checkbox
          label="Hidden only"
          checked={hiddenOnly}
          onChange={(event) => {
            setHiddenOnly(event.target.checked);
            setPage(1);
          }}
        />
      </div>
      <QueryState
        query={query}
        what="the listings"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<Handshake aria-hidden="true" />}
            title={search || hiddenOnly ? "No listings match" : "No listings yet"}
            description={
              search || hiddenOnly
                ? "Try a different search."
                : "Listings appear after the first sync, or when staff post an opening."
            }
          />
        }
      >
        {(data) => (
          <>
            <ul className="flex flex-col gap-3">
              {data.items.map((listing) => (
                <li key={listing.id}>
                  <Row>
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 font-semibold break-words">{listing.title}</p>
                      <Badge>{listing.source}</Badge>
                      {listing.is_live ? <Badge tone="success">Shown</Badge> : null}
                      {listing.is_hidden ? <Badge tone="danger">Hidden</Badge> : null}
                      {listing.is_duplicate ? <Badge>Duplicate</Badge> : null}
                      {listing.status === "closed" ? (
                        <Badge tone="warning">
                          Closed
                          {listing.closed_reason && CLOSED_REASON[listing.closed_reason]
                            ? `: ${CLOSED_REASON[listing.closed_reason]}`
                            : ""}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mt-1 text-sm break-words">
                      {listing.company} · {listing.location || "Location not stated"}
                    </p>
                    <p className="text-muted mt-1 text-sm">
                      Posted {formatDateTime(listing.posted_at)} · last confirmed{" "}
                      {formatDateTime(listing.last_confirmed_at)}
                    </p>
                    <div className="mt-3">
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label={`${listing.is_hidden ? "Show" : "Hide"} ${listing.title}`}
                        onClick={() => void hide(listing, !listing.is_hidden)}
                      >
                        {listing.is_hidden ? "Show to students" : "Hide from students"}
                      </Button>
                    </div>
                  </Row>
                </li>
              ))}
            </ul>
            <Pagination page={page} pageSize={PAGE_SIZE} total={data.page.total} onPage={setPage} />
          </>
        )}
      </QueryState>
    </>
  );
}
