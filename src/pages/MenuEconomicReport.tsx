import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Printer,
  RotateCcw,
  Calculator,
  Plus,
  Trash2,
  AlertCircle,
  Check
} from 'lucide-react';
import { useData } from '../context/DataContext';
import { useToast } from '../context/ToastContext';
import {
  buildMenuEconomicReport,
  computeReportSummary,
  computeSubRecipeCost,
  EconomicDishItem,
  EconomicIngredientLine,
  EconomicReportState,
  EconomicSubRecipeNode,
  formatEur,
  formatPct,
  formatQty,
  getFoodCostStyle
} from '../utils/menuEconomics';

// ============================================================================
// COMPONENTES INLINE EDITABLES (Sin bordes ni artefactos al imprimir)
// ============================================================================

interface EditableTextProps {
  value: string;
  onChange: (nextValue: string) => void;
  className?: string;
  placeholder?: string;
  multiline?: boolean;
  as?: 'span' | 'div' | 'h1' | 'h2' | 'h3' | 'p';
}

function EditableText({
  value,
  onChange,
  className = '',
  placeholder = '',
  multiline = false,
  as = 'span'
}: EditableTextProps) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    if (ref.current && ref.current.innerText !== value) {
      ref.current.innerText = value;
    }
  }, [value]);

  const Tag = as as any;

  return (
    <Tag
      ref={ref}
      contentEditable
      suppressContentEditableWarning
      data-placeholder={placeholder}
      onBlur={(e: React.FocusEvent<HTMLElement>) => {
        const nextText = multiline
          ? e.currentTarget.innerText.replace(/\r\n/g, '\n').trimEnd()
          : e.currentTarget.innerText.replace(/\s+/g, ' ').trim();
        if (nextText !== value) {
          onChange(nextText);
        }
      }}
      onKeyDown={(e: React.KeyboardEvent<HTMLElement>) => {
        if (!multiline && e.key === 'Enter') {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      className={`editable-inline outline-none transition-colors ${className}`}
    >
      {value}
    </Tag>
  );
}

interface EditableNumberProps {
  value: number;
  onChange: (nextVal: number) => void;
  format: (val: number) => string;
  className?: string;
  min?: number;
  max?: number;
  step?: string;
  align?: 'right' | 'left' | 'center';
  ariaLabel?: string;
}

function EditableNumber({
  value,
  onChange,
  format,
  className = '',
  min = 0,
  max,
  step = '0.01',
  align = 'right',
  ariaLabel
}: EditableNumberProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const startEditing = () => {
    const cleanNum = Number.isFinite(value) ? value : 0;
    setDraft(String(cleanNum).replace('.', ','));
    setEditing(true);
  };

  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [editing]);

  const commit = () => {
    const normalized = draft.replace(/\s+/g, '').replace(',', '.');
    const parsed = parseFloat(normalized);
    if (Number.isFinite(parsed)) {
      let clamped = parsed;
      if (min !== undefined) clamped = Math.max(min, clamped);
      if (max !== undefined) clamped = Math.min(max, clamped);
      onChange(clamped);
    }
    setEditing(false);
  };

  if (editing) {
    return (
      <input
        ref={inputRef}
        type="text"
        inputMode="decimal"
        aria-label={ariaLabel}
        value={draft}
        onChange={e => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={e => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setEditing(false);
          }
        }}
        className={`no-print-input w-20 max-w-full px-1.5 py-0.5 rounded bg-white text-stone-900 border border-teal-500 ring-2 ring-teal-500/25 outline-none tabular-nums ${
          align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left'
        } ${className}`}
      />
    );
  }

  return (
    <span
      role="button"
      tabIndex={0}
      aria-label={ariaLabel}
      onClick={startEditing}
      onFocus={startEditing}
      title="Haz clic para editar este valor"
      className={`editable-inline cursor-text inline-block tabular-nums transition-colors ${className}`}
    >
      {format(value)}
    </span>
  );
}

// ============================================================================
// UTILIDADES RECURSIVAS PARA ACTUALIZAR SUBRECETAS EN EL ÁRBOL
// ============================================================================

function updateSubRecipeTree(
  nodes: EconomicSubRecipeNode[],
  targetId: string,
  updater: (node: EconomicSubRecipeNode) => EconomicSubRecipeNode
): EconomicSubRecipeNode[] {
  return nodes.map(node => {
    if (node.id === targetId) {
      return updater(node);
    }
    if (node.subRecipes.length > 0) {
      return {
        ...node,
        subRecipes: updateSubRecipeTree(node.subRecipes, targetId, updater)
      };
    }
    return node;
  });
}

// ============================================================================
// COMPONENTE RECURSIVO DE SUBRECETA EXPANDIDA
// ============================================================================

interface SubRecipeBlockProps {
  node: EconomicSubRecipeNode;
  dishTotalCost: number;
  onUpdateNode: (subId: string, updater: (node: EconomicSubRecipeNode) => EconomicSubRecipeNode) => void;
}

function SubRecipeBlock({ node, dishTotalCost, onUpdateNode }: SubRecipeBlockProps) {
  const subTotalCost = computeSubRecipeCost(node);
  const subPctOfDish = dishTotalCost > 0 ? (subTotalCost / dishTotalCost) * 100 : 0;
  const isNested = node.depth >= 2;

  const updateIngredientInSub = (ingId: string, patch: Partial<EconomicIngredientLine>) => {
    onUpdateNode(node.id, current => ({
      ...current,
      ingredients: current.ingredients.map(ing => (ing.id === ingId ? { ...ing, ...patch } : ing))
    }));
  };

  return (
    <div
      className={`rounded-r-lg border ${
        isNested
          ? 'ml-4 sm:ml-6 mt-2 bg-slate-50/90 border-slate-200 border-l-2 border-l-indigo-500'
          : 'mt-2.5 bg-teal-50/40 border-teal-200/80 border-l-2 border-l-teal-700'
      }`}
    >
      {/* Cabecera de la subreceta */}
      <div
        className={`px-3 py-2 flex flex-wrap items-center justify-between gap-2 border-b avoid-break-after ${
          isNested ? 'border-slate-200/80 bg-slate-100/70' : 'border-teal-200/70 bg-teal-100/45'
        }`}
      >
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 min-w-0">
          <span
            className={`text-[10px] font-semibold tracking-wider uppercase ${
              isNested ? 'text-indigo-700' : 'text-teal-800'
            }`}
          >
            {isNested ? `Subreceta Nv.${node.depth}` : 'Subreceta'}
          </span>
          <span className="text-stone-300" aria-hidden="true">·</span>
          <EditableText
            value={node.name}
            onChange={val => onUpdateNode(node.id, curr => ({ ...curr, name: val }))}
            className="text-xs font-bold text-stone-900"
          />
          <span className="text-xs text-stone-500 tabular-nums">
            (uso:{' '}
            <EditableNumber
              value={node.quantityUsed}
              onChange={val => onUpdateNode(node.id, curr => ({ ...curr, quantityUsed: val }))}
              format={formatQty}
              className="font-semibold text-stone-700"
              ariaLabel={`Cantidad usada de ${node.name}`}
            />{' '}
            <EditableText
              value={node.unitUsed}
              onChange={val => onUpdateNode(node.id, curr => ({ ...curr, unitUsed: val }))}
              className="text-stone-600"
            />
            /rac.)
          </span>
        </div>

        <div className="flex items-center gap-3 text-xs tabular-nums shrink-0">
          <span className="text-stone-500">
            Aporte a la ración:{' '}
            <strong className={isNested ? 'text-indigo-900' : 'text-teal-900'}>
              {formatEur(subTotalCost, 3)}
            </strong>
          </span>
          <span className="text-[11px] font-medium text-stone-500">
            ({formatPct(subPctOfDish, 1)})
          </span>
        </div>
      </div>

      {/* Tabla interna de ingredientes de la subreceta */}
      <div className="px-3 py-1.5">
        {node.ingredients.length > 0 ? (
          <table className="w-full text-[11px] border-collapse">
            <thead>
              <tr className="text-stone-500 border-b border-stone-200/80">
                <th className="py-1 pr-2 text-left font-semibold">Ingrediente interno (proporcional a 1 rac.)</th>
                <th className="py-1 px-2 text-right font-semibold w-28">Cantidad</th>
                <th className="py-1 px-2 text-right font-semibold w-24">Coste unit.</th>
                <th className="py-1 px-2 text-right font-semibold w-24">Coste parcial</th>
                <th className="py-1 pl-2 text-right font-semibold w-16">% Plato</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200/50">
              {node.ingredients.map(ing => {
                const partialCost = (Number(ing.quantity) || 0) * (Number(ing.unitCost) || 0);
                const pctOfDish = dishTotalCost > 0 ? (partialCost / dishTotalCost) * 100 : 0;
                return (
                  <tr key={ing.id} className="avoid-break">
                    <td className="py-1 pr-2 text-stone-800">
                      <EditableText
                        value={ing.name}
                        onChange={val => updateIngredientInSub(ing.id, { name: val })}
                        className="font-medium"
                      />
                    </td>
                    <td className="py-1 px-2 text-right text-stone-700 tabular-nums whitespace-nowrap">
                      <EditableNumber
                        value={ing.quantity}
                        onChange={val => updateIngredientInSub(ing.id, { quantity: val })}
                        format={formatQty}
                        ariaLabel={`Cantidad de ${ing.name}`}
                      />{' '}
                      <EditableText
                        value={ing.unit}
                        onChange={val => updateIngredientInSub(ing.id, { unit: val })}
                        className="text-stone-500"
                      />
                    </td>
                    <td className="py-1 px-2 text-right text-stone-700 tabular-nums whitespace-nowrap">
                      <EditableNumber
                        value={ing.unitCost}
                        onChange={val => updateIngredientInSub(ing.id, { unitCost: val })}
                        format={v => formatEur(v, 2)}
                        ariaLabel={`Coste unitario de ${ing.name}`}
                      />
                    </td>
                    <td className="py-1 px-2 text-right font-semibold text-stone-900 tabular-nums whitespace-nowrap">
                      {formatEur(partialCost, 3)}
                    </td>
                    <td className="py-1 pl-2 text-right text-stone-500 tabular-nums whitespace-nowrap">
                      {formatPct(pctOfDish, 1)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : node.subRecipes.length === 0 ? (
          <div className="py-1.5 flex items-center justify-between text-[11px] text-stone-600">
            <span className="italic">Subreceta sin desglose de ingredientes registrado (coste directo editable):</span>
            <EditableNumber
              value={node.fallbackCostPerPortion || 0}
              onChange={val => onUpdateNode(node.id, curr => ({ ...curr, fallbackCostPerPortion: val }))}
              format={v => formatEur(v, 3)}
              className="font-semibold text-stone-900"
              ariaLabel={`Coste directo de ${node.name}`}
            />
          </div>
        ) : null}

        {/* Subrecetas anidadas recursivamente */}
        {node.subRecipes.length > 0 && (
          <div className="pb-1.5">
            {node.subRecipes.map(child => (
              <SubRecipeBlock
                key={child.id}
                node={child}
                dishTotalCost={dishTotalCost}
                onUpdateNode={onUpdateNode}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// PÁGINA PRINCIPAL DEL INFORME ECONÓMICO DE MENÚ (HTML EDITABLE E IMPRIMIBLE)
// ============================================================================

export default function MenuEconomicReport() {
  const { menuId } = useParams<{ menuId: string }>();
  const navigate = useNavigate();
  const { menus, recipes, ingredients, clients } = useData();
  const { showToast } = useToast();

  const sourceMenu = useMemo(() => menus.find(m => m.id === menuId) || null, [menus, menuId]);

  const [report, setReport] = useState<EconomicReportState | null>(null);
  const [hasEdits, setHasEdits] = useState(false);

  // Cargar datos iniciales desde el menú (solo cuando aún no hay estado o cambia el menuId)
  useEffect(() => {
    if (sourceMenu && (!report || report.menuId !== sourceMenu.id)) {
      setReport(buildMenuEconomicReport(sourceMenu, recipes, ingredients, clients));
      setHasEdits(false);
    }
  }, [sourceMenu, recipes, ingredients, clients, report]);

  // Título de página limpio para la exportación PDF del navegador
  useEffect(() => {
    const prevTitle = document.title;
    if (report?.menuName) {
      document.title = `Informe Económico - ${report.menuName}`;
    }
    return () => {
      document.title = prevTitle;
    };
  }, [report?.menuName]);

  const summary = useMemo(() => {
    if (!report) return null;
    return computeReportSummary(report);
  }, [report]);

  const mutateReport = (updater: (prev: EconomicReportState) => EconomicReportState) => {
    setReport(prev => {
      if (!prev) return prev;
      return updater(prev);
    });
    setHasEdits(true);
  };

  const handleReset = () => {
    if (!sourceMenu) return;
    setReport(buildMenuEconomicReport(sourceMenu, recipes, ingredients, clients));
    setHasEdits(false);
    showToast('Datos originales del menú restablecidos', 'success');
  };

  // Distribuir el PVP global del menú proporcionalmente al peso del coste de cada plato
  const handleDistributeMenuPvp = () => {
    if (!report || !summary) return;
    const targetTotal = report.menuPvpFinal > 0 ? report.menuPvpFinal : summary.sumDishPvpFinal;
    if (targetTotal <= 0) {
      showToast('Introduce primero un PVP total del menú mayor que 0 €.', 'info');
      return;
    }

    mutateReport(prev => {
      const totalCost = summary.totalCost;
      const count = prev.dishes.length || 1;
      const nextDishes = prev.dishes.map(dish => {
        const metrics = summary.dishMetricsMap[dish.id];
        const ratio = totalCost > 0 ? (metrics?.totalCost || 0) / totalCost : 1 / count;
        return {
          ...dish,
          taxRate: prev.globalTaxRate,
          pvpFinal: Number((targetTotal * ratio).toFixed(2))
        };
      });
      return {
        ...prev,
        useSumOfDishPvps: true,
        dishes: nextDishes
      };
    });
    showToast('PVP del menú distribuido proporcionalmente según el coste de cada plato', 'success');
  };

  const handleUpdateDish = (dishId: string, updater: (dish: EconomicDishItem) => EconomicDishItem) => {
    mutateReport(prev => ({
      ...prev,
      dishes: prev.dishes.map(d => (d.id === dishId ? updater(d) : d))
    }));
  };

  // Actualizar PVP Final de un plato (y activar sincronización con total si el usuario está poniendo PVPs por plato)
  const handleDishPvpFinalChange = (dishId: string, nextPvpFinal: number) => {
    mutateReport(prev => {
      const nextDishes = prev.dishes.map(d =>
        d.id === dishId ? { ...d, pvpFinal: Math.max(0, nextPvpFinal) } : d
      );
      const anyDishHasPvp = nextDishes.some(d => d.pvpFinal > 0);
      return {
        ...prev,
        useSumOfDishPvps: anyDishHasPvp ? true : prev.useSumOfDishPvps,
        dishes: nextDishes
      };
    });
  };

  // Actualizar PVP sin impuestos de un plato -> recalcula PVP Final según taxRate del plato
  const handleDishPvpNetChange = (dishId: string, nextPvpNet: number) => {
    mutateReport(prev => {
      const nextDishes = prev.dishes.map(d => {
        if (d.id !== dishId) return d;
        const rate = Math.max(0, Number(d.taxRate) || 0);
        const computedFinal = Math.max(0, nextPvpNet) * (1 + rate / 100);
        return { ...d, pvpFinal: Number(computedFinal.toFixed(2)) };
      });
      const anyDishHasPvp = nextDishes.some(d => d.pvpFinal > 0);
      return {
        ...prev,
        useSumOfDishPvps: anyDishHasPvp ? true : prev.useSumOfDishPvps,
        dishes: nextDishes
      };
    });
  };

  // Actualizar PVP global del menú (IGIC incluido)
  const handleGlobalPvpFinalChange = (nextFinal: number) => {
    mutateReport(prev => ({
      ...prev,
      useSumOfDishPvps: false,
      menuPvpFinal: Math.max(0, nextFinal)
    }));
  };

  // Actualizar Base Imponible global del menú -> recalcula PVP final
  const handleGlobalPvpNetChange = (nextNet: number) => {
    mutateReport(prev => {
      const rate = Math.max(0, Number(prev.globalTaxRate) || 0);
      return {
        ...prev,
        useSumOfDishPvps: false,
        menuPvpFinal: Number((Math.max(0, nextNet) * (1 + rate / 100)).toFixed(2))
      };
    });
  };

  // Actualizar tipo impositivo global (aplica al menú y a los platos que mantenían el tipo anterior)
  const handleGlobalTaxRateChange = (nextRate: number) => {
    const safeRate = Math.min(Math.max(nextRate, 0), 50);
    mutateReport(prev => ({
      ...prev,
      globalTaxRate: safeRate,
      dishes: prev.dishes.map(d =>
        d.taxRate === prev.globalTaxRate ? { ...d, taxRate: safeRate } : d
      )
    }));
  };

  // Añadir ingrediente temporal a un plato para simular cambios antes de imprimir
  const handleAddTempIngredient = (dishId: string) => {
    handleUpdateDish(dishId, dish => ({
      ...dish,
      directIngredients: [
        ...dish.directIngredients,
        {
          id: `temp-ing-${Date.now()}`,
          name: 'Nuevo ingrediente (editar)',
          quantity: 0.05,
          unit: 'kg',
          unitCost: 0
        }
      ]
    }));
  };

  const handleRemoveDirectIngredient = (dishId: string, ingId: string) => {
    handleUpdateDish(dishId, dish => ({
      ...dish,
      directIngredients: dish.directIngredients.filter(i => i.id !== ingId)
    }));
  };

  // Estado de carga o menú no encontrado
  if (!sourceMenu) {
    return (
      <div className="min-h-screen bg-stone-100 flex flex-col items-center justify-center p-6 text-center">
        <div className="bg-white rounded-2xl border border-stone-200 p-8 max-w-md w-full space-y-4 shadow-sm">
          <AlertCircle className="mx-auto text-stone-400" size={36} />
          <h1 className="text-lg font-bold text-stone-900">Menú no encontrado</h1>
          <p className="text-sm text-stone-600">
            No se pudo localizar el menú solicitado o los datos aún están cargando.
          </p>
          <button
            type="button"
            onClick={() => navigate('/menus')}
            className="px-5 py-2.5 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-sm font-semibold transition-colors inline-flex items-center gap-2"
          >
            <ArrowLeft size={16} />
            Volver a Menús
          </button>
        </div>
      </div>
    );
  }

  if (!report || !summary) {
    return (
      <div className="min-h-screen bg-stone-100 flex items-center justify-center">
        <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-teal-700" />
      </div>
    );
  }

  const globalFcStyle = getFoodCostStyle(summary.globalFoodCostPct);
  const culinaryDishes = report.dishes.filter(d => !d.isExtraConcept);
  const extraDishes = report.dishes.filter(d => d.isExtraConcept);
  const hasAnyDishPvp = report.dishes.some(d => d.pvpFinal > 0);
  const maxDishWeightPct = Math.max(
    1,
    ...report.dishes.map(d => summary.dishMetricsMap[d.id]?.weightOnMenuCostPct || 0)
  );
  const maxDishFoodCostPct = Math.max(
    45,
    ...report.dishes.map(d => summary.dishMetricsMap[d.id]?.foodCostPct || 0)
  );

  return (
    <div className="economic-report-root min-h-screen bg-stone-200/80 print:bg-white text-stone-900 font-report pb-16 print:pb-0">
      {/* ================================================================
          BARRA SUPERIOR FIJA (no-print: oculta automáticamente al imprimir)
         ================================================================ */}
      <header className="no-print sticky top-0 z-40 bg-white/95 backdrop-blur-sm border-b border-stone-200 shadow-xs">
        <div className="max-w-[210mm] mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => navigate('/menus')}
              className="px-3 py-2 text-sm font-medium text-stone-700 hover:text-stone-950 hover:bg-stone-100 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <ArrowLeft size={16} />
              Cerrar / Volver
            </button>
            <span className="hidden sm:inline text-stone-300" aria-hidden="true">|</span>
            <p className="text-xs text-stone-500 leading-snug">
              <strong className="text-teal-800 font-semibold">Documento editable antes de imprimir</strong>
              {' · '}Haz clic sobre cualquier título, cantidad, coste o PVP (cambios temporales).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleDistributeMenuPvp}
              className="px-3 py-2 text-xs font-semibold text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
              title="Reparte el PVP del menú entre los platos en proporción a su coste"
            >
              <Calculator size={14} />
              Distribuir PVP
            </button>
            <button
              type="button"
              onClick={handleReset}
              disabled={!hasEdits}
              className="px-3 py-2 text-xs font-semibold text-stone-700 bg-white hover:bg-stone-100 border border-stone-300 rounded-lg transition-colors flex items-center gap-1.5 disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
            >
              <RotateCcw size={14} />
              Restablecer cambios
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-4 py-2 text-xs font-semibold text-white bg-[#0F4C5C] hover:bg-[#0B3B47] rounded-lg transition-colors flex items-center gap-1.5 shadow-xs whitespace-nowrap shrink-0"
            >
              <Printer size={15} />
              Imprimir / Guardar en PDF
            </button>
          </div>
        </div>
      </header>

      {/* ================================================================
          HOJA DE INFORME A4 VERTICAL (FLUJO DE IMPRESIÓN NATIVO)
         ================================================================ */}
      <main className="economic-report-sheet max-w-[210mm] mx-auto my-6 print:my-0 bg-white shadow-xl print:shadow-none rounded-sm print:rounded-none border border-stone-300/70 print:border-none">
        {/* ==============================================================
            PÁGINA 1: RESUMEN EJECUTIVO DEL MENÚ COMPLETO
           ============================================================== */}
        <section className="px-7 py-7 sm:px-9 sm:py-8 print:px-0 print:py-0 print-page-break">
          {/* Cabecera editorial a color */}
          <div className="bg-[#0F4C5C] text-white rounded-lg px-6 py-5 mb-5 print-exact">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1 space-y-1">
                <EditableText
                  as="div"
                  value={report.institutionHeader}
                  onChange={val => mutateReport(prev => ({ ...prev, institutionHeader: val }))}
                  className="text-[11px] font-medium tracking-widest uppercase text-teal-200"
                />
                <EditableText
                  as="h1"
                  value={report.menuName}
                  onChange={val => mutateReport(prev => ({ ...prev, menuName: val }))}
                  className="text-2xl sm:text-[26px] font-display font-bold tracking-tight text-white leading-tight block"
                />
                <EditableText
                  as="p"
                  value={report.reportTitle}
                  onChange={val => mutateReport(prev => ({ ...prev, reportTitle: val }))}
                  className="text-xs sm:text-sm text-teal-100/90 font-normal"
                />
              </div>

              <div className="text-left sm:text-right text-xs text-teal-100 space-y-1 shrink-0 border-t sm:border-t-0 sm:border-l border-white/15 pt-2 sm:pt-0 sm:pl-4">
                <div>
                  <span className="text-teal-200/80">Fecha: </span>
                  <EditableText
                    value={report.reportDate}
                    onChange={val => mutateReport(prev => ({ ...prev, reportDate: val }))}
                    className="font-semibold text-white"
                  />
                </div>
                <div>
                  <span className="text-teal-200/80">Formato: </span>
                  <EditableText
                    value={report.menuTypeLabel}
                    onChange={val => mutateReport(prev => ({ ...prev, menuTypeLabel: val }))}
                    className="font-semibold text-white"
                  />
                </div>
                <div>
                  <EditableText
                    value={report.servicesLabel}
                    onChange={val => mutateReport(prev => ({ ...prev, servicesLabel: val }))}
                    className="font-medium text-teal-100"
                  />
                </div>
              </div>
            </div>

            {report.eventInfo && (
              <div className="mt-3 pt-2.5 border-t border-white/15 text-[11px] text-teal-100/90 flex items-center justify-between gap-2">
                <EditableText
                  value={report.eventInfo}
                  onChange={val => mutateReport(prev => ({ ...prev, eventInfo: val }))}
                  className="block w-full"
                />
              </div>
            )}
          </div>

          {/* Bloque editable de observaciones financieras */}
          <div className="bg-slate-50 border border-stone-200 rounded-lg px-4 py-3 mb-5 print-exact avoid-break">
            <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500 mb-1">
              Observaciones financieras y criterio de cálculo
            </div>
            <EditableText
              as="p"
              multiline
              value={report.observations}
              onChange={val => mutateReport(prev => ({ ...prev, observations: val }))}
              className="text-xs text-stone-700 leading-relaxed block w-full"
              placeholder="Añade notas financieras o criterios de valoración..."
            />
          </div>

          {/* Tarjetas de KPIs globales del menú */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-6 avoid-break">
            {/* KPI 1: Coste MP por comensal */}
            <div className="bg-white border border-stone-200 rounded-lg p-3.5 print-exact">
              <div className="text-[10px] font-bold uppercase tracking-wider text-stone-500">
                Coste MP / Ración
              </div>
              <div className="mt-1.5 text-xl font-extrabold text-stone-900 tabular-nums">
                {formatEur(summary.totalCost)}
              </div>
              <div className="mt-1.5 pt-1.5 border-t border-stone-100 text-[10px] text-stone-500 flex justify-between tabular-nums">
                <span>{report.dishes.length} partidas</span>
                <span>100% coste</span>
              </div>
            </div>

            {/* KPI 2: PVP Total del menú desglosado en Base + Impuesto */}
            <div className="bg-teal-50/50 border border-teal-200 rounded-lg p-3.5 print-exact">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-teal-800">
                  PVP Menú (Final)
                </span>
                <span className="text-[10px] text-teal-700 font-semibold tabular-nums">
                  <EditableText
                    value={report.taxLabel}
                    onChange={val => mutateReport(prev => ({ ...prev, taxLabel: val || 'IGIC' }))}
                  />{' '}
                  <EditableNumber
                    value={report.globalTaxRate}
                    onChange={handleGlobalTaxRateChange}
                    format={v => `${v}%`}
                    max={50}
                    ariaLabel="Tipo impositivo global"
                  />
                </span>
              </div>
              <div className="mt-1.5 text-xl font-extrabold text-[#0F4C5C] tabular-nums">
                <EditableNumber
                  value={summary.pvpFinal}
                  onChange={handleGlobalPvpFinalChange}
                  format={v => formatEur(v)}
                  ariaLabel="PVP Final del menú"
                />
              </div>
              <div className="mt-1.5 pt-1.5 border-t border-teal-200/60 text-[10px] text-stone-600 flex justify-between gap-1 tabular-nums">
                <span>
                  Base:{' '}
                  <EditableNumber
                    value={summary.pvpNet}
                    onChange={handleGlobalPvpNetChange}
                    format={v => formatEur(v)}
                    className="font-semibold text-stone-800"
                    ariaLabel="Base imponible del menú"
                  />
                </span>
                <span>
                  {report.taxLabel}: {formatEur(summary.taxAmount)}
                </span>
              </div>
            </div>

            {/* KPI 3: Food Cost Global (%) */}
            <div className={`border rounded-lg p-3.5 print-exact ${globalFcStyle.bgClass} ${globalFcStyle.borderClass}`}>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-stone-600">
                  Food Cost Global
                </span>
                <span className={`text-[10px] font-bold ${globalFcStyle.textClass}`}>
                  {globalFcStyle.label}
                </span>
              </div>
              <div className={`mt-1.5 text-xl font-extrabold tabular-nums ${globalFcStyle.textClass}`}>
                {formatPct(summary.globalFoodCostPct)}
              </div>
              <div className="mt-1.5 pt-1.5 border-t border-black/10 text-[10px] text-stone-600">
                Coste MP / Base Imponible
              </div>
            </div>

            {/* KPI 4: Margen de Contribución Bruto (€ y %) */}
            <div className="bg-white border border-stone-200 rounded-lg p-3.5 print-exact">
              <div className="flex items-center justify-between gap-1">
                <span className="text-[10px] font-bold uppercase tracking-wider text-stone-500">
                  Margen Bruto
                </span>
                <span
                  className={`text-[10px] font-bold tabular-nums ${
                    summary.totalMarginPct !== null && summary.totalMarginPct >= 65
                      ? 'text-emerald-700'
                      : summary.totalMarginEur < 0
                      ? 'text-red-700'
                      : 'text-stone-700'
                  }`}
                >
                  {formatPct(summary.totalMarginPct)}
                </span>
              </div>
              <div
                className={`mt-1.5 text-xl font-extrabold tabular-nums ${
                  summary.totalMarginEur < 0 ? 'text-red-700' : 'text-emerald-800'
                }`}
              >
                {summary.pvpNet > 0 ? formatEur(summary.totalMarginEur) : '—'}
              </div>
              <div className="mt-1.5 pt-1.5 border-t border-stone-100 text-[10px] text-stone-500">
                Base Imponible − Coste MP
              </div>
            </div>
          </div>

          {/* Tabla resumen comparativa de todos los platos del menú */}
          <div className="mb-6">
            <div className="flex items-baseline justify-between gap-2 mb-2 avoid-break-after">
              <h2 className="text-sm font-bold text-[#0F4C5C] tracking-tight">
                Cuadro Comparativo Económico por Plato (Base 1 Ración)
              </h2>
              <span className="text-[10px] text-stone-500">
                Importes en EUR · Impuesto por defecto: {report.globalTaxRate}% {report.taxLabel}
              </span>
            </div>

            <div className="border border-stone-200 rounded-lg overflow-hidden">
              <table className="w-full text-[11px] border-collapse">
                <thead>
                  <tr className="bg-[#0F4C5C] text-white print-exact">
                    <th className="py-2 px-2.5 text-left font-semibold">Plato / Categoría</th>
                    <th className="py-2 px-2 text-right font-semibold whitespace-nowrap">Coste/rac.</th>
                    <th className="py-2 px-2 text-right font-semibold whitespace-nowrap">PVP s/imp.</th>
                    <th className="py-2 px-2 text-right font-semibold whitespace-nowrap">{report.taxLabel}</th>
                    <th className="py-2 px-2 text-right font-semibold whitespace-nowrap">PVP Final</th>
                    <th className="py-2 px-2 text-right font-semibold whitespace-nowrap">Food Cost</th>
                    <th className="py-2 px-2 text-right font-semibold whitespace-nowrap">Margen (€)</th>
                    <th className="py-2 px-2.5 text-right font-semibold whitespace-nowrap">% Coste</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-200">
                  {report.dishes.map((dish, idx) => {
                    const m = summary.dishMetricsMap[dish.id];
                    const fcStyle = getFoodCostStyle(m.foodCostPct);
                    const hasDetailedBreakdown =
                      dish.directIngredients.length > 0 || dish.subRecipes.length > 0;

                    return (
                      <tr
                        key={dish.id}
                        className={`avoid-break ${idx % 2 === 1 ? 'bg-stone-50/60 print-exact' : 'bg-white'}`}
                      >
                        <td className="py-2 px-2.5">
                          <EditableText
                            value={dish.name}
                            onChange={val => handleUpdateDish(dish.id, d => ({ ...d, name: val }))}
                            className="font-semibold text-stone-900 block leading-tight"
                          />
                          <EditableText
                            value={dish.category}
                            onChange={val => handleUpdateDish(dish.id, d => ({ ...d, category: val }))}
                            className="text-[10px] text-stone-500"
                          />
                        </td>
                        <td className="py-2 px-2 text-right font-semibold text-stone-900 tabular-nums whitespace-nowrap">
                          {hasDetailedBreakdown ? (
                            formatEur(m.totalCost)
                          ) : (
                            <EditableNumber
                              value={dish.manualBaseCost}
                              onChange={val =>
                                handleUpdateDish(dish.id, d => ({ ...d, manualBaseCost: val }))
                              }
                              format={v => formatEur(v)}
                              ariaLabel={`Coste por ración de ${dish.name}`}
                            />
                          )}
                        </td>
                        <td className="py-2 px-2 text-right text-stone-700 tabular-nums whitespace-nowrap">
                          <EditableNumber
                            value={m.pvpNet}
                            onChange={val => handleDishPvpNetChange(dish.id, val)}
                            format={v => formatEur(v)}
                            ariaLabel={`PVP sin impuestos de ${dish.name}`}
                          />
                        </td>
                        <td className="py-2 px-2 text-right text-stone-600 tabular-nums whitespace-nowrap">
                          <div>{formatEur(m.taxAmount)}</div>
                          <div className="text-[9px] text-stone-400">
                            <EditableNumber
                              value={dish.taxRate}
                              onChange={val =>
                                handleUpdateDish(dish.id, d => ({ ...d, taxRate: val }))
                              }
                              format={v => `${v}%`}
                              max={50}
                              ariaLabel={`Porcentaje de impuesto de ${dish.name}`}
                            />
                          </div>
                        </td>
                        <td className="py-2 px-2 text-right font-bold text-[#0F4C5C] tabular-nums whitespace-nowrap">
                          <EditableNumber
                            value={dish.pvpFinal}
                            onChange={val => handleDishPvpFinalChange(dish.id, val)}
                            format={v => formatEur(v)}
                            ariaLabel={`PVP final de ${dish.name}`}
                          />
                        </td>
                        <td className="py-2 px-2 text-right tabular-nums whitespace-nowrap">
                          <span
                            className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold border print-exact ${fcStyle.bgClass} ${fcStyle.textClass} ${fcStyle.borderClass}`}
                          >
                            {formatPct(m.foodCostPct)}
                          </span>
                        </td>
                        <td
                          className={`py-2 px-2 text-right font-semibold tabular-nums whitespace-nowrap ${
                            m.pvpNet <= 0
                              ? 'text-stone-400'
                              : m.contributionMarginEur < 0
                              ? 'text-red-700'
                              : 'text-emerald-800'
                          }`}
                        >
                          {m.pvpNet > 0 ? formatEur(m.contributionMarginEur) : '—'}
                        </td>
                        <td className="py-2 px-2.5 text-right font-medium text-stone-700 tabular-nums whitespace-nowrap">
                          {formatPct(m.weightOnMenuCostPct)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-slate-100 border-t-2 border-[#0F4C5C] font-bold text-stone-900 print-exact avoid-break">
                    <td className="py-2.5 px-2.5">
                      <div>TOTALES / PROMEDIO PONDERADO</div>
                      {!report.useSumOfDishPvps && summary.pvpFinal > 0 && !hasAnyDishPvp && (
                        <div className="text-[9px] font-normal text-stone-500">
                          PVP global del menú cerrado ({formatEur(summary.pvpFinal)})
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums whitespace-nowrap">
                      {formatEur(summary.totalCost)}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums whitespace-nowrap">
                      {formatEur(summary.pvpNet)}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums whitespace-nowrap">
                      {formatEur(summary.taxAmount)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-[#0F4C5C] tabular-nums whitespace-nowrap">
                      {formatEur(summary.pvpFinal)}
                    </td>
                    <td className="py-2.5 px-2 text-right tabular-nums whitespace-nowrap">
                      <span
                        className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold border print-exact ${globalFcStyle.bgClass} ${globalFcStyle.textClass} ${globalFcStyle.borderClass}`}
                      >
                        {formatPct(summary.globalFoodCostPct)}
                      </span>
                    </td>
                    <td
                      className={`py-2.5 px-2 text-right tabular-nums whitespace-nowrap ${
                        summary.totalMarginEur < 0 ? 'text-red-700' : 'text-emerald-800'
                      }`}
                    >
                      {summary.pvpNet > 0 ? formatEur(summary.totalMarginEur) : '—'}
                    </td>
                    <td className="py-2.5 px-2.5 text-right tabular-nums whitespace-nowrap">100,0%</td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {!hasAnyDishPvp && summary.pvpFinal > 0 && (
              <div className="no-print mt-2 flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-teal-50/70 border border-teal-200/80 text-[11px] text-teal-900">
                <span>
                  Los platos no tienen PVP individual en base de datos (menú cerrado de{' '}
                  <strong>{formatEur(summary.pvpFinal)}</strong>). Puedes editarlos uno a uno o repartir el PVP del menú.
                </span>
                <button
                  type="button"
                  onClick={handleDistributeMenuPvp}
                  className="font-bold text-teal-800 underline hover:text-teal-950 shrink-0"
                >
                  Repartir PVP por peso de coste
                </button>
              </div>
            )}
          </div>

          {/* Visualización ligera SVG/CSS: Distribución del coste por plato & Food Cost % */}
          {report.dishes.length > 0 && (
            <div className="bg-slate-50/80 border border-stone-200 rounded-lg p-4 print-exact avoid-break">
              <div className="flex flex-wrap items-baseline justify-between gap-2 mb-3">
                <h3 className="text-xs font-bold text-[#0F4C5C] uppercase tracking-wider">
                  {hasAnyDishPvp
                    ? 'Distribución del Coste sobre Menú (%) y Food Cost por Plato (%)'
                    : 'Distribución del Coste de Materia Prima por Plato (% sobre total del menú)'}
                </h3>
                <div className="flex items-center gap-3 text-[10px] text-stone-600">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#0F4C5C] inline-block print-exact" />
                    Peso en coste
                  </span>
                  {hasAnyDishPvp && (
                    <>
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded-xs bg-emerald-600 inline-block print-exact" />
                        FC ≤28%
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded-xs bg-amber-600 inline-block print-exact" />
                        28–35%
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded-xs bg-red-600 inline-block print-exact" />
                        &gt;35%
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                {report.dishes.map(dish => {
                  const m = summary.dishMetricsMap[dish.id];
                  const weightWidth = Math.min(100, (m.weightOnMenuCostPct / maxDishWeightPct) * 100);
                  const fcStyle = getFoodCostStyle(m.foodCostPct);
                  const fcWidth =
                    m.foodCostPct !== null
                      ? Math.min(100, (m.foodCostPct / maxDishFoodCostPct) * 100)
                      : 0;

                  return (
                    <div key={`chart-${dish.id}`} className="grid grid-cols-12 gap-2 items-center text-[11px]">
                      <div className="col-span-4 truncate font-medium text-stone-800" title={dish.name}>
                        {dish.name}
                      </div>

                      <div className={hasAnyDishPvp ? 'col-span-4' : 'col-span-6'}>
                        <svg className="w-full h-3.5 overflow-visible" viewBox="0 0 200 14" preserveAspectRatio="none">
                          <rect x="0" y="2" width="200" height="10" rx="2" fill="#E2E8F0" />
                          <rect
                            x="0"
                            y="2"
                            width={Math.max(2, (weightWidth / 100) * 200)}
                            height="10"
                            rx="2"
                            fill="#0F4C5C"
                          />
                        </svg>
                      </div>

                      <div className="col-span-2 text-right font-semibold text-stone-700 tabular-nums whitespace-nowrap">
                        {formatEur(m.totalCost)} ({formatPct(m.weightOnMenuCostPct, 0)})
                      </div>

                      {hasAnyDishPvp && (
                        <div className="col-span-2 flex items-center gap-1.5">
                          <svg className="flex-1 h-3.5" viewBox="0 0 100 14" preserveAspectRatio="none">
                            <rect x="0" y="2" width="100" height="10" rx="2" fill="#E2E8F0" />
                            {/* Línea de referencia 30% */}
                            <line
                              x1={(30 / maxDishFoodCostPct) * 100}
                              y1="0"
                              x2={(30 / maxDishFoodCostPct) * 100}
                              y2="14"
                              stroke="#64748B"
                              strokeWidth="1"
                              strokeDasharray="2,2"
                            />
                            {m.foodCostPct !== null && (
                              <rect
                                x="0"
                                y="2"
                                width={Math.max(2, fcWidth)}
                                height="10"
                                rx="2"
                                fill={fcStyle.barColor}
                              />
                            )}
                          </svg>
                          <span className={`text-[10px] font-bold tabular-nums w-10 text-right ${fcStyle.textClass}`}>
                            {formatPct(m.foodCostPct, 0)}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* ==============================================================
            PÁGINAS SIGUIENTES: DESGLOSE ECONÓMICO PLATO A PLATO
           ============================================================== */}
        <section className="px-7 py-7 sm:px-9 sm:py-8 print:px-0 print:py-0 border-t border-stone-200 print:border-t-0">
          <div className="mb-5 pb-2 border-b-2 border-[#0F4C5C] flex items-baseline justify-between gap-2 avoid-break-after">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-widest text-teal-700 block">
                {report.menuName}
              </span>
              <h2 className="text-lg font-display font-bold text-stone-900">
                Desglose Económico Detallado Plato a Plato
              </h2>
            </div>
            <span className="text-[11px] text-stone-500">
              Escandallo financiero por 1 ración · Subrecetas expandidas
            </span>
          </div>

          <div className="space-y-7">
            {culinaryDishes.map((dish, dishIdx) => {
              const m = summary.dishMetricsMap[dish.id];
              const fcStyle = getFoodCostStyle(m.foodCostPct);
              const directPctOfDish = m.totalCost > 0 ? (m.directCost / m.totalCost) * 100 : 0;
              const subPctOfDish = m.totalCost > 0 ? (m.subRecipesCost / m.totalCost) * 100 : 0;

              return (
                <article key={dish.id} className="dish-financial-block border border-stone-200 rounded-lg overflow-hidden bg-white">
                  {/* Cabecera del plato + barra de KPIs individuales */}
                  <div className="bg-slate-50 border-b border-stone-200 px-4 py-3 print-exact avoid-break-after">
                    <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2.5">
                      <div className="flex items-baseline gap-2 min-w-0">
                        <span className="text-xs font-extrabold text-[#0F4C5C] tabular-nums">
                          {String(dishIdx + 1).padStart(2, '0')}.
                        </span>
                        <EditableText
                          as="h3"
                          value={dish.name}
                          onChange={val => handleUpdateDish(dish.id, d => ({ ...d, name: val }))}
                          className="text-base font-display font-bold text-stone-900"
                        />
                        <span className="text-stone-300" aria-hidden="true">·</span>
                        <EditableText
                          value={dish.category}
                          onChange={val => handleUpdateDish(dish.id, d => ({ ...d, category: val }))}
                          className="text-xs font-medium text-stone-500"
                        />
                      </div>
                      <span className="text-[10px] text-stone-500 tabular-nums">
                        Peso en coste menú: <strong className="text-stone-800">{formatPct(m.weightOnMenuCostPct)}</strong>
                      </span>
                    </div>

                    {/* Barra resumen de 6 KPIs económicos del plato */}
                    <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-xs">
                      <div className="bg-white border border-stone-200/90 rounded px-2.5 py-1.5 print-exact">
                        <div className="text-[9px] font-semibold uppercase text-stone-500">Coste / rac.</div>
                        <div className="font-bold text-stone-900 tabular-nums mt-0.5">
                          {formatEur(m.totalCost)}
                        </div>
                      </div>
                      <div className="bg-white border border-stone-200/90 rounded px-2.5 py-1.5 print-exact">
                        <div className="text-[9px] font-semibold uppercase text-stone-500">PVP s/imp.</div>
                        <div className="font-bold text-stone-800 tabular-nums mt-0.5">
                          <EditableNumber
                            value={m.pvpNet}
                            onChange={val => handleDishPvpNetChange(dish.id, val)}
                            format={v => formatEur(v)}
                            align="left"
                            ariaLabel={`PVP sin impuestos de ${dish.name}`}
                          />
                        </div>
                      </div>
                      <div className="bg-white border border-stone-200/90 rounded px-2.5 py-1.5 print-exact">
                        <div className="text-[9px] font-semibold uppercase text-stone-500">
                          {report.taxLabel} (
                          <EditableNumber
                            value={dish.taxRate}
                            onChange={val => handleUpdateDish(dish.id, d => ({ ...d, taxRate: val }))}
                            format={v => `${v}%`}
                            max={50}
                            align="left"
                            ariaLabel={`Porcentaje impuesto de ${dish.name}`}
                          />
                          )
                        </div>
                        <div className="font-semibold text-stone-700 tabular-nums mt-0.5">
                          {formatEur(m.taxAmount)}
                        </div>
                      </div>
                      <div className="bg-teal-50/60 border border-teal-200 rounded px-2.5 py-1.5 print-exact">
                        <div className="text-[9px] font-semibold uppercase text-teal-800">PVP Final</div>
                        <div className="font-extrabold text-[#0F4C5C] tabular-nums mt-0.5">
                          <EditableNumber
                            value={dish.pvpFinal}
                            onChange={val => handleDishPvpFinalChange(dish.id, val)}
                            format={v => formatEur(v)}
                            align="left"
                            ariaLabel={`PVP final de ${dish.name}`}
                          />
                        </div>
                      </div>
                      <div className={`border rounded px-2.5 py-1.5 print-exact ${fcStyle.bgClass} ${fcStyle.borderClass}`}>
                        <div className="text-[9px] font-semibold uppercase text-stone-600">Food Cost</div>
                        <div className={`font-extrabold tabular-nums mt-0.5 ${fcStyle.textClass}`}>
                          {formatPct(m.foodCostPct)}
                        </div>
                      </div>
                      <div className="bg-white border border-stone-200/90 rounded px-2.5 py-1.5 print-exact">
                        <div className="text-[9px] font-semibold uppercase text-stone-500">Margen</div>
                        <div
                          className={`font-bold tabular-nums mt-0.5 ${
                            m.pvpNet <= 0
                              ? 'text-stone-400'
                              : m.contributionMarginEur < 0
                              ? 'text-red-700'
                              : 'text-emerald-800'
                          }`}
                        >
                          {m.pvpNet > 0 ? formatEur(m.contributionMarginEur) : '—'}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Cuerpo del plato: Ingredientes Directos + Subrecetas Expandidas */}
                  <div className="p-4 space-y-4">
                    {/* 1. Ingredientes Directos */}
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-1.5 avoid-break-after">
                        <h4 className="text-[11px] font-bold uppercase tracking-wider text-stone-600">
                          Ingredientes directos (por 1 ración)
                        </h4>
                        <button
                          type="button"
                          onClick={() => handleAddTempIngredient(dish.id)}
                          className="no-print text-[11px] font-semibold text-teal-700 hover:text-teal-900 inline-flex items-center gap-1"
                        >
                          <Plus size={12} />
                          Añadir línea
                        </button>
                      </div>

                      {dish.directIngredients.length > 0 ? (
                        <table className="w-full text-xs border-collapse">
                          <thead>
                            <tr className="bg-stone-100 text-stone-700 border-y border-stone-200 print-exact">
                              <th className="py-1.5 px-2 text-left font-semibold">Ingrediente</th>
                              <th className="py-1.5 px-2 text-right font-semibold w-32">Cantidad / rac.</th>
                              <th className="py-1.5 px-2 text-right font-semibold w-28">Coste unit. (€)</th>
                              <th className="py-1.5 px-2 text-right font-semibold w-28">Coste / rac. (€)</th>
                              <th className="py-1.5 px-2 text-right font-semibold w-20">% s/ Plato</th>
                              <th className="no-print py-1.5 w-7" />
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-stone-100">
                            {dish.directIngredients.map(ing => {
                              const lineCost = (Number(ing.quantity) || 0) * (Number(ing.unitCost) || 0);
                              const linePct = m.totalCost > 0 ? (lineCost / m.totalCost) * 100 : 0;

                              return (
                                <tr key={ing.id} className="avoid-break">
                                  <td className="py-1.5 px-2 text-stone-900 font-medium">
                                    <EditableText
                                      value={ing.name}
                                      onChange={val =>
                                        handleUpdateDish(dish.id, d => ({
                                          ...d,
                                          directIngredients: d.directIngredients.map(item =>
                                            item.id === ing.id ? { ...item, name: val } : item
                                          )
                                        }))
                                      }
                                    />
                                  </td>
                                  <td className="py-1.5 px-2 text-right text-stone-700 tabular-nums whitespace-nowrap">
                                    <EditableNumber
                                      value={ing.quantity}
                                      onChange={val =>
                                        handleUpdateDish(dish.id, d => ({
                                          ...d,
                                          directIngredients: d.directIngredients.map(item =>
                                            item.id === ing.id ? { ...item, quantity: val } : item
                                          )
                                        }))
                                      }
                                      format={formatQty}
                                      ariaLabel={`Cantidad de ${ing.name}`}
                                    />{' '}
                                    <EditableText
                                      value={ing.unit}
                                      onChange={val =>
                                        handleUpdateDish(dish.id, d => ({
                                          ...d,
                                          directIngredients: d.directIngredients.map(item =>
                                            item.id === ing.id ? { ...item, unit: val } : item
                                          )
                                        }))
                                      }
                                      className="text-stone-500"
                                    />
                                  </td>
                                  <td className="py-1.5 px-2 text-right text-stone-700 tabular-nums whitespace-nowrap">
                                    <EditableNumber
                                      value={ing.unitCost}
                                      onChange={val =>
                                        handleUpdateDish(dish.id, d => ({
                                          ...d,
                                          directIngredients: d.directIngredients.map(item =>
                                            item.id === ing.id ? { ...item, unitCost: val } : item
                                          )
                                        }))
                                      }
                                      format={v => formatEur(v, 2)}
                                      ariaLabel={`Coste unitario de ${ing.name}`}
                                    />
                                  </td>
                                  <td className="py-1.5 px-2 text-right font-semibold text-stone-900 tabular-nums whitespace-nowrap">
                                    {formatEur(lineCost, 3)}
                                  </td>
                                  <td className="py-1.5 px-2 text-right text-stone-600 tabular-nums whitespace-nowrap">
                                    {formatPct(linePct, 1)}
                                  </td>
                                  <td className="no-print py-1.5 text-center">
                                    <button
                                      type="button"
                                      onClick={() => handleRemoveDirectIngredient(dish.id, ing.id)}
                                      className="text-stone-300 hover:text-red-600 p-0.5 rounded transition-colors"
                                      title="Quitar línea del informe"
                                    >
                                      <Trash2 size={13} />
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      ) : dish.subRecipes.length > 0 ? (
                        <p className="text-xs text-stone-500 italic py-1">
                          Este plato no tiene ingredientes directos sueltos; todo su coste proviene de las subrecetas desglosadas a continuación.
                        </p>
                      ) : (
                        <div className="flex items-center justify-between py-2 px-3 rounded bg-stone-50 border border-stone-200 text-xs text-stone-600">
                          <span className="italic">Receta sin escandallo de ingredientes registrado (coste manual por ración):</span>
                          <EditableNumber
                            value={dish.manualBaseCost}
                            onChange={val =>
                              handleUpdateDish(dish.id, d => ({ ...d, manualBaseCost: val }))
                            }
                            format={v => formatEur(v)}
                            className="font-bold text-stone-900"
                            ariaLabel={`Coste manual de ${dish.name}`}
                          />
                        </div>
                      )}
                    </div>

                    {/* 2. Desglose completo y recursivo de Subrecetas */}
                    {dish.subRecipes.length > 0 && (
                      <div>
                        <h4 className="text-[11px] font-bold uppercase tracking-wider text-teal-800 mb-1 avoid-break-after">
                          Desglose completo de subrecetas ({dish.subRecipes.length})
                        </h4>
                        <div className="space-y-2.5">
                          {dish.subRecipes.map(subNode => (
                            <SubRecipeBlock
                              key={subNode.id}
                              node={subNode}
                              dishTotalCost={m.totalCost}
                              onUpdateNode={(targetSubId, updater) =>
                                handleUpdateDish(dish.id, d => ({
                                  ...d,
                                  subRecipes: updateSubRecipeTree(d.subRecipes, targetSubId, updater)
                                }))
                              }
                            />
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Pie de verificación económica del plato */}
                  <div className="bg-slate-100/90 border-t border-stone-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs tabular-nums print-exact avoid-break">
                    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-stone-600">
                      <span>
                        Subtotal ingredientes directos:{' '}
                        <strong className="text-stone-900">{formatEur(m.directCost, 3)}</strong>{' '}
                        <span className="text-[10px] text-stone-500">({formatPct(directPctOfDish, 1)})</span>
                      </span>
                      <span>
                        Subtotal subrecetas:{' '}
                        <strong className="text-stone-900">{formatEur(m.subRecipesCost, 3)}</strong>{' '}
                        <span className="text-[10px] text-stone-500">({formatPct(subPctOfDish, 1)})</span>
                      </span>
                    </div>
                    <div className="inline-flex items-center gap-1.5 font-extrabold text-[#0F4C5C] text-sm">
                      <Check size={14} className="text-teal-700" />
                      <span>Coste total verificado / ración:</span>
                      <span>{formatEur(m.totalCost)}</span>
                    </div>
                  </div>
                </article>
              );
            })}

            {/* Conceptos extra (si existen en el menú) */}
            {extraDishes.length > 0 && (
              <article className="border border-stone-200 rounded-lg overflow-hidden bg-white avoid-break">
                <div className="bg-slate-50 border-b border-stone-200 px-4 py-2.5 print-exact">
                  <h3 className="text-sm font-bold text-[#0F4C5C]">
                    Otros conceptos económicos del menú
                  </h3>
                </div>
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-stone-100 text-stone-700 border-b border-stone-200 print-exact">
                      <th className="py-1.5 px-3 text-left font-semibold">Concepto</th>
                      <th className="py-1.5 px-3 text-right font-semibold w-28">Coste / rac.</th>
                      <th className="py-1.5 px-3 text-right font-semibold w-28">PVP Final</th>
                      <th className="py-1.5 px-3 text-right font-semibold w-24">% Coste Menú</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {extraDishes.map(extra => {
                      const m = summary.dishMetricsMap[extra.id];
                      return (
                        <tr key={extra.id}>
                          <td className="py-2 px-3 font-medium text-stone-900">
                            <EditableText
                              value={extra.name}
                              onChange={val => handleUpdateDish(extra.id, d => ({ ...d, name: val }))}
                            />
                          </td>
                          <td className="py-2 px-3 text-right font-semibold text-stone-900 tabular-nums">
                            <EditableNumber
                              value={extra.manualBaseCost}
                              onChange={val =>
                                handleUpdateDish(extra.id, d => ({ ...d, manualBaseCost: val }))
                              }
                              format={v => formatEur(v)}
                              ariaLabel={`Coste de ${extra.name}`}
                            />
                          </td>
                          <td className="py-2 px-3 text-right font-semibold text-[#0F4C5C] tabular-nums">
                            <EditableNumber
                              value={extra.pvpFinal}
                              onChange={val => handleDishPvpFinalChange(extra.id, val)}
                              format={v => formatEur(v)}
                              ariaLabel={`PVP final de ${extra.name}`}
                            />
                          </td>
                          <td className="py-2 px-3 text-right text-stone-600 tabular-nums">
                            {formatPct(m.weightOnMenuCostPct)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </article>
            )}
          </div>

          {/* Pie editorial discreto del informe */}
          <footer className="mt-8 pt-3 border-t border-stone-200 flex flex-wrap items-center justify-between gap-2 text-[10px] text-stone-400">
            <span>
              Informe Financiero de Menú · {report.menuName}
            </span>
            <span className="tabular-nums">
              Coste total MP: {formatEur(summary.totalCost)} · PVP Final: {formatEur(summary.pvpFinal)} · Food Cost:{' '}
              {formatPct(summary.globalFoodCostPct)}
            </span>
          </footer>
        </section>
      </main>
    </div>
  );
}
