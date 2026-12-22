import { Trophy } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/state";
import type { components } from "@/lib/api/schema";
import { cn } from "@/lib/utils";

import { formatDuration } from "../home/format";

type QuizLeaderboard = components["schemas"]["QuizLeaderboard"];
type LeaderboardEntry = components["schemas"]["LeaderboardEntry"];

function Row({ entry, apart }: { entry: LeaderboardEntry; apart?: boolean }) {
  return (
    <tr
      aria-current={entry.is_me ? "true" : undefined}
      className={cn(
        entry.is_me && "bg-accent-soft shadow-[inset_3px_0_0_var(--accent)]",
        apart && "border-border-strong border-t-2",
      )}
    >
      <td className="w-12 py-3 pr-2 pl-4 font-semibold tabular-nums">{entry.rank}</td>
      <th scope="row" className="min-w-0 px-2 py-3 text-left font-medium break-words">
        {entry.display_name}
        {entry.is_me ? (
          <Badge tone="accent" className="ml-2">
            You
          </Badge>
        ) : null}
      </th>
      <td className="px-2 py-3 text-right whitespace-nowrap tabular-nums">
        {entry.score} / {entry.total}
      </td>
      <td className="text-muted py-3 pr-4 pl-2 text-right whitespace-nowrap tabular-nums">
        {formatDuration(entry.time_seconds)}
      </td>
    </tr>
  );
}

/**
 * One quiz's ranking, in the order the API returned it (score, then the
 * faster time). The caller's own row is highlighted, and shown below the
 * list when it is outside the top rows.
 */
export function Ranking({ board }: { board: QuizLeaderboard }) {
  if (board.entries.length === 0 && !board.me) {
    return (
      <EmptyState
        icon={<Trophy aria-hidden="true" />}
        title="No results yet"
        description="The ranking appears when students have submitted this quiz."
      />
    );
  }
  const mineIsListed = board.entries.some((entry) => entry.is_me);
  return (
    <div className="border-border bg-surface overflow-hidden rounded-lg border">
      <table className="w-full table-auto border-collapse text-sm">
        <caption className="sr-only">Ranking: score first, then the faster time</caption>
        <thead>
          <tr className="border-border text-muted border-b text-left">
            <th scope="col" className="py-3 pr-2 pl-4 font-medium">
              Rank
            </th>
            <th scope="col" className="px-2 py-3 font-medium">
              Student
            </th>
            <th scope="col" className="px-2 py-3 text-right font-medium">
              Score
            </th>
            <th scope="col" className="py-3 pr-4 pl-2 text-right font-medium">
              Time
            </th>
          </tr>
        </thead>
        <tbody className="divide-border divide-y">
          {board.entries.map((entry, index) => (
            // Rows carry no id (names are display names), so position is the key.
            <Row key={index} entry={entry} />
          ))}
          {board.me && !mineIsListed ? <Row entry={board.me} apart /> : null}
        </tbody>
      </table>
      {board.me && !mineIsListed ? (
        <p className="text-muted border-border border-t px-4 py-2 text-sm">
          Your position is outside the top {board.entries.length}.
        </p>
      ) : null}
    </div>
  );
}
