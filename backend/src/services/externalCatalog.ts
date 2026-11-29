import { sqlite } from "../db";
import { getTmdbApiKey } from "./settings";

/**
 * CATALOGUES EXTERNES (MVP7, opt-in)
 * ---------------------------------------------------------------------------
 * - Aucune requête réseau n'est faite au chargement de l'application.
 * - Une recherche n'est lancée que sur action explicite de l'utilisateur.
 * - Les résultats sont mis en cache dans SQLite (24 h pour les recherches,
 *   7 jours pour les fiches) : une coupure Internet ne casse pas l'existant.
 * - Aucune donnée personnelle n'est envoyée : seul le texte recherché part
 *   vers la source choisie.
 * - Les notes affichées sont celles de la source, avec son échelle et son
 *   nombre de votes. Elles ne sont jamais inventées ni fusionnées avec la
 *   note personnelle.
 */

export type CatalogProvider = "tmdb_movie" | "tmdb_tv" | "jikan" | "openlibrary";
export type CatalogKind = "media" | "book";

export interface CatalogResult {
  provider: CatalogProvider;
  kind: CatalogKind;
  mediaType?: "Movie" | "Series" | "Anime";
  externalId: string;
  title: string;
  originalTitle: string | null;
  subtitle: string | null;
  year: number | null;
  rating: number | null;
  ratingScale: 5 | 10 | null;
  ratingsCount: number | null;
  coverUrl: string | null;
  description: string | null;
  url: string;
  genres: string | null;
  language: string | null;
  durationMinutes: number | null;
  seasons: number | null;
  episodes: number | null;
  pages: number | null;
  director: string | null;
  studio: string | null;
  actors: string | null;
}

export interface ProviderInfo {
  id: CatalogProvider;
  label: string;
  kind: CatalogKind;
  source: string;
  attribution: string;
  requiresKey: boolean;
  configured: boolean;
  note: string;
}

export class CatalogError extends Error {
  status: number;
  constructor(message: string, status = 502) {
    super(message);
    this.name = "CatalogError";
    this.status = status;
  }
}

export const PROVIDER_INFO: Array<Omit<ProviderInfo, "configured">> = [
  {
    id: "tmdb_movie",
    label: "Films",
    kind: "media",
    source: "TMDB",
    attribution: "Données et notes TMDB",
    requiresKey: true,
    note: "Nécessite une clé API TMDB gratuite (Paramètres → Catalogues externes).",
  },
  {
    id: "tmdb_tv",
    label: "Séries",
    kind: "media",
    source: "TMDB",
    attribution: "Données et notes TMDB",
    requiresKey: true,
    note: "Nécessite une clé API TMDB gratuite (Paramètres → Catalogues externes).",
  },
  {
    id: "jikan",
    label: "Anime",
    kind: "media",
    source: "Jikan / MyAnimeList",
    attribution: "Données et notes MyAnimeList via l'API publique Jikan",
    requiresKey: false,
    note: "Aucune clé requise. API publique non officielle, soumise à ses limites de débit.",
  },
  {
    id: "openlibrary",
    label: "Livres",
    kind: "book",
    source: "Open Library",
    attribution: "Données et notes Open Library / Internet Archive",
    requiresKey: false,
    note: "Aucune clé requise.",
  },
];

export function isCatalogProvider(value: unknown): value is CatalogProvider {
  return typeof value === "string" && PROVIDER_INFO.some((p) => p.id === value);
}

export function describeProviders(): ProviderInfo[] {
  const tmdbConfigured = getTmdbApiKey().length > 0;
  return PROVIDER_INFO.map((p) => ({
    ...p,
    configured: p.requiresKey ? tmdbConfigured : true,
  }));
}

// ------------------------------------------------------------------- cache
function readCache(key: string): any | null {
  const row = sqlite
    .prepare(`SELECT payload, expires_at FROM external_cache WHERE cache_key = ?`)
    .get(key) as { payload: string; expires_at: string } | undefined;
  if (!row) return null;
  if (row.expires_at <= new Date().toISOString()) {
    sqlite.prepare(`DELETE FROM external_cache WHERE cache_key = ?`).run(key);
    return null;
  }
  try {
    return JSON.parse(row.payload);
  } catch {
    return null;
  }
}

function writeCache(key: string, provider: CatalogProvider, payload: unknown, ttlHours: number): void {
  const now = new Date();
  const expires = new Date(now.getTime() + ttlHours * 3600 * 1000);
  sqlite
    .prepare(
      `INSERT INTO external_cache (cache_key, provider, payload, fetched_at, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload,
         fetched_at = excluded.fetched_at, expires_at = excluded.expires_at`
    )
    .run(key, provider, JSON.stringify(payload), now.toISOString(), expires.toISOString());
  // Nettoyage opportuniste : évite que le cache enfle indéfiniment.
  sqlite.prepare(`DELETE FROM external_cache WHERE expires_at <= ?`).run(now.toISOString());
}

// ------------------------------------------------------------------- réseau
async function fetchJson(url: string): Promise<any> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: "application/json",
        "User-Agent": "PersonalLifeOS/1.0 (local catalog search)",
      },
    });
    if (!res.ok) {
      throw new CatalogError(
        res.status === 401 || res.status === 403
          ? "La source a refusé la requête (clé absente ou invalide)."
          : `La source externe a répondu ${res.status}.`,
        502
      );
    }
    return await res.json();
  } catch (error) {
    if (error instanceof CatalogError) throw error;
    if ((error as any)?.name === "AbortError") {
      throw new CatalogError("La source externe ne répond pas (délai de 8 s dépassé).", 504);
    }
    throw new CatalogError("Impossible de joindre la source externe. Vérifie ta connexion Internet.", 502);
  } finally {
    clearTimeout(timer);
  }
}

// ------------------------------------------------------------------ utilitaires
const stripHtml = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const text = value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text ? text.slice(0, 2000) : null;
};

const round1 = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10) / 10 : null;
};

const yearOf = (value: unknown): number | null => {
  if (typeof value === "number" && value > 1800) return value;
  if (typeof value === "string") {
    const match = value.match(/\d{4}/);
    if (match) return Number(match[0]);
  }
  return null;
};

const durationFromText = (value: unknown): number | null => {
  if (typeof value !== "string") return null;
  const match = value.match(/(\d+)\s*(?:min|minutes?)/i);
  return match ? Number(match[1]) : null;
};

const joinNames = (list: unknown, key: string, limit = 5): string | null => {
  if (!Array.isArray(list)) return null;
  const names = list
    .map((entry: any) => (typeof entry === "string" ? entry : entry?.[key]))
    .filter((v) => typeof v === "string" && v.trim())
    .slice(0, limit);
  return names.length ? names.join(", ") : null;
};

function tmdbUrl(path: string): string {
  const key = getTmdbApiKey();
  if (!key) {
    throw new CatalogError(
      "Aucune clé TMDB configurée. Ajoute une clé API TMDB gratuite dans Paramètres → Catalogues externes, ou utilise Jikan (anime) et Open Library (livres), qui n'en demandent pas.",
      400
    );
  }
  const url = new URL(`https://api.themoviedb.org/3${path}`);
  url.searchParams.set("api_key", key);
  url.searchParams.set("language", "fr-FR");
  return url.toString();
}

// --------------------------------------------------------------------- TMDB
function mapTmdb(provider: "tmdb_movie" | "tmdb_tv", raw: any): CatalogResult {
  const isMovie = provider === "tmdb_movie";
  const id = String(raw.id);
  return {
    provider,
    kind: "media",
    mediaType: isMovie ? "Movie" : "Series",
    externalId: id,
    title: raw.title ?? raw.name ?? "Sans titre",
    originalTitle: raw.original_title ?? raw.original_name ?? null,
    subtitle: null,
    year: yearOf(isMovie ? raw.release_date : raw.first_air_date),
    rating: round1(raw.vote_average),
    ratingScale: 10,
    ratingsCount: typeof raw.vote_count === "number" ? raw.vote_count : null,
    coverUrl: raw.poster_path ? `https://image.tmdb.org/t/p/w342${raw.poster_path}` : null,
    description: stripHtml(raw.overview),
    url: `https://www.themoviedb.org/${isMovie ? "movie" : "tv"}/${id}`,
    genres: joinNames(raw.genres, "name", 4),
    language: raw.original_language ?? null,
    durationMinutes: isMovie && typeof raw.runtime === "number" ? raw.runtime : null,
    seasons: !isMovie && typeof raw.number_of_seasons === "number" ? raw.number_of_seasons : null,
    episodes: !isMovie && typeof raw.number_of_episodes === "number" ? raw.number_of_episodes : null,
    pages: null,
    director: isMovie
      ? joinNames(
          (raw.credits?.crew ?? []).filter((c: any) => c.job === "Director"),
          "name",
          2
        )
      : joinNames(raw.created_by, "name", 2),
    studio: isMovie ? joinNames(raw.production_companies, "name", 2) : joinNames(raw.networks, "name", 2),
    actors: joinNames(raw.credits?.cast, "name", 6),
  };
}

async function searchTmdb(provider: "tmdb_movie" | "tmdb_tv", query: string): Promise<CatalogResult[]> {
  const path = provider === "tmdb_movie" ? "/search/movie" : "/search/tv";
  const url = new URL(tmdbUrl(path));
  url.searchParams.set("query", query);
  url.searchParams.set("include_adult", "false");
  url.searchParams.set("page", "1");
  const data = await fetchJson(url.toString());
  const rows = Array.isArray(data?.results) ? data.results.slice(0, 15) : [];
  return rows.map((row: any) => mapTmdb(provider, row));
}

async function getTmdbItem(provider: "tmdb_movie" | "tmdb_tv", externalId: string): Promise<CatalogResult> {
  const path = provider === "tmdb_movie" ? `/movie/${externalId}` : `/tv/${externalId}`;
  const url = new URL(tmdbUrl(path));
  url.searchParams.set("append_to_response", "credits");
  const raw = await fetchJson(url.toString());
  return mapTmdb(provider, raw);
}

// -------------------------------------------------------------------- Jikan
function mapJikan(raw: any): CatalogResult {
  const id = String(raw.mal_id);
  const year = yearOf(raw.year ?? raw.aired?.prop?.from?.year);
  const episodes = typeof raw.episodes === "number" ? raw.episodes : null;
  return {
    provider: "jikan",
    kind: "media",
    mediaType: "Anime",
    externalId: id,
    title: raw.title_english || raw.title || "Sans titre",
    originalTitle: raw.title_japanese ?? raw.title ?? null,
    subtitle: raw.title_english && raw.title_english !== raw.title ? raw.title : null,
    year,
    rating: round1(raw.score),
    ratingScale: 10,
    ratingsCount: typeof raw.scored_by === "number" ? raw.scored_by : null,
    coverUrl: raw.images?.jpg?.large_image_url ?? raw.images?.jpg?.image_url ?? null,
    description: stripHtml(raw.synopsis),
    url: raw.url ?? `https://myanimelist.net/anime/${id}`,
    genres: joinNames(raw.genres, "name", 4) ?? joinNames(raw.themes, "name", 2),
    language: "ja",
    durationMinutes: durationFromText(raw.duration),
    seasons: null,
    episodes,
    pages: null,
    director: joinNames(raw.producers, "name", 2),
    studio: joinNames(raw.studios, "name", 1),
    actors: null,
  };
}

async function searchJikan(query: string): Promise<CatalogResult[]> {
  const url = new URL("https://api.jikan.moe/v4/anime");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "12");
  url.searchParams.set("sfw", "true");
  const data = await fetchJson(url.toString());
  const rows = Array.isArray(data?.data) ? data.data : [];
  return rows.map(mapJikan);
}

async function getJikanItem(externalId: string): Promise<CatalogResult> {
  const data = await fetchJson(`https://api.jikan.moe/v4/anime/${encodeURIComponent(externalId)}/full`);
  if (!data?.data) throw new CatalogError("Fiche anime introuvable sur la source.", 404);
  return mapJikan(data.data);
}

// --------------------------------------------------------------- Open Library
function mapOpenLibrary(raw: any): CatalogResult {
  const key = typeof raw.key === "string" ? raw.key : "";
  const coverId = raw.cover_i ?? (Array.isArray(raw.covers) ? raw.covers[0] : null);
  return {
    provider: "openlibrary",
    kind: "book",
    externalId: key,
    title: raw.title ?? "Sans titre",
    originalTitle: null,
    subtitle: joinNames(raw.author_name, "", 2),
    year: yearOf(raw.first_publish_year ?? raw.first_publish_date),
    rating: round1(raw.ratings_average),
    ratingScale: 5,
    ratingsCount: typeof raw.ratings_count === "number" ? raw.ratings_count : null,
    coverUrl: coverId ? `https://covers.openlibrary.org/b/id/${coverId}-M.jpg` : null,
    description: stripHtml(raw.description),
    url: key ? `https://openlibrary.org${key}` : "https://openlibrary.org",
    genres: joinNames(raw.subject, "", 4),
    language: Array.isArray(raw.language) ? raw.language[0] : raw.language ?? null,
    durationMinutes: null,
    seasons: null,
    episodes: null,
    pages: typeof raw.number_of_pages_median === "number" ? raw.number_of_pages_median : null,
    director: null,
    studio: null,
    actors: null,
  };
}

async function searchOpenLibrary(query: string): Promise<CatalogResult[]> {
  const url = new URL("https://openlibrary.org/search.json");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", "12");
  url.searchParams.set(
    "fields",
    "key,title,author_name,first_publish_year,cover_i,ratings_average,ratings_count,subject,language,number_of_pages_median"
  );
  const data = await fetchJson(url.toString());
  const rows = Array.isArray(data?.docs) ? data.docs : [];
  return rows.filter((row: any) => typeof row.key === "string" && row.title).map(mapOpenLibrary);
}

async function getOpenLibraryItem(externalId: string): Promise<CatalogResult> {
  if (!externalId.startsWith("/")) throw new CatalogError("Identifiant Open Library invalide.", 400);
  const [workResult, ratingsResult] = await Promise.allSettled([
    fetchJson(`https://openlibrary.org${externalId}.json`),
    fetchJson(`https://openlibrary.org${externalId}/ratings.json`),
  ]);
  if (workResult.status !== "fulfilled") throw workResult.reason;
  const work = workResult.value ?? {};
  const result = mapOpenLibrary({ ...work, key: externalId });
  if (ratingsResult.status === "fulfilled") {
    const summary = ratingsResult.value?.summary;
    result.rating = round1(summary?.average);
    result.ratingsCount = typeof summary?.count === "number" ? summary.count : null;
  }
  return result;
}

// ------------------------------------------------------------------ recherche
const normalizeQuery = (query: string) => query.trim().replace(/\s+/g, " ").toLowerCase();

export async function searchCatalog(provider: CatalogProvider, rawQuery: string): Promise<CatalogResult[]> {
  const query = rawQuery.trim().replace(/\s+/g, " ");
  if (query.length < 2) throw new CatalogError("Saisis au moins 2 caractères.", 400);
  if (query.length > 120) throw new CatalogError("Recherche trop longue (120 caractères maximum).", 400);

  const cacheKey = `search:${provider}:${normalizeQuery(query)}`;
  const cached = readCache(cacheKey);
  if (cached) return cached as CatalogResult[];

  let results: CatalogResult[];
  if (provider === "tmdb_movie" || provider === "tmdb_tv") results = await searchTmdb(provider, query);
  else if (provider === "jikan") results = await searchJikan(query);
  else results = await searchOpenLibrary(query);

  writeCache(cacheKey, provider, results, 24);
  return results;
}

export async function getCatalogItem(provider: CatalogProvider, externalId: string): Promise<CatalogResult> {
  const id = String(externalId).trim();
  if (!id) throw new CatalogError("Identifiant externe manquant.", 400);
  const cacheKey = `item:${provider}:${id}`;
  const cached = readCache(cacheKey);
  if (cached) return cached as CatalogResult;

  let item: CatalogResult;
  if (provider === "tmdb_movie" || provider === "tmdb_tv") {
    if (!/^\d+$/.test(id)) throw new CatalogError("Identifiant TMDB invalide.", 400);
    item = await getTmdbItem(provider, id);
  } else if (provider === "jikan") {
    if (!/^\d+$/.test(id)) throw new CatalogError("Identifiant Jikan invalide.", 400);
    item = await getJikanItem(id);
  } else {
    item = await getOpenLibraryItem(id);
  }
  writeCache(cacheKey, provider, item, 24 * 7);
  return item;
}

// ------------------------------------------------------------------- import
export interface ImportResult {
  created: boolean;
  kind: CatalogKind;
  item: any;
  library: any;
}

export async function importCatalogItem(provider: CatalogProvider, externalId: string): Promise<ImportResult> {
  const id = String(externalId).trim();
  const table = provider === "openlibrary" ? "books" : "media_items";
  const existing = sqlite
    .prepare(`SELECT * FROM ${table} WHERE external_source = ? AND external_id = ?`)
    .get(provider, id) as any | undefined;
  if (existing) {
    const libraryTable = provider === "openlibrary" ? "user_books" : "user_media";
    const libraryKey = provider === "openlibrary" ? "book_id" : "media_item_id";
    const library = sqlite.prepare(`SELECT * FROM ${libraryTable} WHERE ${libraryKey} = ?`).get(existing.id);
    return { created: false, kind: provider === "openlibrary" ? "book" : "media", item: existing, library };
  }

  const item = await getCatalogItem(provider, id);
  const now = new Date().toISOString();

  if (item.kind === "book") {
    const info = sqlite
      .prepare(
        `INSERT INTO books (title, original_title, author, original_language, edition_language, genre, year, pages, isbn,
          description, external_source, external_id, external_url, external_rating, external_ratings_count, cover_url,
          overview, last_synced_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        item.title,
        item.originalTitle,
        item.subtitle,
        item.language,
        null,
        item.genres,
        item.year,
        item.pages,
        null,
        item.description,
        provider,
        id,
        item.url,
        item.rating,
        item.ratingsCount,
        item.coverUrl,
        item.description,
        now,
        now
      );
    const bookId = Number(info.lastInsertRowid);
    const libraryInfo = sqlite
      .prepare(
        `INSERT INTO user_books (book_id, status, current_page, personal_rating, favorite, created_at, updated_at)
         VALUES (?, 'ToRead', 0, NULL, 0, ?, ?)`
      )
      .run(bookId, now, now);
    return {
      created: true,
      kind: "book",
      item: sqlite.prepare(`SELECT * FROM books WHERE id = ?`).get(bookId),
      library: sqlite.prepare(`SELECT * FROM user_books WHERE id = ?`).get(libraryInfo.lastInsertRowid),
    };
  }

  const info = sqlite
    .prepare(
      `INSERT INTO media_items (type, title, original_title, year, genres, language, duration_minutes, seasons_count,
        episodes_count, director, studio, actors, public_rating, external_source, external_id, external_url,
        external_rating, external_ratings_count, cover_url, overview, last_synced_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      item.mediaType ?? "Movie",
      item.title,
      item.originalTitle,
      item.year,
      item.genres,
      item.language,
      item.durationMinutes,
      item.seasons,
      item.episodes,
      item.director,
      item.studio,
      item.actors,
      item.rating,
      provider,
      id,
      item.url,
      item.rating,
      item.ratingsCount,
      item.coverUrl,
      item.description,
      now,
      now
    );
  const mediaId = Number(info.lastInsertRowid);
  const libraryInfo = sqlite
    .prepare(
      `INSERT INTO user_media (media_item_id, status, favorite, current_season, current_episode, created_at, updated_at)
       VALUES (?, 'Watchlist', 0, NULL, NULL, ?, ?)`
    )
    .run(mediaId, now, now);
  return {
    created: true,
    kind: "media",
    item: sqlite.prepare(`SELECT * FROM media_items WHERE id = ?`).get(mediaId),
    library: sqlite.prepare(`SELECT * FROM user_media WHERE id = ?`).get(libraryInfo.lastInsertRowid),
  };
}
