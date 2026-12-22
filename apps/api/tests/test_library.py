"""Library: what students see and what admins manage."""

from __future__ import annotations

import uuid
from typing import Any

import asyncpg
import httpx

from tests.conftest import Actor, World
from tests.helpers_people import API, audit_actions

LIBRARY = f"{API}/library"
ADMIN = f"{API}/admin/library"


async def add(client: httpx.AsyncClient, admin: Actor, **overrides: Any) -> httpx.Response:
    body: dict[str, Any] = {
        "kind": "article",
        "title": f"Item {uuid.uuid4().hex[:8]}",
        "url": "https://example.com/read",
    }
    body.update(overrides)
    return await client.post(ADMIN, json=body, headers=admin.headers)


def titles(library: dict[str, Any], kind: str) -> list[str]:
    section = next(s for s in library["sections"] if s["kind"] == kind)
    return [i["title"] for i in section["items"]]


async def test_admin_adds_items_and_students_see_them_by_section(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    user = await world.user("user")
    marker = uuid.uuid4().hex[:8]
    created = await add(
        client,
        admin,
        kind="novel",
        title=f"Novel {marker}",
        author="R. K. Narayan",
        description="A gentle start.",
    )
    assert created.status_code == 201, created.text
    assert created.json()["is_published"] is True
    await add(client, admin, kind="youtube", title=f"Channel {marker}")

    response = await client.get(LIBRARY, headers=user.headers)

    assert response.status_code == 200, response.text
    library = response.json()
    assert [s["kind"] for s in library["sections"]] == ["newsletter", "article", "youtube", "novel"]
    assert f"Novel {marker}" in titles(library, "novel")
    assert f"Channel {marker}" in titles(library, "youtube")
    assert f"Novel {marker}" not in titles(library, "article")
    item = next(
        i for s in library["sections"] for i in s["items"] if i["title"] == f"Novel {marker}"
    )
    assert set(item) == {"id", "title", "url", "author", "description"}


async def test_library_links_must_be_https(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    admin = await world.user("admin")
    marker = uuid.uuid4().hex[:8]
    for url in (
        "http://example.com/read",
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "//example.com/read",
        "example.com/read",
        "https://",
        "https://user:pw@example.com/",
        "ftp://example.com/file",
        "https://exa mple.com/",
    ):
        response = await add(client, admin, title=f"Bad {marker}", url=url)
        assert response.status_code == 422, url
    for body in (
        {"kind": "podcast"},
        {"title": ""},
        {"created_by": str(admin.id)},
        {"sort_order": 1},
    ):
        assert (
            await add(client, admin, **{"title": f"Bad {marker}", **body})
        ).status_code == 422, body
    assert (
        await admin_db.fetchval(
            "select count(*) from app.library_items where title = $1", f"Bad {marker}"
        )
        == 0
    )

    good = (await add(client, admin)).json()
    edit = await client.patch(
        f"{ADMIN}/{good['id']}",
        json={"url": "http://example.com/downgraded"},
        headers=admin.headers,
    )
    assert edit.status_code == 422


async def test_admin_edits_hides_shows_and_deletes(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    student = await world.student()
    marker = uuid.uuid4().hex[:8]
    item = (await add(client, admin, title=f"Edit {marker}", author="Someone")).json()
    path = f"{ADMIN}/{item['id']}"

    async def visible_to_student() -> bool:
        library = (await client.get(LIBRARY, headers=student.headers)).json()
        return any(marker in t for t in titles(library, "article"))

    assert await visible_to_student()

    edited = await client.patch(
        path, json={"title": f"Edited {marker}", "author": None}, headers=admin.headers
    )
    assert edited.status_code == 200, edited.text
    assert (edited.json()["title"], edited.json()["author"]) == (f"Edited {marker}", None)
    assert edited.json()["url"] == item["url"]

    hidden = await client.patch(path, json={"is_published": False}, headers=admin.headers)
    assert hidden.json()["is_published"] is False
    assert not await visible_to_student()
    # Hidden from staff on the student page too, but still in the manager.
    assert marker not in (await client.get(LIBRARY, headers=admin.headers)).text
    managed = (await client.get(ADMIN, params={"kind": "article"}, headers=admin.headers)).json()
    assert f"Edited {marker}" in [i["title"] for i in managed]

    await client.patch(path, json={"is_published": True}, headers=admin.headers)
    assert await visible_to_student()

    assert (await client.delete(path, headers=admin.headers)).status_code == 204
    assert (await client.delete(path, headers=admin.headers)).status_code == 404
    assert (await client.patch(path, json={"title": "x"}, headers=admin.headers)).status_code == 404
    assert not await visible_to_student()
    assert await audit_actions(world, admin) == [
        "library.created",
        "library.updated",
        "library.updated",
        "library.updated",
        "library.deleted",
    ]


async def test_admin_reorders_a_section(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    user = await world.user("user")
    marker = uuid.uuid4().hex[:8]
    ids = [
        (await add(client, admin, kind="newsletter", title=f"{marker}-{n}")).json()["id"]
        for n in ("a", "b", "c")
    ]

    def ours(items: list[str]) -> list[str]:
        return [t for t in items if t.startswith(marker)]

    library = (await client.get(LIBRARY, headers=user.headers)).json()
    assert ours(titles(library, "newsletter")) == [f"{marker}-a", f"{marker}-b", f"{marker}-c"]

    response = await client.put(
        f"{ADMIN}/order",
        json={"kind": "newsletter", "ids": [ids[2], ids[0], ids[1]]},
        headers=admin.headers,
    )
    assert response.status_code == 200, response.text
    library = (await client.get(LIBRARY, headers=user.headers)).json()
    assert ours(titles(library, "newsletter")) == [f"{marker}-c", f"{marker}-a", f"{marker}-b"]

    article = (await add(client, admin, kind="article")).json()["id"]
    for bad_ids in ([ids[0], article], [ids[0], ids[0]], [str(uuid.uuid4())], []):
        refused = await client.put(
            f"{ADMIN}/order", json={"kind": "newsletter", "ids": bad_ids}, headers=admin.headers
        )
        assert refused.status_code == 422, bad_ids
    library = (await client.get(LIBRARY, headers=user.headers)).json()
    assert ours(titles(library, "newsletter")) == [f"{marker}-c", f"{marker}-a", f"{marker}-b"]


async def test_library_follows_the_feature_setting(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any]
) -> None:
    user = await world.user("user")
    student = await world.student()
    await admin_db.execute(
        "update app.feature_access set mode = 'enrolled' where feature_key = 'library'"
    )
    try:
        closed = await client.get(LIBRARY, headers=user.headers)
        open_ = await client.get(LIBRARY, headers=student.headers)
    finally:
        await admin_db.execute(
            "update app.feature_access set mode = 'all_users' where feature_key = 'library'"
        )
    assert closed.status_code == 403
    assert closed.json()["error"]["code"] == "feature_not_available"
    assert open_.status_code == 200
