import React, { useState, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { collection, doc, setDoc, deleteDoc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../context/AuthContext';
import { useData } from '../context/DataContext';
import { useToast } from '../context/ToastContext';
import { Plus, Trash2, Edit2, Search, AlertCircle, ChevronLeft, ChevronRight, CheckSquare, Square, FileSpreadsheet, Receipt, CheckCircle2, Building2 } from 'lucide-react';
import { ALLERGENS } from '../constants/allergens';
import ConfirmModal from '../components/ConfirmModal';
import ImportCatalogModal from '../components/ImportCatalogModal';
import InvoicePriceUpdateModal from '../components/InvoicePriceUpdateModal';
import { Ingredient, IngredientProviderPrice } from '../types';
import {
  calculateRealCostWithWaste,
  computeAffectedRecipeAndMenuUpdates,
  getEffectiveProviderPrices,
  normalizeText,
  sanitizeIngredientForFirestore,
  upsertIngredientProviderPrice
} from '../utils/invoiceMatching';

export default function Ingredients() {
  // Obtenemos el usuario actual y sus permisos desde el contexto de autenticación
  const { appUser, commissionMode } = useAuth();
  const canManageIngredients = appUser?.role === 'admin' || appUser?.role === 'compras';
  const canUpdateFromInvoice = appUser?.role === 'admin' || appUser?.role === 'compras' || appUser?.role === 'docente';
  const isAdmin = appUser?.role === 'admin' || appUser?.role === 'docente';
  const isSuperAdmin = appUser?.role === 'admin';
  const { showToast } = useToast();
  
  // Estados para almacenar los datos de la base de datos
  const { ingredients, recipes, menus, standardWastes, providers } = useData();
  
  // Estado para el buscador y paginación
  const [search, setSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 20;
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isInvoiceModalOpen, setIsInvoiceModalOpen] = useState(false);

  const isKaled = (appUser?.name?.toLowerCase().includes('kaled') || appUser?.email?.toLowerCase().includes('kaled')) && commissionMode;
  const isGastos = commissionMode && appUser?.commission?.toLowerCase() === 'gastos';

  // Mapeo de ingredientes usados en recetas para mostrar enlaces
  const ingredientUsage = useMemo(() => {
    const usage: Record<string, typeof recipes> = {};
    recipes.forEach(recipe => {
      recipe.ingredients?.forEach((ing: any) => {
        if (!usage[ing.ingredientId]) usage[ing.ingredientId] = [];
        // Evitar duplicados si el ingrediente está varias veces en la misma receta (poco probable pero posible)
        if (!usage[ing.ingredientId].some(r => r.id === recipe.id)) {
          usage[ing.ingredientId].push(recipe);
        }
      });
    });
    return usage;
  }, [recipes]);
  
  // Estados para controlar el modal de creación/edición
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  
  const [isWasteModalOpen, setIsWasteModalOpen] = useState(false);
  const [editingWasteId, setEditingWasteId] = useState<string | null>(null);
  const [wasteFormData, setWasteFormData] = useState({
    item: '',
    percentage: '' as string | number,
    notes: ''
  });

  const [activeTab, setActiveTab] = useState<'ingredients' | 'wastes'>('ingredients');

  // Estado para selección múltiple
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Estados para el modal de confirmación
  const [confirmModal, setConfirmModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    onConfirm: () => void;
    isDestructive?: boolean;
  }>({
    isOpen: false,
    title: '',
    message: '',
    onConfirm: () => {}
  });

  // Función para manejar la selección
  const toggleSelect = (id: string) => {
    const newSelected = new Set(selectedIds);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    setSelectedIds(newSelected);
  };

  const toggleSelectAll = () => {
    if (selectedIds.size === paginatedIngredients.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(paginatedIngredients.map(i => i.id)));
    }
  };

  const handleBulkDelete = async () => {
    if (selectedIds.size === 0) return;

    const idsToDelete: string[] = Array.from(selectedIds);
    
    // Comprobar si alguno está en uso
    const usedIngredients = idsToDelete.filter(id => 
      recipes.some(recipe => recipe.ingredients?.some((ing: any) => ing.ingredientId === id))
    );

    if (usedIngredients.length > 0) {
      const usedNames = ingredients
        .filter(i => usedIngredients.includes(i.id))
        .map(i => i.nameES)
        .join(', ');
        
      showToast(`No se pueden eliminar: ${usedNames}. Están en uso en escandallos.`, 'error');
      return;
    }

    setConfirmModal({
      isOpen: true,
      title: 'Eliminar Seleccionados',
      message: `¿Estás seguro de eliminar los ${selectedIds.size} ingredientes seleccionados? Esta acción no se puede deshacer.`,
      onConfirm: async () => {
        try {
          const deletePromises = idsToDelete.map(id => deleteDoc(doc(db, 'ingredients', id)));
          await Promise.all(deletePromises);
          setSelectedIds(new Set());
          showToast(`${idsToDelete.length} ingredientes eliminados correctamente`, 'success');
        } catch (error) {
          console.error('Error deleting ingredients:', error);
          showToast('Error al eliminar. Comprueba tus permisos.', 'error');
        }
      }
    });
  };

  // Estado para el formulario del modal
  const [formData, setFormData] = useState({
    nameES: '',
    provider: '',
    allergens: [] as string[],
    unit: 'kg' as Ingredient['unit'],
    purchasePrice: '' as string | number,
    wastePercentage: '' as string | number,
    purchaseFormat: '',
    formatPrice: '' as string | number,
    weightPerUnit: '' as string | number,
  });
  const [formProviderPrices, setFormProviderPrices] = useState<IngredientProviderPrice[]>([]);

  // Helper para recalcular escandallos y menús afectados cuando cambia el precio de un ingrediente
  const recalculateDependentCosts = async (updatedIngredient: Ingredient) => {
    const nextIngredients = ingredients.some(i => i.id === updatedIngredient.id)
      ? ingredients.map(i => (i.id === updatedIngredient.id ? updatedIngredient : i))
      : [...ingredients, updatedIngredient];

    const { recipeUpdates, menuUpdates } = computeAffectedRecipeAndMenuUpdates(
      nextIngredients,
      recipes,
      menus
    );

    if (recipeUpdates.length > 0) {
      await Promise.all(
        recipeUpdates.map(async upd => {
          try {
            await updateDoc(doc(db, 'recipes', upd.id), { totalCost: upd.totalCost });
          } catch (err) {
            console.warn(`Aviso recalculando receta ${upd.id}:`, err);
          }
        })
      );
    }

    if (menuUpdates.length > 0) {
      await Promise.all(
        menuUpdates.map(async upd => {
          try {
            await updateDoc(doc(db, 'menus', upd.id), { totalCost: upd.totalCost });
          } catch (err) {
            console.warn(`Aviso recalculando menú ${upd.id}:`, err);
          }
        })
      );
    }
  };

  // Cambiar el proveedor activo directamente desde la tabla (aplicando su precio neto si existe)
  const handleQuickSwitchProvider = async (ing: Ingredient, targetProviderName: string) => {
    try {
      const nowIso = new Date().toISOString();
      const effectivePrices = getEffectiveProviderPrices(ing);
      const matchedEntry = effectivePrices.find(
        pp => normalizeText(pp.providerName) === normalizeText(targetProviderName)
      );

      let updatedIng: Ingredient;
      if (matchedEntry) {
        const nextCost = calculateRealCostWithWaste(matchedEntry.netPrice, ing.wastePercentage);
        updatedIng = {
          ...ing,
          provider: matchedEntry.providerName,
          purchasePrice: matchedEntry.netPrice,
          costPerUnit: nextCost,
          purchaseFormat: matchedEntry.purchaseFormat || ing.purchaseFormat,
          providerPrices: effectivePrices,
          updatedAt: nowIso
        };
      } else {
        const currentPrice = Number(ing.purchasePrice ?? ing.costPerUnit ?? 0);
        const linkedProv = providers.find(p => normalizeText(p.name) === normalizeText(targetProviderName));
        if (targetProviderName.trim()) {
          const res = upsertIngredientProviderPrice(ing, {
            providerId: linkedProv?.id,
            providerName: targetProviderName.trim(),
            netPrice: currentPrice,
            setAsActive: true,
            updatedAt: nowIso
          });
          updatedIng = res.updatedIngredient;
        } else {
          updatedIng = {
            ...ing,
            provider: '',
            updatedAt: nowIso
          };
        }
      }

      await setDoc(doc(db, 'ingredients', ing.id), sanitizeIngredientForFirestore(updatedIng));
      await recalculateDependentCosts(updatedIng);
      if (matchedEntry) {
        showToast(
          `Proveedor activo cambiado a ${matchedEntry.providerName} (${matchedEntry.netPrice.toFixed(2)} €/${ing.unit})`,
          'success'
        );
      }
    } catch (error) {
      console.error('Error switching provider:', error);
      showToast('Error al cambiar el proveedor activo', 'error');
    }
  };

  // Función para guardar un ingrediente (crear nuevo o actualizar existente)
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!appUser) return;

    // Calculamos el coste real por unidad teniendo en cuenta el porcentaje de merma
    const waste = Number(formData.wastePercentage) || 0;
    const safeWaste = Math.min(Math.max(waste, 0), 99); // Evitamos divisiones por cero (máximo 99%)
    
    // Si se ha introducido un formato de compra con precio y peso, calculamos el purchasePrice
    let purchasePrice = Number(formData.purchasePrice) || 0;
    const formatPrice = Number(formData.formatPrice) || 0;
    const weightPerUnit = Number(formData.weightPerUnit) || 0;
    
    if (formatPrice > 0 && weightPerUnit > 0) {
      purchasePrice = formatPrice / weightPerUnit;
    }

    const costPerUnit = purchasePrice / (1 - (safeWaste / 100));
    const nowIso = new Date().toISOString();

    // Si estamos editando usamos el ID existente, si no, generamos uno nuevo
    const id = editingId || doc(collection(db, 'ingredients')).id;
    const existingIngredient = editingId ? ingredients.find(i => i.id === editingId) : undefined;

    try {
      let resolvedProviderId: string | undefined;
      let resolvedProviderName = formData.provider.trim();

      // Create provider if it doesn't exist
      if (resolvedProviderName) {
        const existingProv = providers.find(p => normalizeText(p.name) === normalizeText(resolvedProviderName));
        if (!existingProv) {
          const newProviderId = doc(collection(db, 'providers')).id;
          await setDoc(doc(db, 'providers', newProviderId), {
            id: newProviderId,
            name: resolvedProviderName,
            createdBy: appUser.name,
            createdAt: nowIso
          });
          resolvedProviderId = newProviderId;
        } else {
          resolvedProviderId = existingProv.id;
          resolvedProviderName = existingProv.name;
        }
      }

      // Sincronizar lista multi-proveedor sin historial
      let nextProviderPrices = [...formProviderPrices];
      if (resolvedProviderName) {
        const idx = nextProviderPrices.findIndex(
          pp =>
            (resolvedProviderId && pp.providerId === resolvedProviderId) ||
            normalizeText(pp.providerName) === normalizeText(resolvedProviderName)
        );
        const updatedEntry: IngredientProviderPrice = {
          ...(resolvedProviderId ? { providerId: resolvedProviderId } : {}),
          providerName: resolvedProviderName,
          netPrice: Number(purchasePrice.toFixed(4)),
          ...(formData.purchaseFormat?.trim() ? { purchaseFormat: formData.purchaseFormat.trim() } : {}),
          updatedAt: nowIso
        };
        if (idx >= 0) {
          nextProviderPrices[idx] = { ...nextProviderPrices[idx], ...updatedEntry };
        } else {
          nextProviderPrices.push(updatedEntry);
        }
      }

      const fullIngredient: Ingredient = {
        id,
        nameES: formData.nameES.trim(),
        nameEN: existingIngredient?.nameEN || '',
        provider: resolvedProviderName,
        allergens: formData.allergens,
        unit: formData.unit,
        purchasePrice,
        wastePercentage: safeWaste,
        costPerUnit,
        purchaseFormat: formData.purchaseFormat?.trim() || undefined,
        formatPrice: formatPrice > 0 ? formatPrice : undefined,
        weightPerUnit: weightPerUnit > 0 ? weightPerUnit : undefined,
        providerPrices: nextProviderPrices.length > 0 ? nextProviderPrices : undefined,
        createdBy: existingIngredient?.createdBy || appUser.group || appUser.name,
        createdAt: existingIngredient?.createdAt || nowIso,
        updatedAt: nowIso
      };

      // Guardamos en Firestore
      await setDoc(doc(db, 'ingredients', id), sanitizeIngredientForFirestore(fullIngredient));
      await recalculateDependentCosts(fullIngredient);
      setIsModalOpen(false);
      resetForm();
      showToast('Ingrediente guardado correctamente', 'success');
    } catch (error) {
      console.error('Error saving ingredient:', error);
      showToast('Error al guardar el ingrediente', 'error');
    }
  };

  // Función para eliminar un ingrediente
  const handleDelete = async (id: string) => {
    // Primero comprobamos si el ingrediente está siendo usado en alguna receta
    const isUsedInRecipe = recipes.some(recipe => 
      recipe.ingredients?.some((ing: any) => ing.ingredientId === id)
    );

    if (isUsedInRecipe) {
      setConfirmModal({
        isOpen: true,
        title: 'No se puede eliminar',
        message: 'Este ingrediente está siendo utilizado en uno o más escandallos (recetas). Elimínalo primero de los escandallos para poder borrarlo.',
        onConfirm: () => {},
        isDestructive: false
      });
      return;
    }

    // Confirmación antes de borrar
    setConfirmModal({
      isOpen: true,
      title: 'Eliminar Ingrediente',
      message: '¿Estás seguro de eliminar este ingrediente? Esta acción no se puede deshacer.',
      onConfirm: async () => {
        try {
          await deleteDoc(doc(db, 'ingredients', id));
          showToast('Ingrediente eliminado', 'success');
        } catch (error) {
          console.error('Error deleting ingredient:', error);
          showToast('Error al eliminar. Comprueba tus permisos.', 'error');
        }
      }
    });
  };

  // Función para abrir el modal en modo edición con los datos del ingrediente
  const openEdit = (ingredient: Ingredient) => {
    setFormData({
      nameES: ingredient.nameES,
      provider: ingredient.provider || '',
      allergens: ingredient.allergens || [],
      unit: (ingredient.unit as 'kg' | 'L' | 'ud') || 'kg',
      purchasePrice: ingredient.purchasePrice ?? ingredient.costPerUnit,
      wastePercentage: ingredient.wastePercentage || 0,
      purchaseFormat: ingredient.purchaseFormat || '',
      formatPrice: ingredient.formatPrice || '',
      weightPerUnit: ingredient.weightPerUnit || '',
    });
    setFormProviderPrices(getEffectiveProviderPrices(ingredient));
    setEditingId(ingredient.id);
    setIsModalOpen(true);
  };

  const resetForm = () => {
    setFormData({ 
      nameES: '', provider: '', 
      allergens: [], unit: 'kg', purchasePrice: '' as string | number, wastePercentage: '' as string | number,
      purchaseFormat: '', formatPrice: '', weightPerUnit: ''
    });
    setFormProviderPrices([]);
    setEditingId(null);
  };

  const toggleAllergen = (allergenId: string) => {
    setFormData(prev => ({
      ...prev,
      allergens: prev.allergens.includes(allergenId)
        ? prev.allergens.filter(id => id !== allergenId)
        : [...prev.allergens, allergenId]
    }));
  };

  const handleWasteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!appUser) return;

    const id = editingWasteId || doc(collection(db, 'standard_wastes')).id;
    const wasteData = {
      id,
      item: wasteFormData.item,
      percentage: Number(wasteFormData.percentage) || 0,
      notes: wasteFormData.notes || '',
      createdBy: editingWasteId ? (standardWastes.find(w => w.id === editingWasteId)?.createdBy || appUser.name) : appUser.name,
      createdAt: editingWasteId ? (standardWastes.find(w => w.id === editingWasteId)?.createdAt || new Date().toISOString()) : new Date().toISOString(),
    };

    try {
      await setDoc(doc(db, 'standard_wastes', id), wasteData);
      setIsWasteModalOpen(false);
      setWasteFormData({ item: '', percentage: '', notes: '' });
      setEditingWasteId(null);
      showToast('Merma estandarizada guardada', 'success');
    } catch (error) {
      console.error('Error saving waste:', error);
      showToast('Error al guardar', 'error');
    }
  };

  const handleWasteDelete = (id: string) => {
    setConfirmModal({
      isOpen: true,
      title: 'Eliminar Merma Estandarizada',
      message: '¿Estás seguro de eliminar este registro?',
      onConfirm: async () => {
        try {
          await deleteDoc(doc(db, 'standard_wastes', id));
          showToast('Merma eliminada', 'success');
        } catch (error) {
          console.error('Error deleting waste:', error);
          showToast('Error al eliminar', 'error');
        }
      }
    });
  };

  const openWasteEdit = (waste: any) => {
    setWasteFormData({
      item: waste.item,
      percentage: waste.percentage,
      notes: waste.notes || ''
    });
    setEditingWasteId(waste.id);
    setIsWasteModalOpen(true);
  };

  const filteredIngredients = ingredients.filter(i => 
    i.nameES.toLowerCase().includes(search.toLowerCase()) || 
    i.nameEN?.toLowerCase().includes(search.toLowerCase())
  );

  // Calcular paginación
  const totalPages = Math.ceil(filteredIngredients.length / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const paginatedIngredients = filteredIngredients.slice(startIndex, startIndex + itemsPerPage);

  // Resetear a la página 1 cuando se busca
  React.useEffect(() => {
    setCurrentPage(1);
  }, [search]);

  return (
    <div className="min-h-full p-8">
      <div className="max-w-6xl mx-auto">
      <ConfirmModal
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        message={confirmModal.message}
        onConfirm={confirmModal.onConfirm}
        onCancel={() => setConfirmModal({ ...confirmModal, isOpen: false })}
        isDestructive={confirmModal.isDestructive}
      />
      <ImportCatalogModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
      />
      <InvoicePriceUpdateModal
        isOpen={isInvoiceModalOpen}
        onClose={() => setIsInvoiceModalOpen(false)}
      />
      <div className="flex flex-col lg:flex-row lg:justify-between lg:items-end gap-4 mb-8">
        <div>
          <h1 className="text-4xl font-black text-transparent bg-clip-text bg-gradient-to-r from-teal-600 to-emerald-500 tracking-tight mb-2">Ingredientes</h1>
          <p className="text-stone-500 text-lg">Gestiona el listado de ingredientes, proveedores y sus costes.</p>
        </div>
        <div className="flex flex-wrap gap-2.5">
          {activeTab === 'ingredients' && selectedIds.size > 0 && canManageIngredients && (
            <button
              onClick={handleBulkDelete}
              className="bg-red-50 hover:bg-red-100 text-red-600 px-4 py-2.5 rounded-xl font-medium transition-colors flex items-center gap-2 border border-red-200"
            >
              <Trash2 size={18} />
              Eliminar ({selectedIds.size})
            </button>
          )}
          {activeTab === 'ingredients' ? (
            <div className="flex flex-wrap items-center gap-2">
              {canUpdateFromInvoice && (
                <button
                  onClick={() => setIsInvoiceModalOpen(true)}
                  className="bg-gradient-to-r from-teal-600 to-emerald-600 hover:from-teal-700 hover:to-emerald-700 text-white px-4 py-2.5 rounded-xl font-semibold transition-all flex items-center gap-2 shadow-sm"
                  title="Subir factura (foto o PDF) para actualizar precios automáticamente"
                >
                  <Receipt size={19} />
                  <span>Actualizar con Factura</span>
                </button>
              )}
              {canManageIngredients && (
                <>
                  <button
                    onClick={() => setIsImportModalOpen(true)}
                    className="bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 px-4 py-2.5 rounded-xl font-medium transition-colors flex items-center gap-2 shadow-xs"
                    title="Importar catálogo completo o pegar tabla Excel"
                  >
                    <FileSpreadsheet size={19} className="text-emerald-600" />
                    <span>Importar Catálogo (447)</span>
                  </button>
                  <button
                    onClick={() => { resetForm(); setIsModalOpen(true); }}
                    className="bg-teal-600 hover:bg-teal-700 text-white px-4 py-2.5 rounded-xl font-medium transition-colors flex items-center gap-2"
                  >
                    <Plus size={19} />
                    Nuevo Ingrediente
                  </button>
                </>
              )}
            </div>
          ) : (
            canManageIngredients && (
              <button
                onClick={() => {
                  setWasteFormData({ item: '', percentage: '', notes: '' });
                  setEditingWasteId(null);
                  setIsWasteModalOpen(true);
                }}
                className="bg-teal-600 hover:bg-teal-700 text-white px-5 py-2.5 rounded-xl font-medium transition-colors flex items-center gap-2"
              >
                <Plus size={20} />
                Nueva Merma
              </button>
            )
          )}
        </div>
      </div>

      <div className="flex gap-4 border-b border-stone-200 mb-6">
        <button
          onClick={() => setActiveTab('ingredients')}
          className={`pb-3 px-1 font-medium text-sm transition-colors relative ${
            activeTab === 'ingredients' ? 'text-teal-600' : 'text-stone-500 hover:text-stone-700'
          }`}
        >
          Ingredientes
          {activeTab === 'ingredients' && (
            <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-teal-600 rounded-t-full" />
          )}
        </button>
        <button
          onClick={() => setActiveTab('wastes')}
          className={`pb-3 px-1 font-medium text-sm transition-colors relative ${
            activeTab === 'wastes' ? 'text-teal-600' : 'text-stone-500 hover:text-stone-700'
          }`}
        >
          Mermas Estandarizadas
          {activeTab === 'wastes' && (
            <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-teal-600 rounded-t-full" />
          )}
        </button>
      </div>

      {activeTab === 'ingredients' ? (
        <div className="bg-white rounded-2xl shadow-sm border border-stone-200 overflow-hidden">
          <div className="p-4 border-b border-stone-200 bg-stone-50/50">
          <div className="relative max-w-md">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" size={20} />
            <input
              type="text"
              placeholder="Buscar ingredientes..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-10 pr-4 py-2 bg-white border border-stone-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-stone-50 border-b border-stone-200">
              <th className="px-6 py-4 w-10">
                <button 
                  onClick={toggleSelectAll}
                  className="text-stone-400 hover:text-teal-600 transition-colors"
                >
                  {selectedIds.size === paginatedIngredients.length && paginatedIngredients.length > 0 ? (
                    <CheckSquare size={20} className="text-teal-600" />
                  ) : (
                    <Square size={20} />
                  )}
                </button>
              </th>
              <th className="px-6 py-4 text-sm font-semibold text-stone-900">Nombre</th>
              <th className="px-6 py-4 text-sm font-semibold text-stone-900">Proveedor activo</th>
              <th className="px-6 py-4 text-sm font-semibold text-stone-900">Alérgenos</th>
              <th className="px-6 py-4 text-sm font-semibold text-stone-900">Usado en</th>
              <th className="px-6 py-4 text-sm font-semibold text-stone-900">Coste Real / Unidad</th>
              <th className="px-6 py-4 text-sm font-semibold text-stone-900 text-right">Acciones</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-200">
            {paginatedIngredients.map((ing) => {
              const linkedProviders = getEffectiveProviderPrices(ing);
              const hasMultipleProviders = linkedProviders.length > 1;
              return (
              <tr key={ing.id} className={`hover:bg-stone-50 transition-colors ${selectedIds.has(ing.id) ? 'bg-teal-50/30' : ''}`}>
                <td className="px-6 py-2">
                  <button 
                    onClick={() => toggleSelect(ing.id)}
                    className="text-stone-400 hover:text-teal-600 transition-colors"
                  >
                    {selectedIds.has(ing.id) ? (
                      <CheckSquare size={20} className="text-teal-600" />
                    ) : (
                      <Square size={20} />
                    )}
                  </button>
                </td>
                <td className="px-6 py-2">
                  <div className="text-sm text-stone-900 font-medium">{ing.nameES}</div>
                  {ing.purchaseFormat && (
                    <div className="text-[11px] text-stone-400 truncate max-w-[200px]" title={ing.purchaseFormat}>
                      {ing.purchaseFormat}
                    </div>
                  )}
                </td>
                <td className="px-6 py-2">
                  <div className="space-y-1 min-w-[165px]">
                    <select
                      value={ing.provider || ''}
                      disabled={!canUpdateFromInvoice}
                      onChange={(e) => handleQuickSwitchProvider(ing, e.target.value)}
                      className="w-full px-2 py-1 text-sm bg-transparent border border-transparent hover:border-stone-200 focus:border-teal-500 focus:bg-white rounded transition-colors disabled:opacity-70"
                    >
                      <option value="">-</option>
                      {/* Incluir proveedores vinculados en el ingrediente aunque no estén aún en la colección providers */}
                      {linkedProviders
                        .filter(lp => !providers.some(p => normalizeText(p.name) === normalizeText(lp.providerName)))
                        .map(lp => (
                          <option key={`lp-${lp.providerName}`} value={lp.providerName}>
                            {lp.providerName} ({lp.netPrice.toFixed(2)} €)
                          </option>
                        ))}
                      {providers.map(p => {
                        const matchedPrice = linkedProviders.find(
                          lp => normalizeText(lp.providerName) === normalizeText(p.name)
                        );
                        return (
                          <option key={p.id} value={p.name}>
                            {p.name}{matchedPrice ? ` (${matchedPrice.netPrice.toFixed(2)} €)` : ''}
                          </option>
                        );
                      })}
                    </select>
                    {hasMultipleProviders && (
                      <div className="flex flex-wrap items-center gap-1 px-2">
                        <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-teal-50 text-teal-700 border border-teal-200">
                          {linkedProviders.length} proveedores
                        </span>
                        {linkedProviders
                          .filter(lp => normalizeText(lp.providerName) !== normalizeText(ing.provider || ''))
                          .slice(0, 2)
                          .map(alt => (
                            <button
                              key={alt.providerName}
                              type="button"
                              disabled={!canUpdateFromInvoice}
                              onClick={() => handleQuickSwitchProvider(ing, alt.providerName)}
                              className="text-[10px] px-1.5 py-0.5 rounded bg-stone-100 hover:bg-teal-100 text-stone-600 hover:text-teal-800 transition-colors truncate max-w-[130px] disabled:opacity-60"
                              title={`Cambiar a ${alt.providerName}: ${alt.netPrice.toFixed(2)} €/${ing.unit}`}
                            >
                              {alt.providerName}: {alt.netPrice.toFixed(2)}€
                            </button>
                          ))}
                      </div>
                    )}
                  </div>
                </td>
                <td className="px-6 py-2">
                  <div className="flex flex-wrap gap-1">
                    {ing.allergens && ing.allergens.length > 0 ? (
                      Array.from(new Set(ing.allergens)).map((a, idx) => {
                        const allergen = ALLERGENS.find(al => al.id === a || al.name.toLowerCase() === a.toLowerCase());
                        return allergen ? (
                          <span key={`${a}-${idx}`} title={allergen.name} className="text-lg">{allergen.icon}</span>
                        ) : null;
                      })
                    ) : (
                      <span className="text-xs text-stone-400">Ninguno</span>
                    )}
                  </div>
                </td>
                <td className="px-6 py-2">
                  <div className="flex flex-wrap gap-1 max-w-[250px]">
                    {ingredientUsage[ing.id] && ingredientUsage[ing.id].length > 0 ? (
                      ingredientUsage[ing.id].map(recipe => (
                        <Link
                          key={recipe.id}
                          to={`${recipe.type === 'elaborado' ? '/elaborados' : '/recipes'}?edit=${recipe.id}`}
                          className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium bg-teal-50 text-teal-700 border border-teal-100 hover:bg-teal-100 transition-colors truncate max-w-full"
                          title={`Editar receta: ${recipe.nameES}`}
                        >
                          {recipe.nameES}
                        </Link>
                      ))
                    ) : (
                      <span className="text-[10px] text-stone-400 italic">Sin usar</span>
                    )}
                  </div>
                </td>
                <td className="px-6 py-2">
                  <div className="flex flex-col gap-0.5">
                    <div className="flex items-center">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={ing.purchasePrice ?? ing.costPerUnit}
                        disabled={!canManageIngredients}
                        onChange={async (e) => {
                          const newPrice = Number(e.target.value) || 0;
                          const nowIso = new Date().toISOString();
                          let updatedIng: Ingredient;
                          if (ing.provider && ing.provider.trim()) {
                            updatedIng = upsertIngredientProviderPrice(ing, {
                              providerName: ing.provider,
                              netPrice: newPrice,
                              setAsActive: true,
                              updatedAt: nowIso
                            }).updatedIngredient;
                          } else {
                            updatedIng = {
                              ...ing,
                              purchasePrice: newPrice,
                              costPerUnit: calculateRealCostWithWaste(newPrice, ing.wastePercentage),
                              updatedAt: nowIso
                            };
                          }
                          await setDoc(doc(db, 'ingredients', ing.id), sanitizeIngredientForFirestore(updatedIng));
                          await recalculateDependentCosts(updatedIng);
                        }}
                        onFocus={e => e.target.select()}
                        className="w-16 px-1 py-0.5 text-sm font-bold bg-transparent border border-transparent hover:border-stone-200 focus:border-teal-500 focus:bg-white rounded transition-colors text-right disabled:opacity-50"
                      />
                      <span className="text-sm font-bold text-stone-900">€/{ing.unit}</span>
                    </div>
                    <div className="flex items-center text-xs">
                      <span className="text-stone-500 w-12">Merma:</span>
                      <input
                        type="number"
                        step="1"
                        min="0"
                        max="99"
                        value={ing.wastePercentage || 0}
                        disabled={!canManageIngredients}
                        onChange={async (e) => {
                          const newWaste = Number(e.target.value) || 0;
                          const safeWaste = Math.min(Math.max(newWaste, 0), 99);
                          const price = ing.purchasePrice ?? ing.costPerUnit;
                          const newCost = calculateRealCostWithWaste(price, safeWaste);
                          const updatedIng: Ingredient = {
                            ...ing,
                            wastePercentage: safeWaste,
                            costPerUnit: newCost,
                            updatedAt: new Date().toISOString()
                          };
                          await setDoc(doc(db, 'ingredients', ing.id), sanitizeIngredientForFirestore(updatedIng));
                          await recalculateDependentCosts(updatedIng);
                        }}
                        onFocus={e => e.target.select()}
                        className="w-10 px-1 py-0 text-xs bg-transparent border border-transparent hover:border-stone-200 focus:border-teal-500 focus:bg-white rounded transition-colors text-orange-600 text-right disabled:opacity-50"
                      />
                      <span className="text-orange-600">%</span>
                    </div>
                    <div className="text-xs text-teal-600 font-medium pt-0.5 border-t border-stone-100 mt-0.5">
                      Coste real: {ing.costPerUnit.toFixed(2)} €
                    </div>
                  </div>
                </td>
                <td className="px-6 py-2 text-sm text-right">
                  <div className="flex items-center justify-end gap-2">
                    {canManageIngredients && (
                      <button
                        onClick={() => openEdit(ing)}
                        className="text-stone-400 hover:text-teal-600 p-2 hover:bg-teal-50 rounded-lg transition-colors"
                        title="Editar"
                      >
                        <Edit2 size={18} />
                      </button>
                    )}
                    {canManageIngredients && (
                      <button
                        onClick={() => handleDelete(ing.id)}
                        className="text-stone-400 hover:text-red-600 p-2 hover:bg-red-50 rounded-lg transition-colors"
                        title="Eliminar"
                      >
                        <Trash2 size={18} />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
              );
            })}
            {paginatedIngredients.length === 0 && (
              <tr>
                <td colSpan={7} className="px-6 py-12 text-center text-stone-500">
                  No se encontraron ingredientes.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>

        {/* Controles de paginación */}
        {totalPages > 1 && (
          <div className="px-6 py-4 border-t border-stone-200 bg-stone-50 flex items-center justify-between">
            <div className="text-sm text-stone-500">
              Mostrando <span className="font-medium">{startIndex + 1}</span> a <span className="font-medium">{Math.min(startIndex + itemsPerPage, filteredIngredients.length)}</span> de <span className="font-medium">{filteredIngredients.length}</span> ingredientes
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
                disabled={currentPage === 1}
                className="p-2 rounded-lg border border-stone-200 bg-white text-stone-600 hover:bg-stone-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <ChevronLeft size={20} />
              </button>
              <div className="flex items-center gap-1">
                {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
                  // Lógica para mostrar páginas cercanas a la actual
                  let pageNum = i + 1;
                  if (totalPages > 5) {
                    if (currentPage > 3) {
                      pageNum = currentPage - 2 + i;
                    }
                    if (currentPage > totalPages - 2) {
                      pageNum = totalPages - 4 + i;
                    }
                  }
                  
                  return (
                    <button
                      key={pageNum}
                      onClick={() => setCurrentPage(pageNum)}
                      className={`w-8 h-8 rounded-lg text-sm font-medium transition-colors ${
                        currentPage === pageNum
                          ? 'bg-teal-600 text-white border border-teal-600'
                          : 'bg-white text-stone-600 border border-stone-200 hover:bg-stone-50'
                      }`}
                    >
                      {pageNum}
                    </button>
                  );
                })}
              </div>
              <button
                onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))}
                disabled={currentPage === totalPages}
                className="p-2 rounded-lg border border-stone-200 bg-white text-stone-600 hover:bg-stone-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                <ChevronRight size={20} />
              </button>
            </div>
          </div>
        )}
      </div>
      ) : (
        <div className="bg-white rounded-2xl shadow-sm border border-stone-200 overflow-hidden">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-stone-50 border-b border-stone-200">
                <th className="px-6 py-4 text-sm font-semibold text-stone-900">Ingrediente / Categoría</th>
                <th className="px-6 py-4 text-sm font-semibold text-stone-900">Merma (%)</th>
                <th className="px-6 py-4 text-sm font-semibold text-stone-900">Notas</th>
                <th className="px-6 py-4 text-sm font-semibold text-stone-900 text-right">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200">
              {standardWastes.map((waste) => (
                <tr key={waste.id} className="hover:bg-stone-50 transition-colors">
                  <td className="px-6 py-4">
                    <div className="text-sm text-stone-900 font-medium">{waste.item}</div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-sm text-orange-600 font-medium">{waste.percentage}%</div>
                  </td>
                  <td className="px-6 py-4">
                    <div className="text-sm text-stone-500">{waste.notes || '-'}</div>
                  </td>
                  <td className="px-6 py-4 text-sm text-right">
                    <div className="flex items-center justify-end gap-2">
                      <button
                        onClick={() => openWasteEdit(waste)}
                        className="text-stone-400 hover:text-teal-600 p-2 hover:bg-teal-50 rounded-lg transition-colors"
                        title="Editar"
                      >
                        <Edit2 size={18} />
                      </button>
                      {(isAdmin || isKaled || isGastos) && (
                        <button
                          onClick={() => handleWasteDelete(waste.id)}
                          className="text-stone-400 hover:text-red-600 p-2 hover:bg-red-50 rounded-lg transition-colors"
                          title="Eliminar"
                        >
                          <Trash2 size={18} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {standardWastes.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-6 py-12 text-center text-stone-500">
                    No hay mermas estandarizadas registradas.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* Modal Form */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] flex flex-col">
            <div className="p-6 border-b border-stone-200/50">
              <h2 className="text-xl font-bold text-stone-900">
                {editingId ? 'Editar Ingrediente' : 'Nuevo Ingrediente'}
              </h2>
            </div>
            <div className="p-6 overflow-y-auto flex-1">
              <form id="ingredient-form" onSubmit={handleSubmit} className="space-y-6">
                <div className="grid grid-cols-1 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-stone-700 mb-1">Nombre *</label>
                    <input
                      type="text"
                      required
                      value={formData.nameES}
                      onChange={e => setFormData({...formData, nameES: e.target.value})}
                      className="w-full px-4 py-2 bg-stone-50 border border-stone-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-stone-700 mb-1">Proveedor activo (referencia en escandallos)</label>
                    <input
                      type="text"
                      list="providers-list"
                      value={formData.provider}
                      onChange={e => setFormData({...formData, provider: e.target.value})}
                      placeholder="Busca o escribe un nuevo proveedor..."
                      className="w-full px-4 py-2 bg-stone-50 border border-stone-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500"
                    />
                    <datalist id="providers-list">
                      {providers.map(p => (
                        <option key={p.id} value={p.name} />
                      ))}
                    </datalist>
                  </div>

                  {/* Lista multi-proveedor registrada en este ingrediente */}
                  {formProviderPrices.length > 0 && (
                    <div className="bg-stone-50 rounded-xl border border-stone-200 p-3.5 space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-stone-700 flex items-center gap-1.5">
                          <Building2 size={14} className="text-teal-600" />
                          Precios por proveedor ({formProviderPrices.length})
                        </span>
                        <span className="text-[11px] text-stone-400">Neto sin impuestos</span>
                      </div>
                      <div className="space-y-1.5">
                        {formProviderPrices.map(pp => {
                          const isActive = normalizeText(pp.providerName) === normalizeText(formData.provider);
                          const formattedDate = pp.updatedAt
                            ? new Date(pp.updatedAt).toLocaleDateString('es-ES')
                            : '';
                          return (
                            <div
                              key={pp.providerName}
                              className={`flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg border text-xs ${
                                isActive
                                  ? 'bg-teal-50/70 border-teal-300 text-teal-950'
                                  : 'bg-white border-stone-200 text-stone-700'
                              }`}
                            >
                              <div className="min-w-0">
                                <div className="font-semibold flex items-center gap-1.5">
                                  <span>{pp.providerName}</span>
                                  {isActive && (
                                    <span className="inline-flex items-center gap-0.5 text-[10px] font-bold px-1.5 py-0.5 rounded bg-teal-600 text-white">
                                      <CheckCircle2 size={10} />
                                      Activo
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-stone-500">
                                  {pp.purchaseFormat ? `${pp.purchaseFormat} · ` : ''}
                                  Actualizado: {formattedDate || '-'}
                                </div>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="font-bold text-sm text-stone-900">
                                  {Number(pp.netPrice).toFixed(2)} €/{formData.unit}
                                </span>
                                {!isActive && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setFormData(prev => ({
                                        ...prev,
                                        provider: pp.providerName,
                                        purchasePrice: pp.netPrice,
                                        purchaseFormat: pp.purchaseFormat || prev.purchaseFormat
                                      }))
                                    }
                                    className="px-2 py-1 rounded-md bg-teal-600 hover:bg-teal-700 text-white font-semibold text-[11px] transition-colors"
                                  >
                                    Activar
                                  </button>
                                )}
                                {formProviderPrices.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setFormProviderPrices(prev =>
                                        prev.filter(item => normalizeText(item.providerName) !== normalizeText(pp.providerName))
                                      )
                                    }
                                    className="p-1 text-stone-400 hover:text-red-600 rounded"
                                    title="Desvincular este proveedor"
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div className="bg-stone-50 p-4 rounded-xl border border-stone-200 space-y-4">
                  <h3 className="text-sm font-semibold text-stone-900">Formato de compra (Opcional)</h3>
                  <p className="text-xs text-stone-500">Si compras por paquetes o unidades pero quieres usarlo por Kg/L, rellena esto para calcular el precio automáticamente.</p>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div>
                      <label className="block text-xs font-medium text-stone-700 mb-1">Formato</label>
                      <input
                        type="text"
                        value={formData.purchaseFormat}
                        onChange={e => setFormData({...formData, purchaseFormat: e.target.value})}
                        placeholder="Ej. Paquete de cilantro"
                        className="w-full px-3 py-2 bg-white border border-stone-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-stone-700 mb-1">
                        {formData.unit === 'ud' ? 'Unidades por formato' : `Peso del formato (${formData.unit})`}
                      </label>
                      <input
                        type="number"
                        step="0.001"
                        min="0"
                        value={formData.weightPerUnit}
                        onChange={e => {
                          const newWeight = e.target.value;
                          setFormData(prev => {
                            const newFormData = {...prev, weightPerUnit: newWeight};
                            const formatPriceNum = Number(prev.formatPrice) || 0;
                            const weightPerUnitNum = Number(newWeight) || 0;
                            if (formatPriceNum > 0 && weightPerUnitNum > 0) {
                              newFormData.purchasePrice = (formatPriceNum / weightPerUnitNum).toFixed(3);
                            }
                            return newFormData;
                          });
                        }}
                        onFocus={e => e.target.select()}
                        className="w-full px-3 py-2 bg-white border border-stone-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-stone-700 mb-1">Precio del formato (€)</label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={formData.formatPrice}
                        onChange={e => {
                          const newFormatPrice = e.target.value;
                          setFormData(prev => {
                            const newFormData = {...prev, formatPrice: newFormatPrice};
                            const formatPriceNum = Number(newFormatPrice) || 0;
                            const weightPerUnitNum = Number(prev.weightPerUnit) || 0;
                            if (formatPriceNum > 0 && weightPerUnitNum > 0) {
                              newFormData.purchasePrice = (formatPriceNum / weightPerUnitNum).toFixed(3);
                            }
                            return newFormData;
                          });
                        }}
                        onFocus={e => e.target.select()}
                        className="w-full px-3 py-2 bg-white border border-stone-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500 text-sm"
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-stone-700 mb-1">Unidad base *</label>
                    <select
                      value={formData.unit}
                      onChange={e => setFormData({...formData, unit: e.target.value as any})}
                      className="w-full px-4 py-2 bg-stone-50 border border-stone-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500"
                    >
                      <option value="kg">Kilogramo (kg)</option>
                      <option value="L">Litro (L)</option>
                      <option value="ud">Unidad (ud)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-stone-700 mb-1">Precio Compra (€ por {formData.unit}) *</label>
                    <input
                      type="number"
                      step="0.001"
                      min="0"
                      required
                      value={formData.purchasePrice}
                      onChange={e => setFormData({...formData, purchasePrice: e.target.value})}
                      onFocus={e => e.target.select()}
                      className="w-full px-4 py-2 bg-stone-50 border border-stone-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-sm font-medium text-stone-700">% Merma</label>
                      <div className="relative group">
                        <button
                          type="button"
                          className="text-teal-600 hover:text-teal-700 text-xs font-medium"
                        >
                          Consultar
                        </button>
                        <div className="absolute right-0 top-full mt-1 w-64 bg-white rounded-xl shadow-lg border border-stone-200 p-2 hidden group-hover:block z-10">
                          <div className="text-xs font-semibold text-stone-500 mb-2 px-2">Mermas Estandarizadas</div>
                          <div className="max-h-48 overflow-y-auto">
                            {standardWastes.map(waste => (
                              <button
                                key={waste.id}
                                type="button"
                                onClick={() => setFormData({...formData, wastePercentage: waste.percentage})}
                                className="w-full text-left px-2 py-1.5 hover:bg-stone-50 rounded-lg text-sm flex justify-between items-center"
                              >
                                <span className="text-stone-700 truncate pr-2">{waste.item}</span>
                                <span className="text-orange-600 font-medium">{waste.percentage}%</span>
                              </button>
                            ))}
                            {standardWastes.length === 0 && (
                              <div className="px-2 py-2 text-xs text-stone-400">No hay mermas registradas</div>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                    <input
                      type="number"
                      step="1"
                      min="0"
                      max="99"
                      value={formData.wastePercentage}
                      onChange={e => setFormData({...formData, wastePercentage: e.target.value})}
                      onFocus={e => e.target.select()}
                      className="w-full px-4 py-2 bg-stone-50 border border-stone-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500"
                    />
                  </div>
                </div>

                {/* Real cost preview */}
                <div className="bg-teal-50 p-4 rounded-xl border border-teal-100 flex items-center gap-3">
                  <AlertCircle className="text-teal-600" size={20} />
                  <div className="text-sm text-teal-800">
                    Coste real por <strong>1 {formData.unit}</strong> (aplicando merma): 
                    <span className="font-bold ml-2 text-lg">
                      {((Number(formData.purchasePrice) || 0) / (1 - (Math.min(Math.max(Number(formData.wastePercentage) || 0, 0), 99) / 100))).toFixed(2)} €
                    </span>
                  </div>
                </div>

                <div>
                  <label className="block text-sm font-medium text-stone-900 mb-3">Alérgenos</label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    {ALLERGENS.map(allergen => (
                      <label key={allergen.id} className="flex items-center gap-2 p-2 rounded-lg border border-stone-200 hover:bg-stone-50 cursor-pointer transition-colors">
                        <input
                          type="checkbox"
                          checked={formData.allergens.includes(allergen.id)}
                          onChange={() => toggleAllergen(allergen.id)}
                          className="w-4 h-4 text-teal-600 rounded border-stone-300 focus:ring-teal-500"
                        />
                        <span className="text-lg" title={allergen.name}>{allergen.icon}</span>
                        <span className="text-sm text-stone-700">{allergen.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </form>
            </div>
            <div className="p-6 border-t border-stone-200/50 flex gap-3 justify-end rounded-b-2xl bg-stone-50">
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                className="px-5 py-2.5 text-stone-600 hover:bg-stone-200/50 rounded-xl font-medium transition-colors"
              >
                Cancelar
              </button>
              <button
                type="submit"
                form="ingredient-form"
                className="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-medium transition-colors"
              >
                Guardar
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Waste Modal */}
      {isWasteModalOpen && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md overflow-hidden">
            <div className="p-6 border-b border-stone-200">
              <h2 className="text-xl font-bold text-stone-900">
                {editingWasteId ? 'Editar Merma Estandarizada' : 'Nueva Merma Estandarizada'}
              </h2>
            </div>
            <div className="p-6">
              <form id="waste-form" onSubmit={handleWasteSubmit} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-stone-700 mb-1">Ingrediente / Familia *</label>
                  <input
                    type="text"
                    required
                    value={wasteFormData.item}
                    onChange={e => setWasteFormData({...wasteFormData, item: e.target.value})}
                    className="w-full px-4 py-2 bg-stone-50 border border-stone-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500"
                    placeholder="Ej. Pescado blanco, Patatas..."
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-stone-700 mb-1">% de Merma *</label>
                  <input
                    type="number"
                    required
                    step="1"
                    min="0"
                    max="99"
                    value={wasteFormData.percentage}
                    onChange={e => setWasteFormData({...wasteFormData, percentage: e.target.value})}
                    className="w-full px-4 py-2 bg-stone-50 border border-stone-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-stone-700 mb-1">Notas (Opcional)</label>
                  <textarea
                    value={wasteFormData.notes}
                    onChange={e => setWasteFormData({...wasteFormData, notes: e.target.value})}
                    className="w-full px-4 py-2 bg-stone-50 border border-stone-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 resize-none h-24"
                    placeholder="Detalles sobre cómo se calculó esta merma..."
                  />
                </div>
              </form>
            </div>
            <div className="p-6 border-t border-stone-200 bg-stone-50 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setIsWasteModalOpen(false)}
                className="px-5 py-2.5 text-stone-600 hover:bg-stone-200 rounded-xl font-medium transition-colors"
              >
                Cancelar
              </button>
              <button
                type="submit"
                form="waste-form"
                className="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-medium transition-colors"
              >
                Guardar
              </button>
            </div>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
