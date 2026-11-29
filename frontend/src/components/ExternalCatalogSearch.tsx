import { useEffect, useMemo, useState } from "react";
import {
  getCatalogProviders,
  importExternalCatalogItem,
  searchExternalCatalog,
  type CatalogProvider,
  type CatalogProviderInfo,
  type CatalogResult,
} from "../api/client";
import { Button, Card } from "./ui";

interface Props {
  /** Sources autorisées pour ce portail (films/séries/anime ou livres). */
  providers: CatalogProvider[];
  defaultProvider?: CatalogProvider;
  onImported: () => void;
}

const formatCount = (value: number | null) =>
  value === null ? "" : value.toLocaleString("fr-FR");

/**
 * Recherche dans un catalogue externe (MVP7), uniquement sur action explicite.
 * Les notes affichées sont celles de la source, avec son échelle et son nombre
 * de votes : elles ne sont jamais mélangées avec la note personnelle.
 */
export default function ExternalCatalogSearch({ providers, defaultProvider, onImported }: Props) {
  const [infos, setInfos] = useState<CatalogProviderInfo[]>([]);
  const [provider, setProvider] = useState<CatalogProvider>(defaultProvider ?? providers[0]);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CatalogResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getCatalogProviders()
      .then((r) => setInfos(r.providers))
      .catch(() => setInfos([]));
  }, []);

  const available = useMemo(() => infos.filter((i) => providers.includes(i.id)), [infos, providers]);
  const current = available.find((i) => i.id === provider) ?? available[0] ?? null;
  const disabled = !current || !current.configured;

  const search = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    if (!current) return;
    setLoading(true);
    try {
      const r = await searchExternalCatalog(provider, query);
      setResults(r.results);
      if (r.results.length === 0) setMessage("Aucun résultat pour cette recherche.");
    } catch (err: any) {
      setResults([]);
      setError(err?.response?.data?.error ?? "Recherche impossible pour le moment.");
    } finally {
      setLoading(false);
    }
  };

  const importItem = async (item: CatalogResult) => {
    setImportingId(item.externalId);
    setError(null);
    setMessage(null);
    try {
      const r = await importExternalCatalogItem(item.provider, item.externalId);
      setMessage(
        r.created
          ? `« ${item.title} » importé dans ton catalogue et ta bibliothèque.`
          : `« ${item.title} » est déjà dans ta bibliothèque.`
      );
      onImported();
    } catch (err: any) {
      setError(err?.response?.data?.error ?? "Import impossible pour le moment.");
    } finally {
      setImportingId(null);
    }
  };

  return (
    <Card className="mb-5">
      <div className="flex items-start justify-between gap-3 flex-wrap mb-3">
        <div>
          <p className="font-medium text-sm">Chercher dans un catalogue externe</p>
          <p className="text-xs text-slate-400">
            Optionnel et à la demande : seuls le texte recherché et la clé éventuelle sortent de ta machine. Les notes
            affichées sont celles de la source, jamais mélangées avec ta note personnelle.
          </p>
        </div>
      </div>

      {available.length > 1 && (
        <div className="flex gap-2 mb-3 flex-wrap">
          {available.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => {
                setProvider(p.id);
                setResults([]);
                setMessage(null);
                setError(null);
              }}
              className={`text-xs px-3 py-1.5 rounded-full border ${
                provider === p.id
                  ? "bg-brand-600 text-white border-brand-600"
                  : "bg-white text-slate-500 border-slate-200"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}

      <form onSubmit={search} className="flex gap-2 flex-wrap">
        <input
          className="border border-slate-200 rounded-lg px-3 py-2 text-sm flex-1 min-w-48"
          placeholder={current?.kind === "book" ? "Titre, auteur…" : "Titre…"}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          minLength={2}
          maxLength={120}
          required
          disabled={disabled}
        />
        <Button type="submit" disabled={disabled || loading || query.trim().length < 2}>
          {loading ? "Recherche…" : "Chercher"}
        </Button>
      </form>

      {current && !current.configured && (
        <p className="text-xs text-amber-600 mt-2">
          {current.note} L'import restera indisponible tant que la clé n'est pas configurée.
        </p>
      )}
      {current?.configured && (
        <p className="text-[11px] text-slate-400 mt-2">
          Source : {current.source} — {current.attribution}.
        </p>
      )}
      {message && <p className="text-xs text-emerald-600 mt-2">{message}</p>}
      {error && <p className="text-xs text-rose-600 mt-2">{error}</p>}

      {results.length > 0 && (
        <div className="grid md:grid-cols-2 gap-3 mt-4">
          {results.map((item) => (
            <div
              key={`${item.provider}-${item.externalId}`}
              className="flex gap-3 border border-slate-100 rounded-xl p-3"
            >
              {item.coverUrl ? (
                <img
                  src={item.coverUrl}
                  alt=""
                  className="w-14 h-20 object-cover rounded-lg bg-slate-100 shrink-0"
                  loading="lazy"
                />
              ) : (
                <div className="w-14 h-20 rounded-lg bg-slate-100 shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                <p className="font-medium text-sm truncate">{item.title}</p>
                <p className="text-xs text-slate-400">
                  {[item.year, item.subtitle, item.genres].filter(Boolean).join(" · ") || "—"}
                </p>
                {item.rating !== null && (
                  <p className="text-xs text-slate-500 mt-0.5">
                    ⭐ {item.rating}/{item.ratingScale}
                    {item.ratingsCount !== null ? ` (${formatCount(item.ratingsCount)} votes)` : ""} ·{" "}
                    {item.provider === "jikan"
                      ? "MyAnimeList"
                      : item.provider === "openlibrary"
                        ? "Open Library"
                        : "TMDB"}
                  </p>
                )}
                {item.description && (
                  <p className="text-[11px] text-slate-400 line-clamp-2 mt-1">{item.description}</p>
                )}
                <div className="flex items-center gap-2 mt-2">
                  <Button
                    variant="secondary"
                    onClick={() => importItem(item)}
                    disabled={importingId === item.externalId}
                  >
                    {importingId === item.externalId ? "Ajout…" : "+ Ajouter"}
                  </Button>
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="text-[11px] text-slate-400 underline"
                  >
                    Voir la fiche
                  </a>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
