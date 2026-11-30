import sqlite3
import time
from contextlib import closing
from dataclasses import dataclass

from chatkit.store import NotFoundError, Store
from chatkit.types import Page, ThreadItem, ThreadMetadata
from pydantic import TypeAdapter

DAY = 86400
ITEM = TypeAdapter(ThreadItem)


@dataclass(frozen=True)
class Context:
    app: str
    guest: str
    language: str
    address: str = ""
    viewer: str | None = None
    grants: dict[str, str] | None = None

    @property
    def owner(self):
        if self.viewer:
            return f"{self.app}:account:{self.viewer}"
        return f"{self.app}:{self.guest}"


class State(Store[Context]):
    def __init__(self, path):
        self.db = sqlite3.connect(path)
        self.db.execute("PRAGMA foreign_keys = ON")
        self.db.execute("PRAGMA journal_mode = WAL")
        self.db.execute("PRAGMA journal_size_limit = 4194304")
        self.db.execute("PRAGMA max_page_count = 16384")
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS threads (
                owner TEXT, id TEXT, expiry INTEGER, data TEXT, PRIMARY KEY(owner,id)
            );
            CREATE INDEX IF NOT EXISTS thread_expiry ON threads(expiry);
            CREATE TABLE IF NOT EXISTS items (
                owner TEXT, thread TEXT, id TEXT, at REAL, data TEXT,
                PRIMARY KEY(owner,thread,id),
                FOREIGN KEY(owner,thread) REFERENCES threads(owner,id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS item_order ON items(owner,thread,at,id);
            CREATE TABLE IF NOT EXISTS quotas (
                key TEXT PRIMARY KEY, expiry INTEGER, used INTEGER
            );
            CREATE INDEX IF NOT EXISTS quota_expiry ON quotas(expiry);
        """)
        self.next_prune = 0

    def prune(self):
        now = int(time.time())
        if now < self.next_prune:
            return
        with self.db:
            self.db.execute("DELETE FROM threads WHERE expiry <= ?", (now,))
            self.db.execute("DELETE FROM quotas WHERE expiry <= ?", (now,))
        self.next_prune = now + 30

    def reserve(self, charges):
        now = int(time.time())
        with self.db, closing(self.db.cursor()) as cursor:
            cursor.execute("BEGIN IMMEDIATE")
            for key, units, limit, window in charges:
                row = cursor.execute("SELECT used,expiry FROM quotas WHERE key=?", (key,)).fetchone()
                used, expiry = row if row and row[1] > now else (0, now + window)
                if used + units > limit:
                    self.db.rollback()
                    return False
                cursor.execute(
                    "INSERT OR REPLACE INTO quotas VALUES (?,?,?)",
                    (key, expiry, used + units),
                )
        return True

    def refund(self, key, units):
        with self.db:
            self.db.execute("UPDATE quotas SET used=MAX(0,used-?) WHERE key=?", (units, key))

    async def load_thread(self, thread_id, context):
        row = self.db.execute(
            "SELECT data FROM threads WHERE owner=? AND id=? AND expiry>?",
            (context.owner, thread_id, time.time()),
        ).fetchone()
        if row is None:
            raise NotFoundError("Conversation unavailable")
        return ThreadMetadata.model_validate_json(row[0])

    async def save_thread(self, thread, context):
        with self.db:
            self.db.execute(
                """INSERT INTO threads VALUES (?,?,?,?)
                   ON CONFLICT(owner,id) DO UPDATE SET data=excluded.data""",
                (context.owner, thread.id, time.time() + DAY, thread.model_dump_json()),
            )

    async def load_threads(self, limit, after, order, context):
        rows = self.db.execute(
            "SELECT id,data FROM threads WHERE owner=? AND expiry>? ORDER BY expiry,id",
            (context.owner, time.time()),
        ).fetchall()
        return self.page(rows, limit, after, order, ThreadMetadata.model_validate_json)

    async def load_thread_items(self, thread_id, after, limit, order, context):
        await self.load_thread(thread_id, context)
        rows = self.db.execute(
            "SELECT id,data FROM items WHERE owner=? AND thread=? ORDER BY at,id",
            (context.owner, thread_id),
        ).fetchall()
        return self.page(rows, limit, after, order, ITEM.validate_json)

    async def latest_user_turn(self, thread_id, context):
        await self.load_thread(thread_id, context)
        row = self.db.execute(
            "SELECT max(at) FROM items WHERE owner=? AND thread=? AND json_extract(data, '$.type')='user_message'",
            (context.owner, thread_id),
        ).fetchone()
        return row[0]

    async def action_items_before(self, thread_id, before, context):
        await self.load_thread(thread_id, context)
        rows = self.db.execute(
            """SELECT data FROM items WHERE owner=? AND thread=? AND at<?
               AND instr(data, '"onClickAction":{')>0 AND json_extract(data, '$.type')='widget'
               ORDER BY at,id LIMIT 100""",
            (context.owner, thread_id, before),
        ).fetchall()
        return [ITEM.validate_json(row[0]) for row in rows]

    @staticmethod
    def page(rows, limit, after, order, decode):
        if order == "desc":
            rows.reverse()
        if after is not None:
            start = next((i for i, row in enumerate(rows) if row[0] == after), len(rows))
            rows = rows[start + 1:]
        limit = max(1, min(limit, 100))
        return Page(data=[decode(row[1]) for row in rows[:limit]],
                    has_more=len(rows) > limit, after=rows[limit - 1][0] if len(rows) > limit else None)

    async def save_item(self, thread_id, item, context):
        await self.load_thread(thread_id, context)
        with self.db:
            self.db.execute(
                "INSERT OR REPLACE INTO items VALUES (?,?,?,?,?)",
                (context.owner, thread_id, item.id, item.created_at.timestamp(), item.model_dump_json()),
            )
            self.db.execute(
                """DELETE FROM items WHERE owner=? AND thread=? AND id IN (
                   SELECT id FROM items WHERE owner=? AND thread=? ORDER BY at DESC,id DESC LIMIT -1 OFFSET 100)""",
                (context.owner, thread_id, context.owner, thread_id),
            )

    add_thread_item = save_item

    async def load_item(self, thread_id, item_id, context):
        await self.load_thread(thread_id, context)
        row = self.db.execute("SELECT data FROM items WHERE owner=? AND thread=? AND id=?",
                              (context.owner, thread_id, item_id)).fetchone()
        if row is None:
            raise NotFoundError("Item unavailable")
        return ITEM.validate_json(row[0])

    async def delete_thread(self, thread_id, context):
        with self.db:
            self.db.execute("DELETE FROM threads WHERE owner=? AND id=?", (context.owner, thread_id))

    async def delete_thread_item(self, thread_id, item_id, context):
        with self.db:
            self.db.execute("DELETE FROM items WHERE owner=? AND thread=? AND id=?",
                            (context.owner, thread_id, item_id))

    async def clear(self, context):
        with self.db:
            self.db.execute("DELETE FROM threads WHERE owner=?", (context.owner,))

    async def save_attachment(self, attachment, context):
        raise NotFoundError("Attachments unavailable")

    async def load_attachment(self, attachment_id, context):
        raise NotFoundError("Attachments unavailable")

    async def delete_attachment(self, attachment_id, context):
        raise NotFoundError("Attachments unavailable")
