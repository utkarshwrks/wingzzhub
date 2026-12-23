import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { AUDIT_AREAS, AUDIT_ENTITIES } from "@/features/admin/audit/filters";
import {
  ACTION_LABELS,
  actionLabel,
  ENTITY_LABELS,
  entityLabel,
} from "@/features/admin/audit/labels";

/*
 * The activity log shows an action the web has no words for as its raw code
 * ("booking.cancelled_by_staff"). This reads every action the API can write
 * from its source, so a new one cannot ship without plain words.
 */

const API = resolve(__dirname, "../../../api/app");

function pythonFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "__pycache__" ? [] : pythonFiles(path);
    return entry.name.endsWith(".py") ? [path] : [];
  });
}

const CODE = /^[a-z_]+\.[a-z_]+$/;
const LITERAL = /"([a-z_]+\.[a-z_]+)"/g;

/** Every action code the API's source can pass to the audit log. */
function actionsInApi(): Map<string, string> {
  const found = new Map<string, string>();
  const add = (code: string, file: string) => {
    if (CODE.test(code) && !found.has(code)) found.set(code, file.slice(API.length + 1));
  };
  for (const file of pythonFiles(API)) {
    const text = readFileSync(file, "utf8");
    // ctx.audit("x.y", …), also with the code on the next line, and helpers
    // such as _audit(ctx, "x.y", …).
    for (const call of text.matchAll(/\b_?audit\(\s*(?:ctx,\s*)?"([a-z_]+\.[a-z_]+)"/g)) {
      add(call[1]!, file);
    }
    // action = "x.y" / action = "x.y" if … else "x.z"
    for (const line of text.matchAll(/\baction\s*=\s*(.+)/g)) {
      for (const literal of line[1]!.matchAll(LITERAL)) add(literal[1]!, file);
    }
    // Tables of (database function, action, entity type, …), e.g. _REVIEWS.
    for (const table of text.matchAll(/^_[A-Z_]+[^=\n]*=\s*\{([\s\S]*?)^\}/gm)) {
      if (!/audit action/.test(text)) continue;
      for (const literal of table[1]!.matchAll(LITERAL)) add(literal[1]!, file);
    }
    // f"{subject}.blocked": one code for each subject the file names.
    for (const call of text.matchAll(/f"\{(\w+)\}\.([a-z_]+)"/g)) {
      const subjects = text.match(new RegExp(`\\b${call[1]}\\s*=\\s*(.+)`));
      for (const subject of subjects?.[1]?.matchAll(/"([a-z_]+)"/g) ?? []) {
        add(`${subject[1]}.${call[2]}`, file);
      }
    }
  }
  return found;
}

function entityTypesInApi(): Set<string> {
  const found = new Set<string>();
  for (const file of pythonFiles(API)) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(/\bentity_type\s*=\s*"([a-z_]+)"/g)) found.add(match[1]!);
  }
  return found;
}

describe("activity log: every action has plain words", () => {
  const actions = actionsInApi();

  it("finds the API's actions, including the ones not written as a plain argument", () => {
    expect(actions.size).toBeGreaterThan(70);
    for (const code of [
      "auth.sign_in",
      "booking.cancelled_by_staff",
      "bookings.exported",
      "question_bank.question_deleted",
      "upload.completed",
      "quiz.published",
      "quiz.unpublished",
      "student.blocked",
      "account.unblocked",
    ]) {
      expect([...actions.keys()]).toContain(code);
    }
  });

  it("has a label for each one", () => {
    const missing = [...actions].filter(([code]) => !ACTION_LABELS[code]);
    expect(missing.map(([code, file]) => `${code} (${file})`)).toEqual([]);
  });

  it("no label is a code, empty, or ends in a full stop", () => {
    for (const [code, label] of Object.entries(ACTION_LABELS)) {
      expect(label.trim(), code).not.toBe("");
      expect(label, code).not.toMatch(/[._]\w|\.$/);
      expect(label[0], code).toBe(label[0]!.toUpperCase());
    }
  });

  it("names the Phase 3 actions in words a manager would use", () => {
    expect(actionLabel("booking.cancelled_by_staff")).toBe("Cancelled a counselling session");
    expect(actionLabel("bookings.exported")).toBe("Downloaded the bookings list");
    expect(actionLabel("question_bank.question_deleted")).toBe("Deleted a question from the bank");
    expect(actionLabel("outbox.send_requested")).toBe("Asked for waiting emails to be sent");
    // An action from a newer API is still shown, as its code.
    expect(actionLabel("future.thing_done")).toBe("future.thing_done");
  });
});

describe("activity log: every kind of thing has a name", () => {
  it("has a name for each entity type the API writes", () => {
    const missing = [...entityTypesInApi()].filter((type) => !ENTITY_LABELS[type]);
    expect(missing).toEqual([]);
  });

  it("never shows a raw table name", () => {
    expect(entityLabel("booking")).toBe("Counselling session");
    expect(entityLabel("trainer_availability_exception")).toBe("Time off or extra hours");
    expect(entityLabel("company_round")).toBe("Company round");
    // Unknown: words, not snake_case.
    expect(entityLabel("some_new_thing")).toBe("Some new thing");
  });

  it("the filters offer the Phase 3 areas and things by name", () => {
    for (const entity of AUDIT_ENTITIES) {
      expect(entity.label).toBe(ENTITY_LABELS[entity.value]);
    }
    const values: string[] = AUDIT_ENTITIES.map((entity) => entity.value);
    for (const type of ["booking", "trainer_profile", "question", "company", "company_round"]) {
      expect(values).toContain(type);
    }
    const areas: string[] = AUDIT_AREAS.map((area) => area.value);
    for (const area of ["booking", "availability", "question_bank.", "setting."]) {
      expect(areas).toContain(area);
    }
  });
});
