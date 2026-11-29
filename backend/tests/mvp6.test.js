// Tests MVP6 : mode de charge, compétences, révisions, quêtes, assistant local, simulation what-if.
process.env.TZ = "Africa/Casablanca";
const os = require("os");
const path = require("path");
const fs = require("fs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "plos-mvp6-"));
process.env.DB_PATH = path.join(tmp, "test.db");
process.env.STORAGE_DIR = path.join(tmp, "storage");

const test = require("node:test");
const assert = require("node:assert/strict");

const { runMigrations } = require("../dist/db/migrate");
const { sqlite } = require("../dist/db");
const { createApp } = require("../dist/app");
const auth = require("../dist/services/auth");
const { localDateString } = require("../dist/services/dateUtils");
const { getFreeSlots } = require("../dist/services/plannerEngine");
const { getWorkloadSettings, updateWorkloadSettings } = require("../dist/services/settings");
const { buildBriefing, parseTaskDraft } = require("../dist/services/assistant");
const { questsForDate } = require("../dist/services/quests");
const { simulateWhatIf } = require("../dist/services/whatIf");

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
    "events",
    "recovery_blocks",
    "habit_logs",
    "workout_sessions",
    "reading_sessions",
  ]) {
    try {
      sqlite.prepare(`DELETE FROM ${table}`).run();
    } catch {
      /* table absente dans une très vieille base : ignorée */
    }
  }
};

test("migrations : tables MVP6 créées, réglages par défaut, migration idempotente", () => {
  const tables = sqlite
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all()
    .map((r) => r.name);
  for (const name of ["app_settings", "skills", "skill_logs", "flashcards", "flashcard_reviews", "quest_claims"]) {
    assert.ok(tables.includes(name), `table ${name} présente`);
  }
  const columns = sqlite.prepare(`PRAGMA table_info(tasks)`).all().map((c) => c.name);
  assert.ok(columns.includes("skill_id"), "tasks.skill_id ajouté");
  const xpColumns = sqlite.prepare(`PRAGMA table_info(xp_events)`).all().map((c) => c.name);
  assert.ok(xpColumns.includes("skill_id"), "xp_events.skill_id ajouté");

  const settings = Object.fromEntries(sqlite.prepare(`SELECT key, value FROM app_settings`).all().map((r) => [r.key, r.value]));
  assert.equal(settings.workload_mode, "normal");
  assert.equal(settings.workload_day_start, "07:00");
  assert.equal(settings.workload_day_end, "23:00");
  assert.equal(settings.workload_daily_focus_minutes, "240");

  runMigrations(); // ne doit rien casser ni dupliquer
  assert.equal(sqlite.prepare(`SELECT COUNT(*) c FROM app_settings`).get().c, 5);
  assert.equal(settings.tmdb_api_key, "", "clé TMDB vide par défaut : films/séries externes désactivés");
});

test("mode de charge : préréglages appliqués et fenêtre personnalisée respectée", () => {
  const busy = updateWorkloadSettings({ mode: "busy", applyPreset: true });
  assert.equal(busy.mode, "busy");
  assert.equal(busy.dailyFocusLimitMinutes, 120);
  assert.equal(getWorkloadSettings().dailyFocusLimitMinutes, 120);

  const custom = updateWorkloadSettings({ mode: "normal", dayStart: "10:00", dayEnd: "12:00", dailyFocusLimitMinutes: 90 });
  assert.equal(custom.dayStart, "10:00");
  assert.equal(custom.dayEnd, "12:00");
  assert.equal(custom.dailyFocusLimitMinutes, 90);

  resetAll();
  const slots = getFreeSlots(today);
  assert.ok(slots.length > 0);
  for (const s of slots) {
    assert.ok(s.start >= "10:00" && s.end <= "12:00", `créneau ${s.start}-${s.end} dans la fenêtre personnalisée`);
    assert.ok(s.durationMinutes <= 120);
  }
  // Retour à un état neutre pour les tests suivants.
  updateWorkloadSettings({ mode: "normal", applyPreset: true });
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

test("API MVP6 : authentification exigée sur les nouveaux modules", async () => {
  sqlite.prepare(`DELETE FROM users`).run();
  await auth.setPassword("Correct-Horse-9", "T");
  cookie = auth.createSession().token;
  server = createApp().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;

  for (const url of ["/api/skills", "/api/flashcards", "/api/flashcards/stats", "/api/quests", "/api/assistant/briefing", "/api/settings/workload"]) {
    assert.equal((await call("GET", url, { authed: false })).status, 401, `${url} protégé`);
  }
});

test("compétences : création, séance réelle, XP borné, archivage conserve l'historique", async () => {
  resetAll();
  const created = await call("POST", "/api/skills", { json: { name: "Python", category: "Programmation", targetMinutes: 600 } });
  assert.equal(created.status, 201);
  const id = created.data.id;
  assert.equal(created.data.xp, 0);

  assert.equal((await call("POST", "/api/skills", { json: { name: "" } })).status, 400);
  assert.equal((await call("POST", "/api/skills", { json: { name: "x", color: "rouge" } })).status, 400);
  assert.equal((await call("POST", `/api/skills/${id}/log`, { json: { minutes: 0 } })).status, 400);
  const future = localDateString(new Date(Date.now() + 3 * 86400000));
  assert.equal((await call("POST", `/api/skills/${id}/log`, { json: { minutes: 30, date: future } })).status, 400, "pas de pratique future");

  const short = await call("POST", `/api/skills/${id}/log`, { json: { minutes: 15, note: "Boucles" } });
  assert.equal(short.status, 201);
  assert.equal(short.data.xpAwarded, 2, "15 min → 2 XP (minimum)");
  assert.equal(short.data.skill.practiceMinutes, 15);
  assert.equal(short.data.skill.xp, 2);

  const long = await call("POST", `/api/skills/${id}/log`, { json: { minutes: 600 } });
  assert.equal(long.data.xpAwarded, 30, "XP de pratique plafonné à 30");
  assert.equal(long.data.skill.practiceSessions, 2);

  const logs = await call("GET", `/api/skills/${id}/logs`);
  assert.equal(logs.data.length, 2);

  assert.equal((await call("DELETE", `/api/skills/${id}`)).status, 204);
  assert.equal((await call("DELETE", `/api/skills/${id}`)).status, 404, "déjà archivée");
  assert.equal((await call("GET", "/api/skills")).data.length, 0, "archivée hors liste active");
  assert.equal((await call("GET", "/api/skills?all=1")).data.length, 1, "toujours consultable avec l'historique");
});

test("tâche liée à une compétence : l'XP de complétion est rattaché à la compétence", async () => {
  resetAll();
  const skill = (await call("POST", "/api/skills", { json: { name: "Guitare" } })).data;
  const task = await call("POST", "/api/tasks", {
    json: { title: "Gamme", estimatedMinutes: 20, difficulty: "Easy", skillId: skill.id, date: today },
  });
  assert.equal(task.status, 201);
  const done = await call("POST", `/api/tasks/${task.data.id}/action`, { json: { action: "complete" } });
  assert.equal(done.status, 200);
  assert.equal(done.data.xpAwarded, 5);
  const linked = sqlite.prepare(`SELECT COUNT(*) c FROM xp_events WHERE skill_id = ? AND source_type = 'Task'`).get(skill.id).c;
  assert.equal(linked, 1);
  const refreshed = (await call("GET", "/api/skills")).data.find((s) => s.id === skill.id);
  assert.equal(refreshed.linkedTasksCompleted, 1);
  assert.equal(refreshed.xp, 5);
});

test("révisions : nouvelle carte due, notation Again/Good, XP une fois par jour, validation", async () => {
  resetAll();
  const card = await call("POST", "/api/flashcards", { json: { deck: "Python", question: "Qu'est-ce qu'une liste ?", answer: "Une séquence ordonnée et mutable." } });
  assert.equal(card.status, 201);
  assert.equal(card.data.due_date, today);
  const id = card.data.id;

  assert.equal((await call("POST", "/api/flashcards", { json: { deck: "", question: "q", answer: "a" } })).status, 400);
  assert.equal((await call("POST", `/api/flashcards/${id}/review`, { json: { grade: "Parfait" } })).status, 400);
  assert.equal((await call("POST", "/api/flashcards/99999/review", { json: { grade: "Good" } })).status, 404);

  const again = await call("POST", `/api/flashcards/${id}/review`, { json: { grade: "Again" } });
  assert.equal(again.status, 200);
  assert.equal(again.data.xpAwarded, 1);
  assert.equal(again.data.card.interval_days, 0, "Again : reste due aujourd'hui");
  assert.equal(again.data.card.due_date, today);
  assert.equal(again.data.card.lapses, 1);

  const second = await call("POST", `/api/flashcards/${id}/review`, { json: { grade: "Good" } });
  assert.equal(second.data.xpAwarded, 0, "pas de farming d'XP le même jour");
  assert.equal(second.data.card.interval_days, 1, "Good : revue demain");
  assert.ok(second.data.card.due_date > today);

  const good = await call("POST", `/api/flashcards/${id}/review`, { json: { grade: "Good" } });
  assert.ok(good.data.card.interval_days >= 1);

  const stats = await call("GET", "/api/flashcards/stats");
  assert.equal(stats.data.total, 1);
  assert.equal(stats.data.reviewsToday, 3);
  assert.equal(stats.data.dueToday, 0);

  assert.equal((await call("DELETE", `/api/flashcards/${id}`)).status, 204);
  assert.equal((await call("GET", "/api/flashcards")).data.length, 0);
});

test("quêtes : progression calculée depuis les données réelles, réclamation unique", async () => {
  resetAll();
  const insert = sqlite.prepare(
    `INSERT INTO tasks (title, task_type, estimated_minutes, actual_minutes, date, status, completed_at, created_at, updated_at)
     VALUES (?, 'Flexible', ?, ?, ?, 'Completed', ?, ?, ?)`
  );
  insert.run("A", 30, 30, today, now(), now(), now());
  insert.run("B", 20, 20, today, now(), now(), now());
  insert.run("C", 10, 10, today, now(), now(), now());

  const board = await call("GET", "/api/quests");
  assert.equal(board.status, 200);
  const dailyTasks = board.data.daily.find((q) => q.code === "daily_tasks_3");
  assert.equal(dailyTasks.value, 3);
  assert.equal(dailyTasks.claimable, true);
  assert.equal(board.data.claimable, 2, "trois tâches + focus 60 min");

  const notDone = board.data.daily.find((q) => q.code === "daily_review_5");
  assert.equal(notDone.claimable, false);
  assert.equal((await call("POST", `/api/quests/${notDone.code}/claim`)).status, 400, "quête non terminée refusée");

  const claimed = await call("POST", "/api/quests/daily_tasks_3/claim");
  assert.equal(claimed.status, 200);
  assert.equal(claimed.data.xpAwarded, 15);
  assert.equal((await call("POST", "/api/quests/daily_tasks_3/claim")).status, 409, "déjà réclamée");
  assert.equal((await call("POST", "/api/quests/inconnue/claim")).status, 404);

  const after = await call("GET", "/api/quests");
  const refreshed = after.data.daily.find((q) => q.code === "daily_tasks_3");
  assert.equal(refreshed.claimed, true);
  assert.equal(refreshed.claimable, false);

  const week = questsForDate().filter((q) => q.period === "weekly");
  assert.equal(week.length, 5);
  assert.equal(sqlite.prepare(`SELECT COUNT(*) c FROM quest_claims`).get().c, 1);
});

test("assistant local : briefing réel, brouillon sans écriture, confirmation explicite", async () => {
  resetAll();
  const briefing = await call("GET", "/api/assistant/briefing");
  assert.equal(briefing.status, 200);
  assert.equal(briefing.data.date, today);
  assert.ok(Array.isArray(briefing.data.freeSlots));
  assert.ok(briefing.data.suggestions.length > 0);

  const help = await call("POST", "/api/assistant/chat", { json: { message: "aide" } });
  assert.equal(help.data.intent, "help");

  const plan = await call("POST", "/api/assistant/chat", { json: { message: "mon plan d'aujourd'hui" } });
  assert.equal(plan.data.intent, "day_plan");
  assert.equal(typeof plan.data.reply, "string");

  const before = sqlite.prepare(`SELECT COUNT(*) c FROM tasks`).get().c;
  const draftAnswer = await call("POST", "/api/assistant/chat", { json: { message: "ajoute réviser Python demain à 18h pendant 45 min" } });
  assert.equal(draftAnswer.data.intent, "task_draft");
  assert.ok(draftAnswer.data.draft);
  assert.equal(draftAnswer.data.draft.startTime, "18:00");
  assert.equal(draftAnswer.data.draft.estimatedMinutes, 45);
  assert.equal(sqlite.prepare(`SELECT COUNT(*) c FROM tasks`).get().c, before, "le brouillon n'écrit rien");

  const parsed = await call("POST", "/api/assistant/parse-task", { json: { text: "réviser Python demain à 18h pendant 45 min" } });
  assert.equal(parsed.data.startTime, "18:00");

  const confirmed = await call("POST", "/api/assistant/confirm-task", { json: draftAnswer.data.draft });
  assert.equal(confirmed.status, 201);
  assert.equal(confirmed.data.task.title, draftAnswer.data.draft.title);
  assert.equal(sqlite.prepare(`SELECT COUNT(*) c FROM tasks`).get().c, before + 1);

  assert.equal((await call("POST", "/api/assistant/confirm-task", { json: { title: "" } })).status, 400);
  assert.equal((await call("POST", "/api/assistant/chat", { json: { message: "" } })).status, 400);
});

test("what-if : simulation en lecture seule, conflits signalés, entrées invalides refusées", async () => {
  resetAll();
  const before = sqlite.prepare(`SELECT COUNT(*) c FROM tasks`).get().c;
  const freeBefore = getFreeSlots(today).reduce((s, x) => s + x.durationMinutes, 0);

  const sim = await call("POST", "/api/planning/what-if", {
    json: { horizonDays: 3, extraMinutesPerDay: 60, fixedBlock: { date: today, startTime: "09:00", endTime: "11:00", label: "Cours ajouté" } },
  });
  assert.equal(sim.status, 200);
  assert.equal(sim.data.applied, false);
  assert.equal(sim.data.horizonDays, 3);
  assert.ok(sim.data.totals.lostMinutes >= 60, "la charge ajoutée réduit la liberté");
  assert.ok(sim.data.summary.length > 0);
  assert.equal(sqlite.prepare(`SELECT COUNT(*) c FROM tasks`).get().c, before, "aucune tâche créée");
  assert.equal(getFreeSlots(today).reduce((s, x) => s + x.durationMinutes, 0), freeBefore, "créneaux réels inchangés");

  assert.equal(
    (await call("POST", "/api/planning/what-if", { json: { fixedBlock: { date: today, startTime: "20:00", endTime: "09:00" } } })).status,
    400,
    "bloc qui finit avant de commencer"
  );
  assert.equal((await call("POST", "/api/planning/what-if", { json: { horizonDays: 90 } })).status, 400);
});

test("réglages : mode de charge via API et cohérence de la fenêtre", async () => {
  const updated = await call("PUT", "/api/settings/workload", { json: { mode: "holiday", applyPreset: true } });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.mode, "holiday");
  assert.equal(updated.data.dailyFocusLimitMinutes, 90);
  assert.equal(updated.data.dayStart, "09:00");

  assert.equal((await call("PUT", "/api/settings/workload", { json: { dayStart: "20:00", dayEnd: "08:00" } })).status, 400);
  assert.equal((await call("PUT", "/api/settings/workload", { json: { mode: "inconnu" } })).status, 400);

  const status = await call("GET", "/api/settings/workload");
  assert.equal(status.data.mode, "holiday");
  assert.ok(status.data.today.freeMinutes >= 0);

  // remise à l'état normal pour ne pas surprendre un lancement manuel qui réutiliserait cette base de test
  updateWorkloadSettings({ mode: "normal", applyPreset: true });
});

test.after(() => {
  if (server) server.close();
  sqlite.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});
