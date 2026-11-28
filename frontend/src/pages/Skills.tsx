import { useCallback, useEffect, useState } from "react";
import { archiveSkill, createSkill, getSkills, logSkillPractice } from "../api/client";
import type { Skill } from "../api/client";
import { Card, PageHeader, Badge, Button } from "../components/ui";
import { localDateString } from "../lib/date";
import { Brain, Plus, Timer, Trash2, TrendingUp } from "lucide-react";

const emptyForm = {
  name: "",
  category: "Général",
  description: "",
  color: "#6366f1",
  targetHours: 10,
};

export default function Skills() {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [practicing, setPracticing] = useState<number | null>(null);
  const [practice, setPractice] = useState({ date: localDateString(), minutes: 30, note: "" });
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setSkills(await getSkills());
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const say = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4500);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!form.name.trim()) return;
    try {
      await createSkill({
        name: form.name,
        category: form.category,
        description: form.description || null,
        color: form.color,
        targetMinutes: form.targetHours > 0 ? Math.round(form.targetHours * 60) : null,
      });
      setForm(emptyForm);
      setShowForm(false);
      load();
    } catch (err: any) {
      setError(err?.response?.data?.error ?? "Impossible de créer la compétence.");
    }
  };

  const logPractice = async (skill: Skill) => {
    setError(null);
    try {
      const result = await logSkillPractice(skill.id, {
        date: practice.date,
        minutes: practice.minutes,
        note: practice.note || null,
      });
      setPracticing(null);
      setPractice({ date: localDateString(), minutes: 30, note: "" });
      say(
        `+${result.xpAwarded} XP sur « ${skill.name} »` +
          (result.newlyUnlocked.length ? ` · 🏆 ${result.newlyUnlocked.map((a) => a.title).join(", ")}` : "")
      );
      load();
    } catch (err: any) {
      setError(err?.response?.data?.error ?? "Impossible d'enregistrer la séance.");
    }
  };

  const totalMinutes = skills.reduce((sum, s) => sum + s.totalMinutes, 0);
  const totalXp = skills.reduce((sum, s) => sum + s.xp, 0);

  return (
    <div>
      <PageHeader
        title="🧠 Compétences"
        subtitle="Suis ce que tu pratiques réellement. Une séance enregistrée verse de l'XP et fait progresser la compétence."
        action={
          <Button onClick={() => setShowForm((s) => !s)}>
            <Plus size={16} /> Nouvelle compétence
          </Button>
        }
      />

      {toast && <div className="mb-4 text-sm bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg p-3">{toast}</div>}
      {error && <div className="mb-4 text-sm bg-red-50 border border-red-200 text-red-700 rounded-lg p-3">{error}</div>}

      <div className="grid sm:grid-cols-3 gap-4 mb-5">
        <Card>
          <p className="text-xs text-slate-400 uppercase tracking-wide">Compétences actives</p>
          <p className="text-2xl font-bold text-slate-900">{skills.length}</p>
        </Card>
        <Card>
          <p className="text-xs text-slate-400 uppercase tracking-wide">Temps pratiqué</p>
          <p className="text-2xl font-bold text-slate-900">{Math.round(totalMinutes / 60)} h</p>
          <p className="text-xs text-slate-400">{totalMinutes} min enregistrées</p>
        </Card>
        <Card>
          <p className="text-xs text-slate-400 uppercase tracking-wide">XP de compétence</p>
          <p className="text-2xl font-bold text-slate-900">{totalXp}</p>
        </Card>
      </div>

      {showForm && (
        <Card className="mb-5">
          <form onSubmit={submit} className="grid md:grid-cols-4 gap-3">
            <input
              className="border border-slate-200 rounded-lg px-3 py-2 text-sm md:col-span-2"
              placeholder="Ex: Python, Guitare, Anglais…"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              required
              maxLength={80}
            />
            <input
              className="border border-slate-200 rounded-lg px-3 py-2 text-sm"
              placeholder="Domaine (ex: Programmation)"
              value={form.category}
              onChange={(e) => setForm({ ...form, category: e.target.value })}
              maxLength={60}
            />
            <label className="text-xs text-slate-500">
              Objectif (heures)
              <input
                type="number"
                min={0}
                max={1000}
                className="mt-1 w-full border border-slate-200 rounded-lg px-3 py-2 text-sm"
                value={form.targetHours}
                onChange={(e) => setForm({ ...form, targetHours: Number(e.target.value) })}
              />
            </label>
            <textarea
              className="border border-slate-200 rounded-lg px-3 py-2 text-sm md:col-span-3"
              placeholder="Pourquoi cette compétence ? (optionnel)"
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              maxLength={500}
            />
            <label className="text-xs text-slate-500 flex items-end gap-2">
              Couleur
              <input
                type="color"
                className="h-10 w-16 border border-slate-200 rounded-lg"
                value={form.color}
                onChange={(e) => setForm({ ...form, color: e.target.value })}
              />
            </label>
            <div className="md:col-span-4 flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setShowForm(false)}>Annuler</Button>
              <Button type="submit">Créer</Button>
            </div>
          </form>
        </Card>
      )}

      {loading ? (
        <p className="text-sm text-slate-400">Chargement…</p>
      ) : skills.length === 0 ? (
        <Card className="text-center py-12">
          <Brain className="mx-auto text-slate-300 mb-3" size={34} />
          <p className="text-sm text-slate-500">Aucune compétence suivie. Crée-en une et enregistre ta première séance.</p>
        </Card>
      ) : (
        <div className="grid md:grid-cols-2 gap-4">
          {skills.map((s) => (
            <Card key={s.id}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <span className="w-3 h-3 rounded-full mt-1.5 shrink-0" style={{ backgroundColor: s.color }} />
                  <div>
                    <p className="font-semibold text-slate-900">{s.name}</p>
                    <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                      <Badge color="indigo">{s.category}</Badge>
                      <span className="text-xs text-slate-400">Niveau {s.level} · {s.xp} XP</span>
                    </div>
                  </div>
                </div>
                <button
                  title="Archiver (l'historique est conservé)"
                  onClick={async () => {
                    if (!confirm(`Archiver « ${s.name} » ? L'historique reste conservé.`)) return;
                    await archiveSkill(s.id);
                    load();
                  }}
                  className="text-slate-300 hover:text-red-500"
                >
                  <Trash2 size={15} />
                </button>
              </div>

              {s.description && <p className="text-xs text-slate-500 mt-2">{s.description}</p>}

              <div className="mt-3">
                <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                  <div className="h-full bg-indigo-400" style={{ width: `${(s.xpIntoLevel / s.xpForNextLevel) * 100}%` }} />
                </div>
                <p className="text-[11px] text-slate-400 mt-1">
                  {s.xpIntoLevel}/{s.xpForNextLevel} XP avant le niveau {s.level + 1}
                </p>
              </div>

              <div className="grid grid-cols-3 gap-2 mt-3 text-center">
                <div className="bg-slate-50 rounded-lg py-2">
                  <p className="text-sm font-semibold flex items-center justify-center gap-1"><Timer size={13} /> {s.totalMinutes} min</p>
                  <p className="text-[10px] text-slate-400">pratiqué</p>
                </div>
                <div className="bg-slate-50 rounded-lg py-2">
                  <p className="text-sm font-semibold flex items-center justify-center gap-1"><TrendingUp size={13} /> {s.practiceSessions}</p>
                  <p className="text-[10px] text-slate-400">séances</p>
                </div>
                <div className="bg-slate-50 rounded-lg py-2">
                  <p className="text-sm font-semibold">{s.linkedTasksCompleted}/{s.linkedTasksTotal}</p>
                  <p className="text-[10px] text-slate-400">tâches liées</p>
                </div>
              </div>

              {s.targetProgress !== null && (
                <div className="mt-3">
                  <div className="flex justify-between text-xs text-slate-500 mb-1">
                    <span>Objectif {Math.round((s.target_minutes ?? 0) / 60)} h</span>
                    <span>{s.targetProgress} %</span>
                  </div>
                  <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                    <div className="h-full bg-emerald-400" style={{ width: `${s.targetProgress}%` }} />
                  </div>
                </div>
              )}

              {practicing === s.id ? (
                <div className="mt-3 border border-slate-200 rounded-lg p-3 space-y-2">
                  <div className="grid grid-cols-2 gap-2">
                    <input
                      type="date"
                      className="border border-slate-200 rounded-lg px-2 py-1.5 text-sm"
                      value={practice.date}
                      max={localDateString()}
                      onChange={(e) => setPractice({ ...practice, date: e.target.value })}
                    />
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      className="border border-slate-200 rounded-lg px-2 py-1.5 text-sm"
                      value={practice.minutes}
                      onChange={(e) => setPractice({ ...practice, minutes: Number(e.target.value) })}
                      title="Minutes"
                    />
                  </div>
                  <input
                    className="w-full border border-slate-200 rounded-lg px-2 py-1.5 text-sm"
                    placeholder="Note (optionnel)"
                    value={practice.note}
                    onChange={(e) => setPractice({ ...practice, note: e.target.value })}
                    maxLength={500}
                  />
                  <div className="flex justify-end gap-2">
                    <Button variant="secondary" onClick={() => setPracticing(null)}>Annuler</Button>
                    <Button onClick={() => logPractice(s)}>Enregistrer</Button>
                  </div>
                </div>
              ) : (
                <Button className="mt-3" variant="secondary" onClick={() => { setPracticing(s.id); setPractice({ date: localDateString(), minutes: 30, note: "" }); }}>
                  <Timer size={15} /> Enregistrer une séance
                </Button>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
