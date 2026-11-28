import { sqlite } from "../db";
import { addDays, isoWeekday, localDateString } from "./dateUtils";

/**
 * QUÊTES (MVP6)
 * Des objectifs courts et concrets, calculés à partir d'actions réelles
 * (tâches terminées, minutes de focus, révisions, habitudes, sport, lecture).
 * Aucune progression n'est stockée : elle est recalculée depuis la base.
 * Réclamer une quête est idempotent par période (contrainte UNIQUE).
 */

export type QuestPeriod = "daily" | "weekly";
export type QuestMetric = "tasks" | "focus" | "reviews" | "habit" | "sport" | "pages";

export interface QuestDefinition {
  code: string;
  title: string;
  description: string;
  period: QuestPeriod;
  metric: QuestMetric;
  target: number;
  xp: number;
  icon: string;
}

export const QUEST_DEFINITIONS: QuestDefinition[] = [
  {
    code: "daily_tasks_3",
    title: "Trois victoires",
    description: "Terminer 3 tâches aujourd'hui (tâches classiques et routines).",
    period: "daily",
    metric: "tasks",
    target: 3,
    xp: 15,
    icon: "✅",
  },
  {
    code: "daily_focus_60",
    title: "Une heure de concentration",
    description: "Cumuler 60 minutes de travail terminé aujourd'hui.",
    period: "daily",
    metric: "focus",
    target: 60,
    xp: 15,
    icon: "🎯",
  },
  {
    code: "daily_review_5",
    title: "Mémoire fraîche",
    description: "Réviser 5 cartes de révision aujourd'hui.",
    period: "daily",
    metric: "reviews",
    target: 5,
    xp: 15,
    icon: "🧠",
  },
  {
    code: "daily_habit_1",
    title: "Un pas régulier",
    description: "Cocher au moins une habitude aujourd'hui.",
    period: "daily",
    metric: "habit",
    target: 1,
    xp: 10,
    icon: "🔥",
  },
  {
    code: "weekly_tasks_15",
    title: "Semaine productive",
    description: "Terminer 15 tâches cette semaine.",
    period: "weekly",
    metric: "tasks",
    target: 15,
    xp: 40,
    icon: "🏁",
  },
  {
    code: "weekly_focus_300",
    title: "Cinq heures de focus",
    description: "Cumuler 300 minutes de travail terminé cette semaine.",
    period: "weekly",
    metric: "focus",
    target: 300,
    xp: 40,
    icon: "⏱️",
  },
  {
    code: "weekly_reviews_20",
    title: "Révisions solides",
    description: "Réviser 20 cartes cette semaine.",
    period: "weekly",
    metric: "reviews",
    target: 20,
    xp: 40,
    icon: "📚",
  },
  {
    code: "weekly_sport_2",
    title: "Deux séances",
    description: "Enregistrer 2 séances de sport cette semaine.",
    period: "weekly",
    metric: "sport",
    target: 2,
    xp: 30,
    icon: "💪",
  },
  {
    code: "weekly_pages_50",
    title: "Cinquante pages",
    description: "Lire 50 pages cette semaine.",
    period: "weekly",
    metric: "pages",
    target: 50,
    xp: 30,
    icon: "📖",
  },
];

export function mondayOf(date: string): string {
  return addDays(date, -(isoWeekday(date) - 1));
}

export function periodFor(period: QuestPeriod, date = localDateString(new Date())): { key: string; from: string; to: string } {
  if (period === "daily") return { key: date, from: date, to: date };
  const from = mondayOf(date);
  return { key: from, from, to: addDays(from, 6) };
}

interface MetricProgress {
  value: number;
  detail: string;
}

/** Date locale d'un horodatage ISO (les `*_at` sont en UTC). */
function localDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : localDateString(d);
}

const within = (iso: string | null | undefined, from: string, to: string): boolean => {
  const day = localDay(iso);
  return !!day && day >= from && day <= to;
};

function metricProgress(metric: QuestMetric, from: string, to: string): MetricProgress {
  const inRange = (column: string) => `${column} BETWEEN ? AND ?`;
  if (metric === "tasks") {
    const tasks = (
      sqlite
        .prepare(`SELECT completed_at FROM tasks WHERE status = 'Completed' AND completed_at IS NOT NULL`)
        .all() as Array<{ completed_at: string }>
    ).filter((t) => within(t.completed_at, from, to)).length;
    const occurrences = (
      sqlite
        .prepare(`SELECT completed_at FROM task_occurrences WHERE status = 'Completed' AND completed_at IS NOT NULL`)
        .all() as Array<{ completed_at: string }>
    ).filter((o) => within(o.completed_at, from, to)).length;
    return { value: tasks + occurrences, detail: `${tasks + occurrences} tâche(s) terminée(s)` };
  }
  if (metric === "focus") {
    const tasks = (
      sqlite
        .prepare(
          `SELECT completed_at, actual_minutes, estimated_minutes FROM tasks
           WHERE status = 'Completed' AND completed_at IS NOT NULL`
        )
        .all() as Array<{ completed_at: string; actual_minutes: number | null; estimated_minutes: number }>
    )
      .filter((t) => within(t.completed_at, from, to))
      .reduce((sum, t) => sum + (t.actual_minutes ?? t.estimated_minutes ?? 0), 0);
    const occurrences = (
      sqlite
        .prepare(
          `SELECT o.completed_at, o.actual_minutes, r.estimated_minutes
           FROM task_occurrences o JOIN recurring_rules r ON r.id = o.rule_id
           WHERE o.status = 'Completed' AND o.completed_at IS NOT NULL`
        )
        .all() as Array<{ completed_at: string; actual_minutes: number | null; estimated_minutes: number | null }>
    )
      .filter((o) => within(o.completed_at, from, to))
      .reduce((sum, o) => sum + (o.actual_minutes ?? o.estimated_minutes ?? 0), 0);
    const total = Math.round(tasks + occurrences);
    return { value: total, detail: `${total} minute(s)` };
  }
  if (metric === "reviews") {
    const value = (sqlite.prepare(`SELECT reviewed_at FROM flashcard_reviews`).all() as Array<{ reviewed_at: string }>).filter((r) =>
      within(r.reviewed_at, from, to)
    ).length;
    return { value, detail: `${value} carte(s) révisée(s)` };
  }
  if (metric === "habit") {
    const value = (
      sqlite
        .prepare(`SELECT COUNT(*) AS c FROM habit_logs WHERE status IN ('Completed', 'Protected') AND ${inRange("date")}`)
        .get(from, to) as { c: number }
    ).c;
    return { value, detail: `${value} habitude(s) cochée(s)` };
  }
  if (metric === "sport") {
    const value = (
      sqlite.prepare(`SELECT COUNT(*) AS c FROM workout_sessions WHERE ${inRange("date")}`).get(from, to) as { c: number }
    ).c;
    return { value, detail: `${value} séance(s) de sport` };
  }
  const value = (
    sqlite
      .prepare(`SELECT COALESCE(SUM(pages_read), 0) AS p FROM reading_sessions WHERE ${inRange("date")}`)
      .get(from, to) as { p: number }
  ).p;
  return { value, detail: `${value} page(s) lue(s)` };
}

export function questsForDate(date = localDateString(new Date())) {
  return QUEST_DEFINITIONS.map((quest) => {
    const period = periodFor(quest.period, date);
    const progress = metricProgress(quest.metric, period.from, period.to);
    const claim = sqlite
      .prepare(`SELECT claimed_at, xp_awarded FROM quest_claims WHERE quest_code = ? AND period_key = ?`)
      .get(quest.code, period.key) as { claimed_at: string; xp_awarded: number } | undefined;
    const value = Math.min(progress.value, quest.target);
    return {
      ...quest,
      periodKey: period.key,
      periodFrom: period.from,
      periodTo: period.to,
      value: progress.value,
      detail: progress.detail,
      percent: Math.min(100, Math.round((progress.value / quest.target) * 100)),
      claimable: !claim && progress.value >= quest.target,
      claimed: !!claim,
      claimedAt: claim?.claimed_at ?? null,
      xpAwarded: claim?.xp_awarded ?? null,
      targetLabel: `${value}/${quest.target}`,
    };
  });
}

export function claimQuest(code: string, date = localDateString(new Date())) {
  const quest = QUEST_DEFINITIONS.find((q) => q.code === code);
  if (!quest) return { error: "Quête inconnue." as const, status: 404 };
  const period = periodFor(quest.period, date);
  const progress = metricProgress(quest.metric, period.from, period.to);
  if (progress.value < quest.target) {
    return { error: `Quête non terminée (${progress.value}/${quest.target}).` as const, status: 400 };
  }
  const existing = sqlite
    .prepare(`SELECT id FROM quest_claims WHERE quest_code = ? AND period_key = ?`)
    .get(code, period.key);
  if (existing) return { error: "Quête déjà réclamée pour cette période." as const, status: 409 };

  const now = new Date().toISOString();
  try {
    sqlite
      .prepare(
        `INSERT INTO quest_claims (quest_code, period_key, period_type, claimed_at, xp_awarded) VALUES (?, ?, ?, ?, ?)`
      )
      .run(code, period.key, quest.period, now, quest.xp);
  } catch {
    return { error: "Quête déjà réclamée pour cette période." as const, status: 409 };
  }
  return { quest, xpAwarded: quest.xp, periodKey: period.key, claimedAt: now };
}
