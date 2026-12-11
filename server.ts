import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI, Type } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Middleware CORS y soporte para preflight OPTIONS
  app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(204);
    }
    next();
  });

  // Aumentar límite del body para permitir PDFs en base64 de hasta 50MB
  app.use(express.json({ limit: '50mb' }));
  app.use(express.urlencoded({ extended: true, limit: '50mb' }));

  // API de reporte de errores
  app.post('/api/report-error', async (req, res) => {
    try {
      const { name, email, role, description } = req.body;
      if (!description || typeof description !== 'string') {
        return res.status(400).json({ error: 'La descripción del error es obligatoria.' });
      }

      // Intentar notificación por FormSubmit en segundo plano con timeout estricto para no bloquear
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 4000);

        await fetch("https://formsubmit.co/ajax/lsuarodzmail.com@gmail.com", {
          method: "POST",
          signal: controller.signal,
          headers: { 
            'Content-Type': 'application/json',
            'Accept': 'application/json'
          },
          body: JSON.stringify({
            _subject: `[Incidencia App] Error reportado por ${name || 'Usuario'}`,
            name: "Reporte de Error de Aplicación",
            email: email || "usuario@desconocido.com",
            message: `Usuario: ${name || 'Desconocido'} (${role || 'Sin rol'})\nEmail: ${email || 'Desconocido'}\nFecha: ${new Date().toLocaleString('es-ES')}\n\nDescripción del error:\n${description}`
          })
        }).catch(err => {
          console.warn('Aviso FormSubmit (no bloqueante):', err?.message || err);
        });

        clearTimeout(timeout);
      } catch (externalErr: any) {
        console.warn('Aviso al notificar vía FormSubmit:', externalErr?.message || externalErr);
      }

      return res.json({ success: true, message: 'Reporte procesado correctamente.' });
    } catch (err: any) {
      console.error('Error procesando reporte:', err);
      return res.status(500).json({ error: err?.message || 'Error en el servidor' });
    }
  });

  // API para importar y analizar recetas desde PDF con IA (Gemini)
  app.post(['/api/parse-recipe-pdf', '/api/parse-recipe-pdf/'], async (req, res) => {
    try {
      const { pdfBase64, filename } = req.body;
      if (!pdfBase64 || typeof pdfBase64 !== 'string') {
        return res.status(400).json({ error: 'No se ha proporcionado el archivo PDF en base64.' });
      }

      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.status(500).json({ error: 'La clave de Gemini API no está configurada en las variables de entorno.' });
      }

      // Limpiar prefijo data URI si viene incluido
      let cleanBase64 = pdfBase64.replace(/^data:[^;]+;base64,/, '').replace(/^data:;base64,/, '').trim();
      
      // Detectar tipo MIME (PDF o imagen escaneada de receta)
      let mimeType = 'application/pdf';
      if (pdfBase64.startsWith('data:image/jpeg') || filename?.toLowerCase().endsWith('.jpg') || filename?.toLowerCase().endsWith('.jpeg')) {
        mimeType = 'image/jpeg';
      } else if (pdfBase64.startsWith('data:image/png') || filename?.toLowerCase().endsWith('.png')) {
        mimeType = 'image/png';
      } else if (pdfBase64.startsWith('data:image/webp') || filename?.toLowerCase().endsWith('.webp')) {
        mimeType = 'image/webp';
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });

      const prompt = `Analiza este documento PDF o imagen que contiene una receta o escandallo de hostelería, cocina, pastelería o panadería.
Tu objetivo es extraer con máxima precisión todos los datos de la receta y estructurarlos en el formato JSON requerido.
Normas de extracción profesional de Formación Profesional de Hostelería:
1. 'nameES': Nombre oficial del plato o elaboración en español (ej. "Tarta Sacher de Chocolate", "Masa Madre de Centeno", "Fondo Oscuro de Ternera", "Merluza en Salsa Verde").
2. 'type': 
   - 'elaborado': Si se trata de una masa, crema, salsa base, relleno, fondo, fermento, almíbar o preparación intermedia para componer platos.
   - 'plato': Si es un plato terminado listo para servir al comensal (tapa, entrante, principal, postre emplatado).
   - 'bebida': Si es un cóctel, batido, infusión o bebida.
3. 'descriptionES': Resumen, descripción sensorial o notas de emplatado y presentación.
4. 'portions': Raciones base calculadas en el escandallo (por defecto para platos/bebidas, ej. 4, 10). Si no se indica, estima según los ingredientes o pon 1.
5. 'yieldQuantity' y 'yieldUnit': Para elaborados, cantidad total resultante (ej. 1.5) y unidad ('kg', 'L', 'g', 'ml' o 'ud').
6. 'unitWeight' y 'unitWeightUnit': Si el rendimiento es en piezas ('ud'), peso por pieza (ej. 45 g).
7. 'ingredients': Array completo de todos los ingredientes necesarios. Para cada uno:
   - 'name': Nombre limpio del ingrediente en español (ej. "Harina de trigo floja", "Azúcar glas", "Mantequilla 82% MG", "Huevo pasteurizado", "Sal fina").
   - 'quantity': Cantidad numérica requerida (decimal positivo).
   - 'unit': Unidad de medida estándar ('kg', 'g', 'L', 'ml', 'ud', 'c/s', 'c/c', 'pizca', 'manojo').
   - 'grossQuantity': Peso bruto con merma si se especifica.
   - 'wastePercentage': Porcentaje de merma estimado o indicado (0-100).
   - 'notes': Aclaración técnica (ej. "a 18ºC", "tamizada", "picada muy fina", "clarificada").
8. 'steps': Pasos secuenciales y técnicos del proceso de elaboración en obrador o partida.
9. 'equipment': Maquinaria, moldes y utensilios necesarios (ej. "Horno de pisos", "Termomix", "Batidora con pala", "Aro de pastelería 20cm", "Termómetro sonda").
10. 'miseEnPlace': Tareas de preparación previa, pesado y acondicionamiento.
11. 'sustainabilityTips': Pautas de reducción de desperdicio alimentario, aprovechamiento de mermas o eficiencia energética.
12. 'allergens': Lista de alérgenos identificados según los 14 oficiales (gluten, crustáceos, huevos, pescado, cacahuetes, soja, lácteos, frutos de cáscara, apio, mostaza, sésamo, sulfitos, altramuces, moluscos).`;

      const contents = [
        {
          inlineData: {
            mimeType,
            data: cleanBase64,
          }
        },
        {
          text: prompt
        }
      ];

      const config = {
        systemInstruction: 'Eres un maestro pastelero y chef docente de Formación Profesional de Hostelería y Turismo en España. Tu labor es interpretar fichas técnicas y recetas en PDF con rigurosidad culinaria y devolver un objeto JSON estructurado.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            nameES: { type: Type.STRING, description: 'Nombre de la receta en español' },
            nameEN: { type: Type.STRING, description: 'Nombre en inglés si aplica' },
            type: { type: Type.STRING, enum: ['plato', 'elaborado', 'bebida'] },
            descriptionES: { type: Type.STRING, description: 'Descripción culinaria' },
            portions: { type: Type.NUMBER, description: 'Número de raciones base' },
            yieldQuantity: { type: Type.NUMBER, description: 'Cantidad resultante para elaborados' },
            yieldUnit: { type: Type.STRING, description: 'Unidad resultante (kg, L, ud, etc.)' },
            unitWeight: { type: Type.NUMBER, description: 'Peso por unidad si yieldUnit es ud' },
            unitWeightUnit: { type: Type.STRING, description: 'g o kg' },
            ingredients: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  name: { type: Type.STRING },
                  quantity: { type: Type.NUMBER },
                  unit: { type: Type.STRING },
                  grossQuantity: { type: Type.NUMBER },
                  wastePercentage: { type: Type.NUMBER },
                  notes: { type: Type.STRING },
                },
                required: ['name', 'quantity', 'unit']
              }
            },
            steps: {
              type: Type.ARRAY,
              items: { type: Type.STRING }
            },
            equipment: {
              type: Type.ARRAY,
              items: { type: Type.STRING }
            },
            miseEnPlace: { type: Type.STRING },
            sustainabilityTips: {
              type: Type.ARRAY,
              items: { type: Type.STRING }
            },
            allergens: {
              type: Type.ARRAY,
              items: { type: Type.STRING }
            }
          },
          required: ['nameES', 'type', 'ingredients', 'steps']
        }
      };

      // Probar modelos con fallback inteligente: gemini-4-hydrogen (principal) y gemini-3.5-flash-lite
      const candidateModels = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'];
      let response: any = null;
      let lastModelError: any = null;

      for (const modelName of candidateModels) {
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            response = await ai.models.generateContent({
              model: modelName,
              contents,
              config
            });
            if (response?.text) {
              break; // Éxito
            }
          } catch (modelErr: any) {
            lastModelError = modelErr;
            const errStr = String(modelErr?.message || modelErr);
            const isOverloaded = errStr.includes('503') || errStr.includes('429') || errStr.includes('high demand') || errStr.includes('UNAVAILABLE') || modelErr?.status === 503 || modelErr?.status === 429;
            console.warn(`Aviso: intento ${attempt} con modelo ${modelName} falló:`, errStr);
            if (isOverloaded && attempt < 2) {
              await new Promise(resolve => setTimeout(resolve, 1500));
            } else {
              break; // Pasar al siguiente modelo candidato
            }
          }
        }
        if (response?.text) {
          break;
        }
      }

      // Si falló con config estructurada, intentar un último rescate sin responseSchema estricto
      if (!response?.text) {
        for (const modelName of ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']) {
          try {
            response = await ai.models.generateContent({
              model: modelName,
              contents,
              config: {
                systemInstruction: config.systemInstruction,
                responseMimeType: 'application/json'
              }
            });
            if (response?.text) {
              break;
            }
          } catch (fallbackErr: any) {
            lastModelError = fallbackErr;
            console.warn(`Fallback sin schema en ${modelName} falló:`, fallbackErr?.message || fallbackErr);
          }
        }
      }

      if (!response?.text) {
        throw new Error(lastModelError?.message || 'No se recibió respuesta del modelo de IA.');
      }

      let responseText = response.text.trim();
      if (responseText.startsWith('```')) {
        responseText = responseText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      }
      const firstBrace = responseText.indexOf('{');
      const lastBrace = responseText.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace !== -1 && lastBrace >= firstBrace) {
        responseText = responseText.substring(firstBrace, lastBrace + 1);
      }

      let recipeData: any;
      try {
        recipeData = JSON.parse(responseText);
      } catch (parseErr) {
        console.error('Error parseando JSON de Gemini:', parseErr, 'Texto recibido:', responseText);
        throw new Error('La respuesta generada por la IA no tiene un formato estructurado válido.');
      }

      // Validar si el documento contenía una receta real o un archivo sin contenido gastronómico
      const ingredients = Array.isArray(recipeData.ingredients) ? recipeData.ingredients : [];
      const steps = Array.isArray(recipeData.steps) ? recipeData.steps : [];
      const docName = String(recipeData.nameES || '').toLowerCase();
      const docDesc = String(recipeData.descriptionES || '').toLowerCase();

      const indicatesNoRecipe = 
        docName.includes('no se ha proporcionado') ||
        docName.includes('no contiene') ||
        docName.includes('sin receta') ||
        docName.includes('logotipo') ||
        docDesc.includes('no contiene una ficha') ||
        docDesc.includes('no contiene receta') ||
        docDesc.includes('imagen institucional') ||
        docDesc.includes('institucional del centro');

      if (ingredients.length === 0 && indicatesNoRecipe) {
        return res.status(400).json({
          error: 'El documento o imagen subida no contiene una receta culinaria reconocible ni lista de ingredientes. Por favor, sube un documento PDF o imagen de una ficha técnica o receta gastronómica.'
        });
      }

      // Garantizar estructura completa normalizada
      recipeData.ingredients = ingredients;
      recipeData.steps = steps;
      if (!recipeData.nameES || indicatesNoRecipe) {
        recipeData.nameES = filename ? filename.replace(/\.[^/.]+$/, '') : 'Receta importada';
      }
      if (!recipeData.type || !['plato', 'elaborado', 'bebida'].includes(recipeData.type)) {
        recipeData.type = 'plato';
      }

      return res.status(200).json({ success: true, recipe: recipeData, filename });
    } catch (err: any) {
      console.error('Error parseando receta PDF con Gemini:', err);
      const isOverloaded = err?.message?.includes('503') || err?.message?.includes('high demand') || err?.message?.includes('UNAVAILABLE');
      const errorMsg = isOverloaded
        ? 'El servicio de IA está temporalmente sobrecargado. Por favor, reintenta en unos instantes.'
        : (err?.message || 'Error al procesar el archivo PDF de la receta con IA.');
      return res.status(500).json({ error: errorMsg });
    }
  });

  // API para analizar facturas de proveedores (JPG, PNG, WEBP, PDF) con Gemini multimodal y JSON Schema
  app.post(['/api/invoices/analyze', '/api/invoices/analyze/'], async (req, res) => {
    try {
      const { fileBase64, mimeType: providedMimeType, filename } = req.body;
      if (!fileBase64 || typeof fileBase64 !== 'string') {
        return res.status(400).json({ error: 'No se ha proporcionado ningún archivo de factura.' });
      }

      const apiKey = process.env.GEMINI_API_KEY;
      if (!apiKey) {
        return res.status(500).json({ error: 'La clave de Gemini API no está configurada en el servidor.' });
      }

      // Detectar y validar MIME type admitido (JPG, PNG, WEBP, PDF)
      const lowerName = String(filename || '').toLowerCase();
      let mimeType = String(providedMimeType || '').toLowerCase().trim();
      if (!mimeType) {
        if (fileBase64.startsWith('data:application/pdf') || lowerName.endsWith('.pdf')) {
          mimeType = 'application/pdf';
        } else if (fileBase64.startsWith('data:image/jpeg') || fileBase64.startsWith('data:image/jpg') || lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) {
          mimeType = 'image/jpeg';
        } else if (fileBase64.startsWith('data:image/png') || lowerName.endsWith('.png')) {
          mimeType = 'image/png';
        } else if (fileBase64.startsWith('data:image/webp') || lowerName.endsWith('.webp')) {
          mimeType = 'image/webp';
        }
      }
      if (mimeType === 'image/jpg') mimeType = 'image/jpeg';

      const allowedMimes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
      if (!allowedMimes.includes(mimeType)) {
        return res.status(400).json({
          error: 'Formato de archivo no compatible. Sube una imagen JPG, PNG, WEBP o un documento PDF.'
        });
      }

      const cleanBase64 = fileBase64.replace(/^data:[^;]+;base64,/, '').replace(/^data:;base64,/, '').trim();
      if (!cleanBase64 || cleanBase64.length < 50) {
        return res.status(400).json({ error: 'El archivo cargado está vacío o dañado.' });
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });

      const prompt = `Analiza esta factura o albarán valorado de proveedor de hostelería/alimentación (España / Canarias) y extrae TODOS los datos con máxima precisión contable y culinaria.

REGLAS ESTRICTAS DE EXTRACCIÓN Y CÁLCULO:
1. PROVEEDOR:
   - Extrae el nombre comercial o razón social del EMISOR de la factura en 'providerName' (NUNCA el cliente o destinatario como "IES San Marcos" o centro educativo).
   - Extrae 'providerTaxId' (CIF/NIF), 'invoiceNumber' y 'invoiceDate' (YYYY-MM-DD) si son visibles.
2. IMPORTE NETO SIN IMPUESTOS (CRÍTICO):
   - Usa SIEMPRE importes NETOS sin IGIC ni IVA (base imponible o precio unitario neto tras descuentos de línea).
   - En Canarias se aplica IGIC (0%, 3%, 7%) y en Península IVA (4%, 10%, 21%). Si una factura muestra precios CON impuesto incluido (ej. ticket de supermercado con PVP IVA/IGIC incluido) y especifica el % de impuesto de la línea o pie, descuenta el impuesto (neto = bruto / (1 + tipo)). Si NO queda claro si un precio incluye o excluye impuestos, calcula tu mejor estimación y marca 'isAmbiguous: true' indicando el motivo exacto en 'ambiguityReason'.
   - Si hay descuento comercial por línea (% dto), aplícalo al importe neto de la línea.
3. NORMALIZACIÓN A UNIDAD BASE ('kg', 'L' o 'ud'):
   - Convierte siempre a una de las 3 unidades base: 'kg' (sólidos y pesos: g -> dividir entre 1000), 'L' (líquidos y volúmenes: ml -> dividir entre 1000, cl -> dividir entre 100), 'ud' (piezas que no se compran por peso/volumen, ej. huevos, piezas de bollería, láminas, botes sin peso especificado).
   - Calcula 'baseUnitsTotal' = cantidad facturada × contenido neto por bulto/envase en unidad base.
   - Calcula 'netUnitPrice' = lineNetTotal / baseUnitsTotal (precio neto por 1 kg, 1 L o 1 ud). Redondea a máximo 4 decimales.
   - Ejemplos reales de obrador y compras:
     * "HARINA FUERZA W320 SACO 25KG" | Qty: 2 | Neto línea: 42,00 € -> packFormat: "Saco 25 kg", unitBase: "kg", baseUnitsTotal: 50, netUnitPrice: 0.84
     * "LECHE ENTERA UHT CAJA 12x1L" | Qty: 1 | Neto línea: 14,40 € -> packFormat: "Caja 12×1 L", unitBase: "L", baseUnitsTotal: 12, netUnitPrice: 1.20
     * "MANTEQUILLA 82% PLACA 2KG" | Qty: 3 | Neto línea: 51,00 € -> packFormat: "Placa 2 kg", unitBase: "kg", baseUnitsTotal: 6, netUnitPrice: 8.50
     * "FRAMBUESA BANDEJA 500G" | Qty: 4 | Neto línea: 24,00 € -> packFormat: "Bandeja 500 g", unitBase: "kg", baseUnitsTotal: 2, netUnitPrice: 12.00
     * "ACEITE OLIVA VIRGEN EXTRA GARRAFA 5L" | Qty: 2 | Neto línea: 78,00 € -> packFormat: "Garrafa 5 L", unitBase: "L", baseUnitsTotal: 10, netUnitPrice: 7.80
     * "HUEVOS FRESCOS L CARTON 30 UD" | Qty: 2 | Neto línea: 13,20 € -> packFormat: "Cartón 30 ud", unitBase: "ud", baseUnitsTotal: 60, netUnitPrice: 0.22
     * Si el precio unitario en factura ya viene por kg (peso variable, ej. carne/pescado/fruta: 3,450 kg × 8,90 €/kg = 30,71 €), entonces baseUnitsTotal = 3.45, netUnitPrice = 8.90, packFormat = "Peso variable (kg)".
4. NOMBRE NORMALIZADO ('normalizedName'):
   - Limpia códigos internos, referencias, marcas irrelevantes y formatos de empaque para facilitar el emparejamiento con el catálogo de ingredientes (ej. "REF 4021 HARINA FUERZA SACO 25KG" -> "Harina de fuerza").
5. ADVERTENCIAS DE AMBIGÜEDAD ('isAmbiguous' y 'ambiguityReason'):
   - Marca 'isAmbiguous: true' SIEMPRE que: el texto esté borroso o cortado; no se indique el peso/volumen del envase (ej. "Caja tomate" sin kg); no quede claro si el precio lleva IGIC/IVA incluido; el cálculo matemático no cuadre exactamente con el total de línea; o haya varias interpretaciones posibles del formato.
6. LÍNEAS QUE NO SON INGREDIENTES ('isLikelyNonIngredient'):
   - Incluye todas las líneas visibles de la factura para transparencia, pero marca 'isLikelyNonIngredient: true' en portes, transporte, fianzas de cajas/palets, envases vacíos, bolsas, papel film/aluminio, productos de limpieza/desinfección, menaje o descuentos globales.
7. VALIDACIÓN DEL DOCUMENTO:
   - Si la imagen está totalmente borrosa/ilegible o NO es una factura/albarán/ticket de compra, establece 'isValidInvoice: false', explica el motivo en 'documentWarning' y devuelve 'items: []'.`;

      const contents = [
        {
          inlineData: {
            mimeType,
            data: cleanBase64,
          }
        },
        {
          text: prompt
        }
      ];

      const config = {
        systemInstruction: 'Eres un experto jefe de compras y controller de costes de hostelería, cocina y pastelería en España. Analizas facturas de proveedores con rigor contable, separando siempre importes netos sin IGIC/IVA y normalizando formatos de compra a precio neto por kg, L o ud.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            isValidInvoice: { type: Type.BOOLEAN, description: 'true si el documento es una factura, albarán valorado o ticket de proveedor legible' },
            documentWarning: { type: Type.STRING, description: 'Advertencia general sobre calidad, impuestos o legibilidad si procede' },
            providerName: { type: Type.STRING, description: 'Nombre comercial o fiscal del proveedor emisor' },
            providerTaxId: { type: Type.STRING, description: 'NIF/CIF del proveedor si es visible' },
            invoiceNumber: { type: Type.STRING, description: 'Número de factura o albarán si es visible' },
            invoiceDate: { type: Type.STRING, description: 'Fecha de emisión YYYY-MM-DD si es visible' },
            taxRegimeDetected: { type: Type.STRING, description: 'Régimen fiscal detectado (ej. IGIC, IVA, Mixto, No especificado)' },
            items: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  originalDescription: { type: Type.STRING },
                  normalizedName: { type: Type.STRING },
                  quantity: { type: Type.NUMBER },
                  packFormat: { type: Type.STRING },
                  lineNetTotal: { type: Type.NUMBER },
                  unitBase: { type: Type.STRING, enum: ['kg', 'L', 'ud'] },
                  baseUnitsTotal: { type: Type.NUMBER },
                  netUnitPrice: { type: Type.NUMBER },
                  isAmbiguous: { type: Type.BOOLEAN },
                  ambiguityReason: { type: Type.STRING },
                  isLikelyNonIngredient: { type: Type.BOOLEAN }
                },
                required: [
                  'originalDescription',
                  'normalizedName',
                  'quantity',
                  'packFormat',
                  'lineNetTotal',
                  'unitBase',
                  'baseUnitsTotal',
                  'netUnitPrice',
                  'isAmbiguous',
                  'isLikelyNonIngredient'
                ]
              }
            }
          },
          required: ['isValidInvoice', 'providerName', 'items']
        }
      };

      const candidateModels = ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'];
      let response: any = null;
      let lastModelError: any = null;

      for (const modelName of candidateModels) {
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            response = await ai.models.generateContent({
              model: modelName,
              contents,
              config
            });
            if (response?.text) break;
          } catch (modelErr: any) {
            lastModelError = modelErr;
            const errStr = String(modelErr?.message || modelErr);
            const isOverloaded =
              errStr.includes('503') ||
              errStr.includes('429') ||
              errStr.includes('high demand') ||
              errStr.includes('UNAVAILABLE') ||
              modelErr?.status === 503 ||
              modelErr?.status === 429;
            console.warn(`Factura IA intento ${attempt} con ${modelName} falló:`, errStr);
            if (isOverloaded && attempt < 2) {
              await new Promise(resolve => setTimeout(resolve, 1500));
            } else {
              break;
            }
          }
        }
        if (response?.text) break;
      }

      if (!response?.text) {
        throw new Error(lastModelError?.message || 'No se recibió respuesta del modelo de análisis de facturas.');
      }

      let responseText = response.text.trim();
      if (responseText.startsWith('```')) {
        responseText = responseText.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
      }
      const firstBrace = responseText.indexOf('{');
      const lastBrace = responseText.lastIndexOf('}');
      if (firstBrace !== -1 && lastBrace !== -1 && lastBrace >= firstBrace) {
        responseText = responseText.substring(firstBrace, lastBrace + 1);
      }

      let parsed: any;
      try {
        parsed = JSON.parse(responseText);
      } catch (parseErr) {
        console.error('Error parseando JSON de factura:', parseErr, responseText);
        return res.status(500).json({
          error: 'No se pudo interpretar la respuesta estructurada de la factura. Intenta subir una foto más nítida o en formato PDF.'
        });
      }

      const rawItems = Array.isArray(parsed.items) ? parsed.items : [];

      if (parsed.isValidInvoice === false && rawItems.length === 0) {
        return res.status(400).json({
          error: parsed.documentWarning || 'El archivo no parece contener una factura o albarán legible con líneas de producto. Revisa la nitidez de la imagen e inténtalo de nuevo.'
        });
      }

      if (rawItems.length === 0) {
        return res.status(400).json({
          error: parsed.documentWarning || 'No se detectaron líneas de producto con precios en el documento. Verifica que la factura esté completa y bien enfocada.'
        });
      }

      // Saneado numérico y verificación cruzada de coherencia unitaria
      const sanitizedItems = rawItems.map((item: any, idx: number) => {
        const quantity = Number.isFinite(Number(item.quantity)) && Number(item.quantity) > 0 ? Number(item.quantity) : 1;
        const lineNetTotal = Number.isFinite(Number(item.lineNetTotal)) && Number(item.lineNetTotal) >= 0 ? Number(item.lineNetTotal) : 0;
        const baseUnitsTotal = Number.isFinite(Number(item.baseUnitsTotal)) && Number(item.baseUnitsTotal) > 0 ? Number(item.baseUnitsTotal) : quantity;
        const unitRaw = String(item.unitBase || 'ud').trim();
        const unitBase: 'kg' | 'L' | 'ud' = unitRaw === 'kg' ? 'kg' : (unitRaw === 'L' || unitRaw === 'l' ? 'L' : 'ud');

        let netUnitPrice = Number.isFinite(Number(item.netUnitPrice)) && Number(item.netUnitPrice) >= 0 ? Number(item.netUnitPrice) : 0;
        let isAmbiguous = Boolean(item.isAmbiguous);
        let ambiguityReason = String(item.ambiguityReason || '').trim();

        if (lineNetTotal > 0 && baseUnitsTotal > 0) {
          const expectedUnitPrice = lineNetTotal / baseUnitsTotal;
          if (netUnitPrice <= 0) {
            netUnitPrice = expectedUnitPrice;
          } else {
            const diffRatio = Math.abs(netUnitPrice - expectedUnitPrice) / Math.max(expectedUnitPrice, 0.0001);
            if (diffRatio > 0.08) {
              isAmbiguous = true;
              const checkNote = `El importe neto (${lineNetTotal.toFixed(2)} € / ${baseUnitsTotal} ${unitBase} = ${expectedUnitPrice.toFixed(3)} €/${unitBase}) difiere del precio unitario detectado (${netUnitPrice.toFixed(3)} €/${unitBase}).`;
              ambiguityReason = ambiguityReason ? `${ambiguityReason} ${checkNote}` : checkNote;
            }
          }
        }

        if (netUnitPrice <= 0 && !item.isLikelyNonIngredient) {
          isAmbiguous = true;
          const zeroNote = 'No se pudo determinar un precio neto unitario válido.';
          ambiguityReason = ambiguityReason ? `${ambiguityReason} ${zeroNote}` : zeroNote;
        }

        return {
          lineId: `line-${idx}-${Date.now()}`,
          originalDescription: String(item.originalDescription || '').trim() || `Línea ${idx + 1}`,
          normalizedName: String(item.normalizedName || item.originalDescription || '').trim() || `Ingrediente ${idx + 1}`,
          quantity: Number(quantity.toFixed(4)),
          packFormat: String(item.packFormat || '').trim(),
          lineNetTotal: Number(lineNetTotal.toFixed(2)),
          unitBase,
          baseUnitsTotal: Number(baseUnitsTotal.toFixed(4)),
          netUnitPrice: Number(netUnitPrice.toFixed(4)),
          isAmbiguous,
          ambiguityReason,
          isLikelyNonIngredient: Boolean(item.isLikelyNonIngredient)
        };
      });

      return res.status(200).json({
        success: true,
        invoice: {
          isValidInvoice: parsed.isValidInvoice !== false,
          documentWarning: String(parsed.documentWarning || '').trim(),
          providerName: String(parsed.providerName || '').trim(),
          providerTaxId: String(parsed.providerTaxId || '').trim(),
          invoiceNumber: String(parsed.invoiceNumber || '').trim(),
          invoiceDate: String(parsed.invoiceDate || '').trim(),
          taxRegimeDetected: String(parsed.taxRegimeDetected || '').trim(),
          items: sanitizedItems
        }
      });
    } catch (err: any) {
      console.error('Error analizando factura con Gemini:', err);
      const errStr = String(err?.message || err);
      const isOverloaded = errStr.includes('503') || errStr.includes('429') || errStr.includes('high demand') || errStr.includes('UNAVAILABLE');
      return res.status(isOverloaded ? 503 : 500).json({
        error: isOverloaded
          ? 'El servicio de análisis IA está temporalmente ocupado. Reintenta en unos segundos.'
          : (err?.message || 'Error inesperado al analizar la factura.')
      });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      // Proteger rutas /api/ de devolver el index.html
      if (req.path.startsWith('/api/')) {
        return res.status(404).json({ error: `Ruta de API no encontrada: ${req.path}` });
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Middleware global de errores para garantizar respuestas JSON ante cualquier fallo
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    console.error('Error no capturado en servidor Express:', err);
    if (req.path?.startsWith('/api/')) {
      return res.status(err.status || 500).json({
        error: err.message || 'Error interno del servidor procesando la solicitud.'
      });
    }
    next(err);
  });

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Servidor corriendo en http://localhost:${PORT}`);
  });
}

startServer();
