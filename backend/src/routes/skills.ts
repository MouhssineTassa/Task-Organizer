import { Router } from "express";
import { z } from "zod";
import { sqlite } from "../db";
import { localDateString } from "../services/dateUtils";
import { awardXp, levelFromXp } from "../services/xpEngine";
import { evaluateAchievements } from "../services/achievementsEngine";

const router = Router();

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const skillInput = z.object({
  name: z.string().trim().min(1).max(80),
  category: z.string().trim().min(1).max(60).optional(),
  description: z.string().max(500).optional().nullable(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  targetMinutes: z.number().int().min(0).max(60000).optional().nullable(),
});

/** XP gagné en pratiquant une compétence : 1 XP par tranche de 10 min, borné. */
export function xpForPractice(minutes: number): number {
  return Math.min(30, Math.max(2, Math.round(minutes / 10)));
}

function skillStats(skill: any) {
  const practice = sqlite
    .prepare(`SELECT COALESCE(SUM(minutes), 0) AS minutes, COUNT(*) AS sessions FROM skill_logs WHERE skill_id = ?`)
    .get(skill.id) as { minutes: number; sessions: number };
  const linked = sqlite
    .prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END), 0) AS completed,
              COALESCE(SUM(CASE WHEN status = 'Completed' THEN COALESCE(actual_minutes, estimated_minutes) ELSE 0 END), 0) AS minutes
       FROM tasks WHERE skill_id = ?`
    )
    .get(skill.id) as { total: number; completed: number; minutes: number };
  const xp = (
    sqlite.prepare(`SELECT COALESCE(SUM(amount), 0) AS xp FROM xp_events WHERE skill_id = ?`).get(skill.id) as { xp: number }
  ).xp;
  const level = levelFromXp(xp);
  const totalMinutes = practice.minutes + linked.minutes;
  return {
    ...skill,
    xp,
    level: level.level,
    xpIntoLevel: level.xpIntoLevel,
    xpForNextLevel: level.xpForNextLevel,
    practiceMinutes: practice.minutes,
    practiceSessions: practice.sessions,
    linkedTasksTotal: linked.total,
    linkedTasksCompleted: linked.completed,
    totalMinutes,
    targetProgress:
      skill.target_minutes && skill.target_minutes > 0
        ? Math.min(100, Math.round((totalMinutes / skill.target_minutes) * 100))
        : null,
  };
}

router.get("/", (req, res) => {
  const includeArchived = req.query.all === "1";
  const rows = sqlite
    .prepare(`SELECT * FROM skills ${includeArchived ? "" : "WHERE status = 'Active'"} ORDER BY status, name`)
    .all() as any[];
  res.json(rows.map(skillStats));
});

router.post("/", (req, res) => {
  const parsed = skillInput.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Données invalides.", details: parsed.error.flatten() });
  const s = parsed.data;
  const info = sqlite
    .prepare(
      `INSERT INTO skills (name, category, description, color, target_minutes, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'Active', ?)`
    )
    .run(s.name, s.category ?? "Général", s.description ?? null, s.color ?? "#6366f1", s.targetMinutes ?? null, new Date().toISOString());
  const row = sqlite.prepare(`SELECT * FROM skills WHERE id = ?`).get(info.lastInsertRowid) as any;
  res.status(201).json(skillStats(row));
});

router.put("/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = sqlite.prepare(`SELECT * FROM skills WHERE id = ?`).get(id) as any;
  if (!existing) return res.status(404).json({ error: "Compétence introuvable." });
  const parsed = skillInput.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Données invalides.", details: parsed.error.flatten() });
  const s = parsed.data;
  sqlite
    .prepare(
      `UPDATE skills SET name = ?, category = ?, description = ?, color = ?, target_minutes = ? WHERE id = ?`
    )
    .run(
      s.name ?? existing.name,
      s.category ?? existing.category,
      s.description !== undefined ? s.description : existing.description,
      s.color ?? existing.color,
      s.targetMinutes !== undefined ? s.targetMinutes : existing.target_minutes,
      id
    );
  res.json(skillStats(sqlite.prepare(`SELECT * FROM skills WHERE id = ?`).get(id)));
});

/** Archiver conserve l'historique (les tâches et gains d'XP restent liés). */
router.delete("/:id", (req, res) => {
  const id = Number(req.params.id);
  const existing = sqlite.prepare(`SELECT * FROM skills WHERE id = ?`).get(id) as any;
  if (!existing) return res.status(404).json({ error: "Compétence introuvable." });
  if (existing.status === "Archived") return res.status(404).json({ error: "Compétence déjà archivée." });
  sqlite.prepare(`UPDATE skills SET status = 'Archived' WHERE id = ?`).run(id);
  res.status(204).send();
});

router.get("/:id/logs", (req, res) => {
  const id = Number(req.params.id);
  if (!sqlite.prepare(`SELECT id FROM skills WHERE id = ?`).get(id)) return res.status(404).json({ error: "Compétence introuvable." });
  res.json(
    sqlite.prepare(`SELECT * FROM skill_logs WHERE skill_id = ? ORDER BY date DESC, id DESC LIMIT 100`).all(id)
  );
});

/** Journalise une vraie séance de pratique et verse l'XP correspondant. */
router.post("/:id/log", (req, res) => {
  const id = Number(req.params.id);
  const skill = sqlite.prepare(`SELECT * FROM skills WHERE id = ?`).get(id) as any;
  if (!skill || skill.status !== "Active") return res.status(404).json({ error: "Compétence introuvable." });

  const parsed = z
    .object({
      date: z.string().regex(DATE_RE).optional(),
      minutes: z.number().int().min(1).max(1440),
      note: z.string().max(500).optional().nullable(),
      taskId: z.number().int().optional().nullable(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Données invalides.", details: parsed.error.flatten() });

  const date = parsed.data.date ?? localDateString(new Date());
  if (date > localDateString(new Date())) return res.status(400).json({ error: "La date ne peut pas être dans le futur." });

  const xp = xpForPractice(parsed.data.minutes);
  const now = new Date().toISOString();
  const info = sqlite
    .prepare(
      `INSERT INTO skill_logs (skill_id, date, minutes, note, task_id, xp_awarded, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, date, parsed.data.minutes, parsed.data.note ?? null, parsed.data.taskId ?? null, xp, now);
  awardXp("Skill", id, skill.category, xp, `Pratique : ${skill.name}`, id);
  const newlyUnlocked = evaluateAchievements();

  res.status(201).json({
    log: sqlite.prepare(`SELECT * FROM skill_logs WHERE id = ?`).get(info.lastInsertRowid),
    skill: skillStats(sqlite.prepare(`SELECT * FROM skills WHERE id = ?`).get(id)),
    xpAwarded: xp,
    newlyUnlocked,
  });
});

export default router;
