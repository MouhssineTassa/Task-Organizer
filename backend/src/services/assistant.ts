import { sqlite } from "../db";
import { addDays, isoWeekday, localDateString } from "./dateUtils";
import { getFreeSlots, getOccupiedBlocksForDate, proposeFlexiblePlacements, toMinutes } from "./plannerEngine";
import { getWorkloadSettings, WORKLOAD_LABELS } from "./settings";
import { questsForDate } from "./quests";
import { getXpByCategory, getTotalXp, levelFromXp } from "./xpEngine";
import { getAllHabitsWithStreaks } from "./streakEngine";

/**
 * ASSISTANT LOCAL (MVP6)
 * Volontairement déterministe : aucune IA externe, aucune donnée envoyée sur
 * Internet, aucun chiffre inventé. Il lit la base réelle et répond à partir
 * de règles explicites. Toute écriture (création d'une tâche) passe par un
 * brouillon que l'utilisateur confirme.
 */

const PRIORITY_WEIGHT: Record<string, number> = {
  Critical: 0,
  High: 1,
  Medium: 2,
  Low: 3,
  Optional: 4,
};

const pad = (n: number) => String(n).padStart(2, "0");

export function dayLabel(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
}

function rankedTasks(limit = 5) {
  const today = localDateString(new Date());
  return sqlite
    .prepare(
      `SELECT * FROM tasks
       WHERE status = 'Pending' AND (date IS NULL OR date <= ?)
       ORDER BY date IS NULL, date, CASE priority
         WHEN 'Critical' THEN 0 WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 WHEN 'Low' THEN 3 ELSE 4 END,
         deadline IS NULL, deadline, estimated_minutes
       LIMIT ?`
    )
    .all(today, limit) as any[];
}

export function buildBriefing() {
  const today = localDateString(new Date());
  const nowMinutes = new Date().getHours() * 60 + new Date().getMinutes();
  const blocks = getOccupiedBlocksForDate(today);
  const next = blocks.find((b) => toMinutes(b.startTime) >= nowMinutes) ?? null;
  const nextCourse = blocks.find((b) => b.kind === "University" && toMinutes(b.startTime) >= nowMinutes) ?? null;
  const freeSlots = getFreeSlots(today);
  const freeMinutes = freeSlots.reduce((sum, s) => sum + s.durationMinutes, 0);

  const tasksToday = sqlite
    .prepare(`SELECT * FROM tasks WHERE date = ? AND status = 'Pending'`)
    .all(today) as any[];
  const overdue = sqlite
    .prepare(`SELECT * FROM tasks WHERE status = 'Pending' AND date IS NOT NULL AND date < ?`)
    .all(today) as any[];
  const dueCards = (
    sqlite.prepare(`SELECT COUNT(*) AS c FROM flashcards WHERE due_date <= ?`).get(today) as { c: number }
  ).c;
  const quests = questsForDate(today);
  const nextExam = sqlite
    .prepare(
      `SELECT e.*, s.name AS subject_name FROM exams e LEFT JOIN subjects s ON s.id = e.subject_id
       WHERE e.exam_date IS NOT NULL AND e.exam_date >= ? ORDER BY e.exam_date LIMIT 1`
    )
    .get(today) as any;
  const activeGoals = (sqlite.prepare(`SELECT COUNT(*) AS c FROM goals WHERE status = 'Active'`).get() as { c: number }).c;
  const activeMissions = (
    sqlite.prepare(`SELECT COUNT(*) AS c FROM missions WHERE status = 'Active'`).get() as { c: number }
  ).c;
  const workload = getWorkloadSettings();

  return {
    date: today,
    dayLabel: dayLabel(today),
    workload: { ...workload, label: WORKLOAD_LABELS[workload.mode] },
    next,
    nextCourse,
    freeSlots,
    freeMinutes,
    tasksToday: tasksToday.length,
    overdue: overdue.length,
    dueCards,
    quests: {
      claimable: quests.filter((q) => q.claimable).length,
      daily: quests.filter((q) => q.period === "daily"),
      weekly: quests.filter((q) => q.period === "weekly"),
    },
    nextExam: nextExam
      ? { ...nextExam, daysLeft: Math.round((Date.parse(`${nextExam.exam_date}T00:00:00`) - Date.parse(`${today}T00:00:00`)) / 86400000) }
      : null,
    activeGoals,
    activeMissions,
    topTasks: rankedTasks(5),
  };
}

// ------------------------------------------------------------------ parsing FR
const WEEKDAYS: Record<string, number> = {
  lundi: 1,
  mardi: 2,
  mercredi: 3,
  jeudi: 4,
  vendredi: 5,
  samedi: 6,
  dimanche: 7,
};

export interface TaskDraft {
  title: string;
  date: string | null;
  startTime: string | null;
  estimatedMinutes: number;
  priority: "Critical" | "High" | "Medium" | "Low" | "Optional";
  difficulty: "Easy" | "Medium" | "Hard" | "VeryHard";
  category: string;
  taskType: "Fixed" | "Flexible" | "Urgent";
  description: string | null;
  understood: string[];
}

export function parseTaskDraft(message: string, today = localDateString(new Date())): TaskDraft {
  let text = ` ${message.trim()} `;
  const understood: string[] = [];

  // Date relative / jour / date numérique
  let date: string | null = null;
  if (/\baujourd'?hui\b|\bce soir\b|\bce matin\b/i.test(text)) {
    date = today;
    understood.push("aujourd'hui");
    text = text.replace(/\baujourd'?hui\b|\bce soir\b|\bce matin\b/gi, " ");
  } else if (/\bapr[eè]s[- ]demain\b/i.test(text)) {
    date = addDays(today, 2);
    understood.push("après-demain");
    text = text.replace(/\bapr[eè]s[- ]demain\b/gi, " ");
  } else if (/\bdemain\b/i.test(text)) {
    date = addDays(today, 1);
    understood.push("demain");
    text = text.replace(/\bdemain\b/gi, " ");
  } else {
    const weekdayMatch = text.match(/\b(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/i);
    if (weekdayMatch) {
      const target = WEEKDAYS[weekdayMatch[1].toLowerCase()];
      const current = isoWeekday(today);
      let delta = (target - current + 7) % 7;
      if (delta === 0) delta = 7;
      date = addDays(today, delta);
      understood.push(weekdayMatch[1].toLowerCase());
      text = text.replace(weekdayMatch[0], " ");
    }
  }
  if (!date) {
    const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
    if (iso) {
      date = iso[0];
      understood.push(iso[0]);
      text = text.replace(iso[0], " ");
    } else {
      const fr = text.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
      if (fr) {
        const year = fr[3] ? (fr[3].length === 2 ? 2000 + Number(fr[3]) : Number(fr[3])) : Number(today.slice(0, 4));
        date = `${year}-${pad(Number(fr[2]))}-${pad(Number(fr[1]))}`;
        understood.push(date);
        text = text.replace(fr[0], " ");
      }
    }
  }

  // Heure
  let startTime: string | null = null;
  const timeMatch = text.match(/\b(?:[àa]\s*)?(\d{1,2})\s*(?:h|:)\s*(\d{2})?\b/i);
  if (timeMatch) {
    const h = Math.min(23, Math.max(0, Number(timeMatch[1])));
    const m = Math.min(59, Math.max(0, Number(timeMatch[2] ?? 0)));
    startTime = `${pad(h)}:${pad(m)}`;
    understood.push(startTime);
    text = text.replace(timeMatch[0], " ");
    if (!date) date = today;
  } else if (/\bmidi\b/i.test(text)) {
    startTime = "12:00";
    date = date ?? today;
    understood.push("midi");
    text = text.replace(/\bmidi\b/gi, " ");
  }

  // Durée
  let estimatedMinutes = 30;
  const hourMatch = text.match(/\b(\d{1,2})\s*h\s*(\d{1,2})?\b/i);
  if (hourMatch) {
    estimatedMinutes = Number(hourMatch[1]) * 60 + Number(hourMatch[2] ?? 0);
    understood.push(`${estimatedMinutes} min`);
    text = text.replace(hourMatch[0], " ");
  } else {
    const minMatch = text.match(/\b(\d{1,3})\s*(?:min|minutes?)\b/i);
    if (minMatch) {
      estimatedMinutes = Number(minMatch[1]);
      understood.push(`${estimatedMinutes} min`);
      text = text.replace(minMatch[0], " ");
    }
  }
  estimatedMinutes = Math.min(600, Math.max(5, estimatedMinutes));

  let priority: TaskDraft["priority"] = "Medium";
  let taskType: TaskDraft["taskType"] = "Flexible";
  let difficulty: TaskDraft["difficulty"] = "Medium";
  if (/\burgent\b|\babsolument\b|\bimperatif\b|\bimp[ée]ratif\b/i.test(text)) {
    priority = "Critical";
    taskType = "Urgent";
    difficulty = "Hard";
    understood.push("urgent");
    text = text.replace(/\burgent\b|\babsolument\b|\bimperatif\b|\bimp[ée]ratif\b/gi, " ");
  } else if (/\bimportant\b|\bprioritaire\b/i.test(text)) {
    priority = "High";
    understood.push("prioritaire");
    text = text.replace(/\bimportant\b|\bprioritaire\b/gi, " ");
  }

  let category = "Général";
  const categoryRules: Array<[RegExp, string]> = [
    [/\bsport\b|\bgym\b|\bmuscu\b|\bcourse\b/i, "Sport"],
    [/\b[ée]tude|\br[ée]viser\b|\bcours\b|\bexamen\b/i, "Études"],
    [/\blire\b|\blecture\b|\blivre\b/i, "Lecture"],
    [/\bprojet\b|\bcode\b|\bprogrammer\b/i, "Projet"],
    [/\bmaison\b|\bm[ée]nage\b|\branger\b/i, "Maison"],
    [/\bappel\b|\bmail\b|\bemail\b|\bmessage\b/i, "Administratif"],
  ];
  for (const [re, label] of categoryRules) {
    if (re.test(message)) {
      category = label;
      break;
    }
  }

  // Nettoyage des mots de commande et des espaces multiples.
  let title = text
    .replace(/\b(ajoute|ajouter|cr[ée]e|cr[ée]er|nouvelle t[âa]che|t[âa]che|rappelle[- ]moi|rappelle|de|du|le|la|les|un|une|pour|à|a|devoir|faire|je dois)\b/gi, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,;:–-]+|[\s,;:–-]+$/g, "")
    .trim();
  if (!title) title = message.trim().slice(0, 120) || "Nouvelle tâche";
  title = title.charAt(0).toUpperCase() + title.slice(1);

  return {
    title: title.slice(0, 120),
    date,
    startTime,
    estimatedMinutes,
    priority,
    difficulty,
    category,
    taskType,
    description: null,
    understood,
  };
}

// ------------------------------------------------------------------- réponses
const HELP = [
  "Je suis un assistant local : je lis tes données et j'applique des règles simples, sans IA externe ni envoi sur Internet.",
  "",
  "Tu peux me demander :",
  "• « mon plan d'aujourd'hui »",
  "• « je fais quoi maintenant ? »",
  "• « mon plan de demain »",
  "• « quelles tâches sont prioritaires ? »",
  "• « quand suis-je libre ? »",
  "• « quelles cartes réviser ? »",
  "• « où en sont mes objectifs ? »",
  "• « mes habitudes en danger »",
  "• « où en sont mes compétences ? »",
  "• « mes quêtes »",
  "• « quoi lire / regarder ? »",
  "• « bilan de la semaine »",
  "• « ajoute réviser Python demain à 18h pendant 45 min » (je te proposerai un brouillon à confirmer)",
  "",
  "Je n'écris jamais sans confirmation : le brouillon de tâche est la seule écriture, et elle est explicite.",
].join("\n");

function fmtTask(t: any): string {
  const when = t.date ? `${t.date}${t.start_time ? ` à ${t.start_time}` : ""}` : "sans date";
  return `• ${t.title} (${when}, ${t.estimated_minutes} min, ${t.priority})`;
}

function sequentialTasks(tasks: any[], limit = 5): string {
  return tasks.slice(0, limit).map(fmtTask).join("\n");
}

export function assistantAnswer(message: string) {
  const text = message.trim();
  const lower = text.toLowerCase();
  const briefing = buildBriefing();

  if (!text || /^(aide|help|\?|comment [çc]a marche)/i.test(lower)) {
    return { intent: "help", reply: HELP, data: null, draft: null, suggestions: ["Mon plan d'aujourd'hui", "Quelles tâches sont prioritaires ?", "Quelles cartes réviser ?"] };
  }

  if (/^(ajoute|ajouter|cr[ée]e|cr[ée]er|rappelle|nouvelle t[âa]che|note que je dois)/i.test(lower)) {
    const draft = parseTaskDraft(text);
    const details = [
      `Titre : ${draft.title}`,
      `Date : ${draft.date ?? "non précisée"}`,
      `Heure : ${draft.startTime ?? "sans heure"}`,
      `Durée : ${draft.estimatedMinutes} min`,
      `Priorité : ${draft.priority}`,
      `Catégorie : ${draft.category}`,
    ].join("\n");
    return {
      intent: "task_draft",
      reply: `Voici le brouillon de tâche que j'ai compris. Rien n'est encore enregistré : confirme ou corrige.\n\n${details}`,
      data: { draft },
      draft,
      suggestions: ["Confirmer", "Annuler"],
    };
  }

  if (/\b(et si|what[- ]if|simul|si j'ajoute|si je travaille plus)\b/i.test(lower)) {
    return {
      intent: "what_if",
      reply:
        "La simulation est disponible dans Planning → onglet « Simuler ». Elle compare tes créneaux actuels et simulés (bloc ajouté ou charge supplémentaire) sans rien modifier. Je peux aussi te dire tes créneaux libres si tu me demandes « quand suis-je libre ? ».",
      data: null,
      draft: null,
      suggestions: ["Quand suis-je libre ?", "Mon plan d'aujourd'hui"],
    };
  }

  // ------------------- fonctions locales supplémentaires (MVP7) ----------
  // Aucune de ces réponses n'écrit en base : ce sont des lectures + règles.

  if (/\b(maintenant|tout de suite|par quoi commencer|je fais quoi|quoi faire)\b/i.test(lower)) {
    const now = new Date();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const slot = briefing.freeSlots.find(
      (s) => toMinutes(s.start) <= nowMinutes && nowMinutes < toMinutes(s.end)
    );
    const available = slot ? toMinutes(slot.end) - nowMinutes : 0;
    const pending = rankedTasks(8);
    const task = slot
      ? pending.find((t) => (t.estimated_minutes ?? 30) <= available) ?? pending[0]
      : pending[0];
    const lines = [
      `Il est ${pad(now.getHours())}:${pad(now.getMinutes())}.`,
      slot
        ? `Tu es dans un créneau libre jusqu'à ${slot.end} (${available} min).`
        : "Aucun créneau libre en cours n'est identifié : vérifie ton planning.",
    ];
    if (task) {
      const fits = slot && (task.estimated_minutes ?? 30) <= available;
      lines.push(
        `Suggestion : « ${task.title} » (${task.estimated_minutes} min, priorité ${task.priority})${
          fits ? " — il tient dans le créneau." : " — prévois peut-être de le découper."
        }`
      );
    } else {
      lines.push("Aucune tâche en attente : capture une idée dans l'Inbox ou repose-toi.");
    }
    return {
      intent: "focus_now",
      reply: lines.join("\n"),
      data: { slot: slot ?? null, task: task ?? null, availableMinutes: available },
      draft: null,
      suggestions: ["Mon plan d'aujourd'hui", "Quand suis-je libre ?"],
    };
  }

  if (/\bdemain\b/i.test(lower)) {
    const tomorrow = addDays(briefing.date, 1);
    const blocks = getOccupiedBlocksForDate(tomorrow);
    const tasks = sqlite
      .prepare(
        `SELECT * FROM tasks WHERE date = ? AND status = 'Pending'
         ORDER BY start_time IS NULL, start_time, estimated_minutes DESC`
      )
      .all(tomorrow) as any[];
    const lines = [`Demain (${dayLabel(tomorrow)}) :`];
    lines.push(
      blocks.length
        ? `• ${blocks.length} bloc(s) déjà occupé(s) : ${blocks
            .slice(0, 6)
            .map((b) => `${b.startTime} ${b.label}`)
            .join(" · ")}`
        : "• Aucun bloc occupé enregistré (cours, événement, routine)."
    );
    lines.push(
      tasks.length
        ? `• ${tasks.length} tâche(s) prévue(s) :\n${tasks
            .slice(0, 6)
            .map((t) => `  – ${t.title}${t.start_time ? ` à ${t.start_time}` : ""} (${t.estimated_minutes} min)`)
            .join("\n")}`
        : "• Aucune tâche datée demain."
    );
    return {
      intent: "tomorrow_plan",
      reply: lines.join("\n"),
      data: { date: tomorrow, blocks, tasks },
      draft: null,
      suggestions: ["Je fais quoi maintenant ?", "Quand suis-je libre ?"],
    };
  }

  if (/\b(habitudes?|s[ée]ries?|streaks?)\b/i.test(lower)) {
    const habits = getAllHabitsWithStreaks().filter((h: any) => h.active);
    if (!habits.length) {
      return {
        intent: "habits",
        reply: "Aucune habitude active enregistrée. Tu peux en créer dans Habitudes.",
        data: { habits: [] },
        draft: null,
        suggestions: ["Mon plan d'aujourd'hui"],
      };
    }
    const logs = sqlite
      .prepare(`SELECT habit_id, status FROM habit_logs WHERE date = ?`)
      .all(briefing.date) as Array<{ habit_id: number; status: string }>;
    const completed = new Set(logs.filter((l) => l.status === "Completed").map((l) => l.habit_id));
    const pending = habits.filter((h: any) => !completed.has(h.id));
    const atRisk = pending.filter((h: any) => (h.streak?.current ?? 0) > 0);
    const lines = [
      `${habits.length} habitude(s) active(s), ${completed.size} terminée(s) aujourd'hui.`,
      atRisk.length
        ? `Séries en jeu aujourd'hui :\n${atRisk
            .map((h: any) => `• ${h.title} — ${h.streak.current} jour(s) d'affilée`)
            .join("\n")}`
        : "Aucune série active n'est en jeu aujourd'hui.",
    ];
    if (pending.length) lines.push(`À faire : ${pending.map((h: any) => h.title).join(", ")}.`);
    return {
      intent: "habits",
      reply: lines.join("\n"),
      data: { habits, pending, atRisk },
      draft: null,
      suggestions: ["Mon plan d'aujourd'hui", "Bilan de la semaine"],
    };
  }

  if (/\b(comp[ée]tences?|skills?|pratiques?)\b/i.test(lower)) {
    const skills = sqlite.prepare(`SELECT * FROM skills WHERE status = 'Active' ORDER BY name`).all() as any[];
    if (!skills.length) {
      return {
        intent: "skills",
        reply: "Aucune compétence active. Crée-en une dans Compétences pour suivre tes séances de pratique.",
        data: { skills: [] },
        draft: null,
        suggestions: ["Mon plan d'aujourd'hui"],
      };
    }
    const weekStart = addDays(briefing.date, -6);
    const week = sqlite
      .prepare(
        `SELECT skill_id, SUM(minutes) AS minutes, COUNT(*) AS sessions
         FROM skill_logs WHERE date BETWEEN ? AND ? GROUP BY skill_id`
      )
      .all(weekStart, briefing.date) as Array<{ skill_id: number; minutes: number; sessions: number }>;
    const weekBySkill = new Map(week.map((w) => [w.skill_id, w]));
    const lines = skills.map((s) => {
      const w = weekBySkill.get(s.id);
      const minutes = w?.minutes ?? 0;
      const target = s.target_minutes ? ` / objectif ${s.target_minutes} min` : "";
      return `• ${s.name} — ${minutes} min cette semaine (${w?.sessions ?? 0} séance(s))${target}`;
    });
    return {
      intent: "skills",
      reply: `Compétences actives (7 derniers jours) :\n${lines.join("\n")}`,
      data: { skills, week },
      draft: null,
      suggestions: ["Bilan de la semaine", "Mon plan d'aujourd'hui"],
    };
  }

  if (/\b(qu[êe]tes?|quests?)\b/i.test(lower)) {
    const quests = questsForDate(briefing.date);
    const daily = quests.filter((q) => q.period === "daily");
    const weekly = quests.filter((q) => q.period === "weekly");
    const fmt = (q: any) =>
      `• ${q.claimable ? "✅" : q.completed ? "🎁" : "⏳"} ${q.title} — ${q.progress}/${q.target} (${q.targetLabel})`;
    return {
      intent: "quests",
      reply: [
        `Quêtes du jour :\n${daily.map(fmt).join("\n") || "Aucune."}`,
        `Quêtes de la semaine :\n${weekly.map(fmt).join("\n") || "Aucune."}`,
        quests.some((q) => q.claimable)
          ? "Des quêtes sont terminées : réclame-les dans Quêtes pour gagner l'XP."
          : "Continue : les quêtes se réclament une fois terminées.",
      ].join("\n\n"),
      data: { quests },
      draft: null,
      suggestions: ["Bilan de la semaine", "Où en sont mes compétences ?"],
    };
  }

  if (/([ée]tudes?|[ée]tudier|\bcours\b|\bchapitres?\b|programme de r[ée]vision)/i.test(lower)) {
    const docs = sqlite
      .prepare(
        `SELECT d.*, s.name AS subject_name,
           (SELECT COUNT(*) FROM tasks t WHERE t.study_document_id = d.id) AS total,
           (SELECT COUNT(*) FROM tasks t WHERE t.study_document_id = d.id AND t.status = 'Completed') AS done
         FROM study_documents d LEFT JOIN subjects s ON s.id = d.subject_id
         ORDER BY d.created_at DESC LIMIT 5`
      )
      .all() as any[];
    const parts: string[] = [];
    if (briefing.nextExam) {
      const e = briefing.nextExam;
      parts.push(
        `Prochain examen : ${e.title}${e.subject_name ? ` (${e.subject_name})` : ""} le ${e.exam_date}, dans ${e.daysLeft} jour(s).`
      );
    }
    if (docs.length) {
      parts.push(
        `Documents d'étude :\n${docs
          .map((d) => {
            const total = Number(d.total ?? 0);
            const done = Number(d.done ?? 0);
            return `• ${d.title}${d.subject_name ? ` (${d.subject_name})` : ""} — ${done}/${total} tâche(s) terminée(s)`;
          })
          .join("\n")}`
      );
    } else {
      parts.push("Aucun document d'étude importé pour le moment.");
    }
    return {
      intent: "study",
      reply: parts.join("\n\n"),
      data: { exam: briefing.nextExam, documents: docs },
      draft: null,
      suggestions: ["Quelles cartes réviser ?", "Bilan de la semaine"],
    };
  }

  if (/\b(films?|s[ée]ries?|animes?|regarder|livres?|lectures?|lire)\b/i.test(lower)) {
    const books = sqlite
      .prepare(
        `SELECT b.title, b.author, ub.status, ub.current_page, b.pages
         FROM user_books ub JOIN books b ON b.id = ub.book_id
         WHERE ub.status IN ('ToRead', 'Reading')
         ORDER BY CASE ub.status WHEN 'Reading' THEN 0 ELSE 1 END, b.title LIMIT 5`
      )
      .all() as any[];
    const media = sqlite
      .prepare(
        `SELECT m.title, m.type, um.status, um.current_season, um.current_episode
         FROM user_media um JOIN media_items m ON m.id = um.media_item_id
         WHERE um.status IN ('Watchlist', 'Watching')
         ORDER BY CASE um.status WHEN 'Watching' THEN 0 ELSE 1 END, m.title LIMIT 5`
      )
      .all() as any[];
    const parts: string[] = [];
    if (books.length) {
      parts.push(
        `Lectures :\n${books
          .map(
            (b) =>
              `• ${b.title}${b.author ? ` — ${b.author}` : ""} (${b.status === "Reading" ? "en cours" : "à lire"}${
                b.pages ? `, ${b.current_page ?? 0}/${b.pages} p.` : ""
              })`
          )
          .join("\n")}`
      );
    }
    if (media.length) {
      parts.push(
        `À regarder :\n${media
          .map(
            (m) =>
              `• ${m.title} (${m.type}, ${m.status === "Watching" ? "en cours" : "watchlist"}${
                m.current_season ? `, S${m.current_season}${m.current_episode ? `E${m.current_episode}` : ""}` : ""
              })`
          )
          .join("\n")}`
      );
    }
    return {
      intent: "media",
      reply: parts.length
        ? `${parts.join("\n\n")}\n\nCes suggestions viennent uniquement de ta bibliothèque locale.`
        : "Ta bibliothèque est vide : ajoute un livre ou un média, ou cherche dans le catalogue externe depuis Bibliothèque / Média.",
      data: { books, media },
      draft: null,
      suggestions: ["Bilan de la semaine", "Mon plan d'aujourd'hui"],
    };
  }

  if (/\b(inbox|capture)\b/i.test(lower)) {
    const count = (
      sqlite.prepare(`SELECT COUNT(*) AS c FROM inbox_items WHERE processed = 0`).get() as { c: number }
    ).c;
    return {
      intent: "inbox",
      reply:
        count > 0
          ? `${count} élément(s) non trié(s) dans l'Inbox. Ouvre l'Inbox pour les convertir en tâche, note ou événement — la conversion reste toujours explicite.`
          : "Ton Inbox est vide. Tu peux y capturer une idée sans la classer tout de suite.",
      data: { count },
      draft: null,
      suggestions: ["Mon plan d'aujourd'hui"],
    };
  }

  if (/\b(r[ée]vis|flashcard|carte|quiz|m[ée]moire)\b/i.test(lower)) {
    const due = sqlite
      .prepare(`SELECT * FROM flashcards WHERE due_date <= ? ORDER BY due_date, id LIMIT 10`)
      .all(briefing.date) as any[];
    if (due.length === 0) {
      return {
        intent: "flashcards",
        reply: `Aucune carte à réviser aujourd'hui. ${briefing.dueCards === 0 ? "Tu es à jour." : ""}\nTu peux en ajouter dans l'onglet Révisions.`,
        data: { due: [] },
        draft: null,
        suggestions: ["Mon plan d'aujourd'hui"],
      };
    }
    return {
      intent: "flashcards",
      reply: `${due.length} carte(s) à réviser aujourd'hui :\n${due
        .map((c) => `• [${c.deck}] ${c.question}`)
        .join("\n")}\n\nOuvre Révisions pour lancer la session.`,
      data: { due, total: briefing.dueCards },
      draft: null,
      suggestions: ["Ouvrir Révisions", "Mon plan d'aujourd'hui"],
    };
  }

  if (/\b(libre|cr[ée]neau|dispo|planifier|placer)\b/i.test(lower)) {
    const slots = briefing.freeSlots;
    const proposals = proposeFlexiblePlacements(7);
    const slotText = slots.length
      ? slots.map((s) => `• ${s.start}–${s.end} (${s.durationMinutes} min)`).join("\n")
      : "Aucun créneau libre aujourd'hui.";
    const propText = proposals.proposals.length
      ? `\n\nPlacements proposés (à valider dans Planning) :\n${proposals.proposals
          .slice(0, 5)
          .map((p) => `• ${p.title} → ${p.proposedDate} à ${p.proposedStart}`)
          .join("\n")}`
      : "";
    return {
      intent: "free_slots",
      reply: `Aujourd'hui (${briefing.dayLabel}), ${Math.floor(briefing.freeMinutes / 60)} h ${briefing.freeMinutes % 60} min libres :\n${slotText}${propText}`,
      data: { freeSlots: slots, proposals },
      draft: null,
      suggestions: ["Quelles tâches sont prioritaires ?", "Mon plan d'aujourd'hui"],
    };
  }

  if (/\b(examen|contr[ôo]le|rattrapage|partiel)\b/i.test(lower)) {
    if (!briefing.nextExam) {
      return { intent: "exams", reply: "Aucun examen daté à venir n'est enregistré dans Études.", data: null, draft: null, suggestions: ["Mon plan d'aujourd'hui"] };
    }
    const e = briefing.nextExam;
    return {
      intent: "exams",
      reply: `Prochain examen : ${e.title}${e.subject_name ? ` (${e.subject_name})` : ""} le ${e.exam_date}, dans ${e.daysLeft} jour(s).\nPense à vérifier tes tâches de révision dans Études et tes cartes dans Révisions.`,
      data: { exam: e },
      draft: null,
      suggestions: ["Quelles tâches sont prioritaires ?", "Quelles cartes réviser ?"],
    };
  }

  if (/\b(objectif|mission)\b/i.test(lower)) {
    const goals = sqlite
      .prepare(
        `SELECT g.*, COUNT(t.id) AS total, SUM(CASE WHEN t.status = 'Completed' THEN 1 ELSE 0 END) AS done
         FROM goals g LEFT JOIN tasks t ON t.goal_id = g.id WHERE g.status = 'Active'
         GROUP BY g.id ORDER BY g.target_date IS NULL, g.target_date LIMIT 8`
      )
      .all() as any[];
    const missions = sqlite
      .prepare(
        `SELECT m.*, COUNT(t.id) AS total, SUM(CASE WHEN t.status = 'Completed' THEN 1 ELSE 0 END) AS done
         FROM missions m LEFT JOIN tasks t ON t.mission_id = m.id WHERE m.status = 'Active'
         GROUP BY m.id LIMIT 8`
      )
      .all() as any[];
    const lines: string[] = [];
    if (goals.length) lines.push(`Objectifs actifs (${goals.length}) :\n${goals.map((g) => `• ${g.title} — ${g.done ?? 0}/${g.total ?? 0} tâche(s)`).join("\n")}`);
    if (missions.length) lines.push(`Missions actives (${missions.length}) :\n${missions.map((m) => `• ${m.title} — ${m.done ?? 0}/${m.total ?? 0} tâche(s), ${m.reward_xp} XP`).join("\n")}`);
    return {
      intent: "goals",
      reply: lines.length ? lines.join("\n\n") : "Aucun objectif ou mission active pour le moment.",
      data: { goals, missions },
      draft: null,
      suggestions: ["Mon plan d'aujourd'hui"],
    };
  }

  if (/\b(xp|niveau|progression|troph[ée]e|division)\b/i.test(lower)) {
    const totalXp = getTotalXp();
    const level = levelFromXp(totalXp);
    const categories = getXpByCategory().slice(0, 5);
    return {
      intent: "progression",
      reply: `Niveau ${level.level} · ${totalXp} XP au total (${level.xpIntoLevel}/${level.xpForNextLevel} XP avant le niveau suivant).\n${categories
        .map((c) => `• ${c.category} : ${c.totalXp} XP (niveau ${c.level})`)
        .join("\n")}`,
      data: { totalXp, ...level, categories },
      draft: null,
      suggestions: ["Bilan de la semaine", "Mon plan d'aujourd'hui"],
    };
  }

  if (/\b(semaine|bilan|revue|r[ée]sum[ée])\b/i.test(lower)) {
    const from = addDays(briefing.date, -(isoWeekday(briefing.date) - 1));
    const to = addDays(from, 6);
    const tasksDone = (
      sqlite
        .prepare(
          `SELECT COUNT(*) AS c FROM tasks WHERE status = 'Completed' AND substr(completed_at, 1, 10) BETWEEN ? AND ?`
        )
        .get(from, to) as { c: number }
    ).c;
    const occDone = (
      sqlite
        .prepare(
          `SELECT COUNT(*) AS c FROM task_occurrences WHERE status = 'Completed' AND substr(completed_at, 1, 10) BETWEEN ? AND ?`
        )
        .get(from, to) as { c: number }
    ).c;
    const reviews = (
      sqlite
        .prepare(`SELECT COUNT(*) AS c FROM flashcard_reviews WHERE substr(reviewed_at, 1, 10) BETWEEN ? AND ?`)
        .get(from, to) as { c: number }
    ).c;
    const xp = (
      sqlite
        .prepare(`SELECT COALESCE(SUM(amount), 0) AS xp FROM xp_events WHERE substr(created_at, 1, 10) BETWEEN ? AND ?`)
        .get(from, to) as { xp: number }
    ).xp;
    const quests = questsForDate(briefing.date).filter((q) => q.period === "weekly");
    return {
      intent: "weekly_review",
      reply: `Bilan ${from} → ${to}\n• ${tasksDone + occDone} tâche(s) ou routine(s) terminée(s)\n• ${reviews} carte(s) révisée(s)\n• ${xp} XP gagné(s)\n• Quêtes hebdo : ${quests
        .map((q) => `${q.title} ${q.targetLabel}`)
        .join(" · ")}`,
      data: { from, to, tasksDone, occDone, reviews, xp, quests },
      draft: null,
      suggestions: ["Quelles tâches sont prioritaires ?", "Mon plan d'aujourd'hui"],
    };
  }

  if (/\b(t[âa]che|priorit|faire|urgent|retard)\b/i.test(lower)) {
    const tasks = rankedTasks(6);
    const overdue = sqlite
      .prepare(`SELECT COUNT(*) AS c FROM tasks WHERE status = 'Pending' AND date IS NOT NULL AND date < ?`)
      .get(briefing.date) as { c: number };
    return {
      intent: "tasks",
      reply: tasks.length
        ? `Tâches à traiter en priorité${overdue.c ? ` (dont ${overdue.c} en retard)` : ""} :\n${sequentialTasks(tasks)}`
        : "Aucune tâche en attente. Profite de ce temps libre ou capture une idée dans l'Inbox.",
      data: { tasks, overdue: overdue.c },
      draft: null,
      suggestions: ["Quand suis-je libre ?", "Mon plan d'aujourd'hui"],
    };
  }

  // Par défaut : plan du jour (couvre « mon plan », « aujourd'hui », etc.)
  const parts = [`Bonjour. Nous sommes ${briefing.dayLabel} · ${briefing.workload.label}.`];
  if (briefing.next) parts.push(`Prochain bloc : ${briefing.next.label} de ${briefing.next.startTime} à ${briefing.next.endTime}.`);
  if (briefing.nextCourse && (!briefing.next || briefing.nextCourse.id !== briefing.next.id)) {
    parts.push(`Prochain cours : ${briefing.nextCourse.label} à ${briefing.nextCourse.startTime}.`);
  }
  parts.push(
    `${briefing.tasksToday} tâche(s) prévue(s) aujourd'hui${briefing.overdue ? `, ${briefing.overdue} en retard` : ""}. ${briefing.dueCards} carte(s) à réviser.`
  );
  if (briefing.topTasks.length) parts.push(`Priorités :\n${sequentialTasks(briefing.topTasks, 3)}`);
  if (briefing.freeMinutes > 0) {
    parts.push(`${Math.floor(briefing.freeMinutes / 60)} h ${briefing.freeMinutes % 60} min libres aujourd'hui (${briefing.freeSlots.map((s) => `${s.start}–${s.end}`).join(", ")}).`);
  }
  if (briefing.quests.claimable > 0) parts.push(`${briefing.quests.claimable} quête(s) terminée(s) à réclamer dans Quêtes.`);
  if (briefing.nextExam) parts.push(`Prochain examen : ${briefing.nextExam.title} dans ${briefing.nextExam.daysLeft} jour(s).`);

  return {
    intent: "day_plan",
    reply: parts.join("\n\n"),
    data: briefing,
    draft: null,
    suggestions: ["Quelles tâches sont prioritaires ?", "Quand suis-je libre ?", "Quelles cartes réviser ?", "Bilan de la semaine"],
  };
}

export const ASSISTANT_SUGGESTIONS = [
  "Mon plan d'aujourd'hui",
  "Je fais quoi maintenant ?",
  "Mon plan de demain",
  "Quelles tâches sont prioritaires ?",
  "Quand suis-je libre ?",
  "Quelles cartes réviser ?",
  "Mes habitudes en danger",
  "Où en sont mes compétences ?",
  "Mes quêtes",
  "Quoi lire ou regarder ?",
  "Bilan de la semaine",
  "Ajoute réviser Python demain à 18h pendant 45 min",
];

export interface AssistantCapability {
  id: string;
  label: string;
  example: string;
  description: string;
  writes: boolean;
}

/**
 * Fonctionnalités locales de l'assistant. `writes: true` uniquement pour la
 * création de tâche, qui exige une confirmation explicite dans l'interface.
 */
export const ASSISTANT_CAPABILITIES: AssistantCapability[] = [
  {
    id: "day_plan",
    label: "Plan du jour",
    example: "Mon plan d'aujourd'hui",
    description: "Prochain bloc, cours, tâches, cartes à réviser, quêtes et examen à venir.",
    writes: false,
  },
  {
    id: "focus_now",
    label: "Quoi faire maintenant",
    example: "Je fais quoi maintenant ?",
    description: "Croise l'heure actuelle, le créneau libre en cours et la priorité des tâches.",
    writes: false,
  },
  {
    id: "tomorrow_plan",
    label: "Plan de demain",
    example: "Mon plan de demain",
    description: "Blocs occupés et tâches déjà datées pour le lendemain.",
    writes: false,
  },
  {
    id: "tasks",
    label: "Priorités",
    example: "Quelles tâches sont prioritaires ?",
    description: "Tâches en attente classées par date, priorité et échéance, avec les retards.",
    writes: false,
  },
  {
    id: "free_slots",
    label: "Créneaux libres",
    example: "Quand suis-je libre ?",
    description: "Créneaux libres du jour et placements proposés pour les tâches flexibles.",
    writes: false,
  },
  {
    id: "flashcards",
    label: "Révisions",
    example: "Quelles cartes réviser ?",
    description: "Cartes dont la date de révision est atteinte, par paquet.",
    writes: false,
  },
  {
    id: "habits",
    label: "Habitudes et séries",
    example: "Mes habitudes en danger",
    description: "Habitudes actives, séries en jeu aujourd'hui et habitudes restantes.",
    writes: false,
  },
  {
    id: "skills",
    label: "Compétences",
    example: "Où en sont mes compétences ?",
    description: "Minutes et séances de pratique des 7 derniers jours, par compétence.",
    writes: false,
  },
  {
    id: "quests",
    label: "Quêtes",
    example: "Mes quêtes",
    description: "Progression des quêtes quotidiennes et hebdomadaires, éléments à réclamer.",
    writes: false,
  },
  {
    id: "study",
    label: "Études",
    example: "Où en sont mes études ?",
    description: "Prochain examen et avancement des tâches liées aux documents importés.",
    writes: false,
  },
  {
    id: "goals",
    label: "Objectifs et missions",
    example: "Où en sont mes objectifs ?",
    description: "Avancement des objectifs et missions actifs, XP des missions.",
    writes: false,
  },
  {
    id: "progression",
    label: "XP et niveau",
    example: "Où en est ma progression ?",
    description: "Niveau, XP total et répartition par catégorie.",
    writes: false,
  },
  {
    id: "weekly_review",
    label: "Bilan de la semaine",
    example: "Bilan de la semaine",
    description: "Tâches et routines terminées, révisions, XP et quêtes hebdomadaires.",
    writes: false,
  },
  {
    id: "media",
    label: "Lectures et médias",
    example: "Quoi lire ou regarder ?",
    description: "Suggestions issues uniquement de ta bibliothèque locale (statuts et progression).",
    writes: false,
  },
  {
    id: "inbox",
    label: "Inbox",
    example: "Qu'est-ce qui reste dans l'inbox ?",
    description: "Nombre d'éléments non triés, sans conversion automatique.",
    writes: false,
  },
  {
    id: "task_draft",
    label: "Brouillon de tâche",
    example: "Ajoute réviser Python demain à 18h pendant 45 min",
    description: "Analyse une phrase en français et prépare un brouillon. Rien n'est enregistré avant confirmation.",
    writes: true,
  },
];
