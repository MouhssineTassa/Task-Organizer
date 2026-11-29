import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  assistantChat,
  confirmAssistantTask,
  getAssistantBriefing,
} from "../api/client";
import type { AssistantAnswer, AssistantBriefing, AssistantTaskDraft } from "../api/client";
import { Card, PageHeader, Badge, Button } from "../components/ui";
import { Bot, Send, Sparkles, Check, X, CalendarDays, Brain, Flag, Clock } from "lucide-react";

interface Message {
  id: string;
  role: "user" | "assistant";
  text: string;
  draft?: AssistantTaskDraft | null;
  draftState?: "pending" | "confirmed" | "cancelled";
}

let messageId = 0;
const nextId = () => `m-${++messageId}`;

export default function Assistant() {
  const [briefing, setBriefing] = useState<AssistantBriefing | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    (async () => {
      try {
        const [b, answer] = await Promise.all([getAssistantBriefing(), assistantChat("mon plan d'aujourd'hui")]);
        setBriefing(b);
        setMessages([{ id: nextId(), role: "assistant", text: answer.reply }]);
        setSuggestions(answer.suggestions);
      } catch {
        setError("L'assistant local n'a pas pu lire les données. Vérifie que le serveur est lancé.");
      }
    })();
  }, []);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  const send = async (text: string) => {
    const message = text.trim();
    if (!message || busy) return;
    setMessages((prev) => [...prev, { id: nextId(), role: "user", text: message }]);
    setInput("");
    setBusy(true);
    setError(null);
    try {
      const answer: AssistantAnswer = await assistantChat(message);
      setMessages((prev) => [
        ...prev,
        { id: nextId(), role: "assistant", text: answer.reply, draft: answer.draft, draftState: answer.draft ? "pending" : undefined },
      ]);
      setSuggestions(answer.suggestions ?? []);
    } catch (err: any) {
      setError(err?.response?.data?.error ?? "Je n'ai pas pu répondre.");
    } finally {
      setBusy(false);
    }
  };

  const confirmDraft = async (id: string, draft: AssistantTaskDraft) => {
    try {
      const result = await confirmAssistantTask(draft);
      setMessages((prev) =>
        prev.map((m) => (m.id === id ? { ...m, draftState: "confirmed" as const } : m))
      );
      setMessages((prev) => [
        ...prev,
        {
          id: nextId(),
          role: "assistant",
          text: `Tâche créée : « ${result.task.title} »${result.task.date ? ` le ${result.task.date}` : ""}${result.task.start_time ? ` à ${result.task.start_time}` : ""}. Aucune autre modification n'a été faite.`,
        },
      ]);
    } catch (err: any) {
      setError(err?.response?.data?.error ?? "Impossible de créer la tâche.");
    }
  };

  return (
    <div>
      <PageHeader
        title="✨ Assistant"
        subtitle="Assistant local, basé sur tes données réelles et des règles simples. Aucune IA externe, aucune donnée envoyée sur Internet, aucune modification silencieuse."
      />

      {error && <div className="mb-4 text-sm bg-red-50 border border-red-200 text-red-700 rounded-lg p-3">{error}</div>}

      <div className="grid lg:grid-cols-3 gap-5">
        <Card className="lg:col-span-2 flex flex-col h-[560px]">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3 mb-3">
            <span className="w-8 h-8 rounded-full bg-brand-100 text-brand-700 flex items-center justify-center"><Bot size={18} /></span>
            <div>
              <p className="text-sm font-semibold text-slate-800">Assistant local</p>
              <p className="text-[11px] text-slate-400">Règles déterministes · données lues dans ta base SQLite</p>
            </div>
            <Badge color="green">hors ligne</Badge>
          </div>

          <div className="flex-1 overflow-y-auto space-y-3 pr-1">
            {messages.map((m) => (
              <div key={m.id} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap ${
                    m.role === "user" ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-800"
                  }`}
                >
                  {m.text}
                  {m.draft && (
                    <div className={`mt-3 rounded-xl border p-3 ${m.draftState === "confirmed" ? "border-emerald-200 bg-emerald-50" : m.draftState === "cancelled" ? "border-slate-200 bg-slate-50 opacity-60" : "border-white/40 bg-white/80 text-slate-800"}`}>
                      <p className="text-xs font-semibold mb-1">Brouillon de tâche</p>
                      <p className="font-medium">{m.draft.title}</p>
                      <p className="text-xs text-slate-500 mt-1">
                        {m.draft.date ?? "sans date"} · {m.draft.startTime ?? "sans heure"} · {m.draft.estimatedMinutes} min · {m.draft.priority} · {m.draft.category}
                      </p>
                      {m.draftState === "pending" && (
                        <div className="flex gap-2 mt-2">
                          <button onClick={() => confirmDraft(m.id, m.draft!)} className="inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700">
                            <Check size={13} /> Confirmer
                          </button>
                          <button
                            onClick={() => setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, draftState: "cancelled" as const } : x)))}
                            className="inline-flex items-center gap-1 text-xs px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-600 hover:bg-slate-200"
                          >
                            <X size={13} /> Annuler
                          </button>
                        </div>
                      )}
                      {m.draftState === "confirmed" && <p className="text-xs text-emerald-700 mt-1">Enregistrée.</p>}
                      {m.draftState === "cancelled" && <p className="text-xs text-slate-500 mt-1">Annulée — rien n'a été enregistré.</p>}
                    </div>
                  )}
                </div>
              </div>
            ))}
            {busy && <p className="text-xs text-slate-400">L'assistant lit tes données…</p>}
            <div ref={endRef} />
          </div>

          {suggestions.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-3 border-t border-slate-100 mt-3">
              {suggestions.slice(0, 4).map((s) => (
                <button key={s} onClick={() => send(s)} disabled={busy} className="text-xs px-2.5 py-1.5 rounded-full bg-slate-50 border border-slate-200 text-slate-600 hover:bg-slate-100 disabled:opacity-50">
                  {s}
                </button>
              ))}
            </div>
          )}

          <form
            onSubmit={(e) => {
              e.preventDefault();
              send(input);
            }}
            className="flex gap-2 mt-3"
          >
            <input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Demande-moi ton plan, tes priorités, un créneau…"
              className="flex-1 border border-slate-200 rounded-lg px-3 py-2 text-sm"
              maxLength={2000}
            />
            <Button type="submit" disabled={busy || !input.trim()}>
              <Send size={15} />
            </Button>
          </form>
        </Card>

        <div className="space-y-4">
          <Card>
            <h2 className="font-semibold text-slate-800 mb-3 flex items-center gap-2"><Sparkles size={16} className="text-brand-500" /> En un coup d'œil</h2>
            {briefing ? (
              <div className="space-y-2 text-sm">
                <p className="text-xs text-slate-400 capitalize">{briefing.dayLabel} · {briefing.workload.label}</p>
                <p className="flex items-center gap-2"><CalendarDays size={15} className="text-indigo-400" /> {briefing.tasksToday} tâche(s) aujourd'hui{briefing.overdue ? ` · ${briefing.overdue} en retard` : ""}</p>
                <p className="flex items-center gap-2"><Clock size={15} className="text-emerald-500" /> {Math.floor(briefing.freeMinutes / 60)} h {briefing.freeMinutes % 60} min libres</p>
                <p className="flex items-center gap-2"><Brain size={15} className="text-purple-500" /> {briefing.dueCards} carte(s) à réviser</p>
                <p className="flex items-center gap-2"><Flag size={15} className="text-amber-500" /> {briefing.quests.claimable} quête(s) à réclamer</p>
                {briefing.nextExam && (
                  <p className="text-xs text-rose-600">Examen : {briefing.nextExam.title} dans {briefing.nextExam.daysLeft} j</p>
                )}
                <div className="pt-2 flex flex-wrap gap-2">
                  <Link to="/revisions" className="text-xs text-brand-600 hover:underline">Révisions →</Link>
                  <Link to="/quetes" className="text-xs text-brand-600 hover:underline">Quêtes →</Link>
                  <Link to="/competences" className="text-xs text-brand-600 hover:underline">Compétences →</Link>
                </div>
              </div>
            ) : (
              <p className="text-sm text-slate-400">Chargement…</p>
            )}
          </Card>

          <Card>
            <h2 className="font-semibold text-slate-800 mb-2 text-sm flex items-center gap-2">
              <Sparkles size={15} className="text-brand-500" /> Fonctionnalités locales
            </h2>
            <p className="text-[11px] text-slate-400 mb-2">
              Tout est calculé depuis ta base. Clique sur un exemple pour l'envoyer.
            </p>
            <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
              {(briefing?.capabilities ?? []).map((c) => (
                <button
                  key={c.id}
                  onClick={() => send(c.example)}
                  disabled={busy}
                  title={c.description}
                  className="w-full text-left rounded-lg border border-slate-100 px-2.5 py-1.5 hover:bg-slate-50 disabled:opacity-50"
                >
                  <span className="text-xs font-medium text-slate-700">
                    {c.label}
                    {c.writes && <span className="ml-1 text-[10px] text-amber-600">(confirmation)</span>}
                  </span>
                  <span className="block text-[11px] text-slate-400 truncate">« {c.example} »</span>
                </button>
              ))}
            </div>
          </Card>

          <Card>
            <h2 className="font-semibold text-slate-800 mb-2 text-sm">Ce que je ne fais pas</h2>
            <ul className="text-xs text-slate-500 space-y-1.5">
              <li>• Aucun appel à un modèle d'IA externe.</li>
              <li>• Aucune donnée envoyée hors de ton ordinateur (les catalogues externes sont une action séparée et explicite).</li>
              <li>• Aucune tâche créée, déplacée ou supprimée sans ta confirmation.</li>
              <li>• Aucun chiffre inventé : tout vient de ta base.</li>
            </ul>
          </Card>
        </div>
      </div>
    </div>
  );
}
