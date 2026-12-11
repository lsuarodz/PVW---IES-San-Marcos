import { Ingredient, IngredientProviderPrice, Menu, Provider, Recipe } from '../types';
import { calculateMenuTotalCost, calculateRecipeTotalCost } from './calculations';

export interface AnalyzedInvoiceLine {
  lineId: string;
  originalDescription: string;
  normalizedName: string;
  quantity: number;
  packFormat: string;
  lineNetTotal: number;
  unitBase: 'kg' | 'L' | 'ud';
  baseUnitsTotal: number;
  netUnitPrice: number;
  isAmbiguous: boolean;
  ambiguityReason: string;
  isLikelyNonIngredient: boolean;
}

export interface AnalyzedInvoice {
  isValidInvoice: boolean;
  documentWarning: string;
  providerName: string;
  providerTaxId: string;
  invoiceNumber: string;
  invoiceDate: string;
  taxRegimeDetected: string;
  items: AnalyzedInvoiceLine[];
}

const STOPWORDS = new Set([
  'de', 'del', 'la', 'las', 'el', 'los', 'en', 'con', 'sin', 'por', 'para', 'al', 'y', 'o', 'un', 'una',
  'saco', 'caja', 'bandeja', 'garrafa', 'botella', 'pack', 'brik', 'brick', 'bolsa', 'paquete', 'lata',
  'bote', 'tarro', 'carton', 'cubo', 'bloque', 'placa', 'envase', 'und', 'uds', 'ud', 'unidad', 'unidades',
  'kg', 'kilo', 'kilos', 'gr', 'g', 'gramos', 'l', 'lt', 'litro', 'litros', 'ml', 'cl', 'cc',
  'sl', 's.l', 's.l.', 'sa', 's.a', 's.a.', 'slu', 's.l.u', 's.l.u.', 'cb', 'coop', 'hermanos', 'distribuciones', 'comercial', 'alimentacion'
]);

export function normalizeText(text: string): string {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(text: string): string[] {
  const norm = normalizeText(text);
  if (!norm) return [];
  return norm
    .split(' ')
    .filter(token => token.length > 1 && !STOPWORDS.has(token) && !/^\d+$/.test(token));
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  const matrix: number[][] = Array.from({ length: b.length + 1 }, (_, i) => [i]);
  for (let j = 0; j <= a.length; j++) {
    matrix[0][j] = j;
  }
  for (let i = 1; i <= b.length; i++) {
    for (let j = 1; j <= a.length; j++) {
      if (b[i - 1] === a[j - 1]) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j - 1] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j] + 1
        );
      }
    }
  }
  return matrix[b.length][a.length];
}

export function computeNameSimilarity(query: string, candidate: string): number {
  const normA = normalizeText(query);
  const normB = normalizeText(candidate);
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;

  // Substring strong bonus
  let substringScore = 0;
  if (normB.includes(normA) || normA.includes(normB)) {
    const minLen = Math.min(normA.length, normB.length);
    const maxLen = Math.max(normA.length, normB.length);
    substringScore = 0.72 + 0.23 * (minLen / maxLen);
  }

  // Token overlap (Dice + fuzzy prefix/edit matching per token)
  const tokensA = tokenize(query);
  const tokensB = tokenize(candidate);
  let tokenScore = 0;

  if (tokensA.length > 0 && tokensB.length > 0) {
    let matchedA = 0;
    for (const ta of tokensA) {
      let bestTokenMatch = 0;
      for (const tb of tokensB) {
        if (ta === tb) {
          bestTokenMatch = 1;
          break;
        }
        if (ta.length >= 4 && tb.length >= 4 && (ta.startsWith(tb) || tb.startsWith(ta))) {
          bestTokenMatch = Math.max(bestTokenMatch, 0.85);
        } else if (ta.length >= 4 && tb.length >= 4) {
          const dist = levenshtein(ta, tb);
          const maxL = Math.max(ta.length, tb.length);
          const sim = 1 - dist / maxL;
          if (sim >= 0.72) {
            bestTokenMatch = Math.max(bestTokenMatch, sim * 0.9);
          }
        }
      }
      matchedA += bestTokenMatch;
    }

    let matchedB = 0;
    for (const tb of tokensB) {
      let bestTokenMatch = 0;
      for (const ta of tokensA) {
        if (ta === tb) {
          bestTokenMatch = 1;
          break;
        }
        if (ta.length >= 4 && tb.length >= 4 && (ta.startsWith(tb) || tb.startsWith(ta))) {
          bestTokenMatch = Math.max(bestTokenMatch, 0.85);
        } else if (ta.length >= 4 && tb.length >= 4) {
          const dist = levenshtein(ta, tb);
          const maxL = Math.max(ta.length, tb.length);
          const sim = 1 - dist / maxL;
          if (sim >= 0.72) {
            bestTokenMatch = Math.max(bestTokenMatch, sim * 0.9);
          }
        }
      }
      matchedB += bestTokenMatch;
    }

    const precision = matchedA / tokensA.length;
    const recall = matchedB / tokensB.length;
    if (precision + recall > 0) {
      tokenScore = (2 * precision * recall) / (precision + recall);
    }
  }

  // Normalized Levenshtein
  const maxLen = Math.max(normA.length, normB.length);
  const editScore = Math.max(0, 1 - levenshtein(normA, normB) / maxLen);

  return Math.max(substringScore, tokenScore * 0.95, editScore * 0.85);
}

export interface ProviderMatchResult {
  provider: Provider | null;
  score: number;
}

export function matchProvider(detectedName: string, providers: Provider[]): ProviderMatchResult {
  if (!detectedName || !providers.length) return { provider: null, score: 0 };

  let best: Provider | null = null;
  let bestScore = 0;

  for (const p of providers) {
    const score = computeNameSimilarity(detectedName, p.name);
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }

  if (best && bestScore >= 0.55) {
    return { provider: best, score: bestScore };
  }
  return { provider: null, score: bestScore };
}

export interface IngredientMatchResult {
  ingredient: Ingredient | null;
  score: number;
  suggestions: Array<{ ingredient: Ingredient; score: number }>;
}

export function matchIngredient(
  normalizedName: string,
  originalDescription: string,
  ingredients: Ingredient[]
): IngredientMatchResult {
  if (!ingredients.length) {
    return { ingredient: null, score: 0, suggestions: [] };
  }

  const scored = ingredients
    .map(ing => {
      const scoreNorm = computeNameSimilarity(normalizedName, ing.nameES);
      const scoreOrig = computeNameSimilarity(originalDescription, ing.nameES);
      const scoreEN = ing.nameEN ? computeNameSimilarity(normalizedName, ing.nameEN) * 0.9 : 0;
      const score = Math.max(scoreNorm, scoreOrig * 0.95, scoreEN);
      return { ingredient: ing, score };
    })
    .filter(item => item.score > 0.25)
    .sort((a, b) => b.score - a.score);

  const top = scored[0] || null;
  const matched = top && top.score >= 0.52 ? top.ingredient : null;

  return {
    ingredient: matched,
    score: top ? top.score : 0,
    suggestions: scored.slice(0, 6)
  };
}

/**
 * Devuelve la lista efectiva de precios por proveedor de un ingrediente,
 * garantizando compatibilidad hacia atrás con ingredientes heredados de un solo proveedor.
 */
export function getEffectiveProviderPrices(ingredient: Ingredient): IngredientProviderPrice[] {
  const existing = Array.isArray(ingredient.providerPrices)
    ? ingredient.providerPrices.filter(p => p && p.providerName && Number.isFinite(Number(p.netPrice)))
    : [];

  if (existing.length > 0) {
    return existing;
  }

  if (ingredient.provider && ingredient.provider.trim()) {
    const baseNetPrice =
      typeof ingredient.purchasePrice === 'number' && !isNaN(ingredient.purchasePrice)
        ? ingredient.purchasePrice
        : ingredient.costPerUnit || 0;

    return [
      {
        providerName: ingredient.provider.trim(),
        netPrice: Number(baseNetPrice.toFixed(4)),
        purchaseFormat: ingredient.purchaseFormat || undefined,
        updatedAt: ingredient.updatedAt || ingredient.createdAt || new Date().toISOString()
      }
    ];
  }

  return [];
}

/**
 * Calcula el coste real por unidad aplicando merma:
 * costPerUnit = netPrice / (1 - safeWaste / 100)
 */
export function calculateRealCostWithWaste(netPrice: number, wastePercentage?: number): number {
  const safePrice = Number.isFinite(netPrice) && netPrice >= 0 ? netPrice : 0;
  const safeWaste = Math.min(Math.max(Number(wastePercentage) || 0, 0), 99);
  return Number((safePrice / (1 - safeWaste / 100)).toFixed(4));
}

export interface UpsertProviderPriceInput {
  providerId?: string;
  providerName: string;
  netPrice: number;
  purchaseFormat?: string;
  unit?: string;
  setAsActive: boolean;
  updatedAt?: string;
}

/**
 * Actualiza o añade el precio de un proveedor en un ingrediente SIN historial:
 * - Si el proveedor ya existía en `providerPrices`, sobrescribe directamente su precio y fecha.
 * - Si es un proveedor nuevo para el ingrediente, lo añade al array (conservando también el proveedor heredado si existía).
 * - Si `setAsActive` es true, actualiza además `provider`, `purchasePrice`, `costPerUnit` (y opcionalmente `unit` / `purchaseFormat`)
 *   para que los escandallos recalculen automáticamente.
 */
export function upsertIngredientProviderPrice(
  ingredient: Ingredient,
  input: UpsertProviderPriceInput
): { updatedIngredient: Ingredient; addedNewProviderLink: boolean } {
  const nowIso = input.updatedAt || new Date().toISOString();
  const cleanProviderName = input.providerName.trim();
  const cleanNetPrice = Number(Math.max(0, Number(input.netPrice) || 0).toFixed(4));
  const currentList = getEffectiveProviderPrices(ingredient).map(item => ({ ...item }));

  const normTarget = normalizeText(cleanProviderName);
  const existingIdx = currentList.findIndex(entry => {
    if (input.providerId && entry.providerId && entry.providerId === input.providerId) return true;
    return normalizeText(entry.providerName) === normTarget;
  });

  const newEntry: IngredientProviderPrice = {
    ...(input.providerId ? { providerId: input.providerId } : {}),
    providerName: cleanProviderName,
    netPrice: cleanNetPrice,
    ...(input.purchaseFormat ? { purchaseFormat: input.purchaseFormat } : {}),
    updatedAt: nowIso
  };

  let addedNewProviderLink = false;
  if (existingIdx >= 0) {
    // Sobrescribir directamente sin mantener historial
    currentList[existingIdx] = {
      ...currentList[existingIdx],
      ...newEntry,
      purchaseFormat: input.purchaseFormat || currentList[existingIdx].purchaseFormat
    };
    if (!currentList[existingIdx].purchaseFormat) {
      delete currentList[existingIdx].purchaseFormat;
    }
  } else {
    currentList.push(newEntry);
    addedNewProviderLink = true;
  }

  const nextUnit = input.unit || ingredient.unit || 'kg';
  const nextWaste = Math.min(Math.max(Number(ingredient.wastePercentage) || 0, 0), 99);

  const shouldSetActive = input.setAsActive || !ingredient.provider || normalizeText(ingredient.provider) === normTarget;

  const updatedIngredient: Ingredient = {
    ...ingredient,
    unit: nextUnit,
    providerPrices: currentList,
    updatedAt: nowIso,
    ...(shouldSetActive
      ? {
          provider: cleanProviderName,
          purchasePrice: cleanNetPrice,
          costPerUnit: calculateRealCostWithWaste(cleanNetPrice, nextWaste),
          ...(input.purchaseFormat ? { purchaseFormat: input.purchaseFormat } : {})
        }
      : {})
  };

  return { updatedIngredient, addedNewProviderLink };
}

/**
 * Limpia un objeto Ingredient para guardarlo en Firestore sin propiedades undefined ni exceder el esquema.
 */
export function sanitizeIngredientForFirestore(ingredient: Ingredient): Record<string, any> {
  const cleanProviderPrices = (ingredient.providerPrices || []).map(pp => {
    const cleanEntry: Record<string, any> = {
      providerName: String(pp.providerName || '').trim(),
      netPrice: Number(pp.netPrice) || 0,
      updatedAt: pp.updatedAt || new Date().toISOString()
    };
    if (pp.providerId) cleanEntry.providerId = pp.providerId;
    if (pp.purchaseFormat && pp.purchaseFormat.trim()) {
      cleanEntry.purchaseFormat = pp.purchaseFormat.trim().slice(0, 150);
    }
    return cleanEntry;
  });

  const payload: Record<string, any> = {
    nameES: String(ingredient.nameES || '').trim().slice(0, 100),
    nameEN: String(ingredient.nameEN || '').trim().slice(0, 100),
    provider: String(ingredient.provider || '').trim().slice(0, 150),
    unit: ingredient.unit || 'kg',
    purchasePrice: Number(ingredient.purchasePrice ?? ingredient.costPerUnit ?? 0),
    wastePercentage: Math.min(Math.max(Number(ingredient.wastePercentage) || 0, 0), 99),
    costPerUnit: Number(ingredient.costPerUnit || 0),
    allergens: Array.isArray(ingredient.allergens) ? ingredient.allergens : [],
    createdBy: ingredient.createdBy || 'Sistema',
    createdAt: ingredient.createdAt || new Date().toISOString(),
    updatedAt: ingredient.updatedAt || new Date().toISOString()
  };

  if (cleanProviderPrices.length > 0) {
    payload.providerPrices = cleanProviderPrices.slice(0, 50);
  }
  if (ingredient.purchaseFormat && ingredient.purchaseFormat.trim()) {
    payload.purchaseFormat = ingredient.purchaseFormat.trim().slice(0, 150);
  }
  if (typeof ingredient.weightPerUnit === 'number' && !isNaN(ingredient.weightPerUnit) && ingredient.weightPerUnit > 0) {
    payload.weightPerUnit = ingredient.weightPerUnit;
  }
  if (typeof ingredient.formatPrice === 'number' && !isNaN(ingredient.formatPrice) && ingredient.formatPrice > 0) {
    payload.formatPrice = ingredient.formatPrice;
  }

  return payload;
}

/**
 * Recalcula los costes totales (`totalCost`) de todas las recetas/elaborados y menús afectados
 * tras un cambio de precio de ingredientes (incluyendo elaborados anidados en varios niveles).
 */
export function computeAffectedRecipeAndMenuUpdates(
  updatedIngredientsList: Ingredient[],
  allRecipes: Recipe[],
  allMenus: Menu[]
): {
  recipeUpdates: Array<{ id: string; totalCost: number }>;
  menuUpdates: Array<{ id: string; totalCost: number }>;
} {
  // Clonamos las recetas en memoria y ejecutamos 3 pasadas para propagar cambios desde elaborados -> platos -> sub-elaborados
  let workingRecipes = allRecipes.map(r => ({ ...r }));

  for (let pass = 0; pass < 3; pass++) {
    let anyChange = false;
    workingRecipes = workingRecipes.map(recipe => {
      if (!recipe.ingredients || recipe.ingredients.length === 0) return recipe;
      const computed = calculateRecipeTotalCost(recipe.ingredients, updatedIngredientsList, workingRecipes);
      if (Number.isFinite(computed) && Math.abs(computed - (recipe.totalCost || 0)) > 0.005) {
        anyChange = true;
        return { ...recipe, totalCost: computed };
      }
      return recipe;
    });
    if (!anyChange) break;
  }

  const recipeUpdates: Array<{ id: string; totalCost: number }> = [];
  for (let i = 0; i < allRecipes.length; i++) {
    const orig = allRecipes[i];
    const next = workingRecipes[i];
    if (Math.abs((next.totalCost || 0) - (orig.totalCost || 0)) > 0.005) {
      recipeUpdates.push({ id: orig.id, totalCost: next.totalCost });
    }
  }

  const menuUpdates: Array<{ id: string; totalCost: number }> = [];
  if (recipeUpdates.length > 0 && allMenus.length > 0) {
    for (const menu of allMenus) {
      if (!menu.recipes || menu.recipes.length === 0) continue;
      const computed = calculateMenuTotalCost(menu.recipes, workingRecipes, menu.extraConcepts || []);
      if (Number.isFinite(computed) && Math.abs(computed - (menu.totalCost || 0)) > 0.005) {
        menuUpdates.push({ id: menu.id, totalCost: computed });
      }
    }
  }

  return { recipeUpdates, menuUpdates };
}
