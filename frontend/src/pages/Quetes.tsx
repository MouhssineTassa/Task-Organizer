import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { claimQuest, getQuests } from "../api/client";
import type { Quest, QuestBoard } from "../api/client";
import { Card, PageHeader, Badge, Button } from "../components/ui";
import { Flag, Sparkles, Trophy } from "lucide-react";

function QuestCard({ quest, onClaim, busy }: { quest: Quest; onClaim: (q: Quest) => void; busy: boolean }) {
  return (
    <div className={`border rounded-xl p-4 ${quest.claimed ? "border-emerald-200 bg-emerald-50/50" : quest.claimable ? "border-amber-200 bg-amber-50/40" : "border-slate-200 bg-white"}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-medium text-slate-800 flex items-center gap-1.5">
            <span>{quest.icon}</span> {quest.title}
          </p>
          <p className="text-xs text-slate-500 mt-0.5">{quest.description}</p>
        </div>
        <Badge color={quest.claimed ? "green" : quest.claimable ? "amber" : "slate"}>
          {quest.claimed ? "réclamée" : `${quest.xp} XP`}
        </Badge>
      </div>

      <div className="mt-3">
        <div className="flex justify-between text-[11px] text-slate-400 mb-1">
          <span>{quest.detail}</span>
          <span>{quest.percent} %</span>
        </div>
        <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
          <div className={`h-full ${quest.claimed ? "bg-emerald-400" : quest.claimable ? "bg-amber-400" : "bg-brand-400"}`} style={{ width: `${quest.percent}%` }} />
        </div>
      </div>

      <div className="flex items-center justify-between mt-3 gap-2">
        <span className="text-[11px] text-slate-400">
          {quest.period === "daily" ? "Aujourd'hui" : `Semaine du ${quest.periodFrom}`} · {Math.min(quest.value, quest.target)}/{quest.target}
        </span>
        {quest.claimed ? (
          <span className="text-xs text-emerald-700">+{quest.xpAwarded} XP reçus</span>
        ) : (
          <Button variant={quest.claimable ? "primary" : "secondary"} disabled={!quest.claimable || busy} onClick={() => onClaim(quest)}>
            Réclamer
          </Button>
        )}
      </div>
    </div>
  );
}

export default function Quetes() {
  const [board, setBoard] = useState<QuestBoard | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => setBoard(await getQuests()), []);

  useEffect(() => {
    load();
  }, [load]);

  const claim = async (quest: Quest) => {
    setBusy(true);
    try {
      const result = await claimQuest(quest.code);
      setToast(
        `+${result.xpAwarded} XP · ${result.totalXp} XP au total` +
          (result.newlyUnlocked.length ? ` · 🏆 ${result.newlyUnlocked.map((a) => a.title).join(", ")}` : "")
      );
      setTimeout(() => setToast(null), 5000);
      load();
    } catch (err: any) {
      setToast(err?.response?.data?.error ?? "Impossible de réclamer la quête.");
      setTimeout(() => setToast(null), 5000);
    } finally {
      setBusy(false);
    }
  };

  if (!board) return <p className="text-slate-400">Chargement…</p>;

  return (
    <div>
      <PageHeader
        title="🏁 Quêtes"
        subtitle="Des objectifs courts calculés depuis tes actions réelles : tâches, focus, révisions, habitudes, sport et lecture."
        action={
          <Link to="/assistant" className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-sm font-medium bg-slate-100 text-slate-700 hover:bg-slate-200">
            <Sparkles size={16} /> Demander à l'assistant
          </Link>
        }
      />

      {toast && <div className="mb-4 text-sm bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg p-3">{toast}</div>}

      <div className="grid sm:grid-cols-3 gap-4 mb-5">
        <Card>
          <p className="text-xs text-slate-400 uppercase tracking-wide">À réclamer</p>
          <p className="text-2xl font-bold text-slate-900">{board.claimable}</p>
          <p className="text-xs text-slate-400">{board.totalXpAvailable} XP disponibles</p>
        </Card>
        <Card>
          <p className="text-xs text-slate-400 uppercase tracking-wide">Déjà réclamées</p>
          <p className="text-2xl font-bold text-slate-900">{board.claimed}</p>
          <p className="text-xs text-slate-400">sur cette période</p>
        </Card>
        <Card>
          <p className="text-xs text-slate-400 uppercase tracking-wide">Principe</p>
          <p className="text-sm text-slate-600 mt-1 flex gap-2">
            <Trophy size={16} className="text-amber-500 shrink-0 mt-0.5" />
            La progression est recalculée depuis la base. Réclamer est unique par période.
          </p>
        </Card>
      </div>

      <div className="grid md:grid-cols-2 gap-5">
        <div>
          <h2 className="font-semibold text-slate-800 mb-2 flex items-center gap-2"><Flag size={17} /> Quêtes du jour</h2>
          <div className="space-y-3">
            {board.daily.map((q) => (
              <QuestCard key={q.code} quest={q} onClaim={claim} busy={busy} />
            ))}
          </div>
        </div>
        <div>
          <h2 className="font-semibold text-slate-800 mb-2 flex items-center gap-2"><Flag size={17} /> Quêtes de la semaine</h2>
          <div className="space-y-3">
            {board.weekly.map((q) => (
              <QuestCard key={q.code} quest={q} onClaim={claim} busy={busy} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
