import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { adapt } from "../src/adapter.mjs";

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE items (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      qty INTEGER NOT NULL
    );
  `);
  return { sqlite, d1: adapt(sqlite) };
}

test("prepare supports bound first/all/run with D1 result shapes", () => {
  const { d1 } = database();
  const insert = d1.prepare("INSERT INTO items (name, qty) VALUES (?, ?)");
  const apple = insert.bind("apple", 3);
  const banana = insert.bind("banana", 5);

  assert.equal(
    d1.prepare("SELECT id FROM items WHERE name = ?").bind("banana").first(),
    null,
  );
  const inserted = apple.run();
  assert.equal(inserted.success, true);
  assert.deepEqual(inserted.results, []);
  assert.equal(inserted.meta.changes, 1);
  assert.equal(inserted.meta.last_row_id, 1);
  assert.equal(typeof inserted.meta.duration, "number");

  const selected = d1.prepare("SELECT id, name FROM items WHERE name = ?").bind("apple").all();
  assert.equal(selected.success, true);
  assert.deepEqual(selected.results, [{ id: 1, name: "apple" }]);
  assert.equal(selected.meta.changes, 0);
  assert.equal(selected.meta.rows_read, 1);

  assert.deepEqual(
    d1.prepare("SELECT name, qty FROM items WHERE id = ?").bind(1).first(),
    { name: "apple", qty: 3 },
  );
  assert.equal(
    d1.prepare("SELECT name FROM items WHERE id = ?").bind(1).first("name"),
    "apple",
  );
  assert.equal(banana.first(), null, "bind() must not mutate an earlier statement");
});

test("batch is atomic, rolls back every change on failure, and resets its guard", () => {
  const { d1 } = database();
  d1.prepare("INSERT INTO items (name, qty) VALUES (?, ?)").bind("base", 1).run();

  assert.throws(
    () =>
      d1.batch([
        d1.prepare("INSERT INTO items (name, qty) VALUES (?, ?)").bind("rolled-back", 2),
        d1.prepare("UPDATE items SET qty = qty + ? WHERE name = ?").bind(9, "base"),
        d1.prepare("INSERT INTO items (name, qty) VALUES (?, ?)").bind("base", 3),
      ]),
    /UNIQUE constraint failed/,
  );

  assert.deepEqual(
    d1.prepare("SELECT id, name, qty FROM items ORDER BY id").all().results,
    [{ id: 1, name: "base", qty: 1 }],
  );

  const [afterFailure] = d1.batch([d1.prepare("SELECT COUNT(*) AS count FROM items")]);
  assert.equal(afterFailure.success, true);
  assert.deepEqual(afterFailure.results, [{ count: 1 }]);
});

test("batch supports mixed SELECT, UPDATE, and INSERT RETURNING with metadata", () => {
  const { d1 } = database();
  d1.prepare("INSERT INTO items (name, qty) VALUES (?, ?)").bind("apple", 3).run();

  const results = d1.batch([
    d1.prepare("SELECT name, qty FROM items WHERE id = ?").bind(1),
    d1.prepare("UPDATE items SET qty = qty + ? WHERE id = ?").bind(2, 1),
    d1
      .prepare("INSERT INTO items (name, qty) VALUES (?, ?) RETURNING id, name, qty")
      .bind("banana", 5),
    d1.prepare("SELECT name, qty FROM items WHERE id = ?").bind(1),
  ]);

  assert.equal(results.length, 4);
  assert.ok(results.every((item) => item.success === true));
  assert.deepEqual(results[0].results, [{ name: "apple", qty: 3 }]);
  assert.equal(results[0].meta.changes, 0);
  assert.deepEqual(results[1].results, []);
  assert.equal(results[1].meta.changes, 1);
  assert.deepEqual(results[2].results, [{ id: 2, name: "banana", qty: 5 }]);
  assert.equal(results[2].meta.changes, 1);
  assert.equal(results[2].meta.last_row_id, 2);
  assert.deepEqual(results[3].results, [{ name: "apple", qty: 5 }]);
  assert.equal(results[3].meta.changes, 0);
});

test("a concurrent batch call is rejected while the outer batch is active", () => {
  const { sqlite, d1 } = database();
  let nestedError;

  sqlite.function("try_nested_batch", () => {
    try {
      d1.batch([d1.prepare("SELECT 2 AS nested")]);
    } catch (error) {
      nestedError = error;
    }
    return 1;
  });

  const [outer] = d1.batch([d1.prepare("SELECT try_nested_batch() AS outer")]);
  assert.deepEqual(outer.results, [{ outer: 1 }]);
  assert.ok(nestedError instanceof Error);
  assert.match(nestedError.message, /concurrent batch/i);

  assert.deepEqual(
    d1.batch([d1.prepare("SELECT 3 AS usable_after")])[0].results,
    [{ usable_after: 3 }],
  );
});
