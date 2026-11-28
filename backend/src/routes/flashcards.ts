import { Router } from "express";
import { z } from "zod";
import { sqlite } from "../db";
import { addDays, localDateString } from "../services/dateUtils";
import { awardXp } from "../services/xpEngine";
import { evaluateAchievements } from "../services/achievementsEngine";

const router = Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export type ReviewGrade = "Again" | "Hard" | "Good" | "Easy";
export const XP_BY_GRADE: Record<ReviewGrade, number> = { Again: 1, Hard: 2, Good: 3, Easy: 5 };

/**
 * `reviewed_at` est un horodatage ISO (UTC). Une « journée » métier est locale :
 * on convertit donc chaque horodatage en date locale avant de comparer, sinon
 * une révision faite entre 00:00 et 01:00 (UTC+1) compterait la veille.
 */
const localDayOf = (iso: string | null | undefined): string | null => {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : localDateString(d);
};

const cardInput = z.object({
  deck: z.string().trim().min(1).max(80),
  question: z.string().trim().min(1).max(2000),
  answer: z.string().trim().min(1).max(5000),
  subjectId: z.number().int().optional().nullable(),
  studyDocumentId: z.number().int().optional().nullable(),
  tags: z.string().max(300).optional().nullable(),
});

const withRelation = (rows: any[]) =>
  rows.map((r) => ({
    ...r,
    subject_name: r.subject_name ?? null,
    due: r.due_date <= localDateString(new Date()),
  }));

router.get("/", (req, res) => {
  const today = localDateString(new Date());
  const conditions: string[] = [];
  const params: any[] = [];
  if (req.query.deck) {
    conditions.push(`f.deck = ?`);
    params.push(String(req.query.deck));
  }
  if (req.query.subjectId) {
    conditions.push(`f.subject_id = ?`);
    params.push(Number(req.query.subjectId));
  }
  if (req.query.due === "1") {
    conditions.push(`f.due_date <= ?`);
    params.push(today);
  }
  if (req.query.search) {
    conditions.push(`(f.question LIKE ? OR f.answer LIKE ? OR f.tags LIKE ?)`);
    const like = `%${String(req.query.search)}%`;
    params.push(like, like, like);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = sqlite
    .prepare(
      `SELECT f.*, s.name AS subject_name FROM flashcards f LEFT JOIN subjects s ON s.id = f.subject_id
       ${where}
       ORDER BY CASE WHEN f.due_date <= ? THEN 0 ELSE 1 END, f.due_date, f.id LIMIT 500`
    )
    .all(...params, today);
  res.json(withRelation(rows as any[]));
});

router.get("/stats", (_req, res) => {
  const today = localDateString(new Date());
  const total = (sqlite.prepare(`SELECT COUNT(*) AS c FROM flashcards`).get() as { c: number }).c;
  const dueToday = (sqlite.prepare(`SELECT COUNT(*) AS c FROM flashcards WHERE due_date <= ?`).get(today) as { c: number }).c;
  const reviewsToday = (
    sqlite.prepare(`SELECT reviewed_at FROM flashcard_reviews`).all() as Array<{ reviewed_at: string }>
  ).filter((r) => localDayOf(r.reviewed_at) === today).length;
  const decks = sqlite
    .prepare(
      `SELECT deck, COUNT(*) AS total,
              SUM(CASE WHEN due_date <= ? THEN 1 ELSE 0 END) AS due
       FROM flashcards GROUP BY deck ORDER BY deck`
    )
    .all(today);
  const nextDue = sqlite
    .prepare(`SELECT MIN(due_date) AS next FROM flashcards WHERE due_date > ?`)
    .get(today) as { next: string | null };
  res.json({ total, dueToday, reviewsToday, decks, nextDue: nextDue.next });
});

router.post("/", (req, res) => {
  const parsed = cardInput.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Données invalides.", details: parsed.error.flatten() });
  const c = parsed.data;
  const now = new Date().toISOString();
  const info = sqlite
    .prepare(
      `INSERT INTO flashcards (deck, question, answer, subject_id, study_document_id, tags, ease, interval_days, due_date, reviews, lapses, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 2.5, 0, ?, 0, 0, ?, ?)`
    )
    .run(c.deck, c.question, c.answer, c.subjectId ?? null, c.studyDocumentId ?? null, c.tags ?? null, localDateString(new Date()), now, now);
  res.status(201).json(sqlite.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(info.lastInsertRowid));
});

router.put("/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = sqlite.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(id) as any;
  if (!existing) return res.status(404).json({ error: "Carte introuvable." });
  const parsed = cardInput.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Données invalides.", details: parsed.error.flatten() });
  const c = parsed.data;
  sqlite
    .prepare(
      `UPDATE flashcards SET deck = ?, question = ?, answer = ?, subject_id = ?, study_document_id = ?, tags = ?, updated_at = ? WHERE id = ?`
    )
    .run(
      c.deck ?? existing.deck,
      c.question ?? existing.question,
      c.answer ?? existing.answer,
      c.subjectId !== undefined ? c.subjectId : existing.subject_id,
      c.studyDocumentId !== undefined ? c.studyDocumentId : existing.study_document_id,
      c.tags !== undefined ? c.tags : existing.tags,
      new Date().toISOString(),
      id
    );
  res.json(sqlite.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(id));
});

router.delete("/:id", (req, res) => {
  sqlite.prepare(`DELETE FROM flashcard_reviews WHERE card_id = ?`).run(Number(req.params.id));
  sqlite.prepare(`DELETE FROM flashcards WHERE id = ?`).run(Number(req.params.id));
  res.status(204).send();
});

/**
 * Révision d'une carte. Planification inspirée de SM-2, volontairement simple
 * et prévisible : aucune donnée n'est inventée, la carte reste due aujourd'hui
 * si la réponse est « Again ».
 */
router.post("/:id/review", (req, res) => {
  const id = Number(req.params.id);
  const card = sqlite.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(id) as any;
  if (!card) return res.status(404).json({ error: "Carte introuvable." });
  const parsed = z.object({ grade: z.enum(["Again", "Hard", "Good", "Easy"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Note de révision invalide." });

  const grade = parsed.data.grade as ReviewGrade;
  const today = localDateString(new Date());
  let ease = Math.max(1.3, Math.min(3.2, card.ease));
  let interval = Number(card.interval_days) || 0;

  if (grade === "Again") {
    ease = Math.max(1.3, ease - 0.2);
    interval = 0;
  } else if (grade === "Hard") {
    ease = Math.max(1.3, ease - 0.15);
    interval = interval === 0 ? 1 : Math.max(1, Math.round(interval * 1.2));
  } else if (grade === "Good") {
    interval = interval === 0 ? 1 : Math.max(1, Math.round(interval * ease));
  } else {
    ease = Math.min(3.2, ease + 0.15);
    interval = interval === 0 ? 4 : Math.max(1, Math.round(interval * ease * 1.3));
  }

  // L'XP n'est versé qu'une fois par carte et par jour : réviser en boucle « Again » ne permet pas de farmer.
  const alreadyRewardedToday = (
    sqlite.prepare(`SELECT reviewed_at FROM flashcard_reviews WHERE card_id = ?`).all(id) as Array<{ reviewed_at: string }>
  ).some((r) => localDayOf(r.reviewed_at) === today);

  const dueDate = addDays(today, interval);
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `UPDATE flashcards SET ease = ?, interval_days = ?, due_date = ?, reviews = reviews + 1,
       lapses = lapses + ?, updated_at = ? WHERE id = ?`
    )
    .run(ease, interval, dueDate, grade === "Again" ? 1 : 0, now, id);
  sqlite
    .prepare(`INSERT INTO flashcard_reviews (card_id, grade, reviewed_at, interval_days, ease) VALUES (?, ?, ?, ?, ?)`)
    .run(id, grade, now, interval, ease);

  const xpAwarded = alreadyRewardedToday ? 0 : XP_BY_GRADE[grade];
  if (xpAwarded > 0) awardXp("Flashcard", id, "Révisions", xpAwarded, `Carte révisée : ${card.question.slice(0, 80)}`);

  const newlyUnlocked = evaluateAchievements();
  res.json({
    card: sqlite.prepare(`SELECT * FROM flashcards WHERE id = ?`).get(id),
    xpAwarded,
    newlyUnlocked,
    stats: {
      dueToday: (sqlite.prepare(`SELECT COUNT(*) AS c FROM flashcards WHERE due_date <= ?`).get(today) as { c: number }).c,
    },
  });
});

export default router;
