import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/ui/toast";
import {
  importBody,
  MAX_IMPORT_BYTES,
  readImportFiles,
  readyToSend,
  type FileLike,
} from "@/features/admin/question-bank/import-files";
import {
  IMPORT_NOTE,
  importFailedMessage,
  ImportScreen,
} from "@/features/admin/question-bank/import-screen";
import { ApiError } from "@/lib/api/errors";

const h = vi.hoisted(() => ({
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  calls: [] as { method: string; path: string; init: any }[],
  handler: (() => ({ body: {} })) as (call: {
    method: string;
    path: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    init: any;
  }) => { status?: number; body?: unknown },
}));

vi.mock("@/lib/api/client", async () => {
  const { ApiError: Failure } = await import("@/lib/api/errors");
  const make = (method: string) => async (path: string, init: unknown) => {
    const call = { method, path, init };
    h.calls.push(call);
    const { status = 200, body } = h.handler(call);
    return status < 400
      ? { data: body, response: { ok: true, status } }
      : { error: { error: body }, response: { ok: false, status } };
  };
  return {
    api: { GET: make("GET"), POST: make("POST") },
    unwrap: async (
      request: Promise<{
        data?: unknown;
        error?: { error?: object };
        response: { ok: boolean; status: number };
      }>,
    ) => {
      const result = await request;
      if (!result.response.ok) {
        throw new Failure(result.response.status, result.error?.error ?? null);
      }
      return result.data;
    },
  };
});

const file = (name: string, text: string, size = text.length) => {
  const read = vi.fn().mockResolvedValue(text);
  return { name, size, text: read } satisfies FileLike;
};

const GOOD = JSON.stringify({
  company: { slug: "tcs", name: "TCS" },
  questions: [{ prompt: "?" }],
});

const counts = { inserted: 0, updated: 0, unchanged: 0, protected: 0, skipped: 0 };
const report = (dry_run: boolean) => ({
  dry_run,
  clean: false,
  files: [{ name: "tcs.json", companies: 1, rounds: 3, questions: 39 }],
  refused: [
    { file: "tcs.json", type: "question", index: 7, reason: "source_url must start with https://" },
  ],
  companies: { ...counts, inserted: 1 },
  rounds: { ...counts, inserted: 3 },
  questions: { ...counts, inserted: 36, protected: 2, round_not_found: 1 },
  problems: [{ type: "question", ref: "tcs / Percentages", reason: "duplicate of another row" }],
});

function renderScreen() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ImportScreen />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

const choose = (files: FileLike[]) =>
  fireEvent.change(screen.getByLabelText("Files to import"), { target: { files } });

beforeEach(() => {
  h.calls.length = 0;
  h.handler = (call) => ({ body: report(call.init.body.dry_run) });
});

describe("import: reading the chosen files", () => {
  it("reads a JSON object and keeps its name", async () => {
    const read = await readImportFiles([file("tcs.json", GOOD)]);
    expect(read.problem).toBeNull();
    expect(read.files[0]).toMatchObject({ name: "tcs.json", error: null });
    expect(readyToSend(read)).toBe(true);
    expect(importBody(read, true)).toEqual({
      dry_run: true,
      files: [{ name: "tcs.json", content: JSON.parse(GOOD) }],
    });
  });

  it("refuses more than 1 MB in all, before reading any file", async () => {
    const big = file("big.json", GOOD, 600_000);
    const other = file("other.json", GOOD, 400_001);
    const read = await readImportFiles([big, other]);
    expect(read.problem).toMatch(/1\.0 MB in all\. An import takes at most 1 MB at a time\./);
    expect(big.text).not.toHaveBeenCalled();
    expect(other.text).not.toHaveBeenCalled();
    expect(readyToSend(read)).toBe(false);
    expect(importBody(read, true).files).toEqual([]);
    // Exactly at the limit is allowed.
    const fits = await readImportFiles([
      file("a.json", GOOD, 600_000),
      file("b.json", GOOD, 400_000),
    ]);
    expect(fits.problem).toBeNull();
    expect(MAX_IMPORT_BYTES).toBe(1_000_000);
  });

  it("gives each broken file its own message and still reads the others", async () => {
    const read = await readImportFiles([
      file("tcs.json", GOOD),
      file("broken.json", '{"company": '),
      file("list.json", "[1, 2]"),
      file("notes.txt", GOOD),
      file("tcs.json", GOOD),
    ]);
    expect(read.problem).toBeNull();
    expect(read.files.map((f) => f.error === null)).toEqual([true, false, false, false, false]);
    expect(read.files[1]!.error).toMatch(/^This file is not valid JSON/);
    expect(read.files[2]!.error).toBe(
      "The file must hold one JSON object, not a list or a single value.",
    );
    expect(read.files[3]!.error).toBe("This is not a .json file.");
    expect(read.files[4]!.error).toBe("Another chosen file has the same name.");
    expect(readyToSend(read)).toBe(false);
  });

  it("refuses more than 50 files, and nothing chosen is not ready", async () => {
    const many = Array.from({ length: 51 }, (_, i) => file(`f${i}.json`, GOOD));
    expect((await readImportFiles(many)).problem).toMatch(/at most 50 files/);
    expect(readyToSend(await readImportFiles([]))).toBe(false);
  });

  it("explains a request the server found too large", () => {
    expect(
      importFailedMessage(new ApiError(413, { code: "too_large", message: "Too large." })),
    ).toMatch(/at most 1 MB/);
  });
});

describe("import screen", () => {
  it("always shows what an import does and does not do", () => {
    renderScreen();
    expect(screen.getByText(IMPORT_NOTE)).toBeInTheDocument();
    expect(IMPORT_NOTE).toBe(
      "Everything is imported as a draft. Students see nothing until a trainer approves it. A deleted row comes back as a new draft on the next import; to keep something out for good, reject it.",
    );
    expect(screen.getByRole("button", { name: "Check only" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Import as drafts" })).toBeDisabled();
    expect(screen.getByLabelText("Files to import")).toHaveAttribute(
      "accept",
      ".json,application/json",
    );
  });

  it("sends nothing while a file is broken or the files are too large", async () => {
    renderScreen();
    choose([file("tcs.json", GOOD), file("broken.json", "{oops")]);
    expect(await screen.findByText(/^This file is not valid JSON/)).toBeInTheDocument();
    expect(screen.getByText(/1 file cannot be imported/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check only" })).toBeDisabled();

    choose([file("big.json", GOOD, 1_000_001)]);
    expect(await screen.findByText(/An import takes at most 1 MB at a time/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Check only" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Import as drafts" })).toBeDisabled();
    expect(h.calls).toHaveLength(0);
  });

  it("checks first, shows the report, and only then imports", async () => {
    renderScreen();
    choose([file("tcs.json", GOOD)]);
    const check = screen.getByRole("button", { name: "Check only" });
    await waitFor(() => expect(check).toBeEnabled());
    expect(screen.getByRole("button", { name: "Import as drafts" })).toBeDisabled();

    fireEvent.click(check);
    expect(await screen.findByRole("heading", { name: "Check result" })).toBeInTheDocument();
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.path).toBe("/api/v1/admin/question-bank/import");
    expect(h.calls[0]!.init.body).toEqual({
      dry_run: true,
      files: [{ name: "tcs.json", content: JSON.parse(GOOD) }],
    });
    expect(
      screen.getByText(/Nothing was written\. An import would add 40 new drafts\./),
    ).toBeInTheDocument();
    expect(screen.getByText("Some rows left out")).toBeInTheDocument();
    const found = screen.getByRole("table", { name: "Rows found in each file" });
    expect(within(found).getByRole("row", { name: /tcs\.json 1 3 39/ })).toBeInTheDocument();
    const totals = screen.getByRole("table", { name: "Import counts" });
    expect(within(totals).getByRole("row", { name: /Questions 36 0 0 2 0 1/ })).toBeInTheDocument();
    const refused = screen.getByRole("table", { name: "Rows refused by the checks" });
    expect(
      within(refused).getByRole("row", {
        name: /tcs\.json question 7 source_url must start with https/,
      }),
    ).toBeInTheDocument();
    const skipped = screen.getByRole("table", { name: "Rows the database skipped" });
    expect(within(skipped).getByText("duplicate of another row")).toBeInTheDocument();

    const run = screen.getByRole("button", { name: "Import as drafts" });
    expect(run).toBeEnabled();
    fireEvent.click(run);
    expect(await screen.findByRole("heading", { name: "Import result" })).toBeInTheDocument();
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]!.init.body.dry_run).toBe(false);
    expect(screen.getByRole("link", { name: "Go to the review queue" })).toHaveAttribute(
      "href",
      "/admin/question-bank",
    );
  });

  it("choosing other files means checking again", async () => {
    renderScreen();
    choose([file("tcs.json", GOOD)]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Check only" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Check only" }));
    await screen.findByRole("heading", { name: "Check result" });
    choose([file("wipro.json", GOOD)]);
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Check result" })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: "Import as drafts" })).toBeDisabled();
  });
});
