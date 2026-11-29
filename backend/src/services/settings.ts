import { sqlite } from "../db";

/**
 * RÉGLAGES & MODE DE CHARGE (MVP6)
 * Le mode « semaine chargée » réduit le temps de concentration proposé chaque
 * jour ; le mode « vacances » ouvre une journée plus courte mais sans cours.
 * Ces réglages ne déplacent jamais un cours ni une tâche : le planificateur
 * s'en sert uniquement pour calculer les créneaux libres et les propositions.
 */

export type WorkloadMode = "normal" | "busy" | "holiday";

export interface WorkloadSettings {
  mode: WorkloadMode;
  dayStart: string;
  dayEnd: string;
  dailyFocusLimitMinutes: number;
}

const PRESETS: Record<WorkloadMode, WorkloadSettings> = {
  normal: { mode: "normal", dayStart: "07:00", dayEnd: "23:00", dailyFocusLimitMinutes: 240 },
  busy: { mode: "busy", dayStart: "07:00", dayEnd: "23:00", dailyFocusLimitMinutes: 120 },
  holiday: { mode: "holiday", dayStart: "09:00", dayEnd: "22:00", dailyFocusLimitMinutes: 90 },
};

export const WORKLOAD_LABELS: Record<WorkloadMode, string> = {
  normal: "Semaine normale",
  busy: "Semaine chargée",
  holiday: "Vacances / pause",
};

const SETTING_KEYS = {
  mode: "workload_mode",
  dayStart: "workload_day_start",
  dayEnd: "workload_day_end",
  dailyFocusLimitMinutes: "workload_daily_focus_minutes",
} as const;

export function getSetting(key: string, fallback: string): string {
  const row = sqlite.prepare(`SELECT value FROM app_settings WHERE key = ?`).get(key) as { value: string } | undefined;
  return row?.value ?? fallback;
}

function setSetting(key: string, value: string): void {  sqlite
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(key, value, new Date().toISOString());
}

export function isWorkloadMode(value: unknown): value is WorkloadMode {
  return value === "normal" || value === "busy" || value === "holiday";
}

export function getWorkloadSettings(): WorkloadSettings {
  const rawMode = getSetting(SETTING_KEYS.mode, "normal");
  const mode: WorkloadMode = isWorkloadMode(rawMode) ? rawMode : "normal";
  const preset = PRESETS[mode];
  const focus = Number(getSetting(SETTING_KEYS.dailyFocusLimitMinutes, String(preset.dailyFocusLimitMinutes)));
  return {
    mode,
    dayStart: getSetting(SETTING_KEYS.dayStart, preset.dayStart),
    dayEnd: getSetting(SETTING_KEYS.dayEnd, preset.dayEnd),
    dailyFocusLimitMinutes: Number.isFinite(focus) ? focus : preset.dailyFocusLimitMinutes,
  };
}

/**
 * Met à jour le mode. Si `applyPreset` est vrai (changement de mode sans
 * valeurs explicites), la fenêtre et la limite du préréglage sont appliquées.
 */
export function updateWorkloadSettings(input: {
  mode?: WorkloadMode;
  dayStart?: string;
  dayEnd?: string;
  dailyFocusLimitMinutes?: number;
  applyPreset?: boolean;
}): WorkloadSettings {
  const current = getWorkloadSettings();
  const nextMode = input.mode ?? current.mode;
  const preset = PRESETS[nextMode];
  const changedMode = nextMode !== current.mode;
  const usePreset = input.applyPreset === true || (changedMode && input.applyPreset !== false);

  const next: WorkloadSettings = {
    mode: nextMode,
    dayStart: input.dayStart ?? (usePreset ? preset.dayStart : current.dayStart),
    dayEnd: input.dayEnd ?? (usePreset ? preset.dayEnd : current.dayEnd),
    dailyFocusLimitMinutes:
      input.dailyFocusLimitMinutes ?? (usePreset ? preset.dailyFocusLimitMinutes : current.dailyFocusLimitMinutes),
  };

  setSetting(SETTING_KEYS.mode, next.mode);
  setSetting(SETTING_KEYS.dayStart, next.dayStart);
  setSetting(SETTING_KEYS.dayEnd, next.dayEnd);
  setSetting(SETTING_KEYS.dailyFocusLimitMinutes, String(next.dailyFocusLimitMinutes));
  return next;
}

export function describeWorkload(settings = getWorkloadSettings()) {
  return {
    ...settings,
    label: WORKLOAD_LABELS[settings.mode],
    presets: PRESETS,
  };
}

// ------------------------------------------------- catalogues externes (MVP7)

/**
 * La clé TMDB est facultative et stockée localement. La variable
 * d'environnement `TMDB_API_KEY` est prioritaire (utile pour ne pas la mettre
 * en base). Elle n'est jamais renvoyée en clair par l'API.
 */
export function getTmdbApiKey(): string {
  const fromEnv = (process.env.TMDB_API_KEY ?? "").trim();
  if (fromEnv) return fromEnv;
  return getSetting("tmdb_api_key", "").trim();
}

export function getCatalogConfig() {
  const key = getTmdbApiKey();
  return {
    tmdbConfigured: key.length > 0,
    tmdbKeyHint: key.length >= 4 ? `••••${key.slice(-4)}` : key.length > 0 ? "••••" : null,
    tmdbFromEnv: Boolean((process.env.TMDB_API_KEY ?? "").trim()),
  };
}

export function setTmdbApiKey(value: string | null): void {
  setSetting("tmdb_api_key", (value ?? "").trim());
}
