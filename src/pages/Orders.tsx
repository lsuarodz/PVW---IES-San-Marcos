import React, { useState, useRef, useEffect, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import { useData } from '../context/DataContext';
import { useToast } from '../context/ToastContext';
import { Search, ShoppingCart, Plus, Trash2, Calculator, Printer, User, Calendar, CheckSquare, Square, CheckCircle, ListFilter, Trash, FolderOpen, PlusCircle, X, ArrowLeft, AlertCircle, MessageSquare, Eye, PackagePlus, FileText, Lock, Unlock, Clock, AlertTriangle, ChefHat, ChevronDown, ChevronUp, Undo2, CalendarDays, CalendarCheck, Sparkles, ArrowRight, Archive } from 'lucide-react';
import MenuTile from '../components/MenuTile';
import ArchivedOrdersModal from '../components/ArchivedOrdersModal';
import TeacherOrderHistoryModal from '../components/TeacherOrderHistoryModal';
import { generatePDF } from '../utils/pdf';
import { canViewItem } from '../utils/visibility';
import { checkOrderCutoffStatus, DAYS_OF_WEEK, CutoffStatus, WeeklyCycle, getWeeklyCycles, isOrderInCurrentWeek, getOrderPlannedCycle, isOrderPlannedForCycle } from '../utils/orderCutoff';
import { Recipe, Ingredient, Order, OrderItem } from '../types';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { doc, setDoc, deleteDoc, updateDoc, collection } from 'firebase/firestore';

function formatTeacherName(fullName: string): string {
  if (!fullName) return '';
  if (fullName === 'Profesor' || fullName === 'Mi Pedido') return fullName;
  const parts = fullName.trim().split(/\s+/);
  if (parts.length <= 2) {
    return fullName;
  }
  return parts.slice(0, -1).join(' ');
}

function extractFirstName(fullName?: string): string {
  if (!fullName) return 'Docente';
  const clean = fullName.trim();
  if (clean === 'Profesor' || clean === 'Docente' || clean === 'Mi Pedido') return clean;
  
  const parts = clean.split(/\s+/);
  if (parts.length <= 1) return parts[0];

  const lowerTwo = (parts[0] + ' ' + parts[1]).toLowerCase();
  const compoundFirstNames = [
    'juan carlos', 'juan manuel', 'juan antonio', 'juan jose', 'juan ramon',
    'jose antonio', 'jose manuel', 'jose luis', 'jose maria', 'jose miguel', 'jose carlos', 'jose angel',
    'maria jose', 'maria teresa', 'maria carmen', 'maria jesus', 'maria dolores', 'maria pilar', 'maria elena', 'maria angeles', 'maria luisa', 'maria isabel',
    'ana maria', 'ana belen', 'ana isabel',
    'francisco javier', 'francisco jose', 'francisco manuel',
    'miguel angel', 'carlos alberto', 'luis miguel', 'victor manuel'
  ];

  if (compoundFirstNames.includes(lowerTwo) && parts.length > 2) {
    return `${parts[0]} ${parts[1]}`;
  }

  if (parts.length > 3 && parts[0].toLowerCase() === 'maria' && parts[1].toLowerCase() === 'del') {
    return `${parts[0]} ${parts[1]} ${parts[2]}`;
  }

  return parts[0];
}

function generateAutoOrderTitle(userName?: string, isEvent?: boolean, eventName?: string): string {
  const firstName = extractFirstName(userName);
  if (isEvent && eventName && eventName.trim()) {
    return `Pedido de ${firstName} · Evento: ${eventName.trim()}`;
  }
  if (isEvent) {
    return `Pedido de ${firstName} · Evento Especial`;
  }
  return `Pedido de ${firstName}`;
}

interface DetailedIngredient {
  id: string;
  name: string;
  quantity: number;
  formattedQuantity: string;
  unit: string;
  provider?: string;
  isSubRecipe?: boolean;
  isExcluded?: boolean;
  notes?: string;
  subIngredients?: DetailedIngredient[];
}

function getDetailedRecipeIngredients(
  recipeId: string,
  quantity: number,
  allRecipes: Recipe[],
  allIngredients: Ingredient[],
  excludedIngredientIds: string[] = [],
  ingredientNotes: Record<string, string> = {},
  basePortionsOverride?: number,
  visited = new Set<string>()
): DetailedIngredient[] {
  if (visited.has(recipeId)) return [];
  visited.add(recipeId);

  const recipe = allRecipes.find(r => r.id === recipeId);
  if (!recipe || !recipe.ingredients) return [];

  const basePortions = (basePortionsOverride && basePortionsOverride > 0)
    ? basePortionsOverride
    : ((recipe.portions && recipe.portions > 0) 
        ? recipe.portions 
        : (recipe.yieldQuantity && recipe.yieldQuantity > 0 ? recipe.yieldQuantity : 1));
  const multiplier = quantity / basePortions;

  return recipe.ingredients.map(ri => {
    const isExcluded = excludedIngredientIds.includes(ri.ingredientId);
    const notes = ingredientNotes[ri.ingredientId] || '';
    const ing = allIngredients.find(i => i.id === ri.ingredientId);
    if (ing) {
      const totalQty = ri.quantity * multiplier;
      const rounded = Number(totalQty.toFixed(3));
      const formattedQuantity = rounded % 1 === 0 ? rounded.toString() : rounded.toFixed(rounded < 0.01 ? 3 : 2);
      return {
        id: ing.id,
        name: ing.nameES,
        quantity: totalQty,
        formattedQuantity,
        unit: ing.unit || 'ud',
        provider: ing.provider || '',
        isSubRecipe: false,
        isExcluded,
        notes
      };
    } else {
      const subRecipe = allRecipes.find(r => r.id === ri.ingredientId);
      if (subRecipe) {
        const subBasePortions = (subRecipe.portions && subRecipe.portions > 0) 
          ? subRecipe.portions 
          : (subRecipe.yieldQuantity && subRecipe.yieldQuantity > 0 ? subRecipe.yieldQuantity : 1);
        const subQty = ri.quantity * multiplier;
        const rounded = Number(subQty.toFixed(3));
        const formattedQuantity = rounded % 1 === 0 ? rounded.toString() : rounded.toFixed(rounded < 0.01 ? 3 : 2);
        const children = getDetailedRecipeIngredients(
          subRecipe.id,
          subQty,
          allRecipes,
          allIngredients,
          excludedIngredientIds,
          ingredientNotes,
          undefined,
          new Set(visited)
        );
        return {
          id: subRecipe.id,
          name: subRecipe.nameES,
          quantity: subQty,
          formattedQuantity,
          unit: subRecipe.yieldUnit || (subRecipe.portions ? 'rac.' : 'kg'),
          provider: 'Elaboración interna',
          isSubRecipe: true,
          isExcluded,
          notes,
          subIngredients: children
        };
      } else {
        const totalQty = ri.quantity * multiplier;
        const rounded = Number(totalQty.toFixed(3));
        return {
          id: ri.ingredientId,
          name: 'Ingrediente no encontrado',
          quantity: totalQty,
          formattedQuantity: rounded.toString(),
          unit: 'ud',
          isSubRecipe: false,
          isExcluded,
          notes
        };
      }
    }
  });
}

function DetailedIngredientsBreakdown({
  detailedIngredients,
  recipeTypeLabel,
  quantity,
  unitLabel,
  basePortions,
  isCollapsed,
  onToggleCollapse,
  isEditable = false,
  onToggleExclude,
  onUpdateNote
}: {
  detailedIngredients: DetailedIngredient[];
  recipeTypeLabel: string;
  quantity: number | string;
  unitLabel: string;
  basePortions?: number;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  isEditable?: boolean;
  onToggleExclude?: (ingredientId: string) => void;
  onUpdateNote?: (ingredientId: string, note: string) => void;
}) {
  const [openNoteFor, setOpenNoteFor] = useState<Record<string, boolean>>({});

  const activeIngredients = detailedIngredients.filter(i => !i.isExcluded);
  const excludedIngredients = detailedIngredients.filter(i => i.isExcluded);

  if (isCollapsed && onToggleCollapse) {
    return (
      <button
        type="button"
        onClick={onToggleCollapse}
        className="text-[11px] text-teal-700 hover:text-teal-800 font-semibold inline-flex items-center gap-1.5 py-1 px-2.5 rounded-lg bg-teal-50/70 hover:bg-teal-100 border border-teal-200/60 transition-colors cursor-pointer"
        title="Desplegar ingredientes pormenorizados"
      >
        <ChefHat size={13} className="text-teal-600" />
        <span>Ver {activeIngredients.length} ingredientes pormenorizados</span>
        {excludedIngredients.length > 0 && (
          <span className="text-[10px] text-red-700 bg-red-100 border border-red-200 px-1.5 py-0.2 rounded-full font-bold">
            {excludedIngredients.length} {excludedIngredients.length === 1 ? 'omitido' : 'omitidos'}
          </span>
        )}
        <ChevronDown size={13} className="text-teal-600" />
      </button>
    );
  }

  const effectiveMultiplier = basePortions && basePortions > 0 
    ? (Number(quantity) || 0) / basePortions 
    : 1;

  return (
    <div className="bg-white border border-teal-200/90 rounded-xl p-3 shadow-2xs">
      <div className="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-teal-100">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] font-bold uppercase tracking-wider text-teal-900 flex items-center gap-1.5">
            <ChefHat size={14} className="text-teal-600 shrink-0" />
            Ingredientes Pormenorizados ({recipeTypeLabel})
          </span>
          <span className="text-[10px] text-teal-800 bg-teal-50 border border-teal-200 px-2 py-0.5 rounded-full font-semibold">
            Para {quantity || 0} {unitLabel}
            {basePortions && basePortions > 0 ? (
              <span className="text-teal-700 font-bold ml-1.5 font-mono">
                (Escandallo base: {basePortions} rac. • Factor: ×{effectiveMultiplier.toFixed(2)})
              </span>
            ) : null}
          </span>
          <span className="text-[10px] text-stone-500 font-medium">
            ({activeIngredients.length} {activeIngredients.length === 1 ? 'materia prima en pedido' : 'materias primas en pedido'})
          </span>
          {excludedIngredients.length > 0 && (
            <span className="text-[10px] text-red-800 bg-red-100 border border-red-200 px-2 py-0.5 rounded-full font-bold">
              {excludedIngredients.length} {excludedIngredients.length === 1 ? 'excluido solo de este pedido' : 'excluidos solo de este pedido'}
            </span>
          )}
        </div>
        {onToggleCollapse && (
          <button
            type="button"
            onClick={onToggleCollapse}
            className="text-[11px] font-medium text-stone-400 hover:text-stone-700 transition-colors inline-flex items-center gap-1 cursor-pointer px-2 py-0.5 rounded hover:bg-stone-100 shrink-0"
            title="Ocultar ingredientes pormenorizados"
          >
            <span>Ocultar desglose</span>
            <ChevronUp size={13} />
          </button>
        )}
      </div>

      {detailedIngredients.length === 0 ? (
        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 flex items-center gap-2">
          <AlertCircle size={14} className="text-amber-600 shrink-0" />
          <span>Este {recipeTypeLabel.toLowerCase()} no tiene ingredientes dados de alta en su escandallo técnico.</span>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="text-[10px] text-stone-500 uppercase tracking-wider border-b border-stone-100">
                <th className="pb-1.5 font-semibold">Ingrediente / Materia Prima</th>
                <th className="pb-1.5 font-semibold text-right w-24">Cantidad</th>
                <th className="pb-1.5 font-semibold text-right w-16">Unidad</th>
                <th className="pb-1.5 font-semibold pl-3 w-40">Proveedor habitual</th>
                {isEditable && (
                  <th className="pb-1.5 font-semibold text-center w-28">Acciones</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {detailedIngredients.map((ing, ingIdx) => {
                const isNoteOpen = openNoteFor[ing.id];
                return (
                  <React.Fragment key={`${ing.id}-${ingIdx}`}>
                    <tr className={`transition-colors ${ing.isExcluded ? 'bg-red-50/30 text-stone-400' : 'hover:bg-teal-50/30'}`}>
                      <td className="py-1.5 font-medium text-stone-800">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {ing.isSubRecipe ? (
                            <span className="text-[9px] font-bold text-orange-800 bg-orange-100 border border-orange-200 px-1.5 py-0.2 rounded">
                              Elaborado
                            </span>
                          ) : (
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${ing.isExcluded ? 'bg-red-300' : 'bg-teal-500'}`}></span>
                          )}
                          <span className={`font-semibold ${ing.isExcluded ? 'line-through text-stone-400' : 'text-stone-900'}`}>
                            {ing.name}
                          </span>
                          {ing.isExcluded && (
                            <span className="text-[9px] font-bold text-red-700 bg-red-100 border border-red-200 px-1.5 py-0.2 rounded no-underline">
                              Omitido en pedido
                            </span>
                          )}
                        </div>

                        {/* Anotación para compras visible bajo el nombre */}
                        {ing.notes && !isNoteOpen && !ing.isExcluded && (
                          <div
                            onClick={() => isEditable && setOpenNoteFor(prev => ({ ...prev, [ing.id]: true }))}
                            className={`mt-1 text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-0.5 inline-flex items-center gap-1.5 font-medium max-w-full ${isEditable ? 'cursor-pointer hover:bg-amber-100' : ''}`}
                            title={isEditable ? 'Clic para editar anotación para compras' : 'Anotación para compras'}
                          >
                            <MessageSquare size={11} className="text-amber-600 shrink-0" />
                            <span className="truncate max-w-md"><strong>Nota compras:</strong> {ing.notes}</span>
                          </div>
                        )}
                      </td>
                      <td className={`py-1.5 text-right font-mono font-bold ${ing.isExcluded ? 'line-through text-stone-400' : 'text-stone-900'}`}>
                        {ing.formattedQuantity}
                      </td>
                      <td className={`py-1.5 text-right font-mono ${ing.isExcluded ? 'text-stone-400' : 'text-stone-600'}`}>
                        {ing.unit}
                      </td>
                      <td className="py-1.5 pl-3 text-stone-500 text-[11px] truncate max-w-[160px]">
                        {ing.provider ? (
                          <span className="bg-stone-50 border border-stone-200/80 px-1.5 py-0.5 rounded text-stone-700">
                            {ing.provider}
                          </span>
                        ) : (
                          <span className="text-stone-400 italic">-</span>
                        )}
                      </td>
                      {isEditable && (
                        <td className="py-1.5 text-center whitespace-nowrap">
                          <div className="inline-flex items-center justify-center gap-1">
                            {ing.isExcluded ? (
                              <button
                                type="button"
                                onClick={() => onToggleExclude?.(ing.id)}
                                className="text-[11px] font-semibold text-teal-700 hover:text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 px-2 py-0.5 rounded-md inline-flex items-center gap-1 transition-colors cursor-pointer"
                                title="Restaurar este ingrediente en el pedido"
                              >
                                <Undo2 size={12} />
                                <span>Restaurar</span>
                              </button>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setOpenNoteFor(prev => ({ ...prev, [ing.id]: !prev[ing.id] }))}
                                  className={`p-1 rounded text-xs font-semibold transition-colors inline-flex items-center gap-1 cursor-pointer ${
                                    ing.notes
                                      ? 'bg-amber-100 text-amber-800 hover:bg-amber-200 border border-amber-300'
                                      : 'text-stone-400 hover:text-stone-700 hover:bg-stone-100'
                                  }`}
                                  title={ing.notes ? `Nota para compras: "${ing.notes}"` : 'Añadir anotación para el jefe de compras'}
                                >
                                  <MessageSquare size={12} className={ing.notes ? 'text-amber-700' : 'text-stone-400'} />
                                  <span className="text-[10px] hidden sm:inline">{ing.notes ? 'Nota' : '+ Nota'}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onToggleExclude?.(ing.id)}
                                  className="p-1 text-stone-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors inline-flex items-center gap-0.5 cursor-pointer"
                                  title="Quitar este ingrediente solo de este pedido (la receta original no se modifica)"
                                >
                                  <Trash2 size={12} />
                                  <span className="text-[10px] hidden sm:inline">Quitar</span>
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>

                    {/* Fila expandible para escribir o editar la anotación para el jefe de compras */}
                    {isEditable && isNoteOpen && !ing.isExcluded && (
                      <tr className="bg-amber-50/70 border-b border-amber-200">
                        <td colSpan={isEditable ? 5 : 4} className="py-2 px-3">
                          <div className="flex items-center gap-2">
                            <MessageSquare size={13} className="text-amber-600 shrink-0 ml-1" />
                            <input
                              type="text"
                              value={ing.notes || ''}
                              onChange={(e) => onUpdateNote?.(ing.id, e.target.value)}
                              placeholder={`Anotación para el jefe de compras para "${ing.name}" (calibre, madurez, marca, etc.)...`}
                              className="flex-1 text-xs px-2.5 py-1 bg-white border border-amber-300 focus:border-amber-500 focus:ring-1 focus:ring-amber-400 rounded-md text-stone-900 placeholder:text-stone-400"
                              autoFocus={!ing.notes}
                            />
                            {ing.notes && (
                              <button
                                type="button"
                                onClick={() => {
                                  onUpdateNote?.(ing.id, '');
                                  setOpenNoteFor(prev => ({ ...prev, [ing.id]: false }));
                                }}
                                className="text-[11px] text-stone-400 hover:text-red-600 px-1 py-1 rounded transition-colors whitespace-nowrap cursor-pointer"
                                title="Borrar nota"
                              >
                                Borrar nota
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => setOpenNoteFor(prev => ({ ...prev, [ing.id]: false }))}
                              className="text-[11px] text-stone-700 hover:text-stone-900 font-semibold px-2.5 py-1 rounded bg-stone-100 hover:bg-stone-200 transition-colors whitespace-nowrap cursor-pointer"
                            >
                              Listo
                            </button>
                          </div>
                        </td>
                      </tr>
                    )}

                    {/* Sub-ingredientes de elaborados anidados */}
                    {ing.subIngredients && ing.subIngredients.length > 0 && (
                      ing.subIngredients.map((sub, subIdx) => {
                        const isSubNoteOpen = openNoteFor[sub.id];
                        return (
                          <React.Fragment key={`${sub.id}-${subIdx}`}>
                            <tr className={`text-[11px] transition-colors ${sub.isExcluded ? 'bg-red-50/20 text-stone-400' : 'bg-orange-50/20 text-stone-600'}`}>
                              <td className="py-1 pl-6">
                                <div className="flex items-center gap-1 flex-wrap">
                                  <span className="text-stone-300 font-mono">↳</span>
                                  <span className={sub.isExcluded ? 'line-through text-stone-400' : ''}>{sub.name}</span>
                                  {sub.isExcluded && (
                                    <span className="text-[8px] font-bold text-red-700 bg-red-100 border border-red-200 px-1 rounded ml-1 no-underline">
                                      Omitido
                                    </span>
                                  )}
                                </div>
                                {sub.notes && !isSubNoteOpen && !sub.isExcluded && (
                                  <div
                                    onClick={() => isEditable && setOpenNoteFor(prev => ({ ...prev, [sub.id]: true }))}
                                    className={`text-[10px] text-amber-900 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5 mt-0.5 ml-4 inline-flex items-center gap-1 font-medium ${isEditable ? 'cursor-pointer hover:bg-amber-100' : ''}`}
                                    title={isEditable ? 'Clic para editar anotación' : undefined}
                                  >
                                    <MessageSquare size={10} className="text-amber-600 shrink-0" />
                                    <span><strong>Nota:</strong> {sub.notes}</span>
                                  </div>
                                )}
                              </td>
                              <td className={`py-1 text-right font-mono ${sub.isExcluded ? 'line-through text-stone-400' : 'text-stone-700'}`}>
                                {sub.formattedQuantity}
                              </td>
                              <td className={`py-1 text-right font-mono ${sub.isExcluded ? 'text-stone-400' : 'text-stone-500'}`}>
                                {sub.unit}
                              </td>
                              <td className="py-1 pl-3 text-stone-400 text-[10px] truncate max-w-[160px]">
                                {sub.provider || '-'}
                              </td>
                              {isEditable && (
                                <td className="py-1 text-center whitespace-nowrap">
                                  <div className="inline-flex items-center justify-center gap-1">
                                    {sub.isExcluded ? (
                                      <button
                                        type="button"
                                        onClick={() => onToggleExclude?.(sub.id)}
                                        className="text-[10px] text-teal-700 hover:text-teal-900 font-semibold"
                                        title="Restaurar sub-ingrediente"
                                      >
                                        Restaurar
                                      </button>
                                    ) : (
                                      <>
                                        <button
                                          type="button"
                                          onClick={() => setOpenNoteFor(prev => ({ ...prev, [sub.id]: !prev[sub.id] }))}
                                          className="p-0.5 text-stone-400 hover:text-amber-700 cursor-pointer"
                                          title="Nota compras"
                                        >
                                          <MessageSquare size={11} className={sub.notes ? 'text-amber-600' : ''} />
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => onToggleExclude?.(sub.id)}
                                          className="p-0.5 text-stone-400 hover:text-red-600 cursor-pointer"
                                          title="Quitar sub-ingrediente solo de este pedido"
                                        >
                                          <Trash2 size={11} />
                                        </button>
                                      </>
                                    )}
                                  </div>
                                </td>
                              )}
                            </tr>
                            {isEditable && isSubNoteOpen && !sub.isExcluded && (
                              <tr className="bg-amber-50/70 border-b border-amber-200 text-[11px]">
                                <td colSpan={isEditable ? 5 : 4} className="py-1.5 px-3 pl-6">
                                  <div className="flex items-center gap-2">
                                    <MessageSquare size={11} className="text-amber-600 shrink-0" />
                                    <input
                                      type="text"
                                      value={sub.notes || ''}
                                      onChange={(e) => onUpdateNote?.(sub.id, e.target.value)}
                                      placeholder={`Nota para el jefe de compras para "${sub.name}"...`}
                                      className="flex-1 text-[11px] px-2 py-0.5 bg-white border border-amber-300 focus:border-amber-500 rounded text-stone-900"
                                      autoFocus={!sub.notes}
                                    />
                                    {sub.notes && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          onUpdateNote?.(sub.id, '');
                                          setOpenNoteFor(prev => ({ ...prev, [sub.id]: false }));
                                        }}
                                        className="text-[10px] text-stone-400 hover:text-red-600"
                                      >
                                        Borrar
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => setOpenNoteFor(prev => ({ ...prev, [sub.id]: false }))}
                                      className="text-[10px] font-semibold text-stone-700 bg-stone-100 hover:bg-stone-200 px-2 py-0.5 rounded"
                                    >
                                      Listo
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })
                    )}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

interface AggregatedIngredient {
  ingredientId: string;
  name: string;
  totalQuantity: number;
  unit: string;
  costPerUnit: number;
  totalCost: number;
  provider?: string;
  isCustom?: boolean;
  byTeacher: Record<string, number>; // maps teacherName -> quantity
  teacherNotes?: Record<string, string>; // maps teacherName -> note
}

interface TeacherIngredient {
  ingredientId: string;
  name: string;
  quantity: number;
  unit: string;
  costPerUnit: number;
  totalCost: number;
  provider?: string;
  isCustom?: boolean;
  notes?: string;
}

// Subcomponente de cuenta atrás para la hora límite semanal de pedidos
function OrderCountdownBadge({
  targetDate,
  isLocked,
  cutoffText,
  nextCutoffText,
}: {
  targetDate?: Date | null;
  isLocked: boolean;
  cutoffText?: string;
  nextCutoffText?: string;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!targetDate || isLocked) return;
    const interval = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => clearInterval(interval);
  }, [targetDate, isLocked]);

  if (isLocked) {
    return (
      <span
        className="inline-flex items-center justify-center text-center gap-1.5 text-[10px] font-bold leading-none bg-stone-100 text-stone-700 border border-stone-300 px-2.5 py-1 rounded-full uppercase tracking-wide shrink-0 shadow-2xs"
        title={`El plazo semanal de pedidos finalizó el ${cutoffText || ''}.`}
      >
        <Lock size={11} className="text-stone-500 shrink-0" />
        <span>Plazo cerrado</span>
      </span>
    );
  }

  if (!targetDate) return null;

  const diff = Math.max(0, targetDate.getTime() - now);
  if (diff <= 0) {
    return (
      <span
        className="inline-flex items-center justify-center text-center gap-1.5 text-[10px] font-bold leading-none bg-red-100 text-red-800 border border-red-300 px-2.5 py-1 rounded-full uppercase tracking-wide shrink-0 shadow-2xs"
        title="La hora límite semanal ha finalizado."
      >
        <Lock size={11} className="text-red-600 shrink-0" />
        <span>Plazo expirado</span>
      </span>
    );
  }

  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  const hours = Math.floor((diff / (1000 * 60 * 60)) % 24);
  const minutes = Math.floor((diff / (1000 * 60)) % 60);
  const seconds = Math.floor((diff / 1000) % 60);

  const isUrgent = diff < 2 * 60 * 60 * 1000; // Menos de 2 horas
  const isWarning = diff < 24 * 60 * 60 * 1000; // Menos de 24 horas

  const formattedTime =
    days > 0
      ? `${days}d ${hours.toString().padStart(2, '0')}h ${minutes.toString().padStart(2, '0')}m ${seconds.toString().padStart(2, '0')}s`
      : hours > 0
        ? `${hours}h ${minutes.toString().padStart(2, '0')}m ${seconds.toString().padStart(2, '0')}s`
        : `${minutes}m ${seconds.toString().padStart(2, '0')}s`;

  return (
    <span
      className={`inline-flex items-center justify-center text-center gap-1.5 text-[10px] font-bold leading-none px-2.5 py-1 rounded-full tracking-wide shrink-0 shadow-2xs transition-colors ${
        isUrgent
          ? 'bg-red-50 text-red-900 border border-red-300 animate-pulse'
          : isWarning
            ? 'bg-amber-50 text-amber-900 border border-amber-300'
            : 'bg-teal-50 text-teal-800 border border-teal-200'
      }`}
      title={`Hora límite semanal: ${nextCutoffText || cutoffText || ''}.`}
    >
      <Clock size={11} className={isUrgent ? 'text-red-600 shrink-0' : isWarning ? 'text-amber-700 shrink-0' : 'text-teal-600 shrink-0'} />
      <span className="uppercase text-[9px] text-stone-500 font-semibold hidden sm:inline">Quedan:</span>
      <span className="font-mono font-bold text-[11px] tracking-tight">{formattedTime}</span>
    </span>
  );
}

export default function Orders() {
  const { appUser, commissionMode } = useAuth();
  const isAdmin = appUser?.role === 'admin' || appUser?.role === 'docente';
  const canConsolidate = appUser?.role === 'admin' || appUser?.role === 'compras';
  const { users, recipes, ingredients, menus, settings, orders } = useData();
  const { showToast } = useToast();
  
  // Entry view state: null displays the initial 2-button landing choice menu
  const [entryChoice, setEntryChoice] = useState<'continue' | 'new' | 'consolidate' | 'future-planning' | null>(null);
  const [selectedPlanningCycle, setSelectedPlanningCycle] = useState<WeeklyCycle | null>(null);
  const [showConfirmNewModal, setShowConfirmNewModal] = useState(false);

  const [activeTab, setActiveTab] = useState<'create' | 'consolidate'>('create');
  
  // Weekly cycles computation (current week + 4 upcoming weeks)
  const weeklyCycles = useMemo(() => {
    return getWeeklyCycles(settings?.orderCutoff, 4);
  }, [settings?.orderCutoff]);

  const currentCycle = weeklyCycles[0];
  const futureCycles = useMemo(() => weeklyCycles.slice(1), [weeklyCycles]);
  
  // Create Tab States
  const [search, setSearch] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const searchBoxRef = useRef<HTMLDivElement>(null);
  const [orderItems, setOrderItems] = useState<(OrderItem & { inputValue?: string })[]>([]);
  const [orderTitle, setOrderTitle] = useState('');
  const [isEvent, setIsEvent] = useState(false);
  const [eventName, setEventName] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);

  // Anotaciones expandidas por item (key: `${type}-${id}`)
  const [expandedNotes, setExpandedNotes] = useState<Record<string, boolean>>({});

  // Desglose de ingredientes colapsados por item (key: `${type}-${id}`)
  const [collapsedIngredients, setCollapsedIngredients] = useState<Record<string, boolean>>({});

  // Modal para pedir producto fuera de catálogo
  const [showCustomModal, setShowCustomModal] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customQuantity, setCustomQuantity] = useState<number>(1);
  const [customUnit, setCustomUnit] = useState('ud');
  const [customNotes, setCustomNotes] = useState('');

  // Modal para previsualizar el pedido actual
  const [showOrderPreviewModal, setShowOrderPreviewModal] = useState(false);

  // Modal para ver detalles y anotaciones de un pedido (jefe de compras / admin)
  const [viewingOrderDetail, setViewingOrderDetail] = useState<Order | null>(null);

  // Consolidate Tab States
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [groupBy, setGroupBy] = useState<'provider' | 'teacher' | 'ingredient'>('provider');
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);

  // Security confirmation state for deleting an individual order
  const [orderToDelete, setOrderToDelete] = useState<{ id: string; title: string } | null>(null);

  // Security confirmation state for bulk deleting orders
  const [showBulkDeleteModal, setShowBulkDeleteModal] = useState(false);

  // Weekly order cutoff status & management states
  const cutoffStatus = useMemo(() => checkOrderCutoffStatus(settings?.orderCutoff), [settings?.orderCutoff]);
  const isLockedForCurrentUser = cutoffStatus.isLocked && !canConsolidate;
  const isCurrentWorkspaceLocked = useMemo(() => {
    // Si se está planificando una semana futura, el plazo de la semana actual no bloquea la planificación
    if (selectedPlanningCycle && selectedPlanningCycle.weekOffset > 0) {
      return false;
    }
    return isLockedForCurrentUser;
  }, [selectedPlanningCycle, isLockedForCurrentUser]);

  const editingOrder = useMemo(() => {
    if (!editingOrderId) return null;
    return orders.find(o => o.id === editingOrderId) || null;
  }, [editingOrderId, orders]);

  // Título generado automáticamente: "Pedido de {solo nombre del docente} (· Evento: {nombre})"
  const autoOrderTitle = useMemo(() => {
    return generateAutoOrderTitle(appUser?.name, isEvent, eventName);
  }, [appUser?.name, isEvent, eventName]);

  // Modal para que Compras confirme la eliminación de pedidos de esta semana
  const [showConfirmDeleteWeekModal, setShowConfirmDeleteWeekModal] = useState(false);
  const [showArchivedOrdersModal, setShowArchivedOrdersModal] = useState(false);
  const [showTeacherOrderHistoryModal, setShowTeacherOrderHistoryModal] = useState(false);

  // User's saved orders (sorted newest first)
  const mySavedOrders = useMemo(() => {
    return orders
      .filter(o => o.userId === appUser?.uid || (appUser?.name && o.userName === appUser.name))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [orders, appUser]);

  // Helper to find an order for a specific weekly cycle
  const getOrderForCycle = (cycle: WeeklyCycle) => {
    return mySavedOrders.find(o => {
      if (cycle.weekOffset === 0) {
        // En la semana actual NUNCA se devuelven pedidos marcados como plan futuro (isFuturePlan)
        return !o.isFuturePlan && isOrderInCurrentWeek(o, cycle);
      }
      if (o.targetCycleKey === cycle.key) return true;
      if (o.targetCycleStartDate) {
        const orderStartTime = new Date(o.targetCycleStartDate).getTime();
        return Math.abs(orderStartTime - cycle.startDate.getTime()) < 12 * 60 * 60 * 1000;
      }
      return false;
    });
  };

  // Pedido anterior de este docente que Compras aún no ha tramitado o eliminado
  const unresolvedPreviousOrder = useMemo(() => {
    return mySavedOrders.find(o => {
      // Excluir borradores y pedidos de planificación futura
      if (o.status === 'draft' || o.isFuturePlan) return false;
      // Cualquier pedido enviado sigue activo y pendiente de tramitación mientras Compras no lo haya eliminado
      return true;
    });
  }, [mySavedOrders]);

  const hasUnresolvedPreviousOrder = Boolean(unresolvedPreviousOrder);

  // Pedido planificado por el usuario cuya fecha objetivo corresponde a esta semana
  const plannedOrderForCurrentWeek = useMemo(() => {
    return mySavedOrders.find(o => Boolean(o.isFuturePlan && (o.targetCycleKey === currentCycle.key || isOrderPlannedForCycle(o, currentCycle))));
  }, [mySavedOrders, currentCycle]);

  // User's order for the CURRENT week (solo pedidos activos de esta semana, nunca planes futuros sin activar)
  const userCurrentOrder = useMemo(() => {
    return getOrderForCycle(currentCycle) || null;
  }, [mySavedOrders, currentCycle]);

  // Count of future orders planned by this user
  const futurePlannedCount = useMemo(() => {
    return futureCycles.filter(c => Boolean(getOrderForCycle(c))).length;
  }, [futureCycles, mySavedOrders]);

  // Order active in current workspace (or null if none)
  const userSavedOrder = useMemo(() => {
    if (selectedPlanningCycle && selectedPlanningCycle.weekOffset > 0) {
      return getOrderForCycle(selectedPlanningCycle) || null;
    }
    return userCurrentOrder || (hasUnresolvedPreviousOrder ? unresolvedPreviousOrder : null);
  }, [selectedPlanningCycle, userCurrentOrder, hasUnresolvedPreviousOrder, unresolvedPreviousOrder]);

  // Pedido actualmente en edición o espacio de trabajo
  const currentActiveOrder = useMemo(() => {
    if (editingOrderId) {
      return orders.find(o => o.id === editingOrderId) || null;
    }
    return userSavedOrder;
  }, [editingOrderId, orders, userSavedOrder]);

  // Si el pedido actual ya ha sido enviado a consolidación o si sigue en borrador / sin enviar
  const isCurrentOrderSent = Boolean(currentActiveOrder && currentActiveOrder.status !== 'draft');

  // Activar un pedido planificado cuando Compras ya ha eliminado los anteriores y abierto la semana
  const handleActivatePlannedOrder = async (orderToActivate: Order) => {
    setSelectedPlanningCycle(null);
    setEditingOrderId(orderToActivate.id);
    setIsEvent(Boolean(orderToActivate.isEvent));
    setEventName(orderToActivate.eventName || '');
    const cleanTitle = generateAutoOrderTitle(appUser?.name, Boolean(orderToActivate.isEvent), orderToActivate.eventName);
    setOrderTitle(cleanTitle);
    const hydratedItems = orderToActivate.items.map(item => {
      if (item.type === 'recipe' && !item.basePortions) {
        const rec = recipes.find(r => r.id === item.id);
        const base = rec ? (rec.portions && rec.portions > 0 ? rec.portions : (rec.yieldQuantity && rec.yieldQuantity > 0 ? rec.yieldQuantity : 1)) : 1;
        return { ...item, basePortions: base };
      }
      return item;
    });
    setOrderItems(hydratedItems);

    try {
      await updateDoc(doc(db, 'orders', orderToActivate.id), {
        title: cleanTitle,
        isFuturePlan: false,
        targetCycleKey: currentCycle.key,
        targetCycleStartDate: currentCycle.startDate.toISOString(),
        targetCycleEndDate: currentCycle.endDate.toISOString(),
        weekLabel: currentCycle.label,
        status: 'draft',
        isEvent: Boolean(orderToActivate.isEvent),
        ...(orderToActivate.eventName ? { eventName: orderToActivate.eventName } : {})
      });
      showToast(`Pedido activado para esta semana. Ya puedes revisarlo y enviarlo a consolidación.`, 'success');
    } catch (e) {
      console.warn('Notice activating planned order:', e);
    }
    setActiveTab('create');
    setEntryChoice('continue');
  };

  // Planificar un pedido histórico/archivado para una semana posterior
  const handlePlanFutureOrderFromArchive = async (
    sourceOrder: Order | any,
    targetCycle: WeeklyCycle,
    openInEditor: boolean = false
  ) => {
    setIsSaving(true);
    try {
      const targetUserId = sourceOrder.userId || appUser?.uid || (auth.currentUser ? auth.currentUser.uid : 'user');
      const targetUserName = sourceOrder.userName || appUser?.name || 'Docente';

      // Comprobar si el docente ya tiene un pedido planificado para esta semana objetivo
      const existingFutureOrder = orders.find(
        o =>
          (o.userId === targetUserId || o.userName === targetUserName) &&
          (o.targetCycleKey === targetCycle.key || isOrderPlannedForCycle(o, targetCycle))
      );

      const targetOrderId = existingFutureOrder
        ? existingFutureOrder.id
        : `order-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;

      // Limpiar y sanear artículos
      const cleanedItems: OrderItem[] = (sourceOrder.items || []).map((item: OrderItem) => {
        const clean: OrderItem = {
          id: item.id,
          type: item.type,
          quantity: item.quantity
        };
        if (item.justification) clean.justification = item.justification;
        if (item.notes && item.notes.trim()) clean.notes = item.notes.trim();
        if (item.excludedIngredientIds && item.excludedIngredientIds.length > 0) {
          clean.excludedIngredientIds = item.excludedIngredientIds;
        }
        if (item.ingredientNotes && Object.keys(item.ingredientNotes).length > 0) {
          const validNotes: Record<string, string> = {};
          Object.entries(item.ingredientNotes).forEach(([k, v]) => {
            if (v && v.trim()) validNotes[k] = v.trim();
          });
          if (Object.keys(validNotes).length > 0) {
            clean.ingredientNotes = validNotes;
          }
        }
        if (item.customName) clean.customName = item.customName;
        if (item.customUnit) clean.customUnit = item.customUnit;
        if (item.customProvider) clean.customProvider = item.customProvider;
        if (item.customEstimatedPrice !== undefined && item.customEstimatedPrice !== null) {
          clean.customEstimatedPrice = item.customEstimatedPrice;
        }
        if (item.basePortions && item.basePortions > 0) {
          clean.basePortions = item.basePortions;
        }
        return clean;
      });

      const baseTitle = generateAutoOrderTitle(targetUserName, Boolean(sourceOrder.isEvent), sourceOrder.eventName);
      const titleStr = `${baseTitle} (${targetCycle.shortLabel})`;

      const plannedOrderDoc: Order = {
        id: targetOrderId,
        title: titleStr,
        userId: targetUserId,
        userName: targetUserName,
        items: cleanedItems,
        createdAt: new Date().toISOString(),
        status: 'draft',
        isEvent: Boolean(sourceOrder.isEvent),
        ...(sourceOrder.eventName ? { eventName: sourceOrder.eventName } : {}),
        targetCycleKey: targetCycle.key,
        targetCycleStartDate: targetCycle.startDate.toISOString(),
        targetCycleEndDate: targetCycle.endDate.toISOString(),
        weekLabel: targetCycle.label,
        isFuturePlan: true,
      };

      await setDoc(doc(db, 'orders', targetOrderId), plannedOrderDoc);

      showToast(
        `Pedido planificado para ${targetCycle.shortLabel} añadido desde el historial. Cuando llegue esa semana, aparecerá un aviso para añadirlo a tu pedido activo.`,
        'success'
      );

      if (openInEditor) {
        setSelectedPlanningCycle(targetCycle);
        setEditingOrderId(targetOrderId);
        setOrderTitle(titleStr);
        setIsEvent(Boolean(sourceOrder.isEvent));
        setEventName(sourceOrder.eventName || '');
        const hydratedItems = cleanedItems.map(item => {
          if (item.type === 'recipe' && !item.basePortions) {
            const rec = recipes.find(r => r.id === item.id);
            const base = rec ? (rec.portions && rec.portions > 0 ? rec.portions : (rec.yieldQuantity && rec.yieldQuantity > 0 ? rec.yieldQuantity : 1)) : 1;
            return { ...item, basePortions: base };
          }
          return item;
        });
        setOrderItems(hydratedItems);
        setActiveTab('create');
        setEntryChoice('continue');
        setShowTeacherOrderHistoryModal(false);
        setShowArchivedOrdersModal(false);
      }
    } catch (err) {
      console.error('Error planning order from archive:', err);
      handleFirestoreError(err, OperationType.WRITE, 'orders');
      showToast('Error al añadir el pedido planificado desde el archivo.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  const [cutoffEnabled, setCutoffEnabled] = useState(false);
  const [cutoffDay, setCutoffDay] = useState(1); // 1 = Lunes
  const [cutoffTime, setCutoffTime] = useState('11:00');
  const [isSavingCutoff, setIsSavingCutoff] = useState(false);

  // Sync cutoff local state when settings document changes
  useEffect(() => {
    if (settings?.orderCutoff) {
      setCutoffEnabled(!!settings.orderCutoff.enabled);
      setCutoffDay(typeof settings.orderCutoff.dayOfWeek === 'number' ? settings.orderCutoff.dayOfWeek : 1);
      setCutoffTime(settings.orderCutoff.time || '11:00');
    }
  }, [settings?.orderCutoff]);

  // Handler to save weekly deadline configuration
  const handleSaveCutoffConfig = async () => {
    setIsSavingCutoff(true);
    try {
      const currentCutoff = settings?.orderCutoff;
      const newCutoff = {
        enabled: cutoffEnabled,
        dayOfWeek: cutoffDay,
        time: cutoffTime,
        isManuallyLocked: currentCutoff?.isManuallyLocked ?? false,
        lastUnlockedAt: currentCutoff?.lastUnlockedAt ?? new Date().toISOString(),
      };
      await setDoc(doc(db, 'settings', 'global'), { orderCutoff: newCutoff }, { merge: true });
      showToast('Configuración del plazo semanal guardada correctamente.', 'success');
    } catch (err) {
      console.error('Error saving cutoff config:', err);
      showToast('Error al guardar la configuración de horario.', 'error');
    } finally {
      setIsSavingCutoff(false);
    }
  };

  // Handler for purchasing manager / admin to unlock orders for next week
  const handleUnlockOrdersForNextWeek = async () => {
    setIsSavingCutoff(true);
    try {
      const currentCutoff = settings?.orderCutoff || { enabled: true, dayOfWeek: 1, time: '11:00' };
      const updatedCutoff = {
        ...currentCutoff,
        enabled: true,
        isManuallyLocked: false,
        lastUnlockedAt: new Date().toISOString(),
      };
      await setDoc(doc(db, 'settings', 'global'), { orderCutoff: updatedCutoff }, { merge: true });
      showToast('Pedidos reactivados con éxito para la próxima semana.', 'success');
    } catch (err) {
      console.error('Error unlocking orders:', err);
      showToast('Error al reactivar los pedidos.', 'error');
    } finally {
      setIsSavingCutoff(false);
    }
  };

  // Handler to manually lock orders now
  const handleLockOrdersNow = async () => {
    setIsSavingCutoff(true);
    try {
      const currentCutoff = settings?.orderCutoff || { enabled: true, dayOfWeek: 1, time: '11:00' };
      const updatedCutoff = {
        ...currentCutoff,
        isManuallyLocked: true,
        lastLockedAt: new Date().toISOString(),
      };
      await setDoc(doc(db, 'settings', 'global'), { orderCutoff: updatedCutoff }, { merge: true });
      showToast('Pedidos bloqueados para los docentes.', 'info');
    } catch (err) {
      console.error('Error locking orders:', err);
      showToast('Error al bloquear los pedidos.', 'error');
    } finally {
      setIsSavingCutoff(false);
    }
  };

  // Print Setup
  const printRef = useRef<HTMLDivElement>(null);
  const [isPrinting, setIsPrinting] = useState(false);

  // Pedidos enviados a consolidación (excluyendo borradores y excluyendo planes futuros)
  const submittedOrders = useMemo(() => {
    return orders.filter(o => {
      if (o.status === 'draft') return false;
      // En la consolidación NUNCA se mezclan los pedidos planificados a futuro
      if (o.isFuturePlan) return false;
      return true;
    });
  }, [orders]);

  // Automatically select all pending orders when submitted orders list loads or tab changes
  useEffect(() => {
    if (submittedOrders.length > 0 && selectedOrderIds.length === 0) {
      setSelectedOrderIds(submittedOrders.filter(o => o.status === 'pending').map(o => o.id));
    }
  }, [submittedOrders]);

  // Preload logo image to ensure it is cached in memory for PDF printing
  useEffect(() => {
    const logoToPreload = settings?.logoUrl || '/logo.png';
    const preloadImg = new Image();
    preloadImg.crossOrigin = 'anonymous';
    preloadImg.src = logoToPreload;
  }, [settings?.logoUrl]);

  // Clean up selection if any selected order is no longer in submittedOrders
  useEffect(() => {
    const validIds = new Set(submittedOrders.map(o => o.id));
    setSelectedOrderIds(prev => prev.filter(id => validIds.has(id)));
  }, [submittedOrders]);

  // Close search dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (searchBoxRef.current && !searchBoxRef.current.contains(event.target as Node)) {
        setIsSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Add item to local workspace and close the dropdown (places it at the top of the list)
  const addOrderItem = (id: string, type: 'recipe' | 'menu' | 'ingredient') => {
    const existingIndex = orderItems.findIndex(item => item.id === id && item.type === type);
    if (existingIndex >= 0) {
      // Si ya estaba en la lista, moverlo a la parte superior para que el docente pueda cambiar la cantidad de inmediato
      const existingItem = orderItems[existingIndex];
      const remainingItems = orderItems.filter((_, idx) => idx !== existingIndex);
      setOrderItems([existingItem, ...remainingItems]);
      showToast('El elemento ya estaba en la lista y se ha colocado al principio para que ajustes su cantidad.', 'info');
    } else {
      const rec = type === 'recipe' ? recipes.find(r => r.id === id) : null;
      const basePortions = rec 
        ? (rec.portions && rec.portions > 0 ? rec.portions : (rec.yieldQuantity && rec.yieldQuantity > 0 ? rec.yieldQuantity : 1)) 
        : undefined;
      const newItem = { 
        id, 
        type, 
        quantity: 1,
        ...(basePortions ? { basePortions } : {})
      };
      setOrderItems([newItem, ...orderItems]);
      showToast('Añadido al inicio del pedido.', 'success');
    }
    // Cierra el desplegable y reinicia la búsqueda tras añadir
    setSearch('');
    setIsSearchOpen(false);
  };

  // Update base portions for an order item (recipe)
  const updateOrderItemBasePortions = (id: string, type: 'recipe' | 'menu' | 'ingredient' | 'custom', basePortions: number) => {
    setOrderItems(orderItems.map(item => 
      item.id === id && item.type === type ? { ...item, basePortions: Math.max(1, basePortions) } : item
    ));
  };

  // Open modal to order a custom product (outside of database)
  const openCustomProductModal = (prefillName: string = '') => {
    setCustomName(prefillName);
    setCustomQuantity(1);
    setCustomUnit('ud');
    setCustomNotes('');
    setShowCustomModal(true);
    // Cierra el desplegable de búsqueda si estaba abierto
    setIsSearchOpen(false);
  };

  // Submit custom product to local workspace only (never saved to ingredients collection)
  const handleAddCustomProduct = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customName.trim()) {
      showToast('Introduce el nombre del producto.', 'error');
      return;
    }
    const newItem: OrderItem = {
      id: `custom-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      type: 'custom',
      quantity: Math.max(0.001, customQuantity || 1),
      customName: customName.trim(),
      customUnit: customUnit.trim() || 'ud',
      notes: customNotes.trim() ? customNotes.trim() : undefined
    };

    setOrderItems([newItem, ...orderItems]);
    setShowCustomModal(false);
    showToast(`"${newItem.customName}" añadido al inicio de tu pedido (fuera de catálogo)`, 'success');
  };

  // Update quantity in local workspace
  const updateOrderItemQuantity = (id: string, type: 'recipe' | 'menu' | 'ingredient' | 'custom', quantity: number, inputValue?: string) => {
    setOrderItems(orderItems.map(item => 
      item.id === id && item.type === type ? { ...item, quantity: Math.max(0, quantity), inputValue } : item
    ));
  };

  // Update notes/annotations for an item
  const updateOrderItemNotes = (id: string, type: 'recipe' | 'menu' | 'ingredient' | 'custom', notes: string) => {
    setOrderItems(orderItems.map(item => 
      item.id === id && item.type === type ? { ...item, notes: notes } : item
    ));
  };

  // Remove item from local workspace
  const removeOrderItem = (id: string, type: 'recipe' | 'menu' | 'ingredient' | 'custom') => {
    setOrderItems(orderItems.filter(item => !(item.id === id && item.type === type)));
  };

  // Alternar exclusión/eliminación de un ingrediente dentro de una receta solo para este pedido
  const toggleExcludeIngredientFromRecipe = (recipeId: string, ingredientId: string) => {
    setOrderItems(prev => prev.map(item => {
      if (item.id === recipeId && item.type === 'recipe') {
        const currentExcluded = item.excludedIngredientIds || [];
        const isExcluded = currentExcluded.includes(ingredientId);
        const nextExcluded = isExcluded
          ? currentExcluded.filter(id => id !== ingredientId)
          : [...currentExcluded, ingredientId];
        return {
          ...item,
          excludedIngredientIds: nextExcluded
        };
      }
      return item;
    }));
  };

  // Actualizar anotación para el jefe de compras en un ingrediente específico de una receta
  const updateRecipeIngredientNote = (recipeId: string, ingredientId: string, note: string) => {
    setOrderItems(prev => prev.map(item => {
      if (item.id === recipeId && item.type === 'recipe') {
        const nextNotes = { ...(item.ingredientNotes || {}) };
        if (!note || note.trim() === '') {
          delete nextNotes[ingredientId];
        } else {
          nextNotes[ingredientId] = note;
        }
        return {
          ...item,
          ingredientNotes: nextNotes
        };
      }
      return item;
    }));
  };

  // Save current workspace to Firestore (enforcing strictly 1 order per user per cycle)
  const handleSaveOrder = async (isDraft: boolean = true) => {
    if (orderItems.length === 0) {
      showToast('Añade al menos una receta, menú o ingrediente a tu pedido.', 'error');
      return;
    }

    const isFuture = Boolean(selectedPlanningCycle && selectedPlanningCycle.weekOffset > 0);

    // Validación de envío: no se puede enviar si el plazo está bloqueado o si hay pedidos anteriores sin resolver
    if (!isDraft) {
      if (isCurrentWorkspaceLocked) {
        showToast('Los pedidos están bloqueados hasta que compras los autorice para la próxima semana.', 'error');
        return;
      }
      if (!isFuture && hasUnresolvedPreviousOrder && (!editingOrderId || editingOrderId !== unresolvedPreviousOrder?.id)) {
        showToast('No puedes enviar un nuevo pedido hasta que Compras resuelva y elimine tu pedido anterior.', 'error');
        return;
      }
    }

    setIsSaving(true);
    try {
      const userOrders = orders.filter(o => o.userId === appUser?.uid || (appUser?.name && o.userName === appUser.name));

      // Find existing order for this cycle to avoid duplicate orders in the same cycle
      let existingOrderInThisCycle: Order | undefined;
      if (isFuture && selectedPlanningCycle) {
        existingOrderInThisCycle = userOrders.find(o => 
          o.targetCycleKey === selectedPlanningCycle.key ||
          (o.targetCycleStartDate && Math.abs(new Date(o.targetCycleStartDate).getTime() - selectedPlanningCycle.startDate.getTime()) < 12 * 60 * 60 * 1000)
        );
      } else {
        existingOrderInThisCycle = userOrders.find(o => isOrderInCurrentWeek(o, currentCycle));
      }

      const targetOrderId = editingOrderId || (existingOrderInThisCycle ? existingOrderInThisCycle.id : doc(collection(db, 'orders')).id);

      // Clean up any duplicates ONLY for the same cycle
      for (const oldOrder of userOrders) {
        if (oldOrder.id !== targetOrderId) {
          const isSameCycle = isFuture && selectedPlanningCycle
            ? (Boolean(oldOrder.isFuturePlan) && oldOrder.targetCycleKey === selectedPlanningCycle.key)
            : (!oldOrder.isFuturePlan && oldOrder.targetCycleKey === currentCycle.key);
          if (isSameCycle) {
            try {
              await deleteDoc(doc(db, 'orders', oldOrder.id));
            } catch (e) {
              console.warn('Notice removing duplicate cycle order:', e);
            }
          }
        }
      }

      const existingOrder = orders.find(o => o.id === targetOrderId) || existingOrderInThisCycle;
      const baseTitle = generateAutoOrderTitle(appUser?.name, isEvent, eventName);
      const titleStr = isFuture && selectedPlanningCycle
        ? `${baseTitle} (${selectedPlanningCycle.shortLabel})`
        : baseTitle;
      
      let newStatus: 'draft' | 'pending' | 'completed' = 'draft';
      if (!isDraft) newStatus = 'pending';
      else if (existingOrder) newStatus = existingOrder.status;

      // Sanitize items: exclude frontend-only properties (inputValue) and undefined fields
      const cleanedItems: OrderItem[] = orderItems.map(item => {
        const clean: OrderItem = {
          id: item.id,
          type: item.type,
          quantity: item.quantity
        };
        if (item.justification) clean.justification = item.justification;
        if (item.notes && item.notes.trim()) clean.notes = item.notes.trim();
        if (item.excludedIngredientIds && item.excludedIngredientIds.length > 0) {
          clean.excludedIngredientIds = item.excludedIngredientIds;
        }
        if (item.ingredientNotes && Object.keys(item.ingredientNotes).length > 0) {
          const validNotes: Record<string, string> = {};
          Object.entries(item.ingredientNotes).forEach(([k, v]) => {
            if (v && v.trim()) validNotes[k] = v.trim();
          });
          if (Object.keys(validNotes).length > 0) {
            clean.ingredientNotes = validNotes;
          }
        }
        if (item.customName) clean.customName = item.customName;
        if (item.customUnit) clean.customUnit = item.customUnit;
        if (item.customProvider) clean.customProvider = item.customProvider;
        if (item.customEstimatedPrice !== undefined && item.customEstimatedPrice !== null) {
          clean.customEstimatedPrice = item.customEstimatedPrice;
        }
        if (item.basePortions && item.basePortions > 0) {
          clean.basePortions = item.basePortions;
        }
        return clean;
      });

      const newOrder: Order = {
        id: targetOrderId,
        title: titleStr,
        userId: appUser?.uid || (existingOrder ? existingOrder.userId : '') || (auth.currentUser ? auth.currentUser.uid : 'user'),
        userName: appUser?.name || (existingOrder ? existingOrder.userName : '') || (auth.currentUser?.displayName || 'Docente'),
        items: cleanedItems,
        createdAt: existingOrder?.createdAt || new Date().toISOString(),
        status: newStatus,
        isEvent: isEvent,
        ...(isEvent && eventName.trim() ? { eventName: eventName.trim() } : {})
      };

      if (isFuture && selectedPlanningCycle) {
        newOrder.targetCycleKey = selectedPlanningCycle.key;
        newOrder.targetCycleStartDate = selectedPlanningCycle.startDate.toISOString();
        newOrder.targetCycleEndDate = selectedPlanningCycle.endDate.toISOString();
        newOrder.weekLabel = selectedPlanningCycle.label;
        newOrder.isFuturePlan = true;
      } else {
        newOrder.targetCycleKey = currentCycle.key;
        newOrder.targetCycleStartDate = currentCycle.startDate.toISOString();
        newOrder.targetCycleEndDate = currentCycle.endDate.toISOString();
        newOrder.weekLabel = currentCycle.label;
        newOrder.isFuturePlan = false;
      }
      
      await setDoc(doc(db, 'orders', targetOrderId), newOrder);
      setEditingOrderId(targetOrderId);
      
      if (isFuture && selectedPlanningCycle) {
        showToast(
          isDraft
            ? `Pedido planificado para ${selectedPlanningCycle.shortLabel} guardado con éxito.`
            : `¡Pedido para ${selectedPlanningCycle.shortLabel} confirmado! Se podrá activar en su semana correspondiente.`,
          'success'
        );
      } else {
        showToast(isDraft ? 'Pedido guardado (1 pedido activo por usuario).' : '¡Pedido enviado a consolidación!', 'success');
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'orders');
      showToast('Error al guardar el pedido.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  // Deshacer el envío del pedido: pasa el estado a 'draft' para que desaparezca de la consolidación
  const handleUnsendOrder = async () => {
    const isFuture = Boolean(selectedPlanningCycle && selectedPlanningCycle.weekOffset > 0);
    const userOrders = orders.filter(o => o.userId === appUser?.uid || (appUser?.name && o.userName === appUser.name));
    
    let targetOrderId: string | null = null;
    if (editingOrderId) {
      targetOrderId = editingOrderId;
    } else if (isFuture && selectedPlanningCycle) {
      const existing = userOrders.find(o => o.targetCycleKey === selectedPlanningCycle.key);
      targetOrderId = existing ? existing.id : null;
    } else {
      const current = userOrders.find(o => isOrderInCurrentWeek(o, currentCycle));
      targetOrderId = current ? current.id : (userOrders.length > 0 ? userOrders[0].id : null);
    }

    if (!targetOrderId) return;

    if (isCurrentWorkspaceLocked) {
      showToast('No es posible deshacer el envío porque la hora límite semanal de pedidos ha expirado.', 'error');
      return;
    }

    setIsSaving(true);
    try {
      const existingOrder = orders.find(o => o.id === targetOrderId);
      const baseTitle = generateAutoOrderTitle(appUser?.name, isEvent, eventName);
      const titleStr = isFuture && selectedPlanningCycle
        ? `${baseTitle} (${selectedPlanningCycle.shortLabel})`
        : baseTitle;

      // Conservar los artículos actuales del espacio de trabajo
      const cleanedItems: OrderItem[] = orderItems.length > 0 ? orderItems.map(item => {
        const clean: OrderItem = {
          id: item.id,
          type: item.type,
          quantity: item.quantity
        };
        if (item.customName) clean.customName = item.customName;
        if (item.customUnit) clean.customUnit = item.customUnit;
        if (item.customProvider) clean.customProvider = item.customProvider;
        if (item.justification) clean.justification = item.justification;
        if (item.notes && item.notes.trim() !== '') clean.notes = item.notes.trim();
        if (item.excludedIngredientIds && item.excludedIngredientIds.length > 0) {
          clean.excludedIngredientIds = item.excludedIngredientIds;
        }
        if (item.ingredientNotes && Object.keys(item.ingredientNotes).length > 0) {
          const validNotes: Record<string, string> = {};
          Object.entries(item.ingredientNotes).forEach(([k, v]) => {
            if (v && v.trim()) validNotes[k] = v.trim();
          });
          if (Object.keys(validNotes).length > 0) {
            clean.ingredientNotes = validNotes;
          }
        }
        if (item.basePortions && item.basePortions > 0) {
          clean.basePortions = item.basePortions;
        }
        return clean;
      }) : (existingOrder?.items || []);

      const updatedOrderDoc: Order = {
        id: targetOrderId,
        title: titleStr,
        userId: appUser?.uid || (existingOrder ? existingOrder.userId : 'unknown'),
        userName: appUser?.name || (existingOrder ? existingOrder.userName : 'Profesor'),
        items: cleanedItems,
        createdAt: existingOrder?.createdAt || new Date().toISOString(),
        status: 'draft',
        isEvent: isEvent,
        ...(isEvent && eventName.trim() ? { eventName: eventName.trim() } : {})
      };

      if (isFuture && selectedPlanningCycle) {
        updatedOrderDoc.targetCycleKey = selectedPlanningCycle.key;
        updatedOrderDoc.targetCycleStartDate = selectedPlanningCycle.startDate.toISOString();
        updatedOrderDoc.targetCycleEndDate = selectedPlanningCycle.endDate.toISOString();
        updatedOrderDoc.weekLabel = selectedPlanningCycle.label;
        updatedOrderDoc.isFuturePlan = true;
      } else if (existingOrder?.targetCycleKey) {
        updatedOrderDoc.targetCycleKey = existingOrder.targetCycleKey;
        if (existingOrder.targetCycleStartDate) updatedOrderDoc.targetCycleStartDate = existingOrder.targetCycleStartDate;
        if (existingOrder.targetCycleEndDate) updatedOrderDoc.targetCycleEndDate = existingOrder.targetCycleEndDate;
        if (existingOrder.weekLabel) updatedOrderDoc.weekLabel = existingOrder.weekLabel;
        if (existingOrder.isFuturePlan) updatedOrderDoc.isFuturePlan = existingOrder.isFuturePlan;
      }

      await setDoc(doc(db, 'orders', targetOrderId), updatedOrderDoc);

      setEditingOrderId(targetOrderId);
      showToast('Envío deshecho: tu pedido vuelve a ser un borrador y se ha retirado de la consolidación de compras.', 'success');
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'orders');
      showToast('Error al deshacer el envío del pedido.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  // Delete an individual order (archiving first)
  const handleDeleteOrder = async (orderId: string) => {
    try {
      const orderToArchive = orders.find(o => o.id === orderId);
      if (orderToArchive) {
        await setDoc(doc(db, 'archived_orders', orderId), {
          ...orderToArchive,
          archivedAt: new Date().toISOString(),
          archivedBy: appUser?.name || 'Compras',
          archiveBatch: `Pedido Individual (${new Date().toLocaleDateString('es-ES')})`
        });
      }
      await deleteDoc(doc(db, 'orders', orderId));
      showToast('Pedido archivado y eliminado correctamente.', 'success');
      setSelectedOrderIds(selectedOrderIds.filter(id => id !== orderId));
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `orders/${orderId}`);
      showToast('Error al eliminar el pedido.', 'error');
    }
  };

  // Mark selected orders as completed (delivered)
  const handleMarkSelectedCompleted = async () => {
    if (selectedOrderIds.length === 0) return;
    setIsUpdatingStatus(true);
    try {
      await Promise.all(
        selectedOrderIds.map(async (id) => {
          await updateDoc(doc(db, 'orders', id), { status: 'completed' });
        })
      );
      showToast('Pedidos marcados como completados correctamente.', 'success');
      setSelectedOrderIds([]);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'orders');
      showToast('Error al actualizar los pedidos.', 'error');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  // Delete selected orders (confirmed - archive first)
  const confirmDeleteSelected = async () => {
    if (selectedOrderIds.length === 0) return;
    setIsUpdatingStatus(true);
    setShowBulkDeleteModal(false);
    try {
      const ordersToArchive = orders.filter(o => selectedOrderIds.includes(o.id));
      const now = new Date();
      const batchLabel = `Lote Seleccionado (${now.toLocaleDateString('es-ES')} ${now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })})`;
      await Promise.all(
        ordersToArchive.map(async (o) => {
          await setDoc(doc(db, 'archived_orders', o.id), {
            ...o,
            archivedAt: now.toISOString(),
            archivedBy: appUser?.name || 'Compras',
            archiveBatch: batchLabel
          });
          await deleteDoc(doc(db, 'orders', o.id));
        })
      );
      showToast(`${ordersToArchive.length} pedidos archivados y eliminados.`, 'success');
      setSelectedOrderIds([]);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'orders');
      showToast('Error al eliminar los pedidos.', 'error');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  // Delete all submitted orders of current cycle (called by Compras - archives first)
  const handleDeleteAllSubmittedCurrentOrders = async () => {
    const currentOrdersToDelete = submittedOrders.filter(o => !o.isFuturePlan);
    if (currentOrdersToDelete.length === 0) {
      showToast('No hay pedidos tramitados de esta semana para eliminar.', 'info');
      return;
    }
    setIsUpdatingStatus(true);
    setShowConfirmDeleteWeekModal(false);
    try {
      const now = new Date();
      const batchLabel = `Consolidación ${now.toLocaleDateString('es-ES')} ${now.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`;
      await Promise.all(
        currentOrdersToDelete.map(async (o) => {
          await setDoc(doc(db, 'archived_orders', o.id), {
            ...o,
            archivedAt: now.toISOString(),
            archivedBy: appUser?.name || 'Compras',
            archiveBatch: batchLabel
          });
          await deleteDoc(doc(db, 'orders', o.id));
        })
      );
      showToast(`Se han archivado y eliminado los ${currentOrdersToDelete.length} pedidos tramitados de esta semana.`, 'success');
      setSelectedOrderIds([]);
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'orders');
      showToast('Error al eliminar los pedidos.', 'error');
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleDeleteSelected = () => {
    if (selectedOrderIds.length === 0) return;
    setShowBulkDeleteModal(true);
  };

  // Toggle order selection for consolidation
  const toggleOrderSelection = (id: string) => {
    if (selectedOrderIds.includes(id)) {
      setSelectedOrderIds(selectedOrderIds.filter(item => item !== id));
    } else {
      setSelectedOrderIds([...selectedOrderIds, id]);
    }
  };

  // Select all pending / completed / all orders (solo pedidos enviados a consolidación)
  const selectAllOrders = (type: 'all' | 'pending' | 'none') => {
    if (type === 'none') {
      setSelectedOrderIds([]);
    } else if (type === 'pending') {
      setSelectedOrderIds(submittedOrders.filter(o => o.status === 'pending').map(o => o.id));
    } else {
      setSelectedOrderIds(submittedOrders.map(o => o.id));
    }
  };

  // Setup inputs depending on the active tab
  const itemsToProcess = useMemo(() => {
    if (activeTab === 'create') {
      return orderItems.length > 0 ? [{ items: orderItems, userName: appUser?.name || 'Mi Pedido' }] : [];
    } else {
      return submittedOrders
        .filter(o => selectedOrderIds.includes(o.id))
        .map(o => ({ items: o.items, userName: o.userName }));
    }
  }, [activeTab, orderItems, selectedOrderIds, submittedOrders, appUser]);

  // Aggregate ingredients
  const aggregatedList = useMemo((): AggregatedIngredient[] => {
    const aggregation: Record<string, AggregatedIngredient> = {};

    const processRecipe = (
      recipeId: string,
      targetQuantity: number,
      userName: string,
      excludedIngredientIds: string[] = [],
      ingredientNotes: Record<string, string> = {},
      basePortionsOverride?: number,
      visited = new Set<string>()
    ) => {
      if (visited.has(recipeId)) {
        console.warn(`Circular dependency detected for recipe: ${recipeId}`);
        return;
      }
      visited.add(recipeId);

      const recipe = recipes.find(r => r.id === recipeId);
      if (recipe) {
        const basePortions = (basePortionsOverride && basePortionsOverride > 0)
          ? basePortionsOverride
          : ((recipe.portions && recipe.portions > 0) 
              ? recipe.portions 
              : (recipe.yieldQuantity && recipe.yieldQuantity > 0 ? recipe.yieldQuantity : 1));
        const multiplier = targetQuantity / basePortions;

        recipe.ingredients.forEach(ri => {
          // Omitir ingredientes excluidos manualmente de la receta solo para este pedido
          if (excludedIngredientIds.includes(ri.ingredientId)) {
            return;
          }

          const ing = ingredients.find(i => i.id === ri.ingredientId);
          if (ing) {
            const requiredQty = ri.quantity * multiplier;
            const ingNote = ingredientNotes[ing.id];

            if (aggregation[ing.id]) {
              aggregation[ing.id].totalQuantity += requiredQty;
              aggregation[ing.id].totalCost += requiredQty * ing.costPerUnit;
              aggregation[ing.id].byTeacher[userName] = (aggregation[ing.id].byTeacher[userName] || 0) + requiredQty;
              if (ingNote) {
                if (!aggregation[ing.id].teacherNotes) aggregation[ing.id].teacherNotes = {};
                const prevNote = aggregation[ing.id].teacherNotes![userName];
                aggregation[ing.id].teacherNotes![userName] = prevNote ? `${prevNote}; ${ingNote}` : ingNote;
              }
            } else {
              aggregation[ing.id] = {
                ingredientId: ing.id,
                name: ing.nameES,
                totalQuantity: requiredQty,
                unit: ing.unit,
                costPerUnit: ing.costPerUnit,
                totalCost: requiredQty * ing.costPerUnit,
                provider: ing.provider || '',
                byTeacher: {
                  [userName]: requiredQty
                },
                teacherNotes: ingNote ? { [userName]: ingNote } : {}
              };
            }
          } else {
            const subRecipe = recipes.find(r => r.id === ri.ingredientId);
            if (subRecipe) {
              const subQty = ri.quantity * multiplier;
              processRecipe(subRecipe.id, subQty, userName, excludedIngredientIds, ingredientNotes, undefined, new Set(visited));
            }
          }
        });
      }
    };

    itemsToProcess.forEach(source => {
      source.items.forEach(item => {
        if (item.quantity > 0) {
          if (item.type === 'recipe') {
            processRecipe(
              item.id,
              item.quantity,
              source.userName,
              item.excludedIngredientIds || [],
              item.ingredientNotes || {},
              item.basePortions
            );
          } else if (item.type === 'menu') {
            const menu = menus.find(m => m.id === item.id);
            if (menu) {
              menu.recipes.forEach(recipeId => {
                processRecipe(recipeId, item.quantity, source.userName);
              });
            }
          } else if (item.type === 'ingredient') {
            const ing = ingredients.find(i => i.id === item.id);
            if (ing) {
              const requiredQty = item.quantity;
              const teacherLabel = item.justification 
                ? `${source.userName} (Justificación: ${item.justification})` 
                : source.userName;

              if (aggregation[ing.id]) {
                aggregation[ing.id].totalQuantity += requiredQty;
                aggregation[ing.id].totalCost += requiredQty * ing.costPerUnit;
                aggregation[ing.id].byTeacher[teacherLabel] = (aggregation[ing.id].byTeacher[teacherLabel] || 0) + requiredQty;
                if (item.notes) {
                  if (!aggregation[ing.id].teacherNotes) aggregation[ing.id].teacherNotes = {};
                  aggregation[ing.id].teacherNotes![source.userName] = item.notes;
                }
              } else {
                aggregation[ing.id] = {
                  ingredientId: ing.id,
                  name: ing.nameES,
                  totalQuantity: requiredQty,
                  unit: ing.unit,
                  costPerUnit: ing.costPerUnit,
                  totalCost: requiredQty * ing.costPerUnit,
                  provider: ing.provider || '',
                  byTeacher: {
                    [teacherLabel]: requiredQty
                  },
                  teacherNotes: item.notes ? { [source.userName]: item.notes } : {}
                };
              }
            }
          } else if (item.type === 'custom') {
            const requiredQty = item.quantity;
            const customId = item.id;
            const customName = item.customName || 'Producto fuera de catálogo';
            const customUnit = item.customUnit || 'ud';
            const customCost = item.customEstimatedPrice || 0;
            const customProvider = item.customProvider || 'Fuera de catálogo / Especial';
            const teacherLabel = item.justification 
              ? `${source.userName} (Justificación: ${item.justification})` 
              : source.userName;

            if (aggregation[customId]) {
              aggregation[customId].totalQuantity += requiredQty;
              aggregation[customId].totalCost += requiredQty * customCost;
              aggregation[customId].byTeacher[teacherLabel] = (aggregation[customId].byTeacher[teacherLabel] || 0) + requiredQty;
              if (item.notes) {
                if (!aggregation[customId].teacherNotes) aggregation[customId].teacherNotes = {};
                aggregation[customId].teacherNotes![source.userName] = item.notes;
              }
            } else {
              aggregation[customId] = {
                ingredientId: customId,
                name: customName,
                totalQuantity: requiredQty,
                unit: customUnit,
                costPerUnit: customCost,
                totalCost: requiredQty * customCost,
                provider: customProvider,
                isCustom: true,
                byTeacher: {
                  [teacherLabel]: requiredQty
                },
                teacherNotes: item.notes ? { [source.userName]: item.notes } : {}
              };
            }
          }
        }
      });
    });

    return Object.values(aggregation).sort((a, b) => a.name.localeCompare(b.name));
  }, [itemsToProcess, recipes, ingredients, menus]);

  const totalOrderCost = useMemo(() => {
    return aggregatedList.reduce((sum, item) => sum + item.totalCost, 0);
  }, [aggregatedList]);

  // Grouped by Provider (default printed view)
  const groupedIngredients = useMemo(() => {
    const groups = aggregatedList.reduce((acc, item) => {
      const provider = item.provider || 'Sin proveedor asignado';
      if (!acc[provider]) {
        acc[provider] = [];
      }
      acc[provider].push(item);
      return acc;
    }, {} as Record<string, AggregatedIngredient[]>);

    return groups;
  }, [aggregatedList]);

  const sortedProviders = useMemo(() => {
    return Object.keys(groupedIngredients).sort((a, b) => {
      if (a === 'Sin proveedor asignado') return 1;
      if (b === 'Sin proveedor asignado') return -1;
      return a.localeCompare(b);
    });
  }, [groupedIngredients]);

  // Grouped by Teacher (optional UI view)
  const groupedByTeacher = useMemo(() => {
    const teacherGroups: Record<string, TeacherIngredient[]> = {};
    
    aggregatedList.forEach(item => {
      Object.entries(item.byTeacher).forEach(([teacher, qty]) => {
        if (!teacherGroups[teacher]) {
          teacherGroups[teacher] = [];
        }
        const parts = teacher.split(' (Justificación:');
        const rawTeacherName = parts[0];
        const teacherNote = item.teacherNotes ? (item.teacherNotes[rawTeacherName] || item.teacherNotes[teacher]) : undefined;

        teacherGroups[teacher].push({
          ingredientId: item.ingredientId,
          name: item.name,
          quantity: qty,
          unit: item.unit,
          costPerUnit: item.costPerUnit,
          totalCost: qty * item.costPerUnit,
          provider: item.provider,
          isCustom: item.isCustom,
          notes: teacherNote
        });
      });
    });

    return teacherGroups;
  }, [aggregatedList]);

  const sortedTeachers = useMemo(() => {
    return Object.keys(groupedByTeacher).sort((a, b) => a.localeCompare(b));
  }, [groupedByTeacher]);

  const filteredRecipes = search.trim() === '' ? [] : recipes.filter(r => {
    if (!canViewItem(r, appUser, users, { commissionMode })) return false;
    const term = search.toLowerCase();
    const typeStr = (r.type || 'plato').toLowerCase();
    const matchesName = r.nameES.toLowerCase().includes(term);
    const matchesType = typeStr.includes(term);
    return (matchesName || matchesType) &&
           !orderItems.find(item => item.id === r.id && item.type === 'recipe');
  });

  const filteredMenus = search.trim() === '' ? [] : menus.filter(m => {
    const isOwner = m.createdBy === appUser?.name || m.createdBy === appUser?.uid || m.createdBy === appUser?.email || (appUser?.group && m.group === appUser?.group);
    if (!isOwner && !m.isPublic) return false;
    return m.nameES.toLowerCase().includes(search.toLowerCase()) &&
           !orderItems.find(item => item.id === m.id && item.type === 'menu');
  });

  const filteredIngredients = search.trim() === '' ? [] : ingredients.filter(i => {
    return i.nameES.toLowerCase().includes(search.toLowerCase()) &&
           !orderItems.find(item => item.id === i.id && item.type === 'ingredient');
  });

  // Consolidated production items list (used in summary card & print preview)
  const consolidatedProduction = useMemo(() => {
    if (activeTab === 'create') {
      return orderItems.filter(item => item.quantity > 0).map(item => {
        const isRecipe = item.type === 'recipe';
        const isMenu = item.type === 'menu';
        const isCustom = item.type === 'custom';
        let name = '';
        if (isRecipe) name = recipes.find(r => r.id === item.id)?.nameES || '';
        else if (isMenu) name = menus.find(m => m.id === item.id)?.nameES || '';
        else if (isCustom) name = item.customName || 'Producto fuera de catálogo';
        else name = ingredients.find(i => i.id === item.id)?.nameES || '';

        return {
          name,
          type: isRecipe ? 'Receta' : isMenu ? 'Menú' : isCustom ? 'Fuera de catálogo' : 'Ingrediente Directo',
          quantity: item.quantity,
          unit: isCustom ? (item.customUnit || 'ud') : undefined,
          teacherName: appUser?.name || 'Profesor',
          justification: item.type === 'ingredient' ? item.justification : undefined,
          notes: item.notes,
          isCustom
        };
      });
    } else {
      const prodItems: { name: string; type: string; quantity: number; unit?: string; teacherName: string; justification?: string; notes?: string; isCustom?: boolean; }[] = [];
      submittedOrders.filter(o => selectedOrderIds.includes(o.id)).forEach(order => {
        order.items.forEach(item => {
          if (item.quantity > 0) {
            const isRecipe = item.type === 'recipe';
            const isMenu = item.type === 'menu';
            const isCustom = item.type === 'custom';
            let name = '';
            if (isRecipe) name = recipes.find(r => r.id === item.id)?.nameES || '';
            else if (isMenu) name = menus.find(m => m.id === item.id)?.nameES || '';
            else if (isCustom) name = item.customName || 'Producto fuera de catálogo';
            else name = ingredients.find(i => i.id === item.id)?.nameES || '';

            prodItems.push({
              name,
              type: isRecipe ? 'Receta' : isMenu ? 'Menú' : isCustom ? 'Fuera de catálogo' : 'Ingrediente Directo',
              quantity: item.quantity,
              unit: isCustom ? (item.customUnit || 'ud') : undefined,
              teacherName: order.userName,
              justification: item.type === 'ingredient' ? item.justification : undefined,
              notes: item.notes,
              isCustom
            });
          }
        });
      });
      return prodItems;
    }
  }, [activeTab, orderItems, selectedOrderIds, submittedOrders, recipes, menus, ingredients, appUser]);

  const exportPDF = async () => {
    if (isPrinting || aggregatedList.length === 0) return;
    setIsPrinting(true);
    showToast('Preparando documento PDF...', 'info');

    // Safety timeout to avoid UI blocking if generation takes too long
    const safetyTimeout = setTimeout(() => {
      if (isPrinting) {
        setIsPrinting(false);
        showToast('La generación del PDF tardó más de lo esperado.', 'info');
      }
    }, 20000);

    try {
      // 1. Give React time to mount the print layout in DOM
      await new Promise(r => setTimeout(r, 80));

      if (!printRef.current) {
        throw new Error('Contenedor de impresión no disponible');
      }

      // 2. Wait for web fonts to be completely loaded and ready
      if (document.fonts && document.fonts.ready) {
        try {
          await document.fonts.ready;
        } catch (fontErr) {
          console.warn('Font loading check:', fontErr);
        }
      }

      // 3. Ensure all images inside printRef (like the school logo) are fully loaded AND decoded
      const imgs = Array.from(printRef.current.querySelectorAll('img'));
      await Promise.all(
        imgs.map(async (img) => {
          try {
            if (!img.complete) {
              await new Promise<void>((resolve) => {
                const onFinish = () => {
                  img.removeEventListener('load', onFinish);
                  img.removeEventListener('error', onFinish);
                  resolve();
                };
                img.addEventListener('load', onFinish);
                img.addEventListener('error', onFinish);
                setTimeout(resolve, 3000); // 3s fallback
              });
            }
            if (img.decode) {
              await img.decode().catch(() => {});
            }
          } catch (imgErr) {
            console.warn('Image loading/decode error:', imgErr);
          }
        })
      );

      // 4. Force browser paint and layout calculation passes (150ms for style computation)
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise(r => setTimeout(r, 150));

      const opt = {
        margin: [12, 10, 12, 10], // mm: [top, left, bottom, right] applied to EVERY page
        filename: `Pedido_Consolidado_${new Date().toLocaleDateString('es-ES').replace(/\//g, '-')}.pdf`,
        image: { type: 'jpeg' as const, quality: 0.98 },
        html2canvas: { 
          scale: 2, 
          useCORS: true, 
          logging: false,
          scrollX: 0, 
          scrollY: 0, 
          windowWidth: 800,
          backgroundColor: '#ffffff'
        },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' as const },
        pagebreak: { 
          mode: ['avoid-all', 'css', 'legacy'],
          avoid: ['tr', '.print-avoid-break', 'thead', 'tfoot', '.provider-section', '.teacher-section', 'h1', 'h2', 'h3']
        }
      };

      await generatePDF(printRef.current, opt);
      showToast('PDF generado correctamente', 'success');
    } catch (err: any) {
      console.error('Error generating PDF:', err);
      showToast('Error al generar el PDF. Por favor, inténtalo de nuevo.', 'error');
    } finally {
      clearTimeout(safetyTimeout);
      setIsPrinting(false);
    }
  };

  const handleContinuePrevious = () => {
    setSelectedPlanningCycle(null);
    const orderToLoad = userCurrentOrder || unresolvedPreviousOrder;
    if (!orderToLoad) {
      if (plannedOrderForCurrentWeek && !hasUnresolvedPreviousOrder && !cutoffStatus.isLocked) {
        handleActivatePlannedOrder(plannedOrderForCurrentWeek);
        return;
      }
      showToast('No tienes ningún pedido anterior guardado para esta semana.', 'error');
      return;
    }
    setEditingOrderId(orderToLoad.id);
    setOrderTitle(orderToLoad.title);
    setIsEvent(Boolean(orderToLoad.isEvent));
    setEventName(orderToLoad.eventName || '');
    const hydratedItems = orderToLoad.items.map(item => {
      if (item.type === 'recipe' && !item.basePortions) {
        const rec = recipes.find(r => r.id === item.id);
        const base = rec ? (rec.portions && rec.portions > 0 ? rec.portions : (rec.yieldQuantity && rec.yieldQuantity > 0 ? rec.yieldQuantity : 1)) : 1;
        return { ...item, basePortions: base };
      }
      return item;
    });
    setOrderItems(hydratedItems);
    setActiveTab('create');
    setEntryChoice('continue');
    showToast(`Pedido "${orderToLoad.title}" cargado para revisar.`, 'info');
  };

  const handleSelectFutureWeek = (cycle: WeeklyCycle) => {
    setSelectedPlanningCycle(cycle);
    const existingFutureOrder = getOrderForCycle(cycle);
    if (existingFutureOrder) {
      setEditingOrderId(existingFutureOrder.id);
      setOrderTitle(existingFutureOrder.title);
      setIsEvent(Boolean(existingFutureOrder.isEvent));
      setEventName(existingFutureOrder.eventName || '');
      const hydratedItems = existingFutureOrder.items.map(item => {
        if (item.type === 'recipe' && !item.basePortions) {
          const rec = recipes.find(r => r.id === item.id);
          const base = rec ? (rec.portions && rec.portions > 0 ? rec.portions : (rec.yieldQuantity && rec.yieldQuantity > 0 ? rec.yieldQuantity : 1)) : 1;
          return { ...item, basePortions: base };
        }
        return item;
      });
      setOrderItems(hydratedItems);
      showToast(`Pedido de ${cycle.shortLabel} cargado para editar.`, 'info');
    } else {
      setEditingOrderId(null);
      setOrderItems([]);
      setOrderTitle('');
      setIsEvent(false);
      setEventName('');
    }
    setActiveTab('create');
    setEntryChoice('continue');
  };

  const startFreshOrder = () => {
    setSelectedPlanningCycle(null);
    setEditingOrderId(userCurrentOrder ? userCurrentOrder.id : null);
    setOrderItems([]);
    setOrderTitle('');
    setIsEvent(false);
    setEventName('');
    setActiveTab('create');
    setEntryChoice('new');
    setShowConfirmNewModal(false);
  };

  const handleStartNewOrderClick = () => {
    if (userCurrentOrder) {
      showToast('Ya tienes un pedido activo guardado para esta semana. Cada usuario solo puede mantener un pedido por semana.', 'info');
      return;
    }
    startFreshOrder();
  };

  // ==================== INITIAL ENTRY SELECTION MENU ====================
  if (entryChoice === null) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[calc(100vh-8rem)] p-6 sm:p-10 max-w-5xl mx-auto text-center font-sans pb-24 relative z-10">
        {/* Header */}
        <div className="mb-10 max-w-xl">
          <h1 className="text-3xl sm:text-5xl font-bold text-stone-800 mb-3 font-serif tracking-tight">
            Gestión de Pedidos
          </h1>
          <p className="text-stone-500 text-sm sm:text-base leading-relaxed">
            Selecciona la opción con la que deseas trabajar. Recuerda que cada usuario mantiene un único pedido activo.
          </p>
        </div>

        {/* Banner de estado de límite semanal para docentes */}
        {isLockedForCurrentUser && (
          <div className="mb-8 w-full max-w-xl mx-auto bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 flex items-start gap-3 shadow-xs text-left">
            <div className="p-2 bg-amber-100 rounded-xl text-amber-800 shrink-0 mt-0.5">
              <Lock size={20} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h4 className="font-bold text-amber-950 text-sm">Plazo semanal de pedidos cerrado</h4>
                <span className="text-[10px] font-bold bg-amber-200 text-amber-900 px-2 py-0.5 rounded-full uppercase">
                  Tramitación en curso
                </span>
              </div>
              <p className="text-xs text-amber-900/90 mt-1 leading-relaxed">
                La hora límite semanal fue el <strong>{cutoffStatus.cutoffText}</strong>. El departamento de compras está procesando los pedidos con los proveedores. Podrás volver a añadir productos una vez que el jefe de compras reactive los pedidos para la próxima semana.
              </p>
            </div>
          </div>
        )}

        {/* Banner de estado para Compras / Administración */}
        {canConsolidate && cutoffStatus.isLocked && (
          <div className="mb-8 w-full max-w-xl mx-auto bg-teal-50 border border-teal-200 rounded-2xl p-4 flex items-start gap-3 shadow-xs text-left">
            <div className="p-2 bg-teal-100 rounded-xl text-teal-800 shrink-0 mt-0.5">
              <Lock size={18} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h4 className="font-bold text-teal-950 text-sm">Modo Compras / Administración</h4>
                <span className="text-[10px] font-bold bg-teal-200 text-teal-900 px-2 py-0.5 rounded-full uppercase">
                  Pedidos cerrados para docentes
                </span>
              </div>
              <p className="text-xs text-teal-900/90 mt-1 leading-relaxed">
                Los docentes tienen los pedidos bloqueados ({cutoffStatus.cutoffText}). Puedes revisar la consolidación y reactivar los pedidos para la próxima semana en cuanto termines con los proveedores.
              </p>
            </div>
          </div>
        )}

        {/* Banner informativo de plazo activo con cuenta atrás */}
        {!cutoffStatus.isLocked && cutoffStatus.nextCutoffDate && (
          <div className="mb-8 inline-flex flex-wrap items-center justify-center gap-2.5 bg-white border border-stone-200/90 rounded-2xl px-4 py-2.5 shadow-xs text-center max-w-xl mx-auto">
            <span className="text-xs text-stone-600 font-medium">
              Hora límite semanal de pedidos: <strong>{cutoffStatus.nextCutoffText}</strong>
            </span>
            <OrderCountdownBadge
              targetDate={cutoffStatus.nextCutoffDate}
              isLocked={cutoffStatus.isLocked}
              cutoffText={cutoffStatus.cutoffText}
              nextCutoffText={cutoffStatus.nextCutoffText}
            />
          </div>
        )}

        {/* Banner de aviso si el docente tiene un pedido de la semana anterior pendiente de tramitar por Compras */}
        {hasUnresolvedPreviousOrder && (
          <div className="mb-8 w-full max-w-xl mx-auto bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 flex items-start gap-3 shadow-xs text-left">
            <div className="p-2 bg-amber-100 rounded-xl text-amber-800 shrink-0 mt-0.5">
              <Clock size={20} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h4 className="font-bold text-amber-950 text-sm">Pedido anterior en tramitación</h4>
                <span className="text-[10px] font-bold bg-amber-200 text-amber-900 px-2 py-0.5 rounded-full uppercase">
                  Compras
                </span>
              </div>
              <p className="text-xs text-amber-900/90 mt-1 leading-relaxed">
                Tu pedido anterior (<strong>{unresolvedPreviousOrder?.title}</strong>) está siendo tramitado por el departamento de compras.
                No podrás enviar nuevos pedidos hasta que Compras resuelva y elimine los pedidos anteriores.
              </p>
              {plannedOrderForCurrentWeek && (
                <div className="hidden md:flex mt-2.5 p-2 bg-amber-100/80 rounded-xl border border-amber-300/80 text-[11px] text-amber-950 font-medium items-center gap-1.5">
                  <Sparkles size={13} className="text-amber-800 shrink-0" />
                  <span>Tienes preparado el pedido planificado <strong>"{plannedOrderForCurrentWeek.title}"</strong>. Se podrá activar en cuanto Compras elimine tu pedido anterior.</span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Banner de aviso: hay un pedido planificado listo para esta semana que no se añade automáticamente */}
        {!hasUnresolvedPreviousOrder && !cutoffStatus.isLocked && plannedOrderForCurrentWeek && (
          <div className="flex mb-8 w-full max-w-xl mx-auto bg-gradient-to-r from-emerald-50 to-teal-50 border-2 border-emerald-300 rounded-2xl p-4 flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-left shadow-xs animate-in fade-in duration-200">
            <div className="flex items-start gap-3">
              <div className="p-2 bg-emerald-100 rounded-xl text-emerald-800 shrink-0 mt-0.5">
                <Sparkles size={20} />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h4 className="font-bold text-emerald-950 text-sm">Hay un pedido planificado para esta semana</h4>
                  <span className="text-[10px] font-bold bg-emerald-200 text-emerald-900 px-2 py-0.5 rounded-full uppercase">
                    Aviso
                  </span>
                </div>
                <p className="text-xs text-emerald-900/90 mt-1 leading-relaxed">
                  Tienes preparado: <strong>{plannedOrderForCurrentWeek.title}</strong> ({plannedOrderForCurrentWeek.items.length} productos).
                  No se añade automáticamente: pulsa en <strong>"Añadir pedido planificado"</strong> para incorporarlo y revisarlo en tu espacio de trabajo.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => handleActivatePlannedOrder(plannedOrderForCurrentWeek)}
              className="w-full sm:w-auto px-4 py-2.5 bg-emerald-700 hover:bg-emerald-800 active:bg-emerald-900 text-white rounded-xl text-xs font-bold transition-all shadow-xs shrink-0 cursor-pointer flex items-center justify-center gap-1.5"
            >
              <Sparkles size={14} />
              <span>Añadir pedido planificado</span>
            </button>
          </div>
        )}

        {/* Action Buttons: MenuTile style (similar to Home) */}
        <div className="flex flex-wrap items-start justify-center gap-8 sm:gap-10 md:gap-14 mb-8">
          {/* Botón 1: Continuar con el pedido anterior */}
          <button
            type="button"
            disabled={!userSavedOrder}
            onClick={() => {
              if (userSavedOrder) {
                handleContinuePrevious();
              }
            }}
            className={`group flex flex-col items-center text-center transition-all focus:outline-none ${
              userSavedOrder
                ? 'cursor-pointer hover:-translate-y-1'
                : 'opacity-40 cursor-not-allowed grayscale select-none'
            }`}
            title={userSavedOrder ? `Continuar con "${userSavedOrder.title}"` : 'No tienes ningún pedido guardado actualmente'}
          >
            <MenuTile
              label="CONTINUAR"
              icon="anterior"
              className={`w-32 h-32 md:w-36 md:h-36 transition-transform ${
                userSavedOrder ? 'group-hover:scale-105' : ''
              }`}
            />
            <span className={`font-bold text-sm sm:text-base mt-3.5 transition-colors ${
              userSavedOrder ? 'text-stone-800 group-hover:text-teal-700' : 'text-stone-400'
            }`}>
              Continuar pedido
            </span>
            <span className="text-xs text-stone-500 max-w-[150px] leading-snug mt-0.5 text-center">
              {hasUnresolvedPreviousOrder
                ? 'Revisar pedido enviado'
                : userSavedOrder
                  ? 'Editar pedido guardado'
                  : 'Sin pedido guardado'}
            </span>
            {userSavedOrder ? (
              <div className="mt-2 flex flex-col items-center gap-1">
                <span className={`inline-flex items-center justify-center text-center px-2.5 py-0.5 rounded-full text-[11px] font-bold leading-none ${
                  hasUnresolvedPreviousOrder
                    ? 'bg-amber-100 text-amber-900 border border-amber-300'
                    : 'bg-teal-50 text-teal-700 border border-teal-200'
                }`}>
                  {hasUnresolvedPreviousOrder ? 'En tramitación' : '1 activo'}
                </span>
                <span className={`inline-flex items-center justify-center text-center px-2 py-0.5 rounded-full text-[10px] font-bold leading-none ${
                  userSavedOrder.status === 'draft'
                    ? 'bg-amber-50 text-amber-800 border border-amber-300'
                    : 'bg-emerald-50 text-emerald-800 border border-emerald-300'
                }`}>
                  {userSavedOrder.status === 'draft' ? 'Aún no enviado' : 'Enviado'}
                </span>
                {userSavedOrder.status !== 'draft' && (
                  <span className="text-[10px] text-amber-700 font-semibold mt-0.5 flex items-center gap-1">
                    <Undo2 size={10} />
                    Clic para ver o deshacer
                  </span>
                )}
              </div>
            ) : (
              <span className="mt-2 inline-flex items-center justify-center text-center px-2.5 py-0.5 rounded-full text-[11px] font-medium leading-none bg-stone-100 text-stone-400 border border-stone-200">
                Desactivado
              </span>
            )}
          </button>

          {/* Botón 2: Iniciar nuevo pedido (DESACTIVADO si ya tiene pedido activo o anterior sin resolver) */}
          <button
            type="button"
            disabled={Boolean(userSavedOrder) || hasUnresolvedPreviousOrder}
            onClick={userSavedOrder || hasUnresolvedPreviousOrder ? undefined : handleStartNewOrderClick}
            className={`group flex flex-col items-center text-center transition-all focus:outline-none ${
              userSavedOrder || hasUnresolvedPreviousOrder
                ? 'opacity-40 cursor-not-allowed grayscale select-none'
                : 'cursor-pointer hover:-translate-y-1'
            }`}
            title={
              hasUnresolvedPreviousOrder
                ? `Tienes un pedido anterior pendiente de tramitar por Compras ("${unresolvedPreviousOrder?.title}"). No podrás iniciar un nuevo pedido hasta que Compras tramite y elimine el pedido anterior.`
                : userSavedOrder
                  ? `Ya tienes un pedido activo guardado ("${userSavedOrder.title}"). Solo se permite 1 pedido por usuario. Edita el anterior o elimínalo si deseas empezar de nuevo.`
                  : 'Iniciar nuevo pedido desde cero'
            }
          >
            <MenuTile
              label="NUEVO"
              icon="nuevo"
              className={`w-32 h-32 md:w-36 md:h-36 transition-transform ${
                userSavedOrder || hasUnresolvedPreviousOrder ? '' : 'group-hover:scale-105'
              }`}
            />
            <span className={`font-bold text-sm sm:text-base mt-3.5 transition-colors ${
              userSavedOrder || hasUnresolvedPreviousOrder ? 'text-stone-400' : 'text-stone-800 group-hover:text-teal-700'
            }`}>
              Nuevo pedido
            </span>
            <span className="text-xs text-stone-500 max-w-[150px] leading-snug mt-0.5 text-center inline-block">
              {hasUnresolvedPreviousOrder 
                ? 'Pedido anterior en tramitación'
                : userSavedOrder 
                  ? 'Ya tienes un pedido activo' 
                  : 'Iniciar desde cero'}
            </span>
            {hasUnresolvedPreviousOrder ? (
              <span className="mt-2 inline-flex items-center justify-center text-center px-2.5 py-0.5 rounded-full text-[11px] font-medium leading-none bg-amber-100 text-amber-800 border border-amber-300">
                Bloqueado por compras
              </span>
            ) : userSavedOrder ? (
              <span className="mt-2 inline-flex items-center justify-center text-center px-2.5 py-0.5 rounded-full text-[11px] font-medium leading-none bg-stone-200/90 text-stone-500 border border-stone-300">
                Desactivado (1 máx.)
              </span>
            ) : (
              <span className="mt-2 inline-flex items-center justify-center text-center px-2.5 py-0.5 rounded-full text-[11px] font-bold leading-none bg-teal-50 text-teal-700 border border-teal-200">
                Disponible
              </span>
            )}
          </button>

          {/* Botón 3: Consolidación de pedidos (SOLO visible para Administrador y Compras) */}
          {canConsolidate && (
            <button
              type="button"
              onClick={() => {
                setActiveTab('consolidate');
                setEntryChoice('consolidate');
              }}
              className="group flex flex-col items-center text-center transition-all focus:outline-none cursor-pointer hover:-translate-y-1"
              title="Consolidación de pedidos por proveedor o docente"
            >
              <MenuTile
                label="CONSOLIDAR"
                icon="consolidar"
                className="w-32 h-32 md:w-36 md:h-36 group-hover:scale-105 transition-transform"
              />
              <span className="font-bold text-stone-800 text-sm sm:text-base mt-3.5 group-hover:text-teal-700 transition-colors">
                Consolidación
              </span>
              <span className="text-xs text-stone-500 max-w-[150px] leading-snug mt-0.5 text-center">
                Compras y economato
              </span>
              <span className="mt-2 inline-flex items-center justify-center text-center px-2.5 py-0.5 rounded-full text-[11px] font-bold leading-none bg-amber-50 text-amber-800 border border-amber-200">
                {submittedOrders.length} {submittedOrders.length === 1 ? 'pedido enviado' : 'pedidos enviados'}
              </span>
            </button>
          )}

          {/* Botón 4: Planificar pedidos futuros (solo en versión escritorio/tablet, oculto en versión móvil) */}
          <button
            type="button"
            onClick={() => {
              setEntryChoice('future-planning');
            }}
            className="hidden md:flex flex-col items-center text-center transition-all focus:outline-none cursor-pointer hover:-translate-y-1"
            title="Planificar pedidos para las próximas 4 semanas"
          >
            <MenuTile
              label="PLANIFICAR"
              icon="planificar"
              className="w-32 h-32 md:w-36 md:h-36 group-hover:scale-105 transition-transform"
            />
            <span className="font-bold text-stone-800 text-sm sm:text-base mt-3.5 group-hover:text-teal-700 transition-colors">
              Planificar pedidos futuros
            </span>
            <span className="text-xs text-stone-500 max-w-[150px] leading-snug mt-0.5 text-center">
              Hasta 4 semanas vista
            </span>
            {futurePlannedCount > 0 ? (
              <span className="mt-2 inline-flex items-center justify-center text-center px-2.5 py-0.5 rounded-full text-[11px] font-bold leading-none bg-indigo-50 text-indigo-700 border border-indigo-200">
                {futurePlannedCount} {futurePlannedCount === 1 ? 'semana preparada' : 'semanas preparadas'}
              </span>
            ) : (
              <span className="mt-2 inline-flex items-center justify-center text-center px-2.5 py-0.5 rounded-full text-[11px] font-bold leading-none bg-teal-50 text-teal-700 border border-teal-200">
                4 semanas disponibles
              </span>
            )}
          </button>

          {/* Botón 5: Historial de pedidos organizados por días (Accesible para TODOS los docentes) */}
          <button
            type="button"
            onClick={() => setShowTeacherOrderHistoryModal(true)}
            className="flex flex-col items-center text-center transition-all focus:outline-none cursor-pointer hover:-translate-y-1 group"
            title="Consultar tu historial completo de pedidos organizados por días con previsualización e impresión"
          >
            <MenuTile
              label="HISTORIAL"
              icon="historial"
              className="w-32 h-32 md:w-36 md:h-36 group-hover:scale-105 transition-transform"
            />
            <span className="font-bold text-stone-800 text-sm sm:text-base mt-3.5 group-hover:text-teal-700 transition-colors">
              Historial de pedidos
            </span>
            <span className="text-xs text-stone-500 max-w-[150px] leading-snug mt-0.5 text-center">
              Organizado por días
            </span>
            <span className="mt-2 inline-flex items-center justify-center text-center px-2.5 py-0.5 rounded-full text-[11px] font-bold leading-none bg-indigo-50 text-indigo-700 border border-indigo-200">
              Previsualizar e imprimir
            </span>
          </button>
        </div>

        {/* Modal de confirmación si ya tiene pedido guardado al pulsar "Iniciar nuevo pedido" */}
        {showConfirmNewModal && (
          <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-stone-200">
              <div className="w-12 h-12 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center mb-4">
                <AlertCircle size={26} />
              </div>
              <h3 className="text-lg font-bold text-stone-900 mb-2">
                ¿Iniciar un nuevo pedido?
              </h3>
              <p className="text-xs sm:text-sm text-stone-600 mb-4 leading-relaxed">
                Ya tienes un pedido guardado en el sistema: <strong className="text-stone-900">"{userSavedOrder?.title}"</strong>.
                <br /><br />
                Todos los usuarios pueden tener <strong>únicamente un pedido guardado</strong>. Si inicias un nuevo pedido y lo guardas, tu pedido anterior será reemplazado.
              </p>
              <div className="flex flex-col sm:flex-row gap-2.5 justify-end">
                <button
                  type="button"
                  onClick={() => {
                    setShowConfirmNewModal(false);
                    handleContinuePrevious();
                  }}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-700 transition-colors"
                >
                  Continuar con el anterior
                </button>
                <button
                  type="button"
                  onClick={startFreshOrder}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-teal-600 hover:bg-teal-700 text-white transition-colors"
                >
                  Sí, iniciar nuevo pedido
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ==================== FUTURE PLANNING 4-WEEK SELECTION PANEL ====================
  if (entryChoice === 'future-planning') {
    return (
      <div className="flex flex-col items-center justify-start min-h-[calc(100vh-8rem)] p-4 sm:p-8 max-w-5xl mx-auto font-sans pb-24 relative z-10">
        {/* Mobile notice: Future planning is hidden/disabled on mobile */}
        <div className="md:hidden w-full max-w-sm mx-auto my-12 bg-white rounded-2xl border-2 border-stone-200 p-6 text-center shadow-md">
          <CalendarDays size={32} className="mx-auto text-teal-600 mb-3" />
          <h3 className="text-base font-bold text-stone-900 mb-2">Planificación de pedidos futuros</h3>
          <p className="text-xs text-stone-600 mb-5 leading-relaxed">
            La planificación de pedidos futuros solo está disponible en la versión de escritorio o tablet.
          </p>
          <button
            type="button"
            onClick={() => setEntryChoice(null)}
            className="w-full py-2.5 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer"
          >
            Volver al Menú de Pedidos
          </button>
        </div>

        {/* Desktop / Tablet Container */}
        <div className="hidden md:flex flex-col items-center w-full">
          {/* Top Back Navigation */}
          <div className="w-full flex items-center justify-between mb-6">
            <button
              type="button"
              onClick={() => {
                setSelectedPlanningCycle(null);
                setEntryChoice(null);
              }}
              className="px-4 py-2.5 rounded-xl border-2 border-stone-200 bg-white hover:bg-stone-50 text-stone-700 hover:text-stone-950 transition-all flex items-center gap-2 text-sm font-bold shadow-xs cursor-pointer"
            >
              <ArrowLeft size={18} className="text-teal-700" />
              <span>Volver a Gestión de Pedidos</span>
            </button>

            <span className="text-xs font-semibold text-stone-500 hidden sm:inline-flex items-center gap-1.5">
              <CalendarDays size={15} className="text-teal-600" />
              Planificación a 4 semanas
            </span>
          </div>

          {/* Header */}
          <div className="text-center max-w-2xl mb-8">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-teal-50 text-teal-800 border border-teal-200 text-xs font-bold uppercase tracking-wider mb-3">
              <Sparkles size={14} className="text-teal-600" />
              Planificación Anticipada
            </div>
            <h1 className="text-3xl sm:text-4xl font-bold text-stone-900 font-serif tracking-tight mb-2.5">
              Planificar Pedidos Futuros
            </h1>
            <p className="text-stone-600 text-sm sm:text-base leading-relaxed">
              Adelanta la confección de tus pedidos para las próximas semanas. Cada pedido quedará guardado y se activará de forma automática al llegar su fecha límite semanal.
            </p>
          </div>

        {/* Informative Rule Card (Very clear for older adults) */}
        <div className="w-full max-w-3xl mb-8 bg-amber-50/70 border-2 border-amber-200/90 rounded-2xl p-4 sm:p-5 flex items-start gap-3.5 shadow-xs text-left">
          <div className="p-2.5 bg-amber-100 rounded-xl text-amber-800 shrink-0 mt-0.5">
            <Clock size={22} />
          </div>
          <div className="flex-1 min-w-0">
            <h3 className="font-bold text-amber-950 text-sm sm:text-base flex items-center gap-2">
              ¿Cómo funciona la activación semanal?
            </h3>
            <p className="text-xs sm:text-sm text-amber-900/90 mt-1 leading-relaxed">
              El rol de compras establece el corte semanal cada <strong>{cutoffStatus.cutoffText}</strong>. Cada semana que ves a continuación empieza exactamente en esa hora límite.
              <br />
              Puedes preparar los pedidos de cualquiera de estas 4 semanas con total calma. Cuando el reloj alcance la fecha límite correspondiente, el pedido se activará automáticamente como tu pedido en curso.
            </p>
          </div>
        </div>

        {/* The 4 Week Selection Cards */}
        <div className="w-full max-w-3xl grid grid-cols-1 md:grid-cols-2 gap-5 mb-8">
          {futureCycles.map((cycle, idx) => {
            const plannedOrder = getOrderForCycle(cycle);
            const hasOrder = Boolean(plannedOrder);
            const itemCount = plannedOrder ? plannedOrder.items.length : 0;
            const weekNumberBadge = idx === 0 ? 'Semana 1 (Próxima)' : `Semana +${idx + 1}`;

            return (
              <div
                key={cycle.key}
                className={`relative rounded-2xl border-2 p-5 sm:p-6 transition-all flex flex-col justify-between ${
                  hasOrder
                    ? 'bg-white border-teal-500 shadow-md ring-2 ring-teal-500/20'
                    : 'bg-white border-stone-200 hover:border-teal-300 shadow-xs hover:shadow-md'
                }`}
              >
                <div>
                  {/* Top Week Pill & Status */}
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <span className={`text-xs font-extrabold px-3 py-1 rounded-full uppercase tracking-wider ${
                      hasOrder
                        ? 'bg-teal-100 text-teal-900 border border-teal-300'
                        : 'bg-stone-100 text-stone-700 border border-stone-200'
                    }`}>
                      {weekNumberBadge}
                    </span>

                    {hasOrder ? (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-300 px-2.5 py-0.5 rounded-full">
                        <CheckCircle size={12} className="text-emerald-600" />
                        Pedido preparado
                      </span>
                    ) : (
                      <span className="text-[11px] font-medium text-stone-400 bg-stone-50 border border-stone-200 px-2.5 py-0.5 rounded-full">
                        Sin pedido aún
                      </span>
                    )}
                  </div>

                  {/* Date Range - Big and readable */}
                  <h2 className="text-lg sm:text-xl font-bold text-stone-900 font-serif mb-1">
                    {cycle.title}
                  </h2>

                  <div className="flex items-center gap-1.5 text-xs text-stone-500 mb-4">
                    <Calendar size={13} className="text-stone-400 shrink-0" />
                    <span>Período: <strong className="text-stone-700">{cycle.dateRangeFormatted}</strong></span>
                  </div>

                  {/* Activation Notice box */}
                  <div className="bg-stone-50 rounded-xl p-3 border border-stone-100 mb-5 flex items-start gap-2">
                    <Clock size={15} className="text-teal-700 shrink-0 mt-0.5" />
                    <p className="text-xs text-stone-600 leading-snug">
                      <strong>Activación:</strong> {cycle.activationNotice}.
                    </p>
                  </div>

                  {/* Summary if order is already planned */}
                  {hasOrder && plannedOrder && (
                    <div className="bg-teal-50/70 border border-teal-200 rounded-xl p-3 mb-5 text-left">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-teal-950">
                          {itemCount} {itemCount === 1 ? 'producto añadido' : 'productos añadidos'}
                        </span>
                        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                          plannedOrder.status === 'draft'
                            ? 'bg-amber-100 text-amber-800 border border-amber-300'
                            : 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                        }`}>
                          {plannedOrder.status === 'draft' ? 'Borrador' : 'Confirmado'}
                        </span>
                      </div>
                      <p className="text-[11px] text-teal-800/80 mt-1 truncate">
                        "{plannedOrder.title}"
                      </p>
                    </div>
                  )}
                </div>

                {/* Card Action Buttons */}
                <div className="pt-2 border-t border-stone-100 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleSelectFutureWeek(cycle)}
                    className={`flex-1 py-3 px-4 rounded-xl text-sm font-bold transition-all flex items-center justify-center gap-2 cursor-pointer shadow-xs ${
                      hasOrder
                        ? 'bg-teal-700 hover:bg-teal-800 active:bg-teal-900 text-white'
                        : 'bg-stone-900 hover:bg-teal-700 text-white'
                    }`}
                  >
                    {hasOrder ? (
                      <>
                        <span>Editar pedido de esta semana</span>
                        <ArrowRight size={16} />
                      </>
                    ) : (
                      <>
                        <Plus size={16} />
                        <span>Planificar pedido para esta semana</span>
                      </>
                    )}
                  </button>

                  {hasOrder && plannedOrder && (
                    <button
                      type="button"
                      onClick={() => setOrderToDelete({ id: plannedOrder.id, title: `${plannedOrder.title} (${cycle.shortLabel})` })}
                      className="p-3 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded-xl transition-colors cursor-pointer shrink-0"
                      title="Eliminar este pedido planificado"
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setShowTeacherOrderHistoryModal(true)}
                  className="w-full mt-2 py-2 px-3 bg-stone-50 hover:bg-stone-100 text-stone-700 border border-stone-200 rounded-xl text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs"
                  title="Elegir un pedido del historial de archivados para planificarlo en esta semana"
                >
                  <Archive size={13} className="text-teal-700" />
                  <span>Añadir desde historial de archivados</span>
                </button>
              </div>
            );
          })}
        </div>

        {/* Security confirmation modal for deleting order */}
        {orderToDelete && (
          <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
            <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-stone-200">
              <div className="w-12 h-12 rounded-full bg-red-100 text-red-700 flex items-center justify-center mb-4">
                <Trash2 size={24} />
              </div>
              <h3 className="text-lg font-bold text-stone-900 mb-2">
                ¿Eliminar pedido planificado?
              </h3>
              <p className="text-xs sm:text-sm text-stone-600 mb-4 leading-relaxed">
                ¿Estás seguro de que deseas eliminar permanentemente el pedido <strong className="text-stone-900">"{orderToDelete.title}"</strong>?
              </p>
              <div className="flex gap-2.5 justify-end">
                <button
                  type="button"
                  onClick={() => setOrderToDelete(null)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-700 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    const idToDelete = orderToDelete.id;
                    setOrderToDelete(null);
                    await handleDeleteOrder(idToDelete);
                  }}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-red-600 hover:bg-red-700 text-white transition-colors"
                >
                  Sí, eliminar pedido
                </button>
              </div>
            </div>
          </div>
        )}
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 max-w-7xl font-sans pb-28 relative z-10">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center mb-6 gap-3">
        <div className="flex items-center gap-3">
          <button
            onClick={() => {
              if (selectedPlanningCycle) {
                setSelectedPlanningCycle(null);
                setEntryChoice('future-planning');
              } else {
                setEntryChoice(null);
              }
            }}
            className="p-2 sm:px-3 sm:py-2 rounded-xl border border-stone-200 bg-white hover:bg-stone-50 text-stone-700 hover:text-stone-950 transition-colors flex items-center gap-1.5 text-xs font-bold shadow-sm cursor-pointer"
            title={selectedPlanningCycle ? 'Volver a la selección de semanas planificadas' : 'Volver al menú de pedidos'}
          >
            <ArrowLeft size={16} className="text-teal-600" />
            <span className="hidden sm:inline">
              {selectedPlanningCycle ? 'Semanas Planificadas' : 'Menú de Pedidos'}
            </span>
          </button>
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-stone-900 tracking-tight">
              {selectedPlanningCycle ? `Pedido ${selectedPlanningCycle.shortLabel}` : 'Pedidos'}
            </h1>
            <p className="text-xs sm:text-sm text-stone-500 mt-0.5">
              {selectedPlanningCycle 
                ? `Planificando para: ${selectedPlanningCycle.title}`
                : (activeTab === 'create' 
                    ? (editingOrderId ? 'Editando tu pedido guardado' : 'Configura tu pedido semanal') 
                    : 'Consolidación de pedidos para compras y economato')}
            </p>
          </div>
        </div>

        {/* Tab Switcher & Quick History Access */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setShowTeacherOrderHistoryModal(true)}
            className="px-3.5 py-2 text-xs font-bold rounded-xl border border-stone-200 bg-white hover:bg-teal-50/70 text-stone-700 hover:text-teal-900 transition-all flex items-center gap-1.5 shadow-xs cursor-pointer"
            title="Abrir historial de pedidos organizados por días"
          >
            <CalendarDays size={15} className="text-teal-600" />
            <span>Historial por días</span>
          </button>

          <div className="flex bg-stone-100 p-1 rounded-xl border border-stone-200">
            <button
              onClick={() => setActiveTab('create')}
              className={`px-4 py-2 text-sm font-semibold rounded-lg transition-all flex items-center gap-2 ${activeTab === 'create' ? 'bg-white text-teal-800 shadow-sm' : 'text-stone-600 hover:text-stone-950'}`}
            >
              <ShoppingCart size={16} />
              Crear Mi Pedido
            </button>
            {canConsolidate && (
              <button
                onClick={() => setActiveTab('consolidate')}
                className={`px-4 py-2 text-sm font-semibold rounded-lg transition-all flex items-center gap-2 ${activeTab === 'consolidate' ? 'bg-white text-teal-800 shadow-sm' : 'text-stone-600 hover:text-stone-950'}`}
              >
                <ListFilter size={16} />
                Consolidar Pedidos
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Banner de aviso para Planificación Futura */}
      {selectedPlanningCycle && selectedPlanningCycle.weekOffset > 0 && (
        <div className="mb-5 bg-gradient-to-r from-teal-50 to-emerald-50 border-2 border-teal-300 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-teal-700 text-white rounded-xl shadow-xs shrink-0">
              <CalendarDays size={24} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-extrabold bg-teal-200 text-teal-900 px-2.5 py-0.5 rounded-full uppercase tracking-wide">
                  {selectedPlanningCycle.shortLabel}
                </span>
                <h3 className="font-bold text-stone-900 text-sm sm:text-base">
                  Planificando: {selectedPlanningCycle.title}
                </h3>
              </div>
              <p className="text-xs text-stone-600 mt-1 leading-relaxed">
                {selectedPlanningCycle.activationNotice}. Tu pedido se guardará y se activará de forma automática al llegar su fecha límite.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setSelectedPlanningCycle(null);
              setEntryChoice('future-planning');
            }}
            className="px-4 py-2 bg-white hover:bg-stone-50 border-2 border-teal-300 text-teal-900 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-2xs shrink-0 cursor-pointer"
          >
            <ArrowLeft size={14} />
            <span>Cambiar de semana</span>
          </button>
        </div>
      )}

      {/* Banner de aviso de cierre semanal en la vista de edición/creación (SOLO para semana en curso) */}
      {!selectedPlanningCycle && isLockedForCurrentUser && (
        <div className="mb-5 bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 flex items-start gap-3.5 shadow-xs">
          <div className="p-2 bg-amber-100 rounded-xl text-amber-800 shrink-0 mt-0.5">
            <Lock size={20} />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-bold text-amber-950 text-sm sm:text-base">
                Plazo semanal de pedidos cerrado
              </h3>
              <span className="text-[10px] font-bold bg-amber-200 text-amber-900 px-2 py-0.5 rounded-full uppercase">
                Tramitación en curso
              </span>
            </div>
            <p className="text-xs sm:text-sm text-amber-900/90 mt-1 leading-relaxed">
              La hora límite de pedidos fue el <strong>{cutoffStatus.cutoffText}</strong>. El departamento de compras está pasando los pedidos a los proveedores. No es posible añadir ni modificar productos hasta que compras vuelva a abrir el plazo para la próxima semana.
            </p>
          </div>
        </div>
      )}

      {canConsolidate && cutoffStatus.isLocked && activeTab === 'create' && (
        <div className="mb-5 bg-teal-50 border border-teal-200 rounded-2xl p-3.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs">
          <div className="flex items-center gap-2.5">
            <div className="p-1.5 bg-teal-100 rounded-lg text-teal-800 shrink-0">
              <Lock size={16} />
            </div>
            <p className="text-xs text-teal-900 font-medium">
              <strong>Modo Compras / Administración:</strong> Los pedidos están cerrados para los docentes ({cutoffStatus.cutoffText}). Puedes tramitar pedidos con proveedores y reactivarlos desde la pestaña <strong>Consolidar Pedidos</strong>.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('consolidate')}
            className="px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white rounded-lg text-xs font-bold shrink-0 transition-colors cursor-pointer"
          >
            Ir a Consolidar Pedidos
          </button>
        </div>
      )}

      {activeTab === 'create' ? (
        /* ================= CREATE / EDIT ORDER VIEW ================= */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Columna Izquierda: Añadir al Pedido (Buscador) */}
          <div className="lg:col-span-5 space-y-3">
            {/* Botón para previsualizar el pedido encima del cuadro de añadir pedido */}
            <button
              type="button"
              onClick={() => setShowOrderPreviewModal(true)}
              className="w-full py-2.5 px-4 bg-teal-600 hover:bg-teal-700 active:bg-teal-800 text-white rounded-xl font-bold text-xs sm:text-sm flex items-center justify-center gap-2 transition-all shadow-sm hover:shadow cursor-pointer"
              title="Previsualizar el pedido actual"
            >
              <Eye size={17} />
              <span>Previsualizar Pedido</span>
              {orderItems.length > 0 && (
                <span className="ml-1 px-2 py-0.5 rounded-full text-xs font-bold bg-teal-800 text-teal-100">
                  {orderItems.length} {orderItems.length === 1 ? 'artículo' : 'artículos'}
                </span>
              )}
            </button>

            <div ref={searchBoxRef} className="bg-white rounded-xl shadow-md border-2 border-stone-200 p-3 sm:p-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-2">
                <h3 className="text-sm font-bold text-stone-900 uppercase tracking-wider flex items-center gap-1.5 flex-shrink-0">
                  <PlusCircle size={16} className="text-teal-600" />
                  Añadir al Pedido
                </h3>
                {isCurrentWorkspaceLocked ? (
                  <span className="text-[11px] font-bold text-amber-800 bg-amber-100 border border-amber-200 px-2 py-0.5 rounded-full flex items-center gap-1">
                    <Lock size={11} /> Plazo cerrado
                  </span>
                ) : (
                  <div className="relative flex-1 sm:max-w-xs">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-400" size={13} />
                    <input
                      type="text"
                      placeholder="buscar ingredientes, recetas..."
                      value={search}
                      onChange={(e) => {
                        setSearch(e.target.value);
                        setIsSearchOpen(true);
                      }}
                      onFocus={() => {
                        if (search.trim() !== '') setIsSearchOpen(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setIsSearchOpen(false);
                        }
                      }}
                      className="w-full pl-8 pr-7 py-1 bg-stone-50 border border-stone-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 text-xs text-stone-800 placeholder:text-stone-400"
                    />
                    {search && (
                      <button
                        type="button"
                        onClick={() => {
                          setSearch('');
                          setIsSearchOpen(false);
                        }}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600 p-0.5 rounded-full"
                        title="Limpiar y cerrar búsqueda"
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {isCurrentWorkspaceLocked ? (
                <div className="text-center py-4 px-3 border border-dashed border-amber-200 rounded-lg bg-amber-50/50 flex flex-col items-center justify-center gap-1.5">
                  <Lock size={20} className="text-amber-600 shrink-0" />
                  <p className="text-xs text-amber-900 font-semibold">
                    No se pueden añadir productos en este momento
                  </p>
                  <p className="text-[11px] text-amber-700">
                    Hora límite: {cutoffStatus.cutoffText}. El departamento de compras está tramitando los pedidos semanales.
                  </p>
                </div>
              ) : search.trim() !== '' && isSearchOpen ? (
                <div className="mt-2 pt-2 border-t border-stone-100 max-h-[220px] overflow-y-auto space-y-2.5 pr-1">
                  {filteredMenus.length > 0 && (
                    <div>
                      <div className="text-[10px] font-bold text-stone-400 uppercase tracking-widest mb-1 px-1">
                        Menús ({filteredMenus.length})
                      </div>
                      <div className="space-y-1">
                        {filteredMenus.map(menu => (
                          <div key={menu.id} className="flex justify-between items-center py-1.5 px-2 hover:bg-stone-50 rounded-lg transition-colors border border-transparent hover:border-stone-100 text-xs">
                            <span className="font-semibold text-stone-800 truncate mr-2">{menu.nameES}</span>
                            <button
                              type="button"
                              onClick={() => addOrderItem(menu.id, 'menu')}
                              className="text-teal-700 bg-teal-50 hover:bg-teal-100 px-2 py-0.5 rounded-md transition-colors flex items-center gap-1 font-bold text-xs shrink-0"
                              title="Añadir menú al pedido"
                            >
                              <Plus size={13} />
                              Añadir
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  
                  {filteredRecipes.length > 0 && (
                    <div>
                      <div className="text-[10px] font-bold text-stone-400 uppercase tracking-widest mb-1 px-1">
                        Platos y Elaborados ({filteredRecipes.length})
                      </div>
                      <div className="space-y-1">
                        {filteredRecipes.map(recipe => {
                          const isElaborado = recipe.type === 'elaborado';
                          const isBebida = recipe.type === 'bebida';
                          const typeLabel = isElaborado ? 'Elaborado' : isBebida ? 'Bebida' : 'Plato';
                          const badgeStyle = isElaborado
                            ? 'text-orange-800 bg-orange-100 border border-orange-200'
                            : isBebida
                              ? 'text-blue-800 bg-blue-100 border border-blue-200'
                              : 'text-teal-800 bg-teal-100 border border-teal-200';

                          return (
                            <div key={recipe.id} className="flex justify-between items-center py-1.5 px-2 hover:bg-stone-50 rounded-lg transition-colors border border-transparent hover:border-stone-100 text-xs">
                              <div className="flex items-center gap-2 min-w-0 mr-2">
                                <span className="font-semibold text-stone-800 truncate">{recipe.nameES}</span>
                                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${badgeStyle}`}>
                                  {typeLabel}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => addOrderItem(recipe.id, 'recipe')}
                                className="text-teal-700 bg-teal-50 hover:bg-teal-100 px-2 py-0.5 rounded-md transition-colors flex items-center gap-1 font-bold text-xs shrink-0"
                                title={`Añadir ${typeLabel.toLowerCase()} al pedido`}
                              >
                                <Plus size={13} />
                                Añadir
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {filteredIngredients.length > 0 && (
                    <div>
                      <div className="text-[10px] font-bold text-stone-400 uppercase tracking-widest mb-1 px-1">
                        Ingredientes Directos ({filteredIngredients.length})
                      </div>
                      <div className="space-y-1">
                        {filteredIngredients.slice(0, 30).map(ing => (
                          <div key={ing.id} className="flex justify-between items-center py-1.5 px-2 hover:bg-stone-50 rounded-lg transition-colors border border-transparent hover:border-stone-100 text-xs">
                            <span className="font-semibold text-stone-800 truncate mr-2">
                              {ing.nameES} <span className="text-[11px] text-stone-400 font-mono">({ing.unit})</span>
                            </span>
                            <button
                              type="button"
                              onClick={() => addOrderItem(ing.id, 'ingredient')}
                              className="text-teal-700 bg-teal-50 hover:bg-teal-100 px-2 py-0.5 rounded-md transition-colors flex items-center gap-1 font-bold text-xs shrink-0"
                              title="Añadir ingrediente al pedido"
                            >
                              <Plus size={13} />
                              Añadir
                            </button>
                          </div>
                        ))}
                        {filteredIngredients.length > 30 && (
                          <div className="text-center text-[10px] text-stone-400 py-1 font-mono">
                            Escribe más para filtrar entre los {filteredIngredients.length} ingredientes restantes...
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                  
                  {filteredRecipes.length === 0 && filteredMenus.length === 0 && filteredIngredients.length === 0 && (
                    <div className="text-center py-4 px-2 text-stone-400 text-xs">
                      <p>No se encontraron resultados para "{search}".</p>
                      <button
                        type="button"
                        onClick={() => openCustomProductModal(search)}
                        className="mt-2 text-xs text-teal-800 bg-teal-50 hover:bg-teal-100 border border-teal-200 px-2.5 py-1 rounded-md font-semibold inline-flex items-center gap-1.5 transition-colors"
                      >
                        <Plus size={13} />
                        Pedir "{search}" fuera de catálogo
                      </button>
                    </div>
                  )}
                </div>
              ) : null}

              {/* Botón para solicitar producto fuera de catálogo (sin añadir a BD) */}
              <div className="mt-2.5 pt-2 border-t border-stone-100">
                <button
                  type="button"
                  disabled={isCurrentWorkspaceLocked}
                  onClick={() => openCustomProductModal()}
                  className={`w-full py-1.5 px-2.5 border rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
                    isCurrentWorkspaceLocked
                      ? 'bg-stone-100 text-stone-400 border-stone-200 cursor-not-allowed'
                      : 'bg-stone-50 hover:bg-teal-50/70 border-dashed border-stone-300 hover:border-teal-400 text-stone-700 hover:text-teal-800 cursor-pointer'
                  }`}
                  title={isCurrentWorkspaceLocked ? 'Plazo de pedidos cerrado' : 'Pedir un producto especial no disponible en el catálogo'}
                >
                  {isCurrentWorkspaceLocked ? (
                    <Lock size={14} className="text-stone-400 shrink-0" />
                  ) : (
                    <PlusCircle size={14} className="text-teal-600 shrink-0" />
                  )}
                  <span>¿No encuentras un producto? <strong>Pedir fuera de catálogo</strong></span>
                </button>
              </div>
            </div>
          </div>

          {/* Columna Derecha: Formulario del Pedido */}
          <div className="lg:col-span-7 space-y-4">
            <div className="bg-white rounded-xl shadow-md border-2 border-stone-200 p-4">
              <div className="flex items-center justify-between border-b border-stone-100 pb-2.5 mb-3 gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <ShoppingCart size={18} className="text-teal-600 shrink-0" />
                  <h2 className="text-base font-bold text-stone-900 leading-none mr-0.5">
                    {editingOrderId ? 'Editando Pedido' : 'Nuevo Pedido'}
                  </h2>
                  {editingOrderId && (
                    <span className="inline-flex items-center justify-center text-center text-[10px] font-bold leading-none bg-teal-50 text-teal-700 border border-teal-200 px-2.5 py-1 rounded-full uppercase tracking-wide shrink-0">
                      Pedido Activo
                    </span>
                  )}

                  {/* Cuadro de estado: Pedido aún no enviado / Pedido enviado */}
                  {!isCurrentOrderSent ? (
                    <span
                      className="inline-flex items-center justify-center text-center gap-1.5 text-[10px] font-bold leading-none bg-amber-50 text-amber-800 border border-amber-300 px-2.5 py-1 rounded-full uppercase tracking-wide shrink-0 shadow-2xs"
                      title="Este pedido aún no ha sido enviado a compras. Recuerda pulsar 'Enviar Pedido' antes de que finalice el plazo semanal."
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse shrink-0"></span>
                      Pedido aún no enviado
                    </span>
                  ) : (
                    <div className="inline-flex items-center gap-1.5 flex-wrap">
                      <span
                        className="inline-flex items-center justify-center text-center gap-1.5 text-[10px] font-bold leading-none bg-emerald-50 text-emerald-800 border border-emerald-300 px-2.5 py-1 rounded-full uppercase tracking-wide shrink-0 shadow-2xs"
                        title="Este pedido ya ha sido formalmente enviado a la consolidación de compras."
                      >
                        <CheckCircle size={11} className="text-emerald-600 shrink-0" />
                        Pedido enviado
                      </span>
                      <button
                        type="button"
                        onClick={handleUnsendOrder}
                        disabled={isSaving || isCurrentWorkspaceLocked}
                        className="inline-flex items-center gap-1 text-[10px] font-bold text-amber-800 hover:text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-300 px-2.5 py-1 rounded-full transition-colors cursor-pointer shadow-2xs disabled:opacity-40 disabled:cursor-not-allowed"
                        title="Deshacer el envío para volver a poner el pedido en borrador y poder añadir o modificar productos. Desaparecerá de la lista de consolidación."
                      >
                        <Undo2 size={11} />
                        Deshacer envío
                      </button>
                    </div>
                  )}

                  {/* Cuenta atrás según la hora límite definida por compras o administración */}
                  <OrderCountdownBadge
                    targetDate={cutoffStatus.nextCutoffDate}
                    isLocked={cutoffStatus.isLocked}
                    cutoffText={cutoffStatus.cutoffText}
                    nextCutoffText={cutoffStatus.nextCutoffText}
                  />
                </div>
                {editingOrderId && (
                  <button
                    type="button"
                    onClick={() => setOrderToDelete({ id: editingOrderId, title: autoOrderTitle })}
                    className="text-xs text-stone-400 hover:text-red-600 hover:bg-red-50 px-2 py-1 rounded-lg transition-colors flex items-center gap-1 font-medium cursor-pointer shrink-0"
                    title="Eliminar este pedido guardado"
                  >
                    <Trash2 size={13} />
                    <span>Eliminar pedido</span>
                  </button>
                )}
              </div>

              {/* Banner de aviso si hay un pedido anterior en tramitación */}
              {!selectedPlanningCycle && hasUnresolvedPreviousOrder && (
                <div className="mb-3.5 bg-amber-50 border-2 border-amber-300 rounded-xl p-3 flex items-start gap-2.5 shadow-2xs">
                  <div className="p-1 rounded-lg bg-amber-100 text-amber-800 shrink-0 mt-0.5">
                    <Clock size={16} />
                  </div>
                  <div>
                    <p className="text-xs font-bold text-amber-950 leading-tight">
                      Pedido anterior en tramitación por Compras ({unresolvedPreviousOrder?.title})
                    </p>
                    <p className="text-[11px] text-amber-800/90 leading-tight mt-0.5">
                      El departamento de compras está gestionando los pedidos de la semana anterior. Puedes preparar y guardar borradores, pero no podrás enviar un nuevo pedido hasta que Compras tramite y elimine los pedidos anteriores.
                    </p>
                  </div>
                </div>
              )}

              {/* Banner informativo si el pedido está actualmente enviado */}
              {isCurrentOrderSent && (
                <div className="mb-3.5 bg-emerald-50/90 border border-emerald-200 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
                  <div className="flex items-start sm:items-center gap-2.5">
                    <div className="p-1.5 rounded-lg bg-emerald-100 text-emerald-800 shrink-0 mt-0.5 sm:mt-0">
                      <CheckCircle size={16} />
                    </div>
                    <div>
                      <p className="text-xs font-bold text-emerald-950 leading-tight">
                        Este pedido está actualmente enviado a consolidación
                      </p>
                      <p className="text-[11px] text-emerald-800 leading-tight mt-0.5">
                        Si por equivocación necesitas añadir más cosas o corregir cantidades, pulsa en <strong>"Deshacer Envío"</strong>. Tu pedido volverá a ser un borrador y se retirará automáticamente de la lista de compras hasta que vuelvas a enviarlo.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleUnsendOrder}
                    disabled={isSaving || isLockedForCurrentUser}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-300 transition-colors shrink-0 cursor-pointer shadow-2xs disabled:opacity-40"
                    title="Deshacer el envío para volver a poner el pedido en borrador"
                  >
                    <Undo2 size={13} className="text-amber-800" />
                    <span>Deshacer Envío</span>
                  </button>
                </div>
              )}

              {/* Aviso: hay un pedido planificado para esta semana y se puede añadir */}
              {!selectedPlanningCycle && plannedOrderForCurrentWeek && (!editingOrderId || editingOrderId !== plannedOrderForCurrentWeek.id) && (
                <div className="mb-3.5 bg-gradient-to-r from-emerald-50 to-teal-50 border-2 border-emerald-300 rounded-xl p-3 sm:p-3.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-xs animate-in fade-in duration-200">
                  <div className="flex items-start gap-2.5">
                    <div className="p-1.5 rounded-lg bg-emerald-100 text-emerald-800 shrink-0 mt-0.5">
                      <Sparkles size={18} />
                    </div>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-emerald-950 text-xs sm:text-sm">
                          Hay un pedido planificado listo para esta semana
                        </span>
                        <span className="text-[10px] font-bold bg-emerald-200 text-emerald-900 px-2 py-0.5 rounded-full uppercase">
                          Aviso
                        </span>
                      </div>
                      <p className="text-[11px] text-emerald-900/90 leading-tight mt-0.5">
                        Tienes guardado el plan: <strong>"{plannedOrderForCurrentWeek.title}"</strong> ({plannedOrderForCurrentWeek.items.length} productos).
                        No se ha añadido automáticamente. Pulsa en <strong>"Añadir pedido planificado"</strong> para incorporarlo ahora a tu espacio de trabajo.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleActivatePlannedOrder(plannedOrderForCurrentWeek)}
                    className="w-full sm:w-auto px-3.5 py-2 bg-emerald-700 hover:bg-emerald-800 active:bg-emerald-900 text-white rounded-lg text-xs font-bold transition-all shadow-xs shrink-0 flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <Sparkles size={13} />
                    <span>Añadir pedido planificado</span>
                  </button>
                </div>
              )}

              {/* Identificador automático del pedido */}
              <div className="mb-3.5 bg-gradient-to-r from-stone-50 to-teal-50/30 border border-stone-200/90 rounded-xl px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shadow-2xs">
                <div className="min-w-0">
                  <span className="text-[10px] font-bold text-stone-400 uppercase tracking-widest block">
                    Identificador Automático del Pedido
                  </span>
                  <div className="text-sm font-bold text-stone-900 flex items-center gap-2 mt-0.5 truncate">
                    <FileText size={15} className="text-teal-600 shrink-0" />
                    <span className="truncate">{autoOrderTitle}</span>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0 text-[11px] font-medium text-stone-600">
                  <span className="inline-flex items-center gap-1 bg-white border border-stone-200/80 px-2 py-0.5 rounded-lg shadow-2xs">
                    <User size={12} className="text-teal-600" />
                    <span className="truncate max-w-[130px]">{appUser?.name || 'Docente'}</span>
                  </span>
                  {cutoffStatus.nextCutoffText && (
                    <span className="inline-flex items-center gap-1 bg-white border border-stone-200/80 px-2 py-0.5 rounded-lg shadow-2xs text-teal-800" title="Fecha límite semanal del pedido">
                      <Clock size={12} className="text-teal-600" />
                      <span>{cutoffStatus.nextCutoffText}</span>
                    </span>
                  )}
                </div>
              </div>

              {/* Opción de Pedido para Evento */}
              <div className={`mb-3.5 rounded-xl border p-3 sm:p-3.5 transition-all shadow-2xs ${
                isEvent 
                  ? 'bg-purple-50/70 border-purple-200' 
                  : 'bg-white border-stone-200/90 hover:border-stone-300'
              }`}>
                <div className="flex items-start sm:items-center justify-between gap-3">
                  <label className="flex items-center gap-2.5 cursor-pointer select-none flex-1">
                    <input
                      type="checkbox"
                      checked={isEvent}
                      disabled={isCurrentWorkspaceLocked}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setIsEvent(checked);
                        if (!checked) {
                          setEventName('');
                        }
                      }}
                      className="w-4 h-4 rounded text-purple-600 focus:ring-purple-500 border-stone-300 transition-colors cursor-pointer disabled:cursor-not-allowed"
                    />
                    <div className="flex items-center gap-2">
                      <Sparkles size={16} className={isEvent ? 'text-purple-600 shrink-0' : 'text-stone-400 shrink-0'} />
                      <span className="text-xs font-bold text-stone-800">
                        ¿Este pedido es para un evento especial o servicio extraordinario?
                      </span>
                    </div>
                  </label>
                  {isEvent && (
                    <span className="hidden sm:inline-flex text-[10px] font-bold text-purple-800 bg-purple-100 border border-purple-200 px-2 py-0.5 rounded-md uppercase tracking-wider shrink-0">
                      Modo Evento
                    </span>
                  )}
                </div>

                {isEvent && (
                  <div className="mt-3 pt-3 border-t border-purple-100/90 animate-in fade-in duration-200">
                    <label className="block text-[11px] font-bold text-purple-950 uppercase tracking-wider mb-1.5">
                      Nombre o descripción del evento <span className="text-purple-600">*</span>
                    </label>
                    <div className="relative">
                      <input
                        type="text"
                        value={eventName}
                        disabled={isCurrentWorkspaceLocked}
                        onChange={(e) => setEventName(e.target.value)}
                        placeholder="Ej. Jornadas Micológicas, Graduación 2º Cocina, Catering Día del Libro, Semana del Pincho..."
                        className="w-full px-3 py-2 text-xs font-semibold text-stone-900 bg-white border border-purple-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-500 placeholder:text-stone-400 placeholder:font-normal"
                        autoFocus={!eventName}
                      />
                    </div>
                    <p className="text-[10px] text-purple-700/80 mt-1.5">
                      El nombre del evento se incorporará automáticamente al identificador del pedido, en la cabecera del consolidado de compras y en tu historial docente.
                    </p>
                  </div>
                )}
              </div>

              {orderItems.length === 0 ? (
                <div className="text-center py-12 px-4 border-2 border-dashed border-stone-200 rounded-xl bg-stone-50/60 mb-4">
                  <ShoppingCart size={32} className="mx-auto text-stone-300 mb-2" />
                  <p className="text-sm font-semibold text-stone-700">El pedido está vacío</p>
                  <p className="text-xs text-stone-500 mt-1 max-w-sm mx-auto">
                    Busca recetas, menús o ingredientes en el panel izquierdo, o solicita un producto fuera de catálogo.
                  </p>
                </div>
              ) : (
                <div className="border border-stone-200 rounded-xl overflow-hidden shadow-2xs bg-white mb-4">
                  <div className="max-h-[480px] overflow-y-auto overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="sticky top-0 bg-stone-50/95 backdrop-blur-xs border-b border-stone-200 z-10 text-stone-600 font-semibold text-[10px] uppercase tracking-wider">
                        <tr>
                          <th className="py-2 px-2.5 w-8 text-center text-stone-400 font-mono">#</th>
                          <th className="py-2 px-3 min-w-[180px]">Artículo / Producto</th>
                          <th className="py-2 px-3 text-center w-28">Tipo</th>
                          <th className="py-2 px-3 text-center w-36">Cantidad</th>
                          <th className="py-2 px-2 text-center w-16">Notas</th>
                          <th className="py-2 px-2 text-center w-12">Acción</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-100">
                        {orderItems.map((item, idx) => {
                          const isRecipe = item.type === 'recipe';
                          const isMenu = item.type === 'menu';
                          const isIngredient = item.type === 'ingredient';
                          const isCustom = item.type === 'custom';

                          const data = isRecipe 
                            ? recipes.find(r => r.id === item.id) 
                            : isMenu 
                              ? menus.find(m => m.id === item.id)
                              : isIngredient
                                ? ingredients.find(i => i.id === item.id)
                                : null;

                          if (!isCustom && !data) return null;

                          const itemName = isCustom
                            ? item.customName || 'Producto no catalogado'
                            : isIngredient
                              ? (data as Ingredient).nameES
                              : (data as Recipe).nameES;

                          const detailedIngredients = isRecipe 
                            ? getDetailedRecipeIngredients(
                                item.id, 
                                Number(item.quantity) || 0, 
                                recipes, 
                                ingredients, 
                                item.excludedIngredientIds || [], 
                                item.ingredientNotes || {},
                                item.basePortions
                              ) 
                            : [];
                          const recipeTypeLabel = isRecipe && data ? ((data as Recipe).type === 'elaborado' ? 'Elaborado' : (data as Recipe).type === 'plato' ? 'Plato' : 'Receta') : '';

                          const itemKey = `${item.type}-${item.id}`;
                          const isNoteOpen = expandedNotes[itemKey] || Boolean(item.notes && item.notes.trim() !== '');

                          const unitLabel = isRecipe ? 'rac.' : isMenu ? 'pax' : (isCustom ? item.customUnit || 'ud' : (data as Ingredient).unit);

                          return (
                            <React.Fragment key={itemKey}>
                              <tr className="hover:bg-stone-50/80 transition-colors group">
                                <td className="py-2.5 px-2.5 text-center text-stone-400 font-mono text-[11px]">
                                  {idx + 1}
                                </td>
                                <td className="py-2.5 px-3">
                                  <div className="font-semibold text-stone-900 text-sm leading-tight">
                                    {itemName}
                                  </div>
                                  {isCustom && item.customProvider && (
                                    <div className="text-[10px] text-stone-500 mt-0.5">
                                      Proveedor: <span className="font-medium text-stone-700">{item.customProvider}</span>
                                    </div>
                                  )}
                                  {/* Nota colapsada en formato de píldora clickable */}
                                  {!isNoteOpen && item.notes && (
                                    <div 
                                      onClick={() => setExpandedNotes(prev => ({ ...prev, [itemKey]: true }))}
                                      className="mt-1 text-[11px] text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded px-1.5 py-0.5 inline-flex items-center gap-1 font-medium cursor-pointer transition-colors max-w-full"
                                      title="Clic para editar anotación"
                                    >
                                      <MessageSquare size={11} className="text-amber-600 shrink-0" />
                                      <span className="truncate max-w-[220px]">{item.notes}</span>
                                    </div>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-center whitespace-nowrap">
                                  {isCustom ? (
                                    <span className="text-[10px] font-bold text-amber-800 bg-amber-100 border border-amber-200 px-2 py-0.5 rounded-full inline-block">
                                      Fuera cat. ({item.customUnit || 'ud'})
                                    </span>
                                  ) : isIngredient ? (
                                    <span className="text-[11px] text-stone-600 bg-stone-100 border border-stone-200 px-2 py-0.5 rounded-full font-mono inline-block">
                                      {(data as Ingredient).unit}
                                    </span>
                                  ) : (
                                    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full inline-block ${
                                      isRecipe 
                                        ? (data as Recipe)?.type === 'elaborado'
                                          ? 'text-orange-800 bg-orange-50 border border-orange-200'
                                          : 'text-teal-800 bg-teal-50 border border-teal-200'
                                        : 'text-stone-700 bg-stone-100 border border-stone-200'
                                    }`}>
                                      {isRecipe 
                                        ? ((data as Recipe)?.type === 'elaborado' ? 'Elaborado' : (data as Recipe)?.type === 'plato' ? 'Plato' : 'Receta') 
                                        : 'Menú'}
                                    </span>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 text-center whitespace-nowrap">
                                  <div className="flex flex-col items-center justify-center gap-1">
                                    <div className="inline-flex items-center justify-center gap-1.5">
                                      <input
                                        type="number"
                                        min="0.001"
                                        step="any"
                                        value={item.inputValue !== undefined ? item.inputValue : item.quantity || ''}
                                        onChange={(e) => {
                                          const rawValue = e.target.value;
                                          const numValue = parseFloat(rawValue) || 0;
                                          updateOrderItemQuantity(item.id, item.type, numValue, rawValue);
                                        }}
                                        onFocus={e => e.target.select()}
                                        className="w-16 px-2 py-1 bg-white border border-stone-200 rounded-lg text-sm text-center font-bold focus:ring-2 focus:ring-teal-500 shadow-2xs"
                                      />
                                      <span className="text-xs text-stone-500 font-medium">
                                        {unitLabel}
                                      </span>
                                    </div>
                                    {isRecipe && (() => {
                                      const rec = data as Recipe;
                                      const effectiveBase = item.basePortions && item.basePortions > 0 
                                        ? item.basePortions 
                                        : (rec?.portions && rec.portions > 0 ? rec.portions : (rec?.yieldQuantity && rec.yieldQuantity > 0 ? rec.yieldQuantity : 1));
                                      const multiplier = (Number(item.quantity) || 0) / effectiveBase;
                                      return (
                                        <div className="inline-flex items-center gap-1 text-[10px] text-stone-500 bg-stone-50 border border-stone-200 px-1.5 py-0.5 rounded-md" title="Raciones base para las que se calculó el escandallo original y factor multiplicador">
                                          <span>Base:</span>
                                          <input
                                            type="number"
                                            min="1"
                                            step="1"
                                            value={effectiveBase}
                                            onChange={(e) => {
                                              const val = parseInt(e.target.value) || 1;
                                              updateOrderItemBasePortions(item.id, item.type, val);
                                            }}
                                            className="w-9 px-1 py-0 bg-white border border-stone-300 rounded text-center text-[10px] font-bold text-stone-800 focus:ring-1 focus:ring-teal-500"
                                            title="Modificar raciones base de la receta para este pedido"
                                          />
                                          <span className="text-[9px] text-stone-400">rac.</span>
                                          <span className="font-mono font-bold text-[9px] text-teal-700 bg-teal-50 px-1 rounded">
                                            ×{multiplier.toFixed(2)}
                                          </span>
                                        </div>
                                      );
                                    })()}
                                  </div>
                                </td>
                                <td className="py-2.5 px-2 text-center whitespace-nowrap">
                                  <button
                                    type="button"
                                    onClick={() => setExpandedNotes(prev => ({ ...prev, [itemKey]: !prev[itemKey] }))}
                                    className={`p-1.5 rounded-lg text-xs font-semibold transition-colors inline-flex items-center gap-1 cursor-pointer ${
                                      item.notes && item.notes.trim() !== ''
                                        ? 'bg-amber-100 text-amber-800 hover:bg-amber-200 border border-amber-300'
                                        : 'text-stone-400 hover:text-stone-700 hover:bg-stone-200/60'
                                    }`}
                                    title={item.notes ? `Nota para compras: "${item.notes}"` : 'Añadir anotación o especificación'}
                                  >
                                    <MessageSquare size={13} className={item.notes ? 'text-amber-700' : 'text-stone-400'} />
                                    <span className="text-[10px] hidden sm:inline">{item.notes ? 'Nota' : '+ Nota'}</span>
                                  </button>
                                </td>
                                <td className="py-2.5 px-2 text-center whitespace-nowrap">
                                  <button
                                    type="button"
                                    onClick={() => removeOrderItem(item.id, item.type)}
                                    className="p-1.5 text-stone-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer inline-flex items-center justify-center"
                                    title="Eliminar del pedido"
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </td>
                              </tr>

                              {/* Fila expandible para redactar la nota para compras */}
                              {isNoteOpen && (
                                <tr className="bg-amber-50/50 border-b border-stone-200/80">
                                  <td colSpan={6} className="px-3 py-2">
                                    <div className="flex items-center gap-2">
                                      <MessageSquare size={13} className="text-amber-600 shrink-0 ml-1" />
                                      <input
                                        type="text"
                                        placeholder="Anotación para compras (ej. marca, calibre, madurez, formato específico...)"
                                        value={item.notes || ''}
                                        onChange={(e) => updateOrderItemNotes(item.id, item.type, e.target.value)}
                                        className="flex-1 text-xs px-2.5 py-1 bg-white border border-amber-300 focus:border-amber-500 focus:ring-1 focus:ring-amber-400 rounded-md text-stone-900 placeholder:text-stone-400"
                                        autoFocus={!item.notes}
                                      />
                                      {item.notes && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            updateOrderItemNotes(item.id, item.type, '');
                                            setExpandedNotes(prev => ({ ...prev, [itemKey]: false }));
                                          }}
                                          className="text-[11px] text-stone-400 hover:text-red-600 px-1 py-1 rounded transition-colors whitespace-nowrap cursor-pointer"
                                          title="Borrar anotación"
                                        >
                                          Borrar nota
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => setExpandedNotes(prev => ({ ...prev, [itemKey]: false }))}
                                        className="text-[11px] text-stone-600 hover:text-stone-900 px-2 py-1 rounded bg-stone-100 hover:bg-stone-200 transition-colors whitespace-nowrap cursor-pointer font-medium"
                                      >
                                        Listo
                                      </button>
                                    </div>
                                  </td>
                                </tr>
                              )}

                              {/* Fila de ingredientes pormenorizados para recetas (platos y elaborados) */}
                              {isRecipe && (
                                <tr className="bg-stone-50/40 border-b border-stone-200">
                                  <td className="py-1"></td>
                                  <td colSpan={5} className="pt-0.5 pb-3 px-3">
                                    <DetailedIngredientsBreakdown
                                      detailedIngredients={detailedIngredients}
                                      recipeTypeLabel={recipeTypeLabel}
                                      quantity={item.quantity}
                                      unitLabel={unitLabel}
                                      basePortions={item.basePortions || (data as Recipe)?.portions || ((data as Recipe)?.yieldQuantity || 1)}
                                      isCollapsed={Boolean(collapsedIngredients[itemKey])}
                                      onToggleCollapse={() => setCollapsedIngredients(prev => ({ ...prev, [itemKey]: !prev[itemKey] }))}
                                      isEditable={true}
                                      onToggleExclude={(ingId) => toggleExcludeIngredientFromRecipe(item.id, ingId)}
                                      onUpdateNote={(ingId, note) => updateRecipeIngredientNote(item.id, ingId, note)}
                                    />
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-3 border-t border-stone-100">
                <span className="text-xs text-stone-500 font-medium">
                  {orderItems.length} {orderItems.length === 1 ? 'artículo' : 'artículos'}
                </span>
                <div className="flex items-center gap-2">
                  {editingOrderId && (
                    <button
                      onClick={() => {
                        setEditingOrderId(null);
                        setOrderItems([]);
                        setOrderTitle('');
                        setEntryChoice(null);
                      }}
                      className="bg-stone-100 hover:bg-stone-200 text-stone-700 font-medium py-1.5 px-3 rounded-lg transition-colors text-xs"
                    >
                      Cerrar
                    </button>
                  )}
                  {orderItems.length > 0 && (
                    <>
                      {isCurrentOrderSent && (
                        <button
                          type="button"
                          onClick={handleUnsendOrder}
                          disabled={isSaving || isCurrentWorkspaceLocked}
                          className="bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 font-semibold py-1.5 px-3 rounded-lg transition-colors text-xs flex items-center gap-1.5 cursor-pointer shadow-2xs disabled:opacity-40"
                          title="Deshacer el envío para volver a poner el pedido en borrador y que no aparezca en consolidación"
                        >
                          <Undo2 size={13} className="text-amber-700" />
                          <span>Deshacer Envío</span>
                        </button>
                      )}
                      <button
                        onClick={() => handleSaveOrder(true)}
                        disabled={isSaving}
                        className="bg-teal-50 hover:bg-teal-100 text-teal-800 font-semibold py-1.5 px-3.5 rounded-lg border border-teal-200 transition-colors text-xs disabled:opacity-50 flex items-center gap-1.5"
                      >
                        {isSaving
                          ? '...'
                          : selectedPlanningCycle && selectedPlanningCycle.weekOffset > 0
                            ? (editingOrderId ? 'Guardar Cambios' : `Guardar para ${selectedPlanningCycle.shortLabel}`)
                            : (editingOrderId ? 'Guardar Cambios' : 'Guardar Borrador')}
                      </button>
                      {!isCurrentOrderSent ? (
                        <button
                          onClick={() => handleSaveOrder(false)}
                          disabled={isSaving || isCurrentWorkspaceLocked || (!selectedPlanningCycle && hasUnresolvedPreviousOrder)}
                          className="bg-teal-600 hover:bg-teal-700 text-white font-semibold py-1.5 px-3.5 rounded-lg transition-colors shadow-sm text-xs disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5"
                          title={
                            isCurrentWorkspaceLocked 
                              ? 'Plazo de pedidos cerrado por compras' 
                              : (!selectedPlanningCycle && hasUnresolvedPreviousOrder)
                                ? 'No se puede enviar un nuevo pedido hasta que Compras tramite y elimine tu pedido anterior'
                                : undefined
                          }
                        >
                          {(isCurrentWorkspaceLocked || (!selectedPlanningCycle && hasUnresolvedPreviousOrder)) && <Lock size={12} />}
                          {isSaving
                            ? 'Enviando...'
                            : selectedPlanningCycle && selectedPlanningCycle.weekOffset > 0
                              ? `Confirmar para ${selectedPlanningCycle.shortLabel}`
                              : 'Enviar Pedido'}
                        </button>
                      ) : (
                        <span className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-300 font-bold px-3 py-1.5 rounded-lg inline-flex items-center gap-1.5">
                          <CheckCircle size={13} className="text-emerald-600" />
                          {selectedPlanningCycle && selectedPlanningCycle.weekOffset > 0
                            ? `Confirmado para ${selectedPlanningCycle.shortLabel}`
                            : 'Enviado a consolidación'}
                        </span>
                      )}
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ================= CONSOLIDATE VIEW ================= */
        <div className="space-y-4">
          {/* Panel de Control de Límite Semanal de Pedidos (Rol de Compras y Administración) */}
          {canConsolidate && (
            <div className="bg-white rounded-xl shadow-md border-2 border-stone-200 p-4 sm:p-5">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-stone-100 pb-4">
                <div className="flex items-start sm:items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center shrink-0">
                    <Clock size={20} />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base sm:text-lg font-bold text-stone-900">
                        Control de Plazo Semanal de Pedidos
                      </h2>
                      {cutoffStatus.isLocked ? (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold bg-red-100 text-red-800 border border-red-200 px-2 py-0.5 rounded-full">
                          <Lock size={12} /> Pedidos bloqueados para docentes
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold bg-green-100 text-green-800 border border-green-200 px-2 py-0.5 rounded-full">
                          <CheckCircle size={12} /> Pedidos abiertos para docentes
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-stone-500 mt-0.5">
                      {cutoffEnabled
                        ? `Límite programado: ${DAYS_OF_WEEK.find(d => d.value === cutoffDay)?.label} a las ${cutoffTime}. ${cutoffStatus.isLocked ? 'Los docentes no pueden añadir productos hasta que los reactives.' : `Próximo cierre: ${cutoffStatus.nextCutoffText}`}`
                        : 'El límite semanal está desactivado. Los docentes pueden realizar pedidos libremente.'}
                    </p>
                  </div>
                </div>

                {/* Acciones Rápidas de Bloqueo / Desbloqueo y Eliminación de pedidos tramitados */}
                <div className="flex flex-wrap items-center gap-2">
                  {submittedOrders.filter(o => !o.isFuturePlan).length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowConfirmDeleteWeekModal(true)}
                      disabled={isUpdatingStatus}
                      className="px-3.5 py-2 bg-red-50 hover:bg-red-100 text-red-700 hover:text-red-900 border border-red-200 hover:border-red-300 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 disabled:opacity-50 cursor-pointer shadow-2xs"
                      title="Eliminar los pedidos de los docentes ya tramitados para liberar la siguiente semana"
                    >
                      <Trash2 size={14} className="text-red-600" />
                      <span>Eliminar pedidos tramitados ({submittedOrders.filter(o => !o.isFuturePlan).length})</span>
                    </button>
                  )}
                  {cutoffStatus.isLocked ? (
                    <button
                      type="button"
                      onClick={handleUnlockOrdersForNextWeek}
                      disabled={isSavingCutoff}
                      className="px-4 py-2 bg-green-600 hover:bg-green-700 active:bg-green-800 text-white rounded-xl text-xs font-bold transition-all shadow-sm hover:shadow flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                      title="Permitir que los docentes vuelvan a añadir pedidos para la próxima semana"
                    >
                      <Unlock size={15} />
                      <span>Reactivar pedidos para la próxima semana</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handleLockOrdersNow}
                      disabled={isSavingCutoff}
                      className="px-3.5 py-2 bg-stone-100 hover:bg-amber-100 text-stone-700 hover:text-amber-900 border border-stone-200 hover:border-amber-300 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                      title="Bloquear pedidos a los docentes ahora mismo (cierre anticipado)"
                    >
                      <Lock size={14} className="text-amber-700" />
                      <span>Bloquear pedidos ahora</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowArchivedOrdersModal(true)}
                    className="px-3.5 py-2 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 hover:text-indigo-900 border border-indigo-200 hover:border-indigo-300 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs"
                    title="Consultar el histórico de pedidos consolidados archivados"
                  >
                    <Archive size={14} className="text-indigo-600" />
                    <span>Historial Archivado</span>
                  </button>
                </div>
              </div>

              {/* Formulario de Configuración de Día y Hora */}
              <div className="pt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end">
                <div className="lg:col-span-3">
                  <label className="block text-xs font-bold text-stone-600 mb-1">
                    Límite semanal automático
                  </label>
                  <label className="relative inline-flex items-center cursor-pointer mt-1">
                    <input
                      type="checkbox"
                      checked={cutoffEnabled}
                      onChange={(e) => setCutoffEnabled(e.target.checked)}
                      className="sr-only peer"
                    />
                    <div className="w-11 h-6 bg-stone-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-stone-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-teal-600"></div>
                    <span className="ml-2.5 text-xs font-semibold text-stone-800">
                      {cutoffEnabled ? 'Activado' : 'Desactivado'}
                    </span>
                  </label>
                </div>

                <div className="lg:col-span-3">
                  <label className="block text-xs font-bold text-stone-600 mb-1">
                    Día de corte semanal
                  </label>
                  <select
                    value={cutoffDay}
                    disabled={!cutoffEnabled}
                    onChange={(e) => setCutoffDay(Number(e.target.value))}
                    className="w-full text-xs font-medium border border-stone-200 rounded-lg bg-stone-50 disabled:bg-stone-100 disabled:text-stone-400 text-stone-800 py-1.5 px-2.5 focus:ring-2 focus:ring-teal-500"
                  >
                    {DAYS_OF_WEEK.map(d => (
                      <option key={d.value} value={d.value}>{d.label}</option>
                    ))}
                  </select>
                </div>

                <div className="lg:col-span-3">
                  <label className="block text-xs font-bold text-stone-600 mb-1">
                    Hora límite (HH:MM)
                  </label>
                  <input
                    type="time"
                    value={cutoffTime}
                    disabled={!cutoffEnabled}
                    onChange={(e) => setCutoffTime(e.target.value)}
                    className="w-full text-xs font-medium border border-stone-200 rounded-lg bg-stone-50 disabled:bg-stone-100 disabled:text-stone-400 text-stone-800 py-1.5 px-2.5 focus:ring-2 focus:ring-teal-500"
                  />
                </div>

                <div className="lg:col-span-3 flex justify-end">
                  <button
                    type="button"
                    onClick={handleSaveCutoffConfig}
                    disabled={isSavingCutoff}
                    className="w-full sm:w-auto px-4 py-2 bg-teal-700 hover:bg-teal-800 active:bg-teal-900 text-white rounded-lg text-xs font-bold transition-all shadow-xs disabled:opacity-50 cursor-pointer"
                  >
                    {isSavingCutoff ? 'Guardando...' : 'Guardar horario límite'}
                  </button>
                </div>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* ==================== LEFT COLUMN: PEDIDOS DEL PROFESORADO ==================== */}
          <div className="lg:col-span-5 space-y-4">
            <div className="bg-white rounded-xl shadow-md border-2 border-stone-200 p-4 space-y-3">
              <div className="flex justify-between items-center border-b border-stone-100 pb-2">
                <h2 className="text-lg font-bold text-stone-900 flex items-center gap-2">
                  <User size={20} className="text-teal-600" />
                  Pedidos del Profesorado
                </h2>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowArchivedOrdersModal(true)}
                    className="text-[11px] font-bold text-indigo-700 hover:text-indigo-900 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-2 py-0.5 rounded-lg transition-colors flex items-center gap-1 cursor-pointer"
                    title="Consultar pedidos archivados"
                  >
                    <Archive size={12} />
                    <span>Archivados</span>
                  </button>
                  <div className="text-[10px] bg-teal-50 text-teal-800 font-bold px-2 py-0.5 rounded-full uppercase">
                    {submittedOrders.length} {submittedOrders.length === 1 ? 'enviado' : 'enviados'}
                  </div>
                </div>
              </div>

              {/* Selection helpers */}
              <div className="flex flex-wrap gap-2 pb-1">
                <button
                  onClick={() => selectAllOrders('pending')}
                  className="px-2.5 py-1 bg-stone-100 hover:bg-stone-200 rounded-lg text-xs font-semibold text-stone-700 transition-colors"
                >
                  Seleccionar Pendientes
                </button>
                <button
                  onClick={() => selectAllOrders('all')}
                  className="px-2.5 py-1 bg-stone-100 hover:bg-stone-200 rounded-lg text-xs font-semibold text-stone-700 transition-colors"
                >
                  Seleccionar Todos
                </button>
                <button
                  onClick={() => selectAllOrders('none')}
                  className="px-2.5 py-1 bg-stone-100 hover:bg-stone-200 rounded-lg text-xs font-semibold text-stone-700 transition-colors"
                >
                  Deseleccionar
                </button>
              </div>

              <div className="space-y-2 max-h-[450px] overflow-y-auto pr-1">
                {submittedOrders.map(order => {
                  const isChecked = selectedOrderIds.includes(order.id);
                  return (
                    <div
                      key={order.id}
                      onClick={() => toggleOrderSelection(order.id)}
                      className={`p-3.5 rounded-xl border transition-all cursor-pointer flex items-start gap-3 ${isChecked ? 'bg-teal-50/50 border-teal-300 shadow-sm' : 'bg-white border-stone-200 hover:bg-stone-50'}`}
                    >
                      <div className="mt-0.5 text-stone-400">
                        {isChecked ? (
                          <CheckSquare size={18} className="text-teal-600" />
                        ) : (
                          <Square size={18} />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex justify-between items-start gap-2">
                          <h4 className="font-bold text-stone-900 text-sm truncate">{order.title}</h4>
                          <span className={`text-[9px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded flex-shrink-0 ${order.status === 'completed' ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-800'}`}>
                            {order.status === 'completed' ? 'Completado' : 'Pendiente'}
                          </span>
                        </div>
                        
                        <p className="text-xs text-stone-600 mt-1 flex items-center justify-between gap-1">
                          <span className="font-medium text-stone-800">{order.userName}</span>
                        </p>

                        {/* Badges de evento, notas y productos fuera de catálogo */}
                        {(() => {
                          const hasNotes = order.items.some(i => i.notes && i.notes.trim() !== '');
                          const hasCustom = order.items.some(i => i.type === 'custom');
                          if (!hasNotes && !hasCustom && !order.isEvent) return null;
                          return (
                            <div className="flex flex-wrap gap-1.5 mt-1.5">
                              {order.isEvent && (
                                <span className="text-[10px] font-bold text-purple-900 bg-purple-100 border border-purple-300 px-1.5 py-0.5 rounded flex items-center gap-1">
                                  <Sparkles size={10} className="text-purple-700" /> Evento: {order.eventName || 'Especial'}
                                </span>
                              )}
                              {hasNotes && (
                                <span className="text-[10px] font-bold text-amber-900 bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded flex items-center gap-1">
                                  <MessageSquare size={10} className="text-amber-700" /> Con notas
                                </span>
                              )}
                              {hasCustom && (
                                <span className="text-[10px] font-bold text-teal-800 bg-teal-50 border border-teal-200 px-1.5 py-0.5 rounded">
                                  Fuera de catálogo
                                </span>
                              )}
                            </div>
                          );
                        })()}
                        
                        <div className="text-[10px] text-stone-500 mt-2 flex justify-between items-center">
                          <span>{new Date(order.createdAt).toLocaleDateString()}</span>
                          <span className="font-semibold text-stone-700">
                            {order.items.reduce((sum, i) => sum + i.quantity, 0)} items
                          </span>
                        </div>

                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setViewingOrderDetail(order);
                          }}
                          className="mt-2 text-[11px] font-bold text-teal-700 hover:text-teal-900 bg-stone-100 hover:bg-teal-50 px-2 py-1 rounded-md transition-colors flex items-center gap-1 w-fit border border-stone-200 hover:border-teal-200"
                        >
                          <Eye size={12} />
                          Ver pedido y notas
                        </button>
                      </div>
                    </div>
                  );
                })}
                {submittedOrders.length === 0 && (
                  <div className="text-center py-8 text-stone-400 text-sm border-2 border-dashed border-stone-100 rounded-lg bg-stone-50/50">
                    <FolderOpen size={24} className="mx-auto text-stone-300 mb-1" />
                    No hay ningún pedido enviado pendiente de consolidar.
                  </div>
                )}
              </div>

              {/* Bulk actions */}
              {selectedOrderIds.length > 0 && (
                <div className="pt-4 border-t border-stone-100 flex gap-2">
                  <button
                    onClick={handleMarkSelectedCompleted}
                    disabled={isUpdatingStatus}
                    className="flex-1 bg-green-600 hover:bg-green-700 text-white font-semibold py-2 px-3 rounded-xl transition-all text-xs flex justify-center items-center gap-1"
                  >
                    <CheckCircle size={14} />
                    Completar Seleccionados
                  </button>
                  <button
                    onClick={() => setShowBulkDeleteModal(true)}
                    disabled={isUpdatingStatus}
                    className="bg-red-50 hover:bg-red-100 text-red-600 p-2 rounded-xl transition-all border border-red-200 cursor-pointer"
                    title="Eliminar seleccionados"
                  >
                    <Trash size={15} />
                  </button>
                </div>
              )}
            </div>
          </div>

          {/* ==================== RIGHT COLUMN: LISTA DE COMPRA CONSOLIDADA ==================== */}
          <div className="lg:col-span-7">
            <div className="bg-white rounded-xl shadow-md border-2 border-stone-200 overflow-hidden sticky top-8">
              <div className="p-3.5 sm:p-4 border-b border-stone-100 bg-stone-50/50 flex flex-col gap-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <Calculator size={20} className="text-teal-600 shrink-0" />
                    <div className="min-w-0">
                      <h2 className="text-base font-bold text-stone-900 leading-tight truncate">
                        Lista de Compra Consolidada
                      </h2>
                      <p className="text-xs text-stone-500">
                        {`Ingredientes combinados de ${selectedOrderIds.length} pedidos`}
                      </p>
                    </div>
                  </div>

                  {/* Coste Total Badge - Prominente, con texto completo y sin cortes en pantalla móvil */}
                  <div className="bg-teal-50 border border-teal-200/90 rounded-xl px-3.5 py-2 flex items-center justify-between sm:justify-end gap-3 self-stretch sm:self-auto shrink-0 shadow-xs">
                    <span className="text-[10px] text-teal-800 uppercase font-black tracking-wider whitespace-nowrap">
                      Coste Total
                    </span>
                    <span className="text-lg sm:text-xl font-black text-teal-800 whitespace-nowrap tracking-tight">
                      {totalOrderCost.toFixed(2)} €
                    </span>
                  </div>
                </div>

                {/* Barra de opciones de agrupación y exportación a PDF */}
                <div className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 pt-2 border-t border-stone-200/60">
                  <div className="flex-1 min-w-[160px] sm:max-w-xs">
                    <select
                      value={groupBy}
                      onChange={(e) => setGroupBy(e.target.value as 'provider' | 'teacher' | 'ingredient')}
                      className="w-full text-xs font-medium border border-stone-200 rounded-lg bg-white text-stone-700 focus:ring-2 focus:ring-teal-500 py-1.5 pl-2.5 pr-8 shadow-xs"
                    >
                      <option value="provider">Ordenado por Proveedor</option>
                      <option value="teacher">Ordenado por Profesor</option>
                      <option value="ingredient">Ordenado por Lista</option>
                    </select>
                  </div>

                  <button
                    onClick={exportPDF}
                    disabled={isPrinting || aggregatedList.length === 0}
                    className="px-3.5 py-1.5 text-xs font-semibold text-stone-700 hover:text-teal-800 bg-white hover:bg-stone-50 rounded-lg border border-stone-200 transition-colors flex items-center gap-1.5 shadow-xs disabled:opacity-50 disabled:cursor-not-allowed shrink-0 cursor-pointer"
                    title="Descargar PDF Consolidado de Compra"
                  >
                    <Printer size={15} className="text-teal-600" />
                    <span>{isPrinting ? 'Generando PDF...' : 'Imprimir / PDF'}</span>
                  </button>
                </div>
              </div>

              <div className="p-0 max-h-[600px] overflow-y-auto">
                {aggregatedList.length > 0 ? (
                  <>
                    {groupBy === 'provider' ? (
                      /* ================= GROUPED BY PROVIDER VIEW ================= */
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="bg-stone-50 border-b border-stone-200">
                            <th className="px-6 py-2.5 text-xs font-semibold text-stone-500 uppercase tracking-wider">Ingrediente</th>
                            <th className="px-6 py-2.5 text-xs font-semibold text-stone-500 uppercase tracking-wider text-right">Cantidad</th>
                            <th className="px-6 py-2.5 text-xs font-semibold text-stone-500 uppercase tracking-wider text-right">Coste Est.</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100">
                          {sortedProviders.map(provider => {
                            const providerItems = groupedIngredients[provider];
                            const providerTotal = providerItems.reduce((sum, item) => sum + item.totalCost, 0);

                            return (
                              <React.Fragment key={provider}>
                                <tr className="bg-stone-100/90 border-y border-stone-200">
                                  <td colSpan={2} className="px-6 py-2 text-xs font-bold text-stone-800 uppercase tracking-wider">
                                    {provider} ({providerItems.length} {providerItems.length === 1 ? 'producto' : 'productos'})
                                  </td>
                                  <td className="px-6 py-2 text-xs font-bold text-stone-900 text-right">
                                    Subtotal: {providerTotal.toFixed(2)} €
                                  </td>
                                </tr>
                                {providerItems.map((item) => {
                                  const teacherBreakdown = Object.entries(item.byTeacher || {})
                                    .map(([t, q]) => `${formatTeacherName(t)}: ${q % 1 === 0 ? q : q.toFixed(2)} ${item.unit}`)
                                    .join(' · ');

                                  return (
                                    <tr key={item.ingredientId} className="hover:bg-stone-50/50 transition-colors">
                                      <td className="px-6 py-2.5 pl-8">
                                        <div className="text-sm font-semibold text-stone-900 flex items-center gap-1.5">
                                          <span>{item.name}</span>
                                          {item.isCustom && (
                                            <span className="text-[9px] font-bold bg-amber-100 text-amber-800 border border-amber-200 px-1.5 py-0.2 rounded">
                                              Fuera de catálogo
                                            </span>
                                          )}
                                        </div>
                                        {teacherBreakdown && (
                                          <div className="text-xs text-stone-500 mt-0.5">
                                            Solicitado por: <span className="text-stone-700">{teacherBreakdown}</span>
                                          </div>
                                        )}
                                        {item.teacherNotes && Object.keys(item.teacherNotes).length > 0 && (
                                          <div className="mt-1 space-y-1">
                                            {Object.entries(item.teacherNotes).map(([teacher, note]) => (
                                              <div key={teacher} className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-0.5 flex items-start gap-1 font-medium">
                                                <MessageSquare size={12} className="text-amber-600 shrink-0 mt-0.5" />
                                                <span><strong>{formatTeacherName(teacher)}:</strong> {note}</span>
                                              </div>
                                            ))}
                                          </div>
                                        )}
                                      </td>
                                      <td className="px-6 py-2.5 text-right">
                                        <div className="text-sm font-bold text-stone-900">
                                          {item.totalQuantity.toFixed(3)} <span className="text-stone-500 font-normal">{item.unit}</span>
                                        </div>
                                        {item.costPerUnit > 0 && (
                                          <div className="text-[11px] text-stone-400">
                                            {item.costPerUnit.toFixed(2)} €/{item.unit}
                                          </div>
                                        )}
                                      </td>
                                      <td className="px-6 py-2.5 text-right">
                                        <div className="text-sm text-stone-900 font-bold">
                                          {item.totalCost.toFixed(2)} €
                                        </div>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    ) : groupBy === 'teacher' ? (
                      /* ================= GROUPED BY TEACHER VIEW ================= */
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="bg-stone-50 border-b border-stone-200">
                            <th className="px-6 py-2.5 text-xs font-semibold text-stone-500 uppercase tracking-wider">Ingrediente</th>
                            <th className="px-6 py-2.5 text-xs font-semibold text-stone-500 uppercase tracking-wider text-right">Cantidad</th>
                            <th className="px-6 py-2.5 text-xs font-semibold text-stone-500 uppercase tracking-wider text-right">Proveedor</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100">
                          {sortedTeachers.map(teacher => {
                            const parts = teacher.split(' (Justificación:');
                            const nameOnly = parts[0];
                            const formattedName = formatTeacherName(nameOnly);
                            const justification = parts.length > 1 ? ` (Justificación:${parts[1]}` : '';
                            return (
                              <React.Fragment key={teacher}>
                                <tr className="bg-teal-50 border-y border-teal-100">
                                  <td colSpan={3} className="px-6 py-1.5 text-xs font-bold text-teal-900 uppercase tracking-wider">
                                    <span style={{ fontSize: '75%' }}>{formattedName}</span>
                                    {justification && <span className="text-stone-500 italic font-normal ml-2">{justification}</span>}
                                  </td>
                                </tr>
                                {groupedByTeacher[teacher].map((item, idx) => (
                                  <tr key={`${teacher}-${item.ingredientId}-${idx}`} className="hover:bg-stone-50/30 transition-colors">
                                    <td className="px-6 py-3 pl-8">
                                      <div className="text-sm font-semibold text-stone-900 flex items-center gap-1.5">
                                        <span>{item.name}</span>
                                        {item.isCustom && (
                                          <span className="text-[9px] font-bold bg-amber-100 text-amber-800 border border-amber-200 px-1.5 py-0.2 rounded">
                                            Fuera de catálogo
                                          </span>
                                        )}
                                      </div>
                                      {item.notes && (
                                        <div className="mt-1 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-0.5 flex items-start gap-1 font-medium">
                                          <MessageSquare size={12} className="text-amber-600 shrink-0 mt-0.5" />
                                          <span><strong>Anotación para compras:</strong> {item.notes}</span>
                                        </div>
                                      )}
                                    </td>
                                    <td className="px-6 py-3 text-right">
                                      <div className="text-sm font-bold text-stone-900">
                                        {item.quantity.toFixed(3)} <span className="text-stone-500 font-normal">{item.unit}</span>
                                      </div>
                                    </td>
                                    <td className="px-6 py-3 text-right">
                                      <div className="text-xs text-stone-500 italic">
                                        {item.provider || 'Sin proveedor'}
                                      </div>
                                    </td>
                                  </tr>
                                ))}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    ) : (
                      /* ================= GROUPED BY INGREDIENT VIEW ================= */
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="bg-stone-50 border-b border-stone-200">
                            <th className="px-6 py-2.5 text-xs font-semibold text-stone-500 uppercase tracking-wider">Ingrediente</th>
                            <th className="px-6 py-2.5 text-xs font-semibold text-stone-500 uppercase tracking-wider text-right">Cantidad</th>
                            <th className="px-6 py-2.5 text-xs font-semibold text-stone-500 uppercase tracking-wider text-right">Coste Est.</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100">
                          {aggregatedList.map((item) => (
                            <tr key={item.ingredientId} className="hover:bg-stone-50/30 transition-colors bg-white">
                              <td className="px-6 py-3 pl-8">
                                <div className="text-sm font-semibold text-stone-900 flex items-center gap-1.5">
                                  <span>{item.name}</span>
                                  {item.isCustom && (
                                    <span className="text-[9px] font-bold bg-amber-100 text-amber-800 border border-amber-200 px-1.5 py-0.2 rounded">
                                      Fuera de catálogo
                                    </span>
                                  )}
                                </div>
                                {item.teacherNotes && Object.keys(item.teacherNotes).length > 0 && (
                                  <div className="mt-1 space-y-1">
                                    {Object.entries(item.teacherNotes).map(([teacher, note]) => (
                                      <div key={teacher} className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded px-2 py-0.5 flex items-start gap-1 font-medium">
                                        <MessageSquare size={12} className="text-amber-600 shrink-0 mt-0.5" />
                                        <span><strong>{formatTeacherName(teacher)}:</strong> {note}</span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td className="px-6 py-3 text-right">
                                <div className="text-sm font-bold text-stone-900">
                                  {item.totalQuantity.toFixed(3)} <span className="text-stone-500 font-normal">{item.unit}</span>
                                </div>
                              </td>
                              <td className="px-6 py-3 text-right">
                                <div className="text-sm text-stone-600 font-medium">
                                  {item.totalCost.toFixed(2)} €
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </>
                ) : (
                  <div className="p-16 text-center text-stone-500">
                    <Calculator size={48} className=" text-stone-300 mb-4" />
                    <p className="text-sm font-medium">Selecciona pedidos de la lista para ver la consolidación detallada.</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
        </div>
      )}

      {/* ==================== PRINT LAYOUT (PDF & PRINT) ==================== */}
      {isPrinting && (
        <div style={{ position: 'absolute', left: 0, top: 0, opacity: 0, pointerEvents: 'none', zIndex: -1000, width: '190mm', maxWidth: '100%' }}>
          <div ref={printRef} className="print-orders-container bg-white text-stone-900 font-sans w-full px-1 py-1 flex flex-col justify-between relative">
            <style>{`
              .print-orders-container {
                opacity: 1 !important;
                background-color: #ffffff !important;
                color: #1c1917 !important;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif !important;
                font-size: 10px !important;
                line-height: 1.35 !important;
                box-sizing: border-box !important;
                width: 100% !important;
                max-width: 100% !important;
                margin: 0 !important;
                padding: 0 !important;
              }
              .print-orders-container * {
                -webkit-print-color-adjust: exact !important;
                print-color-adjust: exact !important;
                box-sizing: border-box !important;
              }
              .print-orders-container table {
                width: 100% !important;
                max-width: 100% !important;
                table-layout: fixed !important;
                border-collapse: collapse !important;
              }
              .print-orders-container th,
              .print-orders-container td {
                word-wrap: break-word !important;
                overflow-wrap: break-word !important;
              }
              .print-logo {
                max-height: 44px !important;
                max-width: 160px !important;
                height: 44px !important;
                width: auto !important;
                object-fit: contain !important;
                display: block !important;
              }
              .print-avoid-break {
                page-break-inside: avoid !important;
                break-inside: avoid !important;
              }
              tr {
                page-break-inside: avoid !important;
                break-inside: avoid !important;
              }
              thead {
                display: table-header-group !important;
              }
              tfoot {
                display: table-footer-group !important;
              }
            `}</style>

            <div className="z-10 w-full flex-1 flex flex-col">
              {/* Header Principal: Logo + Departamento + Cuadro de Coste */}
              <div className="flex justify-between items-center pb-2 print-avoid-break">
                <div className="flex items-center gap-3">
                  <img
                    src={settings?.logoUrl || '/logo.png'}
                    alt="Logo"
                    className="print-logo"
                    crossOrigin="anonymous"
                  />
                  <div className="h-9 w-px bg-stone-300"></div>
                  <div>
                    <span className="text-[9px] font-bold uppercase tracking-widest text-stone-400 block leading-tight">
                      DEPARTAMENTO DE HOSTELERÍA Y COCINA
                    </span>
                    <span className="text-xs font-semibold text-stone-700 block mt-0.5">
                      Control de Compras y Suministros
                    </span>
                  </div>
                </div>

                <div className="text-right bg-stone-50/80 border border-stone-200/90 px-3.5 py-1.5 rounded-lg shadow-2xs shrink-0">
                  <div className="text-[8px] text-stone-500 uppercase font-bold tracking-widest">
                    COSTE TOTAL ESTIMADO
                  </div>
                  <div className="text-xl font-bold text-stone-900 tracking-tight leading-none mt-1">
                    {totalOrderCost.toFixed(2)} €
                  </div>
                </div>
              </div>

              {/* Fila de Título y Metadatos */}
              <div className="flex justify-between items-end mt-3 mb-2.5 text-xs print-avoid-break gap-4">
                <div className="min-w-0 flex-1">
                  <h1 className="text-sm font-bold uppercase tracking-wide text-stone-900 truncate">
                    {activeTab === 'create' ? 'LISTA DE PEDIDO PERSONAL' : 'LISTA DE PEDIDOS CONSOLIDADOS'}
                  </h1>
                  <p className="text-[9.5px] text-stone-500 mt-0.5 leading-snug">
                    {activeTab === 'create'
                      ? `Solicitante: ${appUser?.name || 'Usuario'} · Grupo: ${appUser?.group || '-'} · Curso: ${appUser?.course || '-'}`
                      : `Consolidación de ${selectedOrderIds.length} ${selectedOrderIds.length === 1 ? 'pedido' : 'pedidos'} · Vista: ${
                          groupBy === 'provider' ? 'Por Proveedor' : groupBy === 'teacher' ? 'Por Profesor' : 'Listado General'
                        }`}
                  </p>
                </div>
                <div className="text-right text-[9.5px] text-stone-600 leading-snug shrink-0 whitespace-nowrap">
                  <p><span className="font-semibold text-stone-700">Fecha de emisión:</span> {new Date().toLocaleDateString('es-ES', { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' })}</p>
                  <p><span className="font-semibold text-stone-700">Total referencias:</span> {aggregatedList.length} ingredientes</p>
                </div>
              </div>

              {/* Contenido Principal de las Listas */}
              <div>
                {groupBy === 'provider' ? (
                  <div className="border border-stone-300 rounded-lg overflow-hidden mb-5 w-full">
                    <table className="w-full text-left border-collapse table-fixed">
                      <colgroup>
                        <col style={{ width: '4%' }} />
                        <col style={{ width: '28%' }} />
                        <col style={{ width: '16%' }} />
                        <col style={{ width: '11%' }} />
                        <col style={{ width: '13%' }} />
                        <col style={{ width: '28%' }} />
                      </colgroup>
                      <thead>
                        <tr className="bg-stone-900 text-white uppercase tracking-wider text-[8.5px]">
                          <th className="py-2 px-1 text-center">✓</th>
                          <th className="py-2 px-2 font-bold text-left">INGREDIENTE</th>
                          <th className="py-2 px-2 font-bold text-right">CANTIDAD</th>
                          <th className="py-2 px-2 font-bold text-right">P. UNIT.</th>
                          <th className="py-2 px-2 font-bold text-right">COSTE EST.</th>
                          <th className="py-2 px-2 font-bold text-left">SOLICITADO POR / REPARTO</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-200">
                        {sortedProviders.map((provider) => {
                          const providerItems = groupedIngredients[provider];
                          const providerTotal = providerItems.reduce((sum, item) => sum + item.totalCost, 0);

                          return (
                            <React.Fragment key={provider}>
                              {/* Provider Category Header Row */}
                              <tr className="bg-[#e4e2e0] text-stone-900 border-t border-b border-stone-300 print-avoid-break">
                                <td colSpan={6} className="py-1.5 px-2">
                                  <div className="flex justify-between items-center text-xs font-bold gap-2">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <span className="w-2 h-2 rounded-full bg-stone-900 inline-block shrink-0"></span>
                                      <span className="uppercase tracking-wider truncate">PROVEEDOR: {provider}</span>
                                      <span className="text-[9.5px] text-stone-500 font-normal shrink-0">
                                        ({providerItems.length} {providerItems.length === 1 ? 'producto' : 'productos'})
                                      </span>
                                    </div>
                                    <span className="text-[10.5px] font-bold text-stone-900 shrink-0 whitespace-nowrap">
                                      Subtotal: {providerTotal.toFixed(2)} €
                                    </span>
                                  </div>
                                </td>
                              </tr>

                              {/* Product rows for this provider */}
                              {providerItems.map((item, idx) => {
                                const teacherBreakdown = Object.entries(item.byTeacher || {})
                                  .map(([t, q]) => `${formatTeacherName(t)}: ${q % 1 === 0 ? q : q.toFixed(2)} ${item.unit}`)
                                  .join(', ');

                                return (
                                  <tr
                                    key={item.ingredientId || idx}
                                    className="bg-white border-b border-stone-200 print-avoid-break text-[9.5px]"
                                  >
                                    <td className="py-1.5 px-1 text-center align-middle">
                                      <span className="inline-block w-3.5 h-3.5 border border-stone-300 rounded-[3px] bg-white"></span>
                                    </td>
                                    <td className="py-1.5 px-2 font-medium text-stone-900 align-middle break-words leading-tight">
                                      <div>{item.name} {item.isCustom ? <span className="text-amber-700 text-[8.5px] font-semibold">(Fuera cat.)</span> : ''}</div>
                                    </td>
                                    <td className="py-1.5 px-2 text-right font-bold text-stone-900 whitespace-nowrap align-middle font-mono">
                                      {item.totalQuantity.toFixed(3)} {item.unit}
                                    </td>
                                    <td className="py-1.5 px-2 text-right text-stone-600 whitespace-nowrap align-middle text-[9px]">
                                      {item.costPerUnit > 0 ? `${item.costPerUnit.toFixed(2)} €` : '-'}
                                    </td>
                                    <td className="py-1.5 px-2 text-right font-bold text-stone-900 whitespace-nowrap align-middle">
                                      {item.totalCost.toFixed(2)} €
                                    </td>
                                    <td className="py-1.5 px-2 text-stone-600 text-[8.5px] leading-tight align-middle break-words">
                                      <div className="break-words">{teacherBreakdown || '-'}</div>
                                      {item.teacherNotes && Object.keys(item.teacherNotes).length > 0 && (
                                        <div className="text-[8px] text-amber-800 font-medium mt-0.5 break-words">
                                          {Object.entries(item.teacherNotes).map(([t, n]) => `[${formatTeacherName(t)}: ${n}]`).join(' · ')}
                                        </div>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="bg-stone-50 border-t-2 border-stone-300 font-bold text-stone-900">
                          <td colSpan={4} className="py-2 px-2 text-right uppercase tracking-wider text-[9px] text-stone-800">
                            TOTAL ESTIMADO PROVEEDORES:
                          </td>
                          <td className="py-2 px-2 text-right text-[11px] font-bold text-stone-950 whitespace-nowrap">
                            {totalOrderCost.toFixed(2)} €
                          </td>
                          <td></td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                ) : groupBy === 'teacher' ? (
                  <div className="border border-stone-300 rounded-lg overflow-hidden mb-5 w-full">
                    <table className="w-full text-left border-collapse table-fixed">
                      <colgroup>
                        <col style={{ width: '4%' }} />
                        <col style={{ width: '38%' }} />
                        <col style={{ width: '18%' }} />
                        <col style={{ width: '22%' }} />
                        <col style={{ width: '18%' }} />
                      </colgroup>
                      <thead>
                        <tr className="bg-stone-900 text-white uppercase tracking-wider text-[8.5px]">
                          <th className="py-2 px-1 text-center">✓</th>
                          <th className="py-2 px-2 font-bold text-left">INGREDIENTE</th>
                          <th className="py-2 px-2 font-bold text-right">CANTIDAD</th>
                          <th className="py-2 px-2 font-bold text-left">PROVEEDOR</th>
                          <th className="py-2 px-2 font-bold text-right">COSTE EST.</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-200">
                        {sortedTeachers.map((teacher) => {
                          const teacherItems = groupedByTeacher[teacher];
                          const teacherTotal = teacherItems.reduce((sum, item) => sum + item.totalCost, 0);
                          const parts = teacher.split(' (Justificación:');
                          const nameOnly = parts[0];
                          const formattedName = formatTeacherName(nameOnly);
                          const justification = parts.length > 1 ? ` (Justificación:${parts[1]}` : '';

                          return (
                            <React.Fragment key={teacher}>
                              {/* Teacher Category Header Row */}
                              <tr className="bg-[#e4e2e0] text-stone-900 border-t border-b border-stone-300 print-avoid-break">
                                <td colSpan={5} className="py-1.5 px-2">
                                  <div className="flex justify-between items-center text-xs font-bold gap-2">
                                    <div className="flex items-center gap-1.5 min-w-0">
                                      <span className="w-2 h-2 rounded-full bg-stone-900 inline-block shrink-0"></span>
                                      <span className="uppercase tracking-wider truncate">DOCENTE: {formattedName}</span>
                                      {justification && (
                                        <span className="text-[9.5px] text-stone-600 font-normal italic truncate">
                                          {justification}
                                        </span>
                                      )}
                                      <span className="text-[9.5px] text-stone-500 font-normal shrink-0">
                                        ({teacherItems.length} {teacherItems.length === 1 ? 'producto' : 'productos'})
                                      </span>
                                    </div>
                                    <span className="text-[10.5px] font-bold text-stone-900 shrink-0 whitespace-nowrap">
                                      Subtotal: {teacherTotal.toFixed(2)} €
                                    </span>
                                  </div>
                                </td>
                              </tr>

                              {/* Product rows for this teacher */}
                              {teacherItems.map((item, idx) => (
                                <tr
                                  key={`${teacher}-${item.ingredientId}-${idx}`}
                                  className="bg-white border-b border-stone-200 print-avoid-break text-[9.5px]"
                                >
                                  <td className="py-1.5 px-1 text-center align-middle">
                                    <span className="inline-block w-3.5 h-3.5 border border-stone-300 rounded-[3px] bg-white"></span>
                                  </td>
                                  <td className="py-1.5 px-2 font-medium text-stone-900 align-middle break-words leading-tight">
                                    <div>{item.name} {item.isCustom ? <span className="text-amber-700 text-[8.5px] font-semibold">(Fuera cat.)</span> : ''}</div>
                                    {item.notes && (
                                      <div className="text-[8px] text-amber-800 font-medium italic mt-0.5 break-words">
                                        [Nota: {item.notes}]
                                      </div>
                                    )}
                                  </td>
                                  <td className="py-1.5 px-2 text-right font-bold text-stone-900 whitespace-nowrap align-middle font-mono">
                                    {item.quantity.toFixed(3)} {item.unit}
                                  </td>
                                  <td className="py-1.5 px-2 text-stone-600 text-[9px] italic align-middle break-words">
                                    {item.provider || 'Sin proveedor'}
                                  </td>
                                  <td className="py-1.5 px-2 text-right font-bold text-stone-900 whitespace-nowrap align-middle">
                                    {item.totalCost.toFixed(2)} €
                                  </td>
                                </tr>
                              ))}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                      <tfoot>
                        <tr className="bg-stone-50 border-t-2 border-stone-300 font-bold text-stone-900">
                          <td colSpan={4} className="py-2 px-2 text-right uppercase tracking-wider text-[9px] text-stone-800">
                            TOTAL GENERAL ESTIMADO:
                          </td>
                          <td className="py-2 px-2 text-right text-[11px] font-bold text-stone-950 whitespace-nowrap">
                            {totalOrderCost.toFixed(2)} €
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                ) : (
                  <div className="border border-stone-300 rounded-lg overflow-hidden mb-5 w-full">
                    <table className="w-full text-left border-collapse table-fixed">
                      <colgroup>
                        <col style={{ width: '4%' }} />
                        <col style={{ width: '32%' }} />
                        <col style={{ width: '16%' }} />
                        <col style={{ width: '12%' }} />
                        <col style={{ width: '14%' }} />
                        <col style={{ width: '22%' }} />
                      </colgroup>
                      <thead>
                        <tr className="bg-stone-900 text-white uppercase tracking-wider text-[8.5px]">
                          <th className="py-2 px-1 text-center">✓</th>
                          <th className="py-2 px-2 font-bold text-left">INGREDIENTE</th>
                          <th className="py-2 px-2 font-bold text-right">CANTIDAD</th>
                          <th className="py-2 px-2 font-bold text-right">P. UNIT.</th>
                          <th className="py-2 px-2 font-bold text-right">COSTE EST.</th>
                          <th className="py-2 px-2 font-bold text-left">PROVEEDOR</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-stone-200">
                        {aggregatedList.map((item, idx) => (
                          <tr
                            key={item.ingredientId || idx}
                            className="bg-white border-b border-stone-200 print-avoid-break text-[9.5px]"
                          >
                            <td className="py-1.5 px-1 text-center align-middle">
                              <span className="inline-block w-3.5 h-3.5 border border-stone-300 rounded-[3px] bg-white"></span>
                            </td>
                            <td className="py-1.5 px-2 font-medium text-stone-900 align-middle break-words leading-tight">
                              <div>{item.name} {item.isCustom ? <span className="text-amber-700 text-[8.5px] font-semibold">(Fuera cat.)</span> : ''}</div>
                              {item.teacherNotes && Object.keys(item.teacherNotes).length > 0 && (
                                <div className="text-[8px] text-amber-800 font-medium mt-0.5 break-words">
                                  {Object.entries(item.teacherNotes).map(([t, n]) => `[${formatTeacherName(t)}: ${n}]`).join(' · ')}
                                </div>
                              )}
                            </td>
                            <td className="py-1.5 px-2 text-right font-bold text-stone-900 whitespace-nowrap align-middle font-mono">
                              {item.totalQuantity.toFixed(3)} {item.unit}
                            </td>
                            <td className="py-1.5 px-2 text-right text-stone-600 whitespace-nowrap align-middle text-[9px]">
                              {item.costPerUnit > 0 ? `${item.costPerUnit.toFixed(2)} €` : '-'}
                            </td>
                            <td className="py-1.5 px-2 text-right font-bold text-stone-900 whitespace-nowrap align-middle">
                              {item.totalCost.toFixed(2)} €
                            </td>
                            <td className="py-1.5 px-2 text-stone-600 text-[9px] italic align-middle break-words">
                              {item.provider || 'Sin proveedor'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      <tfoot>
                        <tr className="bg-stone-50 border-t-2 border-stone-300 font-bold text-stone-900">
                          <td colSpan={4} className="py-2 px-2 text-right uppercase tracking-wider text-[9px] text-stone-800">
                            TOTAL GENERAL ESTIMADO:
                          </td>
                          <td className="py-2 px-2 text-right text-[11px] font-bold text-stone-950 whitespace-nowrap">
                            {totalOrderCost.toFixed(2)} €
                          </td>
                          <td></td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            </div>

            {/* Resumen Total y Cuadros de Firma */}
            <div className="mt-auto print-avoid-break w-full">
              {/* Barra negra horizontal */}
              <div className="w-full h-[2px] bg-stone-900 mb-3"></div>

              {/* Caja de Total General */}
              <div className="bg-stone-50/70 border border-stone-200/90 rounded-lg p-2.5 flex justify-between items-center mb-4">
                <span className="text-xs uppercase font-bold tracking-wider text-stone-800">
                  TOTAL GENERAL ESTIMADO DEL PEDIDO
                </span>
                <span className="text-xl font-bold text-stone-950">
                  {totalOrderCost.toFixed(2)} €
                </span>
              </div>

              {/* Firmas */}
              <div className="grid grid-cols-2 gap-6 pt-1 text-[9.5px] text-stone-600 mb-4">
                <div className="text-center">
                  <p className="font-bold text-stone-700 uppercase tracking-wider text-[8.5px]">CONFORME RESPONSABLE DE COMPRAS / COCINA</p>
                  <p className="text-[8px] text-stone-400 italic mt-0.5">Firma y aprobación</p>
                </div>
                <div className="text-center">
                  <p className="font-bold text-stone-700 uppercase tracking-wider text-[8.5px]">RECEPCIÓN DE MERCANCÍAS / ALMACÉN</p>
                  <p className="text-[8px] text-stone-400 italic mt-0.5">Fecha y firma de recepción</p>
                </div>
              </div>

              {/* Pie de página institucional */}
              <div className="text-center text-[8px] text-stone-400 uppercase tracking-widest font-sans pb-1">
                DOCUMENTO CONSOLIDADO GENERADO AUTOMÁTICAMENTE · CIFP HOSTELERÍA
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: PEDIR PRODUCTO FUERA DE CATÁLOGO ==================== */}
      {showCustomModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-lg w-full p-5 sm:p-6 shadow-2xl border border-stone-200 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-stone-100 pb-3 mb-4">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-teal-50 border border-teal-200 text-teal-700 flex items-center justify-center">
                  <PackagePlus size={20} />
                </div>
                <div>
                  <h3 className="text-base font-bold text-stone-900">Pedir producto fuera de catálogo</h3>
                  <p className="text-xs text-stone-500">Solo se incluirá en tu pedido, sin alterar la base de datos general</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCustomModal(false)}
                className="text-stone-400 hover:text-stone-600 p-1 rounded-lg"
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleAddCustomProduct} className="space-y-3.5">
              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Nombre del producto <span className="text-red-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="Ej. Brotes de shiso fresco, Trufa negra de verano, Harina de algarroba..."
                  value={customName}
                  onChange={e => setCustomName(e.target.value)}
                  className="w-full px-3 py-2 bg-stone-50 border border-stone-200 rounded-lg text-sm text-stone-900 focus:outline-none focus:ring-2 focus:ring-teal-500 font-medium placeholder:text-stone-400"
                  autoFocus
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Cantidad <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="number"
                    required
                    min="0.001"
                    step="any"
                    value={customQuantity}
                    onChange={e => setCustomQuantity(parseFloat(e.target.value) || 0)}
                    className="w-full px-3 py-2 bg-stone-50 border border-stone-200 rounded-lg text-sm text-stone-900 focus:outline-none focus:ring-2 focus:ring-teal-500 font-bold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                    Unidad de medida <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={customUnit}
                    onChange={e => setCustomUnit(e.target.value)}
                    className="w-full px-3 py-2 bg-stone-50 border border-stone-200 rounded-lg text-sm text-stone-900 focus:outline-none focus:ring-2 focus:ring-teal-500 font-medium"
                  >
                    <option value="kg">kg (Kilogramos)</option>
                    <option value="g">g (Gramos)</option>
                    <option value="l">l (Litros)</option>
                    <option value="ml">ml (Mililitros)</option>
                    <option value="ud">ud (Unidades)</option>
                    <option value="manojo">manojo</option>
                    <option value="bote">bote / tarro</option>
                    <option value="lata">lata</option>
                    <option value="bandeja">bandeja</option>
                    <option value="caja">caja</option>
                    <option value="paquete">paquete</option>
                    <option value="botella">botella</option>
                    <option value="pieza">pieza</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-stone-700 uppercase tracking-wider mb-1">
                  Anotación para el jefe de compras <span className="text-stone-400 font-normal lowercase">(opcional)</span>
                </label>
                <textarea
                  rows={2}
                  placeholder="Especificaciones de compra: tamaño, maduración, marca, conservación, uso previsto..."
                  value={customNotes}
                  onChange={e => setCustomNotes(e.target.value)}
                  className="w-full px-3 py-2 bg-stone-50 border border-stone-200 rounded-lg text-xs text-stone-800 focus:outline-none focus:ring-2 focus:ring-teal-500 resize-none placeholder:text-stone-400"
                />
              </div>

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCustomModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-700 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-teal-600 hover:bg-teal-700 text-white transition-colors shadow-sm flex items-center gap-1.5"
                >
                  <Plus size={14} />
                  Añadir al Pedido
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================== MODAL: DETALLES Y ANOTACIONES DEL PEDIDO (JEFE DE COMPRAS) ==================== */}
      {viewingOrderDetail && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-2xl w-full p-5 sm:p-6 shadow-2xl border border-stone-200 max-h-[90vh] overflow-y-auto flex flex-col">
            <div className="flex items-start justify-between border-b border-stone-100 pb-3 mb-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base sm:text-lg font-bold text-stone-900">{viewingOrderDetail.title}</h3>
                  <span className={`text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded ${
                    viewingOrderDetail.status === 'completed'
                      ? 'bg-green-100 text-green-800'
                      : viewingOrderDetail.status === 'pending'
                        ? 'bg-amber-100 text-amber-800'
                        : 'bg-stone-200 text-stone-600'
                  }`}>
                    {viewingOrderDetail.status === 'completed' ? 'Completado' : viewingOrderDetail.status === 'pending' ? 'Pendiente' : 'Borrador'}
                  </span>
                  {viewingOrderDetail.isEvent && (
                    <span className="text-[10px] font-bold text-purple-900 bg-purple-100 border border-purple-300 px-2 py-0.5 rounded-full flex items-center gap-1">
                      <Sparkles size={11} className="text-purple-700" /> Evento: {viewingOrderDetail.eventName || 'Especial'}
                    </span>
                  )}
                </div>
                <p className="text-xs text-stone-500 mt-1">
                  Docente: <strong className="text-stone-800">{viewingOrderDetail.userName}</strong> · Creado: {new Date(viewingOrderDetail.createdAt).toLocaleString('es-ES')}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewingOrderDetail(null)}
                className="text-stone-400 hover:text-stone-600 p-1.5 rounded-lg"
              >
                <X size={18} />
              </button>
            </div>

            {/* Listado de artículos y notas en formato de tabla */}
            <div className="flex-1 overflow-y-auto mb-4">
              <div className="text-xs font-bold text-stone-500 uppercase tracking-wider mb-2">
                Productos solicitados ({viewingOrderDetail.items.length})
              </div>

              <div className="border border-stone-200 rounded-xl overflow-hidden shadow-2xs bg-white">
                <div className="overflow-x-auto max-h-[460px]">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="sticky top-0 bg-stone-50/95 backdrop-blur-xs border-b border-stone-200 text-stone-600 font-semibold text-[10px] uppercase tracking-wider z-10">
                      <tr>
                        <th className="py-2.5 px-3 w-8 text-center text-stone-400 font-mono">#</th>
                        <th className="py-2.5 px-3 min-w-[180px]">Artículo / Producto</th>
                        <th className="py-2.5 px-3 text-center w-32">Tipo</th>
                        <th className="py-2.5 px-3 text-right w-28">Cantidad Solicitada</th>
                        <th className="py-2.5 px-3 min-w-[180px]">Anotaciones para Compras</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {viewingOrderDetail.items.map((item, idx) => {
                        const isRecipe = item.type === 'recipe';
                        const isMenu = item.type === 'menu';
                        const isIngredient = item.type === 'ingredient';
                        const isCustom = item.type === 'custom';

                        const data = isRecipe 
                          ? recipes.find(r => r.id === item.id) 
                          : isMenu 
                            ? menus.find(m => m.id === item.id)
                            : isIngredient
                              ? ingredients.find(i => i.id === item.id)
                              : null;

                        const name = isCustom 
                          ? item.customName || 'Producto no catalogado' 
                          : isIngredient 
                            ? (data as Ingredient)?.nameES || 'Ingrediente'
                            : isRecipe
                              ? (data as Recipe)?.nameES || 'Receta'
                              : (data as any)?.nameES || 'Menú';

                        const detailedIngredients = isRecipe 
                          ? getDetailedRecipeIngredients(
                              item.id, 
                              Number(item.quantity) || 0, 
                              recipes, 
                              ingredients, 
                              item.excludedIngredientIds || [], 
                              item.ingredientNotes || {},
                              item.basePortions
                            ) 
                          : [];
                        const recipeTypeLabel = isRecipe && data ? ((data as Recipe).type === 'elaborado' ? 'Elaborado' : (data as Recipe).type === 'plato' ? 'Plato' : 'Receta') : '';

                        const unit = isCustom
                          ? item.customUnit || 'ud'
                          : isIngredient
                            ? (data as Ingredient)?.unit || 'ud'
                            : isRecipe
                              ? 'raciones'
                              : 'comensales';

                        return (
                          <React.Fragment key={idx}>
                            <tr className="hover:bg-stone-50/70 transition-colors">
                              <td className="py-2.5 px-3 text-center font-medium font-mono text-stone-400 text-[11px]">
                                {idx + 1}
                              </td>
                              <td className="py-2.5 px-3">
                                <span className="font-bold text-stone-900 text-sm block">{name}</span>
                                {item.customProvider && (
                                  <span className="text-[11px] text-stone-500 block mt-0.5">
                                    Proveedor sugerido: <strong className="text-stone-700 font-medium">{item.customProvider}</strong>
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-center whitespace-nowrap">
                                {isCustom ? (
                                  <span className="text-[10px] font-bold text-amber-800 bg-amber-100 border border-amber-200 px-2 py-0.5 rounded-full inline-block">
                                    Fuera de catálogo
                                  </span>
                                ) : isIngredient ? (
                                  <span className="text-[10px] font-medium text-stone-600 bg-stone-100 border border-stone-200 px-2 py-0.5 rounded-full inline-block">
                                    Ingrediente directo
                                  </span>
                                ) : (
                                  <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full inline-block ${
                                    isRecipe 
                                      ? (data as Recipe)?.type === 'elaborado'
                                        ? 'text-orange-800 bg-orange-50 border border-orange-200'
                                        : 'text-teal-800 bg-teal-50 border border-teal-200'
                                      : 'text-stone-700 bg-stone-100 border border-stone-200'
                                  }`}>
                                    {isRecipe 
                                      ? ((data as Recipe)?.type === 'elaborado' ? 'Elaborado' : (data as Recipe)?.type === 'plato' ? 'Plato' : 'Receta') 
                                      : 'Menú'}
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                <span className="font-mono font-bold text-stone-900 text-sm">
                                  {item.quantity} {unit}
                                </span>
                              </td>
                              <td className="py-2.5 px-3">
                                {item.notes && item.notes.trim() !== '' ? (
                                  <div className="bg-amber-50 border border-amber-200 rounded-lg p-1.5 text-xs text-amber-900 flex items-start gap-1.5">
                                    <MessageSquare size={13} className="text-amber-700 shrink-0 mt-0.5" />
                                    <span className="leading-snug">{item.notes}</span>
                                  </div>
                                ) : (
                                  <span className="text-stone-400 text-xs italic">Sin anotaciones</span>
                                )}
                              </td>
                            </tr>
                            {isRecipe && (
                              <tr className="bg-stone-50/40 border-b border-stone-100">
                                <td></td>
                                <td colSpan={4} className="pt-0.5 pb-3 px-3">
                                  <DetailedIngredientsBreakdown
                                    detailedIngredients={detailedIngredients}
                                    recipeTypeLabel={recipeTypeLabel}
                                    quantity={item.quantity}
                                    unitLabel={unit}
                                    basePortions={item.basePortions || (data as Recipe)?.portions || ((data as Recipe)?.yieldQuantity || 1)}
                                    isCollapsed={Boolean(collapsedIngredients[`detail-${item.id}`])}
                                    onToggleCollapse={() => setCollapsedIngredients(prev => ({ ...prev, [`detail-${item.id}`]: !prev[`detail-${item.id}`] }))}
                                  />
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-3 border-t border-stone-100">
              <button
                type="button"
                onClick={() => setViewingOrderDetail(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-700 transition-colors"
              >
                Cerrar
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: PREVISUALIZAR PEDIDO (DOCENTE / USUARIO) ==================== */}
      {showOrderPreviewModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-4xl w-full p-5 sm:p-6 shadow-2xl border border-stone-200 max-h-[92vh] overflow-y-auto flex flex-col">
            {/* Modal Header */}
            <div className="flex items-start justify-between border-b border-stone-100 pb-3 mb-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-base sm:text-lg font-bold text-stone-900 flex items-center gap-2">
                    <Eye size={20} className="text-teal-600" />
                    Previsualización del Pedido
                  </h3>
                  <span className="text-[10px] font-bold bg-teal-50 text-teal-700 border border-teal-200 px-2 py-0.5 rounded-full uppercase tracking-wider">
                    {editingOrderId ? 'Borrador Guardado' : 'Nuevo Pedido'}
                  </span>
                  {isEvent && (
                    <span className="text-[10px] font-bold bg-purple-100 text-purple-900 border border-purple-300 px-2 py-0.5 rounded-full uppercase tracking-wider flex items-center gap-1">
                      <Sparkles size={11} className="text-purple-700" /> Evento: {eventName || 'Especial'}
                    </span>
                  )}
                </div>
                <p className="text-xs text-stone-500 mt-1">
                  <strong>{autoOrderTitle}</strong> · Solicitante: {appUser?.name || 'Profesor'} · Fecha: {new Date().toLocaleDateString('es-ES', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOrderPreviewModal(false)}
                className="text-stone-400 hover:text-stone-600 p-1.5 rounded-lg"
              >
                <X size={18} />
              </button>
            </div>

            {orderItems.length === 0 ? (
              <div className="text-center py-12 px-4 border-2 border-dashed border-stone-200 rounded-xl bg-stone-50/60 my-4">
                <ShoppingCart size={36} className="mx-auto text-stone-300 mb-2" />
                <p className="text-sm font-semibold text-stone-700">Tu pedido está actualmente vacío</p>
                <p className="text-xs text-stone-500 mt-1 max-w-sm mx-auto">
                  Añade recetas, menús o ingredientes antes de previsualizar el pedido.
                </p>
              </div>
            ) : (
              <div className="space-y-4 overflow-y-auto flex-1 pr-1">
                {/* Resumen de artículos del pedido */}
                <div className="flex flex-wrap items-center justify-between gap-3 bg-stone-50 border border-stone-200 rounded-xl p-3.5">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-200 flex items-center justify-center text-teal-700">
                      <ShoppingCart size={20} />
                    </div>
                    <div>
                      <span className="text-[11px] font-bold uppercase tracking-wider text-stone-500 block">Artículos en el pedido</span>
                      <span className="text-base font-bold text-stone-900">
                        {orderItems.length} {orderItems.length === 1 ? 'artículo añadido' : 'artículos añadidos'}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {orderItems.some(i => i.type === 'custom') && (
                      <span className="text-xs font-semibold text-amber-800 bg-amber-100 border border-amber-200 px-2.5 py-1 rounded-lg flex items-center gap-1.5">
                        <PackagePlus size={13} />
                        Fuera de catálogo
                      </span>
                    )}
                    {orderItems.some(i => i.notes && i.notes.trim() !== '') && (
                      <span className="text-xs font-semibold text-amber-900 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-lg flex items-center gap-1.5">
                        <MessageSquare size={13} className="text-amber-700" />
                        Con anotaciones
                      </span>
                    )}
                  </div>
                </div>

                {/* Listado de artículos pedidos en formato de tabla */}
                <div>
                  <h4 className="text-xs font-bold text-stone-600 uppercase tracking-wider mb-2.5 flex items-center justify-between">
                    <span className="flex items-center gap-1.5">
                      <ShoppingCart size={14} className="text-teal-600" />
                      Artículos solicitados en este pedido ({orderItems.length})
                    </span>
                  </h4>
                  <div className="border border-stone-200 rounded-xl overflow-hidden shadow-xs bg-white">
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-stone-50/90 border-b border-stone-200 text-stone-600 font-semibold text-[11px] uppercase tracking-wider">
                            <th className="py-2.5 px-3 w-10 text-center text-stone-400">#</th>
                            <th className="py-2.5 px-3">Artículo / Producto</th>
                            <th className="py-2.5 px-3 w-36">Tipo</th>
                            <th className="py-2.5 px-3 text-right w-32">Cantidad</th>
                            <th className="py-2.5 px-3 min-w-[200px]">Anotaciones para compras</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100">
                          {orderItems.map((item, idx) => {
                            const isRecipe = item.type === 'recipe';
                            const isMenu = item.type === 'menu';
                            const isIngredient = item.type === 'ingredient';
                            const isCustom = item.type === 'custom';

                            const data = isRecipe 
                              ? recipes.find(r => r.id === item.id) 
                              : isMenu 
                                ? menus.find(m => m.id === item.id)
                                : isIngredient
                                  ? ingredients.find(i => i.id === item.id)
                                  : null;

                            const name = isCustom 
                              ? item.customName || 'Producto no catalogado' 
                              : isIngredient 
                                ? (data as Ingredient)?.nameES || 'Ingrediente'
                                : isRecipe
                                  ? (data as Recipe)?.nameES || 'Receta'
                                  : (data as any)?.nameES || 'Menú';

                            const unit = isCustom
                              ? item.customUnit || 'ud'
                              : isIngredient
                                ? (data as Ingredient)?.unit || 'ud'
                                : isRecipe
                                  ? 'raciones'
                                  : 'comensales';

                            const hasNotes = Boolean(item.notes && item.notes.trim() !== '');

                            const detailedIngredients = isRecipe 
                              ? getDetailedRecipeIngredients(
                                  item.id, 
                                  Number(item.quantity) || 0, 
                                  recipes, 
                                  ingredients, 
                                  item.excludedIngredientIds || [], 
                                  item.ingredientNotes || {},
                                  item.basePortions
                                ) 
                              : [];
                            const recipeTypeLabel = isRecipe && data ? ((data as Recipe).type === 'elaborado' ? 'Elaborado' : (data as Recipe).type === 'plato' ? 'Plato' : 'Receta') : '';

                            return (
                              <React.Fragment key={idx}>
                                <tr 
                                  className="hover:bg-stone-50/70 transition-colors"
                                >
                                  <td className="py-2.5 px-3 text-center font-medium text-stone-400">
                                    {idx + 1}
                                  </td>
                                  <td className="py-2.5 px-3">
                                    <div className="font-semibold text-stone-900 text-sm">
                                      {name}
                                    </div>
                                  </td>
                                  <td className="py-2.5 px-3 whitespace-nowrap">
                                    {isCustom ? (
                                      <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md">
                                        <PackagePlus size={12} className="text-amber-700" />
                                        Fuera de catálogo
                                      </span>
                                    ) : isIngredient ? (
                                      <span className="inline-flex items-center text-[11px] font-medium text-stone-600 bg-stone-100 border border-stone-200 px-2 py-0.5 rounded-md">
                                        Ingrediente directo
                                      </span>
                                    ) : (
                                      <span className={`inline-flex items-center text-[11px] font-semibold px-2 py-0.5 rounded-md ${
                                        isRecipe 
                                          ? (data as Recipe)?.type === 'elaborado'
                                            ? 'text-orange-800 bg-orange-50 border border-orange-200'
                                            : 'text-teal-800 bg-teal-50 border border-teal-200'
                                          : 'text-stone-700 bg-stone-100 border border-stone-200'
                                      }`}>
                                        {isRecipe 
                                          ? ((data as Recipe)?.type === 'elaborado' ? 'Elaborado' : (data as Recipe)?.type === 'plato' ? 'Plato' : 'Receta') 
                                          : 'Menú'}
                                      </span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3 text-right whitespace-nowrap">
                                    <span className="inline-flex items-baseline gap-1 bg-stone-50 border border-stone-200 px-2.5 py-1 rounded-lg">
                                      <span className="font-bold text-stone-900 text-sm">{item.quantity}</span>
                                      <span className="text-stone-500 font-normal text-xs">{unit}</span>
                                    </span>
                                  </td>
                                  <td className="py-2.5 px-3">
                                    {hasNotes ? (
                                      <div className="flex items-start gap-1.5 text-xs text-amber-900 bg-amber-50/80 border border-amber-200 rounded-lg px-2.5 py-1.5 font-medium max-w-md">
                                        <MessageSquare size={13} className="text-amber-700 shrink-0 mt-0.5" />
                                        <span>{item.notes}</span>
                                      </div>
                                    ) : (
                                      <span className="text-stone-300 italic text-[11px]">—</span>
                                    )}
                                  </td>
                                </tr>
                                {isRecipe && (
                                  <tr className="bg-stone-50/40 border-b border-stone-100">
                                    <td></td>
                                    <td colSpan={4} className="pt-0.5 pb-3 px-3">
                                      <DetailedIngredientsBreakdown
                                        detailedIngredients={detailedIngredients}
                                        recipeTypeLabel={recipeTypeLabel}
                                        quantity={item.quantity}
                                        unitLabel={unit}
                                        basePortions={item.basePortions || (data as Recipe)?.portions || ((data as Recipe)?.yieldQuantity || 1)}
                                        isCollapsed={Boolean(collapsedIngredients[`preview-${item.id}`])}
                                        onToggleCollapse={() => setCollapsedIngredients(prev => ({ ...prev, [`preview-${item.id}`]: !prev[`preview-${item.id}`] }))}
                                      />
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Modal Footer Actions */}
            <div className="flex items-center justify-between gap-2 pt-3 border-t border-stone-100 mt-4">
              <span className="text-xs text-stone-500 font-medium">
                {orderItems.length} {orderItems.length === 1 ? 'artículo en pedido' : 'artículos en pedido'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowOrderPreviewModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-700 transition-colors"
                >
                  Cerrar
                </button>
                {orderItems.length > 0 && (
                  <button
                    type="button"
                    onClick={exportPDF}
                    disabled={isPrinting}
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-teal-600 hover:bg-teal-700 text-white transition-colors shadow-sm flex items-center gap-1.5"
                  >
                    <Printer size={14} />
                    {isPrinting ? 'Generando PDF...' : 'Imprimir / PDF'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: SEGURIDAD PARA ELIMINAR PEDIDO ==================== */}
      {orderToDelete && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 sm:p-6 shadow-2xl border border-stone-200 flex flex-col">
            <div className="flex items-start gap-3.5 mb-3.5">
              <div className="w-10 h-10 rounded-xl bg-red-100 text-red-600 flex items-center justify-center shrink-0">
                <AlertTriangle size={22} />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-base font-bold text-stone-900">¿Eliminar este pedido?</h3>
                <p className="text-xs text-stone-500 mt-0.5">Confirmación de seguridad obligatoria</p>
              </div>
            </div>

            <div className="bg-stone-50 rounded-xl p-3 border border-stone-200 mb-4 text-xs text-stone-700 leading-relaxed">
              ¿Estás seguro de que deseas eliminar permanentemente el pedido <strong className="text-stone-900 font-bold">"{orderToDelete.title}"</strong>?
              <p className="mt-1.5 text-red-700 font-medium">
                Esta acción no se puede deshacer y se borrarán todos los artículos solicitados y sus anotaciones para compras.
              </p>
            </div>

            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setOrderToDelete(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-700 transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={async () => {
                  const id = orderToDelete.id;
                  setOrderToDelete(null);
                  await handleDeleteOrder(id);
                  if (editingOrderId === id) {
                    setEditingOrderId(null);
                    setOrderItems([]);
                    setOrderTitle('');
                    setEntryChoice(null);
                  }
                }}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-red-600 hover:bg-red-700 active:bg-red-800 text-white transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
              >
                <Trash2 size={14} />
                <span>Sí, eliminar pedido</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: SEGURIDAD PARA ELIMINAR PEDIDOS SELECCIONADOS ==================== */}
      {showBulkDeleteModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 sm:p-6 shadow-2xl border border-stone-200 flex flex-col">
            <div className="flex items-start gap-3.5 mb-3.5">
              <div className="w-10 h-10 rounded-xl bg-red-100 text-red-600 flex items-center justify-center shrink-0">
                <AlertTriangle size={22} />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-base font-bold text-stone-900">¿Eliminar pedidos seleccionados?</h3>
                <p className="text-xs text-stone-500 mt-0.5">Acción masiva de eliminación</p>
              </div>
            </div>

            <p className="text-xs sm:text-sm text-stone-600 mb-4 leading-relaxed">
              ¿Estás seguro de que deseas eliminar permanentemente los <strong className="text-stone-900">{selectedOrderIds.length} pedidos seleccionados</strong>? Esta acción no se puede deshacer.
            </p>

            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowBulkDeleteModal(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-700 transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={confirmDeleteSelected}
                disabled={isUpdatingStatus}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-red-600 hover:bg-red-700 active:bg-red-800 text-white transition-colors flex items-center gap-1.5 shadow-sm disabled:opacity-50 cursor-pointer"
              >
                <Trash2 size={14} />
                <span>Sí, eliminar {selectedOrderIds.length} pedidos</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MODAL: SEGURIDAD PARA ELIMINAR TODOS LOS PEDIDOS TRAMITADOS DE LA SEMANA ==================== */}
      {showConfirmDeleteWeekModal && (
        <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-4 backdrop-blur-xs">
          <div className="bg-white rounded-2xl max-w-md w-full p-5 sm:p-6 shadow-2xl border border-stone-200 flex flex-col">
            <div className="flex items-start gap-3.5 mb-3.5">
              <div className="w-10 h-10 rounded-xl bg-red-100 text-red-600 flex items-center justify-center shrink-0">
                <Trash2 size={22} />
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-base font-bold text-stone-900">¿Eliminar pedidos tramitados de esta semana?</h3>
                <p className="text-xs text-stone-500 mt-0.5">Limpieza de ciclo de compras</p>
              </div>
            </div>

            <p className="text-xs sm:text-sm text-stone-600 mb-4 leading-relaxed">
              ¿Estás seguro de que deseas eliminar los <strong className="text-stone-900">{submittedOrders.filter(o => !o.isFuturePlan).length} pedidos tramitados</strong> de los docentes?
              <br /><br />
              <span className="text-indigo-900 font-medium bg-indigo-50 border border-indigo-200 rounded-xl p-2.5 block text-xs">
                <strong>Archivo de seguridad:</strong> Los pedidos no se pierden; se guardarán automáticamente en el <strong>Historial Archivado</strong> para que siempre puedas consultarlos (diseño de impresión por profesor) o recuperarlos si fuera necesario.
              </span>
              <br />
              Al eliminarlos de la lista activa, los docentes podrán comenzar a enviar sus pedidos para la siguiente semana y activar los pedidos planificados.
            </p>

            <div className="flex justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowConfirmDeleteWeekModal(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-700 transition-colors cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleDeleteAllSubmittedCurrentOrders}
                disabled={isUpdatingStatus}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-red-600 hover:bg-red-700 active:bg-red-800 text-white transition-colors flex items-center gap-1.5 shadow-sm disabled:opacity-50 cursor-pointer"
              >
                <Trash2 size={14} />
                <span>{isUpdatingStatus ? 'Eliminando...' : `Sí, eliminar ${submittedOrders.filter(o => !o.isFuturePlan).length} pedidos`}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Historial de Pedidos Consolidados y Archivados (Compras) */}
      <ArchivedOrdersModal
        isOpen={showArchivedOrdersModal}
        onClose={() => setShowArchivedOrdersModal(false)}
        recipes={recipes}
        ingredients={ingredients}
        menus={menus}
        settings={settings}
        canManage={canConsolidate}
        futureCycles={futureCycles}
        activeOrders={orders}
        onPlanFutureOrder={handlePlanFutureOrderFromArchive}
      />

      {/* Modal de Historial de Pedidos del Profesorado Organizado por Días con Previsualización e Impresión */}
      <TeacherOrderHistoryModal
        isOpen={showTeacherOrderHistoryModal}
        onClose={() => setShowTeacherOrderHistoryModal(false)}
        currentUser={appUser}
        allUsers={users}
        recipes={recipes}
        ingredients={ingredients}
        menus={menus}
        settings={settings}
        activeOrders={orders}
        futureCycles={futureCycles}
        onPlanFutureOrder={handlePlanFutureOrderFromArchive}
      />
    </div>
  );
}
