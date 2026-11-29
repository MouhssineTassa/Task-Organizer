import { Router } from "express";
import { z } from "zod";
import {
  CatalogError,
  describeProviders,
  getCatalogItem,
  importCatalogItem,
  isCatalogProvider,
  searchCatalog,
} from "../services/externalCatalog";

/**
 * CATALOGUES EXTERNES (MVP7)
 * Toutes les routes sont derrière l'authentification et le CSRF existants.
 * Aucune requête réseau au chargement : seulement sur action explicite.
 * L'import est une écriture locale (catalogue + bibliothèque), jamais une
 * synchronisation silencieuse : l'utilisateur choisit l'élément à importer.
 */
const router = Router();

router.get("/providers", (_req, res) => {
  res.json({ providers: describeProviders() });
});

const searchSchema = z.object({
  provider: z.string().min(1),
  q: z.string().min(2).max(120),
});

router.get("/search", async (req, res) => {
  const parsed = searchSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Recherche invalide (2 à 120 caractères)." });
  if (!isCatalogProvider(parsed.data.provider)) return res.status(400).json({ error: "Source inconnue." });
  try {
    const results = await searchCatalog(parsed.data.provider, parsed.data.q);
    res.json({ provider: parsed.data.provider, query: parsed.data.q, results });
  } catch (error) {
    if (error instanceof CatalogError) return res.status(error.status).json({ error: error.message });
    console.error(error);
    res.status(500).json({ error: "Erreur interne pendant la recherche externe." });
  }
});

router.get("/item", async (req, res) => {
  const provider = String(req.query.provider ?? "");
  const externalId = String(req.query.id ?? "");
  if (!isCatalogProvider(provider) || !externalId) {
    return res.status(400).json({ error: "Source ou identifiant manquant." });
  }
  try {
    const item = await getCatalogItem(provider, externalId);
    res.json({ item });
  } catch (error) {
    if (error instanceof CatalogError) return res.status(error.status).json({ error: error.message });
    console.error(error);
    res.status(500).json({ error: "Erreur interne pendant la lecture de la fiche." });
  }
});

const importSchema = z.object({
  provider: z.string().min(1),
  externalId: z.string().min(1),
});

router.post("/import", async (req, res) => {
  const parsed = importSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Import invalide." });
  if (!isCatalogProvider(parsed.data.provider)) return res.status(400).json({ error: "Source inconnue." });
  try {
    const result = await importCatalogItem(parsed.data.provider, parsed.data.externalId);
    res.status(result.created ? 201 : 200).json(result);
  } catch (error) {
    if (error instanceof CatalogError) return res.status(error.status).json({ error: error.message });
    console.error(error);
    res.status(500).json({ error: "Erreur interne pendant l'import." });
  }
});

export default router;
