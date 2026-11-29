import { Router } from "express";
import { z } from "zod";
import {
  describeWorkload,
  getCatalogConfig,
  getWorkloadSettings,
  isWorkloadMode,
  setTmdbApiKey,
  updateWorkloadSettings,
} from "../services/settings";
import { describeProviders } from "../services/externalCatalog";
import { getFreeSlots } from "../services/plannerEngine";
import { localDateString } from "../services/dateUtils";

const router = Router();
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

router.get("/", (_req, res) => {
  res.json({ workload: describeWorkload(), catalog: getCatalogConfig() });
});

// ---------- Catalogues externes (MVP7) ----------
router.get("/catalog", (_req, res) => {
  res.json({ ...getCatalogConfig(), providers: describeProviders() });
});

router.put("/catalog", (req, res) => {
  const parsed = z
    .object({ tmdbApiKey: z.string().max(200).nullable().optional() })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Réglage invalide." });
  if (parsed.data.tmdbApiKey !== undefined) setTmdbApiKey(parsed.data.tmdbApiKey);
  res.json({ ...getCatalogConfig(), providers: describeProviders() });
});

router.get("/workload", (_req, res) => {
  const workload = describeWorkload();
  const today = localDateString(new Date());
  const slots = getFreeSlots(today);
  res.json({
    ...workload,
    today: {
      date: today,
      freeSlots: slots,
      freeMinutes: slots.reduce((sum, s) => sum + s.durationMinutes, 0),
    },
  });
});

router.put("/workload", (req, res) => {
  const parsed = z
    .object({
      mode: z.enum(["normal", "busy", "holiday"]).optional(),
      dayStart: z.string().regex(TIME_RE).optional(),
      dayEnd: z.string().regex(TIME_RE).optional(),
      dailyFocusLimitMinutes: z.number().int().min(0).max(720).optional(),
      applyPreset: z.boolean().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Réglages invalides.", details: parsed.error.flatten() });
  if (parsed.data.mode !== undefined && !isWorkloadMode(parsed.data.mode)) return res.status(400).json({ error: "Mode inconnu." });

  const current = getWorkloadSettings();
  const nextStart = parsed.data.dayStart ?? current.dayStart;
  const nextEnd = parsed.data.dayEnd ?? current.dayEnd;
  if (toMinutes(nextEnd) <= toMinutes(nextStart)) {
    return res.status(400).json({ error: "La fin de journée doit être après le début." });
  }

  const workload = updateWorkloadSettings(parsed.data);
  res.json(describeWorkload(workload));
});

export default router;
