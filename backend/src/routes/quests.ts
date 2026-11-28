import { Router } from "express";
import { sqlite } from "../db";
import { awardXp } from "../services/xpEngine";
import { evaluateAchievements } from "../services/achievementsEngine";
import { claimQuest, questsForDate } from "../services/quests";

const router = Router();

router.get("/", (_req, res) => {
  const quests = questsForDate();
  const daily = quests.filter((q) => q.period === "daily");
  const weekly = quests.filter((q) => q.period === "weekly");
  res.json({
    daily,
    weekly,
    claimable: quests.filter((q) => q.claimable).length,
    claimed: quests.filter((q) => q.claimed).length,
    totalXpAvailable: quests.filter((q) => q.claimable).reduce((sum, q) => sum + q.xp, 0),
  });
});

router.post("/:code/claim", (req, res) => {
  const result = claimQuest(req.params.code);
  if ("error" in result) return res.status(result.status ?? 400).json({ error: result.error });

  awardXp("Quest", null, "Quêtes", result.xpAwarded, `Quête accomplie : ${result.quest.title}`);
  const newlyUnlocked = evaluateAchievements();
  const xp = sqlite.prepare(`SELECT COALESCE(SUM(amount), 0) AS total FROM xp_events`).get() as { total: number };
  res.json({
    claimed: true,
    code: result.quest.code,
    xpAwarded: result.xpAwarded,
    totalXp: xp.total,
    periodKey: result.periodKey,
    newlyUnlocked,
  });
});

export default router;
