import { BookOpenCheck, Gamepad2, Megaphone, MessageCircleMore, SpellCheck } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/state";
import type { components } from "@/lib/api/schema";

import { LEVEL_LABEL, plural } from "../home/format";

import { weekHref, weekLabel } from "./week";

type NoticeBoard = components["schemas"]["NoticeBoard"];
type Board = components["schemas"]["Board"];

const rowLink =
  "flex min-h-11 items-center justify-between gap-3 py-2.5 font-semibold underline-offset-4 hover:underline";

function Block({
  id,
  icon,
  title,
  children,
}: {
  id: string;
  icon: ReactNode;
  title: string;
  children: ReactNode;
}) {
  return (
    <Card className="p-4 sm:p-6">
      <section aria-labelledby={id}>
        <h2 id={id} className="flex items-center gap-2 text-lg font-semibold">
          <span className="text-accent [&>svg]:size-5">{icon}</span>
          {title}
        </h2>
        {children}
      </section>
    </Card>
  );
}

/** The short list of words on a board, as shown on the board and on its word page. */
export function WordList({ words }: { words: Board["words"] }) {
  return (
    <ul className="divide-border divide-y">
      {words.map((word) => (
        <li key={word.id} className="py-3">
          <p className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-semibold break-words">{word.word}</span>
            <span className="text-muted text-sm">{word.part_of_speech}</span>
            <Badge>{LEVEL_LABEL[word.level]}</Badge>
          </p>
          <p className="mt-0.5 text-sm break-words">{word.meaning}</p>
          <p className="text-muted mt-0.5 text-sm break-words italic">{word.example}</p>
        </li>
      ))}
    </ul>
  );
}

function BoardBlocks({
  board,
  week,
  isCurrent,
}: {
  board: Board;
  week: string;
  isCurrent: boolean;
}) {
  return (
    <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-3">
      <Block id="board-gd" icon={<MessageCircleMore aria-hidden="true" />} title="GD topics">
        {board.gd_topics.length === 0 ? (
          <p className="text-muted mt-2 text-sm">No GD topics this week.</p>
        ) : (
          <ul className="divide-border mt-1 divide-y">
            {board.gd_topics.map((topic) => (
              <li key={topic.id}>
                <Link href={`/notice-board/gd-topics/${topic.id}`} className={rowLink}>
                  <span className="min-w-0 break-words">{topic.title}</span>
                  <Badge className="shrink-0">{topic.category}</Badge>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block id="board-rc" icon={<BookOpenCheck aria-hidden="true" />} title="Reading practice">
        {board.rc_sets.length === 0 ? (
          <p className="text-muted mt-2 text-sm">No reading sets this week.</p>
        ) : (
          <ul className="divide-border mt-1 divide-y">
            {board.rc_sets.map((set) => (
              <li key={set.id}>
                <Link href={`/practice/${set.id}?from=notice-board`} className={rowLink}>
                  <span className="min-w-0">
                    <span className="block break-words">{set.title}</span>
                    <span className="text-muted block text-sm font-normal">
                      {LEVEL_LABEL[set.level]} · {plural(set.question_count, "question")}
                      {set.time_limit_minutes ? ` · ${set.time_limit_minutes} min` : ""}
                    </span>
                  </span>
                  {set.best_percent === null ? (
                    <Badge tone="accent" className="shrink-0">
                      New
                    </Badge>
                  ) : (
                    <Badge tone="success" className="shrink-0">
                      Best {set.best_percent}%
                    </Badge>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Block>

      <Block id="board-words" icon={<SpellCheck aria-hidden="true" />} title="Vocabulary">
        {board.words.length === 0 ? (
          <p className="text-muted mt-2 text-sm">No words this week.</p>
        ) : (
          <>
            <p className="text-muted mt-1 text-sm">
              {plural(board.words.length, "word")} to learn this week.
            </p>
            <p className="mt-2 text-sm break-words">
              {board.words
                .slice(0, 8)
                .map((w) => w.word)
                .join(", ")}
              {board.words.length > 8 ? ", …" : ""}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button asChild variant="secondary" size="sm">
                <Link href={`/notice-board/words?week=${week}`}>Open the word list</Link>
              </Button>
              {isCurrent ? (
                <Button asChild size="sm">
                  <Link href="/fun-fact?mode=week">
                    <Gamepad2 aria-hidden="true" />
                    Play
                  </Link>
                </Button>
              ) : null}
            </div>
          </>
        )}
      </Block>
    </div>
  );
}

/** One week's board in three blocks, and the list of earlier weeks. */
export function NoticeBoardView({ data }: { data: NoticeBoard }) {
  const isCurrent = data.week_start === data.current_week;
  const earlier = data.weeks.filter((week) => week !== data.week_start);
  return (
    <div className="flex flex-col gap-5">
      <p className="text-muted text-sm font-semibold">
        {weekLabel(data.week_start)}
        {isCurrent ? " · this week" : ""}
      </p>
      {data.board ? (
        <BoardBlocks board={data.board} week={data.week_start} isCurrent={isCurrent} />
      ) : (
        <EmptyState
          icon={<Megaphone aria-hidden="true" />}
          title={isCurrent ? "This week's topics are not out yet" : "Nothing was posted that week"}
          description={
            isCurrent
              ? "Your trainers post GD topics, reading practice and new words every week. Check back soon."
              : "Pick another week from the list below."
          }
        />
      )}

      {earlier.length > 0 || !isCurrent ? (
        <nav aria-labelledby="board-archive">
          <h2 id="board-archive" className="mb-2 text-lg font-semibold">
            Earlier weeks
          </h2>
          <ul className="flex flex-wrap gap-2">
            {isCurrent ? null : (
              <li>
                <Button asChild variant="secondary" size="sm">
                  <Link href="/notice-board">This week</Link>
                </Button>
              </li>
            )}
            {earlier.map((week) => (
              <li key={week}>
                <Button asChild variant="secondary" size="sm">
                  <Link href={weekHref(week, data.current_week)}>{weekLabel(week)}</Link>
                </Button>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
    </div>
  );
}
