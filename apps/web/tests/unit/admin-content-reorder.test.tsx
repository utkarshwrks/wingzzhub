import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { moveId, moveToIndex, sortByIds } from "@/features/admin/content/shared/reorder";
import { ReorderList } from "@/features/admin/content/shared/reorder-list";

const ids = ["a", "b", "c", "d"];

describe("reorder helpers", () => {
  it("moves an id one place and returns the complete list", () => {
    expect(moveId(ids, "b", "up")).toEqual(["b", "a", "c", "d"]);
    expect(moveId(ids, "b", "down")).toEqual(["a", "c", "b", "d"]);
  });

  it("returns null at the edges and for an unknown id", () => {
    expect(moveId(ids, "a", "up")).toBeNull();
    expect(moveId(ids, "d", "down")).toBeNull();
    expect(moveId(ids, "x", "up")).toBeNull();
  });

  it("does not change the list it was given", () => {
    moveId(ids, "c", "up");
    expect(ids).toEqual(["a", "b", "c", "d"]);
  });

  it("places an id at an index (drag and drop)", () => {
    expect(moveToIndex(ids, "a", 3)).toEqual(["b", "c", "d", "a"]);
    expect(moveToIndex(ids, "d", 0)).toEqual(["d", "a", "b", "c"]);
    expect(moveToIndex(ids, "b", 1)).toBeNull();
    expect(moveToIndex(ids, "b", 9)).toBeNull();
  });

  it("orders items by an id list and keeps unlisted items after them", () => {
    const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(sortByIds(items, ["c", "a"], (i) => i.id).map((i) => i.id)).toEqual(["c", "a", "b"]);
  });
});

const lessons = [
  { id: "l1", title: "Greetings" },
  { id: "l2", title: "Tenses" },
  { id: "l3", title: "Articles" },
];

function renderList(onReorder = vi.fn(), disabled = false) {
  render(
    <ReorderList
      label="Lessons"
      items={lessons}
      getId={(l) => l.id}
      getName={(l) => l.title}
      onReorder={onReorder}
      disabled={disabled}
    >
      {(lesson) => <span>{lesson.title}</span>}
    </ReorderList>,
  );
  return onReorder;
}

describe("ReorderList", () => {
  it("names the list and gives every row labelled move buttons", () => {
    renderList();
    expect(screen.getByRole("list", { name: "Lessons" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Move Tenses up" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Move Tenses down" })).toBeEnabled();
  });

  it("cannot move the first item up or the last item down", () => {
    renderList();
    expect(screen.getByRole("button", { name: "Move Greetings up" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Move Articles down" })).toBeDisabled();
  });

  it("sends the complete new id list when a move button is pressed", () => {
    const onReorder = renderList();
    fireEvent.click(screen.getByRole("button", { name: "Move Tenses up" }));
    expect(onReorder).toHaveBeenCalledWith(["l2", "l1", "l3"]);
    fireEvent.click(screen.getByRole("button", { name: "Move Tenses down" }));
    expect(onReorder).toHaveBeenLastCalledWith(["l1", "l3", "l2"]);
  });

  it("moves with the arrow keys and says where the item went", () => {
    const onReorder = renderList();
    const button = screen.getByRole("button", { name: "Move Greetings down" });
    fireEvent.keyDown(button, { key: "ArrowDown" });
    expect(onReorder).toHaveBeenCalledWith(["l2", "l1", "l3"]);
    expect(screen.getByRole("status")).toHaveTextContent("Greetings moved to position 2 of 3.");
    fireEvent.keyDown(button, { key: "ArrowUp" });
    expect(onReorder).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(button, { key: "Enter" });
    expect(onReorder).toHaveBeenCalledTimes(1);
  });

  it("does nothing while disabled", () => {
    const onReorder = renderList(vi.fn(), true);
    expect(screen.getByRole("button", { name: "Move Tenses up" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("button", { name: "Move Tenses up" }), { key: "ArrowUp" });
    expect(onReorder).not.toHaveBeenCalled();
  });

  it("shows no move buttons for a single item", () => {
    render(
      <ReorderList
        label="Lessons"
        items={lessons.slice(0, 1)}
        getId={(l) => l.id}
        getName={(l) => l.title}
        onReorder={vi.fn()}
      >
        {(lesson) => <span>{lesson.title}</span>}
      </ReorderList>,
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
