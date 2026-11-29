// Tests MVP7 : catalogues externes opt-in + nouvelles fonctionnalités locales de l'assistant.
process.env.TZ = "Africa/Casablanca";
delete process.env.TMDB_API_KEY;
const os = require("os");
const path = require("path");
const fs = require("fs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plos-mvp7-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.STORAGE_DIR = path.join(tmp, "storage");

const test = require("node:test");
const assert = require("node:assert/strict");

const { runMigrations } = require("../dist/db/migrate");
const { sqlite } = require("../dist/db");
const { createApp } = require("../dist/app");
const auth = require("../dist/services/auth");
const { localDateString } = require("../dist/services/dateUtils");
const { importCatalogItem, describeProviders } = require("../dist/services/externalCatalog");
const { ASSISTANT_CAPABILITIES } = require("../dist/services/assistant");

runMigrations();

const today = localDateString(new Date());
const now = () => new Date().toISOString();

const resetAll = () => {
  for (const table of [
    "tasks",
    "task_occurrences",
    "recurring_rules",
    "skill_logs",
    "skills",
    "flashcard_reviews",
    "flashcards",
    "quest_claims",
    "xp_events",
    "habit_logs",
    "habits",
    "reading_sessions",
    "user_books",
    "books",
    "user_media",
    "media_items",
    "inbox_items",
    "external_cache",
  ]) {
    try {
      sqlite.prepare(`DELETE FROM ${table}`).run();
    } catch {
      /* table absente : ignorée */
    }
  }
};

test("migrations MVP7 : cache externe, colonnes de catalogue et clé TMDB vide", () => {
  const tables = sqlite
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all()
    .map((r) => r.name);
  assert.ok(tables.includes("external_cache"), "table external_cache présente");

  for (const table of ["media_items", "books"]) {
    const columns = sqlite.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    for (const column of ["external_source", "external_id", "external_url", "cover_url", "external_rating", "external_ratings_count"]) {
      assert.ok(columns.includes(column), `${table}.${column} présent`);
    }
  }

  const settings = Object.fromEntries(sqlite.prepare(`SELECT key, value FROM app_settings`).all().map((r) => [r.key, r.value]));
  assert.equal(settings.tmdb_api_key, "", "aucune clé TMDB par défaut");

  runMigrations();
  assert.equal(sqlite.prepare(`SELECT COUNT(*) c FROM app_settings WHERE key = 'tmdb_api_key'`).get().c, 1, "migration idempotente");
});

test("fournisseurs : anime et livres disponibles sans clé, TMDB non configuré", () => {
  const providers = describeProviders();
  assert.equal(providers.length, 4);
  assert.equal(providers.find((p) => p.id === "jikan").configured, true);
  assert.equal(providers.find((p) => p.id === "openlibrary").configured, true);
  assert.equal(providers.find((p) => p.id === "tmdb_movie").configured, false);
  assert.equal(providers.find((p) => p.id === "tmdb_movie").requiresKey, true);
});

// ------------------------------------------------------------------ API
let server, base, cookie;
const call = async (method, url, { json, authed = true } = {}) => {
  const headers = { "X-PLOS": "1" };
  if (authed) headers.Cookie = `plos_session=${cookie}`;
  let body;
  if (json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(json);
  }
  const res = await fetch(base + url, { method, headers, body });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: res.status, data };
};

test("API MVP7 : authentification exigée, configuration TMDB locale sans fuite de la clé", async () => {
  sqlite.prepare(`DELETE FROM users`).run();
  await auth.setPassword("Correct-Horse-9", "T");
  cookie = auth.createSession().token;
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  assert.equal((await call("GET", "/api/catalog/providers", { authed: false })).status, 401);
  assert.equal((await call("GET", "/api/catalog/search?provider=jikan&q=dune", { authed: false })).status, 401);
  assert.equal((await call("POST", "/api/catalog/import", { authed: false, json: {} })).status, 401);

  const initial = await call("GET", "/api/settings/catalog");
  assert.equal(initial.status, 200);
  assert.equal(initial.data.tmdbConfigured, false);
  assert.equal(initial.data.providers.length, 4);

  const saved = await call("PUT", "/api/settings/catalog", { json: { tmdbApiKey: "abcdef123456" } });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.tmdbConfigured, true);
  assert.equal(saved.data.tmdbKeyHint, "••••3456");
  assert.equal(JSON.stringify(saved.data).includes("abcdef123456"), false, "la clé n'est jamais renvoyée en clair");

  const providers = await call("GET", "/api/catalog/providers");
  assert.equal(providers.data.providers.find((p) => p.id === "tmdb_movie").configured, true);

  assert.equal((await call("PUT", "/api/settings/catalog", { json: { tmdbApiKey: 42 } })).status, 400);

  const cleared = await call("PUT", "/api/settings/catalog", { json: { tmdbApiKey: null } });
  assert.equal(cleared.data.tmdbConfigured, false);
  assert.equal(cleared.data.tmdbKeyHint, null);
});

test("recherche : validation sans appel réseau quand la source est mal configurée", async () => {
  assert.equal((await call("GET", "/api/catalog/search?provider=inconnue&q=dune")).status, 400);
  assert.equal((await call("GET", "/api/catalog/search?provider=jikan&q=a")).status, 400, "2 caractères minimum");

  const noKey = await call("GET", "/api/catalog/search?provider=tmdb_movie&q=dune");
  assert.equal(noKey.status, 400, "TMDB sans clé : refus explicite, pas d'appel réseau");
  assert.match(noKey.data.error, /TMDB/);
});

test("import : un élément externe déjà présent n'est pas dupliqué et ne déclenche aucun réseau", async () => {
  resetAll();
  sqlite
    .prepare(
      `INSERT INTO media_items (type, title, external_source, external_id, created_at)
       VALUES ('Anime', 'Cowboy Bebop', 'jikan', '1', ?)`
    )
    .run(now());
  const existing = sqlite.prepare(`SELECT id FROM media_items WHERE external_id = '1'`).get();

  const viaService = await importCatalogItem("jikan", "1");
  assert.equal(viaService.created, false);
  assert.equal(viaService.item.id, existing.id);

  const viaApi = await call("POST", "/api/catalog/import", { json: { provider: "jikan", externalId: "1" } });
  assert.equal(viaApi.status, 200);
  assert.equal(viaApi.data.created, false);

  sqlite
    .prepare(`INSERT INTO books (title, external_source, external_id, created_at) VALUES ('Dune', 'openlibrary', '/works/OL1W', ?)`)
    .run(now());
  const book = await call("POST", "/api/catalog/import", { json: { provider: "openlibrary", externalId: "/works/OL1W" } });
  assert.equal(book.data.created, false);
  assert.equal(book.data.kind, "book");

  assert.throws(
    () =>
      sqlite
        .prepare(
          `INSERT INTO media_items (type, title, external_source, external_id, created_at)
           VALUES ('Anime', 'Doublon', 'jikan', '1', ?)`
        )
        .run(now()),
    /UNIQUE/,
    "index unique sur (external_source, external_id)"
  );
});

test("assistant : fonctionnalités locales listées et intentions supplémentaires", async () => {
  resetAll();

  const caps = await call("GET", "/api/assistant/capabilities");
  assert.equal(caps.status, 200);
  const ids = caps.data.capabilities.map((c) => c.id);
  for (const id of ["focus_now", "tomorrow_plan", "habits", "skills", "quests", "study", "media", "inbox", "task_draft"]) {
    assert.ok(ids.includes(id), `capacité ${id} listée`);
  }
  assert.equal(caps.data.capabilities.find((c) => c.id === "task_draft").writes, true);
  assert.equal(caps.data.capabilities.filter((c) => c.writes).length, 1, "une seule capacité écrit, après confirmation");

  const skill = (
    await call("POST", "/api/skills", { json: { name: "Python", category: "Programmation", targetMinutes: 600 } })
  ).data;
  await call("POST", `/api/skills/${skill.id}/log`, { json: { minutes: 45 } });

  sqlite.prepare(`INSERT INTO habits (title, category, frequency_type, active, created_at) VALUES ('Lire 10 min', 'Lecture', 'Daily', 1, ?)`).run(now());

  const bookId = Number(
    sqlite
      .prepare(`INSERT INTO books (title, author, pages, created_at) VALUES ('Dune', 'Frank Herbert', 500, ?)`)
      .run(now()).lastInsertRowid
  );
  sqlite
    .prepare(`INSERT INTO user_books (book_id, status, current_page, created_at, updated_at) VALUES (?, 'Reading', 120, ?, ?)`)
    .run(bookId, now(), now());

  sqlite.prepare(`INSERT INTO inbox_items (content, processed, created_at) VALUES ('Idée en vrac', 0, ?)`).run(now());

  const before = sqlite.prepare(`SELECT COUNT(*) c FROM tasks`).get().c;

  const cases = [
    ["je fais quoi maintenant ?", "focus_now"],
    ["mon plan de demain", "tomorrow_plan"],
    ["mes habitudes en danger", "habits"],
    ["où en sont mes compétences ?", "skills"],
    ["mes quêtes", "quests"],
    ["où en sont mes études ?", "study"],
    ["quoi lire ou regarder ?", "media"],
    ["qu'est-ce qui reste dans l'inbox ?", "inbox"],
  ];
  for (const [message, intent] of cases) {
    const answer = await call("POST", "/api/assistant/chat", { json: { message } });
    assert.equal(answer.status, 200, message);
    assert.equal(answer.data.intent, intent, `${message} → ${intent}`);
    assert.ok(answer.data.reply.length > 0);
  }

  const habits = (await call("POST", "/api/assistant/chat", { json: { message: "mes habitudes en danger" } })).data;
  assert.match(habits.reply, /Lire 10 min/);

  const skills = (await call("POST", "/api/assistant/chat", { json: { message: "où en sont mes compétences ?" } })).data;
  assert.match(skills.reply, /Python/);
  assert.match(skills.reply, /45 min/);

  const media = (await call("POST", "/api/assistant/chat", { json: { message: "quoi lire ou regarder ?" } })).data;
  assert.match(media.reply, /Dune/);

  const inbox = (await call("POST", "/api/assistant/chat", { json: { message: "qu'est-ce qui reste dans l'inbox ?" } })).data;
  assert.match(inbox.reply, /1 élément/);

  assert.equal(sqlite.prepare(`SELECT COUNT(*) c FROM tasks`).get().c, before, "aucune écriture silencieuse");

  assert.equal(ASSISTANT_CAPABILITIES.length, caps.data.capabilities.length);
});

test.after(() => {
  if (server) server.close();
  sqlite.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
