import { Router } from "express";
import { z } from "zod";
import { sqlite } from "../db";
import { ASSISTANT_CAPABILITIES, ASSISTANT_SUGGESTIONS, assistantAnswer, buildBriefing, parseTaskDraft } from "../services/assistant";

const router = Router();

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

router.get("/briefing", (_req, res) => {
  res.json({ ...buildBriefing(), suggestions: ASSISTANT_SUGGESTIONS, capabilities: ASSISTANT_CAPABILITIES });
});

router.get("/capabilities", (_req, res) => {
  res.json({ capabilities: ASSISTANT_CAPABILITIES, suggestions: ASSISTANT_SUGGESTIONS });
});

router.post("/chat", (req, res) => {
  const parsed = z.object({ message: z.string().trim().min(1).max(2000) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Message invalide." });
  res.json(assistantAnswer(parsed.data.message));
});

/** Analyse une phrase sans rien écrire : utile pour l'Ajout rapide. */
router.post("/parse-task", (req, res) => {
  const parsed = z.object({ text: z.string().trim().min(1).max(500) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Texte invalide." });
  res.json(parseTaskDraft(parsed.data.text));
});

/** Création explicite après confirmation du brouillon dans l'interface. */
router.post("/confirm-task", (req, res) => {
  const parsed = z
    .object({
      title: z.string().trim().min(1).max(120),
      date: z.string().regex(DATE_RE).optional().nullable(),
      startTime: z.string().regex(TIME_RE).optional().nullable(),
      estimatedMinutes: z.number().int().min(5).max(600).optional(),
      priority: z.enum(["Critical", "High", "Medium", "Low", "Optional"]).optional(),
      difficulty: z.enum(["Easy", "Medium", "Hard", "VeryHard"]).optional(),
      taskType: z.enum(["Fixed", "Flexible", "Urgent"]).optional(),
      category: z.string().trim().max(60).optional(),
      description: z.string().max(1000).optional().nullable(),
      skillId: z.number().int().optional().nullable(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Données invalides.", details: parsed.error.flatten() });
  const t = parsed.data;
  const now = new Date().toISOString();
  const info = sqlite
    .prepare(
      `INSERT INTO tasks (title, description, category, priority, difficulty, task_type, flexibility, estimated_minutes,
        date, start_time, status, skill_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?)`
    )
    .run(
      t.title,
      t.description ?? null,
      t.category ?? "Général",
      t.priority ?? "Medium",
      t.difficulty ?? "Medium",
      t.taskType ?? "Flexible",
      t.taskType === "Fixed" ? "Fixed" : "FullyFlexible",
      t.estimatedMinutes ?? 30,
      t.date ?? null,
      t.startTime ?? null,
      t.skillId ?? null,
      now,
      now
    );
  const task = sqlite.prepare(`SELECT * FROM tasks WHERE id = ?`).get(info.lastInsertRowid);
  res.status(201).json({ task, note: "Tâche créée après confirmation explicite." });
});

export default router;
