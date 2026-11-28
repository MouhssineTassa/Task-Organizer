import { useCallback, useEffect, useMemo, useState } from "react";
import {
  createFlashcard,
  deleteFlashcard,
  getFlashcardStats,
  getFlashcards,
  reviewFlashcard,
} from "../api/client";
import type { Flashcard, FlashcardStats, ReviewGrade } from "../api/client";
import { Card, PageHeader, Badge, Button } from "../components/ui";
import { Layers, Plus, RotateCcw, Trash2, Eye, CheckCircle2 } from "lucide-react";

const GRADES: Array<{ grade: ReviewGrade; label: string; hint: string; color: string }> = [
  { grade: "Again", label: "À revoir", hint: "Je ne savais pas", color: "bg-red-50 text-red-600 hover:bg-red-100" },
  { grade: "Hard", label: "Difficile", hint: "Avec effort", color: "bg-amber-50 text-amber-700 hover:bg-amber-100" },
  { grade: "Good", label: "Bien", hint: "Je savais", color: "bg-emerald-50 text-emerald-700 hover:bg-emerald-100" },
  { grade: "Easy", label: "Facile", hint: "Immédiat", color: "bg-sky-50 text-sky-700 hover:bg-sky-100" },
];

const emptyForm = { deck: "", question: "", answer: "", tags: "" };

export default function Revisions() {
  const [cards, setCards] = useState<Flashcard[]>([]);
  const [stats, setStats] = useState<FlashcardStats | null>(null);
  const [deckFilter, setDeckFilter] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(emptyForm);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [reviewing, setReviewing] = useState(false);
  const [queue, setQueue] = useState<Flashcard[]>([]);
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [sessionDone, setSessionDone] = useState(0);

  const load = useCallback(async () => {
    setLoading(true);
    const [list, s] = await Promise.all([getFlashcards(deckFilter ? { deck: deckFilter } : undefined), getFlashcardStats()]);
    setCards(list);
    setStats(s);
    setLoading(false);
  }, [deckFilter]);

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
    if (!form.deck.trim() || !form.question.trim() || !form.answer.trim()) return;
    try {
      await createFlashcard({
        deck: form.deck.trim(),
        question: form.question.trim(),
        answer: form.answer.trim(),
        tags: form.tags || null,
      });
      setForm({ ...emptyForm, deck: form.deck });
      setShowForm(false);
      say("Carte ajoutée.");
      load();
    } catch (err: any) {
      setError(err?.response?.data?.error ?? "Impossible d'ajouter la carte.");
    }
  };

  const startReview = async () => {
    const due = await getFlashcards({ due: true });
    if (due.length === 0) {
      say("Aucune carte due. Reviens demain ou ajoute des cartes.");
      return;
    }
    setQueue(due);
    setIndex(0);
    setRevealed(false);
    setSessionDone(0);
    setReviewing(true);
  };

  const current = queue[index] ?? null;

  const grade = async (g: ReviewGrade) => {
    if (!current) return;
    const result = await reviewFlashcard(current.id, g);
    if (result.xpAwarded > 0) say(`+${result.xpAwarded} XP` + (result.newlyUnlocked.length ? ` · 🏆 ${result.newlyUnlocked.map((a) => a.title).join(", ")}` : ""));
    setSessionDone((n) => n + 1);
    if (index + 1 >= queue.length) {
      setReviewing(false);
      setQueue([]);
      setIndex(0);
      load();
    } else {
      setIndex((i) => i + 1);
      setRevealed(false);
    }
  };

  const decks = useMemo(() => {
    const map = new Map<string, { total: number; due: number }>();
    for (const c of cards) {
      const entry = map.get(c.deck) ?? { total: 0, due: 0 };
      entry.total += 1;
      if (c.due) entry.due += 1;
      map.set(c.deck, entry);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [cards]);

  return (
    <div>
      <PageHeader
        title="🧠 Révisions"
        subtitle="Cartes question/réponse avec répétition espacée. La progression vient de tes réponses réelles, pas du simple fait d'ouvrir une fiche."
        action={
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => setShowForm((s) => !s)}>
              <Plus size={16} /> Nouvelle carte
            </Button>
            <Button onClick={startReview}>
              <RotateCcw size={16} /> Réviser {stats?.dueToday ? `(${stats.dueToday})` : ""}
            </Button>
          </div>
        }
      />

      {toast && <div className="mb-4 text-sm bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-lg p-3">{toast}</div>}
      {error && <div className="mb-4 text-sm bg-red-50 border border-red-200 text-red-700 rounded-lg p-3">{error}</div>}

      <div className="grid sm:grid-cols-3 gap-4 mb-5">
        <Card>
          <p className="text-xs text-slate-400 uppercase tracking-wide">À réviser aujourd'hui</p>
          <p className="text-2xl font-bold text-slate-900">{stats?.dueToday ?? 0}</p>
        </Card>
        <Card>
          <p className="text-xs text-slate-400 uppercase tracking-wide">Cartes au total</p>
          <p className="text-2xl font-bold text-slate-900">{stats?.total ?? 0}</p>
        </Card>
        <Card>
          <p className="text-xs text-slate-400 uppercase tracking-wide">Révisions aujourd'hui</p>
          <p className="text-2xl font-bold text-slate-900">{stats?.reviewsToday ?? 0}</p>
          {stats?.nextDue && <p className="text-xs text-slate-400">Prochaine échéance : {stats.nextDue}</p>}
        </Card>
      </div>

      {reviewing && current && (
        <Card className="mb-5 border-brand-200 bg-gradient-to-br from-white to-brand-50/40">
          <div className="flex items-center justify-between mb-3">
            <Badge color="indigo">{current.deck}</Badge>
            <button onClick={() => setReviewing(false)} className="text-xs text-slate-400 hover:text-slate-600">Quitter la session</button>
          </div>
          <p className="text-xs text-slate-400 mb-1">Carte {index + 1} / {queue.length} · {sessionDone} révisée(s)</p>
          <p className="text-lg font-semibold text-slate-900 whitespace-pre-wrap">{current.question}</p>
          {!revealed ? (
            <div className="mt-4">
              <Button onClick={() => setRevealed(true)}><Eye size={16} /> Afficher la réponse</Button>
            </div>
          ) : (
            <div className="mt-4">
              <div className="border-t border-slate-200 pt-3">
                <p className="text-sm text-slate-700 whitespace-pre-wrap">{current.answer}</p>
              </div>
              <p className="text-xs text-slate-400 mt-4 mb-2">Comment ça s'est passé ?</p>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                {GRADES.map((g) => (
                  <button key={g.grade} onClick={() => grade(g.grade)} className={`rounded-lg px-3 py-2 text-sm font-medium ${g.color}`}>
                    {g.label}
                    <span className="block text-[10px] opacity-70">{g.hint}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </Card>
      )}

      {showForm && (
        <Card className="mb-5">
          <form onSubmit={submit} className="grid md:grid-cols-3 gap-3">
            <input
              className="border border-slate-200 rounded-lg px-3 py-2 text-sm"
              placeholder="Paquet (ex: Python, Histoire…)"
              value={form.deck}
              onChange={(e) => setForm({ ...form, deck: e.target.value })}
              required
              maxLength={80}
            />
            <input
              className="border border-slate-200 rounded-lg px-3 py-2 text-sm md:col-span-2"
              placeholder="Étiquettes (optionnel, séparées par des virgules)"
              value={form.tags}
              onChange={(e) => setForm({ ...form, tags: e.target.value })}
              maxLength={300}
            />
            <textarea
              className="border border-slate-200 rounded-lg px-3 py-2 text-sm"
              placeholder="Question"
              value={form.question}
              onChange={(e) => setForm({ ...form, question: e.target.value })}
              required
              rows={3}
            />
            <textarea
              className="border border-slate-200 rounded-lg px-3 py-2 text-sm md:col-span-2"
              placeholder="Réponse"
              value={form.answer}
              onChange={(e) => setForm({ ...form, answer: e.target.value })}
              required
              rows={3}
            />
            <div className="md:col-span-3 flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setShowForm(false)}>Annuler</Button>
              <Button type="submit">Ajouter la carte</Button>
            </div>
          </form>
        </Card>
      )}

      {decks.length > 0 && (
        <div className="flex gap-2 flex-wrap mb-4">
          <button
            onClick={() => setDeckFilter("")}
            className={`text-xs px-3 py-1.5 rounded-full border ${deckFilter === "" ? "bg-brand-600 text-white border-brand-600" : "bg-white text-slate-500 border-slate-200"}`}
          >
            Tous les paquets
          </button>
          {decks.map(([deck, info]) => (
            <button
              key={deck}
              onClick={() => setDeckFilter(deck)}
              className={`text-xs px-3 py-1.5 rounded-full border ${deckFilter === deck ? "bg-brand-600 text-white border-brand-600" : "bg-white text-slate-500 border-slate-200"}`}
            >
              {deck} · {info.total} {info.due > 0 ? `(${info.due} due·s)` : ""}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <p className="text-sm text-slate-400">Chargement…</p>
      ) : cards.length === 0 ? (
        <Card className="text-center py-12">
          <Layers className="mx-auto text-slate-300 mb-3" size={34} />
          <p className="text-sm text-slate-500">Aucune carte pour le moment. Crée ton premier paquet de révision.</p>
        </Card>
      ) : (
        <div className="space-y-3">
          {cards.map((c) => (
            <Card key={c.id} className="flex items-start justify-between gap-3 flex-wrap">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge color="indigo">{c.deck}</Badge>
                  {c.due ? <Badge color="amber">due</Badge> : <Badge color="green">planifiée</Badge>}
                  {c.subject_name && <Badge>{c.subject_name}</Badge>}
                  <span className="text-xs text-slate-400">{c.reviews} révision(s) · prochaine {c.due_date}</span>
                </div>
                <p className="font-medium text-slate-800 mt-1">{c.question}</p>
                <p className="text-xs text-slate-500 mt-0.5 line-clamp-2 whitespace-pre-wrap">{c.answer}</p>
              </div>
              <div className="flex gap-1">
                <button
                  title="Réviser cette carte maintenant"
                  onClick={async () => {
                    setQueue([c]);
                    setIndex(0);
                    setRevealed(false);
                    setSessionDone(0);
                    setReviewing(true);
                  }}
                  className="p-2 rounded-lg hover:bg-emerald-50 text-emerald-600"
                >
                  <CheckCircle2 size={16} />
                </button>
                <button
                  title="Supprimer la carte"
                  onClick={async () => {
                    if (!confirm("Supprimer cette carte et son historique de révisions ?")) return;
                    await deleteFlashcard(c.id);
                    load();
                  }}
                  className="p-2 rounded-lg hover:bg-red-50 text-red-400"
                >
                  <Trash2 size={16} />
                </button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
