import { sqlite } from "../db";
import { addDays, localDateString } from "./dateUtils";
import { getFreeSlots, getOccupiedBlocksForDate, toMinutes } from "./plannerEngine";
import { getWorkloadSettings } from "./settings";
import { occurrencesForDate } from "./recurring";

/**
 * SIMULATION « WHAT-IF » (MVP6)
 * Répond à « que se passe-t-il si j'ajoute un cours / 1 h de travail par
 * jour ? » sans jamais écrire en base. Le résultat compare les capacités
 * actuelles et simulées, puis indique quelles tâches flexibles ne tiendraient
 * plus. Toute application réelle reste une action explicite de l'utilisateur.
 */

export interface WhatIfFixedBlock {
  date: string;
  startTime: string;
  endTime: string;
  label?: string;
}

export interface WhatIfInput {
  horizonDays?: number;
  extraMinutesPerDay?: number;
  fixedBlock?: WhatIfFixedBlock | null;
}

interface DaySimulation {
  date: string;
  currentFreeMinutes: number;
  simulatedFreeMinutes: number;
  lostMinutes: number;
  lostToExtra: number;
  lostToFixedBlock: number;
  focusLimit: number;
  plannedFocusMinutes: number;
  currentCapacity: number;
  simulatedCapacity: number;
  conflicts: Array<{ label: string; startTime: string; endTime: string }>;
}

const overlapMinutes = (aStart: number, aEnd: number, bStart: number, bEnd: number) =>
  Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));

function plannedFocusMinutes(date: string): number {
  const tasks = (
    sqlite
      .prepare(
        `SELECT COALESCE(SUM(estimated_minutes), 0) AS m FROM tasks
         WHERE date = ? AND start_time IS NOT NULL AND status = 'Pending'`
      )
      .get(date) as { m: number }
  ).m;
  const occurrences = occurrencesForDate(date)
    .filter((o) => o.status === "Pending" && o.time)
    .reduce((sum, o) => sum + (o.estimatedMinutes || 30), 0);
  return tasks + occurrences;
}

function flexibleTasks() {
  return sqlite
    .prepare(
      `SELECT * FROM tasks WHERE status = 'Pending' AND (start_time IS NULL OR start_time = '') AND task_type = 'Flexible'
       ORDER BY deadline IS NULL, deadline, CASE priority
         WHEN 'Critical' THEN 0 WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 WHEN 'Low' THEN 3 ELSE 4 END`
    )
    .all() as any[];
}

function simulatePlacements(capacities: Map<string, number>, tasks: any[]) {
  const remaining = new Map(capacities);
  const placed: number[] = [];
  const unplaced: Array<{ taskId: number; title: string; estimatedMinutes: number; reason: string }> = [];
  for (const task of tasks) {
    const deadline = task.deadline ? String(task.deadline) : null;
    const dates = [...remaining.keys()].filter((d) => !deadline || d <= deadline).sort();
    const day = dates.find((d) => (remaining.get(d) ?? 0) >= task.estimated_minutes);
    if (!day) {
      unplaced.push({
        taskId: task.id,
        title: task.title,
        estimatedMinutes: task.estimated_minutes,
        reason: deadline
          ? `Ne tient plus avant la deadline du ${deadline}`
          : `Ne tient plus dans les créneaux simulés`,
      });
      continue;
    }
    remaining.set(day, (remaining.get(day) ?? 0) - task.estimated_minutes);
    placed.push(task.id);
  }
  return { placed, unplaced };
}

export function simulateWhatIf(input: WhatIfInput) {
  const workload = getWorkloadSettings();
  const horizonDays = Math.min(31, Math.max(1, Math.round(input.horizonDays ?? 7)));
  const extraMinutesPerDay = Math.min(720, Math.max(0, Math.round(input.extraMinutesPerDay ?? 0)));
  const fixedBlock = input.fixedBlock ?? null;

  if (fixedBlock) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fixedBlock.date)) throw new Error("Date du bloc invalide (YYYY-MM-DD).");
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(fixedBlock.startTime) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(fixedBlock.endTime)) {
      throw new Error("Heure du bloc invalide (HH:MM).");
    }
    if (toMinutes(fixedBlock.endTime) <= toMinutes(fixedBlock.startTime)) throw new Error("Le bloc doit finir après son début.");
  }

  const today = localDateString(new Date());
  const days: DaySimulation[] = [];
  const currentCapacities = new Map<string, number>();
  const simulatedCapacities = new Map<string, number>();

  for (let i = 0; i < horizonDays; i++) {
    const date = addDays(today, i);
    const slots = getFreeSlots(date);
    const currentFreeMinutes = slots.reduce((sum, s) => sum + s.durationMinutes, 0);
    const planned = plannedFocusMinutes(date);
    const focusAvailable = Math.max(0, workload.dailyFocusLimitMinutes - planned);

    let lostToFixedBlock = 0;
    const conflicts: DaySimulation["conflicts"] = [];
    if (fixedBlock && fixedBlock.date === date) {
      const start = toMinutes(fixedBlock.startTime);
      const end = toMinutes(fixedBlock.endTime);
      lostToFixedBlock = slots.reduce((sum, s) => sum + overlapMinutes(toMinutes(s.start), toMinutes(s.end), start, end), 0);
      for (const block of getOccupiedBlocksForDate(date)) {
        const bStart = toMinutes(block.startTime);
        const bEnd = toMinutes(block.endTime);
        if (overlapMinutes(start, end, bStart, bEnd) > 0) {
          conflicts.push({ label: block.label, startTime: block.startTime, endTime: block.endTime });
        }
      }
    }

    const lostToExtra = Math.min(extraMinutesPerDay, Math.max(0, currentFreeMinutes - lostToFixedBlock));
    const simulatedFreeMinutes = Math.max(0, currentFreeMinutes - lostToFixedBlock - lostToExtra);
    const currentCapacity = Math.min(currentFreeMinutes, focusAvailable);
    const simulatedCapacity = Math.min(simulatedFreeMinutes, focusAvailable);

    currentCapacities.set(date, currentCapacity);
    simulatedCapacities.set(date, simulatedCapacity);
    days.push({
      date,
      currentFreeMinutes,
      simulatedFreeMinutes,
      lostMinutes: currentFreeMinutes - simulatedFreeMinutes,
      lostToExtra,
      lostToFixedBlock,
      focusLimit: workload.dailyFocusLimitMinutes,
      plannedFocusMinutes: planned,
      currentCapacity,
      simulatedCapacity,
      conflicts,
    });
  }

  const tasks = flexibleTasks();
  const current = simulatePlacements(currentCapacities, tasks);
  const simulated = simulatePlacements(simulatedCapacities, tasks);
  const newlyUnplaced = simulated.unplaced.filter((u) => current.placed.includes(u.taskId));

  return {
    applied: false,
    note: "Simulation uniquement : rien n'a été modifié. Les propositions de placement restent à valider.",
    mode: workload.mode,
    horizonDays,
    extraMinutesPerDay,
    fixedBlock,
    days,
    totals: {
      currentFreeMinutes: days.reduce((s, d) => s + d.currentFreeMinutes, 0),
      simulatedFreeMinutes: days.reduce((s, d) => s + d.simulatedFreeMinutes, 0),
      lostMinutes: days.reduce((s, d) => s + d.lostMinutes, 0),
    },
    tasks: {
      totalFlexible: tasks.length,
      currentlyPlaceable: current.placed.length,
      stillPlaceable: simulated.placed.length,
      newlyUnplaced,
      alreadyUnplaced: simulated.unplaced.filter((u) => !current.placed.includes(u.taskId)),
    },
    feasible: !fixedBlock || !days.some((d) => d.date === fixedBlock.date && d.conflicts.length > 0),
    summary: [
      fixedBlock
        ? `Bloc « ${fixedBlock.label ?? "ajouté"} » le ${fixedBlock.date} de ${fixedBlock.startTime} à ${fixedBlock.endTime}.`
        : null,
      extraMinutesPerDay > 0 ? `${extraMinutesPerDay} min de charge supplémentaire par jour.` : null,
      `${days.reduce((s, d) => s + d.lostMinutes, 0)} min de liberté en moins sur ${horizonDays} jour(s).`,
      newlyUnplaced.length > 0
        ? `${newlyUnplaced.length} tâche(s) flexible(s) ne tiendraient plus dans le planning.`
        : "Toutes les tâches flexibles actuellement plaçables le resteraient.",
    ].filter(Boolean),
  };
}
