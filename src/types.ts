export interface IngredientProviderPrice {
  providerId?: string;
  providerName: string;
  netPrice: number; // Precio neto por unidad base sin IGIC/IVA
  purchaseFormat?: string;
  updatedAt: string; // ISO date string
}

export interface Ingredient {
  id: string;
  nameES: string;
  nameEN: string;
  provider: string;
  purchaseFormat?: string;
  weightPerUnit?: number;
  formatPrice?: number;
  costPerUnit: number;
  purchasePrice?: number;
  unit: string;
  wastePercentage: number;
  allergens: string[];
  providerPrices?: IngredientProviderPrice[];
  updatedAt?: string;
  createdBy: string;
  createdAt: string;
}

export interface RecipeIngredient {
  ingredientId: string;
  quantity: number;
  usePortions?: boolean;
  itemType?: 'ingredient' | 'elaborado';
  preparation?: string;
}

export interface Recipe {
  id: string;
  type?: 'elaborado' | 'plato' | 'bebida';
  nameES: string;
  nameEN: string;
  descriptionES: string;
  descriptionEN: string;
  portions?: number | null;
  yieldQuantity?: number | null;
  yieldUnit?: string;
  unitWeight?: number | null;
  unitWeightUnit?: 'g' | 'kg';
  steps: string[];
  stepsEN?: string[];
  equipment?: string[];
  miseEnPlace?: string;
  sustainabilityTips?: string[];
  ingredients: RecipeIngredient[];
  totalCost: number;
  imageUrl?: string;
  createdBy: string;
  group?: string;
  score?: number;
  feedback?: string;
  workListTasks?: { id: string; process: string; element: string; }[];
  createdAt: string;
  isPublic?: boolean;
}

export interface ExtraConcept {
  name: string;
  cost: number;
}

export interface CanvasElement {
  id: string;
  type: 'text' | 'image';
  x: number;
  y: number;
  width?: number;
  height?: number;
  rotation?: number;
  scaleX?: number;
  scaleY?: number;
  text?: string;
  fontSize?: number;
  fontFamily?: string;
  fontStyle?: string;
  fill?: string;
  src?: string;
}

export interface Menu {
  id: string;
  nameES: string;
  nameEN: string;
  eventDate?: string;
  eventTime?: string;
  eventPlace?: string;
  type: 'brunch' | 'cocktail' | 'navidad' | 'coffee' | 'cafeteria' | 'pedagogico';
  clientId?: string;
  location?: 'centro' | 'fuera';
  occasion?: string;
  diners?: number | null;
  recipes: string[];
  extraConcepts?: ExtraConcept[];
  totalCost: number;
  price: number;
  createdBy: string;
  group?: string;
  score?: number;
  feedback?: string;
  createdAt: string;
  marketingDescription?: string;
  marketingImageUrl?: string;
  marketingStatus?: 'boceto' | 'publicado';
  marketingCanvasElements?: CanvasElement[];
  isPublic?: boolean;
}

export interface ProductionIdea {
  id: string;
  menuId: string;
  idea: string;
  referenceLink?: string;
  createdBy: string;
  createdAt: string;
}

export interface AppUser {
  uid: string;
  email: string;
  role: 'admin' | 'student' | 'docente' | 'compras';
  name: string;
  group?: string;
  commission?: string;
  course?: '1ºCOCINA' | '1ºPANADERÍA' | '2ºPANADERÍA' | '2ºCOCINA' | '2ºSUPERIOR COCINA' | '1ºFPBásica' | '2ºFPBásica' | '1ºSemiCocina' | '3ºSemiCocina' | '2ºServicios';
  createdAt?: string;
  lastLoginAt?: string;
  lastActiveAt?: string;
  lastDevice?: string;
}

export interface AccessLog {
  id: string;
  userId?: string;
  userEmail: string;
  userName: string;
  userRole: 'admin' | 'student' | 'docente' | 'compras' | 'unregistered';
  userCourse?: string;
  userGroup?: string;
  timestamp: string;
  device: string;
  platform: string;
  browser: string;
  status: 'success' | 'unauthorized';
  action: 'login' | 'session_start';
}

export interface OrderItem {
  type: 'recipe' | 'menu' | 'ingredient' | 'custom';
  id: string;
  quantity: number; // For recipe: quantity, For menu: diners, For ingredient: quantity, For custom: quantity
  justification?: string;
  notes?: string; // Anotaciones específicas para el jefe de compras a nivel de artículo
  excludedIngredientIds?: string[]; // IDs de ingredientes eliminados/excluidos de la receta solo para este pedido
  ingredientNotes?: Record<string, string>; // Anotaciones para el jefe de compras por cada ingrediente individual
  basePortions?: number; // Raciones base del escandallo para el cálculo del pedido (por si difiere de la receta guardada)
  customName?: string; // Nombre para productos no catalogados
  customUnit?: string; // Unidad de medida (kg, l, ud, etc.)
  customProvider?: string; // Proveedor sugerido opcional
  customEstimatedPrice?: number; // Precio estimado por unidad opcional
  inputValue?: string;
}

export interface Order {
  id: string;
  title: string;
  userId: string;
  userName: string;
  items: OrderItem[];
  createdAt: string;
  status: 'draft' | 'pending' | 'completed';
  weekLabel?: string;
  isEvent?: boolean;
  eventName?: string;
}

export interface ArchivedOrder extends Order {
  archivedAt: string;
  archivedBy?: string;
  archiveBatch?: string;
}

export interface CommissionTask {
  id: string;
  commission: string;
  idea: string;
  createdBy: string;
  createdAt: string;
}

export interface BenchmarkingCompany {
  id: string;
  type: 'coffee' | 'brunch';
  group: string;
  name: string;
  companyType: string;
  hasWebAndPrices: string;
  clearPlates: string;
  variety: string;
  travels: string;
  flexibleHours: string;
  hasPhotos: string;
  quality: string;
  priceRange: string;
  reviews: string;
  bestPlate: string;
  coffeeType: string;
  sustainability: string;
  createdAt: string;
}

export interface BenchmarkingIdea {
  id: string;
  type: 'coffee' | 'brunch' | 'general';
  group: string;
  idea: string;
  referenceLink?: string;
  status?: 'pending' | 'discarded' | 'approved';
  menuType?: 'coffee' | 'brunch';
  createdAt: string;
}

export interface BenchmarkingSource {
  id: string;
  group: string;
  url: string;
  strengths: string;
  weaknesses: string;
  description: string;
  createdAt: string;
}

export interface IdeaVote {
  id: string;
  ideaId: string;
  userId: string;
  userName: string;
  score: number;
  reason: string;
  createdAt: string;
}

export interface Provider {
  id: string;
  name: string;
  contactName?: string;
  phone?: string;
  email?: string;
  goodsType?: string;
  address?: string;
  notes?: string;
  createdAt: string;
  createdBy: string;
}

export interface StandardWaste {
  id: string;
  item: string;
  percentage: number;
  notes?: string;
  createdAt: string;
  createdBy: string;
}

export interface Client {
  id: string;
  name: string;
  contactName?: string;
  phone?: string;
  email?: string;
  company?: string;
  address?: string;
  notes?: string;
  createdAt: string;
  createdBy: string;
}

export interface QuoteItem {
  description: string;
  quantity: number;
  unitPrice: number;
  total: number;
  menuId?: string;
  isOption?: boolean;
  optionGroup?: string;
  isIncludedInTotal?: boolean;
}

export interface Quote {
  id: string;
  reference?: string;
  clientId: string;
  date: string;
  eventDate?: string;
  eventType?: string;
  guests?: number;
  items: QuoteItem[];
  subtotal: number;
  tax: number;
  total: number;
  notes?: string;
  status: 'draft' | 'sent' | 'accepted' | 'rejected';
  createdAt: string;
  createdBy: string;
}

export interface WorkListTask {
  id: string;
  process: string;
  element: string;
  plato?: string;
  priority: string;
  professor: string;
  completed: boolean;
  student: string;
  elaborations: string;
  order: number;
}

export interface WorkList {
  id: string;
  title: string;
  date: string;
  pax: number;
  tasks: WorkListTask[];
  createdBy: string;
  createdAt: string;
}

export interface OrderCutoffConfig {
  enabled: boolean;
  dayOfWeek: number; // 0 = Domingo, 1 = Lunes, 2 = Martes, 3 = Miércoles, 4 = Jueves, 5 = Viernes, 6 = Sábado
  time: string; // "11:00" (HH:mm)
  isManuallyLocked?: boolean;
  lastUnlockedAt?: string; // ISO date string of when admin/compras re-opened orders
  lastLockedAt?: string; // ISO date string
  message?: string;
}

export interface AppSettings {
  id?: string;
  logoUrl?: string;
  processes?: string[];
  orderCutoff?: OrderCutoffConfig;
}

export interface IdeasBoardSubItem {
  id: string;
  text: string;
  completed?: boolean;
}

export interface IdeasBoardItem {
  id: string;
  text: string;
  completed?: boolean;
  subItems?: IdeasBoardSubItem[];
}

export interface IdeasBoardNote {
  id: string;
  title: string;
  color?: string;
  items: IdeasBoardItem[];
  createdBy: string;
  group?: string;
  createdAt: string;
  tags?: string[];
}

export interface Dossier {
  id: string;
  title: string;
  description: string;
  clientId?: string;
  clientName?: string;
  menuIds: string[];
  recipeIds: string[];
  theme: 'gold-minimal' | 'dark-slate' | 'editorial' | 'rustic-green';
  selectedMenuId?: string | null;
  clientFeedback?: string;
  status: 'draft' | 'presented' | 'approved' | 'rejected';
  createdBy: string;
  group?: string;
  createdAt: string;
}

