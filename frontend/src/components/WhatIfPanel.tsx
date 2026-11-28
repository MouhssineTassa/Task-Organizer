import { useState } from "react";
import { simulateWhatIf } from "../api/client";
import type { WhatIfResult } from "../api/client";
import { Card, Badge, Button } from "./ui";
import { localDateString } from "../lib/date";
import { AlertTriangle, FlaskConical, Play, ShieldCheck } from "lucide-react";

/**
 * Simulation what-if : uniquement de la lecture. Aucun bouton de cette carte
 * n'écrit en base ; appliquer un scénario reste une action manuelle dans le
 * planning (déplacement de tâche, création de bloc, etc.).
 */
export default function WhatIfPanel() {
  const [horizonDays, setHorizonDays] = useState(7);
  const [extraMinutesPerDay, setExtraMinutesPerDay] = useState(0);
  const [useBlock, setUseBlock] = useState(false);
  const [block, setBlock] = useState({
    date: localDateString(),
    startTime: "18:00",
    endTime: "20:00",
    label: "Nouveau cours",
  });
  const [result, setResult] = useState<WhatIfResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setResult(
        await simulateWhatIf({
          horizonDays,
          extraMinutesPerDay,
          fixedBlock: useBlock ? block : null,
        })
      );
    } catch (err: any) {
      setError(err?.response?.data?.error ?? "La simulation a échoué.");
      setResult(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <h2 className="font-semibold text-slate-800 flex items-center gap-2 mb-1">
          <FlaskConical size={17} /> Et si… ?
        </h2>
        <p className="text-xs text-slate-500 mb-4">
          Ajoute un cours ou une charge de travail supplémentaire pour voir l'effet sur tes créneaux libres et sur tes tâches flexibles.
          <strong className="text-slate-700"> Rien n'est modifié</strong> : c'est une photo de ce qui se passerait.
        </p>

        <form onSubmit={run} className="grid md:grid-cols-4 gap-3 items-end">
          <label className="text-xs text-slate-500">
            Horizon (jours)
            <input
              type="number"
              min={1}
              max={31}
              className="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"
              value={horizonDays}
              onChange={(e) => setHorizonDays(Number(e.target.value))}
            />
          </label>
          <label className="text-xs text-slate-500">
            Charge en plus / jour (min)
            <input
              type="number"
              min={0}
              max={720}
              step={15}
              className="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"
              value={extraMinutesPerDay}
              onChange={(e) => setExtraMinutesPerDay(Number(e.target.value))}
            />
          </label>
          <label className="text-xs text-slate-500 flex items-center gap-2 h-10">
            <input type="checkbox" checked={useBlock} onChange={(e) => setUseBlock(e.target.checked)} />
            Ajouter un bloc ponctuel
          </label>
          <Button type="submit" disabled={busy}>
            <Play size={15} /> {busy ? "Simulation…" : "Simuler"}
          </Button>

          {useBlock && (
            <>
              <label className="text-xs text-slate-500">
                Date du bloc
                <input
                  type="date"
                  className="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"
                  value={block.date}
                  onChange={(e) => setBlock({ ...block, date: e.target.value })}
                />
              </label>
              <label className="text-xs text-slate-500">
                Début
                <input
                  type="time"
                  className="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"
                  value={block.startTime}
                  onChange={(e) => setBlock({ ...block, startTime: e.target.value })}
                />
              </label>
              <label className="text-xs text-slate-500">
                Fin
                <input
                  type="time"
                  className="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"
                  value={block.endTime}
                  onChange={(e) => setBlock({ ...block, endTime: e.target.value })}
                />
              </label>
              <label className="text-xs text-slate-500">
                Libellé
                <input
                  className="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"
                  value={block.label}
                  maxLength={120}
                  onChange={(e) => setBlock({ ...block, label: e.target.value })}
                />
              </label>
            </>
          )}
        </form>

        {error && <p role="alert" className="text-sm text-red-600 mt-3">{error}</p>}
      </Card>

      {result && (
        <>
          <Card className="border-brand-200 bg-brand-50/30">
            <div className="flex items-start gap-2">
              <ShieldCheck size={18} className="text-emerald-600 shrink-0 mt-0.5" />
              <div>
                <p className="text-sm font-medium text-slate-800">Simulation terminée — aucune donnée modifiée.</p>
                <ul className="text-xs text-slate-600 mt-1 space-y-0.5">
                  {result.summary.map((line, i) => (
                    <li key={i}>• {line}</li>
                  ))}
                </ul>
              </div>
            </div>
            <div className="grid sm:grid-cols-3 gap-3 mt-4">
              <div className="bg-white rounded-xl border border-slate-200 p-3">
                <p className="text-[11px] text-slate-400 uppercase">Liberté actuelle</p>
                <p className="text-lg font-bold text-slate-900">{Math.round(result.totals.currentFreeMinutes / 60)} h</p>
              </div>
              <div className="bg-white rounded-xl border border-slate-200 p-3">
                <p className="text-[11px] text-slate-400 uppercase">Liberté simulée</p>
                <p className="text-lg font-bold text-slate-900">{Math.round(result.totals.simulatedFreeMinutes / 60)} h</p>
              </div>
              <div className="bg-white rounded-xl border border-slate-200 p-3">
                <p className="text-[11px] text-slate-400 uppercase">Temps perdu</p>
                <p className="text-lg font-bold text-amber-600">{Math.round(result.totals.lostMinutes / 60)} h</p>
              </div>
            </div>
          </Card>

          {!result.feasible && (
            <Card className="border-amber-200 bg-amber-50/50">
              <p className="text-sm text-amber-800 flex items-center gap-2">
                <AlertTriangle size={16} /> Le bloc ajouté chevauche un élément déjà verrouillé (cours, événement ou bloc de récupération).
              </p>
              {result.days
                .filter((d) => d.conflicts.length > 0)
                .map((d) => (
                  <p key={d.date} className="text-xs text-amber-700 mt-1">
                    {d.date} : {d.conflicts.map((c) => `${c.label} (${c.startTime}–${c.endTime})`).join(", ")}
                  </p>
                ))}
            </Card>
          )}

          <Card>
            <h3 className="font-semibold text-slate-800 text-sm mb-3">Capacité jour par jour</h3>
            <div className="space-y-2">
              {result.days.map((d) => {
                const max = Math.max(d.currentFreeMinutes, 1);
                return (
                  <div key={d.date} className="text-xs">
                    <div className="flex justify-between text-slate-500 mb-0.5">
                      <span>{d.date}</span>
                      <span>
                        {d.currentFreeMinutes} → {d.simulatedFreeMinutes} min libres
                        {d.lostMinutes > 0 ? ` (−${d.lostMinutes})` : ""}
                      </span>
                    </div>
                    <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div className="h-full bg-brand-300" style={{ width: `${(d.simulatedFreeMinutes / max) * 100}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>

          <Card>
            <h3 className="font-semibold text-slate-800 text-sm mb-1">Tâches flexibles</h3>
            <p className="text-xs text-slate-500 mb-3">
              {result.tasks.currentlyPlaceable}/{result.tasks.totalFlexible} plaçables aujourd'hui ·{" "}
              {result.tasks.stillPlaceable}/{result.tasks.totalFlexible} dans le scénario.
            </p>
            {result.tasks.newlyUnplaced.length === 0 ? (
              <p className="text-sm text-emerald-700">Toutes les tâches actuellement plaçables le resteraient.</p>
            ) : (
              <ul className="space-y-1.5">
                {result.tasks.newlyUnplaced.map((t) => (
                  <li key={t.taskId} className="text-sm flex items-start gap-2">
                    <Badge color="amber">ne tient plus</Badge>
                    <span>
                      <span className="text-slate-800">{t.title}</span>
                      <span className="text-xs text-slate-400"> · {t.estimatedMinutes} min · {t.reason}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}
