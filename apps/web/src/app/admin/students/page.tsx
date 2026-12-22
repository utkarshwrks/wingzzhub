import { ChevronRight, Search, UserPlus, Users } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { EmptyState } from "@/components/ui/state";
import { call, serverApi } from "@/lib/api/server";
import { formatRupees } from "@/lib/utils";

export const metadata: Metadata = { title: "Students" };

const PAGE_SIZE = 25;

export default async function StudentsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; status?: string; page?: string }>;
}) {
  const params = await searchParams;
  const q = params.q?.trim().slice(0, 80) || undefined;
  const status =
    params.status === "active" || params.status === "blocked" ? params.status : undefined;
  const page = Math.max(1, Math.min(10_000, Number.parseInt(params.page ?? "1", 10) || 1));

  const api = await serverApi();
  const result = await call(() =>
    api.GET("/api/v1/admin/students", {
      params: { query: { q, status, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE } },
    }),
  );
  const pages = Math.max(1, Math.ceil(result.page.total / PAGE_SIZE));
  const link = (p: number) => {
    const sp = new URLSearchParams();
    if (q) sp.set("q", q);
    if (status) sp.set("status", status);
    if (p > 1) sp.set("page", String(p));
    const qs = sp.toString();
    return qs ? `/admin/students?${qs}` : "/admin/students";
  };

  return (
    <div className="flex flex-col gap-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold sm:text-3xl">Students</h1>
          <p className="text-muted mt-1">
            {result.page.total} student{result.page.total === 1 ? "" : "s"}
          </p>
        </div>
        <Button asChild>
          <Link href="/admin/students/new">
            <UserPlus aria-hidden="true" />
            Add student
          </Link>
        </Button>
      </header>

      <form method="get" role="search" className="flex flex-col gap-2 sm:flex-row">
        <label htmlFor="q" className="sr-only">
          Search by name, email or phone
        </label>
        <Input id="q" name="q" type="search" defaultValue={q} placeholder="Name, email or phone" />
        <label htmlFor="status" className="sr-only">
          Status
        </label>
        <Select id="status" name="status" defaultValue={status ?? ""} className="sm:w-44">
          <option value="">All</option>
          <option value="active">Active</option>
          <option value="blocked">Blocked</option>
        </Select>
        <Button type="submit" variant="secondary">
          <Search aria-hidden="true" />
          Search
        </Button>
      </form>

      {result.items.length === 0 ? (
        <EmptyState
          icon={<Users aria-hidden="true" />}
          title={q || status ? "No students match" : "No students yet"}
          description={
            q || status ? "Try a different search." : "Add your first student to get started."
          }
        />
      ) : (
        <ul className="divide-border border-border bg-surface divide-y rounded-lg border">
          {result.items.map((student) => (
            <li key={student.id}>
              <Link
                href={`/admin/students/${student.id}`}
                className="hover:bg-surface-2 flex items-center gap-3 px-4 py-3"
              >
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="truncate font-semibold">{student.full_name}</span>
                    {student.status === "blocked" ? <Badge tone="danger">Blocked</Badge> : null}
                    {student.must_change_password ? (
                      <Badge tone="info">Not logged in yet</Badge>
                    ) : null}
                  </span>
                  <span className="text-muted mt-0.5 block truncate text-sm">
                    {student.email}
                    {student.phone ? ` · ${student.phone}` : ""}
                  </span>
                </span>
                <span className="shrink-0 text-right text-sm">
                  <span className="block font-semibold tabular-nums">
                    {formatRupees(student.total_paid)}
                  </span>
                  <span className="text-muted block tabular-nums">
                    of {formatRupees(student.total_fee)}
                  </span>
                </span>
                <ChevronRight className="text-muted size-5 shrink-0" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      )}

      {pages > 1 ? (
        <nav aria-label="Pages" className="flex items-center justify-between">
          {page > 1 ? (
            <Button asChild variant="secondary">
              <Link href={link(page - 1)}>Previous</Link>
            </Button>
          ) : (
            <span />
          )}
          <span className="text-muted text-sm">
            Page {page} of {pages}
          </span>
          {page < pages ? (
            <Button asChild variant="secondary">
              <Link href={link(page + 1)}>Next</Link>
            </Button>
          ) : (
            <span />
          )}
        </nav>
      ) : null}
    </div>
  );
}
