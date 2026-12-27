"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BriefcaseBusiness, FileText, Plus, Upload } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useForm, type DefaultValues, type FieldValues, type Path } from "react-hook-form";
import type { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { LinkTabs } from "@/components/ui/tabs";
import { useToast } from "@/components/ui/toast";
import { formatBytes } from "@/features/home/format";
import { api, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { uploadFile } from "@/lib/uploads/upload";

import { messageOf } from "../content/shared/api-errors";
import { TextField, TextareaField } from "../content/shared/fields";
import { PublishBadge, PublishButton } from "../content/shared/publish";
import { ReorderList } from "../content/shared/reorder-list";

import {
  caseStudyBody,
  caseStudySchema,
  MBA_LABEL,
  MBA_SECTIONS,
  mbaHref,
  pdfProblem,
  presentationBody,
  presentationSchema,
  presentationTopicBody,
  presentationTopicSchema,
  type MbaSection,
} from "./mba-forms";
import { DeleteButton, EditButton, FormButtons, Row, saveForm } from "./shared";

type CaseStudy = components["schemas"]["StaffCaseStudy"];
type Topic = components["schemas"]["StaffPresentationTopic"];
type Presentation = components["schemas"]["StaffPresentation"];
type Item = CaseStudy | Topic | Presentation;

const key = (section: MbaSection) => ["staff", "mba", section] as const;

/** Every row of one list. The three lists have their own typed routes. */
async function fetchItems(section: MbaSection): Promise<Item[]> {
  const params = { params: { query: { limit: 100 } } };
  if (section === "case-studies") {
    return (await unwrap(api.GET("/api/v1/staff/mba/case-studies", params))).items;
  }
  if (section === "presentation-topics") {
    return (await unwrap(api.GET("/api/v1/staff/mba/presentation-topics", params))).items;
  }
  return (await unwrap(api.GET("/api/v1/staff/mba/presentations", params))).items;
}

async function saveItem(section: MbaSection, id: string | null, values: unknown): Promise<unknown> {
  const item = { params: { path: { item_id: id ?? "" } } };
  if (section === "case-studies") {
    const body = caseStudyBody(caseStudySchema.parse(values));
    return id
      ? unwrap(api.PATCH("/api/v1/staff/mba/case-studies/{item_id}", { ...item, body }))
      : unwrap(
          api.POST("/api/v1/staff/mba/case-studies", { body: { ...body, is_published: false } }),
        );
  }
  if (section === "presentation-topics") {
    const body = presentationTopicBody(presentationTopicSchema.parse(values));
    return id
      ? unwrap(api.PATCH("/api/v1/staff/mba/presentation-topics/{item_id}", { ...item, body }))
      : unwrap(
          api.POST("/api/v1/staff/mba/presentation-topics", {
            body: { ...body, is_published: false },
          }),
        );
  }
  const body = presentationBody(presentationSchema.parse(values));
  return id
    ? unwrap(api.PATCH("/api/v1/staff/mba/presentations/{item_id}", { ...item, body }))
    : unwrap(
        api.POST("/api/v1/staff/mba/presentations", { body: { ...body, is_published: false } }),
      );
}

function setPublished(section: MbaSection, id: string, next: boolean): Promise<unknown> {
  const options = { params: { path: { item_id: id } }, body: { is_published: next } };
  if (section === "case-studies") {
    return unwrap(api.PATCH("/api/v1/staff/mba/case-studies/{item_id}", options));
  }
  if (section === "presentation-topics") {
    return unwrap(api.PATCH("/api/v1/staff/mba/presentation-topics/{item_id}", options));
  }
  return unwrap(api.PATCH("/api/v1/staff/mba/presentations/{item_id}", options));
}

/** Attach, replace or remove the PDF of a case study or a presentation. */
function PdfControl({
  section,
  item,
  onChanged,
}: {
  section: "case-studies" | "presentations";
  item: CaseStudy | Presentation;
  onChanged: () => Promise<unknown>;
}) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const path = { params: { path: { kind: section, item_id: item.id } } };

  const choose = async (file: File | undefined) => {
    if (!file) return;
    const refused = pdfProblem(file);
    if (refused) {
      setProblem(refused);
      return;
    }
    setProblem(null);
    setBusy(true);
    setPercent(0);
    try {
      const uploaded = await uploadFile(
        file,
        { purpose: "mba_document", itemId: item.id },
        { onProgress: (progress) => setPercent(progress.percent) },
      );
      await unwrap(
        api.PUT("/api/v1/staff/mba/{kind}/{item_id}/document", {
          ...path,
          body: { upload_id: uploaded.uploadId },
        }),
      );
      await onChanged();
      toast.success("The PDF was attached.");
    } catch (error) {
      setProblem(messageOf(error, "The PDF could not be uploaded. Check your connection."));
    } finally {
      setBusy(false);
      setPercent(null);
      if (input.current) input.current.value = "";
    }
  };

  const remove = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await unwrap(api.DELETE("/api/v1/staff/mba/{kind}/{item_id}/document", path));
      await onChanged();
      toast.success("The PDF was removed.");
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="border-border mt-3 border-t pt-3">
      <p className="flex flex-wrap items-center gap-2 text-sm">
        <FileText className="text-muted size-4" aria-hidden="true" />
        {item.has_pdf ? (
          <span className="min-w-0 break-all">
            {[item.pdf_name, formatBytes(item.pdf_size_bytes)].filter(Boolean).join(" · ")}
          </span>
        ) : (
          <span className="text-muted">No PDF attached</span>
        )}
      </p>
      <input
        ref={input}
        type="file"
        accept="application/pdf,.pdf"
        className="sr-only"
        tabIndex={-1}
        aria-label={`PDF for ${item.title}`}
        onChange={(event) => void choose(event.target.files?.[0])}
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          variant="secondary"
          loading={busy && percent !== null}
          disabled={busy}
          aria-label={`${item.has_pdf ? "Replace the PDF of" : "Attach a PDF to"} ${item.title}`}
          onClick={() => input.current?.click()}
        >
          <Upload aria-hidden="true" />
          {item.has_pdf ? "Replace PDF" : "Attach PDF"}
        </Button>
        {item.has_pdf ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            aria-label={`Remove the PDF of ${item.title}`}
            onClick={() => void remove()}
          >
            Remove PDF
          </Button>
        ) : null}
        {percent === null ? null : (
          <span role="status" className="text-muted text-sm tabular-nums">
            Uploading… {percent}%
          </span>
        )}
      </div>
      {problem ? (
        <p role="alert" className="text-danger mt-1.5 text-sm">
          {problem}
        </p>
      ) : null}
    </div>
  );
}

function meta(section: MbaSection, item: Item): ReactNode {
  if (section === "case-studies") {
    const study = item as CaseStudy;
    return (
      <>
        <Badge>{study.topic}</Badge>
        <p className="mt-1 line-clamp-2 w-full text-sm break-words">{study.summary}</p>
        {study.body === null && !study.has_pdf ? (
          <p className="text-warning w-full text-sm">
            Add the case text or attach a PDF before publishing.
          </p>
        ) : null}
      </>
    );
  }
  if (section === "presentation-topics") {
    const topic = item as Topic;
    return (
      <>
        <Badge>{topic.category}</Badge>
        {topic.suggested_minutes ? <Badge tone="info">{topic.suggested_minutes} min</Badge> : null}
        <p className="mt-1 line-clamp-2 w-full text-sm break-words">{topic.brief}</p>
      </>
    );
  }
  const deck = item as Presentation;
  return (
    <>
      {deck.slides_url ? <Badge tone="info">Has a link</Badge> : null}
      <p className="mt-1 line-clamp-2 w-full text-sm break-words">{deck.what_works}</p>
    </>
  );
}

export function MbaScreen({ section, canDelete }: { section: MbaSection; canDelete: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState<{ item: Item | null } | null>(null);
  const label = MBA_LABEL[section];

  const query = useQuery({ queryKey: key(section), queryFn: () => fetchItems(section) });
  const refresh = () => client.invalidateQueries({ queryKey: key(section) });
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

  const save = async (values: unknown) => {
    const editing = form?.item ?? null;
    await saveItem(section, editing?.id ?? null, values);
    await refresh();
    toast.success(editing ? "Saved." : `The ${label.one} was added as a draft.`);
    setForm(null);
  };

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="MBA corner"
        description="Case studies, presentation topics and effective presentations for MBA students. Who can open the corner is set under Access."
        actions={
          <Button onClick={() => setForm({ item: null })}>
            <Plus aria-hidden="true" />
            Add {label.one}
          </Button>
        }
      />
      <LinkTabs
        label="MBA corner lists"
        current={mbaHref(section)}
        tabs={MBA_SECTIONS.map((s) => ({ href: mbaHref(s), label: MBA_LABEL[s].many }))}
      />
      <QueryState
        query={query}
        what={label.many.toLowerCase()}
        isEmpty={(items) => items.length === 0}
        empty={
          <EmptyState
            icon={<BriefcaseBusiness aria-hidden="true" />}
            title={`No ${label.many.toLowerCase()} yet`}
            description="What you add starts as a draft. Students see it once you publish it."
            action={<Button onClick={() => setForm({ item: null })}>Add {label.one}</Button>}
          />
        }
      >
        {(items) => (
          <ReorderList
            label={label.many}
            items={items}
            getId={(item) => item.id}
            getName={(item) => item.title}
            onReorder={(ids) =>
              void act(
                () =>
                  unwrap(
                    api.PUT("/api/v1/staff/mba/{kind}/order", {
                      params: { path: { kind: section } },
                      body: { ids },
                    }),
                  ),
                "Order saved.",
              ).catch(() => undefined)
            }
            className="gap-3"
          >
            {(item) => (
              <Row>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 font-semibold break-words">{item.title}</p>
                  <PublishBadge published={item.is_published} />
                  {meta(section, item)}
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <EditButton name={item.title} onClick={() => setForm({ item })} />
                  <PublishButton
                    published={item.is_published}
                    name={item.title}
                    onToggle={(next) =>
                      void act(
                        () => setPublished(section, item.id, next),
                        next ? "Published." : "Back to draft.",
                      ).catch(() => undefined)
                    }
                  />
                  <DeleteButton
                    canDelete={canDelete}
                    name={item.title}
                    what={label.one}
                    onDelete={() =>
                      act(
                        () =>
                          unwrap(
                            api.DELETE("/api/v1/staff/mba/{kind}/{item_id}", {
                              params: { path: { kind: section, item_id: item.id } },
                            }),
                          ),
                        "Deleted.",
                      )
                    }
                  />
                </div>
                {section === "presentation-topics" ? null : (
                  <PdfControl
                    section={section}
                    item={item as CaseStudy | Presentation}
                    onChanged={refresh}
                  />
                )}
              </Row>
            )}
          </ReorderList>
        )}
      </QueryState>

      <Dialog open={form !== null} onOpenChange={(open) => (open ? undefined : setForm(null))}>
        {form ? (
          <DialogContent title={`${form.item ? "Edit" : "Add"} ${label.one}`}>
            {section === "case-studies" ? (
              <CaseStudyForm item={form.item as CaseStudy | null} onSubmit={save} />
            ) : section === "presentation-topics" ? (
              <TopicForm item={form.item as Topic | null} onSubmit={save} />
            ) : (
              <PresentationForm item={form.item as Presentation | null} onSubmit={save} />
            )}
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

/** The plumbing the three forms share: zod, the API's field errors, the buttons. */
function useMbaForm<S extends z.ZodType<FieldValues, FieldValues>>(
  schema: S,
  defaultValues: DefaultValues<z.input<S>>,
  onSubmit: (values: unknown) => Promise<unknown>,
) {
  const [problem, setProblem] = useState<string | null>(null);
  const form = useForm<z.input<S>, unknown, z.output<S>>({
    resolver: zodResolver(schema),
    defaultValues,
  });
  const fields = Object.fromEntries(
    Object.keys(defaultValues as object).map((name) => [name, name]),
  ) as Record<string, Path<z.input<S>>>;
  const submit = form.handleSubmit((values) =>
    saveForm(() => onSubmit(values), form.setError, setProblem, fields),
  );
  return { ...form, problem, submit };
}

type FormProps<T> = { item: T | null; onSubmit: (values: unknown) => Promise<unknown> };

function CaseStudyForm({ item, onSubmit }: FormProps<CaseStudy>) {
  const { register, submit, problem, formState } = useMbaForm(
    caseStudySchema,
    {
      title: item?.title ?? "",
      topic: item?.topic ?? "",
      summary: item?.summary ?? "",
      body: item?.body ?? "",
      questions: item?.questions.join("\n") ?? "",
    },
    onSubmit,
  );
  const { errors, isSubmitting } = formState;
  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <TextField
        id="case-title"
        label="Title"
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      <TextField
        id="case-topic"
        label="Topic tag"
        hint="For example Strategy, Marketing, Operations."
        autoComplete="off"
        error={errors.topic?.message}
        {...register("topic")}
      />
      <TextareaField
        id="case-summary"
        label="Summary"
        rows={3}
        error={errors.summary?.message}
        {...register("summary")}
      />
      <TextareaField
        id="case-body"
        label="The case"
        optional
        hint="Plain text. Leave it empty if the case is a PDF you attach after saving."
        rows={10}
        error={errors.body?.message}
        {...register("body")}
      />
      <TextareaField
        id="case-questions"
        label="Discussion questions"
        optional
        hint="Up to ten, one on each line."
        rows={4}
        error={errors.questions?.message}
        {...register("questions")}
      />
      <FormButtons saving={isSubmitting} label={item ? "Save changes" : "Add case study"} />
    </form>
  );
}

function TopicForm({ item, onSubmit }: FormProps<Topic>) {
  const { register, submit, problem, formState } = useMbaForm(
    presentationTopicSchema,
    {
      title: item?.title ?? "",
      category: item?.category ?? "",
      brief: item?.brief ?? "",
      points: item?.points.join("\n") ?? "",
      suggested_minutes: item?.suggested_minutes ? String(item.suggested_minutes) : "",
    },
    onSubmit,
  );
  const { errors, isSubmitting } = formState;
  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <TextField
        id="topic-title"
        label="Title"
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          id="topic-category"
          label="Category"
          autoComplete="off"
          error={errors.category?.message}
          {...register("category")}
        />
        <TextField
          id="topic-minutes"
          label="Suggested length (minutes)"
          optional
          inputMode="numeric"
          autoComplete="off"
          error={errors.suggested_minutes?.message}
          {...register("suggested_minutes")}
        />
      </div>
      <TextareaField
        id="topic-brief"
        label="Brief"
        rows={4}
        error={errors.brief?.message}
        {...register("brief")}
      />
      <TextareaField
        id="topic-points"
        label="Points to cover"
        optional
        hint="Up to eight, one on each line."
        rows={4}
        error={errors.points?.message}
        {...register("points")}
      />
      <FormButtons saving={isSubmitting} label={item ? "Save changes" : "Add topic"} />
    </form>
  );
}

function PresentationForm({ item, onSubmit }: FormProps<Presentation>) {
  const { register, submit, problem, formState } = useMbaForm(
    presentationSchema,
    {
      title: item?.title ?? "",
      what_works: item?.what_works ?? "",
      tips: item?.tips.join("\n") ?? "",
      slides_url: item?.slides_url ?? "",
    },
    onSubmit,
  );
  const { errors, isSubmitting } = formState;
  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <TextField
        id="deck-title"
        label="Title"
        autoComplete="off"
        error={errors.title?.message}
        {...register("title")}
      />
      <TextareaField
        id="deck-works"
        label="What makes it effective"
        rows={5}
        error={errors.what_works?.message}
        {...register("what_works")}
      />
      <TextareaField
        id="deck-tips"
        label="Tips"
        optional
        hint="Up to eight, one on each line."
        rows={4}
        error={errors.tips?.message}
        {...register("tips")}
      />
      <TextField
        id="deck-url"
        label="Link to the slides"
        optional
        type="url"
        inputMode="url"
        placeholder="https://"
        hint="Only an https link. You can also attach a PDF after saving."
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        error={errors.slides_url?.message}
        {...register("slides_url")}
      />
      <FormButtons saving={isSubmitting} label={item ? "Save changes" : "Add presentation"} />
    </form>
  );
}
