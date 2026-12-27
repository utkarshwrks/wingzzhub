import { Clapperboard } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { EmptyState } from "@/components/ui/state";
import { FilterLinks, hrefWith, oneOf, pageParam } from "@/features/corners/filters";
import { featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { DIFFICULTIES, DIFFICULTY_LABEL, DIFFICULTY_TONE } from "@/features/movies/difficulty";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Movies" };

const PAGE_SIZE = 24;
const DESCRIPTION = "Films picked by WINGZ Academy to build your English.";

export default async function MoviesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [me, query] = await Promise.all([requireMe(), searchParams]);
  const gate = featureGate(me.features, "movies");
  if (gate) return gate;

  const difficulty = oneOf(query.difficulty, DIFFICULTIES);
  const asked = typeof query.genre === "string" ? query.genre.trim().slice(0, 30) : "";
  const genre = asked || undefined;
  const page = pageParam(query.page);
  const api = await serverApi();
  const loaded = await load(() =>
    call(() =>
      api.GET("/api/v1/movies", {
        params: {
          query: { difficulty, genre, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
        },
      }),
    ),
  );
  if (!loaded.ok) {
    return <PageProblem problem={loaded.problem} what="movies" lockedTitle="Movies are closed" />;
  }
  const movies = loaded.data;
  const filtered = Boolean(difficulty || genre);
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title="Movies" description={DESCRIPTION} />
      <FilterLinks
        label="English difficulty"
        options={[
          { label: "Any difficulty", href: hrefWith("/movies", { genre }), active: !difficulty },
          ...DIFFICULTIES.map((d) => ({
            label: DIFFICULTY_LABEL[d],
            href: hrefWith("/movies", { difficulty: d, genre }),
            active: difficulty === d,
          })),
        ]}
      />
      {movies.genres.length > 0 ? (
        <FilterLinks
          label="Genre"
          options={[
            { label: "All genres", href: hrefWith("/movies", { difficulty }), active: !genre },
            ...movies.genres.map((g) => ({
              label: g,
              href: hrefWith("/movies", { difficulty, genre: g }),
              active: genre === g,
            })),
          ]}
        />
      ) : null}

      {movies.items.length === 0 ? (
        <EmptyState
          icon={<Clapperboard aria-hidden="true" />}
          title={filtered ? "No films match these filters" : "No films yet"}
          description={
            filtered
              ? "Try another difficulty or genre."
              : "Recommendations from your trainers will appear here."
          }
        />
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {movies.items.map((movie) => (
            <li key={movie.id}>
              <Link
                href={`/movies/${movie.id}`}
                className="border-border bg-surface hover:border-border-strong flex h-full flex-col rounded-lg border p-4"
              >
                <span className="font-semibold break-words">
                  {movie.title} <span className="text-muted font-normal">({movie.year})</span>
                </span>
                <span className="text-muted mt-0.5 text-sm break-words">
                  {movie.genres.join(" · ")}
                </span>
                <span className="mt-2 line-clamp-3 text-sm break-words">{movie.why_watch}</span>
                <span className="mt-auto flex flex-wrap gap-2 pt-3">
                  {movie.is_featured ? <Badge tone="accent">Featured</Badge> : null}
                  <Badge tone={DIFFICULTY_TONE[movie.difficulty]}>
                    {DIFFICULTY_LABEL[movie.difficulty]} English
                  </Badge>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <Pagination
        page={page}
        pageSize={PAGE_SIZE}
        total={movies.page.total}
        href={(p) => hrefWith("/movies", { difficulty, genre, page: p > 1 ? p : undefined })}
      />
    </div>
  );
}
