import React, { useState, useEffect, useMemo, useRef } from 'react';
import { collection, onSnapshot } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { Order, ArchivedOrder, Recipe, Ingredient, Menu, AppSettings, AppUser } from '../types';
import { useToast } from '../context/ToastContext';
import { generatePDF } from '../utils/pdf';
import {
  Calendar,
  Clock,
  Printer,
  Eye,
  Search,
  X,
  User,
  ChefHat,
  PackagePlus,
  MessageSquare,
  CheckCircle,
  FileText,
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Download,
  CalendarDays,
  Sparkles,
  Layers,
  ArrowRight
} from 'lucide-react';
import PlanOrderToFutureWeekModal from './PlanOrderToFutureWeekModal';
import { WeeklyCycle } from '../utils/orderCutoff';

interface TeacherOrderHistoryModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: AppUser | null;
  allUsers: AppUser[];
  recipes: Recipe[];
  ingredients: Ingredient[];
  menus: Menu[];
  settings: AppSettings | null;
  activeOrders: Order[];
  futureCycles?: WeeklyCycle[];
  onPlanFutureOrder?: (
    sourceOrder: Order | ArchivedOrder,
    targetCycle: WeeklyCycle,
    openInEditor: boolean
  ) => Promise<void>;
}

interface EnrichedOrderItem {
  id: string;
  type: 'recipe' | 'menu' | 'ingredient' | 'custom';
  name: string;
  quantity: number;
  unit: string;
  provider?: string;
  notes?: string;
  justification?: string;
  basePortions?: number;
  grossWeight?: number;
  netWeight?: number;
  cost?: number;
  isCustom?: boolean;
  detailedIngredients?: {
    id: string;
    name: string;
    grossQuantity: number;
    netQuantity: number;
    unit: string;
    provider?: string;
    notes?: string;
    isSubRecipe?: boolean;
    isExcluded?: boolean;
  }[];
}

function formatTeacherName(fullName: string): string {
  if (!fullName) return '';
  if (fullName === 'Profesor' || fullName === 'Mi Pedido') return fullName;
  const parts = fullName.trim().split(/\s+/);
  if (parts.length <= 2) return fullName;
  return parts.slice(0, -1).join(' ');
}

function capitalize(text: string): string {
  if (!text) return '';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export default function TeacherOrderHistoryModal({
  isOpen,
  onClose,
  currentUser,
  allUsers,
  recipes,
  ingredients,
  menus,
  settings,
  activeOrders,
  futureCycles,
  onPlanFutureOrder,
}: TeacherOrderHistoryModalProps) {
  const { showToast } = useToast();
  const [archivedOrders, setArchivedOrders] = useState<ArchivedOrder[]>([]);
  const [loadingArchived, setLoadingArchived] = useState(true);

  // Filtros
  const [selectedTeacherFilter, setSelectedTeacherFilter] = useState<string>('me');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedDayFilter, setSelectedDayFilter] = useState<string>('all');

  // Previsualización de un pedido específico
  const [previewingOrder, setPreviewingOrder] = useState<Order | null>(null);
  const [isExportingPDF, setIsExportingPDF] = useState(false);
  const printPreviewRef = useRef<HTMLDivElement>(null);

  // Planificar pedido a semana posterior
  const [orderToPlan, setOrderToPlan] = useState<Order | ArchivedOrder | null>(null);

  // Despliegue de días
  const [collapsedDays, setCollapsedDays] = useState<Record<string, boolean>>({});

  const canViewAll = currentUser?.role === 'admin' || currentUser?.role === 'compras';

  // Cargar pedidos archivados en tiempo real
  useEffect(() => {
    if (!isOpen) return;
    setLoadingArchived(true);
    const unsub = onSnapshot(
      collection(db, 'archived_orders'),
      (snapshot) => {
        const docs: ArchivedOrder[] = [];
        snapshot.forEach((d) => {
          docs.push({ id: d.id, ...(d.data() as any) });
        });
        setArchivedOrders(docs);
        setLoadingArchived(false);
      },
      (err) => {
        console.error('Error fetching archived orders for history:', err);
        handleFirestoreError(err, OperationType.GET, 'archived_orders');
        setLoadingArchived(false);
      }
    );
    return () => unsub();
  }, [isOpen]);

  // Lista combinada de pedidos (activos + archivados)
  const combinedOrders = useMemo(() => {
    const map = new Map<string, Order & { isArchived?: boolean; archivedAt?: string; archiveBatch?: string }>();

    // 1. Añadir pedidos archivados
    archivedOrders.forEach((o) => {
      map.set(o.id, { ...o, isArchived: true });
    });

    // 2. Añadir / sobrescribir pedidos activos de la base de datos
    activeOrders.forEach((o) => {
      map.set(o.id, { ...o, isArchived: false });
    });

    return Array.from(map.values()).sort((a, b) => {
      const timeA = new Date(a.createdAt || 0).getTime();
      const timeB = new Date(b.createdAt || 0).getTime();
      return timeB - timeA;
    });
  }, [archivedOrders, activeOrders]);

  // Filtrado de pedidos según docente y texto de búsqueda
  const filteredOrders = useMemo(() => {
    return combinedOrders.filter((order) => {
      // 1. Filtro por Docente
      if (selectedTeacherFilter === 'me') {
        const isMyUid = currentUser?.uid && order.userId === currentUser.uid;
        const isMyName = currentUser?.name && order.userName?.toLowerCase() === currentUser.name.toLowerCase();
        if (!isMyUid && !isMyName) return false;
      } else if (selectedTeacherFilter !== 'all') {
        const matchesTeacher = order.userName === selectedTeacherFilter || order.userId === selectedTeacherFilter;
        if (!matchesTeacher) return false;
      }

      // 2. Filtro de búsqueda
      if (searchTerm.trim()) {
        const q = searchTerm.toLowerCase();
        const matchesTitle = order.title?.toLowerCase().includes(q);
        const matchesTeacher = order.userName?.toLowerCase().includes(q);
        const matchesItems = order.items?.some((item) => {
          if (item.customName?.toLowerCase().includes(q)) return true;
          if (item.notes?.toLowerCase().includes(q)) return true;
          if (item.type === 'recipe') {
            const r = recipes.find((rec) => rec.id === item.id);
            if (r?.nameES.toLowerCase().includes(q)) return true;
          } else if (item.type === 'ingredient') {
            const ing = ingredients.find((i) => i.id === item.id);
            if (ing?.nameES.toLowerCase().includes(q)) return true;
          } else if (item.type === 'menu') {
            const m = menus.find((men) => men.id === item.id);
            if (m?.nameES.toLowerCase().includes(q)) return true;
          }
          return false;
        });
        if (!matchesTitle && !matchesTeacher && !matchesItems) return false;
      }

      // 3. Filtro de día específico (si está seleccionado)
      if (selectedDayFilter !== 'all') {
        const orderDay = new Date(order.createdAt).toISOString().slice(0, 10);
        if (orderDay !== selectedDayFilter) return false;
      }

      return true;
    });
  }, [combinedOrders, selectedTeacherFilter, searchTerm, selectedDayFilter, currentUser, recipes, ingredients, menus]);

  // Agrupación de pedidos bien organizados por DÍAS
  const ordersGroupedByDay = useMemo(() => {
    const groups: Record<
      string,
      {
        dayKey: string;
        date: Date;
        formattedDate: string;
        isToday: boolean;
        isYesterday: boolean;
        orders: (Order & { isArchived?: boolean; archivedAt?: string; archiveBatch?: string })[];
      }
    > = {};

    const todayStr = new Date().toISOString().slice(0, 10);
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = yesterday.toISOString().slice(0, 10);

    filteredOrders.forEach((order) => {
      const orderDate = new Date(order.createdAt || Date.now());
      const dayKey = isNaN(orderDate.getTime())
        ? 'sin-fecha'
        : orderDate.toISOString().slice(0, 10);

      if (!groups[dayKey]) {
        const isToday = dayKey === todayStr;
        const isYesterday = dayKey === yesterdayStr;
        let formattedDate = 'Fecha desconocida';

        if (!isNaN(orderDate.getTime())) {
          formattedDate = capitalize(
            orderDate.toLocaleDateString('es-ES', {
              weekday: 'long',
              day: 'numeric',
              month: 'long',
              year: 'numeric',
            })
          );
        }

        groups[dayKey] = {
          dayKey,
          date: orderDate,
          formattedDate,
          isToday,
          isYesterday,
          orders: [],
        };
      }

      groups[dayKey].orders.push(order);
    });

    // Ordenar los días del más reciente al más antiguo
    return Object.values(groups).sort((a, b) => b.date.getTime() - a.date.getTime());
  }, [filteredOrders]);

  // Lista de días disponibles para el selector rápido de fecha
  const availableDays = useMemo(() => {
    const daysMap = new Map<string, string>();
    combinedOrders.forEach((order) => {
      const d = new Date(order.createdAt);
      if (!isNaN(d.getTime())) {
        const key = d.toISOString().slice(0, 10);
        if (!daysMap.has(key)) {
          daysMap.set(
            key,
            capitalize(
              d.toLocaleDateString('es-ES', {
                weekday: 'short',
                day: 'numeric',
                month: 'short',
                year: 'numeric',
              })
            )
          );
        }
      }
    });
    return Array.from(daysMap.entries()).map(([key, label]) => ({ key, label }));
  }, [combinedOrders]);

  // Lista de docentes disponibles para el selector
  const availableTeachers = useMemo(() => {
    const teachersSet = new Set<string>();
    allUsers.forEach((u) => {
      if (u.name) teachersSet.add(u.name);
    });
    combinedOrders.forEach((o) => {
      if (o.userName) teachersSet.add(o.userName);
    });
    return Array.from(teachersSet).sort((a, b) => a.localeCompare(b));
  }, [allUsers, combinedOrders]);

  // Desglosar y enriquecer los ítems de un pedido para la previsualización e impresión
  const enrichOrderDetails = (order: Order): { items: EnrichedOrderItem[]; totalEstimatedCost: number } => {
    let totalEstimatedCost = 0;

    const items: EnrichedOrderItem[] = order.items.map((item) => {
      if (item.type === 'recipe') {
        const rec = recipes.find((r) => r.id === item.id);
        const name = rec ? rec.nameES : 'Receta / Plato';
        const basePortions =
          item.basePortions && item.basePortions > 0
            ? item.basePortions
            : rec?.portions && rec.portions > 0
            ? rec.portions
            : rec?.yieldQuantity && rec.yieldQuantity > 0
            ? rec.yieldQuantity
            : 1;

        const multiplier = item.quantity / basePortions;
        let recipeCost = (rec?.totalCost || 0) * multiplier;
        totalEstimatedCost += recipeCost;

        // Desglose de materias primas con pesos brutos y pesos netos
        const detailedIngredients = rec?.ingredients?.map((ri) => {
          const ing = ingredients.find((i) => i.id === ri.ingredientId);
          const grossQty = ri.quantity * multiplier;
          const waste = ing?.wastePercentage || 0;
          const netQty = grossQty * (1 - waste / 100);
          const isExcluded = item.excludedIngredientIds?.includes(ri.ingredientId);
          const notes = item.ingredientNotes?.[ri.ingredientId] || '';

          return {
            id: ri.ingredientId,
            name: ing ? ing.nameES : 'Ingrediente',
            grossQuantity: grossQty,
            netQuantity: netQty,
            unit: ing?.unit || 'ud',
            provider: ing?.provider || '',
            notes,
            isExcluded,
          };
        }) || [];

        return {
          id: item.id,
          type: 'recipe',
          name,
          quantity: item.quantity,
          unit: rec?.portions ? 'raciones' : rec?.yieldUnit || 'ud',
          provider: 'Cocina / Elaboración',
          notes: item.notes,
          basePortions,
          cost: recipeCost,
          detailedIngredients,
        };
      } else if (item.type === 'ingredient') {
        const ing = ingredients.find((i) => i.id === item.id);
        const name = ing ? ing.nameES : 'Ingrediente directo';
        const grossQty = item.quantity;
        const waste = ing?.wastePercentage || 0;
        const netQty = grossQty * (1 - waste / 100);
        const cost = (ing?.costPerUnit || 0) * grossQty;
        totalEstimatedCost += cost;

        return {
          id: item.id,
          type: 'ingredient',
          name,
          quantity: item.quantity,
          grossWeight: grossQty,
          netWeight: netQty,
          unit: ing?.unit || 'ud',
          provider: ing?.provider || 'Proveedor habitual',
          justification: item.justification,
          notes: item.notes,
          cost,
        };
      } else if (item.type === 'custom') {
        const cost = (item.customEstimatedPrice || 0) * item.quantity;
        totalEstimatedCost += cost;
        return {
          id: item.id,
          type: 'custom',
          name: item.customName || 'Producto especial',
          quantity: item.quantity,
          unit: item.customUnit || 'ud',
          provider: item.customProvider || 'Fuera de catálogo',
          justification: item.justification,
          notes: item.notes,
          cost,
          isCustom: true,
        };
      } else {
        // Menú
        const men = menus.find((m) => m.id === item.id);
        const name = men ? men.nameES : 'Menú degustación';
        const cost = (men?.totalCost || 0) * item.quantity;
        totalEstimatedCost += cost;
        return {
          id: item.id,
          type: 'menu',
          name,
          quantity: item.quantity,
          unit: 'comensales',
          provider: 'Cocina',
          notes: item.notes,
          cost,
        };
      }
    });

    return { items, totalEstimatedCost };
  };

  // Función para imprimir o generar PDF de la previsualización del pedido
  const handlePrintOrder = async (order: Order) => {
    // Si no está abierto en preview, lo seteamos y damos tiempo a renderizar
    if (!previewingOrder || previewingOrder.id !== order.id) {
      setPreviewingOrder(order);
    }

    setIsExportingPDF(true);
    showToast('Preparando previsualización para impresión...', 'info');

    const safetyTimeout = setTimeout(() => {
      if (isExportingPDF) {
        setIsExportingPDF(false);
        showToast('La preparación de la impresión ha finalizado.', 'info');
      }
    }, 15000);

    try {
      // Esperar al montaje del DOM de previsualización
      await new Promise((r) => setTimeout(r, 120));

      if (!printPreviewRef.current) {
        throw new Error('Contenedor de impresión no disponible');
      }

      if (document.fonts && document.fonts.ready) {
        try {
          await document.fonts.ready;
        } catch (fontErr) {
          console.warn('Font loading check:', fontErr);
        }
      }

      const opt = {
        margin: [10, 10, 10, 10], // mm
        filename: `Pedido_${order.userName ? order.userName.replace(/\s+/g, '_') : 'Docente'}_${new Date(order.createdAt).toLocaleDateString('es-ES').replace(/\//g, '-')}.pdf`,
        image: { type: 'jpeg' as const, quality: 0.98 },
        html2canvas: {
          scale: 2,
          useCORS: true,
          logging: false,
          scrollX: 0,
          scrollY: 0,
          windowWidth: 800,
          backgroundColor: '#ffffff',
        },
        jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' as const },
        pagebreak: {
          mode: ['avoid-all', 'css', 'legacy'],
          avoid: ['tr', '.print-avoid-break', 'thead', 'tfoot', 'h1', 'h2', 'h3'],
        },
      };

      await generatePDF(printPreviewRef.current, opt);
      showToast('Documento de pedido listo para imprimir o descargar en PDF.', 'success');
    } catch (err) {
      console.error('Error al generar PDF de previsualización:', err);
      // Fallback a impresión nativa del navegador
      window.print();
    } finally {
      clearTimeout(safetyTimeout);
      setIsExportingPDF(false);
    }
  };

  const toggleDayCollapse = (dayKey: string) => {
    setCollapsedDays((prev) => ({
      ...prev,
      [dayKey]: !prev[dayKey],
    }));
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/60 z-50 flex items-center justify-center p-2 sm:p-4 overflow-y-auto backdrop-blur-xs">
      <div className="bg-stone-50 rounded-2xl w-full max-w-5xl shadow-2xl border border-stone-200 flex flex-col max-h-[92vh] overflow-hidden my-auto animate-in fade-in zoom-in-95 duration-150">
        {/* ================= HEADER DEL HISTORIAL ================= */}
        <div className="p-4 sm:p-5 border-b border-stone-200 bg-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-teal-100 text-teal-800 flex items-center justify-center shrink-0 border border-teal-200 shadow-2xs">
              <CalendarDays size={20} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-base sm:text-lg font-bold text-stone-900 tracking-tight">
                  Historial de Pedidos del Profesorado
                </h2>
                <span className="text-[10px] font-extrabold bg-teal-100 text-teal-900 border border-teal-200 px-2 py-0.5 rounded-full uppercase">
                  {filteredOrders.length} {filteredOrders.length === 1 ? 'pedido' : 'pedidos'}
                </span>
                <span className="text-[10px] font-bold bg-stone-100 text-stone-600 border border-stone-200 px-2 py-0.5 rounded-full">
                  Organizado por días
                </span>
              </div>
              <p className="text-xs text-stone-500 mt-0.5 truncate">
                Consulta cronológica detallada de tus pedidos con previsualización e impresión
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 text-stone-400 hover:text-stone-700 hover:bg-stone-100 rounded-xl transition-colors cursor-pointer"
            title="Cerrar historial"
          >
            <X size={20} />
          </button>
        </div>

        {/* ================= BARRA DE FILTROS ================= */}
        <div className="p-3 sm:p-4 border-b border-stone-200 bg-white flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-0">
            {/* Selector de docente (Solo si tiene permisos para ver a todos, o muestra 'Mis Pedidos') */}
            {canViewAll ? (
              <div className="min-w-[170px] max-w-xs flex-1">
                <select
                  value={selectedTeacherFilter}
                  onChange={(e) => setSelectedTeacherFilter(e.target.value)}
                  className="w-full text-xs font-semibold border border-stone-200 rounded-lg bg-stone-50 text-stone-800 py-1.5 px-2.5 focus:ring-2 focus:ring-teal-500"
                >
                  <option value="me">Mis Pedidos ({currentUser?.name || 'Docente'})</option>
                  <option value="all">Todos los docentes ({combinedOrders.length} pedidos)</option>
                  {availableTeachers.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <div className="inline-flex items-center gap-1.5 bg-stone-100 text-stone-800 px-3 py-1.5 rounded-lg text-xs font-bold border border-stone-200">
                <User size={13} className="text-teal-600" />
                <span>{currentUser?.name || 'Docente'}</span>
              </div>
            )}

            {/* Selector de día específico */}
            <div className="min-w-[150px] max-w-xs flex-1">
              <select
                value={selectedDayFilter}
                onChange={(e) => setSelectedDayFilter(e.target.value)}
                className="w-full text-xs font-medium border border-stone-200 rounded-lg bg-stone-50 text-stone-800 py-1.5 px-2.5 focus:ring-2 focus:ring-teal-500"
              >
                <option value="all">Todos los días ({ordersGroupedByDay.length} fechas)</option>
                {availableDays.map((d) => (
                  <option key={d.key} value={d.key}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>

            {/* Buscador de recetas o materias primas */}
            <div className="relative min-w-[160px] max-w-xs flex-1">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-400" />
              <input
                type="text"
                placeholder="Buscar plato, ingrediente..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-8 pr-2.5 py-1.5 text-xs font-medium border border-stone-200 rounded-lg bg-stone-50 text-stone-800 focus:ring-2 focus:ring-teal-500 placeholder:text-stone-400"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[11px] font-medium text-stone-500">
              {ordersGroupedByDay.length} {ordersGroupedByDay.length === 1 ? 'día con pedidos' : 'días con pedidos'}
            </span>
          </div>
        </div>

        {/* ================= CONTENIDO PRINCIPAL: DÍAS Y PEDIDOS ================= */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-5 space-y-4">
          {loadingArchived ? (
            <div className="text-center py-16 text-stone-500 text-sm">
              <div className="inline-block animate-spin rounded-full h-8 w-8 border-4 border-teal-500 border-t-transparent mb-2"></div>
              <p>Cargando historial de pedidos...</p>
            </div>
          ) : ordersGroupedByDay.length === 0 ? (
            <div className="text-center py-16 text-stone-400 border-2 border-dashed border-stone-200 rounded-2xl bg-white p-6">
              <Calendar size={36} className="mx-auto text-stone-300 mb-2" />
              <h3 className="font-bold text-stone-700 text-base">No hay pedidos registrados</h3>
              <p className="text-xs text-stone-500 mt-1 max-w-md mx-auto">
                No se encontraron pedidos con los filtros aplicados. Los pedidos que crees o envíes en el sistema aparecerán aquí automáticamente organizados por días.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {ordersGroupedByDay.map((dayGroup) => {
                const isCollapsed = Boolean(collapsedDays[dayGroup.dayKey]);

                return (
                  <div
                    key={dayGroup.dayKey}
                    className="bg-white rounded-2xl border border-stone-200 shadow-xs overflow-hidden transition-all"
                  >
                    {/* Encabezado del Día */}
                    <div
                      onClick={() => toggleDayCollapse(dayGroup.dayKey)}
                      className={`p-3 sm:p-4 flex items-center justify-between gap-3 cursor-pointer select-none transition-colors ${
                        dayGroup.isToday
                          ? 'bg-teal-50/80 hover:bg-teal-100/70 border-b border-teal-200/80'
                          : 'bg-stone-50/90 hover:bg-stone-100/80 border-b border-stone-200'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 font-bold text-xs ${
                            dayGroup.isToday
                              ? 'bg-teal-600 text-white'
                              : 'bg-stone-200 text-stone-800'
                          }`}
                        >
                          <Calendar size={16} />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="font-bold text-stone-900 text-sm sm:text-base leading-tight">
                              {dayGroup.formattedDate}
                            </h3>
                            {dayGroup.isToday && (
                              <span className="text-[10px] font-extrabold bg-teal-200 text-teal-950 px-2 py-0.5 rounded-full uppercase">
                                Hoy
                              </span>
                            )}
                            {dayGroup.isYesterday && (
                              <span className="text-[10px] font-extrabold bg-amber-100 text-amber-900 px-2 py-0.5 rounded-full uppercase">
                                Ayer
                              </span>
                            )}
                          </div>
                          <span className="text-xs text-stone-500 font-medium mt-0.5 block">
                            {dayGroup.orders.length} {dayGroup.orders.length === 1 ? 'pedido en este día' : 'pedidos en este día'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-xs text-stone-400 font-medium hidden sm:inline">
                          {isCollapsed ? 'Mostrar pedidos' : 'Ocultar'}
                        </span>
                        {isCollapsed ? (
                          <ChevronDown size={18} className="text-stone-400" />
                        ) : (
                          <ChevronUp size={18} className="text-stone-400" />
                        )}
                      </div>
                    </div>

                    {/* Lista de Pedidos de este Día */}
                    {!isCollapsed && (
                      <div className="p-3 sm:p-4 space-y-3 divide-y divide-stone-100">
                        {dayGroup.orders.map((order, idx) => {
                          const enriched = enrichOrderDetails(order);
                          const recipeItemsCount = order.items.filter((i) => i.type === 'recipe').length;
                          const directIngredientsCount = order.items.filter((i) => i.type === 'ingredient').length;
                          const customItemsCount = order.items.filter((i) => i.type === 'custom').length;
                          const hasNotes = order.items.some((i) => i.notes && i.notes.trim() !== '');

                          const timeFormatted = order.createdAt
                            ? new Date(order.createdAt).toLocaleTimeString('es-ES', {
                                hour: '2-digit',
                                minute: '2-digit',
                              })
                            : '--:--';

                          return (
                            <div
                              key={`${order.id}-${idx}`}
                              className={`pt-3 first:pt-0 flex flex-col md:flex-row md:items-center justify-between gap-3.5 p-3 rounded-xl transition-colors hover:bg-stone-50/80 border border-transparent hover:border-stone-200/60`}
                            >
                              {/* Información del pedido */}
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <h4 className="font-bold text-stone-900 text-sm truncate">
                                    {order.title || `Pedido de ${order.userName}`}
                                  </h4>

                                  {/* Badge de estado */}
                                  {order.isArchived ? (
                                    <span className="text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 px-2 py-0.5 rounded-full uppercase tracking-wide">
                                      Tramitado / Archivado
                                    </span>
                                  ) : order.status === 'completed' ? (
                                    <span className="text-[10px] font-bold bg-green-50 text-green-700 border border-green-200 px-2 py-0.5 rounded-full uppercase tracking-wide flex items-center gap-1">
                                      <CheckCircle size={10} /> Completado
                                    </span>
                                  ) : order.status === 'pending' ? (
                                    <span className="text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-300 px-2 py-0.5 rounded-full uppercase tracking-wide flex items-center gap-1">
                                      <CheckCircle size={10} /> Enviado a compras
                                    </span>
                                  ) : (
                                    <span className="text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-300 px-2 py-0.5 rounded-full uppercase tracking-wide">
                                      Borrador activo
                                    </span>
                                  )}

                                  {/* Hora de creación */}
                                  <span className="text-[11px] text-stone-400 font-medium flex items-center gap-1">
                                    <Clock size={11} />
                                    {timeFormatted} h
                                  </span>
                                </div>

                                {/* Docente y semana objetivo */}
                                <div className="flex items-center gap-2 mt-1 text-xs text-stone-600 flex-wrap">
                                  <span className="font-semibold text-stone-800 flex items-center gap-1">
                                    <User size={12} className="text-teal-600" />
                                    {order.userName}
                                  </span>
                                  {order.isEvent && (
                                    <span className="text-[10px] font-bold text-purple-900 bg-purple-100 border border-purple-300 px-2 py-0.5 rounded-full uppercase tracking-wide flex items-center gap-1">
                                      <Sparkles size={10} className="text-purple-700" /> Evento: {order.eventName || 'Especial'}
                                    </span>
                                  )}
                                  {order.weekLabel && (
                                    <span className="text-stone-400">· Semana: {order.weekLabel}</span>
                                  )}
                                  {order.archiveBatch && (
                                    <span className="text-[10px] text-indigo-600 bg-indigo-50 px-2 py-0.2 rounded font-medium border border-indigo-100">
                                      {order.archiveBatch}
                                    </span>
                                  )}
                                </div>

                                {/* Resumen de artículos contenidos */}
                                <div className="flex items-center gap-2 mt-2 flex-wrap">
                                  {recipeItemsCount > 0 && (
                                    <span className="text-[11px] font-semibold text-teal-800 bg-teal-50 border border-teal-200 px-2 py-0.5 rounded-md flex items-center gap-1">
                                      <ChefHat size={12} className="text-teal-600" />
                                      {recipeItemsCount} {recipeItemsCount === 1 ? 'receta/plato' : 'recetas/platos'}
                                    </span>
                                  )}
                                  {directIngredientsCount > 0 && (
                                    <span className="text-[11px] font-semibold text-stone-700 bg-stone-100 border border-stone-200 px-2 py-0.5 rounded-md">
                                      {directIngredientsCount} directos
                                    </span>
                                  )}
                                  {customItemsCount > 0 && (
                                    <span className="text-[11px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-md flex items-center gap-1">
                                      <PackagePlus size={12} className="text-amber-600" />
                                      {customItemsCount} fuera de catálogo
                                    </span>
                                  )}
                                  {hasNotes && (
                                    <span className="text-[11px] font-semibold text-amber-900 bg-amber-100/80 border border-amber-300 px-2 py-0.5 rounded-md flex items-center gap-1">
                                      <MessageSquare size={11} className="text-amber-700" />
                                      Notas para compras
                                    </span>
                                  )}
                                  <span className="text-xs font-bold text-stone-800 ml-auto sm:ml-2">
                                    Est. {enriched.totalEstimatedCost.toFixed(2)} €
                                  </span>
                                </div>
                              </div>

                              {/* Acciones del pedido: Planificar a futuro, Previsualizar e Imprimir */}
                              <div className="flex items-center gap-2 shrink-0 self-end md:self-center">
                                {onPlanFutureOrder && futureCycles && futureCycles.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={() => setOrderToPlan(order)}
                                    className="px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-200 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs"
                                    title="Planificar este pedido para una semana posterior"
                                  >
                                    <CalendarDays size={14} className="text-indigo-700" />
                                    <span>Planificar a futuro</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => setPreviewingOrder(order)}
                                  className="px-3 py-1.5 bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs"
                                  title="Abrir previsualización completa de este pedido"
                                >
                                  <Eye size={14} className="text-teal-700" />
                                  <span>Previsualizar</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => handlePrintOrder(order)}
                                  disabled={isExportingPDF}
                                  className="px-3 py-1.5 bg-stone-900 hover:bg-stone-800 text-white rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs disabled:opacity-50"
                                  title="Imprimir directamente o guardar en PDF"
                                >
                                  <Printer size={14} />
                                  <span>Imprimir</span>
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* ================= PIE DEL HISTORIAL ================= */}
        <div className="p-3 sm:p-4 border-t border-stone-200 bg-white flex items-center justify-between gap-3 shrink-0">
          <span className="text-xs text-stone-500 font-medium">
            Historial de pedidos disponible para todos los docentes
          </span>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-700 transition-colors cursor-pointer"
          >
            Cerrar
          </button>
        </div>
      </div>

      {/* ====================================================================
          MODAL DE PREVISUALIZACIÓN DETALLADA E IMPRESIÓN DEL PEDIDO
          ==================================================================== */}
      {previewingOrder && (
        <div className="fixed inset-0 bg-black/70 z-60 flex items-center justify-center p-2 sm:p-4 overflow-y-auto backdrop-blur-xs">
          <div className="bg-white rounded-2xl w-full max-w-4xl shadow-2xl border border-stone-300 flex flex-col max-h-[95vh] overflow-hidden my-auto animate-in fade-in zoom-in-95 duration-150">
            {/* Top Bar de la Previsualización */}
            <div className="p-3.5 sm:p-4 border-b border-stone-200 bg-stone-50/90 flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-teal-100 text-teal-800 flex items-center justify-center shrink-0">
                  <FileText size={16} />
                </div>
                <div className="min-w-0">
                  <h3 className="font-bold text-stone-900 text-sm sm:text-base leading-tight truncate">
                    Previsualización de Pedido: {previewingOrder.title}
                  </h3>
                  <p className="text-xs text-stone-500 truncate">
                    {previewingOrder.userName} · {new Date(previewingOrder.createdAt).toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {onPlanFutureOrder && futureCycles && futureCycles.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setOrderToPlan(previewingOrder)}
                    className="px-3.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-200 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-2xs cursor-pointer"
                    title="Planificar este pedido para una semana posterior"
                  >
                    <CalendarDays size={14} className="text-indigo-700" />
                    <span>Planificar a futuro</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handlePrintOrder(previewingOrder)}
                  disabled={isExportingPDF}
                  className="px-3.5 py-1.5 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
                  title="Imprimir documento oficial de pedido"
                >
                  <Printer size={14} />
                  <span>{isExportingPDF ? 'Generando...' : 'Imprimir / PDF'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewingOrder(null)}
                  className="p-1.5 text-stone-400 hover:text-stone-700 hover:bg-stone-200 rounded-lg transition-colors cursor-pointer"
                  title="Cerrar previsualización"
                >
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* Documento Imprimible / Previsualización Oficial */}
            <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-stone-100/50">
              <div
                ref={printPreviewRef}
                className="bg-white border border-stone-200 rounded-xl p-6 sm:p-8 shadow-xs max-w-3xl mx-auto font-sans text-stone-900 print:border-none print:shadow-none print:p-0"
              >
                {/* Cabecera Oficial del Centro */}
                <div className="flex items-start justify-between border-b-2 border-stone-900 pb-4 mb-4 gap-4">
                  <div className="flex items-center gap-3">
                    <img
                      src={settings?.logoUrl || '/logo.png'}
                      alt="Logo Centro"
                      className="w-12 h-12 sm:w-14 sm:h-14 object-contain shrink-0"
                      onError={(e) => {
                        (e.target as HTMLElement).style.display = 'none';
                      }}
                    />
                    <div>
                      <h1 className="text-lg sm:text-xl font-black text-stone-900 tracking-tight uppercase">
                        CIFP HOSTELERÍA Y TURISMO
                      </h1>
                      <p className="text-xs font-bold text-teal-800 uppercase tracking-wider">
                        FICHA DE PEDIDO DE TALLERES Y COCINA
                      </p>
                    </div>
                  </div>

                  <div className="text-right">
                    <span className="text-[10px] font-black uppercase text-stone-400 tracking-widest block">
                      FECHA DE PEDIDO
                    </span>
                    <span className="text-xs font-bold text-stone-900 block mt-0.5">
                      {new Date(previewingOrder.createdAt).toLocaleDateString('es-ES', {
                        day: '2-digit',
                        month: '2-digit',
                        year: 'numeric',
                      })}
                    </span>
                    <span className="text-[10px] text-stone-500 font-mono block">
                      {new Date(previewingOrder.createdAt).toLocaleTimeString('es-ES', {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}{' '}
                      h
                    </span>
                  </div>
                </div>

                {/* Datos del Docente y Taller */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-stone-50 border border-stone-200 rounded-lg p-3 mb-5 text-xs">
                  <div>
                    <span className="text-[9.5px] font-bold text-stone-400 uppercase tracking-wider block">
                      Docente Solicitante
                    </span>
                    <span className="font-bold text-stone-900 mt-0.5 block truncate">
                      {previewingOrder.userName}
                    </span>
                  </div>
                  <div>
                    <span className="text-[9.5px] font-bold text-stone-400 uppercase tracking-wider block">
                      Título del Pedido
                    </span>
                    <span className="font-bold text-stone-900 mt-0.5 block truncate">
                      {previewingOrder.title}
                    </span>
                    {previewingOrder.isEvent && (
                      <span className="inline-block mt-0.5 text-[9px] font-bold text-purple-900 bg-purple-100 border border-purple-200 px-1.5 py-0.2 rounded">
                        Evento: {previewingOrder.eventName || 'Especial'}
                      </span>
                    )}
                  </div>
                  <div>
                    <span className="text-[9.5px] font-bold text-stone-400 uppercase tracking-wider block">
                      Semana / Ciclo
                    </span>
                    <span className="font-bold text-stone-900 mt-0.5 block">
                      {previewingOrder.weekLabel || 'Ciclo semanal'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[9.5px] font-bold text-stone-400 uppercase tracking-wider block">
                      Estado
                    </span>
                    <span className="font-bold text-stone-900 mt-0.5 block uppercase text-[10px]">
                      {previewingOrder.status === 'completed' || (previewingOrder as any).isArchived
                        ? 'Tramitado'
                        : previewingOrder.status === 'pending'
                        ? 'Enviado a Compras'
                        : 'Borrador'}
                    </span>
                  </div>
                </div>

                {/* Desglose de Platos, Elaborados y Materias Primas */}
                {(() => {
                  const enriched = enrichOrderDetails(previewingOrder);
                  return (
                    <div className="space-y-5">
                      {/* 1. Recetas y Platos */}
                      {enriched.items.some((i) => i.type === 'recipe') && (
                        <div>
                          <h4 className="text-xs font-black uppercase tracking-wider text-stone-800 border-b border-stone-300 pb-1 mb-2 flex items-center justify-between">
                            <span>1. Platos y Elaborados Solicitados</span>
                            <span className="text-[10px] text-stone-500 font-normal">
                              Desglose con pesos brutos y pesos netos
                            </span>
                          </h4>

                          <div className="space-y-3">
                            {enriched.items
                              .filter((i) => i.type === 'recipe')
                              .map((recipeItem, rIdx) => (
                                <div
                                  key={recipeItem.id || rIdx}
                                  className="border border-stone-200 rounded-lg overflow-hidden print-avoid-break bg-stone-50/30"
                                >
                                  {/* Encabezado del plato */}
                                  <div className="bg-stone-100 p-2 sm:px-3 flex items-center justify-between gap-2 border-b border-stone-200">
                                    <div className="flex items-center gap-2">
                                      <span className="text-[10px] font-mono font-bold text-stone-500">
                                        #{rIdx + 1}
                                      </span>
                                      <span className="text-xs font-bold text-stone-900">
                                        {recipeItem.name}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                      <span className="text-[10px] font-bold bg-teal-50 text-teal-900 border border-teal-200 px-2 py-0.5 rounded-full">
                                        {recipeItem.quantity} {recipeItem.unit}
                                      </span>
                                      {recipeItem.basePortions && recipeItem.basePortions > 0 && (
                                        <span className="text-[9px] text-stone-500 font-mono hidden sm:inline">
                                          (Base: {recipeItem.basePortions} rac. · Factor: ×
                                          {(recipeItem.quantity / recipeItem.basePortions).toFixed(2)})
                                        </span>
                                      )}
                                    </div>
                                  </div>

                                  {/* Tabla de ingredientes detallados */}
                                  {recipeItem.detailedIngredients && recipeItem.detailedIngredients.length > 0 ? (
                                    <table className="w-full text-left text-[10px] border-collapse">
                                      <thead>
                                        <tr className="border-b border-stone-200 text-stone-500 font-semibold uppercase tracking-wider bg-white">
                                          <th className="py-1 px-3">Materia Prima</th>
                                          <th className="py-1 px-2 text-right">Peso Bruto</th>
                                          <th className="py-1 px-2 text-right">Peso Neto</th>
                                          <th className="py-1 px-2 text-left">Unidad</th>
                                          <th className="py-1 px-3 text-left">Proveedor habitual</th>
                                        </tr>
                                      </thead>
                                      <tbody className="divide-y divide-stone-100 bg-white">
                                        {recipeItem.detailedIngredients.map((ing, iIdx) => (
                                          <tr
                                            key={`${ing.id}-${iIdx}`}
                                            className={ing.isExcluded ? 'bg-red-50/40 text-stone-400 line-through' : ''}
                                          >
                                            <td className="py-1 px-3 font-medium text-stone-900">
                                              <span>{ing.name}</span>
                                              {ing.notes && (
                                                <span className="block text-[8.5px] text-amber-800 font-normal italic no-underline">
                                                  Nota: {ing.notes}
                                                </span>
                                              )}
                                              {ing.isExcluded && (
                                                <span className="text-[8px] font-bold text-red-700 ml-1 no-underline">
                                                  (Omitido)
                                                </span>
                                              )}
                                            </td>
                                            <td className="py-1 px-2 text-right font-mono font-bold text-stone-900">
                                              {ing.grossQuantity % 1 === 0
                                                ? ing.grossQuantity
                                                : ing.grossQuantity.toFixed(2)}
                                            </td>
                                            <td className="py-1 px-2 text-right font-mono text-stone-700">
                                              {ing.netQuantity % 1 === 0
                                                ? ing.netQuantity
                                                : ing.netQuantity.toFixed(2)}
                                            </td>
                                            <td className="py-1 px-2 text-stone-600 font-mono">{ing.unit}</td>
                                            <td className="py-1 px-3 text-stone-500 italic">{ing.provider || '-'}</td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  ) : null}
                                </div>
                              ))}
                          </div>
                        </div>
                      )}

                      {/* 2. Ingredientes Directos */}
                      {enriched.items.some((i) => i.type === 'ingredient') && (
                        <div>
                          <h4 className="text-xs font-black uppercase tracking-wider text-stone-800 border-b border-stone-300 pb-1 mb-2">
                            2. Ingredientes Directos de Taller
                          </h4>
                          <div className="border border-stone-200 rounded-lg overflow-hidden bg-white print-avoid-break">
                            <table className="w-full text-left text-[10px] border-collapse">
                              <thead>
                                <tr className="border-b border-stone-200 text-stone-500 font-semibold uppercase tracking-wider bg-stone-50">
                                  <th className="py-1 px-3">Ingrediente</th>
                                  <th className="py-1 px-2 text-right">Peso Bruto</th>
                                  <th className="py-1 px-2 text-right">Peso Neto Est.</th>
                                  <th className="py-1 px-2 text-left">Unidad</th>
                                  <th className="py-1 px-3 text-left">Proveedor</th>
                                  <th className="py-1 px-3 text-left">Justificación / Notas</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-stone-100">
                                {enriched.items
                                  .filter((i) => i.type === 'ingredient')
                                  .map((ingItem, idx) => (
                                    <tr key={ingItem.id || idx}>
                                      <td className="py-1.5 px-3 font-medium text-stone-900">{ingItem.name}</td>
                                      <td className="py-1.5 px-2 text-right font-mono font-bold text-stone-900">
                                        {ingItem.grossWeight !== undefined
                                          ? ingItem.grossWeight % 1 === 0
                                            ? ingItem.grossWeight
                                            : ingItem.grossWeight.toFixed(2)
                                          : ingItem.quantity}
                                      </td>
                                      <td className="py-1.5 px-2 text-right font-mono text-stone-700">
                                        {ingItem.netWeight !== undefined
                                          ? ingItem.netWeight % 1 === 0
                                            ? ingItem.netWeight
                                            : ingItem.netWeight.toFixed(2)
                                          : '-'}
                                      </td>
                                      <td className="py-1.5 px-2 text-stone-600 font-mono">{ingItem.unit}</td>
                                      <td className="py-1.5 px-3 text-stone-500 italic">{ingItem.provider || '-'}</td>
                                      <td className="py-1.5 px-3 text-stone-600">
                                        {ingItem.justification && (
                                          <span className="block italic text-[9px] text-stone-500">
                                            Justificación: {ingItem.justification}
                                          </span>
                                        )}
                                        {ingItem.notes && (
                                          <span className="block font-medium text-amber-800 text-[9px]">
                                            Nota: {ingItem.notes}
                                          </span>
                                        )}
                                      </td>
                                    </tr>
                                  ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}

                      {/* 3. Productos Fuera de Catálogo */}
                      {enriched.items.some((i) => i.type === 'custom') && (
                        <div>
                          <h4 className="text-xs font-black uppercase tracking-wider text-amber-900 border-b border-amber-300 pb-1 mb-2 flex items-center gap-1.5">
                            <PackagePlus size={13} className="text-amber-700" />
                            <span>3. Productos Especiales Fuera de Catálogo</span>
                          </h4>
                          <div className="border border-amber-200 rounded-lg overflow-hidden bg-amber-50/30 print-avoid-break">
                            <table className="w-full text-left text-[10px] border-collapse">
                              <thead>
                                <tr className="border-b border-amber-200 text-amber-900 font-semibold uppercase tracking-wider bg-amber-100/60">
                                  <th className="py-1 px-3">Producto solicitado</th>
                                  <th className="py-1 px-2 text-right">Cantidad</th>
                                  <th className="py-1 px-2 text-left">Unidad</th>
                                  <th className="py-1 px-3 text-left">Proveedor sugerido</th>
                                  <th className="py-1 px-3 text-left">Observaciones compras</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-amber-100 bg-white">
                                {enriched.items
                                  .filter((i) => i.type === 'custom')
                                  .map((cItem, idx) => (
                                    <tr key={cItem.id || idx}>
                                      <td className="py-1.5 px-3 font-bold text-amber-950">{cItem.name}</td>
                                      <td className="py-1.5 px-2 text-right font-mono font-bold text-amber-900">
                                        {cItem.quantity}
                                      </td>
                                      <td className="py-1.5 px-2 text-stone-600 font-mono">{cItem.unit}</td>
                                      <td className="py-1.5 px-3 text-stone-500 italic">{cItem.provider || '-'}</td>
                                      <td className="py-1.5 px-3 text-amber-900 font-medium">
                                        {cItem.notes || '-'}
                                      </td>
                                    </tr>
                                  ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}

                      {/* Firmas y Conformes */}
                      <div className="pt-6 mt-6 border-t border-stone-300 print-avoid-break">
                        <div className="grid grid-cols-2 gap-8 text-center text-xs">
                          <div>
                            <p className="font-bold text-stone-800 uppercase tracking-wider text-[9px]">
                              CONFORME DOCENTE / TALLER
                            </p>
                            <div className="h-14 border-b border-dashed border-stone-400 mt-2"></div>
                            <p className="text-[8.5px] text-stone-500 mt-1">{previewingOrder.userName}</p>
                          </div>
                          <div>
                            <p className="font-bold text-stone-800 uppercase tracking-wider text-[9px]">
                              RECEPCIÓN DE MERCANCÍAS / ECONOMATO
                            </p>
                            <div className="h-14 border-b border-dashed border-stone-400 mt-2"></div>
                            <p className="text-[8.5px] text-stone-500 mt-1">Firma y fecha de entrega</p>
                          </div>
                        </div>

                        <div className="text-center text-[8px] text-stone-400 uppercase tracking-widest font-sans mt-6">
                          DOCUMENTO OFICIAL GENERADO POR LA PLATAFORMA DE GESTIÓN DE TALLERES CIFP
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>

            {/* Footer Previsualización */}
            <div className="p-3 sm:p-4 border-t border-stone-200 bg-white flex items-center justify-between gap-3 shrink-0">
              <span className="text-xs text-stone-500 font-medium">
                Listo para imprimir en papel A4 o guardar en PDF
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPreviewingOrder(null)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-stone-100 hover:bg-stone-200 text-stone-700 transition-colors cursor-pointer"
                >
                  Cerrar
                </button>
                <button
                  type="button"
                  onClick={() => handlePrintOrder(previewingOrder)}
                  disabled={isExportingPDF}
                  className="px-4 py-2 bg-teal-700 hover:bg-teal-800 text-white rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
                >
                  <Printer size={14} />
                  <span>{isExportingPDF ? 'Generando PDF...' : 'Imprimir / PDF'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal para planificar el pedido a una semana posterior */}
      {orderToPlan && onPlanFutureOrder && futureCycles && (
        <PlanOrderToFutureWeekModal
          isOpen={Boolean(orderToPlan)}
          onClose={() => setOrderToPlan(null)}
          order={orderToPlan}
          futureCycles={futureCycles}
          activeOrders={activeOrders}
          onConfirmPlan={onPlanFutureOrder}
        />
      )}
    </div>
  );
}
