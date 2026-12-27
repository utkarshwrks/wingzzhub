"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardPaste, Plus, SpellCheck } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Checkbox, Field, Textarea } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { QueryState } from "@/components/ui/query-state";
import { EmptyState } from "@/components/ui/state";
import { useToast } from "@/components/ui/toast";
import { LEVEL_LABEL, LEVELS } from "@/features/home/format";
import { api, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";

import { messageOf } from "../content/shared/api-errors";
import { SelectField, TextField } from "../content/shared/fields";
import { PublishBadge, PublishButton } from "../content/shared/publish";
import { FilterSelect } from "../filter-select";
import { SearchBox } from "../search-box";

import {
  DeleteButton,
  EditButton,
  FormButtons,
  PasteProblems,
  pasteProblems,
  Row,
  saveForm,
} from "./shared";

type Word = components["schemas"]["StaffWord"];
type PasteResult = components["schemas"]["PasteWordsResult"];
type Level = Word["level"];

export const PARTS_OF_SPEECH = [
  "noun",
  "verb",
  "adjective",
  "adverb",
  "phrase",
  "idiom",
  "other",
] as const;
const PAGE_SIZE = 50;
export const PASTE_EXAMPLE =
  "candid | adjective | honest and direct | She gave a candid answer. | basic";

/** Shape and friendly messages only. The API validates everything again. */
export const wordSchema = z.object({
  word: z.string().trim().min(1, "Enter the word.").max(60, "Keep the word under 60 characters."),
  part_of_speech: z.enum(PARTS_OF_SPEECH),
  meaning: z
    .string()
    .trim()
    .min(1, "Enter the meaning.")
    .max(300, "Keep the meaning under 300 characters."),
  example: z
    .string()
    .trim()
    .min(1, "Enter an example sentence.")
    .max(400, "Keep the example under 400 characters."),
  level: z.enum(LEVELS),
});
export type WordValues = z.infer<typeof wordSchema>;

/** What a pasted list did, in one sentence. */
export function pasteSummary(result: PasteResult): string {
  const skipped = result.duplicates.length;
  const count = result.dry_run ? result.parsed - skipped : result.added;
  const words = `${count} ${count === 1 ? "word" : "words"}`;
  const head = result.dry_run ? `${words} will be added.` : `${words} added.`;
  if (skipped === 0) return head;
  return `${head} ${skipped} already in the bank ${result.dry_run ? "will be" : "were"} left as ${skipped === 1 ? "it is" : "they are"}.`;
}

export function WordsScreen({ canDelete }: { canDelete: boolean }) {
  const client = useQueryClient();
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [level, setLevel] = useState<Level | "">("");
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<{ word: Word | null } | null>(null);
  const [pasting, setPasting] = useState(false);

  const query = useQuery({
    queryKey: ["staff", "words", search, level, page] as const,
    placeholderData: keepPreviousData,
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/words", {
          params: {
            query: {
              q: search || undefined,
              level: level || undefined,
              limit: PAGE_SIZE,
              offset: (page - 1) * PAGE_SIZE,
            },
          },
        }),
      ),
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["staff", "words"] });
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
  const path = (word: Word) => ({ params: { path: { word_id: word.id } } });

  const save = async (values: WordValues) => {
    const editing = form?.word ?? null;
    if (editing) {
      await unwrap(api.PATCH("/api/v1/staff/words/{word_id}", { ...path(editing), body: values }));
    } else {
      await unwrap(api.POST("/api/v1/staff/words", { body: { ...values, is_published: true } }));
    }
    await refresh();
    toast.success(editing ? "Saved." : `${values.word} was added.`);
    setForm(null);
  };

  const filtered = Boolean(search || level);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Word bank"
        description="Words for the weekly notice board and the Fun Fact games. Only published words are used."
        actions={
          <>
            <Button variant="secondary" onClick={() => setPasting(true)}>
              <ClipboardPaste aria-hidden="true" />
              Paste a list
            </Button>
            <Button onClick={() => setForm({ word: null })}>
              <Plus aria-hidden="true" />
              Add word
            </Button>
          </>
        }
      />
      <div className="flex flex-wrap items-end gap-3">
        <SearchBox
          id="word-search"
          label="Search words"
          placeholder="Search by word"
          value={search}
          onSearch={(text) => {
            setSearch(text);
            setPage(1);
          }}
          className="min-w-0 flex-1 basis-56"
        />
        <FilterSelect
          id="word-level"
          label="Level"
          value={level}
          onChange={(value) => {
            setLevel(value as Level | "");
            setPage(1);
          }}
        >
          <option value="">Any level</option>
          {LEVELS.map((l) => (
            <option key={l} value={l}>
              {LEVEL_LABEL[l]}
            </option>
          ))}
        </FilterSelect>
      </div>
      <QueryState
        query={query}
        what="words"
        isEmpty={(data) => data.items.length === 0}
        empty={
          <EmptyState
            icon={<SpellCheck aria-hidden="true" />}
            title={filtered ? "No words match" : "The word bank is empty"}
            description={
              filtered
                ? "Try another search or level."
                : "Add words one at a time, or paste a list. The games need at least four published words."
            }
          />
        }
      >
        {(data) => (
          <>
            <p className="text-muted text-sm" role="status">
              {data.page.total} {data.page.total === 1 ? "word" : "words"}
              {filtered ? " match" : ""} · {data.published_total} published in the bank
            </p>
            <ul className="flex flex-col gap-3">
              {data.items.map((word) => (
                <li key={word.id}>
                  <Row>
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="min-w-0 font-semibold break-words">{word.word}</p>
                      <span className="text-muted text-sm">{word.part_of_speech}</span>
                      <Badge>{LEVEL_LABEL[word.level]}</Badge>
                      <PublishBadge published={word.is_published} />
                      {word.board_count > 0 ? <Badge tone="info">On a board</Badge> : null}
                    </div>
                    <p className="mt-1 text-sm break-words">{word.meaning}</p>
                    <p className="text-muted mt-0.5 text-sm break-words italic">{word.example}</p>
                    {word.usable_in_fill_blank ? null : (
                      <p className="text-warning mt-1 text-sm">
                        The example does not use the word as written, so Fill the Blank skips it.
                      </p>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <EditButton name={word.word} onClick={() => setForm({ word })} />
                      <PublishButton
                        published={word.is_published}
                        name={word.word}
                        onToggle={(next) =>
                          void act(
                            () =>
                              unwrap(
                                api.PATCH("/api/v1/staff/words/{word_id}", {
                                  ...path(word),
                                  body: { is_published: next },
                                }),
                              ),
                            next ? "Published." : "Back to draft.",
                          ).catch(() => undefined)
                        }
                      />
                      <DeleteButton
                        canDelete={canDelete}
                        name={word.word}
                        what="word"
                        note="A word that is on a notice board cannot be deleted."
                        onDelete={() =>
                          act(
                            () => unwrap(api.DELETE("/api/v1/staff/words/{word_id}", path(word))),
                            `${word.word} was deleted.`,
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
          <DialogContent title={form.word ? "Edit word" : "Add word"}>
            <WordForm word={form.word ?? undefined} onSubmit={save} />
          </DialogContent>
        ) : null}
      </Dialog>
      <Dialog open={pasting} onOpenChange={setPasting}>
        {pasting ? (
          <DialogContent
            title="Paste a list of words"
            description="One word on each line. Words already in the bank are reported and never changed."
          >
            <PasteWords
              onAdded={async (result) => {
                await refresh();
                toast.success(pasteSummary(result));
                setPasting(false);
              }}
            />
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

function WordForm({
  word,
  onSubmit,
}: {
  word?: Word;
  onSubmit: (values: WordValues) => Promise<unknown>;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<WordValues>({
    resolver: zodResolver(wordSchema),
    defaultValues: {
      word: word?.word ?? "",
      part_of_speech: word?.part_of_speech ?? "noun",
      meaning: word?.meaning ?? "",
      example: word?.example ?? "",
      level: word?.level ?? "basic",
    },
  });
  const submit = handleSubmit((values) =>
    saveForm(() => onSubmit(values), setError, setProblem, {
      word: "word",
      part_of_speech: "part_of_speech",
      meaning: "meaning",
      example: "example",
      level: "level",
    }),
  );
  return (
    <form onSubmit={(event) => void submit(event)} noValidate className="flex flex-col gap-4">
      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      <TextField
        id="word-word"
        label="Word"
        autoComplete="off"
        autoCapitalize="none"
        error={errors.word?.message}
        {...register("word")}
      />
      <div className="grid grid-cols-2 gap-3">
        <SelectField
          id="word-pos"
          label="Part of speech"
          error={errors.part_of_speech?.message}
          {...register("part_of_speech")}
        >
          {PARTS_OF_SPEECH.map((part) => (
            <option key={part} value={part}>
              {part}
            </option>
          ))}
        </SelectField>
        <SelectField
          id="word-form-level"
          label="Level"
          error={errors.level?.message}
          {...register("level")}
        >
          {LEVELS.map((l) => (
            <option key={l} value={l}>
              {LEVEL_LABEL[l]}
            </option>
          ))}
        </SelectField>
      </div>
      <TextField
        id="word-meaning"
        label="Meaning"
        autoComplete="off"
        error={errors.meaning?.message}
        {...register("meaning")}
      />
      <TextField
        id="word-example"
        label="Example sentence"
        hint="Use the word exactly as written so Fill the Blank can use it."
        autoComplete="off"
        error={errors.example?.message}
        {...register("example")}
      />
      <FormButtons saving={isSubmitting} label={word ? "Save changes" : "Add word"} />
    </form>
  );
}

function PasteWords({ onAdded }: { onAdded: (result: PasteResult) => Promise<unknown> }) {
  const [text, setText] = useState("");
  const [publish, setPublish] = useState(true);
  const [checked, setChecked] = useState<PasteResult | null>(null);
  const [problem, setProblem] = useState<ReturnType<typeof pasteProblems> | null>(null);
  const [busy, setBusy] = useState(false);

  const send = async (dryRun: boolean) => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await unwrap(
        api.POST("/api/v1/staff/words/paste", {
          body: { text, dry_run: dryRun, is_published: publish },
        }),
      );
      if (dryRun) setChecked(result);
      else await onAdded(result);
    } catch (error) {
      setChecked(null);
      setProblem(pasteProblems(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void send(checked === null);
      }}
    >
      <Field
        id="paste-words"
        label="Words"
        hint={`word | part of speech | meaning | example | level. For example: ${PASTE_EXAMPLE}`}
      >
        <Textarea
          id="paste-words"
          rows={8}
          spellCheck={false}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setChecked(null);
          }}
        />
      </Field>
      <Checkbox
        label="Publish these words"
        description="Unticked, they are added as drafts."
        checked={publish}
        onChange={(event) => setPublish(event.target.checked)}
      />
      {problem ? <PasteProblems problem={problem} /> : null}
      {checked ? (
        <Alert tone="info" title={pasteSummary(checked)}>
          {checked.duplicates.length > 0 ? (
            <p className="text-sm break-words">Already there: {checked.duplicates.join(", ")}</p>
          ) : null}
        </Alert>
      ) : null}
      <div className="flex justify-end gap-2">
        <DialogClose asChild>
          <Button variant="secondary">Cancel</Button>
        </DialogClose>
        <Button type="submit" loading={busy} disabled={text.trim() === ""}>
          {checked ? "Add the words" : "Check the list"}
        </Button>
      </div>
    </form>
  );
}
