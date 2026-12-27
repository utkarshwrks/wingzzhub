"""Movie recommendations: admins manage the list, students read published films."""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator
from typing import Any

import asyncpg
import httpx
import pytest
import pytest_asyncio

from tests.conftest import Actor, AsApi, World
from tests.helpers_content import (
    API,
    marker,
    restore_features,  # noqa: F401  (fixture)
    set_feature,
)
from tests.helpers_people import audit_actions

MOVIES = f"{API}/movies"
ADMIN = f"{API}/admin/movies"
PHRASES = ["carpe diem", "seize the day", "O Captain", "conformity", "verse"]


@pytest_asyncio.fixture(autouse=True)
async def _clean(
    admin_db: asyncpg.Pool[Any],
    restore_features: None,  # noqa: F811
) -> AsyncIterator[None]:
    await admin_db.execute("delete from app.movies")
    yield
    await admin_db.execute("delete from app.movies")


def movie(**changes: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "title": f"Film {marker()}",
        "year": 1989,
        "genres": ["Drama"],
        "difficulty": "medium",
        "why_watch": "Clear classroom English and memorable speeches.",
        "phrases": PHRASES,
        "is_published": True,
    }
    body.update(changes)
    return body


async def add(client: httpx.AsyncClient, admin: Actor, **changes: Any) -> dict[str, Any]:
    response = await client.post(ADMIN, json=movie(**changes), headers=admin.headers)
    assert response.status_code == 201, response.text
    made: dict[str, Any] = response.json()
    return made


# --- Admin ---------------------------------------------------------------------


async def test_an_admin_adds_edits_features_hides_and_deletes_a_film(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    made = await add(
        client,
        admin,
        genres=["drama", "coming  of age"],
        task="Write down three lines you liked.",
        watch_url="https://www.example.com/watch?id=1",
        is_published=False,
    )
    assert made["genres"] == ["Drama", "Coming Of Age"], "genres are stored in one shape"
    assert made["is_published"] is False and made["is_featured"] is False
    path = f"{ADMIN}/{made['id']}"

    edited = await client.patch(
        path,
        json={"is_featured": True, "is_published": True, "task": None, "difficulty": "hard"},
        headers=admin.headers,
    )
    assert edited.status_code == 200, edited.text
    body = edited.json()
    assert (body["is_featured"], body["is_published"], body["task"]) == (True, True, None)
    assert body["difficulty"] == "hard"
    assert body["watch_url"] == "https://www.example.com/watch?id=1", "unsent fields stay"

    cleared = await client.patch(path, json={"watch_url": None}, headers=admin.headers)
    assert cleared.json()["watch_url"] is None

    assert (await client.delete(path, headers=admin.headers)).status_code == 204
    assert (await client.delete(path, headers=admin.headers)).status_code == 404
    assert (await client.patch(path, json={"year": 2000}, headers=admin.headers)).status_code == 404
    actions = set(await audit_actions(world, admin))
    assert {"movie.created", "movie.updated", "movie.deleted"} <= actions


@pytest.mark.parametrize(
    "changes",
    [
        {"title": ""},
        {"title": "x" * 201},
        {"year": 1899},
        {"year": 2101},
        {"genres": []},
        {"genres": ["a", "b", "c", "d", "e", "f"]},
        {"genres": ["Drama", "drama"]},
        {"difficulty": "expert"},
        {"why_watch": "x" * 501},
        {"phrases": PHRASES[:4]},
        {"phrases": [*PHRASES, *(f"p{i}" for i in range(6))]},
        {"phrases": [*PHRASES[:4], "line\nbreak"]},
        {"task": "x" * 501},
        {"watch_url": "http://example.com/film"},
        {"watch_url": "javascript:alert(1)"},
        {"watch_url": "https://user:pw@example.com/"},
        {"watch_url": "https://example.com/a b"},
        {"watch_url": "https://example.com/\\\\evil.test"},
        {"watch_url": "https://localhost"},
        {"poster_url": "https://example.com/poster.jpg"},
        {"sort_order": 1},
    ],
)
async def test_what_a_film_will_not_take(
    client: httpx.AsyncClient, world: World, changes: dict[str, Any]
) -> None:
    admin = await world.user("admin")
    response = await client.post(ADMIN, json=movie(**changes), headers=admin.headers)
    assert response.status_code == 422, response.text
    made = await add(client, admin)
    patch = {k: v for k, v in changes.items() if k != "title" or v}
    if patch:
        edited = await client.patch(f"{ADMIN}/{made['id']}", json=patch, headers=admin.headers)
        assert edited.status_code == 422, edited.text


async def test_the_database_refuses_a_bad_link_and_a_bad_list_on_its_own(
    client: httpx.AsyncClient, world: World, as_api: AsApi
) -> None:
    admin = await world.user("admin")
    made = await add(client, admin)
    for column, value in (
        ("watch_url", "http://example.com"),
        ("watch_url", "https://a@example.com"),
        ("phrases", ["one"]),
        ("phrases", [*PHRASES[:4], " padded "]),
        ("genres", []),
    ):
        with pytest.raises(asyncpg.CheckViolationError):
            await as_api.run(
                admin,
                f"update app.movies set {column} = $2 where id = $1",
                uuid.UUID(made["id"]),
                value,
            )


async def test_reordering_sets_the_order_and_refuses_strangers(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    first, second, third = [await add(client, admin) for _ in range(3)]
    listed = (await client.get(ADMIN, headers=admin.headers)).json()
    assert [m["id"] for m in listed["items"]] == [third["id"], second["id"], first["id"]]

    order = [first["id"], third["id"], second["id"]]
    done = await client.put(f"{ADMIN}/order", json={"ids": order}, headers=admin.headers)
    assert done.status_code == 200, done.text
    assert [m["id"] for m in done.json()["items"]] == order
    assert "movie.reordered" in await audit_actions(world, admin)

    for bad in ([first["id"], first["id"]], [first["id"], str(uuid.uuid4())], []):
        refused = await client.put(f"{ADMIN}/order", json={"ids": bad}, headers=admin.headers)
        assert refused.status_code == 422


async def test_only_admins_manage_films(
    client: httpx.AsyncClient, world: World, as_api: AsApi
) -> None:
    admin = await world.user("admin")
    made = await add(client, admin)
    path = f"{ADMIN}/{made['id']}"
    trainer, student = await world.user("trainer"), await world.student()
    calls = (
        ("GET", ADMIN, None),
        ("POST", ADMIN, movie()),
        ("PUT", f"{ADMIN}/order", {"ids": [made["id"]]}),
        ("PATCH", path, {"is_featured": True}),
        ("DELETE", path, None),
    )
    for method, url, body in calls:
        assert (await client.request(method, url, json=body)).status_code == 401
        for actor in (trainer, student):
            response = await client.request(method, url, json=body, headers=actor.headers)
            assert response.status_code == 403, (method, url)

    movie_id = uuid.UUID(made["id"])
    for actor in (trainer, student):
        changed = await as_api.run(
            actor, "update app.movies set is_featured = true where id = $1 returning id", movie_id
        )
        removed = await as_api.run(
            actor, "delete from app.movies where id = $1 returning id", movie_id
        )
        assert changed == [] and removed == []
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(
                actor,
                "insert into app.movies (title, year, genres, difficulty, why_watch, phrases) "
                "values ('x', 2000, '{Drama}', 'easy', 'y', $1)",
                PHRASES,
            )
        with pytest.raises(asyncpg.InsufficientPrivilegeError):
            await as_api.run(actor, "select app.reorder_movies($1)", [movie_id])
    assert (await client.get(path.replace("/admin", ""), headers=student.headers)).json()[
        "is_featured"
    ] is False


# --- Students ------------------------------------------------------------------


async def test_students_see_published_films_featured_first(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    old = await add(client, admin)
    featured = await add(client, admin, is_featured=True)
    newest = await add(client, admin)
    await add(client, admin, is_published=False)
    viewer = await world.user("user")  # no enrolment needed

    response = await client.get(MOVIES, headers=viewer.headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert [m["id"] for m in body["items"]] == [featured["id"], newest["id"], old["id"]]
    assert body["page"]["total"] == 3 and body["genres"] == ["Drama"]
    assert set(body["items"][0]) == {
        "id", "title", "year", "genres", "difficulty", "why_watch", "is_featured",
    }  # fmt: skip


async def test_the_list_filters_by_difficulty_and_genre_and_pages(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    easy = await add(client, admin, difficulty="easy", genres=["Comedy", "Family"])
    hard = await add(client, admin, difficulty="hard", genres=["Drama", "Comedy"])
    await add(client, admin, difficulty="hard", genres=["Thriller"], is_published=False)
    viewer = await world.student()

    async def ids(**params: Any) -> list[str]:
        response = await client.get(MOVIES, params=params, headers=viewer.headers)
        assert response.status_code == 200, response.text
        return [m["id"] for m in response.json()["items"]]

    assert await ids(difficulty="easy") == [easy["id"]]
    assert await ids(genre="Drama") == [hard["id"]]
    assert set(await ids(genre="Comedy")) == {easy["id"], hard["id"]}
    assert await ids(genre="Comedy", difficulty="hard") == [hard["id"]]
    assert await ids(genre="Thriller") == []
    assert await ids(limit=1, offset=1) == [easy["id"]]
    listed = (await client.get(MOVIES, headers=viewer.headers)).json()
    assert listed["genres"] == ["Comedy", "Drama", "Family"], "a hidden film adds no genre"
    for bad in ({"difficulty": "x"}, {"limit": 101}, {"genre": "g" * 31}):
        assert (await client.get(MOVIES, params=bad, headers=viewer.headers)).status_code == 422


async def test_the_detail_view_shows_everything_for_a_published_film_only(
    client: httpx.AsyncClient, world: World
) -> None:
    admin = await world.user("admin")
    shown = await add(client, admin, task="Note five idioms.", watch_url="https://example.com/f")
    hidden = await add(client, admin, is_published=False)
    viewer = await world.student()

    detail = await client.get(f"{MOVIES}/{shown['id']}", headers=viewer.headers)
    assert detail.status_code == 200
    assert detail.json()["phrases"] == PHRASES
    assert detail.json()["watch_url"] == "https://example.com/f"
    assert "created_by" not in detail.json() and "sort_order" not in detail.json()
    for other in (hidden["id"], str(uuid.uuid4())):
        assert (await client.get(f"{MOVIES}/{other}", headers=viewer.headers)).status_code == 404
    assert (await client.get(f"{MOVIES}/not-a-uuid", headers=viewer.headers)).status_code == 422


async def test_who_cannot_see_the_films(
    client: httpx.AsyncClient, world: World, admin_db: asyncpg.Pool[Any], as_api: AsApi
) -> None:
    admin = await world.user("admin")
    shown = await add(client, admin)
    hidden = await add(client, admin, is_published=False)
    paths = (MOVIES, f"{MOVIES}/{shown['id']}")
    for path in paths:
        assert (await client.get(path)).status_code == 401
    assert await as_api.run(None, "select id from app.movies") == []

    student = await world.student()
    rows = await as_api.run(student, "select id from app.movies")
    assert [str(r["id"]) for r in rows] == [shown["id"]], "drafts are closed at the database too"
    assert hidden["id"] not in {str(r["id"]) for r in rows}

    blocked = await world.student()
    await admin_db.execute("update app.profiles set status = 'blocked' where id = $1", blocked.id)
    for path in paths:
        response = await client.get(path, headers=blocked.headers)
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "account_blocked"

    await set_feature(admin_db, "movies", "enrolled")
    outsider = await world.user("user")
    for path in paths:
        response = await client.get(path, headers=outsider.headers)
        assert response.status_code == 403
        assert response.json()["error"]["code"] == "feature_not_available"
    assert await as_api.run(outsider, "select id from app.movies") == []
    assert (await client.get(MOVIES, headers=student.headers)).status_code == 200

    await set_feature(admin_db, "movies", "coming_soon")
    assert (await client.get(MOVIES, headers=student.headers)).status_code == 403
    assert (await client.get(ADMIN, headers=admin.headers)).status_code == 200


async def test_the_list_is_one_statement(client: httpx.AsyncClient, world: World) -> None:
    admin = await world.user("admin")
    await add(client, admin)
    viewer = await world.student()
    response = await client.get(MOVIES, headers=viewer.headers)
    assert 'desc="4 round trips"' in response.headers["Server-Timing"]
