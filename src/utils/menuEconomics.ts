import { Client, Ingredient, Menu, Recipe, RecipeIngredient } from '../types';

export interface EconomicIngredientLine {
  id: string;
  name: string;
  quantity: number; // Cantidad proporcional por 1 ración del plato
  unit: string;
  unitCost: number; // Coste real por unidad (€/kg, €/L, €/ud)
}

export interface EconomicSubRecipeNode {
  id: string;
  recipeId: string;
  name: string;
  quantityUsed: number; // Cantidad de esta subreceta usada por 1 ración del plato padre
  unitUsed: string; // 'kg' | 'L' | 'ud' | 'rac.'
  depth: number; // 1 = subreceta directa, 2+ = subreceta anidada
  ingredients: EconomicIngredientLine[];
  subRecipes: EconomicSubRecipeNode[];
  // Respaldo solo si la subreceta no tiene ingredientes registrados en BD pero sí coste manual
  fallbackCostPerPortion?: number;
}

export interface EconomicDishItem {
  id: string;
  sourceId: string;
  isExtraConcept: boolean;
  name: string;
  category: string;
  basePortions: number; // Raciones originales de la ficha técnica (solo referencia)
  directIngredients: EconomicIngredientLine[];
  subRecipes: EconomicSubRecipeNode[];
  // Si es un concepto extra o una receta sin ingredientes detallados, permite coste directo editable
  manualBaseCost: number;
  pvpFinal: number; // PVP con impuestos por ración (€)
  taxRate: number; // Porcentaje de impuesto (ej. 7 para 7% IGIC)
}

export interface EconomicReportState {
  menuId: string;
  institutionHeader: string;
  reportTitle: string;
  menuName: string;
  menuTypeLabel: string;
  reportDate: string;
  eventInfo: string;
  servicesLabel: string;
  observations: string;
  taxLabel: string; // 'IGIC' o 'IVA'
  globalTaxRate: number; // Por defecto 7 (%)
  menuPvpFinal: number; // PVP global del menú (IGIC incluido)
  useSumOfDishPvps: boolean; // Si true, el PVP global del menú se suma desde los platos
  dishes: EconomicDishItem[];
}

export interface ComputedDishMetrics {
  directCost: number;
  subRecipesCost: number;
  totalCost: number;
  pvpNet: number;
  taxAmount: number;
  pvpFinal: number;
  foodCostPct: number | null; // null si pvpNet <= 0
  contributionMarginEur: number;
  contributionMarginPct: number | null;
  weightOnMenuCostPct: number;
}

export interface ComputedReportSummary {
  totalCost: number;
  pvpNet: number;
  taxAmount: number;
  pvpFinal: number;
  globalFoodCostPct: number | null;
  totalMarginEur: number;
  totalMarginPct: number | null;
  dishMetricsMap: Record<string, ComputedDishMetrics>;
  sumDishPvpFinal: number;
  sumDishPvpNet: number;
  sumDishTax: number;
}

const MENU_TYPE_LABELS: Record<Menu['type'], string> = {
  brunch: 'Menú Brunch',
  cocktail: 'Menú Cóctel',
  navidad: 'Menú Navidad Solidario',
  coffee: 'Coffee Break',
  cafeteria: 'Cafetería',
  pedagogico: 'Menú Pedagógico'
};

const RECIPE_CATEGORY_LABELS: Record<string, string> = {
  plato: 'Plato',
  elaborado: 'Elaborado',
  bebida: 'Bebida'
};

let uidCounter = 0;
function nextUid(prefix: string): string {
  uidCounter += 1;
  return `${prefix}-${uidCounter}`;
}

/**
 * Resuelve recursivamente los ingredientes directos y subrecetas anidadas de una receta,
 * escalando todas las cantidades proporcionalmente mediante `scaleFactor`.
 */
function resolveRecipeTree(
  recipe: Recipe,
  scaleFactor: number,
  allIngredients: Ingredient[],
  allRecipes: Recipe[],
  depth: number,
  visited: Set<string>
): { directIngredients: EconomicIngredientLine[]; subRecipes: EconomicSubRecipeNode[] } {
  const directIngredients: EconomicIngredientLine[] = [];
  const subRecipes: EconomicSubRecipeNode[] = [];

  const recipeIngredients: RecipeIngredient[] = Array.isArray(recipe.ingredients)
    ? recipe.ingredients
    : [];

  for (const ri of recipeIngredients) {
    if (!ri || !ri.ingredientId) continue;
    const rawQty = Number(ri.quantity) || 0;
    if (rawQty <= 0) continue;

    const scaledQty = rawQty * scaleFactor;

    // 1. Comprobar si es un ingrediente directo del catálogo
    const ing = allIngredients.find(i => i.id === ri.ingredientId);
    if (ing) {
      const unitCost =
        typeof ing.costPerUnit === 'number' && Number.isFinite(ing.costPerUnit)
          ? ing.costPerUnit
          : Number(ing.purchasePrice) || 0;

      directIngredients.push({
        id: nextUid('ing'),
        name: ing.nameES || 'Ingrediente sin nombre',
        quantity: Number(scaledQty.toFixed(4)),
        unit: ing.unit || 'kg',
        unitCost: Number(unitCost.toFixed(4))
      });
      continue;
    }

    // 2. Comprobar si es una subreceta / elaborado (resolución recursiva con control de ciclos)
    const subRecipe = allRecipes.find(r => r.id === ri.ingredientId);
    if (subRecipe && !visited.has(subRecipe.id)) {
      const nextVisited = new Set(visited);
      nextVisited.add(subRecipe.id);

      let subBaseYield = 1;
      let unitUsed = subRecipe.yieldUnit || 'kg';

      if (ri.usePortions && subRecipe.portions && Number(subRecipe.portions) > 0) {
        subBaseYield = Number(subRecipe.portions);
        unitUsed = 'rac.';
      } else if (subRecipe.yieldQuantity && Number(subRecipe.yieldQuantity) > 0) {
        subBaseYield = Number(subRecipe.yieldQuantity);
        unitUsed = subRecipe.yieldUnit || 'kg';
      }

      const nestedScaleFactor = scaledQty / subBaseYield;

      const resolvedChild = resolveRecipeTree(
        subRecipe,
        nestedScaleFactor,
        allIngredients,
        allRecipes,
        depth + 1,
        nextVisited
      );

      const hasNestedContent =
        resolvedChild.directIngredients.length > 0 || resolvedChild.subRecipes.length > 0;

      // Si la subreceta no tiene ingredientes cargados en BD pero tiene totalCost guardado, preservar coste proporcional
      const fallbackCost =
        !hasNestedContent && typeof subRecipe.totalCost === 'number' && subRecipe.totalCost > 0
          ? Number((subRecipe.totalCost * nestedScaleFactor).toFixed(4))
          : undefined;

      subRecipes.push({
        id: nextUid('sub'),
        recipeId: subRecipe.id,
        name: subRecipe.nameES || 'Subreceta',
        quantityUsed: Number(scaledQty.toFixed(4)),
        unitUsed,
        depth,
        ingredients: resolvedChild.directIngredients,
        subRecipes: resolvedChild.subRecipes,
        fallbackCostPerPortion: fallbackCost
      });
    }
  }

  return { directIngredients, subRecipes };
}

/**
 * Construye el estado inicial completo del Informe Económico de un Menú a partir de Firestore.
 */
export function buildMenuEconomicReport(
  menu: Menu,
  allRecipes: Recipe[],
  allIngredients: Ingredient[],
  allClients: Client[]
): EconomicReportState {
  uidCounter = 0;

  const client = menu.clientId ? allClients.find(c => c.id === menu.clientId) : undefined;
  const eventParts: string[] = [];
  if (menu.eventDate) eventParts.push(menu.eventDate);
  if (menu.eventPlace) eventParts.push(menu.eventPlace);
  if (client?.name) eventParts.push(client.name);

  const dishes: EconomicDishItem[] = [];
  const defaultTaxRate = 7; // 7% IGIC por defecto (Canarias)

  // 1. Recetas/Platos incluidos en el menú
  (menu.recipes || []).forEach(recipeId => {
    const recipe = allRecipes.find(r => r.id === recipeId);
    if (!recipe) return;

    const isElaborado = recipe.type === 'elaborado';
    const basePortions = isElaborado
      ? recipe.yieldQuantity && Number(recipe.yieldQuantity) > 0
        ? Number(recipe.yieldQuantity)
        : 1
      : recipe.portions && Number(recipe.portions) > 0
      ? Number(recipe.portions)
      : 1;

    // Factor por 1 ración del plato
    const scalePerPortion = 1 / basePortions;
    const visited = new Set<string>([recipe.id]);

    const { directIngredients, subRecipes } = resolveRecipeTree(
      recipe,
      scalePerPortion,
      allIngredients,
      allRecipes,
      1,
      visited
    );

    const hasBreakdown = directIngredients.length > 0 || subRecipes.length > 0;
    const fallbackCost =
      !hasBreakdown && typeof recipe.totalCost === 'number' && recipe.totalCost > 0
        ? Number((recipe.totalCost * scalePerPortion).toFixed(4))
        : 0;

    dishes.push({
      id: nextUid('dish'),
      sourceId: recipe.id,
      isExtraConcept: false,
      name: recipe.nameES || 'Plato sin nombre',
      category: RECIPE_CATEGORY_LABELS[recipe.type || 'plato'] || 'Plato',
      basePortions,
      directIngredients,
      subRecipes,
      manualBaseCost: fallbackCost,
      pvpFinal: 0, // Sin PVP individual en BD: listo para editar o distribuir
      taxRate: defaultTaxRate
    });
  });

  // 2. Conceptos extra económicos del menú (si existen)
  (menu.extraConcepts || []).forEach((concept, idx) => {
    if (!concept || !concept.name) return;
    const cost = Number(concept.cost) || 0;
    dishes.push({
      id: nextUid(`extra-${idx}`),
      sourceId: `extra-${idx}`,
      isExtraConcept: true,
      name: concept.name,
      category: 'Concepto extra',
      basePortions: 1,
      directIngredients: [],
      subRecipes: [],
      manualBaseCost: Number(cost.toFixed(4)),
      pvpFinal: 0,
      taxRate: defaultTaxRate
    });
  });

  const todayStr = new Date().toLocaleDateString('es-ES', {
    day: '2-digit',
    month: 'long',
    year: 'numeric'
  });

  const dishCount = dishes.filter(d => !d.isExtraConcept).length;
  const dinersText =
    menu.diners && Number(menu.diners) > 0
      ? `${dishCount} ${dishCount === 1 ? 'plato' : 'platos'} · ${menu.diners} comensales`
      : `${dishCount} ${dishCount === 1 ? 'plato' : 'platos'} · Cálculo por 1 ración`;

  const initialMenuPvp =
    typeof menu.price === 'number' && Number.isFinite(menu.price) && menu.price > 0
      ? Number(menu.price.toFixed(2))
      : 0;

  return {
    menuId: menu.id,
    institutionHeader: 'Departamento de Hostelería y Turismo · Análisis Financiero',
    reportTitle: 'Informe de Análisis Económico de Menú',
    menuName: menu.nameES || 'Menú sin título',
    menuTypeLabel: MENU_TYPE_LABELS[menu.type] || 'Menú',
    reportDate: todayStr,
    eventInfo: eventParts.join(' · ') || 'Análisis de costes y rentabilidad por servicio',
    servicesLabel: dinersText,
    observations:
      'Documento financiero editable para control de costes de materia prima, escandallos y fijación de precios de venta (PVP). Los porcentajes de Food Cost y Margen de Contribución se calculan sobre la base imponible (PVP sin impuestos).',
    taxLabel: 'IGIC',
    globalTaxRate: defaultTaxRate,
    menuPvpFinal: initialMenuPvp,
    useSumOfDishPvps: false,
    dishes
  };
}

/**
 * Calcula recursivamente el coste total de un nodo de subreceta (sus ingredientes + subrecetas hijas).
 */
export function computeSubRecipeCost(node: EconomicSubRecipeNode): number {
  const ownIngredientsCost = node.ingredients.reduce(
    (sum, item) => sum + (Number(item.quantity) || 0) * (Number(item.unitCost) || 0),
    0
  );
  const nestedSubCost = node.subRecipes.reduce((sum, child) => sum + computeSubRecipeCost(child), 0);
  const computed = ownIngredientsCost + nestedSubCost;

  if (
    node.ingredients.length === 0 &&
    node.subRecipes.length === 0 &&
    typeof node.fallbackCostPerPortion === 'number'
  ) {
    return Math.max(0, node.fallbackCostPerPortion);
  }
  return Math.max(0, computed);
}

/**
 * Calcula todos los costes, bases imponibles, impuestos, Food Cost % y márgenes del informe completo.
 */
export function computeReportSummary(report: EconomicReportState): ComputedReportSummary {
  const rawDishCosts: Record<string, { directCost: number; subRecipesCost: number; totalCost: number }> = {};
  let totalCost = 0;

  for (const dish of report.dishes) {
    const directCost = dish.directIngredients.reduce(
      (sum, item) => sum + (Number(item.quantity) || 0) * (Number(item.unitCost) || 0),
      0
    );
    const subRecipesCost = dish.subRecipes.reduce(
      (sum, sub) => sum + computeSubRecipeCost(sub),
      0
    );
    const hasDetailedItems = dish.directIngredients.length > 0 || dish.subRecipes.length > 0;
    const dishTotal = hasDetailedItems
      ? directCost + subRecipesCost
      : Math.max(0, Number(dish.manualBaseCost) || 0);

    rawDishCosts[dish.id] = {
      directCost: hasDetailedItems ? directCost : dishTotal,
      subRecipesCost: hasDetailedItems ? subRecipesCost : 0,
      totalCost: dishTotal
    };
    totalCost += dishTotal;
  }

  const dishMetricsMap: Record<string, ComputedDishMetrics> = {};
  let sumDishPvpFinal = 0;
  let sumDishPvpNet = 0;
  let sumDishTax = 0;

  for (const dish of report.dishes) {
    const { directCost, subRecipesCost, totalCost: dishCost } = rawDishCosts[dish.id];
    const pvpFinal = Math.max(0, Number(dish.pvpFinal) || 0);
    const taxRate = Math.max(0, Number(dish.taxRate) || 0);
    const pvpNet = taxRate > 0 ? pvpFinal / (1 + taxRate / 100) : pvpFinal;
    const taxAmount = pvpFinal - pvpNet;

    const foodCostPct = pvpNet > 0 ? (dishCost / pvpNet) * 100 : null;
    const contributionMarginEur = pvpNet - dishCost;
    const contributionMarginPct = pvpNet > 0 ? (contributionMarginEur / pvpNet) * 100 : null;
    const weightOnMenuCostPct = totalCost > 0 ? (dishCost / totalCost) * 100 : 0;

    sumDishPvpFinal += pvpFinal;
    sumDishPvpNet += pvpNet;
    sumDishTax += taxAmount;

    dishMetricsMap[dish.id] = {
      directCost,
      subRecipesCost,
      totalCost: dishCost,
      pvpNet,
      taxAmount,
      pvpFinal,
      foodCostPct,
      contributionMarginEur,
      contributionMarginPct,
      weightOnMenuCostPct
    };
  }

  // PVP Global del menú: o bien suma de los platos (si activo y >0) o el PVP global del menú
  let globalPvpFinal = Math.max(0, Number(report.menuPvpFinal) || 0);
  let globalPvpNet: number;
  let globalTaxAmount: number;

  if (report.useSumOfDishPvps) {
    globalPvpFinal = sumDishPvpFinal;
    globalPvpNet = sumDishPvpNet;
    globalTaxAmount = sumDishTax;
  } else {
    const gRate = Math.max(0, Number(report.globalTaxRate) || 0);
    globalPvpNet = gRate > 0 ? globalPvpFinal / (1 + gRate / 100) : globalPvpFinal;
    globalTaxAmount = globalPvpFinal - globalPvpNet;
  }

  const globalFoodCostPct = globalPvpNet > 0 ? (totalCost / globalPvpNet) * 100 : null;
  const totalMarginEur = globalPvpNet - totalCost;
  const totalMarginPct = globalPvpNet > 0 ? (totalMarginEur / globalPvpNet) * 100 : null;

  return {
    totalCost,
    pvpNet: globalPvpNet,
    taxAmount: globalTaxAmount,
    pvpFinal: globalPvpFinal,
    globalFoodCostPct,
    totalMarginEur,
    totalMarginPct,
    dishMetricsMap,
    sumDishPvpFinal,
    sumDishPvpNet,
    sumDishTax
  };
}

export function formatEur(value: number, decimals = 2): string {
  const safe = Number.isFinite(value) ? value : 0;
  return `${safe.toLocaleString('es-ES', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  })} €`;
}

export function formatPct(value: number | null, decimals = 1): string {
  if (value === null || !Number.isFinite(value)) return '—';
  return `${value.toLocaleString('es-ES', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  })}%`;
}

export function formatQty(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  if (safe === 0) return '0';
  if (Math.abs(safe) < 0.01) {
    return safe.toLocaleString('es-ES', { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  }
  if (Math.abs(safe) < 1) {
    return safe.toLocaleString('es-ES', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  }
  return safe.toLocaleString('es-ES', { minimumFractionDigits: 0, maximumFractionDigits: 3 });
}

export interface FoodCostBadgeStyle {
  label: string;
  bgClass: string;
  textClass: string;
  borderClass: string;
  barColor: string;
}

export function getFoodCostStyle(foodCostPct: number | null): FoodCostBadgeStyle {
  if (foodCostPct === null || !Number.isFinite(foodCostPct)) {
    return {
      label: 'Sin PVP',
      bgClass: 'bg-stone-100',
      textClass: 'text-stone-600',
      borderClass: 'border-stone-200',
      barColor: '#94A3B8'
    };
  }
  if (foodCostPct <= 28) {
    return {
      label: 'Óptimo',
      bgClass: 'bg-emerald-50',
      textClass: 'text-emerald-800',
      borderClass: 'border-emerald-200',
      barColor: '#059669'
    };
  }
  if (foodCostPct <= 35) {
    return {
      label: 'Controlado',
      bgClass: 'bg-amber-50',
      textClass: 'text-amber-800',
      borderClass: 'border-amber-200',
      barColor: '#D97706'
    };
  }
  return {
    label: 'Elevado',
    bgClass: 'bg-red-50',
    textClass: 'text-red-800',
    borderClass: 'border-red-200',
    barColor: '#DC2626'
  };
}
