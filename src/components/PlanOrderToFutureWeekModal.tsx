import React, { useState } from 'react';
import { Order, ArchivedOrder } from '../types';
import { WeeklyCycle, isOrderPlannedForCycle } from '../utils/orderCutoff';
import {
  CalendarDays,
  Calendar,
  Clock,
  Sparkles,
  ChefHat,
  X,
  Check,
  CheckCircle,
  AlertCircle,
  ArrowRight,
  FileText,
  User,
  PackagePlus,
  Layers
} from 'lucide-react';

interface PlanOrderToFutureWeekModalProps {
  isOpen: boolean;
  onClose: () => void;
  order: Order | ArchivedOrder | null;
  futureCycles: WeeklyCycle[];
  activeOrders: Order[];
  onConfirmPlan: (
    sourceOrder: Order | ArchivedOrder,
    targetCycle: WeeklyCycle,
    openInEditor: boolean
  ) => Promise<void>;
}

export default function PlanOrderToFutureWeekModal({
  isOpen,
  onClose,
  order,
  futureCycles,
  activeOrders,
  onConfirmPlan
}: PlanOrderToFutureWeekModalProps) {
  const [selectedCycleKey, setSelectedCycleKey] = useState<string>(
    futureCycles.length > 0 ? futureCycles[0].key : ''
  );
  const [openInEditor, setOpenInEditor] = useState<boolean>(true);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  if (!isOpen || !order) return null;

  const selectedCycle = futureCycles.find(c => c.key === selectedCycleKey) || futureCycles[0];

  const recipeCount = order.items.filter(i => i.type === 'recipe').length;
  const directCount = order.items.filter(i => i.type === 'ingredient').length;
  const customCount = order.items.filter(i => i.type === 'custom').length;
  const menuCount = order.items.filter(i => i.type === 'menu').length;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCycle || isSubmitting) return;

    setIsSubmitting(true);
    try {
      await onConfirmPlan(order, selectedCycle, openInEditor);
      onClose();
    } catch (err) {
      console.error('Error confirming plan order:', err);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-3 sm:p-4 backdrop-blur-xs animate-in fade-in duration-200">
      <div className="bg-white rounded-2xl max-w-xl w-full shadow-2xl border border-stone-200 max-h-[92vh] flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-stone-100 flex items-start justify-between bg-gradient-to-r from-stone-50 via-teal-50/20 to-white">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-100 text-teal-800 flex items-center justify-center shrink-0 shadow-2xs">
              <CalendarDays size={20} />
            </div>
            <div>
              <h3 className="text-base font-bold text-stone-900 leading-tight">
                Planificar para Semana Posterior
              </h3>
              <p className="text-xs text-stone-500 mt-0.5">
                Copia este pedido archivado a una de las próximas 4 semanas
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className="text-stone-400 hover:text-stone-600 p-1.5 rounded-lg transition-colors cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Modal Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Card Resumen del Pedido Origen */}
          <div className="bg-stone-50/80 border border-stone-200/90 rounded-xl p-3.5 text-xs text-stone-700">
            <span className="text-[10px] font-bold text-stone-400 uppercase tracking-wider block mb-1">
              Pedido de Origen
            </span>
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h4 className="font-bold text-stone-900 text-sm truncate flex items-center gap-1.5">
                  <FileText size={15} className="text-teal-600 shrink-0" />
                  <span className="truncate">{order.title}</span>
                </h4>
                <div className="flex items-center gap-2 mt-1 text-stone-600 flex-wrap">
                  <span className="inline-flex items-center gap-1 font-medium">
                    <User size={12} className="text-stone-400" />
                    {order.userName}
                  </span>
                  {order.createdAt && (
                    <span className="text-stone-400">
                      · Fecha orig: {new Date(order.createdAt).toLocaleDateString('es-ES')}
                    </span>
                  )}
                </div>
              </div>

              {order.isEvent && (
                <span className="text-[10px] font-bold text-purple-900 bg-purple-100 border border-purple-300 px-2 py-0.5 rounded-full uppercase tracking-wider flex items-center gap-1 shrink-0">
                  <Sparkles size={10} className="text-purple-700" /> {order.eventName || 'Evento'}
                </span>
              )}
            </div>

            {/* Badges de contenido */}
            <div className="flex items-center gap-1.5 mt-2.5 pt-2 border-t border-stone-200/60 flex-wrap text-[11px]">
              <span className="font-semibold text-stone-800">
                {order.items.length} {order.items.length === 1 ? 'artículo' : 'artículos'}:
              </span>
              {recipeCount > 0 && (
                <span className="bg-teal-50 text-teal-800 border border-teal-200 px-1.5 py-0.2 rounded font-medium inline-flex items-center gap-1">
                  <ChefHat size={11} className="text-teal-600" /> {recipeCount} {recipeCount === 1 ? 'receta' : 'recetas'}
                </span>
              )}
              {menuCount > 0 && (
                <span className="bg-emerald-50 text-emerald-800 border border-emerald-200 px-1.5 py-0.2 rounded font-medium inline-flex items-center gap-1">
                  <Layers size={11} className="text-emerald-600" /> {menuCount} {menuCount === 1 ? 'menú' : 'menús'}
                </span>
              )}
              {directCount > 0 && (
                <span className="bg-stone-200/80 text-stone-700 px-1.5 py-0.2 rounded font-medium">
                  {directCount} directos
                </span>
              )}
              {customCount > 0 && (
                <span className="bg-amber-100 text-amber-800 border border-amber-200 px-1.5 py-0.2 rounded font-medium inline-flex items-center gap-1">
                  <PackagePlus size={11} className="text-amber-700" /> {customCount} fuera catálogo
                </span>
              )}
            </div>
          </div>

          {/* Selector de Semanas Futuras */}
          <div>
            <label className="block text-xs font-bold text-stone-800 uppercase tracking-wider mb-2 flex items-center justify-between">
              <span>Selecciona la semana objetivo</span>
              <span className="text-[10px] text-stone-400 font-normal lowercase">
                (hasta 4 semanas de antelación)
              </span>
            </label>

            <div className="space-y-2 max-h-[300px] overflow-y-auto pr-0.5">
              {futureCycles.map((cycle, idx) => {
                const isSelected = cycle.key === (selectedCycle?.key || futureCycles[0]?.key);
                const existingOrder = activeOrders.find(
                  o =>
                    (o.userId === order.userId || o.userName === order.userName) &&
                    (o.targetCycleKey === cycle.key || isOrderPlannedForCycle(o, cycle))
                );
                const hasExisting = Boolean(existingOrder);
                const weekBadge = idx === 0 ? 'Semana 1 (Próxima)' : `Semana +${idx + 1}`;

                return (
                  <div
                    key={cycle.key}
                    onClick={() => setSelectedCycleKey(cycle.key)}
                    className={`p-3 rounded-xl border-2 transition-all cursor-pointer flex items-start gap-3 text-left ${
                      isSelected
                        ? 'border-teal-600 bg-teal-50/50 shadow-xs ring-2 ring-teal-500/20'
                        : 'border-stone-200 hover:border-teal-300 bg-white'
                    }`}
                  >
                    <div className="mt-0.5 shrink-0">
                      <div
                        className={`w-4 h-4 rounded-full border flex items-center justify-center transition-colors ${
                          isSelected
                            ? 'border-teal-600 bg-teal-600 text-white'
                            : 'border-stone-300 bg-white'
                        }`}
                      >
                        {isSelected && <Check size={11} className="stroke-[3]" />}
                      </div>
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full uppercase tracking-wider ${
                          isSelected
                            ? 'bg-teal-200 text-teal-900 font-black'
                            : 'bg-stone-100 text-stone-700'
                        }`}>
                          {weekBadge}
                        </span>

                        {hasExisting ? (
                          <span className="text-[10px] font-bold text-amber-900 bg-amber-100 border border-amber-300 px-2 py-0.5 rounded-full inline-flex items-center gap-1 shrink-0">
                            <AlertCircle size={10} className="text-amber-700" /> Ya planificada
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full inline-flex items-center gap-1 shrink-0">
                            <CheckCircle size={10} className="text-emerald-600" /> Disponible
                          </span>
                        )}
                      </div>

                      <h5 className="font-bold text-stone-900 text-xs sm:text-sm mt-1 truncate">
                        {cycle.title}
                      </h5>

                      <div className="flex items-center gap-2 mt-1 text-[11px] text-stone-500 flex-wrap">
                        <span className="inline-flex items-center gap-1">
                          <Calendar size={11} className="text-stone-400" />
                          {cycle.dateRangeFormatted}
                        </span>
                        <span>·</span>
                        <span className="inline-flex items-center gap-1 text-stone-600">
                          <Clock size={11} className="text-teal-600" />
                          {cycle.activationNotice}
                        </span>
                      </div>

                      {hasExisting && (
                        <p className="text-[10px] text-amber-900 bg-amber-50/80 border border-amber-200/80 rounded-md p-1.5 mt-2">
                          <strong>Aviso:</strong> Ya tienes un pedido preparado ({existingOrder?.items.length} artículos). Al confirmar, se actualizará para incluir los artículos de este pedido archivado.
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Opción de abrir en el editor */}
          <div className="pt-2 border-t border-stone-100">
            <label className="flex items-center gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={openInEditor}
                onChange={e => setOpenInEditor(e.target.checked)}
                className="w-4 h-4 rounded text-teal-600 focus:ring-teal-500 border-stone-300 transition-colors cursor-pointer"
              />
              <span className="text-xs font-semibold text-stone-800">
                Abrir directamente en el editor para revisar y ajustar cantidades ahora
              </span>
            </label>
          </div>

          {/* Modal Actions */}
          <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-stone-100">
            <button
              type="button"
              onClick={onClose}
              disabled={isSubmitting}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-700 transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={isSubmitting || !selectedCycle}
              className="px-4 py-2 rounded-xl text-xs font-bold bg-teal-700 hover:bg-teal-800 active:bg-teal-900 text-white transition-all shadow-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <CalendarDays size={14} />
              <span>
                {isSubmitting
                  ? 'Planificando...'
                  : openInEditor
                  ? 'Planificar y Abrir en Editor'
                  : 'Guardar como Pedido Planificado'}
              </span>
              <ArrowRight size={13} />
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
