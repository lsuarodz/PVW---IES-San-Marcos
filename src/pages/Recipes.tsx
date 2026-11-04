import React, { useState, useRef, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { collection, doc, setDoc, deleteDoc, updateDoc } from 'firebase/firestore';
import { ref, uploadBytes, getDownloadURL } from 'firebase/storage';
import { db, storage, handleFirestoreError, OperationType } from '../firebase';
import { useAuth } from '../context/AuthContext';
import { useData } from '../context/DataContext';
import { useToast } from '../context/ToastContext';
import { Plus, Trash2, Edit2, Search, BookOpen, Printer, ChevronLeft, ChevronRight, Camera, Scale, Sparkles, X } from 'lucide-react';
import { ALLERGENS } from '../constants/allergens';
import { getGroupColor } from '../utils/groupColors';
import CreateIngredientModal from '../components/CreateIngredientModal';
import CreateElaboradoModal from '../components/CreateElaboradoModal';
import ImportRecipeModal from '../components/ImportRecipeModal';
import ConfirmModal from '../components/ConfirmModal';
import IngredientSelect from '../components/IngredientSelect';
import RecipePrintModal, { RecipePrintMode } from '../components/RecipePrintModal';
import { generatePDF } from '../utils/pdf';
import { calculateRecipeTotalCost, getRecipeAllergens, calculateRecipeTotalWeightKg, getRecipeUnitWeightDisplay } from '../utils/calculations';
import { canViewItem } from '../utils/visibility';
import { Recipe, RecipeIngredient, Ingredient } from '../types';

import { RecipeIngredientInput } from '../components/RecipeIngredientInput';

// Helpers to encode/decode step duration
const parseStepStr = (stepStr: string) => {
  if (!stepStr) return { minutes: 0, seconds: 0, text: '' };
  if (stepStr.includes('|||')) {
    const parts = stepStr.split('|||');
    const durationPart = parts[0] || '00:00';
    const textPart = parts.slice(1).join('|||');
    const [mStr, sStr] = durationPart.split(':');
    const minutes = parseInt(mStr, 10) || 0;
    const seconds = parseInt(sStr, 10) || 0;
    return { minutes, seconds, text: textPart };
  }
  return { minutes: 0, seconds: 0, text: stepStr };
};

const formatStepStr = (minutes: number, seconds: number, text: string) => {
  const m = String(minutes || 0).padStart(2, '0');
  const s = String(seconds || 0).padStart(2, '0');
  return `${m}:${s}|||${text}`;
};

const formatSecondsToMinSec = (totalSecs: number) => {
  const m = Math.floor(totalSecs / 60);
  const s = totalSecs % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

export default function Recipes({ type = 'plato' }: { type?: 'elaborado' | 'plato' | 'bebida' }) {
  const [searchParams, setSearchParams] = useSearchParams();
  // Obtenemos el usuario actual para verificar sus permisos
  const { appUser, actualAppUser, viewAsStudent, commissionMode } = useAuth();
  // Verificamos si el usuario tiene rol de administrador o docente
  const isAdmin = appUser?.role === 'admin' || appUser?.role === 'docente';
  // Verificamos si el usuario es el administrador principal
  const isSuperAdmin = appUser?.role === 'admin';
  const { showToast } = useToast();
  
  // Estados para almacenar los datos de la base de datos
  const { recipes, ingredients, menus, settings, users } = useData();
  
  // Filtrar recetas por tipo (las que no tienen tipo se consideran 'plato')
  const filteredByType = recipes.filter(r => type === 'plato' ? (!r.type || r.type === 'plato') : r.type === type);
  
  // Estado para el buscador, paginación y filtro de grupos
  const [search, setSearch] = useState('');
  const [selectedLetter, setSelectedLetter] = useState('todas');
  const [selectedDishId, setSelectedDishId] = useState<string>('todos');
  const [currentPage, setCurrentPage] = useState(1);
  const [viewOtherGroups, setViewOtherGroups] = useState(false);
  const [selectedGroup, setSelectedGroup] = useState<string>('todos');
  const itemsPerPage = 30;

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const isKaled = (appUser?.name?.toLowerCase().includes('kaled') || appUser?.email?.toLowerCase().includes('kaled')) && commissionMode;
  
  // Estados para controlar la visibilidad de los modales
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [isIngredientModalOpen, setIsIngredientModalOpen] = useState(false);
  const [isElaboradoModalOpen, setIsElaboradoModalOpen] = useState(false);
  const [editingIngredientId, setEditingIngredientId] = useState<string | null>(null);
  const [newlyAddedIndex, setNewlyAddedIndex] = useState<number | null>(null);
  const [focusedNetIndex, setFocusedNetIndex] = useState<number | null>(null);
  const [newlyAddedStepIndex, setNewlyAddedStepIndex] = useState<number | null>(null);
  
  // Estado para saber si estamos editando un escandallo existente
  const [editingId, setEditingId] = useState<string | null>(null);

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

  // Estados para la evaluación
  const [evaluateModal, setEvaluateModal] = useState<{
    isOpen: boolean;
    recipeId: string | null;
    score: number;
    feedback: string;
  }>({
    isOpen: false,
    recipeId: null,
    score: 0,
    feedback: ''
  });
  
  // Referencias y estados para la funcionalidad de impresión a PDF
  const printRef = useRef<HTMLDivElement>(null);
  const [printingRecipe, setPrintingRecipe] = useState<Recipe | null>(null);
  const [isPrinting, setIsPrinting] = useState(false);
  const [printModalRecipe, setPrintModalRecipe] = useState<Recipe | null>(null);
  const [currentPrintMode, setCurrentPrintMode] = useState<RecipePrintMode>('complete');
  const [includeSubRecipesInPrint, setIncludeSubRecipesInPrint] = useState<boolean>(true);
  const [printPortions, setPrintPortions] = useState<number | null>(null);
  
  // Estado para almacenar los datos del formulario del escandallo
  const [formData, setFormData] = useState({
    type: type as 'plato' | 'elaborado' | 'bebida',
    nameES: '',
    descriptionES: '',
    portions: null as string | number | null,
    yieldQuantity: null as string | number | null,
    yieldUnit: 'kg' as 'kg' | 'L' | 'ud',
    unitWeight: null as string | number | null,
    unitWeightUnit: 'g' as 'g' | 'kg',
    steps: [] as string[],
    equipment: [] as string[],
    miseEnPlace: '',
    sustainabilityTips: [] as string[],
    workListTasks: [] as { id: string; process: string; element: string; }[],
    ingredients: [] as RecipeIngredient[],
    imageUrl: '',
    isPublic: false
  });

  const [uploadingImage, setUploadingImage] = useState(false);
  const imageFileInputRef = useRef<HTMLInputElement>(null);

  // Funciones de ayuda para permisos transversales
  const isOwner = (recipe?: Recipe | null) => {
    if (!appUser || !recipe) return false;
    if (isAdmin && !viewAsStudent) return true;
    return recipe.group === appUser.group;
  };

  const canEditField = (recipe: Recipe | null, fieldType: 'escandallo' | 'logistica' | 'sostenibilidad' | 'general' | 'tareas') => {
    if (!appUser || !recipe) return false;
    if (isAdmin && !viewAsStudent) return true;
    
    const isRecipeOwner = recipe.group === appUser.group;
    if (isRecipeOwner) return true;

    // Kaled (Jefe Gastos) tiene permisos totales sobre escandallos
    if (isKaled && fieldType === 'escandallo') return true;

    // Si no es dueño, comprobamos comisiones transversales (solo si el modo comisión está activo)
    if (!commissionMode) return false;
    
    // Cada comisión actuará solo en los miembros de su curso
    const recipeCreator = users.find(u => u.name === recipe.createdBy || u.uid === recipe.createdBy);
    const recipeCourse = recipeCreator?.course;
    if (appUser.course && recipeCourse && appUser.course !== recipeCourse) {
      return false;
    }
    
    const commission = appUser.commission?.toLowerCase();
    if (fieldType === 'escandallo' && commission === 'gastos') return true;
    if (fieldType === 'logistica' && commission === 'logística') return true;
    if (fieldType === 'sostenibilidad' && commission === 'sostenibilidad') return true;
    
    return false;
  };

  const canEditAnyPartOfRecipe = (recipe: Recipe) => {
    return isOwner(recipe) || 
           canEditField(recipe, 'escandallo') || 
           canEditField(recipe, 'logistica') || 
           canEditField(recipe, 'sostenibilidad');
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadingImage(true);
    try {
      const storageRef = ref(storage, `recipes/${Date.now()}_${file.name}`);
      await uploadBytes(storageRef, file);
      const url = await getDownloadURL(storageRef);
      setFormData({ ...formData, imageUrl: url });
      showToast('Imagen subida correctamente', 'success');
    } catch (error) {
      console.error('Error uploading image:', error);
      showToast('Error al subir la imagen', 'error');
    } finally {
      setUploadingImage(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!appUser) return;

    const id = editingId || doc(collection(db, 'recipes')).id;
    const totalCost = calculateRecipeTotalCost(formData.ingredients, ingredients, recipes);

    const existing = editingId ? recipes.find(r => r.id === editingId) : null;
    
    const isElab = formData.type === 'elaborado';
    const isElabUd = isElab && formData.yieldUnit === 'ud';
    const parsedUnitWeight = isElabUd && formData.unitWeight && Number(formData.unitWeight) > 0 ? Number(formData.unitWeight) : null;
    const parsedPortions = !isElab && formData.portions && Number(formData.portions) > 0
      ? Math.round(Number(formData.portions))
      : (!isElab ? 1 : null);

    const recipeData: Record<string, any> = {
      ...formData,
      portions: parsedPortions,
      yieldQuantity: Number(formData.yieldQuantity) || null,
      yieldUnit: formData.yieldUnit || 'kg',
      unitWeight: parsedUnitWeight,
      unitWeightUnit: parsedUnitWeight ? (formData.unitWeightUnit || 'g') : null,
      ingredients: formData.ingredients.map(ri => ({ ...ri, quantity: Number(ri.quantity) || 0 })),
      nameEN: existing?.nameEN || '',
      descriptionES: formData.descriptionES !== undefined ? formData.descriptionES.trim() : (existing?.descriptionES || ''),
      descriptionEN: existing?.descriptionEN || '',
      stepsEN: existing?.stepsEN || [],
      totalCost: isNaN(totalCost) || !isFinite(totalCost) ? 0 : totalCost,
      createdBy: existing?.createdBy || appUser.name || appUser.email || 'Usuario',
      group: existing?.group !== undefined ? existing.group : (appUser.group || ''),
      score: existing?.score || null,
      feedback: existing?.feedback || '',
      createdAt: existing?.createdAt || new Date().toISOString(),
    };

    if (recipeData.score === null) delete recipeData.score;
    if (recipeData.feedback === null || recipeData.feedback === '') delete recipeData.feedback;
    if (recipeData.portions === null) delete recipeData.portions;
    if (recipeData.yieldQuantity === null || recipeData.yieldQuantity === '') delete recipeData.yieldQuantity;
    if (recipeData.unitWeight === null || recipeData.unitWeight === undefined) delete recipeData.unitWeight;
    if (recipeData.unitWeightUnit === null || recipeData.unitWeightUnit === undefined) delete recipeData.unitWeightUnit;
    if (!recipeData.imageUrl) delete recipeData.imageUrl;

    try {
      if (editingId) {
        const existing = recipes.find(r => r.id === editingId);
        if (existing && !isOwner(existing)) {
          // Actualización parcial basada en comisiones
          const patch: Record<string, any> = {};
          const commission = appUser.commission?.toLowerCase();
          
          if (commission === 'gastos' && commissionMode) {
            patch.ingredients = recipeData.ingredients;
            patch.yieldQuantity = recipeData.yieldQuantity;
            patch.yieldUnit = recipeData.yieldUnit;
            patch.portions = recipeData.portions ?? null;
            patch.unitWeight = recipeData.unitWeight ?? null;
            patch.unitWeightUnit = recipeData.unitWeightUnit ?? null;
            patch.totalCost = recipeData.totalCost;
          }
          if (commission === 'logística' && commissionMode) {
            patch.equipment = recipeData.equipment;
          }
          if (commission === 'sostenibilidad' && commissionMode) {
            patch.sustainabilityTips = recipeData.sustainabilityTips;
          }

          if (Object.keys(patch).length > 0) {
            await updateDoc(doc(db, 'recipes', editingId), patch);
          } else {
            showToast('No tienes permisos para editar esta receta', 'error');
            return;
          }
        } else {
          // Dueño o Admin: Actualización completa
          await setDoc(doc(db, 'recipes', id), recipeData);
        }
      } else {
        // Creación nueva: Siempre permitida para el grupo propio
        await setDoc(doc(db, 'recipes', id), recipeData);
      }
      
      setIsModalOpen(false);
      resetForm();
      showToast('Receta guardada correctamente', 'success');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `recipes/${id}`);
    }
  };

  const handleSubmitEvaluation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!evaluateModal.recipeId) return;

    try {
      await updateDoc(doc(db, 'recipes', evaluateModal.recipeId), {
        score: evaluateModal.score,
        feedback: evaluateModal.feedback.trim()
      });
      showToast('Evaluación guardada', 'success');
      setEvaluateModal({ isOpen: false, recipeId: null, score: 0, feedback: '' });
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `recipes/${evaluateModal.recipeId}`);
    }
  };

  const openEvaluation = (recipe: Recipe) => {
    setEvaluateModal({
      isOpen: true,
      recipeId: recipe.id,
      score: recipe.score || 0,
      feedback: recipe.feedback || ''
    });
  };

  const handleDelete = async (id: string) => {
    const isUsedInMenu = menus.some(menu => 
      menu.recipes?.includes(id)
    );

    if (isUsedInMenu) {
      setConfirmModal({
        isOpen: true,
        title: 'No se puede eliminar',
        message: 'Este escandallo se está utilizando en uno o más menús. Elimínalo primero de los menús para poder borrarlo.',
        onConfirm: () => {},
        isDestructive: false
      });
      return;
    }

    setConfirmModal({
      isOpen: true,
      title: 'Eliminar Escandallo',
      message: '¿Estás seguro de eliminar este escandallo? Esta acción no se puede deshacer.',
      onConfirm: async () => {
        try {
          await deleteDoc(doc(db, 'recipes', id));
          showToast('Receta eliminada', 'success');
        } catch (error) {
          console.error('Error deleting recipe:', error);
          showToast('Error al eliminar. Solo el tutor puede eliminar.', 'error');
        }
      }
    });
  };

  const toggleSelection = (id: string) => {
    const newSelected = new Set(selectedIds);
    if (newSelected.has(id)) {
      newSelected.delete(id);
    } else {
      newSelected.add(id);
    }
    setSelectedIds(newSelected);
  };

  const handleBulkDelete = () => {
    if (selectedIds.size === 0) return;
    
    // Check if any is used in menus
    const usedInMenus = Array.from(selectedIds).filter(id => 
      menus.some(menu => menu.recipes?.includes(id))
    );

    if (usedInMenus.length > 0) {
      setConfirmModal({
        isOpen: true,
        title: 'No se pueden eliminar',
        message: 'Algunos de los elementos seleccionados se están utilizando en uno o más menús. Elimínalos primero de los menús para poder borrarlos.',
        onConfirm: () => {},
        isDestructive: false
      });
      return;
    }

    setConfirmModal({
      isOpen: true,
      title: `Eliminar ${selectedIds.size} elementos`,
      message: `¿Estás seguro de eliminar los ${selectedIds.size} elementos seleccionados? Esta acción no se puede deshacer.`,
      onConfirm: async () => {
        try {
          // Firebase doesn't have bulk delete client-side without batch, but we can do a simple loop since the list isn't huge. Or we can import writeBatch.
          // For simplicity we will loop.
          for (const id of Array.from(selectedIds)) {
            await deleteDoc(doc(db, 'recipes', id));
          }
          setSelectedIds(new Set());
          showToast(`${selectedIds.size} elementos eliminados`, 'success');
        } catch (error) {
          console.error('Error deleting recipes:', error);
          showToast('Error al eliminar. Revisa tus permisos.', 'error');
        }
      }
    });
  };

  const openEdit = (recipe: Recipe) => {
    setFormData({
      type: recipe.type || 'plato',
      nameES: recipe.nameES,
      descriptionES: recipe.descriptionES || '',
      portions: recipe.type === 'elaborado' ? null : (recipe.portions || 1),
      yieldQuantity: recipe.yieldQuantity || null,
      yieldUnit: recipe.yieldUnit as 'kg' | 'L' | 'ud' || 'kg',
      unitWeight: recipe.unitWeight ?? null,
      unitWeightUnit: recipe.unitWeightUnit || 'g',
      steps: recipe.steps || [],
      equipment: recipe.equipment || [],
      miseEnPlace: recipe.miseEnPlace || '',
      sustainabilityTips: recipe.sustainabilityTips || [],
      workListTasks: recipe.workListTasks || [],
      ingredients: recipe.ingredients,
      imageUrl: recipe.imageUrl || '',
      isPublic: recipe.isPublic || false
    });
    setEditingId(recipe.id);
    setIsModalOpen(true);
  };

  const resetForm = () => {
    setFormData({
      type: type as 'plato' | 'elaborado' | 'bebida',
      nameES: '',
      descriptionES: '',
      portions: type === 'elaborado' ? null : 1,
      yieldQuantity: null,
      yieldUnit: 'kg',
      unitWeight: null,
      unitWeightUnit: 'g',
      steps: [],
      equipment: [],
      miseEnPlace: '',
      sustainabilityTips: [],
      workListTasks: [],
      ingredients: [],
      imageUrl: '',
      isPublic: false
    });
    setEditingId(null);
    setNewlyAddedIndex(null);
    setFocusedNetIndex(null);
    setNewlyAddedStepIndex(null);
  };

  const handleApplyImportedRecipe = (imported: any) => {
    setFormData(prev => ({
      ...prev,
      nameES: imported.nameES || prev.nameES,
      type: imported.type || prev.type,
      descriptionES: imported.descriptionES || prev.descriptionES || '',
      portions: imported.type === 'elaborado' ? null : (imported.portions !== null && imported.portions !== undefined ? Number(imported.portions) : prev.portions),
      yieldQuantity: imported.type === 'elaborado' ? (imported.yieldQuantity !== null && imported.yieldQuantity !== undefined ? Number(imported.yieldQuantity) : prev.yieldQuantity) : null,
      yieldUnit: imported.yieldUnit || prev.yieldUnit || 'kg',
      unitWeight: imported.unitWeight !== undefined ? imported.unitWeight : prev.unitWeight,
      unitWeightUnit: imported.unitWeightUnit || prev.unitWeightUnit || 'g',
      steps: imported.steps && imported.steps.length > 0 ? imported.steps : prev.steps,
      equipment: imported.equipment && imported.equipment.length > 0 ? imported.equipment : prev.equipment,
      miseEnPlace: imported.miseEnPlace || prev.miseEnPlace || '',
      sustainabilityTips: imported.sustainabilityTips && imported.sustainabilityTips.length > 0 ? imported.sustainabilityTips : prev.sustainabilityTips,
      ingredients: imported.ingredients && imported.ingredients.length > 0 ? imported.ingredients : prev.ingredients,
    }));
    setIsModalOpen(true);
  };

  useEffect(() => {
    const editId = searchParams.get('edit');
    if (editId && recipes.length > 0) {
      const recipeToEdit = recipes.find(r => r.id === editId);
      if (recipeToEdit) {
        openEdit(recipeToEdit);
        // Remove the query param so it doesn't reopen on refresh
        setSearchParams({});
      }
    }
  }, [searchParams, recipes]);

  const addStep = () => {
    const nextIdx = formData.steps.length;
    setFormData({
      ...formData,
      steps: [...formData.steps, '']
    });
    setNewlyAddedStepIndex(nextIdx);
  };

  const updateStep = (index: number, value: string) => {
    const newSteps = [...formData.steps];
    newSteps[index] = value;
    setFormData({ ...formData, steps: newSteps });
  };

  const updateStepText = (index: number, text: string) => {
    const parsed = parseStepStr(formData.steps[index]);
    const formatted = formatStepStr(parsed.minutes, parsed.seconds, text);
    updateStep(index, formatted);
  };

  const updateStepMinutes = (index: number, mins: number) => {
    const parsed = parseStepStr(formData.steps[index]);
    const formatted = formatStepStr(mins, parsed.seconds, parsed.text);
    updateStep(index, formatted);
  };

  const updateStepSeconds = (index: number, secs: number) => {
    const parsed = parseStepStr(formData.steps[index]);
    const formatted = formatStepStr(parsed.minutes, secs, parsed.text);
    updateStep(index, formatted);
  };

  const removeStep = (index: number) => {
    const newSteps = formData.steps.filter((_, i) => i !== index);
    setFormData({ ...formData, steps: newSteps });
  };

  const addEquipment = () => {
    setFormData({ ...formData, equipment: [...formData.equipment, ''] });
  };

  const updateEquipment = (index: number, value: string) => {
    const newEq = [...formData.equipment];
    newEq[index] = value;
    setFormData({ ...formData, equipment: newEq });
  };

  const removeEquipment = (index: number) => {
    const newEq = formData.equipment.filter((_, i) => i !== index);
    setFormData({ ...formData, equipment: newEq });
  };

  const addTip = () => {
    setFormData({ ...formData, sustainabilityTips: [...formData.sustainabilityTips, ''] });
  };

  const updateTip = (index: number, value: string) => {
    const newTips = [...formData.sustainabilityTips];
    newTips[index] = value;
    setFormData({ ...formData, sustainabilityTips: newTips });
  };

  const removeTip = (index: number) => {
    const newTips = formData.sustainabilityTips.filter((_, i) => i !== index);
    setFormData({ ...formData, sustainabilityTips: newTips });
  };

  const addWorkListTask = () => {
    setFormData({
      ...formData,
      workListTasks: [...formData.workListTasks, { id: crypto.randomUUID(), process: 'ELABORAR', element: '' }]
    });
  };

  const updateWorkListTask = (index: number, field: 'process' | 'element', value: string) => {
    const newTasks = [...formData.workListTasks];
    newTasks[index] = { ...newTasks[index], [field]: value };
    setFormData({ ...formData, workListTasks: newTasks });
  };

  const removeWorkListTask = (index: number) => {
    const newTasks = formData.workListTasks.filter((_, i) => i !== index);
    setFormData({ ...formData, workListTasks: newTasks });
  };

  const addIngredientToRecipe = () => {
    const nextIdx = formData.ingredients.length;
    setFormData({
      ...formData,
      ingredients: [...formData.ingredients, { ingredientId: '', quantity: 0, itemType: 'ingredient' }]
    });
    setNewlyAddedIndex(nextIdx);
  };

  const addElaboradoToRecipe = () => {
    const nextIdx = formData.ingredients.length;
    setFormData({
      ...formData,
      ingredients: [...formData.ingredients, { ingredientId: '', quantity: 0, itemType: 'elaborado' }]
    });
    setNewlyAddedIndex(nextIdx);
  };

  const updateRecipeIngredient = (index: number, field: keyof RecipeIngredient, value: any) => {
    const newIngredients = [...formData.ingredients];
    newIngredients[index] = { ...newIngredients[index], [field]: value };
    setFormData({ ...formData, ingredients: newIngredients });
  };

  const removeRecipeIngredient = (index: number) => {
    const newIngredients = formData.ingredients.filter((_, i) => i !== index);
    setFormData({ ...formData, ingredients: newIngredients });
  };

  
  interface PrintableRecipeItem {
    recipe: Recipe;
    isSubRecipe: boolean;
    scaleFactor: number;
    originalPortions?: number | null;
    originalYield?: number | null;
    parentDishName?: string;
    parentPortions?: number | null;
  }

  const getPrintableRecipes = (
    mainRecipe: Recipe,
    includeSub = includeSubRecipesInPrint,
    targetPortions = printPortions
  ): PrintableRecipeItem[] => {
    const mainBasePortions = (mainRecipe.portions && Number(mainRecipe.portions) > 0)
      ? Number(mainRecipe.portions)
      : (mainRecipe.yieldQuantity && Number(mainRecipe.yieldQuantity) > 0 ? Number(mainRecipe.yieldQuantity) : 1);

    const actualTarget = (targetPortions !== null && targetPortions !== undefined && targetPortions > 0)
      ? targetPortions
      : mainBasePortions;

    const mainScaleFactor = mainBasePortions > 0 ? actualTarget / mainBasePortions : 1;

    const mainBaseCost = (typeof mainRecipe.totalCost === 'number' && mainRecipe.totalCost > 0)
      ? mainRecipe.totalCost
      : calculateRecipeTotalCost(mainRecipe.ingredients || [], ingredients, recipes);

    // Receta principal escalada proporcionalmente
    const scaledMain: Recipe = {
      ...mainRecipe,
      portions: mainRecipe.type === 'elaborado'
        ? (mainRecipe.portions ? actualTarget : null)
        : actualTarget,
      yieldQuantity: mainRecipe.yieldQuantity ? Number((Number(mainRecipe.yieldQuantity) * mainScaleFactor).toFixed(3)) : null,
      totalCost: Number((mainBaseCost * mainScaleFactor).toFixed(2)),
      ingredients: (mainRecipe.ingredients || []).map(ri => ({
        ...ri,
        quantity: Number((Number(ri.quantity || 0) * mainScaleFactor).toFixed(4))
      }))
    };

    const list: PrintableRecipeItem[] = [
      {
        recipe: scaledMain,
        isSubRecipe: false,
        scaleFactor: mainScaleFactor,
        originalPortions: mainRecipe.portions,
        originalYield: mainRecipe.yieldQuantity
      }
    ];

    if (includeSub && mainRecipe.type !== 'elaborado') {
      const visited = new Set<string>([mainRecipe.id]);
      interface QueueItem {
        recipeId: string;
        requiredQty: number;
        usePortions?: boolean;
        parentName: string;
        parentPortions: number;
      }

      const queue: QueueItem[] = [];
      for (const ri of scaledMain.ingredients) {
        if (ri.ingredientId && (ri.itemType === 'elaborado' || recipes.find(r => r.id === ri.ingredientId)?.type === 'elaborado')) {
          queue.push({
            recipeId: ri.ingredientId,
            requiredQty: Number(ri.quantity) || 0,
            usePortions: ri.usePortions,
            parentName: scaledMain.nameES,
            parentPortions: actualTarget
          });
        }
      }

      while (queue.length > 0) {
        const item = queue.shift();
        if (!item) continue;
        if (visited.has(item.recipeId)) continue;

        const found = recipes.find(r => r.id === item.recipeId);
        if (!found) continue;

        visited.add(item.recipeId);

        // El plato escalado necesita exactamente `item.requiredQty` de este elaborado
        const baseSubYield = item.usePortions && found.portions && Number(found.portions) > 0
          ? Number(found.portions)
          : (found.yieldQuantity && Number(found.yieldQuantity) > 0 ? Number(found.yieldQuantity) : 1);

        const subScaleFactor = baseSubYield > 0 ? item.requiredQty / baseSubYield : mainScaleFactor;

        const subBaseCost = (typeof found.totalCost === 'number' && found.totalCost > 0)
          ? found.totalCost
          : calculateRecipeTotalCost(found.ingredients || [], ingredients, recipes);

        const scaledSub: Recipe = {
          ...found,
          portions: found.portions ? Number((Number(found.portions) * subScaleFactor).toFixed(2)) : null,
          yieldQuantity: Number(item.requiredQty.toFixed(3)),
          totalCost: Number((subBaseCost * subScaleFactor).toFixed(2)),
          ingredients: (found.ingredients || []).map(sri => ({
            ...sri,
            quantity: Number((Number(sri.quantity || 0) * subScaleFactor).toFixed(4))
          }))
        };

        list.push({
          recipe: scaledSub,
          isSubRecipe: true,
          scaleFactor: subScaleFactor,
          originalPortions: found.portions,
          originalYield: found.yieldQuantity,
          parentDishName: item.parentName,
          parentPortions: item.parentPortions
        });

        // Si este elaborado contiene sub-elaborados vinculados
        for (const sri of scaledSub.ingredients) {
          if (sri.ingredientId && !visited.has(sri.ingredientId)) {
            const nested = recipes.find(r => r.id === sri.ingredientId);
            if (nested && (nested.type === 'elaborado' || sri.itemType === 'elaborado')) {
              queue.push({
                recipeId: sri.ingredientId,
                requiredQty: Number(sri.quantity) || 0,
                usePortions: sri.usePortions,
                parentName: scaledSub.nameES,
                parentPortions: actualTarget
              });
            }
          }
        }
      }
    }
    return list;
  };

  const exportPDF = async (
    recipe: Recipe,
    mode: RecipePrintMode = 'complete',
    includeSub: boolean = true,
    targetPortions?: number
  ) => {
    if (isPrinting) return;
    setIsPrinting(true);
    setPrintingRecipe(recipe);
    setCurrentPrintMode(mode);
    setIncludeSubRecipesInPrint(includeSub);
    setPrintPortions(targetPortions !== undefined ? targetPortions : null);
    setPrintModalRecipe(null);
    showToast('Generando PDF...', 'info');
    
    // Safety timeout to unblock UI if something goes wrong
    const safetyTimeout = setTimeout(() => {
      if (isPrinting) {
        setIsPrinting(false);
        setPrintingRecipe(null);
        showToast('La generación del PDF está tardando más de lo esperado.', 'info');
      }
    }, 15000);

    setTimeout(async () => {
      if (printRef.current) {
        try {
          // Asegurarse de que las fuentes estén cargadas y dar tiempo a computar estilos
          if (typeof document !== 'undefined' && 'fonts' in document) {
            await document.fonts.ready;
          }
          await new Promise((resolve) => setTimeout(resolve, 150));

          // Preload any images within printRef to ensure clean rendering
          const images = Array.from(printRef.current.querySelectorAll('img'));
          await Promise.all(
            images.map(img => {
              if (img.complete) return Promise.resolve();
              return new Promise(resolve => {
                img.onload = resolve;
                img.onerror = resolve;
              });
            })
          );

          const modePrefix = mode === 'technical'
            ? 'Ficha_Tecnica'
            : mode === 'costing'
              ? 'Escandallo'
              : 'Ficha_Completa';

          const portionsSuffix = targetPortions 
            ? `_${targetPortions}rac` 
            : (recipe.portions ? `_${recipe.portions}rac` : '');

          const opt = {
            margin: [15, 15, 15, 15], // 1.5cm (15mm) para respetar @page { margin: 1.5cm; }
            filename: `${modePrefix}_${recipe.nameES.replace(/\s+/g, '_')}${portionsSuffix}.pdf`,
            image: { type: 'jpeg' as const, quality: 0.98 },
            html2canvas: { 
              scale: 2, 
              useCORS: true, 
              logging: false,
              scrollX: 0, 
              scrollY: 0, 
              windowWidth: 794,
              backgroundColor: '#ffffff'
            },
            jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' as const },
            pagebreak: { 
              mode: ['css', 'legacy'], 
              avoid: ['tr', '.print-avoid-break', 'thead', 'tfoot'] 
            }
          };
          
          await generatePDF(printRef.current, opt);
          showToast('PDF generado correctamente.', 'success');
        } catch (err: any) {
          console.error('Error generating PDF:', err);
          showToast('Error al generar el PDF. Por favor, inténtalo de nuevo.', 'error');
        } finally {
          clearTimeout(safetyTimeout);
          setPrintingRecipe(null);
          setIsPrinting(false);
        }
      } else {
        clearTimeout(safetyTimeout);
        setIsPrinting(false);
      }
    }, 500);
  };

  const filteredRecipes = filteredByType.filter(r => {
    if (!canViewItem(r, appUser, users, {
      commissionMode,
      viewOtherGroups,
      selectedGroupFilter: selectedGroup,
      viewAsStudent,
      isKaled
    })) {
      return false;
    }

    if (viewAsStudent && appUser?.role === 'admin') {
      if (!r.group) return false;
      if (selectedGroup !== 'todos' && r.group !== selectedGroup) return false;
    }

    if (selectedLetter !== 'todas') {
      if (!r.nameES.toLowerCase().startsWith(selectedLetter.toLowerCase())) {
        return false;
      }
    }

    if (type === 'elaborado' && selectedDishId !== 'todos') {
      const selectedDish = recipes.find(dish => dish.id === selectedDishId);
      if (!selectedDish) return false;
      const isContained = selectedDish.ingredients?.some(
        ing => (ing.itemType === 'elaborado' || recipes.find(rec => rec.id === ing.ingredientId)?.type === 'elaborado') && ing.ingredientId === r.id
      );
      if (!isContained) return false;
    }

    return r.nameES.toLowerCase().includes(search.toLowerCase()) || 
           r.nameEN?.toLowerCase().includes(search.toLowerCase());
  });

  // Calcular paginación
  const totalPages = Math.ceil(filteredRecipes.length / itemsPerPage);
  const startIndex = (currentPage - 1) * itemsPerPage;
  const paginatedRecipes = filteredRecipes.slice(startIndex, startIndex + itemsPerPage);

  // Resetear a la página 1 cuando se busca
  React.useEffect(() => {
    setCurrentPage(1);
  }, [search, type, selectedLetter, selectedDishId]);

  // Resetear filtros cruzados de platos al cambiar de pestaña
  React.useEffect(() => {
    setSelectedDishId('todos');
  }, [type]);

  const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

  return (
    <div className="min-h-full print:min-h-0 print:h-auto print:block print:overflow-visible p-3 sm:p-8 print:p-0 print:m-0">
      <div className={`max-w-6xl print:max-w-none print:w-full print:block print:overflow-visible print:h-auto print:m-0 print:p-0 ${printingRecipe ? 'print:hidden' : ''}`}>
        <ConfirmModal
        isOpen={confirmModal.isOpen}
        title={confirmModal.title}
        message={confirmModal.message}
        onConfirm={confirmModal.onConfirm}
        onCancel={() => setConfirmModal({ ...confirmModal, isOpen: false })}
        isDestructive={confirmModal.isDestructive}
      />
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-3 mb-4 sm:mb-8">
        <div>
          <h1 className="text-2xl sm:text-4xl font-black text-transparent bg-clip-text bg-gradient-to-r from-teal-600 to-emerald-500 tracking-tight mb-1 sm:mb-2">
            {type === 'elaborado' ? 'Elaborados' : type === 'bebida' ? 'Bebidas' : 'Platos'}
          </h1>
          <p className="text-stone-500 text-xs sm:text-lg">
            {type === 'elaborado' 
              ? 'Crea elaboraciones base que luego podrás usar en tus platos y bebidas.' 
              : type === 'bebida'
              ? 'Crea bebidas finales combinando ingredientes y elaborados.'
              : 'Crea platos finales combinando ingredientes y elaborados.'}
          </p>
        </div>
        <div className="flex gap-2 w-full sm:w-auto justify-end">
          {isAdmin && !viewAsStudent && selectedIds.size > 0 && (
            <button
              onClick={handleBulkDelete}
              className="bg-red-100 hover:bg-red-200 text-red-700 px-3 sm:px-4 py-2 sm:py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-colors flex items-center gap-1.5"
            >
              <Trash2 size={16} />
              Borrar ({selectedIds.size})
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsImportModalOpen(true)}
            className="bg-gradient-to-r from-amber-50 to-orange-50 hover:from-amber-100 hover:to-orange-100 text-amber-900 border border-orange-200 px-3.5 sm:px-4 py-2 sm:py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all flex items-center gap-1.5 shadow-xs cursor-pointer"
            title="Importar escandallo o receta directamente desde un archivo PDF con IA"
          >
            <Sparkles size={16} className="text-amber-600" />
            <span>Importar PDF</span>
          </button>
          <button
            onClick={() => { resetForm(); setIsModalOpen(true); }}
            className="bg-teal-600 hover:bg-teal-700 text-white px-4 sm:px-5 py-2 sm:py-2.5 rounded-xl text-xs sm:text-sm font-medium transition-colors flex items-center gap-1.5 shadow-sm"
          >
            <Plus size={18} />
            {type === 'elaborado' ? 'Nuevo Elaborado' : type === 'bebida' ? 'Nueva Bebida' : 'Nuevo Plato'}
          </button>
        </div>
      </div>

      <div className="bg-white p-3 sm:p-4 rounded-xl sm:rounded-2xl border border-orange-200 shadow-sm mb-4 sm:mb-6 flex flex-col gap-3 sm:gap-4">
        <div className="flex flex-col md:flex-row gap-4 items-center justify-between w-full">
          <div className="flex flex-col sm:flex-row gap-3 w-full md:max-w-2xl">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400" size={20} />
              <input
                type="text"
                placeholder={`Buscar ${type === 'elaborado' ? 'elaborados' : type === 'bebida' ? 'bebidas' : 'platos'}...`}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full pl-10 pr-4 py-2 bg-white border border-orange-200 shadow-sm rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 text-sm"
              />
            </div>

            {type === 'elaborado' && (
              <div className="relative shrink-0 sm:w-64">
                <select
                  value={selectedDishId}
                  onChange={(e) => setSelectedDishId(e.target.value)}
                  className="w-full pl-3 pr-8 py-2 bg-white border border-orange-200 shadow-sm rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 text-sm text-orange-900 appearance-none font-medium text-ellipsis overflow-hidden whitespace-nowrap"
                >
                  <option value="todos">🍽️ Filtrar por Plato (Todos)</option>
                  {recipes
                    .filter(r => !r.type || r.type === 'plato')
                    .sort((a, b) => (a.nameES || '').localeCompare(b.nameES || ''))
                    .map(dish => (
                      <option key={dish.id} value={dish.id}>
                        🍽️ {dish.nameES || ''}
                      </option>
                    ))}
                </select>
                <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-2.5 text-stone-500">
                  <svg className="fill-current h-4 w-4" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">
                    <path d="M9.293 12.95l.707.707L15.657 8l-1.414-1.414L10 10.828 5.757 6.586 4.343 8z"/>
                  </svg>
                </div>
              </div>
            )}
          </div>
        </div>
        
        <div className="flex sm:flex-wrap gap-1.5 sm:gap-2 w-full justify-start overflow-x-auto pb-1.5 pt-2 sm:pt-3 border-t border-orange-200 mt-1 items-center">
          <button
            onClick={() => setSelectedLetter('todas')}
            className={`px-3 py-1 rounded-lg text-xs font-semibold uppercase tracking-wider transition-all shadow-sm shrink-0 ${
              selectedLetter === 'todas'
                ? 'bg-teal-600 text-white'
                : 'bg-stone-100 text-stone-500 hover:bg-teal-50 hover:text-teal-600'
            }`}
          >
            Todas
          </button>
          {ALPHABET.map((letter) => (
            <button
              key={letter}
              onClick={() => setSelectedLetter(letter)}
              className={`w-7 h-7 rounded-lg text-xs font-semibold flex items-center justify-center transition-all shadow-sm shrink-0 ${
                selectedLetter === letter
                  ? 'bg-teal-600 text-white shadow-md'
                  : 'bg-white text-stone-500 border border-orange-200 hover:border-teal-300 hover:text-teal-600 hover:bg-teal-50'
              }`}
            >
              {letter}
            </button>
          ))}
        </div>
      </div>

      {/* VISTA MÓVIL: Lista compacta, sencilla y ligera para ver máxima cantidad en pantalla vertical */}
      <div className="sm:hidden">
        {paginatedRecipes.length === 0 ? (
          <div className="bg-white rounded-xl border border-stone-200 p-8 text-center text-stone-500 text-xs">
            No se encontraron {type === 'elaborado' ? 'elaborados' : type === 'bebida' ? 'bebidas' : 'platos'}.
          </div>
        ) : (
          <div className="bg-white rounded-xl border border-stone-200 shadow-2xs overflow-hidden divide-y divide-stone-100">
            {paginatedRecipes.map((recipe) => {
              const recipeAllergens = getRecipeAllergens(recipe.ingredients, ingredients, recipes);
              const uniqueAllergens = Array.from(new Set(recipeAllergens));
              const unitWeightDisplay = recipe.type === 'elaborado' && recipe.yieldUnit === 'ud'
                ? getRecipeUnitWeightDisplay(recipe, ingredients, recipes)
                : null;

              return (
                <div
                  key={recipe.id}
                  className="flex items-center justify-between px-3 py-2 hover:bg-stone-50 active:bg-orange-50/70 transition-colors gap-2 cursor-pointer group"
                  onClick={() => openEdit(recipe)}
                >
                  {isAdmin && !viewAsStudent && (
                    <div className="shrink-0 flex items-center pr-1" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={selectedIds.has(recipe.id)}
                        onChange={() => toggleSelection(recipe.id)}
                        className="w-3.5 h-3.5 text-teal-600 border-stone-300 rounded focus:ring-teal-500 cursor-pointer"
                      />
                    </div>
                  )}

                  {/* Grupo o creador como etiqueta inicial compacta */}
                  {recipe.group ? (
                    <span className={`font-bold px-1.5 py-0.5 rounded text-[10px] shrink-0 ${getGroupColor(recipe.createdBy)}`}>
                      G{recipe.group}
                    </span>
                  ) : recipe.createdBy ? (
                    <span className="text-[10px] text-stone-400 font-semibold px-1 py-0.5 bg-stone-100 rounded shrink-0 max-w-[65px] truncate">
                      {recipe.createdBy}
                    </span>
                  ) : null}

                  {/* Nombre y datos del elaborado/plato */}
                  <div className="flex-1 min-w-0 pr-1">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[13px] font-bold text-stone-900 truncate leading-snug">
                        {recipe.nameES}
                      </span>

                      {uniqueAllergens.length > 0 && (
                        <span className="inline-flex items-center gap-0.5 shrink-0 text-[10px]">
                          {uniqueAllergens.slice(0, 1).map((a, idx) => {
                            const allergen = ALLERGENS.find(al => al.id === a || al.name.toLowerCase() === a.toLowerCase());
                            return allergen ? (
                              <span key={`${a}-${idx}`}>{allergen.icon}</span>
                            ) : null;
                          })}
                          {uniqueAllergens.length > 1 && (
                            <span className="text-[9px] font-bold text-amber-700">+{uniqueAllergens.length - 1}</span>
                          )}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 text-[10px] text-stone-500 mt-0.5">
                      {recipe.type === 'elaborado' ? (
                        <>
                          <span className="font-semibold text-stone-600">
                            {recipe.yieldQuantity || 0} {recipe.yieldUnit || 'kg'}
                          </span>
                          {unitWeightDisplay && (
                            <>
                              <span className="text-stone-300">·</span>
                              <span className="text-teal-700 font-bold bg-teal-50 px-1 py-0.2 rounded text-[9px]">
                                {unitWeightDisplay}/ud
                              </span>
                            </>
                          )}
                          <span className="text-stone-300">·</span>
                          <span>{recipe.ingredients.length} ing.</span>
                        </>
                      ) : (
                        <>
                          {recipe.portions && recipe.portions > 1 && (
                            <>
                              <span className="font-bold text-orange-950 bg-orange-100/70 border border-orange-200 px-1.5 py-0.2 rounded text-[9px]">
                                {recipe.portions} rac.
                              </span>
                              <span className="text-stone-300">·</span>
                            </>
                          )}
                          <span>{recipe.ingredients.length} ing.</span>
                          {recipe.ingredients.some(ri => recipes.find(r => r.id === ri.ingredientId)) && (
                            <>
                              <span className="text-stone-300">·</span>
                              <span className="text-teal-700 font-semibold">con elab.</span>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {/* Lado derecho: Nota (si tiene) + Coste + Flecha de apertura */}
                  <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                    {recipe.score !== undefined && recipe.score !== null && (
                      <span className="text-[9px] font-bold bg-amber-100 text-amber-800 px-1.5 py-0.5 rounded">
                        {recipe.score}
                      </span>
                    )}

                    <span className="text-xs font-bold font-mono text-teal-700 whitespace-nowrap">
                      {recipe.totalCost.toFixed(2)} €
                    </span>

                    <button
                      type="button"
                      onClick={() => openEdit(recipe)}
                      className="p-1 text-stone-400 hover:text-teal-600 active:text-teal-700 rounded transition-colors"
                      title="Ver / Editar"
                    >
                      <ChevronRight size={15} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* VISTA ESCRITORIO / TABLET: Tarjetas ricas con espaciado original */}
      <div className="hidden sm:flex sm:flex-col sm:gap-3">
        {paginatedRecipes.map((recipe) => {
          const recipeAllergens = getRecipeAllergens(recipe.ingredients, ingredients, recipes);
          const members = recipe.group ? users.filter(u => u.group === recipe.group) : [];
          const course = members.length > 0 ? (members.find(m => m.course)?.course || members[0].course) : null;
          const memberNames = members.map(m => m.name).join(', ');
          const desktopUnitWeight = recipe.type === 'elaborado' && recipe.yieldUnit === 'ud'
            ? getRecipeUnitWeightDisplay(recipe, ingredients, recipes)
            : null;

          return (
          <div key={recipe.id} className="bg-white rounded-xl shadow-sm hover:shadow-md transition-all border border-orange-200 overflow-hidden flex flex-row items-center p-2 sm:px-3 gap-3 group relative">
            {isAdmin && !viewAsStudent && (
              <div className="shrink-0 flex items-center justify-center pl-1">
                <input
                  type="checkbox"
                  checked={selectedIds.has(recipe.id)}
                  onChange={() => toggleSelection(recipe.id)}
                  className="w-4 h-4 text-teal-600 border-gray-300 rounded focus:ring-teal-500 cursor-pointer"
                />
              </div>
            )}
            
            <div className="flex-1 flex flex-col min-w-0 py-1">
               <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-4">
                 <div className="flex-1 min-w-0">
                   <div className="flex items-center gap-2">
                     <h3 className="text-[14px] font-bold text-stone-900 leading-tight truncate" title={recipe.nameES}>{recipe.nameES}</h3>
                     {recipeAllergens.length > 0 && (
                       <div className="flex flex-wrap gap-1">
                         {Array.from(new Set(recipeAllergens)).map((a, idx) => {
                           const allergen = ALLERGENS.find(al => al.id === a || al.name.toLowerCase() === a.toLowerCase());
                           return allergen ? (
                             <span key={`${a}-${idx}`} title={allergen.name} className="text-[10px] leading-none">{allergen.icon}</span>
                           ) : null;
                         })}
                       </div>
                     )}
                   </div>
                   {recipe.descriptionES && (
                     <p className="text-[11px] text-stone-500 italic truncate max-w-xl mt-0.5" title={recipe.descriptionES}>
                       {recipe.descriptionES}
                     </p>
                   )}
                 </div>
                 
                 <div className="flex items-center gap-3 shrink-0 text-xs mt-1 sm:mt-0">
                    <div className="flex items-center gap-1">
                       <span className="text-stone-400 font-semibold uppercase tracking-wider text-[9px]">Coste:</span>
                       <span className="font-bold text-teal-700">{recipe.totalCost.toFixed(2)} €</span>
                    </div>
                    {recipe.type === 'elaborado' && recipe.yieldQuantity && (
                      <div className="flex items-center gap-1">
                         <span className="text-stone-400 font-semibold uppercase tracking-wider text-[9px]">Rendimiento:</span>
                         <span className="font-bold text-stone-700">{recipe.yieldQuantity} {recipe.yieldUnit || 'kg'}</span>
                      </div>
                    )}
                    {recipe.type !== 'elaborado' && recipe.portions && recipe.portions > 1 && (
                      <div className="flex items-center gap-1">
                         <span className="text-stone-400 font-semibold uppercase tracking-wider text-[9px]">Raciones:</span>
                         <span className="font-bold text-orange-900 bg-orange-50 border border-orange-200 px-1.5 py-0.5 rounded text-[10px]">{recipe.portions} rac.</span>
                      </div>
                    )}
                    {desktopUnitWeight && (
                      <div className="flex items-center gap-1">
                         <span className="text-stone-400 font-semibold uppercase tracking-wider text-[9px]">Peso/ud:</span>
                         <span className="font-bold text-teal-800 bg-teal-50 px-1 py-0.5 rounded text-[10px]">{desktopUnitWeight}</span>
                      </div>
                    )}
                    <div className="flex items-center gap-1">
                       <span className="text-stone-400 font-semibold uppercase tracking-wider text-[9px]">Ingredientes:</span>
                       <div className="flex items-center gap-0.5 font-bold text-stone-600">
                         <span>{recipe.ingredients.length}</span>
                       </div>
                    </div>
                    <div className="flex items-center gap-1">
                       <span className="text-stone-400 font-semibold uppercase tracking-wider text-[9px]">{recipe.group ? 'Grupo:' : 'Creador:'}</span>
                       <span 
                         title={memberNames ? `Miembros: ${memberNames}` : undefined}
                         className={`text-[9px] font-bold px-1.5 py-0.5 rounded cursor-default ${getGroupColor(recipe.createdBy)}`}
                       >
                         {recipe.group ? `${course ? `${course} - ` : ''}Grupo ${recipe.group}` : recipe.createdBy}
                       </span>
                    </div>
                 </div>
               </div>

               {recipe.ingredients.some(ri => recipes.find(r => r.id === ri.ingredientId)) && (
                 <div className="mt-1.5 pt-1.5 border-t border-orange-200 flex flex-wrap gap-1.5 items-center">
                    <span className="text-[9px] text-stone-400 font-medium mr-1 uppercase tracking-wider">Elaborados:</span>
                    {recipe.ingredients.map(ri => {
                      const elaborado = recipes.find(r => r.id === ri.ingredientId);
                      if (!elaborado) return null;
                      return (
                        <button
                          key={ri.ingredientId}
                          onClick={() => openEdit(elaborado)}
                          className="text-[9px] bg-teal-50 text-teal-700 px-1.5 py-0.5 rounded hover:bg-teal-100 transition-colors truncate max-w-[120px]"
                          title={elaborado.nameES}
                        >
                          {elaborado.nameES}
                        </button>
                      );
                    })}
                 </div>
               )}
            </div>

            <div className="shrink-0 flex items-center gap-1 border-l border-orange-200 pl-3 w-auto justify-end">
                  {isAdmin && !viewAsStudent && recipe.group && (
                    <button 
                      onClick={() => openEvaluation(recipe)} 
                      className={`p-1.5 rounded-md transition-colors text-[10px] uppercase font-bold tracking-wider ${recipe.score !== undefined && recipe.score !== null ? 'bg-amber-100 text-amber-800' : 'text-stone-400 hover:text-amber-600 hover:bg-amber-50'}`}
                      title="Evaluar"
                    >
                      {recipe.score !== undefined && recipe.score !== null ? `${recipe.score}` : 'Eval'}
                    </button>
                  )}
                  <button 
                    onClick={() => setPrintModalRecipe(recipe)} 
                    disabled={isPrinting}
                    className="p-1.5 text-stone-400 hover:text-teal-600 hover:bg-teal-50 rounded-md transition-colors disabled:opacity-50 cursor-pointer" 
                    title="Imprimir (Ficha técnica, Escandallo o Completa)"
                  >
                    <Printer size={14} />
                  </button>
                  {canEditAnyPartOfRecipe(recipe) && (
                    <button onClick={() => openEdit(recipe)} className="p-1.5 text-stone-400 hover:text-teal-600 hover:bg-teal-50 rounded-md transition-colors" title="Editar">
                      <Edit2 size={14} />
                    </button>
                  )}
                  {(isSuperAdmin || (actualAppUser && (actualAppUser.role === 'admin' || actualAppUser.role === 'docente') && recipe.group === appUser?.group)) && (
                    <button onClick={() => handleDelete(recipe.id)} className="p-1.5 text-stone-400 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors" title="Eliminar">
                      <Trash2 size={14} />
                    </button>
                  )}
            </div>
          </div>
          );
        })}
        {paginatedRecipes.length === 0 && (
          <div className="col-span-full bg-white rounded-2xl border border-orange-200 p-12 text-center text-stone-500">
            No se encontraron recetas.
          </div>
        )}
      </div>

      {/* Controles de paginación */}
      {totalPages > 1 && (
        <div className="mt-4 sm:mt-8 flex flex-col sm:flex-row items-center justify-between bg-white p-3 sm:p-4 rounded-xl sm:rounded-2xl border border-orange-200 shadow-sm gap-3">
          <div className="text-xs sm:text-sm text-stone-500 text-center sm:text-left">
            Mostrando <span className="font-medium">{startIndex + 1}</span> a <span className="font-medium">{Math.min(startIndex + itemsPerPage, filteredRecipes.length)}</span> de <span className="font-medium">{filteredRecipes.length}</span> {type === 'elaborado' ? 'elaborados' : type === 'bebida' ? 'bebidas' : 'platos'}
          </div>
          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))}
              disabled={currentPage === 1}
              className="p-1.5 sm:p-2 rounded-lg border border-orange-200 bg-white text-stone-600 hover:bg-orange-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronLeft size={16} />
            </button>
            <div className="flex items-center gap-1">
              {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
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
                    className={`w-7 h-7 sm:w-8 sm:h-8 rounded-lg text-xs sm:text-sm font-medium transition-colors ${
                      currentPage === pageNum
                        ? 'bg-teal-600 text-white border border-teal-600'
                        : 'bg-white text-stone-600 border border-orange-200 hover:bg-stone-50'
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
              className="p-1.5 sm:p-2 rounded-lg border border-orange-200 bg-white text-stone-600 hover:bg-orange-100 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}

      {/* Modal Form */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-0 sm:p-4 z-50 overflow-y-auto">
          <div className="bg-orange-50 rounded-none sm:rounded-2xl shadow-2xl w-full max-w-4xl h-full sm:h-auto sm:max-h-[90vh] flex flex-col overflow-hidden sm:ring-1 sm:ring-orange-200">
            {/* Cabecera del modal: compacta y adaptada a móvil */}
            <div className="p-2 sm:p-5 border-b border-orange-200 bg-orange-100 shrink-0">
              {/* Vista Móvil de Cabecera: Ultracompacta en una sola fila */}
              <div className="flex sm:hidden items-center justify-between gap-1.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded border uppercase shrink-0 ${
                      formData.type === 'elaborado' ? 'bg-orange-200/60 text-orange-900 border-orange-300' : 'bg-teal-100 text-teal-800 border-teal-200'
                    }`}>
                      {formData.type === 'elaborado' ? 'Elab' : 'Plato'}
                    </span>
                    <h2 className="text-xs font-bold text-orange-950 truncate max-w-[150px]">
                      {formData.nameES || (formData.type === 'elaborado' ? 'Nuevo Elaborado' : 'Nuevo Plato')}
                    </h2>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <div className="text-xs font-bold font-mono text-teal-700 bg-teal-50 border border-teal-200 px-1.5 py-0.5 rounded-md">
                    {calculateRecipeTotalCost(formData.ingredients, ingredients, recipes).toFixed(2)} €
                  </div>

                  <button
                    type="button"
                    onClick={() => setIsImportModalOpen(true)}
                    className="p-1 bg-white hover:bg-orange-50 text-amber-900 border border-orange-300 rounded-md text-[11px] font-semibold flex items-center justify-center shadow-2xs transition-colors cursor-pointer"
                    title="Importar PDF"
                  >
                    <Sparkles size={14} className="text-amber-600" />
                  </button>

                  {editingId && (
                    <button
                      type="button"
                      onClick={() => {
                        const rec = recipes.find(r => r.id === editingId);
                        if (rec) setPrintModalRecipe(rec);
                      }}
                      disabled={isPrinting}
                      className="p-1 bg-white hover:bg-teal-50 text-stone-700 hover:text-teal-700 border border-orange-300 hover:border-teal-300 rounded-md text-[11px] font-semibold flex items-center justify-center shadow-2xs transition-colors cursor-pointer disabled:opacity-50"
                      title="Imprimir (Ficha técnica, Escandallo o Completa)"
                    >
                      <Printer size={14} className="text-teal-600" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setIsModalOpen(false)}
                    className="p-1 text-stone-400 hover:text-stone-700 hover:bg-orange-200/50 rounded-md transition-colors cursor-pointer"
                    title="Cerrar"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              {/* Vista Tablet / Escritorio de Cabecera: Original espaciosa */}
              <div className="hidden sm:flex justify-between items-center gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <h2 className="text-xl font-bold text-orange-950 truncate">
                        {editingId ? (formData.type === 'elaborado' ? 'Elaborado' : 'Plato') : (formData.type === 'elaborado' ? 'Nuevo Elaborado' : 'Nuevo Plato')}
                      </h2>
                      <span className={`text-[10px] font-bold px-1.5 py-0.2 rounded border uppercase shrink-0 ${
                        formData.type === 'elaborado' ? 'bg-orange-200/60 text-orange-900 border-orange-300' : 'bg-teal-100 text-teal-800 border-teal-200'
                      }`}>
                        {formData.type === 'elaborado' ? 'Elab' : 'Plato'}
                      </span>
                    </div>
                    {editingId && formData.nameES && (
                      <p className="text-xs text-stone-600 truncate font-medium max-w-md">
                        {formData.nameES}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 ml-2">
                    <button
                      type="button"
                      onClick={() => setIsImportModalOpen(true)}
                      className="px-2 py-1 bg-white hover:bg-orange-50 text-amber-900 border border-orange-300 rounded-lg text-xs font-semibold flex items-center gap-1 shadow-2xs transition-colors cursor-pointer"
                      title="Rellenar campos importando un PDF"
                    >
                      <Sparkles size={13} className="text-amber-600" />
                      <span>Importar PDF</span>
                    </button>
                    {editingId && (
                      <button
                        type="button"
                        onClick={() => {
                          const rec = recipes.find(r => r.id === editingId);
                          if (rec) setPrintModalRecipe(rec);
                        }}
                        disabled={isPrinting}
                        className="px-2 py-1 bg-white hover:bg-teal-50 text-stone-700 hover:text-teal-700 border border-orange-300 hover:border-teal-300 rounded-lg text-xs font-semibold flex items-center gap-1 shadow-2xs transition-colors cursor-pointer disabled:opacity-50"
                        title="Imprimir (Ficha técnica, Escandallo o Completa)"
                      >
                        <Printer size={13} className="text-teal-600" />
                        <span>Imprimir</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <div className="text-base font-bold text-teal-700 bg-teal-50 border-teal-200 px-3 py-1 rounded-lg shadow-2xs border">
                    <span className="text-xs text-teal-600 font-semibold mr-1 uppercase">Total:</span>
                    {calculateRecipeTotalCost(formData.ingredients, ingredients, recipes).toFixed(2)} €
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsModalOpen(false)}
                    className="p-1.5 text-stone-400 hover:text-stone-700 hover:bg-orange-200/50 rounded-lg transition-colors cursor-pointer"
                    title="Cerrar"
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>
            </div>

            {/* Barra de navegación rápida por secciones (solo móvil para adaptación y agilidad) */}
            <div className="flex sm:hidden items-center gap-1 px-2.5 py-1.5 bg-orange-200/50 border-b border-orange-200 overflow-x-auto no-scrollbar shrink-0 text-[11px]">
              <button
                type="button"
                onClick={() => document.getElementById('sec-general')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                className="px-2 py-0.5 rounded-full bg-white/90 text-stone-700 border border-orange-200 whitespace-nowrap active:bg-orange-100 font-medium"
              >
                General
              </button>
              <button
                type="button"
                onClick={() => document.getElementById('sec-escandallo')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                className="px-2 py-0.5 rounded-full bg-white/90 text-teal-800 border border-teal-200 whitespace-nowrap active:bg-teal-100 font-medium"
              >
                Escandallo ({formData.ingredients.length})
              </button>
              <button
                type="button"
                onClick={() => document.getElementById('sec-pasos')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                className="px-2 py-0.5 rounded-full bg-white/90 text-stone-700 border border-orange-200 whitespace-nowrap active:bg-orange-100 font-medium"
              >
                Pasos ({formData.steps.length})
              </button>
              <button
                type="button"
                onClick={() => document.getElementById('sec-material')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                className="px-2 py-0.5 rounded-full bg-white/90 text-stone-700 border border-orange-200 whitespace-nowrap active:bg-orange-100 font-medium"
              >
                Material ({formData.equipment.length})
              </button>
              {formData.type !== 'elaborado' && (
                <button
                  type="button"
                  onClick={() => document.getElementById('sec-mise')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  className="px-2 py-0.5 rounded-full bg-white/90 text-stone-700 border border-orange-200 whitespace-nowrap active:bg-orange-100 font-medium"
                >
                  Mise en place
                </button>
              )}
            </div>
            
            <form id="recipe-form" onSubmit={handleSubmit} className="flex flex-col flex-1 min-h-0">
              <div className="p-2.5 sm:p-5 overflow-y-auto flex-1 space-y-2.5 sm:space-y-5">
                {editingId && recipes.find(r => r.id === editingId)?.group !== appUser?.group && !isAdmin && commissionMode && (
                  <div className="bg-amber-50 border border-amber-200 text-amber-800 px-3 py-1.5 sm:px-4 sm:py-2 rounded-lg sm:rounded-xl text-xs sm:text-sm mb-2 sm:mb-4">
                    Estás editando una receta de otro grupo como miembro de la comisión de <strong>{appUser?.commission}</strong>. Solo puedes modificar los campos permitidos.
                  </div>
                )}
                
                <div id="sec-general" className="space-y-2 sm:space-y-4">
                  <div className="mb-2 sm:mb-4 flex items-center gap-2">
                    <input
                      type="checkbox"
                      id="isPublic"
                      checked={formData.isPublic}
                      onChange={(e) => setFormData({ ...formData, isPublic: e.target.checked })}
                      disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                      className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-teal-600 bg-white border-stone-300 rounded focus:ring-teal-500"
                    />
                    <label htmlFor="isPublic" className="text-xs sm:text-sm font-medium text-orange-900">
                      Hacer público (visible para todos los usuarios)
                    </label>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 sm:gap-4">
                    <div>
                      <label className="block text-xs sm:text-sm font-medium text-orange-900 mb-0.5 sm:mb-1">Nombre *</label>
                      <input
                        type="text" required
                        value={formData.nameES}
                        disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                        onChange={e => setFormData({...formData, nameES: e.target.value})}
                        className="w-full px-2.5 sm:px-4 py-1.5 sm:py-2 bg-white border border-orange-200 shadow-2xs rounded-lg sm:rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed text-xs sm:text-sm"
                        placeholder={`Ej: ${formData.type === 'elaborado' ? 'Sofrito tradicional' : 'Paella Valenciana'}`}
                      />
                    </div>
                    <div>
                      <label className="block text-xs sm:text-sm font-medium text-orange-900 mb-0.5 sm:mb-1">Tipo *</label>
                      <select
                        value={formData.type}
                        onChange={e => setFormData({...formData, type: e.target.value as 'plato' | 'elaborado' | 'bebida'})}
                        disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                        className="w-full px-2.5 sm:px-4 py-1.5 sm:py-2 bg-white border border-orange-200 shadow-2xs rounded-lg sm:rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed text-xs sm:text-sm"
                      >
                        <option value="plato">Plato</option>
                        <option value="elaborado">Elaborado</option>
                        <option value="bebida">Bebida</option>
                      </select>
                    </div>
                    {formData.type === 'elaborado' ? (
                      <>
                        <div className="flex gap-2">
                          <div className="flex-1">
                            <label className="block text-xs sm:text-sm font-medium text-orange-900 mb-0.5 sm:mb-1">Cantidad resultante</label>
                            <input
                              type="number" min="0" step="0.001" required
                              value={formData.yieldQuantity ?? ''}
                              disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                              onChange={e => setFormData({...formData, yieldQuantity: e.target.value})}
                              onFocus={e => e.target.select()}
                              className="w-full px-2.5 sm:px-4 py-1.5 sm:py-2 bg-white border border-orange-200 shadow-2xs rounded-lg sm:rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed text-xs sm:text-sm"
                              placeholder="Ej: 1.5"
                            />
                          </div>
                          <div className="w-20 sm:w-24">
                            <label className="block text-xs sm:text-sm font-medium text-orange-900 mb-0.5 sm:mb-1">Unidad</label>
                            <select
                              value={formData.yieldUnit}
                              disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                              onChange={e => {
                                const newUnit = e.target.value as 'kg' | 'L' | 'ud';
                                setFormData({
                                  ...formData,
                                  yieldUnit: newUnit,
                                  portions: null
                                });
                              }}
                              className="w-full px-2.5 sm:px-4 py-1.5 sm:py-2 bg-white border border-orange-200 shadow-2xs rounded-lg sm:rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed text-xs sm:text-sm"
                            >
                              <option value="kg">kg</option>
                              <option value="L">L</option>
                              <option value="ud">ud</option>
                            </select>
                          </div>
                        </div>
                        {formData.yieldUnit === 'ud' && (() => {
                          const theoreticalWeightKg = Number(formData.yieldQuantity) > 0 && formData.ingredients.length > 0
                            ? calculateRecipeTotalWeightKg(formData.ingredients, ingredients, recipes) / Number(formData.yieldQuantity)
                            : null;
                          const theoreticalWeightText = theoreticalWeightKg && theoreticalWeightKg > 0
                            ? theoreticalWeightKg < 1
                              ? `${(theoreticalWeightKg * 1000).toFixed(1)} g`
                              : `${theoreticalWeightKg.toFixed(3)} kg`
                            : null;

                          return (
                            <div className="grid grid-cols-2 gap-2 sm:gap-4 md:col-span-2">
                              <div>
                                <label className="block text-[11px] sm:text-sm font-medium text-orange-900 mb-0.5 sm:mb-1">
                                  <span>Peso por unidad</span>
                                  {theoreticalWeightText && !formData.unitWeight && (
                                    <span className="text-[10px] text-teal-700 font-normal block sm:inline sm:ml-1">Calc: {theoreticalWeightText}</span>
                                  )}
                                </label>
                                <div className="flex gap-1.5 sm:gap-2">
                                  <input
                                    type="number"
                                    step="0.1"
                                    min="0"
                                    value={formData.unitWeight ?? ''}
                                    disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                                    onChange={e => setFormData({ ...formData, unitWeight: e.target.value })}
                                    onFocus={e => e.target.select()}
                                    className="flex-1 px-2.5 sm:px-4 py-1.5 sm:py-2 bg-white border border-orange-200 shadow-2xs rounded-lg sm:rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed text-xs sm:text-sm"
                                    placeholder={theoreticalWeightText ? theoreticalWeightText.split(' ')[0] : 'Ej: 45'}
                                  />
                                  <select
                                    value={formData.unitWeightUnit || 'g'}
                                    disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                                    onChange={e => setFormData({ ...formData, unitWeightUnit: e.target.value as 'g' | 'kg' })}
                                    className="w-14 sm:w-20 px-1.5 sm:px-2 py-1.5 sm:py-2 bg-white border border-orange-200 shadow-2xs rounded-lg sm:rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed font-medium text-stone-700 text-xs sm:text-sm"
                                  >
                                    <option value="g">g</option>
                                    <option value="kg">kg</option>
                                  </select>
                                </div>
                              </div>

                              <div>
                                <label className="block text-[11px] sm:text-sm font-medium text-orange-900 mb-0.5 sm:mb-1">Peso resultante / pieza</label>
                                <div className="w-full px-2.5 sm:px-4 py-1.5 sm:py-2 bg-stone-100 border border-orange-200 rounded-lg sm:rounded-xl text-stone-700 font-semibold h-[32px] sm:h-[42px] flex items-center text-xs sm:text-sm truncate">
                                  {formData.unitWeight && Number(formData.unitWeight) > 0
                                    ? `${formData.unitWeight} ${formData.unitWeightUnit || 'g'} / ud`
                                    : theoreticalWeightText
                                    ? `${theoreticalWeightText} / ud`
                                    : 'Sin datos'}
                                </div>
                              </div>
                            </div>
                          );
                        })()}
                      </>
                    ) : (
                      <div>
                        <label className="block text-xs sm:text-sm font-medium text-orange-900 mb-0.5 sm:mb-1">
                          Raciones base del escandallo
                        </label>
                        <input
                          type="number"
                          min="1"
                          step="1"
                          required
                          value={formData.portions ?? 1}
                          disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                          onChange={e => {
                            const val = e.target.value === '' ? '' : parseInt(e.target.value);
                            setFormData({ ...formData, portions: val });
                          }}
                          onFocus={e => e.target.select()}
                          className="w-full px-2.5 sm:px-4 py-1.5 sm:py-2 bg-white border border-orange-200 shadow-2xs rounded-lg sm:rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed font-semibold text-stone-800 text-xs sm:text-sm"
                          placeholder="Ej: 10"
                        />
                        <span className="text-[10px] sm:text-[11px] text-stone-500 mt-0.5 sm:mt-1 block">
                          Raciones para las que están calculados los ingredientes en esta ficha
                        </span>
                      </div>
                    )}

                    {/* Descripción para la minuta (solo en platos y bebidas) */}
                    {formData.type !== 'elaborado' && (
                      <div className="md:col-span-2">
                        <label className="block text-xs sm:text-sm font-medium text-orange-900 mb-0.5 sm:mb-1 flex items-center justify-between">
                          <span>Descripción para la minuta (opcional)</span>
                          <span className="text-[10px] sm:text-xs text-stone-500 font-normal">Para la minuta</span>
                        </label>
                        <textarea
                          rows={1}
                          value={formData.descriptionES}
                          disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                          onChange={e => setFormData({...formData, descriptionES: e.target.value})}
                          className="w-full px-2.5 sm:px-4 py-1.5 sm:py-2 bg-white border border-orange-200 shadow-2xs rounded-lg sm:rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed text-xs sm:text-sm"
                          placeholder="Ej: Acompañado de reducción de frutos rojos y cremoso de patata trufada..."
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div id="sec-escandallo">
                  <div className="flex justify-between items-center mb-1.5 sm:mb-3">
                    <label className="block text-xs sm:text-sm font-bold text-stone-900">Ingredientes (Escandallo)</label>
                    <span className="text-[11px] sm:text-xs text-stone-500 font-medium">
                      {formData.ingredients.length} items · Total: {calculateRecipeTotalCost(formData.ingredients, ingredients, recipes).toFixed(2)} €
                    </span>
                  </div>
                  
                  <div className="space-y-1.5 sm:space-y-3">
                    {formData.ingredients.map((ri, index) => {
                      const selectedIng = ingredients.find(i => i.id === ri.ingredientId);
                      const subRecipe = recipes.find(r => r.id === ri.ingredientId);
                      let cost = 0;
                      if (selectedIng) {
                        cost = selectedIng.costPerUnit * (Number(ri.quantity) || 0);
                      } else if (subRecipe) {
                        if (ri.usePortions && subRecipe.portions) {
                          const costPerServing = subRecipe.totalCost / subRecipe.portions;
                          cost = costPerServing * (Number(ri.quantity) || 0);
                        } else {
                          const unitCost = subRecipe.totalCost / (subRecipe.yieldQuantity || 1);
                          cost = unitCost * (Number(ri.quantity) || 0);
                        }
                      }
                      
                      return (
                        <div key={index} className="bg-white p-2 sm:p-3 rounded-lg sm:rounded-xl border border-orange-200 shadow-2xs relative flex flex-col md:flex-row gap-1.5 md:gap-3 items-stretch md:items-start">
                          {/* Fila 1: Selector de ingrediente + Botones de acción rápida y coste */}
                          <div className="flex items-center gap-1 sm:gap-1.5 flex-1 min-w-0 md:pt-3">
                            <div className="flex-1 min-w-0">
                              <IngredientSelect
                                value={ri.ingredientId}
                                onChange={id => {
                                  updateRecipeIngredient(index, 'ingredientId', id);
                                  if (newlyAddedIndex === index) {
                                    setNewlyAddedIndex(null);
                                  }
                                  setFocusedNetIndex(index);
                                }}
                                ingredients={ingredients}
                                recipes={recipes}
                                disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                                itemType={ri.itemType}
                                currentRecipeId={editingId}
                                autoFocus={newlyAddedIndex === index}
                                onClose={() => {
                                  if (newlyAddedIndex === index) {
                                    setNewlyAddedIndex(null);
                                  }
                                }}
                              />
                            </div>
                            {selectedIng && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingIngredientId(selectedIng.id);
                                  setIsIngredientModalOpen(true);
                                }}
                                className="p-1 sm:p-1.5 text-stone-500 hover:text-teal-600 bg-white border border-orange-200 rounded-md sm:rounded-lg shrink-0 h-[30px] sm:h-[34px] w-[30px] sm:w-[34px] flex items-center justify-center cursor-pointer"
                                title="Editar ingrediente"
                              >
                                <Edit2 size={13} />
                              </button>
                            )}
                            {subRecipe && (
                              <button
                                type="button"
                                onClick={() => openEdit(subRecipe)}
                                className="p-1 sm:p-1.5 text-stone-500 hover:text-indigo-600 bg-white border border-orange-200 rounded-md sm:rounded-lg shrink-0 h-[30px] sm:h-[34px] w-[30px] sm:w-[34px] flex items-center justify-center cursor-pointer"
                                title="Consultar / Editar elaborado"
                              >
                                <Edit2 size={13} />
                              </button>
                            )}

                            {/* Coste y papelera en la misma fila en móvil para máxima compacidad */}
                            <div className="flex md:hidden items-center gap-1 shrink-0 ml-auto pl-1">
                              <span className="font-bold text-teal-700 text-[11px] sm:text-xs font-mono bg-teal-50 border border-teal-100 px-1.5 py-0.5 rounded whitespace-nowrap">
                                {cost.toFixed(2)} €
                              </span>
                              <button
                                type="button"
                                disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                                onClick={() => removeRecipeIngredient(index)}
                                className="p-1 text-stone-400 hover:text-red-600 active:bg-red-50 rounded transition-colors h-[28px] w-[28px] flex items-center justify-center shrink-0 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                                title="Eliminar"
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </div>
                          
                          {/* Fila 2: En móvil, 2 columnas compactas (Preelaboración y Pesos/Unidades) */}
                          <div className="grid grid-cols-2 md:contents gap-1.5 sm:gap-2">
                            <div className="w-full md:w-36 lg:w-40 shrink-0 md:pt-3 relative">
                              <div className="hidden md:block text-[9px] md:absolute md:top-0 md:left-1 text-stone-500 font-medium uppercase tracking-wider mb-0.5 md:mb-0">
                                Preelaborar
                              </div>
                              <input
                                type="text"
                                value={ri.preparation || ''}
                                onChange={e => updateRecipeIngredient(index, 'preparation', e.target.value)}
                                placeholder="Preelaborar..."
                                disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                                className="w-full px-2 py-1 md:py-1.5 h-[30px] sm:h-[34px] text-xs sm:text-[13px] bg-white border border-orange-200 rounded-md sm:rounded-lg focus:outline-none focus:ring-1 sm:focus:ring-2 focus:ring-teal-500 placeholder-stone-400 disabled:opacity-50 disabled:cursor-not-allowed"
                                title="Preelaboración (corte, limpieza, etc.)"
                              />
                            </div>

                            <div className="w-full md:w-52 lg:w-56 shrink-0 md:pt-3 relative">
                              <RecipeIngredientInput
                                ri={ri}
                                index={index}
                                selectedIng={selectedIng}
                                subRecipe={subRecipe}
                                editingId={editingId}
                                recipes={recipes}
                                updateRecipeIngredient={updateRecipeIngredient}
                                canEditField={canEditField}
                                autoFocusNet={focusedNetIndex === index}
                                onNetFocused={() => setFocusedNetIndex(null)}
                              />
                            </div>
                          </div>

                          {/* Coste y papelera solo en escritorio */}
                          <div className="hidden md:block w-20 lg:w-24 text-right font-bold text-teal-700 pt-[22px] text-sm shrink-0 font-mono">
                            {cost.toFixed(2)} €
                          </div>
                          <div className="hidden md:block pt-3 shrink-0">
                            <button
                              type="button"
                              disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                              onClick={() => removeRecipeIngredient(index)}
                              className="p-1.5 text-stone-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors h-[34px] flex items-center justify-center disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                              title="Eliminar ingrediente"
                            >
                              <Trash2 size={16} />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                    {formData.ingredients.length === 0 && (
                      <div className="text-center py-4 sm:py-6 text-stone-500 text-xs sm:text-sm border-2 border-dashed border-orange-200 rounded-lg sm:rounded-xl">
                        No hay ingredientes añadidos.
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-1.5 sm:gap-4 mt-2 sm:mt-4">
                      <button
                        type="button"
                        disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                        onClick={addIngredientToRecipe}
                        className="w-full py-1.5 sm:py-3 border-2 border-dashed border-stone-300 rounded-lg sm:rounded-xl text-stone-600 hover:text-teal-600 hover:border-teal-300 hover:bg-teal-50 transition-colors flex items-center justify-center gap-1 font-medium text-xs sm:text-sm disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <Plus size={15} /> Añadir ingrediente
                      </button>

                      <button
                        type="button"
                        disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                        onClick={addElaboradoToRecipe}
                        className="w-full py-1.5 sm:py-3 border-2 border-dashed border-indigo-200 rounded-lg sm:rounded-xl text-indigo-500 hover:text-indigo-600 hover:border-indigo-300 hover:bg-indigo-50 transition-colors flex items-center justify-center gap-1 font-medium text-xs sm:text-sm disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                      >
                        <Plus size={15} /> Añadir elaborado
                      </button>

                      {appUser?.role !== 'docente' && (
                        <button
                          type="button"
                          disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                          onClick={() => setIsIngredientModalOpen(true)}
                          className="w-full py-1 sm:py-2 bg-white border border-orange-200 shadow-2xs text-stone-600 hover:text-teal-600 hover:border-teal-300 hover:bg-teal-50 transition-colors flex items-center justify-center gap-1 rounded-md sm:rounded-xl text-[11px] sm:text-xs font-medium disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <Plus size={12} /> Nuevo ingrediente
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'escandallo') : false}
                        onClick={() => setIsElaboradoModalOpen(true)}
                        className={`w-full py-1 sm:py-2 bg-white border border-orange-200 shadow-2xs text-stone-600 hover:text-indigo-600 hover:border-indigo-300 hover:bg-indigo-50 transition-colors flex items-center justify-center gap-1 rounded-md sm:rounded-xl text-[11px] sm:text-xs font-medium disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer ${
                          appUser?.role === 'docente' ? 'col-span-2' : ''
                        }`}
                      >
                        <Plus size={12} /> Nuevo elaborado
                      </button>
                    </div>
                  </div>
                </div>

                <div id="sec-pasos">
                  <div className="flex justify-between items-center mb-1.5 sm:mb-3">
                    <label className="block text-xs sm:text-sm font-bold text-stone-900">
                      {formData.type !== 'elaborado' ? 'Pasos' : 'Pasos de receta'}
                    </label>
                    <span className="text-[11px] sm:text-xs text-stone-500 font-medium">
                      {formData.steps.length} {formData.steps.length === 1 ? 'paso' : 'pasos'}
                    </span>
                  </div>
                  
                  <div className="space-y-1.5 sm:space-y-3">
                    {formData.steps.map((step, index) => {
                      const parsed = parseStepStr(step);
                      return (
                        <div key={index} className="flex flex-col md:flex-row gap-1.5 sm:gap-3 items-stretch md:items-start bg-stone-50 p-2 sm:p-3 rounded-lg sm:rounded-xl border border-orange-200">
                          <div className="flex items-center justify-between gap-1.5 w-full md:w-auto self-stretch shrink-0">
                            <div className="flex items-center gap-1.5">
                              <div className="font-bold text-stone-500 text-xs sm:text-sm w-5 text-center shrink-0">{index + 1}.</div>
                              {formData.type !== 'elaborado' && (
                                <div className="flex items-center gap-1 bg-white border border-orange-200 px-1.5 py-0.5 sm:px-2 sm:py-1.5 rounded-md sm:rounded-lg shrink-0">
                                  <span className="text-[9px] sm:text-[10px] text-stone-500 font-medium font-sans">Tiempo:</span>
                                  <input
                                    type="number"
                                    min={0}
                                    max={59}
                                    value={parsed.minutes || ''}
                                    placeholder="Min"
                                    disabled={editingId ? !isOwner(recipes.find(r => r.id === editingId)!) : false}
                                    onChange={e => updateStepMinutes(index, parseInt(e.target.value, 10) || 0)}
                                    className="w-8 sm:w-10 text-center text-xs border-b border-orange-200 focus:outline-none focus:border-teal-500 font-mono font-bold text-teal-700"
                                  />
                                  <span className="text-stone-400 text-xs font-bold">:</span>
                                  <input
                                    type="number"
                                    min={0}
                                    max={59}
                                    value={parsed.seconds || ''}
                                    placeholder="Seg"
                                    disabled={editingId ? !isOwner(recipes.find(r => r.id === editingId)!) : false}
                                    onChange={e => updateStepSeconds(index, parseInt(e.target.value, 10) || 0)}
                                    className="w-8 sm:w-10 text-center text-xs border-b border-orange-200 focus:outline-none focus:border-teal-500 font-mono font-bold text-teal-700"
                                  />
                                </div>
                              )}
                            </div>
                            <button
                              type="button"
                              disabled={editingId ? !isOwner(recipes.find(r => r.id === editingId)!) : false}
                              onClick={() => removeStep(index)}
                              className="md:hidden p-1 text-stone-400 hover:text-red-600 rounded transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
                              title="Eliminar paso"
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                          <textarea
                            ref={el => {
                              if (el && newlyAddedStepIndex === index) {
                                el.focus();
                                el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                                setNewlyAddedStepIndex(null);
                              }
                            }}
                            required
                            rows={2}
                            value={formData.type !== 'elaborado' ? parsed.text : step}
                            disabled={editingId ? !isOwner(recipes.find(r => r.id === editingId)!) : false}
                            onChange={e => {
                              if (formData.type !== 'elaborado') {
                                updateStepText(index, e.target.value);
                              } else {
                                updateStep(index, e.target.value);
                              }
                            }}
                            className="flex-1 px-2.5 sm:px-3 py-1.5 sm:py-2 bg-white border border-orange-200 rounded-md sm:rounded-lg focus:outline-none focus:ring-1 sm:focus:ring-2 focus:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed text-xs sm:text-sm text-stone-800"
                            placeholder={formData.type !== 'elaborado' ? 'Ej: Marcar carne, regenerar puré, montar plato...' : 'Describe este paso de la elaboración...'}
                          />
                          <button
                            type="button"
                            disabled={editingId ? !isOwner(recipes.find(r => r.id === editingId)!) : false}
                            onClick={() => removeStep(index)}
                            className="hidden md:block p-2 text-stone-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors mt-1 disabled:opacity-30 disabled:cursor-not-allowed"
                            title="Eliminar paso"
                          >
                            <Trash2 size={18} />
                          </button>
                        </div>
                      );
                    })}
                    {formData.steps.length === 0 && (
                      <div className="text-center py-4 sm:py-6 text-stone-500 text-xs sm:text-sm border-2 border-dashed border-orange-200 rounded-lg sm:rounded-xl">
                        No hay pasos añadidos.
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={editingId ? !isOwner(recipes.find(r => r.id === editingId)!) : false}
                      onClick={addStep}
                      className="w-full py-1.5 sm:py-3 border-2 border-dashed border-stone-300 rounded-lg sm:rounded-xl text-stone-600 hover:text-teal-600 hover:border-teal-300 hover:bg-teal-50 transition-colors flex items-center justify-center gap-1.5 font-medium text-xs sm:text-base disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Plus size={16} /> Añadir paso
                    </button>
                  </div>
                </div>

                <div id="sec-material">
                  <div className="flex justify-between items-center mb-1.5 sm:mb-3">
                    <label className="block text-xs sm:text-sm font-bold text-stone-900">Material y Equipamiento</label>
                    <span className="text-[11px] sm:text-xs text-stone-500 font-medium">
                      {formData.equipment.length} items
                    </span>
                  </div>
                  
                  <div className="space-y-1.5 sm:space-y-3">
                    {formData.equipment.map((eq, index) => (
                      <div key={index} className="flex gap-1.5 sm:gap-2 items-center bg-white p-1.5 px-2.5 sm:p-2 sm:px-3 rounded-lg border border-orange-200 shadow-2xs relative">
                        <div className="font-bold text-stone-400 text-xs w-4 text-center shrink-0">•</div>
                        <input
                          type="text"
                          required
                          value={eq}
                          disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'logistica') : false}
                          data-equipment-input={index}
                          onChange={e => updateEquipment(index, e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              addEquipment();
                              setTimeout(() => {
                                const nextInput = document.querySelector(`[data-equipment-input="${index + 1}"]`) as HTMLInputElement;
                                if (nextInput) nextInput.focus();
                              }, 0);
                            }
                          }}
                          className="flex-1 px-2.5 py-1 sm:py-2 h-[30px] sm:h-auto text-xs sm:text-sm bg-white border border-orange-200 rounded-md sm:rounded-lg focus:outline-none focus:ring-1 sm:focus:ring-2 focus:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed"
                          placeholder="Ej: 1 sartén, 1 batidora..."
                        />
                        <button
                          type="button"
                          disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'logistica') : false}
                          onClick={() => removeEquipment(index)}
                          className="p-1 sm:p-2 text-stone-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors disabled:opacity-30 disabled:cursor-not-allowed shrink-0"
                          title="Eliminar material"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    ))}
                    {formData.equipment.length === 0 && (
                      <div className="text-center py-4 sm:py-6 text-stone-500 text-xs sm:text-sm border-2 border-dashed border-orange-200 rounded-lg sm:rounded-xl">
                        No hay material añadido.
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'logistica') : false}
                      onClick={addEquipment}
                      className="w-full py-1.5 sm:py-3 border-2 border-dashed border-stone-300 rounded-lg sm:rounded-xl text-stone-600 hover:text-teal-600 hover:border-teal-300 hover:bg-teal-50 transition-colors flex items-center justify-center gap-1.5 font-medium text-xs sm:text-base disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer"
                    >
                      <Plus size={16} /> Añadir material
                    </button>
                  </div>
                </div>

                {formData.type !== 'elaborado' && (
                  <div id="sec-mise">
                    <label className="block text-xs sm:text-sm font-bold text-stone-900 mb-1">Mise en place</label>
                    <textarea
                      rows={2}
                      value={formData.miseEnPlace}
                      disabled={editingId ? !isOwner(recipes.find(r => r.id === editingId)!) : false}
                      onChange={e => setFormData({ ...formData, miseEnPlace: e.target.value })}
                      className="w-full px-2.5 sm:px-3 py-1.5 sm:py-2 text-xs sm:text-sm bg-white border border-orange-200 rounded-md sm:rounded-lg focus:outline-none focus:ring-1 sm:focus:ring-2 focus:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed"
                      placeholder="Describe la mise en place necesaria..."
                    />
                  </div>
                )}

                {formData.type !== 'elaborado' && (
                  <div className="mt-4 sm:mt-8 border-t border-orange-200 pt-3 sm:pt-6">
                    <div className="flex justify-between items-center mb-1.5 sm:mb-3">
                      <label className="block text-xs sm:text-sm font-bold text-stone-900">Tareas para Lista de Trabajo</label>
                      <button
                        type="button"
                        disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'tareas') : false}
                        onClick={addWorkListTask}
                        className="text-xs sm:text-sm text-teal-600 hover:text-teal-700 font-medium flex items-center gap-1 disabled:opacity-30 disabled:cursor-not-allowed"
                      >
                        <Plus size={15} /> Añadir Tarea
                      </button>
                    </div>
                    <p className="text-[11px] sm:text-xs text-stone-500 mb-2 sm:mb-4">Estas tareas se añadirán automáticamente cuando agregues esta receta a una Lista de Trabajo de Producción.</p>
                    
                    <div className="space-y-1.5 sm:space-y-3">
                      {formData.workListTasks.map((task, index) => {
                        const processes = settings?.processes || [];
                        const currentProcessLower = task.process?.toLowerCase().trim() || '';
                        const processOptions = [...processes];
                        if (currentProcessLower && !processes.map(p => p.toLowerCase()).includes(currentProcessLower)) {
                          processOptions.push(task.process);
                        }

                        return (
                          <div key={task.id} className="flex flex-col sm:flex-row gap-1.5 sm:gap-3 items-stretch sm:items-center bg-stone-50 p-2 sm:p-3 rounded-lg sm:rounded-xl border border-orange-200">
                            <div className="flex-1 sm:max-w-[200px]">
                              <select
                                required
                                value={task.process}
                                disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'tareas') : false}
                                onChange={e => updateWorkListTask(index, 'process', e.target.value)}
                                className="w-full px-2.5 py-1 sm:py-2 text-xs sm:text-sm bg-white border border-orange-200 rounded-md sm:rounded-lg focus:outline-none focus:ring-1 sm:focus:ring-2 focus:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed uppercase font-medium text-orange-900 h-[30px] sm:h-auto"
                              >
                                <option value="">-- Proceso --</option>
                                {processOptions.map((p, i) => (
                                  <option key={i} value={p}>
                                    {p.toUpperCase()}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div className="flex-1 flex items-center gap-1.5">
                              <input
                                type="text"
                                required
                                value={task.element}
                                disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'tareas') : false}
                                onChange={e => updateWorkListTask(index, 'element', e.target.value)}
                                className="flex-1 px-2.5 py-1 sm:py-2 text-xs sm:text-sm bg-white border border-orange-200 rounded-md sm:rounded-lg focus:outline-none focus:ring-1 sm:focus:ring-2 focus:ring-teal-500 disabled:opacity-50 disabled:cursor-not-allowed text-stone-900 h-[30px] sm:h-auto"
                                placeholder="Ej: PESCADO CEVICHE"
                              />
                              <button
                                type="button"
                                disabled={editingId ? !canEditField(recipes.find(r => r.id === editingId)!, 'tareas') : false}
                                onClick={() => removeWorkListTask(index)}
                                className="p-1 sm:p-2 text-stone-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors flex-shrink-0 disabled:opacity-30 disabled:cursor-not-allowed"
                                title="Eliminar tarea"
                              >
                                <Trash2 size={16} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                      {formData.workListTasks.length === 0 && (
                        <div className="text-center py-4 sm:py-6 text-stone-500 text-xs sm:text-sm border-2 border-dashed border-orange-200 rounded-lg sm:rounded-xl">
                          No hay tareas configuradas para esta receta.
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <div className="mt-3 sm:mt-8 border-t border-orange-200 pt-2.5 sm:pt-6">
                  <div className="flex items-center gap-2.5 sm:gap-4">
                    <input
                      type="file"
                      ref={imageFileInputRef}
                      accept="image/*"
                      onChange={handleImageUpload}
                      className="hidden"
                      disabled={uploadingImage || (editingId ? !isOwner(recipes.find(r => r.id === editingId)!) : false)}
                    />
                    <button
                      type="button"
                      disabled={uploadingImage || (editingId ? !isOwner(recipes.find(r => r.id === editingId)!) : false)}
                      onClick={() => imageFileInputRef.current?.click()}
                      className="flex-1 py-1.5 sm:py-3 bg-white border-2 border-dashed border-stone-300 rounded-lg sm:rounded-xl text-stone-600 hover:text-teal-600 hover:border-teal-300 hover:bg-teal-50 transition-colors flex items-center justify-center gap-1.5 font-medium text-xs sm:text-sm disabled:opacity-50 cursor-pointer"
                    >
                      <Camera size={15} />
                      {uploadingImage ? 'Subiendo...' : (formData.imageUrl ? 'Cambiar Foto' : 'Añadir Foto')}
                    </button>
                    {formData.imageUrl && (
                      <img src={formData.imageUrl} alt="Vista previa" className="w-10 h-10 sm:w-12 sm:h-12 object-cover rounded-md sm:rounded-lg border border-orange-200 shrink-0" />
                    )}
                  </div>
                </div>
              </div>
            
              <div className="p-2 sm:p-6 border-t border-orange-200 flex justify-end gap-2 bg-stone-50 rounded-none sm:rounded-b-2xl shrink-0">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-3.5 py-1.5 sm:px-5 sm:py-2.5 text-stone-600 hover:bg-stone-200 rounded-lg sm:rounded-xl text-xs sm:text-base font-medium transition-colors cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-4 py-1.5 sm:px-5 sm:py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-lg sm:rounded-xl text-xs sm:text-base font-medium transition-colors cursor-pointer"
                >
                  Guardar Receta
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <CreateIngredientModal
        isOpen={isIngredientModalOpen}
        onClose={() => {
          setIsIngredientModalOpen(false);
          setEditingIngredientId(null);
        }}
        editingId={editingIngredientId}
        initialData={editingIngredientId ? ingredients.find(i => i.id === editingIngredientId) : undefined}
        onSuccess={(newId) => {
          if (!editingIngredientId) {
            setFormData(prev => ({
              ...prev,
              ingredients: [...prev.ingredients, { ingredientId: newId, quantity: 0 }]
            }));
          }
        }}
      />

      <CreateElaboradoModal
        isOpen={isElaboradoModalOpen}
        onClose={() => setIsElaboradoModalOpen(false)}
        onSuccess={(newId) => {
          setFormData(prev => ({
            ...prev,
            ingredients: [...prev.ingredients, { ingredientId: newId, quantity: 0 }]
          }));
        }}
      />

      <ImportRecipeModal
        isOpen={isImportModalOpen}
        onClose={() => setIsImportModalOpen(false)}
        onApplyRecipe={handleApplyImportedRecipe}
        targetType={type as 'plato' | 'elaborado' | 'bebida'}
      />

      {/* Hidden Print Layout */}
      {printingRecipe && (
        <div 
          style={{ position: 'absolute', left: 0, top: 0, opacity: 0, pointerEvents: "none", zIndex: -1000, width: '794px' }}
          className="print:static print:block print:w-full print:h-auto print:overflow-visible print:opacity-100 print:z-auto print:m-0 print:p-0"
        >
          <div ref={printRef} className="print-container w-[794px] block relative bg-white print:w-full print:block print:h-auto print:overflow-visible print:static print:m-0 print:p-0">
            <style>{`
              .print-container { 
                background-color: #ffffff !important; 
                color: #1c1917 !important; 
                width: 794px !important; 
                box-sizing: border-box !important;
                display: block !important;
              }
              .print-container .text-stone-900 { color: #1c1917 !important; }
              .print-container .text-stone-800 { color: #292524 !important; }
              .print-container .text-orange-900 { color: #44403c !important; }
              .print-container .text-stone-600 { color: #57534e !important; }
              .print-container .text-stone-500 { color: #78716c !important; }
              .print-container .text-stone-400 { color: #a8a29e !important; }
              .print-container .text-teal-900 { color: #134e4a !important; }
              .print-container .text-teal-800 { color: #115e59 !important; }
              .print-container .text-teal-700 { color: #0f766e !important; }
              .print-container .bg-white { background-color: #ffffff !important; }
              .print-container .bg-stone-100 { background-color: #f5f5f4 !important; }
              .print-container .bg-teal-50 { background-color: #f0fdfa !important; }
              .print-container .bg-teal-50\\/50 { background-color: rgba(240, 253, 250, 0.5) !important; }
              .print-container .border-orange-200 { border-color: #e7e5e4 !important; }
              .print-container .border-stone-50 { border-color: #fafaf9 !important; }
              .print-container .border-teal-100 { border-color: #ccfbf1 !important; }
              .print-container .divide-stone-50 > :not([hidden]) ~ :not([hidden]) { border-color: #fafaf9 !important; }
              .print-container .logo-print { max-width: 120px !important; max-height: 56px !important; object-fit: contain !important; }
            
              /* Regla global al principio del CSS para dar margen físico a la impresora */
              @page {
                margin: 1.5cm;
                size: auto;
              }

              /* Bloque @media print para impresión directa y vista de impresión de navegador */
              @media print {
                html,
                body,
                #root,
                .print-container {
                  height: auto !important;
                  min-height: 0 !important;
                  max-height: none !important;
                  margin: 0 !important;
                  padding: 0 !important;
                  background: #ffffff !important;
                  color: #1c1917 !important;
                }

                /* 1. Flujo natural del plato principal y todos sus bloques hijos (cabecera, tabla, diagrama) */
                .recipe-page-sheet:not(.print-elaborado-page),
                .recipe-page-sheet:not(.print-elaborado-page) *,
                .recipe-dish-container,
                .recipe-dish-container *,
                .recipe-dish-header,
                .recipe-meta-bar,
                .recipe-table-container,
                .recipe-flowchart-container {
                  break-before: auto !important;
                  page-break-before: auto !important;
                  height: auto !important;
                  min-height: 0 !important;
                  max-height: none !important;
                }

                /* El plato principal (primer contenedor) no debe provocar un salto de página inicial */
                .recipe-page-sheet:first-child {
                  break-before: auto !important;
                  page-break-before: auto !important;
                  margin-top: 0 !important;
                }

                /* 2. Salto de página limpio aplicado estrictamente al contenedor individual de cada elaborado */
                .print-elaborado-page { 
                  break-before: page !important; 
                  page-break-before: always !important; 
                  margin-top: 0 !important;
                  padding-top: 0.5rem !important;
                }

                /* 3. Eliminar alturas fijas y márgenes superiores/inferiores excesivos */
                .recipe-page-sheet {
                  height: auto !important;
                  min-height: 0 !important;
                  margin-top: 0 !important;
                  margin-bottom: 0 !important;
                  padding-top: 0.5rem !important;
                  padding-bottom: 0.5rem !important;
                  box-sizing: border-box !important;
                  break-inside: auto !important;
                  page-break-inside: auto !important;
                }

                .recipe-dish-header {
                  margin-bottom: 0.5rem !important;
                  padding-bottom: 0.5rem !important;
                }

                /* 4. Tablas: la tabla fluye libremente entre páginas; solo las filas individuales evitan partirse */
                table {
                  break-inside: auto !important;
                  page-break-inside: auto !important;
                  break-before: auto !important;
                  page-break-before: auto !important;
                }

                tr,
                td,
                th {
                  break-inside: avoid !important;
                  page-break-inside: avoid !important;
                  break-before: auto !important;
                  page-break-before: auto !important;
                }

                thead { display: table-header-group !important; }
                tfoot { display: table-row-group !important; }

                /* Elementos atómicos que evitan partirse */
                .print-avoid-break {
                  break-inside: avoid !important;
                  page-break-inside: avoid !important;
                }
              }

              /* Reglas para generador PDF y motor de renderizado */
              .recipe-page-sheet:not(.print-elaborado-page),
              .recipe-page-sheet:not(.print-elaborado-page) *,
              .recipe-dish-container,
              .recipe-dish-container * {
                break-before: auto !important;
                page-break-before: auto !important;
              }

              .print-elaborado-page { 
                break-before: page !important; 
                page-break-before: always !important; 
                margin-top: 0 !important;
                padding-top: 0.5rem !important;
              }

              .recipe-page-sheet:first-child {
                break-before: auto !important;
                page-break-before: auto !important;
              }

              .recipe-dish-header,
              .recipe-meta-bar,
              .recipe-table-container,
              .recipe-flowchart-container {
                break-before: auto !important;
                page-break-before: auto !important;
                height: auto !important;
                min-height: 0 !important;
              }

              .recipe-page-sheet { 
                width: 794px !important; 
                height: auto !important;
                min-height: 0 !important;
                box-sizing: border-box !important; 
                display: block !important;
                break-inside: auto !important;
                page-break-inside: auto !important;
              }

              table {
                break-inside: auto !important;
                page-break-inside: auto !important;
                break-before: auto !important;
                page-break-before: auto !important;
              }

              tr { 
                break-inside: avoid !important; 
                page-break-inside: avoid !important; 
              }

              .print-avoid-break {
                break-inside: avoid !important;
                page-break-inside: avoid !important;
              }

              thead { display: table-header-group !important; }
              tfoot { display: table-row-group !important; }
            `}</style>
            {getPrintableRecipes(printingRecipe, includeSubRecipesInPrint, printPortions).map((item, index, allList) => {
              const printingRecipe = item.recipe;
              const isSubRecipe = item.isSubRecipe;
              const scaleFactor = item.scaleFactor;
              const isScaled = Math.abs(scaleFactor - 1) > 0.001;

              const ingredientsWithCosts = (printingRecipe.ingredients || []).map(ri => {
                const ing = ingredients.find(i => i.id === ri.ingredientId);
                const subRecipe = recipes.find(r => r.id === ri.ingredientId);
                const name = ing ? ing.nameES : (subRecipe ? subRecipe.nameES : 'Desconocido');
                const unit = ri.usePortions ? 'ud' : (ing ? ing.unit : (subRecipe ? subRecipe.yieldUnit || 'ud' : 'ud'));
                const isWeightOrVolume = unit !== 'ud' && unit !== 'unidad';
                const gross = Number(ri.quantity) || 0;
                const waste = ing?.wastePercentage || 0;
                const net = waste === 100 ? 0 : (waste > 0 ? gross * (1 - waste / 100) : gross);

                let realCostPerUnit = 0;
                if (ing) {
                  realCostPerUnit = typeof ing.costPerUnit === 'number' && !isNaN(ing.costPerUnit) ? ing.costPerUnit : 0;
                } else if (subRecipe) {
                  let subTotal = (typeof subRecipe.totalCost === 'number' && subRecipe.totalCost > 0)
                    ? subRecipe.totalCost
                    : calculateRecipeTotalCost(subRecipe.ingredients || [], ingredients, recipes);
                  if (ri.usePortions && subRecipe.portions && Number(subRecipe.portions) > 0) {
                    realCostPerUnit = subTotal / Number(subRecipe.portions);
                  } else {
                    const div = (subRecipe.yieldQuantity && Number(subRecipe.yieldQuantity) > 0) ? Number(subRecipe.yieldQuantity) : 1;
                    realCostPerUnit = subTotal / div;
                  }
                }
                const itemTotalCost = realCostPerUnit * gross;

                return {
                  ri,
                  ing,
                  subRecipe,
                  name,
                  unit,
                  isWeightOrVolume,
                  gross,
                  waste,
                  net,
                  realCostPerUnit,
                  itemTotalCost
                };
              });

              const totals = ingredientsWithCosts.reduce(
                (acc, row) => {
                  if (row.isWeightOrVolume) {
                    acc.grossWeightKg += row.gross;
                    acc.netWeightKg += row.net;
                  } else {
                    acc.grossUnits += row.gross;
                    acc.netUnits += row.net;
                  }
                  acc.calculatedTotalCost += row.itemTotalCost;
                  return acc;
                },
                { grossWeightKg: 0, netWeightKg: 0, grossUnits: 0, netUnits: 0, calculatedTotalCost: 0 }
              );

              const displayTotalCost = totals.calculatedTotalCost > 0
                ? Number(totals.calculatedTotalCost.toFixed(2))
                : (typeof printingRecipe.totalCost === 'number' && printingRecipe.totalCost > 0
                    ? Number(printingRecipe.totalCost.toFixed(2))
                    : Number(calculateRecipeTotalCost(printingRecipe.ingredients || [], ingredients, recipes).toFixed(2)));

              return (
                <React.Fragment key={printingRecipe.id + '_' + index}>
                  <div 
                    className={`recipe-page-sheet break-inside-avoid ${isSubRecipe ? 'print:break-before-page print-elaborado-page print:mt-0 print:pt-2' : 'recipe-dish-container print:break-before-auto print:mt-0'} px-3 py-2 relative text-stone-900 font-serif w-[794px] bg-white print:w-full print:block print:h-auto print:min-h-0 print:overflow-visible print:box-border print:text-stone-900 print:static`}
                    style={{ pageBreakInside: 'avoid' }}
                  >
                    <div className="z-10 w-full print:block print:h-auto print:overflow-visible">
                <div className="recipe-dish-header border-b border-orange-200 pb-2 mb-2 flex justify-between items-start print:block print:break-before-auto print:h-auto print:min-h-0 print:overflow-visible print:mb-2 print:pb-2">
                  <div>
                    <div className="text-stone-400 text-[8px] tracking-[0.25em] uppercase mb-1 font-sans font-medium flex items-center gap-1.5 flex-wrap">
                      {isSubRecipe && (
                        <span className="bg-amber-100 text-amber-900 border border-amber-300 font-bold px-1.5 py-0.5 rounded text-[8px] uppercase tracking-normal">
                          Elaborado Base (Pág. {index + 1})
                        </span>
                      )}
                      <span>
                        {currentPrintMode === 'technical'
                          ? 'Ficha Técnica de Cocina · Sin Datos Económicos'
                          : currentPrintMode === 'costing'
                            ? 'Escandallo Detallado · Control de Costes y Rendimientos'
                            : 'Ficha Técnica de Producción y Escandallo Completo'}
                      </span>
                      {isScaled && (
                        <span className="bg-teal-100 text-teal-800 border border-teal-300 font-bold px-1.5 py-0.5 rounded text-[8px] uppercase tracking-normal">
                          {printingRecipe.type === 'elaborado' 
                            ? `Cantidad escalada: ${printingRecipe.yieldQuantity} ${printingRecipe.yieldUnit || 'kg'}` 
                            : `Escalado: ${printingRecipe.portions} raciones`} (x{scaleFactor.toFixed(2)})
                        </span>
                      )}
                      {isSubRecipe && item.parentDishName && (
                        <span className="text-stone-500 font-medium tracking-normal text-[8.5px]">
                          · Para plato: <strong className="text-stone-700">{item.parentDishName}</strong> ({item.parentPortions} rac.)
                        </span>
                      )}
                    </div>
                    <h1 className="text-lg font-display font-medium text-stone-800 tracking-tight mb-1">{printingRecipe.nameES}</h1>
                    {printingRecipe.nameEN && <h2 className="text-xs text-stone-500 italic mb-1">{printingRecipe.nameEN}</h2>}
                    {printingRecipe.descriptionES && <p className="text-[10px] text-stone-500 italic font-sans mb-1.5 max-w-lg leading-relaxed">{printingRecipe.descriptionES}</p>}
                  </div>
                  <img 
                    src={settings?.logoUrl || '/logo.png'} 
                    alt="Logo" 
                    className="logo-print max-h-12 max-w-[120px] object-contain" 
                    crossOrigin="anonymous" 
                  />
                </div>
                
                <div className="recipe-meta-bar flex flex-wrap items-center gap-x-4 gap-y-1.5 text-stone-500 text-[9px] font-sans mb-2.5 pb-2 border-b border-stone-100 print:block print:break-before-auto print:h-auto print:min-h-0 print:overflow-visible">
                    {/* Coste Total - Claramente visible y destacado */}
                    <div className="flex items-center gap-1.5 bg-teal-50 px-2.5 py-1 rounded-md border border-teal-200">
                      <span className="font-bold text-teal-900 uppercase tracking-wider text-[8.5px]">
                        Coste Total{currentPrintMode === 'technical' ? ' Estimado' : ''}:
                      </span>
                      <span className="text-teal-700 font-bold font-mono text-[11px]">{displayTotalCost.toFixed(2)} €</span>
                    </div>

                    {/* Coste Unitario para platos: Coste/Ración */}
                    {printingRecipe.type !== 'elaborado' && printingRecipe.portions && Number(printingRecipe.portions) > 0 && (
                      <div className="flex items-center gap-1.5 bg-stone-50 px-2 py-1 rounded-md border border-stone-200">
                        <span className="font-bold text-stone-500 uppercase tracking-wider text-[8.5px]">
                          Coste/Ración{currentPrintMode === 'technical' ? ' Est.' : ''}:
                        </span>
                        <span className="text-stone-800 font-bold font-mono text-[10.5px]">
                          {(displayTotalCost / Number(printingRecipe.portions)).toFixed(2)} €/rac
                        </span>
                      </div>
                    )}

                    {/* Coste Unitario para elaborados: Coste/kg o Coste/ud */}
                    {printingRecipe.type === 'elaborado' && printingRecipe.yieldQuantity && Number(printingRecipe.yieldQuantity) > 0 && (
                      <div className="flex items-center gap-1.5 bg-stone-50 px-2 py-1 rounded-md border border-stone-200">
                        <span className="font-bold text-stone-500 uppercase tracking-wider text-[8.5px]">
                          Coste/{printingRecipe.yieldUnit || 'kg'}{currentPrintMode === 'technical' ? ' Est.' : ''}:
                        </span>
                        <span className="text-stone-800 font-bold font-mono text-[10.5px]">
                          {(displayTotalCost / Number(printingRecipe.yieldQuantity)).toFixed(2)} €/{printingRecipe.yieldUnit || 'kg'}
                        </span>
                      </div>
                    )}

                    {printingRecipe.portions && printingRecipe.type !== 'elaborado' && (
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-stone-400 uppercase tracking-widest">Raciones:</span>
                        <span className="text-orange-900 font-bold">
                          {printingRecipe.portions}
                          {item.originalPortions && item.originalPortions !== printingRecipe.portions && (
                            <span className="text-stone-400 font-normal ml-1 text-[8px]">
                              (Base: {item.originalPortions})
                            </span>
                          )}
                        </span>
                      </div>
                    )}
                    {(totals.grossWeightKg > 0 || totals.grossUnits > 0) && (
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-stone-400 uppercase tracking-widest">Peso Bruto Total:</span>
                        <span className="text-stone-800 font-bold font-mono">
                          {totals.grossWeightKg > 0 ? `${totals.grossWeightKg.toFixed(3)} kg` : `${totals.grossUnits.toFixed(3)} ud`}
                        </span>
                      </div>
                    )}
                    {(totals.netWeightKg > 0 || totals.netUnits > 0) && (
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-teal-800 uppercase tracking-widest">Peso Neto Total:</span>
                        <span className="text-teal-800 font-bold font-mono">
                          {totals.netWeightKg > 0 ? `${totals.netWeightKg.toFixed(3)} kg` : `${totals.netUnits.toFixed(3)} ud`}
                        </span>
                        {printingRecipe.portions && printingRecipe.type !== 'elaborado' && Number(printingRecipe.portions) > 0 && totals.netWeightKg > 0 && (
                          <span className="text-teal-600 text-[8px] font-mono">
                            ({((totals.netWeightKg / Number(printingRecipe.portions)) * 1000).toFixed(0)} g/rac)
                          </span>
                        )}
                      </div>
                    )}
                    {totals.grossUnits > 0 && totals.grossWeightKg > 0 && (
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-stone-400 uppercase tracking-widest">Unidades:</span>
                        <span className="text-stone-700 font-bold font-mono">{totals.grossUnits} ud</span>
                      </div>
                    )}
                    {printingRecipe.type === 'elaborado' && printingRecipe.yieldUnit === 'ud' && (() => {
                      const unitWeightText = getRecipeUnitWeightDisplay(printingRecipe, ingredients, recipes);
                      return unitWeightText ? (
                        <div className="flex items-center gap-1.5">
                          <span className="font-bold text-stone-400 uppercase tracking-widest">Peso por unidad:</span>
                          <span className="text-orange-900 font-bold">{unitWeightText}</span>
                        </div>
                      ) : null;
                    })()}
                    {printingRecipe.yieldQuantity && (
                      <div className="flex items-center gap-1.5">
                        <span className="font-bold text-stone-400 uppercase tracking-widest">
                          {printingRecipe.yieldUnit === 'ud' ? 'Rendimiento:' : 'Cantidad Resultante:'}
                        </span>
                        <span className="text-orange-900 font-bold">
                          {printingRecipe.yieldQuantity} {printingRecipe.yieldUnit || 'kg'}
                          {item.originalYield && item.originalYield !== printingRecipe.yieldQuantity && (
                            <span className="text-stone-400 font-normal ml-1 text-[8px]">
                              (Base: {item.originalYield} {printingRecipe.yieldUnit || 'kg'})
                            </span>
                          )}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-stone-400 uppercase tracking-widest">Autor:</span>
                      <span className="text-orange-900">{printingRecipe.createdBy}</span>
                    </div>
                </div>

              <div className="space-y-3.5 print:space-y-2 print:block print:w-full print:h-auto print:overflow-visible print:break-before-auto">
                <div className="recipe-table-container print:block print:w-full print:h-auto print:overflow-visible print:break-inside-avoid print:break-before-auto">
                  <h3 className="text-[10px] font-bold mb-2 uppercase tracking-[0.2em] text-stone-800 border-b border-orange-200 pb-1 font-sans">
                    {currentPrintMode === 'technical' ? 'Ingredientes y Preelaboración' : 'Escandallo Detallado'}
                  </h3>
                  <table className="w-full text-[10px] text-left mb-3 font-sans table-fixed border-collapse print:break-inside-avoid print:break-before-auto">
                    <thead>
                      <tr className="text-stone-400 uppercase tracking-wider border-b border-orange-200 font-sans text-[9px] print:break-inside-avoid">
                        {currentPrintMode === 'technical' ? (
                          <>
                            <th className="py-2.5 px-2 font-medium w-[36%]">Ingrediente / Elaborado</th>
                            <th className="py-2.5 px-2 font-medium w-[26%]">Preelaboración</th>
                            <th className="py-2.5 px-2 font-medium text-right w-[19%]">Peso Bruto</th>
                            <th className="py-2.5 px-2 font-medium text-right w-[19%]">Peso Neto</th>
                          </>
                        ) : currentPrintMode === 'costing' ? (
                          <>
                            <th className="py-2.5 px-2 font-medium w-[28%]">Ingrediente / Elaborado</th>
                            <th className="py-2.5 px-2 font-medium text-center w-[12%]">% Merma</th>
                            <th className="py-2.5 px-2 font-medium text-right w-[15%]">Peso Bruto</th>
                            <th className="py-2.5 px-2 font-medium text-right w-[15%]">Peso Neto</th>
                            <th className="py-2.5 px-2 font-medium text-right w-[14%]">Coste/Ud</th>
                            <th className="py-2.5 px-2 font-medium text-right w-[16%]">Total</th>
                          </>
                        ) : (
                          <>
                            <th className="py-2.5 px-2 font-medium w-[24%]">Ingrediente / Elaborado</th>
                            <th className="py-2.5 px-2 font-medium w-[20%]">Preelaboración</th>
                            <th className="py-2.5 px-2 font-medium text-right w-[14%]">Peso Bruto</th>
                            <th className="py-2.5 px-2 font-medium text-right w-[14%]">Peso Neto</th>
                            <th className="py-2.5 px-2 font-medium text-right w-[13%]">Coste/Ud</th>
                            <th className="py-2.5 px-2 font-medium text-right w-[15%]">Total</th>
                          </>
                        )}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100 font-sans">
                      {ingredientsWithCosts.map((rowItem, idx) => {
                        const { name, unit, gross, waste, net, realCostPerUnit, itemTotalCost, ri } = rowItem;
                        const formattedGross = gross.toFixed(3);
                        const formattedNet = net.toFixed(3);

                        return (
                          <tr key={idx} className="hover:bg-stone-50 print-avoid-break print:break-inside-avoid">
                            <td className="py-2.5 px-2 font-medium text-stone-800 break-words">{name}</td>
                            {currentPrintMode === 'costing' ? (
                              <td className="py-2.5 px-2 text-center text-stone-500 font-mono text-[9.5px]">
                                {waste > 0 ? `${waste}%` : '-'}
                              </td>
                            ) : (
                              <td className="py-2.5 px-2 text-stone-600 break-words">{ri.preparation || '-'}</td>
                            )}
                            <td className="py-2.5 px-2 text-right text-stone-700 whitespace-nowrap font-mono">{formattedGross} {unit}</td>
                            <td className="py-2.5 px-2 text-right text-teal-800 font-semibold whitespace-nowrap font-mono bg-teal-50/40">
                              {formattedNet} {unit}
                              {currentPrintMode !== 'costing' && waste > 0 && (
                                <span className="text-[8px] text-stone-400 block font-sans font-normal">(-{waste}% merma)</span>
                              )}
                            </td>
                            {currentPrintMode !== 'technical' && (
                              <>
                                <td className="py-2.5 px-2 text-right text-stone-500 whitespace-nowrap font-mono">{realCostPerUnit.toFixed(2)} €</td>
                                <td className="py-2.5 px-2 text-right font-bold text-stone-800 whitespace-nowrap font-mono">{itemTotalCost.toFixed(2)} €</td>
                              </>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                    <tfoot className="print-avoid-split print-avoid-break font-sans print:break-inside-avoid">
                      {currentPrintMode === 'technical' ? (
                        <>
                          <tr className="border-t-2 border-stone-300 font-bold text-stone-900 text-[10px] print-avoid-split print:break-inside-avoid">
                            <td colSpan={2} className="py-2 px-2 uppercase tracking-wider text-[9px] text-stone-600">
                              Totales ({printingRecipe.ingredients.length} elementos{totals.grossUnits > 0 ? ` · ${totals.grossUnits.toFixed(3)} ud` : ''})
                            </td>
                            <td className="py-2 px-2 text-right font-mono text-stone-800 whitespace-nowrap font-bold">
                              {totals.grossWeightKg > 0 ? `${totals.grossWeightKg.toFixed(3)} kg` : (totals.grossUnits > 0 ? `${totals.grossUnits.toFixed(3)} ud` : '-')}
                            </td>
                            <td className="py-2 px-2 text-right font-mono text-teal-800 font-bold whitespace-nowrap bg-teal-50/50">
                              {totals.netWeightKg > 0 ? `${totals.netWeightKg.toFixed(3)} kg` : (totals.netUnits > 0 ? `${totals.netUnits.toFixed(3)} ud` : '-')}
                            </td>
                          </tr>
                          <tr className="border-t border-stone-200 text-[9.5px] print-avoid-split print:break-inside-avoid bg-stone-50/60">
                            <td colSpan={2} className="py-1.5 px-2 uppercase tracking-wider text-[8.5px] font-bold text-stone-500">
                              Coste Total Estimado de Materias Primas:
                            </td>
                            <td colSpan={2} className="py-1.5 px-2 text-right font-mono font-bold text-teal-800 text-[11px]">
                              {displayTotalCost.toFixed(2)} €
                            </td>
                          </tr>
                          {printingRecipe.portions && printingRecipe.type !== 'elaborado' && Number(printingRecipe.portions) > 0 && totals.netWeightKg > 0 && (
                            <tr className="border-t border-stone-100 text-[9px] text-stone-600 print-avoid-split print:break-inside-avoid">
                              <td colSpan={3} className="py-1 px-2 text-right uppercase tracking-wider text-stone-500">
                                Peso neto por ración ({printingRecipe.portions} raciones):
                              </td>
                              <td className="py-1 px-2 text-right font-mono font-bold text-stone-800 whitespace-nowrap bg-teal-50/50">
                                {((totals.netWeightKg / Number(printingRecipe.portions)) * 1000).toFixed(1)} g
                              </td>
                            </tr>
                          )}
                        </>
                      ) : (
                        <>
                          <tr className="border-t-2 border-stone-300 font-bold text-stone-900 text-[10px] print-avoid-split print:break-inside-avoid">
                            <td colSpan={2} className="py-2 px-2 uppercase tracking-wider text-[9px] text-stone-600">
                              Totales ({printingRecipe.ingredients.length} elementos{totals.grossUnits > 0 ? ` · ${totals.grossUnits.toFixed(3)} ud` : ''})
                            </td>
                            <td className="py-2 px-2 text-right font-mono text-stone-800 whitespace-nowrap font-bold">
                              {totals.grossWeightKg > 0 ? `${totals.grossWeightKg.toFixed(3)} kg` : (totals.grossUnits > 0 ? `${totals.grossUnits.toFixed(3)} ud` : '-')}
                            </td>
                            <td className="py-2 px-2 text-right font-mono text-teal-800 font-bold whitespace-nowrap bg-teal-50/50">
                              {totals.netWeightKg > 0 ? `${totals.netWeightKg.toFixed(3)} kg` : (totals.netUnits > 0 ? `${totals.netUnits.toFixed(3)} ud` : '-')}
                            </td>
                            <td className="py-2 px-2 text-right uppercase tracking-wider text-[9px] text-stone-600 font-bold">
                              Total Coste
                            </td>
                            <td className="py-2 px-2 text-right text-teal-700 text-sm whitespace-nowrap font-bold font-mono">
                              {displayTotalCost.toFixed(2)} €
                            </td>
                          </tr>
                          {printingRecipe.portions && printingRecipe.type !== 'elaborado' && Number(printingRecipe.portions) > 0 && (
                            <tr className="border-t border-stone-100 font-sans text-[9px] print-avoid-split print:break-inside-avoid">
                              <td colSpan={2} className="py-1 px-2 text-right text-stone-500 uppercase tracking-wider">
                                Por ración ({printingRecipe.portions} rac.):
                              </td>
                              <td className="py-1 px-2 text-right font-mono text-stone-600 whitespace-nowrap">
                                {totals.grossWeightKg > 0 ? `${((totals.grossWeightKg / Number(printingRecipe.portions)) * 1000).toFixed(0)} g` : '-'}
                              </td>
                              <td className="py-1 px-2 text-right font-mono font-bold text-stone-800 whitespace-nowrap bg-teal-50/50">
                                {totals.netWeightKg > 0 ? `${((totals.netWeightKg / Number(printingRecipe.portions)) * 1000).toFixed(1)} g` : '-'}
                              </td>
                              <td className="py-1 px-2 text-right text-stone-500 uppercase tracking-wider font-semibold">
                                Coste/rac:
                              </td>
                              <td className="py-1 px-2 text-right font-bold text-stone-800 whitespace-nowrap font-mono">
                                {(displayTotalCost / Number(printingRecipe.portions)).toFixed(2)} €
                              </td>
                            </tr>
                          )}
                          {printingRecipe.type === 'elaborado' && printingRecipe.yieldQuantity && Number(printingRecipe.yieldQuantity) > 0 && (
                            <tr className="border-t border-stone-100 font-sans text-[9px] print-avoid-split print:break-inside-avoid">
                              <td colSpan={2} className="py-1 px-2 text-right text-stone-500 uppercase tracking-wider">
                                Por {printingRecipe.yieldUnit || 'kg'} ({printingRecipe.yieldQuantity} {printingRecipe.yieldUnit || 'kg'}):
                              </td>
                              <td className="py-1 px-2 text-right font-mono text-stone-600 whitespace-nowrap">
                                {totals.grossWeightKg > 0 ? `${(totals.grossWeightKg / Number(printingRecipe.yieldQuantity)).toFixed(3)} ${printingRecipe.yieldUnit || 'kg'}` : '-'}
                              </td>
                              <td className="py-1 px-2 text-right font-mono font-bold text-stone-800 whitespace-nowrap bg-teal-50/50">
                                {totals.netWeightKg > 0 ? `${(totals.netWeightKg / Number(printingRecipe.yieldQuantity)).toFixed(3)} ${printingRecipe.yieldUnit || 'kg'}` : '-'}
                              </td>
                              <td className="py-1 px-2 text-right text-stone-500 uppercase tracking-wider font-semibold">
                                Coste/{printingRecipe.yieldUnit || 'kg'}:
                              </td>
                              <td className="py-1 px-2 text-right font-bold text-stone-800 whitespace-nowrap font-mono">
                                {(displayTotalCost / Number(printingRecipe.yieldQuantity)).toFixed(2)} €
                              </td>
                            </tr>
                          )}
                        </>
                      )}
                    </tfoot>
                  </table>
                </div>

                {currentPrintMode !== 'technical' && (
                  <div className="mt-2 p-3.5 rounded-xl bg-stone-50 border border-orange-200 print-avoid-split print-avoid-break font-sans print:break-inside-avoid print:break-before-auto">
                    <h4 className="text-[10px] font-bold uppercase tracking-[0.2em] text-stone-800 mb-2 border-b border-stone-200 pb-1 flex items-center justify-between">
                      <span>Resumen Económico y Rendimientos</span>
                      <span className="text-[8.5px] font-bold text-teal-800 bg-teal-100/70 border border-teal-200 px-2 py-0.5 rounded uppercase">
                        {printingRecipe.type === 'elaborado' ? 'Elaborado Base' : 'Plato Principal'}
                      </span>
                    </h4>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[10px]">
                      <div className="bg-white p-2.5 rounded-lg border border-teal-200 shadow-2xs print-avoid-split print:break-inside-avoid">
                        <span className="text-[8px] uppercase tracking-wider text-teal-800 font-bold block">Coste Total Materias Primas</span>
                        <span className="text-base font-bold text-teal-700 mt-0.5 block font-mono">{displayTotalCost.toFixed(2)} €</span>
                      </div>
                      {printingRecipe.type !== 'elaborado' && printingRecipe.portions && Number(printingRecipe.portions) > 0 ? (
                        <div className="bg-white p-2.5 rounded-lg border border-stone-200 print-avoid-split print:break-inside-avoid">
                          <span className="text-[8px] uppercase tracking-wider text-stone-400 font-semibold block">Coste Unitario por Ración</span>
                          <span className="text-sm font-bold text-stone-800 mt-0.5 block font-mono">
                            {(displayTotalCost / Number(printingRecipe.portions)).toFixed(2)} € / rac
                          </span>
                        </div>
                      ) : printingRecipe.type === 'elaborado' && printingRecipe.yieldQuantity && Number(printingRecipe.yieldQuantity) > 0 ? (
                        <div className="bg-white p-2.5 rounded-lg border border-stone-200 print-avoid-split print:break-inside-avoid">
                          <span className="text-[8px] uppercase tracking-wider text-stone-400 font-semibold block">Coste por {printingRecipe.yieldUnit || 'kg'}</span>
                          <span className="text-sm font-bold text-stone-800 mt-0.5 block font-mono">
                            {(displayTotalCost / Number(printingRecipe.yieldQuantity)).toFixed(2)} € / {printingRecipe.yieldUnit || 'kg'}
                          </span>
                        </div>
                      ) : null}
                      <div className="bg-white p-2.5 rounded-lg border border-stone-200 print-avoid-split print:break-inside-avoid">
                        <span className="text-[8px] uppercase tracking-wider text-stone-400 font-semibold block">Peso Bruto Total</span>
                        <span className="text-sm font-bold text-stone-800 mt-0.5 block font-mono">
                          {totals.grossWeightKg > 0 ? `${totals.grossWeightKg.toFixed(3)} kg` : (totals.grossUnits > 0 ? `${totals.grossUnits.toFixed(3)} ud` : '-')}
                        </span>
                      </div>
                      <div className="bg-white p-2.5 rounded-lg border border-teal-100 print-avoid-split print:break-inside-avoid">
                        <span className="text-[8px] uppercase tracking-wider text-teal-800 font-semibold block">Peso Neto Total</span>
                        <span className="text-sm font-bold text-teal-800 mt-0.5 block font-mono">
                          {totals.netWeightKg > 0 ? `${totals.netWeightKg.toFixed(3)} kg` : (totals.netUnits > 0 ? `${totals.netUnits.toFixed(3)} ud` : '-')}
                        </span>
                        {printingRecipe.portions && printingRecipe.type !== 'elaborado' && Number(printingRecipe.portions) > 0 && totals.netWeightKg > 0 && (
                          <span className="text-[8.5px] text-teal-700 font-mono block mt-0.5">
                            {((totals.netWeightKg / Number(printingRecipe.portions)) * 1000).toFixed(0)} g/ración
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {currentPrintMode !== 'costing' && (
                  <>
                    {printingRecipe.type !== 'elaborado' ? (
                  <div className="grid grid-cols-2 gap-8 print:block print:space-y-3 print:w-full print:h-auto print:overflow-visible print-avoid-split print-avoid-break print:break-inside-avoid print:break-before-auto">
                    <div className="print-avoid-split print:break-inside-avoid">
                      {printingRecipe.miseEnPlace && (
                        <div className="print-avoid-split print-avoid-break print:break-inside-avoid print:break-before-auto">
                          <h3 className="text-xs font-bold mb-3 uppercase tracking-[0.2em] text-stone-850 border-b border-orange-200 pb-1 font-sans">Mise en Place</h3>
                          <p className="text-[10px] text-orange-900 leading-relaxed font-sans whitespace-pre-wrap">{printingRecipe.miseEnPlace}</p>
                        </div>
                      )}
                    </div>

                    <div className="space-y-6 print-avoid-split print:break-inside-avoid">
                      {printingRecipe.equipment && printingRecipe.equipment.length > 0 && (
                        <div className="print-avoid-split print-avoid-break print:break-inside-avoid print:break-before-auto">
                          <h3 className="text-xs font-bold mb-3 uppercase tracking-[0.2em] text-stone-855 border-b border-orange-200 pb-1 font-sans">Material</h3>
                          <ul className="space-y-1.5 list-disc pl-4 text-[10px] text-orange-900 font-sans print-avoid-split">
                            {printingRecipe.equipment.map((eq, idx) => (
                              <li key={idx} className="leading-relaxed pl-1 print-avoid-split print:break-inside-avoid">{eq}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {printingRecipe.sustainabilityTips && printingRecipe.sustainabilityTips.length > 0 && (
                        <div className="bg-teal-50/50 p-3 rounded-xl border border-teal-100 print-avoid-split print-avoid-break print:break-inside-avoid print:break-before-auto">
                          <h3 className="text-[9px] font-bold mb-2 uppercase tracking-[0.2em] text-teal-800 font-sans flex items-center gap-2">
                            <span>🌱</span> Sostenibilidad
                          </h3>
                          <ul className="space-y-1.5 text-[9px] text-teal-900 font-sans print-avoid-split">
                            {printingRecipe.sustainabilityTips.map((tip, idx) => (
                              <li key={idx} className="leading-relaxed print-avoid-split print:break-inside-avoid">• {tip}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-8 print:block print:space-y-3 print:w-full print:h-auto print:overflow-visible print-avoid-split print-avoid-break print:break-inside-avoid print:break-before-auto">
                    <div className="print-avoid-split print:break-inside-avoid">
                      <h3 className="text-xs font-bold mb-3 uppercase tracking-[0.2em] text-stone-800 border-b border-orange-200 pb-1 font-sans">
                        Elaboración
                      </h3>
                      {printingRecipe.steps && printingRecipe.steps.length > 0 ? (
                        <ol className="space-y-2 list-decimal pl-4 text-[10px] text-orange-900 font-sans print-avoid-split">
                          {printingRecipe.steps.map((step, idx) => {
                            const parsed = parseStepStr(step);
                            const hasDuration = parsed.minutes > 0 || parsed.seconds > 0;
                            return (
                              <li key={idx} className="leading-relaxed pl-1 font-sans print-avoid-split print-avoid-break print:break-inside-avoid">
                                <span className="font-semibold text-stone-800">{parsed.text}</span>
                                {hasDuration && (
                                  <span className="ml-1.5 inline-block text-[8px] bg-teal-50 text-teal-700 px-1 py-0.5 rounded font-mono font-bold leading-none select-none">
                                    ⏱️ {parsed.minutes}m {parsed.seconds}s
                                  </span>
                                )}
                              </li>
                            );
                          })}
                        </ol>
                      ) : (
                        <p className="text-[10px] text-stone-400 italic font-sans">No hay pasos definidos.</p>
                      )}
                    </div>

                    <div className="space-y-6 print-avoid-split print:break-inside-avoid">
                      {printingRecipe.miseEnPlace && (
                        <div className="print-avoid-split print:break-inside-avoid print:break-before-auto">
                          <h3 className="text-xs font-bold mb-3 uppercase tracking-[0.2em] text-stone-800 border-b border-orange-200 pb-1 font-sans">Mise en Place</h3>
                          <p className="text-[10px] text-orange-900 leading-relaxed font-sans whitespace-pre-wrap">{printingRecipe.miseEnPlace}</p>
                        </div>
                      )}

                      {printingRecipe.equipment && printingRecipe.equipment.length > 0 && (
                        <div className="print-avoid-split print:break-inside-avoid print:break-before-auto">
                          <h3 className="text-xs font-bold mb-3 uppercase tracking-[0.2em] text-stone-800 border-b border-orange-200 pb-1 font-sans">Material</h3>
                          <ul className="space-y-1.5 list-disc pl-4 text-[10px] text-orange-900 font-sans print-avoid-split">
                            {printingRecipe.equipment.map((eq, idx) => (
                              <li key={idx} className="leading-relaxed pl-1 print-avoid-split print:break-inside-avoid">{eq}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {printingRecipe.sustainabilityTips && printingRecipe.sustainabilityTips.length > 0 && (
                        <div className="bg-teal-50/50 p-3 rounded-xl border border-teal-100 print-avoid-split print:break-inside-avoid print:break-before-auto">
                          <h3 className="text-[9px] font-bold mb-2 uppercase tracking-[0.2em] text-teal-800 font-sans flex items-center gap-2">
                            <span>🌱</span> Sostenibilidad
                          </h3>
                          <ul className="space-y-1.5 text-[9px] text-teal-900 font-sans print-avoid-split">
                            {printingRecipe.sustainabilityTips.map((tip, idx) => (
                              <li key={idx} className="leading-relaxed print-avoid-split print:break-inside-avoid">• {tip}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* PROCESO DE EMPLATADO - DIAGRAMA VISUAL DE SECUENCIA Y TIEMPOS (SINCRONIZACIÓN INVERSA) */}
                {printingRecipe.type !== 'elaborado' && printingRecipe.steps && printingRecipe.steps.length > 0 && (() => {
                  const parsedSteps = printingRecipe.steps.map((step, idx) => {
                    const parsed = parseStepStr(step);
                    const durSec = (parsed.minutes * 60) + parsed.seconds;
                    return {
                      index: idx + 1,
                      text: parsed.text,
                      durationSec: durSec,
                      durationText: durSec > 0 ? `${parsed.minutes}m ${parsed.seconds}s` : 'Instante',
                    };
                  });

                  const maxDurationSec = Math.max(...parsedSteps.map(s => s.durationSec), 0);
                  
                  // Generar ticks para la escala de tiempo (T-menos)
                  const ticks = [];
                  if (maxDurationSec > 0) {
                    for (let i = 0; i <= 4; i++) {
                      const fraction = i / 4;
                      const secRemaining = Math.round(maxDurationSec * (1 - fraction));
                      ticks.push({
                        percent: fraction * 100,
                        text: secRemaining === 0 ? 'T-0' : `T-${formatSecondsToMinSec(secRemaining)}`
                      });
                    }
                  }

                  return (
                    <div className="recipe-flowchart-container mt-4 border-t border-stone-200 pt-3 font-sans print-avoid-break print:break-inside-avoid print:break-before-auto print:block print:w-full print:h-auto print:overflow-visible">
                      <h3 className="text-[10px] font-bold mb-1.5 uppercase tracking-[0.25em] text-stone-850 border-b border-orange-200 pb-1 flex justify-between items-center">
                        <span>Diagrama de Flujo y Sincronización de Procesos (Sincronización Inversa)</span>
                        {maxDurationSec > 0 && (
                          <span className="text-[8.5px] text-teal-700 bg-teal-50 px-2 py-0.5 rounded font-mono font-bold select-none">
                            Tiempo total: {formatSecondsToMinSec(maxDurationSec)}
                          </span>
                        )}
                      </h3>
                      <p className="text-[8px] text-stone-500 mb-4 select-none italic leading-relaxed">
                        * Planificación con margen de culminación unificada: todos los procesos finalizan juntos en el mismo instante (T-0) para el montaje del plato en caliente.
                      </p>

                      <div className="bg-stone-50 rounded-2xl border border-orange-200 p-4 print:break-inside-avoid print:block print:w-full print:h-auto print:overflow-visible">
                        {maxDurationSec > 0 ? (
                          <div className="space-y-4">
                            {/* Eje de tiempos (Timeline ticks) */}
                            <div className="relative h-5 border-b border-orange-200/60 mb-2 select-none">
                              {ticks.map((tick, tIdx) => (
                                <div 
                                  key={tIdx} 
                                  className="absolute text-[8px] font-mono font-semibold text-stone-400 -translate-x-1/2 flex flex-col items-center"
                                  style={{ left: `${tick.percent}%` }}
                                >
                                  <span>{tick.text}</span>
                                  <div className="w-0.5 h-1 bg-stone-300 mt-0.5" />
                                </div>
                              ))}
                            </div>

                            {/* Carriles del Gantt */}
                            <div className="space-y-3">
                              {parsedSteps.map((step, idx) => {
                                const startPct = ((maxDurationSec - step.durationSec) / maxDurationSec) * 100;
                                const widthPct = (step.durationSec / maxDurationSec) * 100;
                                const startTimeSec = maxDurationSec - step.durationSec;

                                return (
                                  <div key={idx} className="grid grid-cols-12 gap-3 items-center print:break-inside-avoid">
                                    {/* Información del Paso (Columna izquierda) */}
                                    <div className="col-span-5 min-w-0 pr-1">
                                      <div className="flex items-start gap-1.5">
                                        <span className="flex items-center justify-center w-4 h-4 bg-teal-700 text-white font-bold text-[8px] rounded-full shrink-0 select-none">
                                          {step.index}
                                        </span>
                                        <div className="min-w-0">
                                          <div className="text-[9.5px] font-bold text-stone-850 break-words leading-tight">
                                            {step.text}
                                          </div>
                                          <div className="text-[7.5px] text-stone-400 mt-0.5 font-sans">
                                            Duración: <strong className="text-stone-600 font-mono">{step.durationText}</strong>
                                          </div>
                                        </div>
                                      </div>
                                    </div>

                                    {/* Gráfico Gantt (Columna derecha) */}
                                    <div className="col-span-7">
                                      {step.durationSec > 0 ? (
                                        <div className="space-y-1">
                                          {/* Barra del Gantt */}
                                          <div className="relative w-full bg-stone-100 rounded-full h-2.5 overflow-hidden border border-orange-200/30">
                                            <div 
                                              className="absolute top-0 bottom-0 bg-teal-600 rounded-full flex items-center justify-end pr-2 text-[7px] text-white font-bold font-mono overflow-none"
                                              style={{ left: `${startPct}%`, width: `${widthPct}%` }}
                                            >
                                              {widthPct > 20 && step.durationText}
                                            </div>
                                          </div>
                                          {/* Etiquetas de tiempos de inicio/fin */}
                                          <div className="flex justify-between text-[7px] font-mono select-none">
                                            <span className="text-teal-700 font-semibold">
                                              Iniciar en t+{formatSecondsToMinSec(startTimeSec)}
                                            </span>
                                            <span className="text-stone-400">
                                              Culmina (T-0)
                                            </span>
                                          </div>
                                        </div>
                                      ) : (
                                        <div className="flex items-center justify-between text-[7px] font-mono py-1">
                                          <span className="text-stone-400">Instantáneo / Sin duración</span>
                                          <div className="flex items-center gap-1 bg-amber-50 rounded border border-amber-200/40 px-1.5 py-0.5 text-[8px] text-amber-800 font-sans">
                                            <span>🔸 Al pase</span>
                                          </div>
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                );
                              })}
                            </div>

                            {/* Culminación Emplatado (Hito Final) */}
                            <div className="mt-4 pt-4 border-t border-dashed border-orange-200/60 flex items-center justify-between bg-orange-50 border border-amber-200/40 rounded-xl p-3 print:break-inside-avoid">
                              <div className="flex items-center gap-2">
                                <div className="flex items-center justify-center w-6 h-6 rounded-full bg-amber-500 text-white font-bold text-xs select-none">
                                  ✨
                                </div>
                                <div>
                                  <h4 className="text-[9.5px] font-bold text-amber-900 leading-tight">Emplatado, Terminación y Pase</h4>
                                  <p className="text-[7.5px] text-amber-700 font-sans mt-0.5">Todos los procesos de cocción, temperaturas y salsas listas y sincronizadas.</p>
                                </div>
                              </div>
                              <span className="text-[8.5px] font-bold text-amber-800 font-mono bg-amber-100/50 px-2 py-1 rounded select-none">
                                T-00:00 (Servicio h+{formatSecondsToMinSec(maxDurationSec)})
                              </span>
                            </div>
                          </div>
                        ) : (
                          <div className="text-center py-6 text-stone-500 text-sm border-2 border-dashed border-stone-250 rounded-xl">
                            Añade tiempos en minutos y segundos a los pasos de emplatado para visualizar el cronograma de sincronización inversa.
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}
                  </>
                )}
              </div>

              <div className="mt-4 pt-2.5 text-center border-t border-stone-100 print-avoid-split print-avoid-break">
                <p className="text-[8px] text-stone-400 uppercase tracking-[0.3em] font-sans">
                  {currentPrintMode === 'technical'
                    ? 'Ficha Técnica de Cocina · Sin Datos Económicos · Proyecto Gastronómico'
                    : currentPrintMode === 'costing'
                      ? 'Escandallo y Control de Costes · Proyecto Gastronómico'
                      : 'Ficha Técnica de Producción y Escandallo Completo · Proyecto Gastronómico'}
                </p>
              </div>
            </div>
          </div>
        </React.Fragment>
      );
    })}
        </div>
        </div>
      )}
    </div>
      {/* Modal Evaluation */}
      {evaluateModal.isOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-2xl w-full max-w-md shadow-xl border border-orange-200 overflow-hidden">
            <div className="p-6">
              <h2 className="text-xl font-bold text-stone-900 mb-4 tracking-tight">Evaluar Receta</h2>
              <p className="text-stone-500 text-sm mb-6">Asigna una puntuación y da una retroalimentación a los alumnos sobre su receta o elaborado.</p>
              
              <form onSubmit={handleSubmitEvaluation} className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-orange-900 mb-1">Nota (0-10)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="10"
                    required
                    value={evaluateModal.score}
                    onChange={(e) => setEvaluateModal({ ...evaluateModal, score: Number(e.target.value) })}
                    className="w-full px-3 py-2 bg-white border border-orange-200 shadow-sm rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 focus:bg-white transition-colors"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-orange-900 mb-1">Feedback / Observaciones</label>
                  <textarea
                    rows={4}
                    value={evaluateModal.feedback}
                    onChange={(e) => setEvaluateModal({ ...evaluateModal, feedback: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-orange-200 shadow-sm rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 focus:bg-white transition-colors resize-none"
                    placeholder="Escribe tus comentarios para el grupo..."
                  />
                </div>
                
                <div className="flex justify-end gap-3 pt-4 border-t border-orange-200">
                  <button
                    type="button"
                    onClick={() => setEvaluateModal({ isOpen: false, recipeId: null, score: 0, feedback: '' })}
                    className="px-4 py-2 text-stone-600 hover:bg-stone-200 rounded-xl transition-colors font-medium text-sm"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl transition-colors font-medium text-sm shadow-sm opacity-90"
                  >
                    Guardar Evaluación
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Modal de Selección de Formato de Impresión (Ficha técnica, Completa, Escandallo) */}
      <RecipePrintModal
        isOpen={Boolean(printModalRecipe)}
        onClose={() => setPrintModalRecipe(null)}
        recipe={printModalRecipe}
        onPrint={exportPDF}
        isPrinting={isPrinting}
        allIngredients={ingredients}
        allRecipes={recipes}
        hasSubRecipes={Boolean(
          printModalRecipe &&
          printModalRecipe.type !== 'elaborado' &&
          printModalRecipe.ingredients.some(ri => ri.itemType === 'elaborado' || recipes.find(r => r.id === ri.ingredientId)?.type === 'elaborado')
        )}
      />
    </div>
  );
}