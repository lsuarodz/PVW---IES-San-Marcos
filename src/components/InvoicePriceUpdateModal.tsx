import React, { useState, useRef, useMemo, useEffect } from 'react';
import { collection, doc, writeBatch, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../context/AuthContext';
import { useData } from '../context/DataContext';
import { useToast } from '../context/ToastContext';
import {
  X,
  Upload,
  Camera,
  FileText,
  Sparkles,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Search,
  Plus,
  Trash2,
  Eye,
  EyeOff,
  Building2,
  ArrowRight,
  TrendingUp,
  TrendingDown,
  Minus,
  ChevronDown,
  Check,
  Receipt,
  Loader2,
  ShieldAlert
} from 'lucide-react';
import { Ingredient, Provider } from '../types';
import {
  AnalyzedInvoice,
  AnalyzedInvoiceLine,
  calculateRealCostWithWaste,
  computeAffectedRecipeAndMenuUpdates,
  getEffectiveProviderPrices,
  matchIngredient,
  matchProvider,
  normalizeText,
  sanitizeIngredientForFirestore,
  upsertIngredientProviderPrice
} from '../utils/invoiceMatching';

interface InvoicePriceUpdateModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialProviderId?: string | null;
}

type LineAction = 'link' | 'create' | 'ignore';

interface ReviewLine {
  lineId: string;
  originalDescription: string;
  packFormat: string;
  quantity: number;
  lineNetTotal: number;
  baseUnitsTotal: number;
  isAmbiguous: boolean;
  ambiguityReason: string;
  isLikelyNonIngredient: boolean;
  ambiguityReviewed: boolean;

  action: LineAction;
  matchedIngredientId: string | null;
  matchScore: number;
  suggestions: Array<{ ingredient: Ingredient; score: number }>;

  newIngredientName: string;
  unitBase: 'kg' | 'L' | 'ud';
  netUnitPrice: string; // string for smooth numeric editing
  setAsActiveProvider: boolean;
}

interface ApplySummary {
  providerName: string;
  providerCreated: boolean;
  updatedIngredientsCount: number;
  createdIngredientsCount: number;
  newProviderLinksCount: number;
  recalculatedRecipesCount: number;
  recalculatedMenusCount: number;
  ignoredLinesCount: number;
}

interface IngredientComboboxProps {
  selectedId: string | null;
  ingredients: Ingredient[];
  suggestions: Array<{ ingredient: Ingredient; score: number }>;
  onSelect: (ingredientId: string) => void;
}

function IngredientCombobox({
  selectedId,
  ingredients,
  suggestions,
  onSelect
}: IngredientComboboxProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);

  const selectedIngredient = useMemo(
    () => ingredients.find(i => i.id === selectedId) || null,
    [ingredients, selectedId]
  );

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    if (open) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  const filteredOptions = useMemo(() => {
    const normQ = normalizeText(query);
    if (!normQ) {
      const suggestionIds = new Set(suggestions.map(s => s.ingredient.id));
      const others = ingredients
        .filter(i => !suggestionIds.has(i.id))
        .slice(0, 40);
      return {
        suggested: suggestions,
        others
      };
    }

    const matches = ingredients
      .filter(i => {
        const nEs = normalizeText(i.nameES);
        const nEn = normalizeText(i.nameEN || '');
        const nProv = normalizeText(i.provider || '');
        return nEs.includes(normQ) || nEn.includes(normQ) || nProv.includes(normQ);
      })
      .slice(0, 50);

    return {
      suggested: [] as Array<{ ingredient: Ingredient; score: number }>,
      others: matches
    };
  }, [query, ingredients, suggestions]);

  return (
    <div ref={containerRef} className="relative w-full">
      <button
        type="button"
        onClick={() => {
          setOpen(prev => !prev);
          setQuery('');
        }}
        className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left text-sm rounded-xl border transition-colors ${
          selectedIngredient
            ? 'bg-white border-stone-300 hover:border-teal-500 text-stone-900'
            : 'bg-amber-50/70 border-amber-300 hover:border-amber-500 text-amber-900'
        }`}
      >
        <span className="truncate font-medium">
          {selectedIngredient ? (
            <>
              {selectedIngredient.nameES}{' '}
              <span className="text-xs font-normal text-stone-500">
                ({(selectedIngredient.purchasePrice ?? selectedIngredient.costPerUnit ?? 0).toFixed(2)} €/{selectedIngredient.unit})
              </span>
            </>
          ) : (
            'Seleccionar ingrediente del catálogo...'
          )}
        </span>
        <ChevronDown size={16} className="shrink-0 text-stone-400" />
      </button>

      {open && (
        <div className="absolute z-40 mt-1 w-full min-w-[260px] bg-white rounded-xl shadow-xl border border-stone-200 overflow-hidden">
          <div className="p-2 border-b border-stone-100 bg-stone-50">
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-400" />
              <input
                type="text"
                autoFocus
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Buscar ingrediente..."
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-stone-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
            </div>
          </div>

          <div className="max-h-60 overflow-y-auto divide-y divide-stone-100">
            {filteredOptions.suggested.length > 0 && (
              <div className="p-1">
                <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-teal-700 bg-teal-50/70 rounded">
                  Sugerencias más parecidas
                </div>
                {filteredOptions.suggested.map(({ ingredient, score }) => (
                  <button
                    key={ingredient.id}
                    type="button"
                    onClick={() => {
                      onSelect(ingredient.id);
                      setOpen(false);
                    }}
                    className={`w-full text-left px-2.5 py-2 text-xs rounded-lg flex items-center justify-between gap-2 transition-colors ${
                      ingredient.id === selectedId
                        ? 'bg-teal-50 text-teal-900 font-semibold'
                        : 'hover:bg-stone-50 text-stone-800'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{ingredient.nameES}</div>
                      <div className="text-[11px] text-stone-500 truncate">
                        {ingredient.provider || 'Sin proveedor'} · {(ingredient.purchasePrice ?? ingredient.costPerUnit ?? 0).toFixed(2)} €/{ingredient.unit}
                      </div>
                    </div>
                    <span className="shrink-0 text-[10px] font-semibold px-1.5 py-0.5 rounded bg-teal-100 text-teal-800">
                      {Math.round(score * 100)}%
                    </span>
                  </button>
                ))}
              </div>
            )}

            <div className="p-1">
              {filteredOptions.suggested.length > 0 && (
                <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-stone-400">
                  Catálogo completo
                </div>
              )}
              {filteredOptions.others.length === 0 ? (
                <div className="px-3 py-4 text-center text-xs text-stone-400">
                  No se encontraron ingredientes con "{query}".
                </div>
              ) : (
                filteredOptions.others.map(ingredient => (
                  <button
                    key={ingredient.id}
                    type="button"
                    onClick={() => {
                      onSelect(ingredient.id);
                      setOpen(false);
                    }}
                    className={`w-full text-left px-2.5 py-2 text-xs rounded-lg flex items-center justify-between gap-2 transition-colors ${
                      ingredient.id === selectedId
                        ? 'bg-teal-50 text-teal-900 font-semibold'
                        : 'hover:bg-stone-50 text-stone-800'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{ingredient.nameES}</div>
                      <div className="text-[11px] text-stone-500 truncate">
                        {ingredient.provider || 'Sin proveedor'} · {(ingredient.purchasePrice ?? ingredient.costPerUnit ?? 0).toFixed(2)} €/{ingredient.unit}
                      </div>
                    </div>
                    {ingredient.id === selectedId && <Check size={14} className="shrink-0 text-teal-600" />}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function InvoicePriceUpdateModal({
  isOpen,
  onClose,
  initialProviderId = null
}: InvoicePriceUpdateModalProps) {
  const { appUser } = useAuth();
  const { ingredients, providers, recipes, menus } = useData();
  const { showToast } = useToast();

  // Workflow steps: 'upload' | 'review' | 'summary'
  const [step, setStep] = useState<'upload' | 'review' | 'summary'>('upload');

  // Upload & preview state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [fileMimeType, setFileMimeType] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);

  // Analysis progress & error
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisStage, setAnalysisStage] = useState<number>(0);
  const [analysisError, setAnalysisError] = useState<string | null>(null);

  // Review state
  const [analyzedInvoice, setAnalyzedInvoice] = useState<AnalyzedInvoice | null>(null);
  const [showDocPreviewInReview, setShowDocPreviewInReview] = useState<boolean>(false);

  // Supplier resolution
  const [providerMode, setProviderMode] = useState<'existing' | 'new'>('existing');
  const [selectedProviderId, setSelectedProviderId] = useState<string>('');
  const [providerMatchScore, setProviderMatchScore] = useState<number>(0);
  const [newProviderName, setNewProviderName] = useState<string>('');
  const [newProviderGoodsType, setNewProviderGoodsType] = useState<string>('');

  // Extracted lines
  const [reviewLines, setReviewLines] = useState<ReviewLine[]>([]);
  const [lineFilter, setLineFilter] = useState<'all' | 'ambiguous' | 'active' | 'ignored'>('all');

  // Saving & summary
  const [isSaving, setIsSaving] = useState(false);
  const [summary, setSummary] = useState<ApplySummary | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  // Cleanup preview object URL
  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  // Reset state whenever modal opens fresh
  useEffect(() => {
    if (isOpen) {
      resetAll();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const resetAll = () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    setStep('upload');
    setSelectedFile(null);
    setPreviewUrl(null);
    setFileMimeType('');
    setIsDragging(false);
    setIsAnalyzing(false);
    setAnalysisStage(0);
    setAnalysisError(null);
    setAnalyzedInvoice(null);
    setShowDocPreviewInReview(false);
    setProviderMode('existing');
    setSelectedProviderId(initialProviderId || '');
    setProviderMatchScore(0);
    setNewProviderName('');
    setNewProviderGoodsType('');
    setReviewLines([]);
    setLineFilter('all');
    setIsSaving(false);
    setSummary(null);
  };

  const handleFileSelection = (file: File | null | undefined) => {
    if (!file) return;

    const lower = file.name.toLowerCase();
    const validTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'application/pdf'];
    const isValidExt =
      lower.endsWith('.jpg') ||
      lower.endsWith('.jpeg') ||
      lower.endsWith('.png') ||
      lower.endsWith('.webp') ||
      lower.endsWith('.pdf');

    if (!validTypes.includes(file.type) && !isValidExt) {
      setAnalysisError('Formato no compatible. Por favor selecciona una imagen JPG, PNG, WEBP o un archivo PDF.');
      return;
    }

    if (file.size > 20 * 1024 * 1024) {
      setAnalysisError('El archivo supera el límite de 20 MB. Comprime la imagen o el PDF e inténtalo de nuevo.');
      return;
    }

    if (previewUrl) URL.revokeObjectURL(previewUrl);

    let resolvedMime = file.type;
    if (!resolvedMime || resolvedMime === 'image/jpg') {
      if (lower.endsWith('.pdf')) resolvedMime = 'application/pdf';
      else if (lower.endsWith('.png')) resolvedMime = 'image/png';
      else if (lower.endsWith('.webp')) resolvedMime = 'image/webp';
      else resolvedMime = 'image/jpeg';
    }

    setSelectedFile(file);
    setFileMimeType(resolvedMime);
    setPreviewUrl(URL.createObjectURL(file));
    setAnalysisError(null);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    handleFileSelection(file);
  };

  const prepareReviewFromInvoice = (invoice: AnalyzedInvoice) => {
    setAnalyzedInvoice(invoice);

    // 1. Resolver proveedor
    if (initialProviderId) {
      const preselected = providers.find(p => p.id === initialProviderId);
      if (preselected) {
        setProviderMode('existing');
        setSelectedProviderId(preselected.id);
        setProviderMatchScore(1);
        setNewProviderName(invoice.providerName || preselected.name);
      }
    } else if (invoice.providerName) {
      const match = matchProvider(invoice.providerName, providers);
      if (match.provider) {
        setProviderMode('existing');
        setSelectedProviderId(match.provider.id);
        setProviderMatchScore(match.score);
        setNewProviderName(invoice.providerName);
      } else {
        setProviderMode('new');
        setSelectedProviderId(providers[0]?.id || '');
        setProviderMatchScore(match.score);
        setNewProviderName(invoice.providerName);
      }
    } else {
      setProviderMode(providers.length > 0 ? 'existing' : 'new');
      setSelectedProviderId(providers[0]?.id || '');
      setProviderMatchScore(0);
      setNewProviderName('');
    }

    // 2. Emparejar cada línea con ingredientes existentes
    const mappedLines: ReviewLine[] = invoice.items.map((item: AnalyzedInvoiceLine) => {
      const ingMatch = matchIngredient(item.normalizedName, item.originalDescription, ingredients);
      let action: LineAction = 'create';
      if (item.isLikelyNonIngredient) {
        action = 'ignore';
      } else if (ingMatch.ingredient) {
        action = 'link';
      }

      return {
        lineId: item.lineId,
        originalDescription: item.originalDescription,
        packFormat: item.packFormat || '',
        quantity: item.quantity,
        lineNetTotal: item.lineNetTotal,
        baseUnitsTotal: item.baseUnitsTotal,
        isAmbiguous: item.isAmbiguous,
        ambiguityReason: item.ambiguityReason || '',
        isLikelyNonIngredient: item.isLikelyNonIngredient,
        ambiguityReviewed: false,
        action,
        matchedIngredientId: ingMatch.ingredient ? ingMatch.ingredient.id : null,
        matchScore: ingMatch.score,
        suggestions: ingMatch.suggestions,
        newIngredientName: item.normalizedName || item.originalDescription,
        unitBase: item.unitBase || 'kg',
        netUnitPrice: item.netUnitPrice > 0 ? String(Number(item.netUnitPrice.toFixed(4))) : '',
        setAsActiveProvider: true
      };
    });

    setReviewLines(mappedLines);
    setLineFilter('all');
    setStep('review');
  };

  const handleAnalyzeInvoice = async () => {
    if (!selectedFile) return;

    setIsAnalyzing(true);
    setAnalysisError(null);
    setAnalysisStage(1);

    try {
      const base64DataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('No se pudo leer el archivo seleccionado.'));
        reader.readAsDataURL(selectedFile);
      });

      setAnalysisStage(2);

      let data: any = null;
      let lastErr = '';

      for (let attempt = 1; attempt <= 2; attempt++) {
        let response: Response | null = null;
        let rawText = '';

        try {
          response = await fetch('/api/invoices/analyze', {
            method: 'POST',
            cache: 'no-store',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json'
            },
            body: JSON.stringify({
              fileBase64: base64DataUrl,
              mimeType: fileMimeType,
              filename: selectedFile.name
            })
          });
          rawText = await response.text();
        } catch (netErr: any) {
          lastErr = 'Error de conexión con el servidor al analizar la factura.';
        }

        data = null;
        if (rawText.trim()) {
          try {
            data = JSON.parse(rawText);
          } catch {
            // Respuesta no JSON
          }
        }

        if (response?.ok && data?.success && data?.invoice) {
          break;
        }

        lastErr =
          data?.error ||
          (response && response.status >= 500
            ? 'El servicio de análisis IA está ocupado o devolvió un error temporal.'
            : 'No se pudo extraer información válida de la factura.');

        const shouldRetry = response?.status === 503 || response?.status === 429;
        if (shouldRetry && attempt < 2) {
          await new Promise(r => setTimeout(r, 2000));
        } else {
          break;
        }
      }

      if (!data?.success || !data?.invoice) {
        throw new Error(lastErr || 'No se pudo analizar la factura.');
      }

      setAnalysisStage(3);
      await new Promise(r => setTimeout(r, 250));
      prepareReviewFromInvoice(data.invoice);
    } catch (err: any) {
      console.error('Error analizando factura:', err);
      setAnalysisError(err?.message || 'Ocurrió un error al analizar la factura. Inténtalo de nuevo.');
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleStartManualReview = () => {
    const emptyInvoice: AnalyzedInvoice = {
      isValidInvoice: true,
      documentWarning: 'Modo de introducción manual activado.',
      providerName: '',
      providerTaxId: '',
      invoiceNumber: '',
      invoiceDate: new Date().toISOString().slice(0, 10),
      taxRegimeDetected: 'Manual',
      items: [
        {
          lineId: `manual-${Date.now()}`,
          originalDescription: 'Línea manual 1',
          normalizedName: '',
          quantity: 1,
          packFormat: '',
          lineNetTotal: 0,
          unitBase: 'kg',
          baseUnitsTotal: 1,
          netUnitPrice: 0,
          isAmbiguous: false,
          ambiguityReason: '',
          isLikelyNonIngredient: false
        }
      ]
    };
    prepareReviewFromInvoice(emptyInvoice);
    setReviewLines(prev =>
      prev.map(line => ({
        ...line,
        action: ingredients.length > 0 ? 'link' : 'create',
        netUnitPrice: ''
      }))
    );
  };

  const updateLine = (lineId: string, patch: Partial<ReviewLine>) => {
    setReviewLines(prev => prev.map(l => (l.lineId === lineId ? { ...l, ...patch } : l)));
  };

  const addManualLine = () => {
    const newLine: ReviewLine = {
      lineId: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      originalDescription: 'Añadido manualmente',
      packFormat: '',
      quantity: 1,
      lineNetTotal: 0,
      baseUnitsTotal: 1,
      isAmbiguous: false,
      ambiguityReason: '',
      isLikelyNonIngredient: false,
      ambiguityReviewed: true,
      action: 'link',
      matchedIngredientId: null,
      matchScore: 0,
      suggestions: [],
      newIngredientName: '',
      unitBase: 'kg',
      netUnitPrice: '',
      setAsActiveProvider: true
    };
    setReviewLines(prev => [...prev, newLine]);
    setLineFilter('all');
  };

  const removeManualOrLine = (lineId: string) => {
    setReviewLines(prev => prev.filter(l => l.lineId !== lineId));
  };

  const setAllActiveProviderToggle = (active: boolean) => {
    setReviewLines(prev => prev.map(l => ({ ...l, setAsActiveProvider: active })));
  };

  // Estadísticas en tiempo real para la revisión
  const reviewStats = useMemo(() => {
    let linkedCount = 0;
    let createCount = 0;
    let ignoredCount = 0;
    let ambiguousActiveCount = 0;
    let invalidActiveCount = 0;

    const linkedIdsSeen = new Set<string>();
    const duplicateLinkedIds = new Set<string>();

    for (const line of reviewLines) {
      if (line.action === 'ignore') {
        ignoredCount++;
        continue;
      }
      const priceNum = Number(String(line.netUnitPrice).replace(',', '.'));
      const priceValid = Number.isFinite(priceNum) && priceNum > 0;

      if (line.action === 'link') {
        linkedCount++;
        if (!line.matchedIngredientId || !priceValid) invalidActiveCount++;
        if (line.matchedIngredientId) {
          if (linkedIdsSeen.has(line.matchedIngredientId)) {
            duplicateLinkedIds.add(line.matchedIngredientId);
          }
          linkedIdsSeen.add(line.matchedIngredientId);
        }
      } else if (line.action === 'create') {
        createCount++;
        if (!line.newIngredientName.trim() || !priceValid) invalidActiveCount++;
      }

      if (line.isAmbiguous && !line.ambiguityReviewed) {
        ambiguousActiveCount++;
      }
    }

    return {
      linkedCount,
      createCount,
      ignoredCount,
      activeCount: linkedCount + createCount,
      ambiguousActiveCount,
      invalidActiveCount,
      duplicateLinkedIds
    };
  }, [reviewLines]);

  const filteredReviewLines = useMemo(() => {
    return reviewLines.filter(line => {
      if (lineFilter === 'ambiguous') return line.isAmbiguous && line.action !== 'ignore';
      if (lineFilter === 'active') return line.action !== 'ignore';
      if (lineFilter === 'ignored') return line.action === 'ignore';
      return true;
    });
  }, [reviewLines, lineFilter]);

  const resolvedProviderObj = useMemo(() => {
    if (providerMode === 'existing') {
      const found = providers.find(p => p.id === selectedProviderId);
      return found ? { id: found.id, name: found.name, isNew: false } : null;
    }
    const trimmed = newProviderName.trim();
    if (!trimmed) return null;
    const existingByName = providers.find(p => normalizeText(p.name) === normalizeText(trimmed));
    if (existingByName) {
      return { id: existingByName.id, name: existingByName.name, isNew: false };
    }
    return { id: '', name: trimmed, isNew: true };
  }, [providerMode, selectedProviderId, newProviderName, providers]);

  const handleConfirmAndApply = async () => {
    if (!appUser) {
      showToast('Debes iniciar sesión para aplicar cambios.', 'error');
      return;
    }

    if (!resolvedProviderObj || !resolvedProviderObj.name) {
      showToast('Selecciona un proveedor existente o introduce el nombre del nuevo proveedor.', 'error');
      return;
    }

    const activeLines = reviewLines.filter(l => l.action !== 'ignore');
    if (activeLines.length === 0) {
      showToast('No hay líneas activas para actualizar o crear. Desmarca al menos una línea o añade una manualmente.', 'error');
      return;
    }

    for (const line of activeLines) {
      const priceNum = Number(String(line.netUnitPrice).replace(',', '.'));
      if (!Number.isFinite(priceNum) || priceNum <= 0) {
        showToast(`Revisa el precio neto de "${line.originalDescription}". Debe ser mayor que 0.`, 'error');
        return;
      }
      if (line.action === 'link' && !line.matchedIngredientId) {
        showToast(`Selecciona un ingrediente del catálogo para "${line.originalDescription}" o cámbialo a "Crear nuevo".`, 'error');
        return;
      }
      if (line.action === 'create' && !line.newIngredientName.trim()) {
        showToast(`Introduce un nombre para el nuevo ingrediente en "${line.originalDescription}".`, 'error');
        return;
      }
    }

    setIsSaving(true);
    const nowIso = new Date().toISOString();

    try {
      const batch = writeBatch(db);

      // 1. Crear proveedor nuevo si procede
      let finalProviderId = resolvedProviderObj.id;
      const finalProviderName = resolvedProviderObj.name.trim();
      let providerCreated = false;

      if (resolvedProviderObj.isNew) {
        const provRef = doc(collection(db, 'providers'));
        finalProviderId = provRef.id;
        const newProviderDoc: Provider = {
          id: finalProviderId,
          name: finalProviderName.slice(0, 150),
          goodsType: newProviderGoodsType.trim().slice(0, 100),
          contactName: '',
          phone: '',
          email: '',
          address: '',
          notes: analyzedInvoice?.providerTaxId
            ? `CIF/NIF detectado en factura: ${analyzedInvoice.providerTaxId}`
            : 'Creado automáticamente desde actualización de precios por factura',
          createdBy: appUser.name || appUser.email,
          createdAt: nowIso
        };
        batch.set(provRef, newProviderDoc);
        providerCreated = true;
      }

      // 2. Acumular cambios sobre ingredientes existentes y nuevos en memoria
      const updatedIngredientsMap = new Map<string, Ingredient>();
      ingredients.forEach(ing => updatedIngredientsMap.set(ing.id, ing));

      const modifiedExistingIds = new Set<string>();
      const newlyCreatedIngredients: Ingredient[] = [];
      let newProviderLinksCount = 0;

      for (const line of activeLines) {
        const netPrice = Number(Number(String(line.netUnitPrice).replace(',', '.')).toFixed(4));

        if (line.action === 'link' && line.matchedIngredientId) {
          const currentIng = updatedIngredientsMap.get(line.matchedIngredientId);
          if (!currentIng) continue;

          const { updatedIngredient, addedNewProviderLink } = upsertIngredientProviderPrice(currentIng, {
            providerId: finalProviderId,
            providerName: finalProviderName,
            netPrice,
            purchaseFormat: line.packFormat || undefined,
            unit: line.unitBase,
            setAsActive: line.setAsActiveProvider,
            updatedAt: nowIso
          });

          updatedIngredientsMap.set(currentIng.id, updatedIngredient);
          modifiedExistingIds.add(currentIng.id);
          if (addedNewProviderLink) newProviderLinksCount++;
        } else if (line.action === 'create') {
          const ingRef = doc(collection(db, 'ingredients'));
          const newIng: Ingredient = {
            id: ingRef.id,
            nameES: line.newIngredientName.trim().slice(0, 100),
            nameEN: '',
            provider: finalProviderName,
            purchaseFormat: line.packFormat ? line.packFormat.slice(0, 150) : undefined,
            unit: line.unitBase,
            purchasePrice: netPrice,
            wastePercentage: 0,
            costPerUnit: calculateRealCostWithWaste(netPrice, 0),
            allergens: [],
            providerPrices: [
              {
                providerId: finalProviderId,
                providerName: finalProviderName,
                netPrice,
                ...(line.packFormat ? { purchaseFormat: line.packFormat.slice(0, 150) } : {}),
                updatedAt: nowIso
              }
            ],
            createdBy: appUser.group || appUser.name || appUser.email,
            createdAt: nowIso,
            updatedAt: nowIso
          };

          updatedIngredientsMap.set(newIng.id, newIng);
          newlyCreatedIngredients.push(newIng);
          newProviderLinksCount++;
        }
      }

      // Escribir ingredientes actualizados y nuevos al batch
      modifiedExistingIds.forEach(ingId => {
        const ing = updatedIngredientsMap.get(ingId);
        if (ing) {
          batch.set(doc(db, 'ingredients', ingId), sanitizeIngredientForFirestore(ing));
        }
      });

      newlyCreatedIngredients.forEach(newIng => {
        batch.set(doc(db, 'ingredients', newIng.id), sanitizeIngredientForFirestore(newIng));
      });

      // Confirmar proveedores e ingredientes en bloque
      await batch.commit();

      // 3. Recalcular automáticamente escandallos (recetas/elaborados) y menús afectados
      const allUpdatedIngredients = Array.from(updatedIngredientsMap.values());
      const { recipeUpdates, menuUpdates } = computeAffectedRecipeAndMenuUpdates(
        allUpdatedIngredients,
        recipes,
        menus
      );

      let recalculatedRecipesCount = 0;
      let recalculatedMenusCount = 0;

      if (recipeUpdates.length > 0) {
        await Promise.all(
          recipeUpdates.map(async upd => {
            try {
              await updateDoc(doc(db, 'recipes', upd.id), { totalCost: upd.totalCost });
              recalculatedRecipesCount++;
            } catch (err) {
              console.warn(`No se pudo actualizar totalCost de la receta ${upd.id}:`, err);
            }
          })
        );
      }

      if (menuUpdates.length > 0) {
        await Promise.all(
          menuUpdates.map(async upd => {
            try {
              await updateDoc(doc(db, 'menus', upd.id), { totalCost: upd.totalCost });
              recalculatedMenusCount++;
            } catch (err) {
              console.warn(`No se pudo actualizar totalCost del menú ${upd.id}:`, err);
            }
          })
        );
      }

      setSummary({
        providerName: finalProviderName,
        providerCreated,
        updatedIngredientsCount: modifiedExistingIds.size,
        createdIngredientsCount: newlyCreatedIngredients.length,
        newProviderLinksCount,
        recalculatedRecipesCount,
        recalculatedMenusCount,
        ignoredLinesCount: reviewStats.ignoredCount
      });
      setStep('summary');
      showToast('Precios y escandallos actualizados correctamente', 'success');
    } catch (err: any) {
      console.error('Error aplicando actualización de precios:', err);
      showToast(err?.message || 'Error al guardar los cambios en la base de datos.', 'error');
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen) return null;

  const isPdf = fileMimeType === 'application/pdf';

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 z-50">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-6xl max-h-[94vh] flex flex-col overflow-hidden border border-stone-200">
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-stone-200 bg-gradient-to-r from-teal-700 via-teal-600 to-emerald-600 text-white flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
              <Receipt size={22} />
            </div>
            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-bold leading-tight truncate">
                Actualizar precios desde factura
              </h2>
              <p className="text-xs sm:text-sm text-teal-100 truncate">
                {step === 'upload' && 'Sube una foto o PDF de factura para extraer precios netos sin impuestos'}
                {step === 'review' && 'Revisa proveedor, emparejamientos y precios antes de guardar'}
                {step === 'summary' && 'Actualización aplicada y escandallos recalculados'}
              </p>
            </div>
          </div>

          {/* Indicador de pasos */}
          <div className="hidden md:flex items-center gap-2 text-xs font-semibold">
            <span className={`px-2.5 py-1 rounded-lg ${step === 'upload' ? 'bg-white text-teal-800' : 'bg-white/15 text-teal-50'}`}>
              1. Factura
            </span>
            <ArrowRight size={14} className="text-teal-200" />
            <span className={`px-2.5 py-1 rounded-lg ${step === 'review' ? 'bg-white text-teal-800' : 'bg-white/15 text-teal-50'}`}>
              2. Revisión
            </span>
            <ArrowRight size={14} className="text-teal-200" />
            <span className={`px-2.5 py-1 rounded-lg ${step === 'summary' ? 'bg-white text-teal-800' : 'bg-white/15 text-teal-50'}`}>
              3. Resumen
            </span>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isAnalyzing || isSaving}
            className="p-2 rounded-xl hover:bg-white/15 transition-colors disabled:opacity-40"
            title="Cerrar"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-stone-50/70">
          {/* ================= STEP 1: UPLOAD ================= */}
          {step === 'upload' && (
            <div className="max-w-3xl mx-auto space-y-5">
              {/* Inputs ocultos */}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf"
                className="hidden"
                onChange={e => {
                  handleFileSelection(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={e => {
                  handleFileSelection(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />

              {/* Zona de carga Drag & Drop */}
              {!selectedFile ? (
                <div
                  onDragOver={e => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDrop}
                  className={`rounded-2xl border-2 border-dashed p-8 sm:p-10 text-center transition-all bg-white ${
                    isDragging
                      ? 'border-teal-500 bg-teal-50/60 scale-[1.01]'
                      : 'border-stone-300 hover:border-teal-400'
                  }`}
                >
                  <div className="w-16 h-16 mx-auto rounded-2xl bg-teal-50 text-teal-600 flex items-center justify-center mb-4">
                    <Upload size={30} />
                  </div>
                  <h3 className="text-lg font-bold text-stone-900 mb-1">
                    Arrastra tu factura aquí o selecciona un documento
                  </h3>
                  <p className="text-sm text-stone-500 mb-6 max-w-md mx-auto">
                    Formatos admitidos: <strong>JPG, PNG, WEBP y PDF</strong> (máx. 20 MB). Se extraerán los importes netos sin IGIC/IVA y se convertirán a €/kg, €/L o €/ud.
                  </p>

                  <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="w-full sm:w-auto px-5 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-semibold text-sm transition-colors flex items-center justify-center gap-2 shadow-xs"
                    >
                      <Upload size={18} />
                      Seleccionar archivo (Foto o PDF)
                    </button>
                    <button
                      type="button"
                      onClick={() => cameraInputRef.current?.click()}
                      className="w-full sm:w-auto px-5 py-2.5 bg-white hover:bg-stone-50 text-stone-800 border border-stone-300 rounded-xl font-semibold text-sm transition-colors flex items-center justify-center gap-2"
                    >
                      <Camera size={18} className="text-teal-600" />
                      Hacer foto con cámara
                    </button>
                  </div>
                </div>
              ) : (
                <div className="bg-white rounded-2xl border border-stone-200 overflow-hidden shadow-xs">
                  <div className="px-4 py-3 border-b border-stone-200 bg-stone-50 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-9 h-9 rounded-lg bg-teal-50 text-teal-700 flex items-center justify-center shrink-0">
                        <FileText size={18} />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-bold text-stone-900 truncate">{selectedFile.name}</p>
                        <p className="text-xs text-stone-500">
                          {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB · {isPdf ? 'Documento PDF' : 'Imagen'}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={isAnalyzing}
                        onClick={() => fileInputRef.current?.click()}
                        className="px-3 py-1.5 text-xs font-medium text-stone-700 bg-white border border-stone-200 hover:bg-stone-100 rounded-lg transition-colors disabled:opacity-50"
                      >
                        Cambiar archivo
                      </button>
                      <button
                        type="button"
                        disabled={isAnalyzing}
                        onClick={() => {
                          if (previewUrl) URL.revokeObjectURL(previewUrl);
                          setSelectedFile(null);
                          setPreviewUrl(null);
                          setAnalysisError(null);
                        }}
                        className="p-1.5 text-stone-400 hover:text-red-600 rounded-lg transition-colors disabled:opacity-50"
                        title="Quitar archivo"
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </div>

                  {/* Vista previa del documento */}
                  <div className="p-4 bg-stone-100/80 flex items-center justify-center min-h-[260px] max-h-[420px] overflow-auto">
                    {previewUrl && !isPdf ? (
                      <img
                        src={previewUrl}
                        alt="Vista previa de factura"
                        className="max-h-[380px] w-auto object-contain rounded-lg shadow-sm border border-stone-200 bg-white"
                      />
                    ) : previewUrl && isPdf ? (
                      <iframe
                        src={previewUrl}
                        title="Vista previa PDF factura"
                        className="w-full h-[380px] rounded-lg border border-stone-200 bg-white"
                      />
                    ) : null}
                  </div>
                </div>
              )}

              {/* Indicador de progreso durante el análisis */}
              {isAnalyzing && (
                <div className="bg-white rounded-2xl border border-teal-200 p-5 shadow-xs space-y-4">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-xl bg-teal-50 text-teal-600 flex items-center justify-center shrink-0">
                      <Loader2 size={22} className="animate-spin" />
                    </div>
                    <div>
                      <h4 className="font-bold text-stone-900 text-sm">Analizando factura con IA multimodal...</h4>
                      <p className="text-xs text-stone-500">
                        Detectando proveedor, separando IGIC/IVA y normalizando formatos a €/kg, €/L o €/ud.
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                    {[
                      { num: 1, label: 'Preparando documento' },
                      { num: 2, label: 'Extrayendo líneas y precios netos' },
                      { num: 3, label: 'Emparejando catálogo' }
                    ].map(st => {
                      const done = analysisStage > st.num;
                      const active = analysisStage === st.num;
                      return (
                        <div
                          key={st.num}
                          className={`px-3 py-2 rounded-xl border flex items-center gap-2 ${
                            done
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800 font-semibold'
                              : active
                              ? 'bg-teal-50 border-teal-300 text-teal-900 font-semibold'
                              : 'bg-stone-50 border-stone-200 text-stone-400'
                          }`}
                        >
                          {done ? (
                            <CheckCircle2 size={15} className="text-emerald-600 shrink-0" />
                          ) : active ? (
                            <Loader2 size={15} className="text-teal-600 animate-spin shrink-0" />
                          ) : (
                            <span className="w-4 h-4 rounded-full border border-stone-300 text-[10px] flex items-center justify-center shrink-0">
                              {st.num}
                            </span>
                          )}
                          <span className="truncate">{st.label}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Panel de error claro con reintento o entrada manual */}
              {analysisError && !isAnalyzing && (
                <div className="bg-red-50 border border-red-200 rounded-2xl p-4 space-y-3">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="text-red-600 shrink-0 mt-0.5" size={20} />
                    <div className="flex-1 min-w-0">
                      <h4 className="text-sm font-bold text-red-900">No se pudo completar el análisis</h4>
                      <p className="text-sm text-red-800 mt-0.5">{analysisError}</p>
                      <p className="text-xs text-red-700/80 mt-1.5">
                        Consejo: asegúrate de que la factura esté bien iluminada, sin cortes en la columna de precios base y preferiblemente en formato PDF original o foto frontal nítida.
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2 pl-8">
                    {selectedFile && (
                      <button
                        type="button"
                        onClick={handleAnalyzeInvoice}
                        className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors"
                      >
                        <RefreshCw size={14} />
                        Reintentar análisis
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="px-3.5 py-1.5 bg-white hover:bg-red-100/60 text-red-900 border border-red-200 rounded-lg text-xs font-semibold transition-colors"
                    >
                      Subir otro archivo
                    </button>
                    <button
                      type="button"
                      onClick={handleStartManualReview}
                      className="px-3.5 py-1.5 bg-white hover:bg-stone-100 text-stone-700 border border-stone-300 rounded-lg text-xs font-semibold transition-colors"
                    >
                      Introducir líneas manualmente
                    </button>
                  </div>
                </div>
              )}

              {/* Nota informativa */}
              <div className="bg-teal-50/70 border border-teal-200/80 rounded-2xl p-4 flex items-start gap-3 text-xs text-teal-900">
                <ShieldAlert size={18} className="text-teal-700 shrink-0 mt-0.5" />
                <div>
                  <p className="font-semibold">Validación obligatoria antes de guardar</p>
                  <p className="text-teal-800/90 mt-0.5">
                    Ningún precio se modifica automáticamente. Tras el análisis podrás revisar cada línea, ajustar precios o unidades, descartar portes/envases y elegir si el proveedor queda activo para los escandallos.
                  </p>
                </div>
              </div>
            </div>
          )}

          {/* ================= STEP 2: REVIEW & CONFIRM ================= */}
          {step === 'review' && (
            <div className="space-y-4">
              {/* Advertencia global del documento si existe */}
              {analyzedInvoice?.documentWarning && (
                <div className="bg-amber-50 border border-amber-300 rounded-xl px-4 py-3 flex items-start gap-3 text-sm text-amber-950">
                  <AlertTriangle size={18} className="text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold">Aviso del documento: </span>
                    {analyzedInvoice.documentWarning}
                  </div>
                </div>
              )}

              {/* Bloque superior: Proveedor + Metadatos de Factura + Toggle Vista Previa */}
              <div className="bg-white rounded-2xl border border-stone-200 p-4 sm:p-5 shadow-xs space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="w-9 h-9 rounded-xl bg-teal-50 text-teal-700 flex items-center justify-center shrink-0">
                      <Building2 size={18} />
                    </div>
                    <div>
                      <h3 className="text-sm font-bold text-stone-900">Proveedor de la factura</h3>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500 mt-0.5">
                        {analyzedInvoice?.providerName && (
                          <span>
                            Detectado: <strong className="text-stone-800">{analyzedInvoice.providerName}</strong>
                          </span>
                        )}
                        {analyzedInvoice?.invoiceNumber && <span>Nº: {analyzedInvoice.invoiceNumber}</span>}
                        {analyzedInvoice?.invoiceDate && <span>Fecha: {analyzedInvoice.invoiceDate}</span>}
                        {analyzedInvoice?.taxRegimeDetected && (
                          <span className="px-1.5 py-0.5 rounded bg-stone-100 text-stone-700 font-medium">
                            Impuesto: {analyzedInvoice.taxRegimeDetected}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {previewUrl && (
                      <button
                        type="button"
                        onClick={() => setShowDocPreviewInReview(prev => !prev)}
                        className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-stone-700 flex items-center gap-1.5 transition-colors"
                      >
                        {showDocPreviewInReview ? <EyeOff size={14} /> : <Eye size={14} />}
                        {showDocPreviewInReview ? 'Ocultar factura' : 'Ver factura'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setStep('upload')}
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-stone-200 text-stone-600 hover:bg-stone-100 transition-colors"
                    >
                      Subir otra
                    </button>
                  </div>
                </div>

                {/* Selector de proveedor existente o creación al vuelo */}
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-start pt-1">
                  <div className="lg:col-span-4 flex rounded-xl bg-stone-100 p-1">
                    <button
                      type="button"
                      onClick={() => setProviderMode('existing')}
                      disabled={providers.length === 0}
                      className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-colors disabled:opacity-40 ${
                        providerMode === 'existing'
                          ? 'bg-white text-teal-800 shadow-xs'
                          : 'text-stone-600 hover:text-stone-900'
                      }`}
                    >
                      Proveedor existente
                    </button>
                    <button
                      type="button"
                      onClick={() => setProviderMode('new')}
                      className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition-colors ${
                        providerMode === 'new'
                          ? 'bg-white text-teal-800 shadow-xs'
                          : 'text-stone-600 hover:text-stone-900'
                      }`}
                    >
                      + Crear proveedor nuevo
                    </button>
                  </div>

                  {providerMode === 'existing' ? (
                    <div className="lg:col-span-8 flex flex-col sm:flex-row sm:items-center gap-2">
                      <select
                        value={selectedProviderId}
                        onChange={e => setSelectedProviderId(e.target.value)}
                        className="flex-1 px-3.5 py-2.5 text-sm bg-stone-50 border border-stone-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 font-medium text-stone-900"
                      >
                        <option value="">-- Selecciona un proveedor --</option>
                        {providers.map(p => (
                          <option key={p.id} value={p.id}>
                            {p.name} {p.goodsType ? `(${p.goodsType})` : ''}
                          </option>
                        ))}
                      </select>
                      {providerMatchScore >= 0.55 && selectedProviderId && (
                        <span className="shrink-0 inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200">
                          <CheckCircle2 size={14} />
                          Coincidencia {Math.round(providerMatchScore * 100)}%
                        </span>
                      )}
                    </div>
                  ) : (
                    <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <input
                        type="text"
                        value={newProviderName}
                        onChange={e => setNewProviderName(e.target.value)}
                        placeholder="Nombre fiscal o comercial del proveedor *"
                        className="w-full px-3.5 py-2.5 text-sm bg-stone-50 border border-stone-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500 font-medium"
                      />
                      <input
                        type="text"
                        value={newProviderGoodsType}
                        onChange={e => setNewProviderGoodsType(e.target.value)}
                        placeholder="Tipo de bienes (ej. Harinas, Lácteos, Frutería...)"
                        className="w-full px-3.5 py-2.5 text-sm bg-stone-50 border border-stone-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500"
                      />
                    </div>
                  )}
                </div>
              </div>

              {/* Split opcional con vista previa de la factura */}
              <div className={`grid gap-4 ${showDocPreviewInReview && previewUrl ? 'grid-cols-1 xl:grid-cols-12' : 'grid-cols-1'}`}>
                {showDocPreviewInReview && previewUrl && (
                  <div className="xl:col-span-4 bg-white rounded-2xl border border-stone-200 overflow-hidden shadow-xs flex flex-col max-h-[600px] xl:sticky xl:top-0">
                    <div className="px-3.5 py-2.5 bg-stone-50 border-b border-stone-200 flex items-center justify-between text-xs font-semibold text-stone-700">
                      <span className="truncate">{selectedFile?.name || 'Documento'}</span>
                      <button
                        type="button"
                        onClick={() => setShowDocPreviewInReview(false)}
                        className="text-stone-400 hover:text-stone-700"
                      >
                        <X size={15} />
                      </button>
                    </div>
                    <div className="flex-1 overflow-auto p-2 bg-stone-100">
                      {!isPdf ? (
                        <img
                          src={previewUrl}
                          alt="Factura cargada"
                          className="w-full h-auto rounded-lg border border-stone-200 bg-white"
                        />
                      ) : (
                        <iframe
                          src={previewUrl}
                          title="Factura PDF"
                          className="w-full h-[540px] rounded-lg border border-stone-200 bg-white"
                        />
                      )}
                    </div>
                  </div>
                )}

                <div className={showDocPreviewInReview && previewUrl ? 'xl:col-span-8 space-y-3' : 'space-y-3'}>
                  {/* Barra de filtros, resumen rápido y acción masiva */}
                  <div className="bg-white rounded-2xl border border-stone-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {[
                        { key: 'all', label: `Todas (${reviewLines.length})` },
                        { key: 'active', label: `A aplicar (${reviewStats.activeCount})` },
                        { key: 'ambiguous', label: `Revisar (${reviewLines.filter(l => l.isAmbiguous && l.action !== 'ignore').length})` },
                        { key: 'ignored', label: `Descartadas (${reviewStats.ignoredCount})` }
                      ].map(tab => (
                        <button
                          key={tab.key}
                          type="button"
                          onClick={() => setLineFilter(tab.key as any)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                            lineFilter === tab.key
                              ? 'bg-teal-600 text-white'
                              : 'bg-stone-100 text-stone-600 hover:bg-stone-200'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => setAllActiveProviderToggle(true)}
                        className="px-2.5 py-1 rounded-lg bg-teal-50 text-teal-800 hover:bg-teal-100 font-medium transition-colors"
                        title="Activar este proveedor como precio de referencia en todos los ingredientes vinculados"
                      >
                        Activar en todos los escandallos
                      </button>
                      <button
                        type="button"
                        onClick={addManualLine}
                        className="px-2.5 py-1 rounded-lg bg-stone-100 hover:bg-stone-200 text-stone-800 font-semibold flex items-center gap-1 transition-colors"
                      >
                        <Plus size={14} />
                        Añadir línea
                      </button>
                    </div>
                  </div>

                  {/* Aviso si dos líneas apuntan al mismo ingrediente */}
                  {reviewStats.duplicateLinkedIds.size > 0 && (
                    <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5 text-xs text-amber-900 flex items-center gap-2">
                      <AlertTriangle size={15} className="text-amber-600 shrink-0" />
                      <span>
                        Hay ingredientes vinculados en más de una línea de esta factura. Si guardas así, prevalecerá el precio de la última línea para ese ingrediente.
                      </span>
                    </div>
                  )}

                  {/* Listado de líneas extraídas */}
                  <div className="space-y-3">
                    {filteredReviewLines.length === 0 ? (
                      <div className="bg-white rounded-2xl border border-stone-200 p-8 text-center text-sm text-stone-500">
                        No hay líneas en esta vista.
                      </div>
                    ) : (
                      filteredReviewLines.map((line, index) => {
                        const linkedIng =
                          line.action === 'link' && line.matchedIngredientId
                            ? ingredients.find(i => i.id === line.matchedIngredientId) || null
                            : null;

                        const parsedNewPrice = Number(String(line.netUnitPrice).replace(',', '.'));
                        const validNewPrice = Number.isFinite(parsedNewPrice) && parsedNewPrice > 0;

                        // Precio actual de referencia del ingrediente vinculado
                        const currentActivePrice = linkedIng
                          ? Number(linkedIng.purchasePrice ?? linkedIng.costPerUnit ?? 0)
                          : null;

                        // Precio anterior de ESTE mismo proveedor (si existía en providerPrices)
                        const existingProviderEntry =
                          linkedIng && resolvedProviderObj?.name
                            ? getEffectiveProviderPrices(linkedIng).find(
                                pp =>
                                  (resolvedProviderObj.id && pp.providerId === resolvedProviderObj.id) ||
                                  normalizeText(pp.providerName) === normalizeText(resolvedProviderObj.name)
                              ) || null
                            : null;

                        const diffEur =
                          currentActivePrice !== null && validNewPrice
                            ? parsedNewPrice - currentActivePrice
                            : null;
                        const diffPct =
                          currentActivePrice !== null && currentActivePrice > 0 && validNewPrice
                            ? ((parsedNewPrice - currentActivePrice) / currentActivePrice) * 100
                            : null;

                        const isLargeSwing = diffPct !== null && Math.abs(diffPct) >= 25;
                        const unitMismatch =
                          linkedIng &&
                          linkedIng.unit &&
                          linkedIng.unit.toLowerCase() !== line.unitBase.toLowerCase();

                        const isIgnored = line.action === 'ignore';

                        return (
                          <div
                            key={line.lineId}
                            className={`rounded-2xl border transition-all p-4 space-y-3 ${
                              isIgnored
                                ? 'bg-stone-100/70 border-stone-200 opacity-75'
                                : line.isAmbiguous && !line.ambiguityReviewed
                                ? 'bg-white border-amber-300 shadow-xs ring-1 ring-amber-200'
                                : 'bg-white border-stone-200 shadow-xs'
                            }`}
                          >
                            {/* Cabecera de línea: texto factura + badges + acciones de modo */}
                            <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-[11px] font-bold text-stone-400">#{index + 1}</span>
                                  <span
                                    className={`text-sm font-bold ${
                                      isIgnored ? 'line-through text-stone-500' : 'text-stone-900'
                                    }`}
                                  >
                                    {line.originalDescription}
                                  </span>
                                  {line.isLikelyNonIngredient && (
                                    <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-stone-200 text-stone-700">
                                      No ingrediente detectado
                                    </span>
                                  )}
                                  {line.isAmbiguous && !isIgnored && (
                                    <span
                                      className={`text-[10px] font-semibold px-2 py-0.5 rounded-md flex items-center gap-1 ${
                                        line.ambiguityReviewed
                                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                          : 'bg-amber-100 text-amber-900 border border-amber-300'
                                      }`}
                                    >
                                      <AlertTriangle size={11} />
                                      {line.ambiguityReviewed ? 'Revisado' : 'Revisar cálculo/formato'}
                                    </span>
                                  )}
                                </div>

                                {/* Metadatos extraídos de factura */}
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-stone-500">
                                  {line.packFormat && (
                                    <span>
                                      Formato: <strong className="text-stone-700">{line.packFormat}</strong>
                                    </span>
                                  )}
                                  <span>
                                    Cant.: <strong className="text-stone-700">{line.quantity}</strong>
                                  </span>
                                  {line.baseUnitsTotal > 0 && (
                                    <span>
                                      Total base:{' '}
                                      <strong className="text-stone-700">
                                        {line.baseUnitsTotal} {line.unitBase}
                                      </strong>
                                    </span>
                                  )}
                                  {line.lineNetTotal > 0 && (
                                    <span>
                                      Neto línea: <strong className="text-stone-700">{line.lineNetTotal.toFixed(2)} €</strong>
                                    </span>
                                  )}
                                </div>
                              </div>

                              {/* Selector de acción por línea */}
                              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                                <div className="inline-flex rounded-xl bg-stone-100 p-0.5 text-xs font-semibold">
                                  <button
                                    type="button"
                                    onClick={() => updateLine(line.lineId, { action: 'link' })}
                                    className={`px-2.5 py-1.5 rounded-lg transition-colors ${
                                      line.action === 'link'
                                        ? 'bg-white text-teal-800 shadow-xs'
                                        : 'text-stone-600 hover:text-stone-900'
                                    }`}
                                  >
                                    Vincular
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => updateLine(line.lineId, { action: 'create' })}
                                    className={`px-2.5 py-1.5 rounded-lg transition-colors ${
                                      line.action === 'create'
                                        ? 'bg-white text-emerald-800 shadow-xs'
                                        : 'text-stone-600 hover:text-stone-900'
                                    }`}
                                  >
                                    Crear nuevo
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => updateLine(line.lineId, { action: 'ignore' })}
                                    className={`px-2.5 py-1.5 rounded-lg transition-colors ${
                                      line.action === 'ignore'
                                        ? 'bg-white text-stone-900 shadow-xs'
                                        : 'text-stone-500 hover:text-stone-800'
                                    }`}
                                  >
                                    Descartar
                                  </button>
                                </div>
                                {line.lineId.startsWith('manual-') && (
                                  <button
                                    type="button"
                                    onClick={() => removeManualOrLine(line.lineId)}
                                    className="p-1.5 text-stone-400 hover:text-red-600 rounded-lg"
                                    title="Eliminar línea manual"
                                  >
                                    <Trash2 size={15} />
                                  </button>
                                )}
                              </div>
                            </div>

                            {/* Motivo de ambigüedad si aplica */}
                            {line.isAmbiguous && !isIgnored && (
                              <div className="bg-amber-50/90 border border-amber-200 rounded-xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-900">
                                <div className="flex items-start gap-2 min-w-0 flex-1">
                                  <AlertTriangle size={14} className="text-amber-600 shrink-0 mt-0.5" />
                                  <span>
                                    {line.ambiguityReason ||
                                      'El formato, la unidad base o la exclusión de impuestos requieren comprobación manual.'}
                                  </span>
                                </div>
                                {!line.ambiguityReviewed && (
                                  <button
                                    type="button"
                                    onClick={() => updateLine(line.lineId, { ambiguityReviewed: true })}
                                    className="px-2.5 py-1 bg-white hover:bg-amber-100 border border-amber-300 rounded-lg text-[11px] font-semibold text-amber-900 shrink-0"
                                  >
                                    Marcar revisado
                                  </button>
                                )}
                              </div>
                            )}

                            {/* Controles editables cuando la línea NO está descartada */}
                            {!isIgnored && (
                              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-1 items-start">
                                {/* Ingrediente vinculado o nuevo nombre */}
                                <div className="md:col-span-5 space-y-1">
                                  <label className="block text-[11px] font-semibold text-stone-500 uppercase tracking-wider">
                                    {line.action === 'link' ? 'Ingrediente en catálogo' : 'Nombre del nuevo ingrediente'}
                                  </label>
                                  {line.action === 'link' ? (
                                    <IngredientCombobox
                                      selectedId={line.matchedIngredientId}
                                      ingredients={ingredients}
                                      suggestions={line.suggestions}
                                      onSelect={ingredientId => {
                                        const chosen = ingredients.find(i => i.id === ingredientId);
                                        const chosenUnit = chosen?.unit === 'L' || chosen?.unit === 'l'
                                          ? 'L'
                                          : chosen?.unit === 'ud'
                                          ? 'ud'
                                          : 'kg';
                                        updateLine(line.lineId, {
                                          matchedIngredientId: ingredientId,
                                          // Mantener unidad detectada salvo si es compatible
                                          unitBase: line.unitBase || chosenUnit
                                        });
                                      }}
                                    />
                                  ) : (
                                    <input
                                      type="text"
                                      value={line.newIngredientName}
                                      onChange={e => updateLine(line.lineId, { newIngredientName: e.target.value })}
                                      placeholder="Ej. Harina de fuerza"
                                      className="w-full px-3 py-2 text-sm bg-emerald-50/40 border border-emerald-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500 font-medium text-stone-900"
                                    />
                                  )}
                                  {unitMismatch && (
                                    <p className="text-[11px] text-amber-700 font-medium">
                                      Aviso: este ingrediente estaba registrado en <strong>{linkedIng?.unit}</strong> y la factura indica <strong>{line.unitBase}</strong>.
                                    </p>
                                  )}
                                </div>

                                {/* Precio neto unitario + Unidad base */}
                                <div className="md:col-span-4 grid grid-cols-5 gap-2">
                                  <div className="col-span-3 space-y-1">
                                    <label className="block text-[11px] font-semibold text-stone-500 uppercase tracking-wider">
                                      Precio neto (€/{line.unitBase})
                                    </label>
                                    <input
                                      type="number"
                                      step="0.001"
                                      min="0"
                                      value={line.netUnitPrice}
                                      onChange={e =>
                                        updateLine(line.lineId, {
                                          netUnitPrice: e.target.value,
                                          ambiguityReviewed: true
                                        })
                                      }
                                      onFocus={e => e.target.select()}
                                      placeholder="0.00"
                                      className={`w-full px-3 py-2 text-sm font-bold rounded-xl border focus:outline-none focus:ring-2 focus:ring-teal-500 ${
                                        !validNewPrice
                                          ? 'border-red-300 bg-red-50/50 text-red-900'
                                          : 'border-stone-300 bg-white text-stone-900'
                                      }`}
                                    />
                                  </div>
                                  <div className="col-span-2 space-y-1">
                                    <label className="block text-[11px] font-semibold text-stone-500 uppercase tracking-wider">
                                      Unidad
                                    </label>
                                    <select
                                      value={line.unitBase}
                                      onChange={e =>
                                        updateLine(line.lineId, {
                                          unitBase: e.target.value as 'kg' | 'L' | 'ud'
                                        })
                                      }
                                      className="w-full px-2.5 py-2 text-sm font-semibold bg-white border border-stone-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-teal-500"
                                    >
                                      <option value="kg">kg</option>
                                      <option value="L">L</option>
                                      <option value="ud">ud</option>
                                    </select>
                                  </div>
                                </div>

                                {/* Indicador de variación de precio + activación en escandallos */}
                                <div className="md:col-span-3 space-y-1.5">
                                  {line.action === 'link' && linkedIng ? (
                                    <>
                                      <div className="text-[11px] font-semibold text-stone-500 uppercase tracking-wider">
                                        Comparativa de precio
                                      </div>
                                      <div
                                        className={`rounded-xl px-3 py-2 border text-xs ${
                                          isLargeSwing
                                            ? 'bg-amber-50 border-amber-300'
                                            : diffEur !== null && diffEur > 0.001
                                            ? 'bg-red-50/70 border-red-200'
                                            : diffEur !== null && diffEur < -0.001
                                            ? 'bg-emerald-50/70 border-emerald-200'
                                            : 'bg-stone-50 border-stone-200'
                                        }`}
                                      >
                                        <div className="flex items-center justify-between gap-1 text-stone-600">
                                          <span>Actual:</span>
                                          <span className="font-semibold text-stone-800">
                                            {(currentActivePrice ?? 0).toFixed(2)} €/{linkedIng.unit}
                                          </span>
                                        </div>
                                        {existingProviderEntry &&
                                          Math.abs(existingProviderEntry.netPrice - (currentActivePrice ?? 0)) > 0.005 && (
                                            <div className="flex items-center justify-between gap-1 text-[11px] text-stone-500">
                                              <span>En este prov.:</span>
                                              <span>{existingProviderEntry.netPrice.toFixed(2)} €</span>
                                            </div>
                                          )}
                                        {diffEur !== null && (
                                          <div
                                            className={`mt-1 pt-1 border-t border-black/5 flex items-center justify-between font-bold ${
                                              diffEur > 0.001
                                                ? 'text-red-700'
                                                : diffEur < -0.001
                                                ? 'text-emerald-700'
                                                : 'text-stone-600'
                                            }`}
                                          >
                                            <span className="inline-flex items-center gap-1">
                                              {diffEur > 0.001 ? (
                                                <TrendingUp size={13} />
                                              ) : diffEur < -0.001 ? (
                                                <TrendingDown size={13} />
                                              ) : (
                                                <Minus size={13} />
                                              )}
                                              {diffEur >= 0 ? '+' : ''}
                                              {diffEur.toFixed(2)} €
                                            </span>
                                            {diffPct !== null && (
                                              <span>
                                                ({diffPct >= 0 ? '+' : ''}
                                                {diffPct.toFixed(1)}%)
                                              </span>
                                            )}
                                          </div>
                                        )}
                                      </div>

                                      <label className="flex items-center gap-2 pt-0.5 cursor-pointer select-none">
                                        <input
                                          type="checkbox"
                                          checked={line.setAsActiveProvider}
                                          onChange={e =>
                                            updateLine(line.lineId, { setAsActiveProvider: e.target.checked })
                                          }
                                          className="w-3.5 h-3.5 rounded text-teal-600 border-stone-300 focus:ring-teal-500"
                                        />
                                        <span className="text-[11px] text-stone-700 font-medium">
                                          Usar en escandallos
                                        </span>
                                      </label>
                                    </>
                                  ) : line.action === 'create' ? (
                                    <div className="rounded-xl px-3 py-2.5 bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 mt-5">
                                      <div className="font-bold flex items-center gap-1">
                                        <Plus size={13} />
                                        Nuevo en catálogo
                                      </div>
                                      <p className="text-[11px] text-emerald-800 mt-0.5">
                                        Se creará con este proveedor y precio neto como referencia.
                                      </p>
                                    </div>
                                  ) : null}
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ================= STEP 3: FINAL SUMMARY ================= */}
          {step === 'summary' && summary && (
            <div className="max-w-2xl mx-auto py-4 space-y-6">
              <div className="bg-white rounded-2xl border border-emerald-200 p-6 sm:p-8 text-center shadow-xs space-y-4">
                <div className="w-16 h-16 mx-auto rounded-2xl bg-emerald-100 text-emerald-700 flex items-center justify-center">
                  <CheckCircle2 size={36} />
                </div>
                <div>
                  <h3 className="text-2xl font-black text-stone-900">Cambios aplicados correctamente</h3>
                  <p className="text-sm text-stone-600 mt-1">
                    Proveedor procesado: <strong className="text-stone-900">{summary.providerName}</strong>
                    {summary.providerCreated && (
                      <span className="ml-2 inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold bg-teal-100 text-teal-800">
                        Nuevo proveedor creado
                      </span>
                    )}
                  </p>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
                  <div className="bg-teal-50 border border-teal-100 rounded-xl p-3.5">
                    <div className="text-2xl font-black text-teal-800">{summary.updatedIngredientsCount}</div>
                    <div className="text-xs font-medium text-teal-700 mt-0.5">Ingredientes actualizados</div>
                  </div>
                  <div className="bg-emerald-50 border border-emerald-100 rounded-xl p-3.5">
                    <div className="text-2xl font-black text-emerald-800">{summary.createdIngredientsCount}</div>
                    <div className="text-xs font-medium text-emerald-700 mt-0.5">Ingredientes nuevos</div>
                  </div>
                  <div className="bg-stone-100 border border-stone-200 rounded-xl p-3.5">
                    <div className="text-2xl font-black text-stone-800">{summary.newProviderLinksCount}</div>
                    <div className="text-xs font-medium text-stone-600 mt-0.5">Vínculos prov. añadidos</div>
                  </div>
                  <div className="bg-amber-50 border border-amber-100 rounded-xl p-3.5">
                    <div className="text-2xl font-black text-amber-800">{summary.recalculatedRecipesCount}</div>
                    <div className="text-xs font-medium text-amber-700 mt-0.5">Escandallos recalculados</div>
                  </div>
                </div>

                {(summary.recalculatedMenusCount > 0 || summary.ignoredLinesCount > 0) && (
                  <p className="text-xs text-stone-500 pt-1">
                    {summary.recalculatedMenusCount > 0 && (
                      <span>Menús actualizados automáticamente: <strong>{summary.recalculatedMenusCount}</strong>. </span>
                    )}
                    {summary.ignoredLinesCount > 0 && (
                      <span>Líneas descartadas: <strong>{summary.ignoredLinesCount}</strong>.</span>
                    )}
                  </p>
                )}

                <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-4">
                  <button
                    type="button"
                    onClick={resetAll}
                    className="w-full sm:w-auto px-5 py-2.5 bg-white hover:bg-stone-50 text-stone-800 border border-stone-300 rounded-xl font-semibold text-sm transition-colors flex items-center justify-center gap-2"
                  >
                    <Upload size={17} />
                    Subir otra factura
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="w-full sm:w-auto px-6 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-xl font-semibold text-sm transition-colors"
                  >
                    Finalizar y cerrar
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        {step !== 'summary' && (
          <div className="px-4 sm:px-6 py-4 border-t border-stone-200 bg-white flex flex-wrap items-center justify-between gap-3 shrink-0">
            {step === 'upload' ? (
              <>
                <button
                  type="button"
                  onClick={handleStartManualReview}
                  disabled={isAnalyzing}
                  className="text-xs font-semibold text-stone-500 hover:text-teal-700 transition-colors disabled:opacity-40"
                >
                  ¿Prefieres introducir precios sin archivo? Modo manual
                </button>
                <div className="flex items-center gap-2.5 ml-auto">
                  <button
                    type="button"
                    onClick={onClose}
                    disabled={isAnalyzing}
                    className="px-4 py-2.5 text-sm font-medium text-stone-600 hover:bg-stone-100 rounded-xl transition-colors disabled:opacity-40"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={handleAnalyzeInvoice}
                    disabled={!selectedFile || isAnalyzing}
                    className="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:bg-stone-300 disabled:cursor-not-allowed text-white rounded-xl font-semibold text-sm transition-colors flex items-center gap-2 shadow-xs"
                  >
                    {isAnalyzing ? (
                      <>
                        <Loader2 size={17} className="animate-spin" />
                        Analizando...
                      </>
                    ) : (
                      <>
                        <Sparkles size={17} />
                        Analizar factura con IA
                      </>
                    )}
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-stone-600">
                  <span>
                    <strong className="text-teal-700">{reviewStats.linkedCount}</strong> a actualizar
                  </span>
                  <span>
                    <strong className="text-emerald-700">{reviewStats.createCount}</strong> nuevos
                  </span>
                  <span>
                    <strong className="text-stone-500">{reviewStats.ignoredCount}</strong> descartados
                  </span>
                  {reviewStats.ambiguousActiveCount > 0 && (
                    <span className="text-amber-700 font-semibold flex items-center gap-1">
                      <AlertTriangle size={13} />
                      {reviewStats.ambiguousActiveCount} con advertencia
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2.5 ml-auto">
                  <button
                    type="button"
                    onClick={onClose}
                    disabled={isSaving}
                    className="px-4 py-2.5 text-sm font-medium text-stone-600 hover:bg-stone-100 rounded-xl transition-colors disabled:opacity-40"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={handleConfirmAndApply}
                    disabled={isSaving || reviewStats.activeCount === 0}
                    className="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:bg-stone-300 disabled:cursor-not-allowed text-white rounded-xl font-semibold text-sm transition-colors flex items-center gap-2 shadow-xs"
                  >
                    {isSaving ? (
                      <>
                        <Loader2 size={17} className="animate-spin" />
                        Aplicando cambios...
                      </>
                    ) : (
                      <>
                        <CheckCircle2 size={17} />
                        Confirmar y aplicar cambios ({reviewStats.activeCount})
                      </>
                    )}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
