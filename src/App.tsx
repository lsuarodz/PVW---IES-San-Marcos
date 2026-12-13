/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

// ============================================================================
// IMPORTACIONES (IMPORTS)
// ============================================================================
// Aquí traemos todas las "piezas" que necesitamos de otros archivos o librerías.
// React es la librería principal que usamos para construir la interfaz.
import React from 'react';
// React Router nos permite navegar entre diferentes "páginas" sin recargar el navegador.
import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';

// Importamos los "Contextos" (Providers). Un contexto es como un altavoz global 
// que comparte información (como el usuario o los datos) con toda la aplicación.
import { AuthProvider, useAuth } from './context/AuthContext';
import { DataProvider } from './context/DataContext';
import { ToastProvider } from './context/ToastContext';

// Importamos los componentes visuales (las diferentes pantallas de nuestra app)
import Layout from './components/Layout';
import Login from './pages/Login';
import Admin from './pages/Admin';
import Ingredients from './pages/Ingredients';
import Recipes from './pages/Recipes';
import Menus from './pages/Menus';
import Orders from './pages/Orders';
import Translations from './pages/Translations';
import Manual from './pages/Manual';
import CoffeeBrunch from './pages/CoffeeBrunch';
import Standardization from './pages/Standardization';
import ProjectPresentation from './pages/ProjectPresentation';
import WorkTeam from './pages/WorkTeam';
import Benchmarking from './pages/Benchmarking';
import Sources from './pages/Sources';
import Brainstorming from './pages/Brainstorming';
import IdeasBoard from './pages/IdeasBoard';
import Commissions from './pages/Commissions';
import TestRecipe from './pages/TestRecipe';
import Providers from './pages/Providers';
import Clients from './pages/Clients';
import Quotes from './pages/Quotes';
import Marketing from './pages/Marketing';
import WorkLists from './pages/WorkLists';
import Home from './pages/Home';
import KitchenHub from './pages/KitchenHub';
import MenuEconomicReport from './pages/MenuEconomicReport';

// ============================================================================
// COMPONENTE: ProtectedRoute (Ruta Protegida)
// ============================================================================
// Este componente actúa como un "guardia de seguridad" para nuestras páginas.
// Envuelve a otras páginas y decide si el usuario puede verlas o no.
// Recibe dos "props" (parámetros):
// - children: El contenido que queremos proteger (la página en sí).
// - requireAdmin: Un valor opcional (true/false) que indica si se necesita ser jefe/admin.
function ProtectedRoute({ children, requireAdmin, requireNonStudent, requireComprasOrAdmin }: { children: React.ReactNode, requireAdmin?: boolean, requireNonStudent?: boolean, requireComprasOrAdmin?: boolean }) {
  // Obtenemos el usuario actual (appUser) y si la app está cargando (loading) desde el contexto de autenticación.
  const { appUser, loading } = useAuth();

  // 1. Si la aplicación todavía está comprobando si el usuario ha iniciado sesión,
  // mostramos un icono de carga (spinner) en lugar de la página.
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-stone-50">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-teal-600"></div>
      </div>
    );
  }

  // 2. Si terminó de cargar y NO hay usuario (no ha iniciado sesión),
  // lo redirigimos (Navigate) a la página de "/login".
  if (!appUser) {
    return <Navigate to="/login" replace />;
  }

  // 3. Si la página exige ser administrador (requireAdmin es true), 
  // pero el usuario tiene un rol normal (no es 'admin'),
  // lo devolvemos a la página principal ("/").
  if (requireAdmin && appUser.role !== 'admin') {
    return <Navigate to="/" replace />;
  }

  if (requireNonStudent && appUser.role === 'student') {
    return <Navigate to="/" replace />;
  }

  if (requireComprasOrAdmin && appUser.role !== 'admin' && appUser.role !== 'compras') {
    return <Navigate to="/" replace />;
  }

  // 4. Si pasa todas las pruebas de seguridad, le mostramos el contenido (children).
  return <>{children}</>;
}

// ============================================================================
// COMPONENTE: AppRoutes (Rutas de la Aplicación)
// ============================================================================
// Aquí definimos el "mapa" de nuestra aplicación. Qué URL carga qué página.
function AppRoutes() {
  // Volvemos a preguntar quién es el usuario actual para saber a dónde mandarlo.
  const { appUser } = useAuth();

  return (
    // <Routes> es el contenedor que evalúa la URL actual del navegador.
    <Routes>
      {/* 
        Ruta de login ("/login"): 
        Si el usuario ya inició sesión (appUser existe), lo mandamos directamente a "/ingredients".
        Si no, le mostramos el componente <Login />.
      */}
      <Route path="/login" element={appUser ? <Navigate to="/" replace /> : <Login />} />

      {/* Vista HTML dedicada e imprimible para el Análisis Económico de Menús */}
      <Route
        path="/menus/:menuId/economic-report"
        element={
          <ProtectedRoute>
            <MenuEconomicReport />
          </ProtectedRoute>
        }
      />
      
      {/* 
        Ruta principal ("/"):
        Esta ruta está protegida por <ProtectedRoute>. Si el usuario no está logueado, no pasa.
        Además, carga el <Layout />, que es el "esqueleto" de la app (el menú lateral y la barra superior).
        Todas las rutas que están dentro de esta, aparecerán en el espacio central del Layout.
      */}
      <Route path="/" element={<ProtectedRoute><Layout /></ProtectedRoute>}>
        
        {/* "index" significa que si entramos a "/", nos muestra la pantalla de inicio (Home) */}
        <Route index element={<Home />} />
        <Route path="kitchen-hub" element={<KitchenHub />} />
        
        {/* Aquí listamos todas las páginas y la URL que les corresponde */}
        <Route path="presentation" element={<ProjectPresentation />} />
        <Route path="work-team" element={<WorkTeam />} />
        <Route path="benchmarking" element={<Benchmarking />} />
        <Route path="sources" element={<Sources />} />
        <Route path="brainstorming" element={<Brainstorming />} />
        <Route path="ideas-board" element={<IdeasBoard />} />
        <Route path="commissions" element={<Commissions />} />
        <Route path="test-recipe" element={<TestRecipe />} />
        <Route path="providers" element={<Providers />} />
        <Route path="clients" element={<ProtectedRoute requireComprasOrAdmin><Clients /></ProtectedRoute>} />
        <Route path="quotes" element={<ProtectedRoute requireComprasOrAdmin><Quotes /></ProtectedRoute>} />
        <Route path="marketing" element={<ProtectedRoute requireComprasOrAdmin><Marketing /></ProtectedRoute>} />
        <Route path="ingredients" element={<ProtectedRoute requireComprasOrAdmin><Ingredients /></ProtectedRoute>} />
        <Route path="elaborados" element={<Recipes type="elaborado" />} />
        <Route path="recipes" element={<Recipes type="plato" />} />
        <Route path="drinks" element={<Recipes type="bebida" />} />
        <Route path="menus" element={<Menus />} />
        <Route path="orders" element={<ProtectedRoute requireNonStudent><Orders /></ProtectedRoute>} />
        <Route path="work-lists" element={<ProtectedRoute requireComprasOrAdmin><WorkLists /></ProtectedRoute>} />
        <Route path="coffee-brunch" element={<CoffeeBrunch />} />
        <Route path="standardization" element={<Standardization />} />
        <Route path="translations" element={<Translations />} />
        <Route path="manual" element={<Manual />} />
        
        {/* 
          Ruta de administración ("/admin"): 
          Tiene una protección extra: requireAdmin. Solo los administradores pueden entrar.
        */}
        <Route path="admin" element={<ProtectedRoute requireAdmin><Admin /></ProtectedRoute>} />
      </Route>
    </Routes>
  );
}

// ============================================================================
// COMPONENTE PRINCIPAL: App
// ============================================================================
// Este es el punto de partida de TODA la aplicación React.
// Aquí envolvemos nuestras rutas (AppRoutes) con los "Providers" (Proveedores).
// Los Providers son como capas que le dan superpoderes a la app:
// - AuthProvider: Gestiona quién ha iniciado sesión.
// - DataProvider: Descarga y guarda los ingredientes, recetas, etc.
// - ToastProvider: Permite mostrar mensajitos emergentes (ej. "Guardado con éxito").
// - BrowserRouter: Habilita el sistema de navegación por URLs.
export default function App() {
  useEffect(() => {
    document.title = 'CIFP Hosteleria';
  }, []);

  return (
    <AuthProvider>
      <DataProvider>
        <ToastProvider>
          <BrowserRouter>
            <AppRoutes />
          </BrowserRouter>
        </ToastProvider>
      </DataProvider>
    </AuthProvider>
  );
}

