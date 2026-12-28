"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Megaphone, Plus, X } from "lucide-react";
import { useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { QueryState } from "@/components/ui/query-state";
import { useToast } from "@/components/ui/toast";
import { LEVEL_LABEL } from "@/features/home/format";
import { weekLabel } from "@/features/notice-board/week";
import { api, unwrap } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { formatDate } from "@/lib/utils";

import { messageOf } from "../content/shared/api-errors";
import { PublishBadge } from "../content/shared/publish";
import { SearchBox } from "../search-box";

import { addDays, BOARD_LIMITS, boardProblem, sameIds, type Picked } from "./board-logic";
import { DeleteButton } from "./shared";

type StaffBoard = components["schemas"]["StaffBoard"];
type Part = keyof typeof BOARD_LIMITS;

const boardsKey = ["staff", "notice-boards"] as const;
const PART_TITLE: Record<Part, string> = {
  topics: "GD topics",
  sets: "Reading sets",
  words: "Vocabulary",
};

function fromBoard(board: StaffBoard): Record<Part, Picked[]> {
  return {
    topics: board.gd_topics.map((t) => ({
      id: t.id,
      label: t.title,
      note: t.category,
      is_published: t.is_published,
    })),
    sets: board.rc_sets.map((s) => ({
      id: s.id,
      label: s.title,
      note: LEVEL_LABEL[s.level],
      is_published: s.is_published,
    })),
    words: board.words.map((w) => ({
      id: w.id,
      label: w.word,
      note: w.meaning,
      is_published: w.is_published,
    })),
  };
}

/** Published bank items matching a search, to add to one part of the board. */
async function search(part: Part, q: string): Promise<Picked[]> {
  const query = { q: q || undefined, published: true, limit: 20 };
  if (part === "topics") {
    const page = await unwrap(api.GET("/api/v1/staff/gd-topics", { params: { query } }));
    return page.items.map((t) => ({
      id: t.id,
      label: t.title,
      note: t.category,
      is_published: true,
    }));
  }
  if (part === "sets") {
    const page = await unwrap(
      api.GET("/api/v1/staff/practice-sets", { params: { query: { ...query, kind: "rc" } } }),
    );
    return page.items.map((s) => ({
      id: s.id,
      label: s.title,
      note: LEVEL_LABEL[s.level],
      is_published: true,
    }));
  }
  const page = await unwrap(api.GET("/api/v1/staff/words", { params: { query } }));
  return page.items.map((w) => ({ id: w.id, label: w.word, note: w.meaning, is_published: true }));
}

function Picker({
  part,
  picked,
  onChange,
}: {
  part: Part;
  picked: Picked[];
  onChange: (next: Picked[]) => void;
}) {
  const [q, setQ] = useState("");
  const { min, max, one } = BOARD_LIMITS[part];
  const results = useQuery({
    queryKey: ["staff", "board-picker", part, q] as const,
    queryFn: () => search(part, q),
  });
  const chosen = new Set(picked.map((item) => item.id));
  const full = picked.length >= max;
  const available = (results.data ?? []).filter((item) => !chosen.has(item.id));

  return (
    <Card className="p-4 sm:p-6">
      <h3 className="text-lg font-semibold">
        {PART_TITLE[part]}{" "}
        <span className="text-muted text-base font-normal">
          ({picked.length} chosen, {min} to {max} needed)
        </span>
      </h3>
      {picked.length === 0 ? (
        <p className="text-muted mt-2 text-sm">Nothing chosen yet.</p>
      ) : (
        <ol className="divide-border mt-1 divide-y">
          {picked.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-2 py-1.5">
              <span className="min-w-0">
                <span className="block font-medium break-words">
                  {item.label} {item.is_published ? null : <Badge tone="warning">Draft</Badge>}
                </span>
                {item.note ? (
                  <span className="text-muted block truncate text-sm">{item.note}</span>
                ) : null}
              </span>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`Remove ${item.label}`}
                onClick={() => onChange(picked.filter((p) => p.id !== item.id))}
              >
                <X aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ol>
      )}

      <div className="border-border mt-3 border-t pt-3">
        <SearchBox
          id={`board-${part}-search`}
          label={`Find a published ${one} to add`}
          placeholder="Search"
          value={q}
          onSearch={setQ}
        />
        {results.isError ? (
          <p role="alert" className="text-danger mt-2 text-sm">
            The list could not be loaded. Try the search again.
          </p>
        ) : available.length === 0 ? (
          <p className="text-muted mt-2 text-sm">
            {results.isPending
              ? "Loading…"
              : q
                ? "Nothing published matches."
                : `No more published ${one}s to add.`}
          </p>
        ) : (
          <ul className="mt-2 flex flex-col gap-1.5">
            {available.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-2">
                <span className="min-w-0">
                  <span className="block font-medium break-words">{item.label}</span>
                  {item.note ? (
                    <span className="text-muted block truncate text-sm">{item.note}</span>
                  ) : null}
                </span>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={full}
                  aria-label={`Add ${item.label}`}
                  onClick={() => onChange([...picked, item])}
                >
                  <Plus aria-hidden="true" />
                  Add
                </Button>
              </li>
            ))}
          </ul>
        )}
        {full ? <p className="text-muted mt-2 text-sm">This part is full.</p> : null}
      </div>
    </Card>
  );
}

function BoardEditor({
  board,
  canDelete,
  onChanged,
}: {
  board: StaffBoard;
  canDelete: boolean;
  onChanged: (board: StaffBoard | null) => void;
}) {
  const toast = useToast();
  const [picked, setPicked] = useState(() => fromBoard(board));
  const [busy, setBusy] = useState<"save" | "publish" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const path = { params: { path: { week_start: board.week_start } } };
  const dirty =
    !sameIds(picked.topics, board.gd_topics) ||
    !sameIds(picked.sets, board.rc_sets) ||
    !sameIds(picked.words, board.words);
  const notReady = boardProblem(picked);

  const run = async (what: "save" | "publish", action: () => Promise<StaffBoard>, done: string) => {
    setBusy(what);
    setProblem(null);
    try {
      const next = await action();
      setPicked(fromBoard(next));
      onChanged(next);
      toast.success(done);
    } catch (error) {
      setProblem(messageOf(error));
    } finally {
      setBusy(null);
    }
  };
  const save = () =>
    unwrap(
      api.PUT("/api/v1/staff/notice-boards/{week_start}", {
        ...path,
        body: {
          gd_topic_ids: picked.topics.map((p) => p.id),
          rc_set_ids: picked.sets.map((p) => p.id),
          word_ids: picked.words.map((p) => p.id),
        },
      }),
    );
  const setPublished = (next: boolean) =>
    unwrap(
      api.PUT("/api/v1/staff/notice-boards/{week_start}/published", {
        ...path,
        body: { is_published: next },
      }),
    );

  return (
    <section aria-labelledby="board-editor" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id="board-editor" className="text-xl font-semibold">
          {weekLabel(board.week_start)}
        </h2>
        {board.id ? <PublishBadge published={board.is_published} /> : <Badge>Not started</Badge>}
        {board.week_start === board.current_week ? <Badge tone="accent">This week</Badge> : null}
        {board.week_start > board.current_week ? <Badge tone="info">Upcoming</Badge> : null}
      </div>
      {board.is_published && board.week_start > board.current_week ? (
        <p className="text-muted text-sm">
          Published ahead of time: students will see it from {formatDate(board.week_start)}.
        </p>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-3">
        {(["topics", "sets", "words"] as const).map((part) => (
          <Picker
            key={part}
            part={part}
            picked={picked[part]}
            onChange={(next) => setPicked((current) => ({ ...current, [part]: next }))}
          />
        ))}
      </div>

      {problem ? <Alert tone="danger">{problem}</Alert> : null}
      {notReady && !board.is_published ? (
        <p className="text-muted text-sm" role="status">
          To publish: {notReady}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          loading={busy === "save"}
          disabled={!dirty || busy !== null}
          onClick={() => void run("save", save, "The board was saved.")}
        >
          Save
        </Button>
        {board.is_published ? (
          <Button
            variant="secondary"
            loading={busy === "publish"}
            disabled={busy !== null}
            onClick={() =>
              void run("publish", () => setPublished(false), "The board is a draft again.")
            }
          >
            Unpublish
          </Button>
        ) : (
          <Button
            variant="secondary"
            loading={busy === "publish"}
            disabled={busy !== null || notReady !== null}
            onClick={() =>
              void run(
                "publish",
                async () => {
                  if (dirty) await save();
                  return setPublished(true);
                },
                "The board is published.",
              )
            }
          >
            {dirty ? "Save and publish" : "Publish"}
          </Button>
        )}
        {board.id ? (
          <DeleteButton
            canDelete={canDelete}
            name={weekLabel(board.week_start)}
            what="board"
            note="The topics, sets and words stay in their banks."
            onDelete={async () => {
              try {
                await unwrap(api.DELETE("/api/v1/staff/notice-boards/{week_start}", path));
                toast.success("The board was deleted.");
                onChanged(null);
              } catch (error) {
                toast.error(messageOf(error));
                throw error;
              }
            }}
          />
        ) : null}
      </div>
    </section>
  );
}

/** Build the weekly notice board: pick a week, choose its three parts, publish. */
export function NoticeBoardScreen({ canDelete }: { canDelete: boolean }) {
  const client = useQueryClient();
  const [chosen, setChosen] = useState<string | null>(null);
  const boards = useQuery({
    queryKey: boardsKey,
    queryFn: () =>
      unwrap(api.GET("/api/v1/staff/notice-boards", { params: { query: { limit: 30 } } })),
  });
  const week = chosen ?? boards.data?.current_week ?? null;
  const board = useQuery({
    queryKey: [...boardsKey, week] as const,
    enabled: week !== null,
    queryFn: () =>
      unwrap(
        api.GET("/api/v1/staff/notice-boards/{week_start}", {
          params: { path: { week_start: week! } },
        }),
      ),
  });

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Notice board"
        description="One board a week, starting on Monday: 1 to 5 GD topics, 1 to 5 reading sets and 10 to 30 words. Students see a board only once it is published and its week has begun."
      />
      <QueryState query={boards} what="notice boards">
        {(list) => {
          const weeks = [
            list.current_week,
            addDays(list.current_week, 7),
            addDays(list.current_week, 14),
          ];
          const known = new Map(list.items.map((item) => [item.week_start, item]));
          const others = list.items.filter((item) => !weeks.includes(item.week_start));
          const button = (weekStart: string, label: string) => {
            const item = known.get(weekStart);
            return (
              <li key={weekStart}>
                <Button
                  size="sm"
                  variant={week === weekStart ? "primary" : "secondary"}
                  aria-pressed={week === weekStart}
                  onClick={() => setChosen(weekStart)}
                >
                  {label}
                  {item ? (item.is_published ? " · published" : " · draft") : ""}
                </Button>
              </li>
            );
          };
          return (
            <nav aria-label="Weeks">
              <ul className="flex flex-wrap gap-2">
                {button(weeks[0]!, "This week")}
                {button(weeks[1]!, "Next week")}
                {button(weeks[2]!, weekLabel(weeks[2]!))}
                {others.map((item) => button(item.week_start, weekLabel(item.week_start)))}
              </ul>
            </nav>
          );
        }}
      </QueryState>

      {week === null ? null : (
        <QueryState
          query={board}
          what="board"
          loading={
            <p role="status" className="text-muted flex items-center gap-2 text-sm">
              <Megaphone className="size-4" aria-hidden="true" />
              Loading the board…
            </p>
          }
        >
          {(data) => (
            <BoardEditor
              key={`${data.week_start}:${data.id ?? "new"}`}
              board={data}
              canDelete={canDelete}
              onChanged={(next) => {
                if (next) client.setQueryData([...boardsKey, week], next);
                void client.invalidateQueries({ queryKey: boardsKey });
              }}
            />
          )}
        </QueryState>
      )}
    </div>
  );
}
