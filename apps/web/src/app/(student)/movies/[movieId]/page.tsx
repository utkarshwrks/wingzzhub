import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { isUuid } from "@/features/home/access";
import { ExternalLink } from "@/features/home/external-link";
import { BackButton, featureGate, PageProblem } from "@/features/home/locked";
import { load } from "@/features/home/server-load";
import { DIFFICULTY_LABEL, DIFFICULTY_TONE } from "@/features/movies/difficulty";
import { call, serverApi } from "@/lib/api/server";
import { requireMe } from "@/lib/auth/guard";

export const metadata: Metadata = { title: "Movie" };

export default async function MoviePage({ params }: { params: Promise<{ movieId: string }> }) {
  const [me, { movieId }] = await Promise.all([requireMe(), params]);
  if (!isUuid(movieId)) notFound();
  const gate = featureGate(me.features, "movies");
  if (gate) return gate;

  const back = <BackButton href="/movies" label="Back to movies" />;
  const api = await serverApi();
  const loaded = await load(() =>
    call(() => api.GET("/api/v1/movies/{movie_id}", { params: { path: { movie_id: movieId } } })),
  );
  if (!loaded.ok) {
    return (
      <PageProblem
        problem={loaded.problem}
        what="movie"
        lockedTitle="Movies are closed"
        action={back}
      />
    );
  }
  const movie = loaded.data;
  return (
    <div className="flex flex-col gap-5">
      <PageHeader title={movie.title} description={`${movie.year} · ${movie.genres.join(" · ")}`} />
      <Card className="p-4 sm:p-6">
        <p className="flex flex-wrap gap-2">
          {movie.is_featured ? <Badge tone="accent">Featured</Badge> : null}
          <Badge tone={DIFFICULTY_TONE[movie.difficulty]}>
            {DIFFICULTY_LABEL[movie.difficulty]} English
          </Badge>
        </p>
        <h2 className="mt-4 text-lg font-semibold">Why watch it</h2>
        <p className="mt-1 break-words whitespace-pre-wrap">{movie.why_watch}</p>

        <h2 className="mt-4 text-lg font-semibold">Words and phrases to notice</h2>
        <ul className="mt-1 list-disc pl-5">
          {movie.phrases.map((phrase, index) => (
            <li key={index} className="break-words">
              {phrase}
            </li>
          ))}
        </ul>

        {movie.task ? (
          <>
            <h2 className="mt-4 text-lg font-semibold">Your task</h2>
            <p className="mt-1 break-words whitespace-pre-wrap">{movie.task}</p>
          </>
        ) : null}

        {movie.watch_url ? (
          <p className="border-border mt-4 border-t pt-3">
            <ExternalLink
              href={movie.watch_url}
              className="text-accent inline-flex min-h-11 items-center font-semibold"
            >
              Where to watch
            </ExternalLink>
          </p>
        ) : null}
      </Card>
      <div>{back}</div>
    </div>
  );
}
