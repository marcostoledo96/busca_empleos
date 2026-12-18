// Servicio de scraping — orquesta la extracción de ofertas desde las plataformas.
//
// Este servicio es el "director de orquesta" del scraping:
// 1. Construye las URLs de búsqueda según la plataforma.
// 2. Llama al Actor de Apify correspondiente.
// 3. Espera a que termine y obtiene los resultados crudos.
// 4. Normaliza los resultados al formato de nuestra tabla.
// 5. Retorna las ofertas listas para guardar en la base de datos.
//
// ¿Por qué separar scraping de normalización?
// Porque si mañana cambiamos de Actor de Apify (ej: por uno más barato),
// solo modificamos este archivo. La normalización sigue igual.
// Y si LinkedIn cambia el formato de output, solo toco la normalización.
// Cada pieza tiene UNA responsabilidad. Es el principio "S" de SOLID:
// Single Responsibility.

const {
    clienteApify,
    ACTORES,
    TERMINOS_BUSQUEDA_DEFECTO,
    REMOTIVE_API_BASE,
    REMOTEOK_API_BASE,
    JOOBLE_API_URL,
    JOOBLE_API_KEY,
    construirUrlsLinkedin,
    construirUrlsComputrabajo,
    construirUrlsBumeran,
} = require('../config/apify');

const { crearEjecucionFuente } = require('../utils/ejecucion-fuente');

// Las opciones de control son internas; no forman parte de las preferencias de búsqueda.
function prepararEjecucion(plataforma, opciones) {
    if (!opciones || typeof opciones !== 'object' || Array.isArray(opciones)) {
        resolverConfiguracion(plataforma, opciones);
    }
    const { timeoutMs, timeoutPeticionMs, signal, controlRedireccion, ...busqueda } = opciones;
    return {
        opciones: resolverConfiguracion(plataforma, busqueda).opciones,
        ejecucion: crearEjecucionFuente(plataforma, { timeoutMs, timeoutPeticionMs, signal, controlRedireccion }),
    };
}

const { resolverConfiguracion, palabrasBusqueda } = require('./servicio-configuracion-busqueda');
const { normalizarLote, detectarIdioma, parsearFechaRelativaComputrabajo } = require('./servicio-normalizacion');
const cheerio = require('cheerio');
const { randomUUID } = require('crypto');
const { DESTINO_SANDBOX, DESTINO_PRODUCCION, LIMITES_GETONBRD, DEFAULTS_GETONBRD, validarDestinoGetonbrd } = require('../config/getonbrd');
const {
    obtenerIdentidadCanonica,
    canonizarUrlPlataforma,
} = require('./servicio-identidad-ofertas');

/**
 * Evalúo si una oferta normalizada es elegible para computar dentro de la cuota útil.
 * Una oferta ocupa cupo si:
 * 1. Tiene URL canónica válida.
 * 2. Su idioma es admitido por el perfil (no inglés).
 * 3. Si tiene fecha de publicación conocida, se encuentra dentro de la ventana de días admitida.
 *
 * @param {Object} oferta - Oferta normalizada.
 * @param {number} limiteVentanaMs - Timestamp mínimo admisible.
 * @returns {{ elegible: boolean, motivoDescarte?: 'idioma' | 'antigua' | 'invalida' }}
 */
function evaluarElegibilidadOferta(oferta, limiteVentanaMs, control) {
    if (!oferta || !oferta.url) {
        return { elegible: false, motivoDescarte: 'invalida' };
    }
    // Idioma: perfil excluye ofertas en inglés
    const idiomaExcluido = detectarIdioma(oferta.titulo, oferta.descripcion) === 'en';
    control?.contarIdioma(idiomaExcluido);
    if (idiomaExcluido) {
        return { elegible: false, motivoDescarte: 'idioma' };
    }
    // Fecha de publicación: si es conocida, debe estar dentro de la ventana
    if (oferta.fecha_publicacion) {
        const d = new Date(oferta.fecha_publicacion);
        if (!isNaN(d.getTime()) && d.getTime() <= Date.now() + 24 * 3600000) {
            if (d.getTime() < limiteVentanaMs) {
                return { elegible: false, motivoDescarte: 'antigua' };
            }
        }
    }
    return { elegible: true };
}

// Headers comunes para las requests de scraping directo (sin Apify).
// Simulan un navegador real para evitar bloqueos por User-Agent genérico.
const HEADERS_SCRAPING = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
    'Accept-Language': 'es-AR,es;q=0.9',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
};

/**
 * Canonizo una URL genérica para deduplicación intra-ejecución con Set.
 * Utilizo la lógica canónica consistente de servicio-identidad-ofertas.
 *
 * @param {string} url - URL cruda.
 * @returns {string|null} URL normalizada o null.
 */
function canonizarUrlGeneral(url) {
    if (!url || typeof url !== 'string') return null;
    const urlLimpia = url.trim();
    if (!urlLimpia) return null;
    return canonizarUrlPlataforma(urlLimpia, 'general');
}

/**
 * Consolido dos ofertas que comparten la MISMA identidad canónica dentro del mismo lote,
 * preservando el contenido más completo y de mayor calidad.
 *
 * En ningún caso fusiono ofertas de diferentes portales ni por similitud difusa.
 *
 * @param {Object} existente - Oferta ya registrada en el lote.
 * @param {Object} nueva - Oferta duplicada recibida en el lote.
 * @returns {Object} Oferta consolidada con la mejor información disponible.
 */
function consolidarOfertaDuplicada(existente, nueva) {
    if (!existente) return { ...nueva };
    if (!nueva) return { ...existente };

    const resultado = { ...existente };

    // 1. Descripción: si la nueva tiene mayor longitud o completitud, y la existente no es manual
    const lenExistente = (existente.descripcion || '').length;
    const lenNueva = (nueva.descripcion || '').length;
    if (lenNueva > lenExistente && existente.origen_descripcion !== 'manual') {
        resultado.descripcion = nueva.descripcion;
        resultado.descripcion_completitud = nueva.descripcion_completitud || existente.descripcion_completitud;
        resultado.origen_descripcion = nueva.origen_descripcion || existente.origen_descripcion;
    }

    // 2. Ubicación y modalidad: si la existente estaba vacía/nula y la nueva la informa
    if ((!resultado.ubicacion || resultado.ubicacion.trim() === '') && nueva.ubicacion && nueva.ubicacion.trim() !== '') {
        resultado.ubicacion = nueva.ubicacion;
    }
    if ((!resultado.modalidad || resultado.modalidad.trim() === '') && nueva.modalidad && nueva.modalidad.trim() !== '') {
        resultado.modalidad = nueva.modalidad;
    }

    // 3. Empresa y nivel requerido
    if ((!resultado.empresa || resultado.empresa.trim() === '') && nueva.empresa && nueva.empresa.trim() !== '') {
        resultado.empresa = nueva.empresa;
    }
    if ((!resultado.nivel_requerido || resultado.nivel_requerido.trim() === '') && nueva.nivel_requerido && nueva.nivel_requerido.trim() !== '') {
        resultado.nivel_requerido = nueva.nivel_requerido;
    }

    // 4. Salarios y moneda
    if (resultado.salario_min == null && nueva.salario_min != null) {
        resultado.salario_min = nueva.salario_min;
    }
    if (resultado.salario_max == null && nueva.salario_max != null) {
        resultado.salario_max = nueva.salario_max;
    }
    if ((!resultado.moneda || resultado.moneda.trim() === '') && nueva.moneda && nueva.moneda.trim() !== '') {
        resultado.moneda = nueva.moneda;
    }

    // 5. Fecha de publicación
    if (!resultado.fecha_publicacion && nueva.fecha_publicacion) {
        resultado.fecha_publicacion = nueva.fecha_publicacion;
    }

    // 6. Datos crudos: combinar manteniendo trazabilidad
    if (existente.datos_crudos || nueva.datos_crudos) {
        resultado.datos_crudos = Object.assign({}, existente.datos_crudos, nueva.datos_crudos);
    }

    return resultado;
}

/**
 * Deduplica un lote de ofertas en memoria por identidad canónica, consolidando el mejor contenido
 * cuando se detecten duplicados con la MISMA identidad.
 *
 * @param {Array<Object>} ofertas - Lista de ofertas normalizadas.
 * @returns {{ ofertasDeduplicadas: Array<Object>, duplicadasDescartadas: number }}
 */
function deduplicarYConsolidarLote(ofertas) {
    if (!Array.isArray(ofertas)) {
        return { ofertasDeduplicadas: [], duplicadasDescartadas: 0 };
    }

    const mapaPorIdentidad = new Map();
    let duplicadasDescartadas = 0;

    for (const oferta of ofertas) {
        const identidad = obtenerIdentidadCanonica(oferta);
        if (!identidad) {
            continue;
        }

        if (mapaPorIdentidad.has(identidad)) {
            duplicadasDescartadas++;
            const existente = mapaPorIdentidad.get(identidad);
            mapaPorIdentidad.set(identidad, consolidarOfertaDuplicada(existente, oferta));
        } else {
            mapaPorIdentidad.set(identidad, { ...oferta, identidad_canonica: identidad });
        }
    }

    return {
        ofertasDeduplicadas: Array.from(mapaPorIdentidad.values()),
        duplicadasDescartadas,
    };
}

/**
 * Adjunto métricas extendidas al array resultado de forma no enumerable para no alterar
 * comparaciones de igualdad profunda (toEqual) en suites de pruebas preexistentes.
 *
 * @param {Array<Object>} resultado - Array de ofertas resultantes.
 * @param {Object} metricas - Diccionario con métricas extendidas.
 * @returns {Array<Object>} El mismo array con propiedades no enumerables adjuntas.
 */
function adjuntarMetricas(resultado, metricas) {
    for (const [clave, valor] of Object.entries(metricas)) {
        Object.defineProperty(resultado, clave, {
            value: valor,
            enumerable: false,
            configurable: true,
            writable: true,
        });
    }
    Object.defineProperty(resultado, 'metricas', {
        value: metricas,
        enumerable: false,
        configurable: true,
        writable: true,
    });
    return resultado;
}

/**
 * Ejecuto el scraping de LinkedIn Jobs.
 *
 * El flujo es:
 * 1. Construyo URLs de búsqueda de LinkedIn con los filtros.
 * 2. Llamo al actor de Apify con esas URLs.
 * 3. Espero a que termine (puede tardar 1-2 minutos).
 * 4. Obtengo los datos crudos del dataset.
 * 5. Los normalizo al formato de nuestra tabla.
 *
 * @param {Object} opciones - Opciones de ejecución.
 * @param {number} [opciones.maxResultados=100] - Máximo de ofertas a extraer.
 * @param {string[]} [opciones.terminos] - Términos de búsqueda personalizados.
 * @param {string} [opciones.ubicacion] - Ubicación personalizada.
 * @returns {Object[]} Array de ofertas normalizadas listas para la BD.
 */
async function ejecutarScrapingLinkedin(opciones = {}) {
    const preparada = prepararEjecucion('linkedin', opciones);
    opciones = preparada.opciones;
    const control = preparada.ejecucion;
    if (!process.env.APIFY_TOKEN) return control.sinCredenciales();
    const maxResultados = opciones.maxResultados || 100;

    try {
        console.log('Scraping LinkedIn: construyendo URLs de búsqueda...');
        const urls = construirUrlsLinkedin({
            terminos: opciones.terminos,
            ubicacion: opciones.ubicacion,
            ubicaciones: opciones.ubicaciones,
            filtrarNivelLinkedin: opciones.filtrarNivelLinkedin,
        });
        console.log(`Scraping LinkedIn: ${urls.length} URL(s) de búsqueda generadas.`);
        if (!urls.length) {
            const error = new Error('Necesito términos de búsqueda utilizables para LinkedIn; no envío consultas vacías ni las sustituyo por defaults.');
            error.codigo = 'consulta_incompatible_fuente';
            error.status = 400;
            throw error;
        }

        // Actor restaurado: curious_coder/linkedin-jobs-scraper (hKByXkMQaC5Qt9UMN).
        // Input del actor:
        //   urls          → array de strings con las URLs de búsqueda de LinkedIn.
        //   count         → límite de resultados totales.
        //   scrapeCompany → si scraped info adicional de la empresa; lo desactivamos
        //                   para reducir costo y tiempo de ejecución.
        console.log('Scraping LinkedIn: ejecutando actor de Apify...');
        const { items } = await control.ejecutarActor(clienteApify, ACTORES.LINKEDIN, {
            urls,
            count: maxResultados,
            scrapeCompany: false,
        }, urls);

        console.log(`Scraping LinkedIn: ${items.length} ofertas crudas obtenidas.`);

        const ofertasNormalizadas = normalizarLote(items, 'linkedin');
        console.log(`Scraping LinkedIn: ${ofertasNormalizadas.length} ofertas normalizadas.`);

        const { ofertasDeduplicadas, duplicadasDescartadas } = deduplicarYConsolidarLote(ofertasNormalizadas);

        const resultado = ofertasDeduplicadas.slice(0, maxResultados);
        adjuntarMetricas(resultado, {
            maxResultados,
            ventanaDias: 14,
            consultasEjecutadas: urls.length,
            consultasOmitidas: 0,
            totalCrudos: items.length,
            totalElegibles: resultado.length,
            duplicadasDescartadas,
            antiguasDescartadas: 0,
            sinFechaConocida: resultado.filter(oferta => !oferta.fecha_publicacion).length,
            motivoFinalizacion: resultado.length >= maxResultados ? 'limite_resultados' : 'agotado',
        });

        return control.finalizar(resultado);

    } catch (error) {
        return control.finalizar(null, error);
    }
}

/**
 * Ejecuto el scraping de Computrabajo Argentina usando fetch() + cheerio.
 *
 * A diferencia del resto de los scrapers basados en Apify, este usa scraping
 * directo porque Computrabajo sirve sus listados como HTML server-side (SSR).
 * No necesita JavaScript para renderizar — los datos están en el HTML crudo.
 *
 * Flujo:
 * 1. Para cada término, busco en ar.computrabajo.com/empleos-de-{termino} y
 *    extraigo los cards de oferta del listado (título, empresa, ubicación, URL).
 * 2. Para cada oferta del listado, hago un fetch de la página de detalle para
 *    obtener la descripción completa y la modalidad de trabajo.
 *    Las requests de detalle van en lotes de 5 con 300ms de pausa entre lotes.
 *
 * @param {Object} opciones - Opciones de ejecución.
 * @param {number} [opciones.maxResultados=50] - Máximo de ofertas a extraer.
 * @param {string[]} [opciones.terminos] - Términos de búsqueda personalizados.
 * @returns {Object[]} Array de ofertas normalizadas listas para la BD.
 */
const HOSTS_COMPUTRABAJO_VALIDOS = new Set(['www.computrabajo.com.ar', 'ar.computrabajo.com']);

// Normalizo y valido el enlace de una tarjeta de Computrabajo antes de solicitar su detalle:
// exige HTTPS, sin credenciales embebidas y dominio perteneciente a Computrabajo Argentina.
function normalizarUrlDetalleComputrabajo(href) {
    if (typeof href !== 'string') return null;
    const sinFragmento = href.split('#')[0].trim();
    if (!sinFragmento) return null;
    let parsed;
    try {
        if (sinFragmento.startsWith('/')) {
            if (sinFragmento.startsWith('//')) return null;
            parsed = new URL(sinFragmento, 'https://ar.computrabajo.com');
        } else if (/^https:\/\//i.test(sinFragmento)) {
            parsed = new URL(sinFragmento);
        } else {
            return null;
        }
    } catch {
        return null;
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return null;
    if (!HOSTS_COMPUTRABAJO_VALIDOS.has(parsed.hostname.toLowerCase())) return null;
    return parsed.toString();
}

async function ejecutarScrapingComputrabajo(opciones = {}) {
    const preparada = prepararEjecucion('computrabajo', opciones);
    opciones = preparada.opciones;
    const control = preparada.ejecucion;
    const maxResultados = opciones.maxResultados || 50;
    // Lotes de 5 requests simultáneas al obtener detalles, con pausa entre lotes.
    const CONCURRENCIA_DETALLE = 5;
    const PAUSA_ENTRE_LOTES_MS = 300;
    const MAX_PAGINAS_COMPUTRABAJO = opciones.maxPaginasPorTermino
        ? Math.min(opciones.maxPaginasPorTermino, 2)
        : 2;
    // Techo global de peticiones HTTP (listados + detalles) y presupuesto de detalles por término
    const TOPE_DEFAULT_PETICIONES_COMPUTRABAJO = Math.max(60, maxResultados + 20);
    const MAX_PETICIONES_COMPUTRABAJO = opciones.maxPeticiones || TOPE_DEFAULT_PETICIONES_COMPUTRABAJO;
    const MAX_DETALLES_POR_TERMINO = opciones.maxDetallesPorTermino || Math.min(MAX_PETICIONES_COMPUTRABAJO, Math.max(maxResultados, 30));
    const diasVentana = 30;
    const limite30Dias = Date.now() - diasVentana * 24 * 60 * 60 * 1000;

    try {
        const terminos = opciones.terminos || [];
        const urls = construirUrlsComputrabajo({ terminos: opciones.terminos });
        console.log(`Scraping Computrabajo: ${urls.length} URL(s) de búsqueda generadas (tope: ${MAX_PETICIONES_COMPUTRABAJO} peticiones, máx ${MAX_DETALLES_POR_TERMINO} detalles/término).`);

        // === Paso 1: Extraer cards básicos del listado ===
        // Deduplicación temprana y consolidación en memoria con Map antes de fetchear detalles.
        const tarjetasVistas = new Map();
        const ofertasElegibles = [];
        let totalCrudos = 0;
        let duplicadasDescartadas = 0;
        let antiguasDescartadas = 0;
        let sinFechaConocida = 0;
        let peticionesListado = 0;
        let peticionesDetalle = 0;
        const urlsConsultadas = new Set();
        // Contador persistente de detalles por término a través de todas sus páginas (B-06)
        const detallesPorTermino = new Map();
        let huboTarjetasEnUltimaRonda = false;

        // B-08: Cada consulta con oportunidad útil requiere al menos 1 petición de listado y 1 de detalle
        const MIN_PETICIONES_POR_CONSULTA_UTIL = 2;
        // Decidimos antes de la primera ronda cuántas consultas pueden recibir una oportunidad útil con el presupuesto
        const maxConsultasUtiles = Math.max(1, Math.floor(MAX_PETICIONES_COMPUTRABAJO / MIN_PETICIONES_POR_CONSULTA_UTIL));
        const urlsPlanificadas = urls.slice(0, maxConsultasUtiles);
        let interrupcionPorPresupuesto = false;
        let interrupcionPorCorteProveedor = false;
        const peticionesActuales = () => Math.max(peticionesListado + peticionesDetalle, control.peticionesUsadas());
        control.conservar(() => ({ ofertas: ofertasElegibles.slice(0, maxResultados), metricas: {
            totalCrudos, duplicadasDescartadas, antiguasDescartadas, sinFechaConocida,
        } }));

        buclePaginas: for (let pagina = 1; pagina <= MAX_PAGINAS_COMPUTRABAJO; pagina++) {
            let tarjetasEncontradasRonda = 0;

            // En páginas posteriores a la 1, si no queda presupuesto para listado + al menos 1 detalle, cortamos
            if (pagina > 1 && peticionesActuales() + MIN_PETICIONES_POR_CONSULTA_UTIL > MAX_PETICIONES_COMPUTRABAJO) {
                interrupcionPorPresupuesto = true;
                break buclePaginas;
            }

            let idxUrl = 0;
            while (idxUrl < urlsPlanificadas.length) {
                const urlBase = urlsPlanificadas[idxUrl];
                idxUrl++;

                if (ofertasElegibles.length >= maxResultados) break buclePaginas;
                if (peticionesActuales() >= MAX_PETICIONES_COMPUTRABAJO) break buclePaginas;

                // Si ya ejecutamos alguna petición y no queda presupuesto para listado + al menos 1 detalle,
                // no gastamos la última petición en un listado huérfano sin detalles (B-08).
                if (peticionesActuales() > 0 &&
                    peticionesActuales() + MIN_PETICIONES_POR_CONSULTA_UTIL > MAX_PETICIONES_COMPUTRABAJO) {
                    interrupcionPorPresupuesto = true;
                    break buclePaginas;
                }

                // Función auxiliar para reponer o incorporar dinámicamente el siguiente término si hay presupuesto (B-08, B-09):
                const intentarIncorporarSiguienteTermino = () => {
                    const terminosPlanificadosPendientes = urlsPlanificadas.length - idxUrl;
                    const peticionesNecesarias = (terminosPlanificadosPendientes + 1) * MIN_PETICIONES_POR_CONSULTA_UTIL;
                    if (pagina === 1 &&
                        urlsPlanificadas.length < urls.length &&
                        ofertasElegibles.length < maxResultados &&
                        peticionesActuales() + peticionesNecesarias <= MAX_PETICIONES_COMPUTRABAJO) {
                        urlsPlanificadas.push(urls[urlsPlanificadas.length]);
                    }
                };

                urlsConsultadas.add(urlBase);
                const urlBusqueda = pagina === 1
                    ? urlBase
                    : (urlBase.includes('?') ? `${urlBase}&p=${pagina}` : `${urlBase}?p=${pagina}`);

                peticionesListado++;
                console.log(`Scraping Computrabajo: extrayendo listado de ${urlBusqueda} (página ${pagina})...`);

                control.atribuirOfertas(urlBase, []);
                const respListado = await control.solicitar(urlBusqueda, { headers: HEADERS_SCRAPING }, urlBase, 'text');

                if (!respListado.ok) {
                    if (respListado.corteProveedor || control.corteProveedorDetectado()) {
                        interrupcionPorCorteProveedor = true;
                        break buclePaginas;
                    }
                    if (respListado.limitePeticionesAlcanzado) {
                        interrupcionPorPresupuesto = true;
                        break buclePaginas;
                    }
                    if (respListado.status === 429) {
                        console.warn(`Scraping Computrabajo: HTTP 429 (Rate Limit) en ${urlBusqueda}. Interrumpiendo por límite de tasa.`);
                        interrupcionPorPresupuesto = true;
                        break buclePaginas;
                    }
                    console.warn(`Scraping Computrabajo: HTTP ${respListado.status} en ${urlBusqueda}. Saltando.`);
                    intentarIncorporarSiguienteTermino();
                    continue;
                }

                const controlCrudosPrevios = tarjetasEncontradasRonda;
                const htmlListado = await respListado.text();
                const $listado = cheerio.load(htmlListado);
                const tarjetasTermino = [];

                $listado('article.box_offer').each((_, el) => {
                    const link = $listado(el).find('h2 a.js-o-link');
                    const href = link.attr('href');
                    const titulo = link.text().trim();

                    if (!href || !titulo) return;

                    // Elimino el fragment #lc=... y valido protocolo/host antes de consultar el detalle.
                    const urlAbsoluta = normalizarUrlDetalleComputrabajo(href);
                    if (!urlAbsoluta) return;

                    tarjetasEncontradasRonda++;
                    totalCrudos++;

                    const identidad = obtenerIdentidadCanonica({ url: urlAbsoluta, plataforma: 'computrabajo' });

                    // Fecha en texto plano: "Hace 2 horas", "Hace 6 días", "Hace 2 meses", etc.
                    const fechaTexto = $listado(el).find('p.fs13.fc_aux.mt15').text().trim() || null;

                    // Descarte temprano de tarjetas con fecha relativa claramente fuera de la ventana de 30 días
                    if (fechaTexto) {
                        const fechaAprox = parsearFechaRelativaComputrabajo(fechaTexto);
                        if (fechaAprox && fechaAprox.getTime() < limite30Dias) {
                            antiguasDescartadas++;
                            return; // No consume cupo ni fetchea detalle
                        }
                    }

                    // Empresa: primer párrafo con las clases fs16 fc_base mt5.
                    const empresa = $listado(el).find('p.fs16.fc_base.mt5').first().text().trim() || null;

                    // Ubicación: span.mr10 dentro del segundo párrafo de ese estilo.
                    const ubicacion = $listado(el).find('p.fs16.fc_base.mt5 span.mr10').text().trim() || null;

                    const tarjetaActual = { url: urlAbsoluta, titulo, empresa, ubicacion, fechaTexto, identidad };

                    if (tarjetasVistas.has(identidad)) {
                        duplicadasDescartadas++;
                        const existente = tarjetasVistas.get(identidad);
                        // Consolidamos campos si la tarjeta previa estaba incompleta y la nueva aporta datos
                        if (!existente.empresa && tarjetaActual.empresa) existente.empresa = tarjetaActual.empresa;
                        if (!existente.ubicacion && tarjetaActual.ubicacion) existente.ubicacion = tarjetaActual.ubicacion;
                        if (!existente.fechaTexto && tarjetaActual.fechaTexto) existente.fechaTexto = tarjetaActual.fechaTexto;
                        if (tarjetaActual.titulo && tarjetaActual.titulo.length > (existente.titulo || '').length) {
                            existente.titulo = tarjetaActual.titulo;
                        }
                        return;
                    }

                    tarjetasVistas.set(identidad, tarjetaActual);
                    tarjetasTermino.push(tarjetaActual);
                });

                control.recibidas(urlBase, tarjetasEncontradasRonda - controlCrudosPrevios);

                // Cuota de detalles para este término en esta ronda:
                // En la primera ronda garantizamos primera oportunidad a los demás términos planificados
                // reservando slots para sus listados iniciales y repartiendo el presupuesto disponible equitativamente (B-07, B-08).
                let maxDetallesEstaRonda = MAX_DETALLES_POR_TERMINO;
                if (pagina === 1 && urlsPlanificadas.length > 1) {
                    const listadosInicialesPendientes = urlsPlanificadas.slice(idxUrl).filter(u => !urlsConsultadas.has(u)).length;
                    const presupuestoDisponible = MAX_PETICIONES_COMPUTRABAJO - peticionesActuales() - listadosInicialesPendientes;
                    const terminosPendientes = 1 + listadosInicialesPendientes;
                    maxDetallesEstaRonda = Math.max(1, Math.floor(presupuestoDisponible / terminosPendientes));
                }

                let detallesTerminoRondaEjecutados = 0;
                let iTarjeta = 0;
                while (iTarjeta < tarjetasTermino.length) {
                    if (ofertasElegibles.length >= maxResultados) break;
                    if (peticionesActuales() >= MAX_PETICIONES_COMPUTRABAJO) break buclePaginas;

                    const detallesPrevios = detallesPorTermino.get(urlBase) || 0;
                    if (detallesPrevios >= MAX_DETALLES_POR_TERMINO) break;
                    if (detallesTerminoRondaEjecutados >= maxDetallesEstaRonda) break;

                    const listadosInicialesPendientes = pagina === 1
                        ? urlsPlanificadas.slice(idxUrl).filter(u => !urlsConsultadas.has(u)).length
                        : 0;
                    const remanenteGlobal = MAX_PETICIONES_COMPUTRABAJO - peticionesActuales() - listadosInicialesPendientes;
                    if (remanenteGlobal <= 0) break;

                    const remanenteTerminoTotal = MAX_DETALLES_POR_TERMINO - detallesPrevios;
                    const remanenteTerminoRonda = maxDetallesEstaRonda - detallesTerminoRondaEjecutados;
                    const tamanoLote = Math.min(CONCURRENCIA_DETALLE, remanenteGlobal, remanenteTerminoTotal, remanenteTerminoRonda);
                    if (tamanoLote <= 0) break;

                    const lote = tarjetasTermino.slice(iTarjeta, iTarjeta + tamanoLote);
                    peticionesDetalle += lote.length;
                    detallesTerminoRondaEjecutados += lote.length;
                    detallesPorTermino.set(urlBase, detallesPrevios + lote.length);
                    iTarjeta += lote.length;

                    const itemsDetalle = await Promise.all(lote.map(async (tarjeta) => {
                        try {
                            const respDetalle = await control.solicitar(tarjeta.url, { headers: HEADERS_SCRAPING }, urlBase, 'text');

                            if (!respDetalle.ok) {
                                if (respDetalle.corteProveedor || control.corteProveedorDetectado()) {
                                    interrupcionPorCorteProveedor = true;
                                    return null;
                                }
                                if (respDetalle.destinoInvalido) {
                                    return null;
                                }
                                if (respDetalle.limitePeticionesAlcanzado) {
                                    interrupcionPorPresupuesto = true;
                                    return null;
                                }
                                console.warn(`Scraping Computrabajo: HTTP ${respDetalle.status} en detalle. Usando datos del listado.`);
                                return _construirItemComputrabajo(tarjeta, null, null);
                            }

                            const htmlDetalle = await respDetalle.text();
                            const $det = cheerio.load(htmlDetalle);

                            const descripcion = $det('p.mbB').first().text().trim() || null;

                            let modalidad = null;
                            $det('div.mbB span.tag.base.mb10').each((_, tag) => {
                                const texto = $det(tag).text().trim();
                                if (/presencial|remoto|r.moto|h.brido/i.test(texto)) {
                                    modalidad = texto;
                                    return false;
                                }
                            });

                            return _construirItemComputrabajo(tarjeta, descripcion, modalidad);

                        } catch (errDetalle) {
                            if (errDetalle.controlado) throw errDetalle;
                            console.warn('Scraping Computrabajo: no pude obtener el detalle; uso datos del listado.');
                            return _construirItemComputrabajo(tarjeta, null, null);
                        }
                    }));

                    if (interrupcionPorCorteProveedor || control.corteProveedorDetectado()) {
                        break buclePaginas;
                    }

                    for (const itemCrudo of itemsDetalle) {
                        if (!itemCrudo) continue;
                        const normalizadas = normalizarLote([itemCrudo], 'computrabajo');
                        const normalizada = normalizadas[0];
                        if (!normalizada) continue;

                        const evaluacion = evaluarElegibilidadOferta(normalizada, limite30Dias, control);
                        if (!evaluacion.elegible) {
                            if (evaluacion.motivoDescarte === 'antigua') {
                                antiguasDescartadas++;
                            }
                            continue;
                        }

                        if (!normalizada.fecha_publicacion) {
                            sinFechaConocida++;
                        }

                        control.atribuirOfertas(urlBase, [normalizada]);
                        ofertasElegibles.push(normalizada);
                        if (ofertasElegibles.length >= maxResultados) break;
                    }

                    if (iTarjeta < tarjetasTermino.length &&
                        ofertasElegibles.length < maxResultados &&
                        peticionesActuales() < MAX_PETICIONES_COMPUTRABAJO &&
                        detallesTerminoRondaEjecutados < maxDetallesEstaRonda &&
                        (detallesPorTermino.get(urlBase) || 0) < MAX_DETALLES_POR_TERMINO) {
                        await control.esperar(PAUSA_ENTRE_LOTES_MS);
                    }
                }

                // Si aún hay términos de opciones no planificados y el remanente alcanza para cubrir
                // los términos ya planificados pendientes más una consulta útil adicional,
                // incorporamos el siguiente término dinámicamente (B-08, B-09):
                intentarIncorporarSiguienteTermino();
            }

            huboTarjetasEnUltimaRonda = tarjetasEncontradasRonda > 0;
            if (tarjetasEncontradasRonda === 0) {
                break;
            }
        }

        const consultasEjecutadas = urlsConsultadas.size;
        const consultasOmitidas = Math.max(0, urls.length - consultasEjecutadas);

        const corteProveedor = control.corteProveedorDetectado();
        let motivoFinalizacion = 'agotado';
        if (interrupcionPorCorteProveedor || corteProveedor) {
            motivoFinalizacion = corteProveedor?.tipo || 'http';
        } else if (ofertasElegibles.length >= maxResultados) {
            motivoFinalizacion = 'limite_resultados';
        } else if (peticionesActuales() >= MAX_PETICIONES_COMPUTRABAJO || consultasOmitidas > 0 || interrupcionPorPresupuesto) {
            motivoFinalizacion = 'limite_peticiones';
        } else if (huboTarjetasEnUltimaRonda) {
            motivoFinalizacion = 'limite_paginas';
        }

        const resultado = ofertasElegibles.slice(0, maxResultados);
        const consultasOmitidasPorPresupuesto = motivoFinalizacion === 'limite_peticiones'
            ? (terminos.length === urls.length
                ? terminos.filter((_, idx) => !urlsConsultadas.has(urls[idx]))
                : urls.filter(u => !urlsConsultadas.has(u)))
            : [];

        adjuntarMetricas(resultado, {
            maxResultados,
            ventanaDias: diasVentana,
            consultasEjecutadas,
            consultasOmitidas,
            consultasOmitidasPorPresupuesto,
            peticionesRealizadas: peticionesActuales(),
            totalCrudos,
            totalElegibles: resultado.length,
            duplicadasDescartadas,
            antiguasDescartadas,
            sinFechaConocida,
            motivoFinalizacion,
        });

        console.log(`Scraping Computrabajo: finalizado (${motivoFinalizacion}) con ${resultado.length} ofertas elegibles de ${totalCrudos} crudas (${peticionesActuales()} peticiones).`);
        return control.finalizar(resultado);

    } catch (error) {
        return control.finalizar(null, error);
    }
}

/**
 * Armo el objeto "item crudo" de Computrabajo con los campos que espera
 * el normalizador. Los nombres de campos respetan el contrato de
 * normalizarOfertaComputrabajo: url, title, company, location, descriptionText, postedDate.
 *
 * @param {Object} ofertaListado - Datos básicos extraídos del listado.
 * @param {string|null} descripcion - Texto completo del detalle.
 * @param {string|null} modalidad - "Presencial", "Remoto", "Híbrido", etc.
 * @returns {Object} Item crudo listo para normalizar.
 */
function _construirItemComputrabajo(ofertaListado, descripcion, modalidad) {
    return {
        url: ofertaListado.url,
        title: ofertaListado.titulo,
        company: ofertaListado.empresa || null,
        location: ofertaListado.ubicacion || null,
        descriptionText: descripcion,
        postedDate: null,           // No hay fecha ISO en el HTML, solo texto relativo.
        fechaTexto: ofertaListado.fechaTexto || null,
        modalidadDetalle: modalidad, // Campo nuevo: disponible gracias al scraping directo.
    };
}

/**
 * Ejecuto el scraping de Indeed Argentina.
 *
 * El actor de Indeed recibe keywords directamente como string.
 * En vez de hacer un actor.call() por cada término (que genera N runs
 * separados con costo de compute por cada uno), combinamos todos los
 * términos en UNA sola query OR y ejecutamos 1 único run.
 * Ejemplo: "qa tester OR programador OR frontend developer angular"
 *
 * @param {Object} opciones - Opciones de ejecución.
 * @param {number} [opciones.maxResultados=50] - Máximo total de ofertas a extraer.
 * @param {string[]} [opciones.terminos] - Términos de búsqueda personalizados.
 * @returns {Object[]} Array de ofertas normalizadas listas para la BD.
 */
async function ejecutarScrapingIndeed(opciones = {}) {
    const preparada = prepararEjecucion('indeed', opciones);
    opciones = preparada.opciones;
    const control = preparada.ejecucion;
    if (!process.env.APIFY_TOKEN) return control.sinCredenciales();
    const maxResultados = opciones.maxResultados || 50;
    const terminos = opciones.terminos || TERMINOS_BUSQUEDA_DEFECTO;

    try {
        const queryUnificada = opciones.queryIndeed || terminos.join(' OR ');
        console.log(`Scraping Indeed: ejecutando 1 run con query: "${queryUnificada}"...`);

        // El actor de Indeed recibe keywords y país directamente.
        const { items: itemsCrudos } = await control.ejecutarActor(clienteApify, ACTORES.INDEED, {
            title: queryUnificada,
            country: 'ar',
            limit: maxResultados,
        }, [queryUnificada]);

        console.log(`Scraping Indeed: ${itemsCrudos.length} ofertas crudas obtenidas.`);

        const ofertasNormalizadas = normalizarLote(itemsCrudos, 'indeed');
        console.log(`Scraping Indeed: ${ofertasNormalizadas.length} ofertas normalizadas.`);

        const { ofertasDeduplicadas, duplicadasDescartadas } = deduplicarYConsolidarLote(ofertasNormalizadas);

        const resultado = ofertasDeduplicadas.slice(0, maxResultados);
        adjuntarMetricas(resultado, {
            maxResultados,
            ventanaDias: 30,
            consultasEjecutadas: 1,
            consultasOmitidas: 0,
            totalCrudos: itemsCrudos.length,
            totalElegibles: resultado.length,
            duplicadasDescartadas,
            antiguasDescartadas: 0,
            sinFechaConocida: resultado.filter(oferta => !oferta.fecha_publicacion).length,
            motivoFinalizacion: resultado.length >= maxResultados ? 'limite_resultados' : 'agotado',
        });

        return control.finalizar(resultado);

    } catch (error) {
        return control.finalizar(null, error);
    }
}

/**
 * Ejecuto el scraping de Bumeran Argentina (que también cubre ZonaJobs).
 *
 * A diferencia de los otros scrapers que usan actores dedicados,
 * Bumeran usa el puppeteer-scraper (actor genérico de Apify con Puppeteer).
 * Le paso las URLs de búsqueda y una función JavaScript (pageFunction)
 * que se ejecuta en el contexto de Node.js del actor y accede al DOM
 * mediante context.page.evaluate(). Esto es necesario porque Bumeran
 * es una SPA React que requiere JavaScript para renderizar.
 *
 * Los selectores CSS se basan en atributos semánticos (aria-label,
 * IDs con patrón fijo, tags HTML) para ser resistentes a cambios
 * en las clases CSS de Bumeran (que son hashes de styled-components).
 *
 * NOTA: Se migró desde apify/web-scraper a apify/puppeteer-scraper porque
 * web-scraper tenía bloqueos intermitentes con useApifyProxy: true.
 * La diferencia clave es que puppeteer-scraper ejecuta la pageFunction
 * en Node.js (no en el browser), así que jQuery NO está disponible
 * directamente. Se usa page.evaluate() para correr código en el browser
 * Y se inyecta jQuery con context.injectJQuery() si es necesario.
 *
 * @param {Object} opciones - Opciones de ejecución.
 * @param {string[]} [opciones.terminos] - Términos de búsqueda personalizados.
 * @returns {Object[]} Array de ofertas normalizadas listas para la BD.
 */
async function ejecutarScrapingBumeran(opciones = {}) {
    const preparada = prepararEjecucion('bumeran', opciones);
    opciones = preparada.opciones;
    const control = preparada.ejecucion;
    if (!process.env.APIFY_TOKEN) return control.sinCredenciales();
    try {
        console.log('Scraping Bumeran: construyendo URLs de búsqueda...');
        const urls = construirUrlsBumeran({
            terminos: opciones.terminos,
        });
        console.log(`Scraping Bumeran: ${urls.length} URL(s) de búsqueda generadas.`);

        const startUrls = urls.map(url => ({ url }));

        // La pageFunction se ejecuta en el contexto de Node.js del actor
        // puppeteer-scraper (NO dentro del browser como en web-scraper).
        // Usa context.page.evaluate() para correr código dentro del browser
        // después de que React renderice la página.
        const pageFunction = `
            async function pageFunction(context) {
                const { request, log, page } = context;

                // Inyecto jQuery en la página para usar los mismos selectores
                // que funcionaban con web-scraper.
                await context.injectJQuery();

                // Extraigo los datos DENTRO del browser usando page.evaluate().
                // Todo lo que está adentro de page.evaluate() corre en el contexto
                // del DOM renderizado, igual que la pageFunction de web-scraper.
                const resultados = await page.evaluate(() => {
                    const $ = window.$;
                    const datos = [];

                    // Cada tarjeta de oferta es un <a> con href que apunta a /empleos/{slug}-{id}.html
                    $('a[href*="/empleos/"]').each(function() {
                        var $tarjeta = $(this);
                        var href = $tarjeta.attr('href');

                        // Solo ofertas individuales (patrón: /empleos/{slug}-{digits}.html)
                        if (!href || !/\\/empleos\\/.+-\\d+\\.html$/.test(href)) return;

                        var url = href.startsWith('http') ? href : 'https://www.bumeran.com.ar' + href;
                        var titulo = $tarjeta.find('h2').first().text().trim() || null;
                        var descripcion = $tarjeta.find('p').first().text().trim() || null;

                        // Ubicación: busco el icono con aria-label="Ubicación" y tomo el h3 hermano.
                        var $iconoUbicacion = $tarjeta.find('i[aria-label="Ubicaci\\u00f3n"]');
                        var ubicacion = $iconoUbicacion.parent().find('h3').text().trim() || null;

                        // Modalidad: busco el icono con aria-label="Modalidad" y tomo el h3 hermano.
                        var $iconoModalidad = $tarjeta.find('i[aria-label="Modalidad"]');
                        var modalidad = $iconoModalidad.parent().find('h3').text().trim() || null;

                        // Empresa: en el div header-col-job-posting-*, busco h3 que NO sea la fecha.
                        var $header = $tarjeta.find('[id^="header-col-job-posting"]');
                        var empresa = null;
                        $header.find('h3').each(function() {
                            var text = $(this).text().trim();
                            if (text && !/(hace|Actualizado|Publicado|d\\u00edas|horas|minutos|Nuevo|ayer|hoy)/i.test(text)) {
                                empresa = text;
                                return false;
                            }
                        });

                        datos.push({ url: url, titulo: titulo, empresa: empresa, ubicacion: ubicacion, modalidad: modalidad, descripcion: descripcion });
                    });

                    return datos;
                });

                log.info('Bumeran: ' + resultados.length + ' ofertas extra\\u00eddas de ' + request.url);
                return resultados;
            }
        `;

        console.log('Scraping Bumeran: ejecutando puppeteer-scraper de Apify...');
        const { items } = await control.ejecutarActor(clienteApify, ACTORES.BUMERAN_WEB, {
            startUrls,
            pageFunction,
            // puppeteer-scraper no necesita maxRequestsPerCrawl ni proxyConfiguration
            // como campos obligatorios — el actor los maneja con valores por defecto.
            // Pero pasamos proxyConfiguration para usar Apify Proxy y proteger la IP.
            proxyConfiguration: { useApifyProxy: true },
            // Evito que el scraper siga enlaces de la página (no queremos crawling).
            linkSelector: '',
        }, urls);

        // Logueo el tamaño del dataset crudo antes de aplanar para diagnosticar
        // si el problema está en la extracción (0 items) o en la normalización.
        console.log(`Scraping Bumeran: dataset con ${items.length} entradas crudas del actor.`);

        // La pageFunction retorna arrays de ofertas por cada página.
        // Aplano por si algún item es un array anidado.
        const itemsAplanados = items.flat();

        console.log(`Scraping Bumeran: ${itemsAplanados.length} ofertas crudas obtenidas.`);

        const ofertasNormalizadas = normalizarLote(itemsAplanados, 'bumeran');
        console.log(`Scraping Bumeran: ${ofertasNormalizadas.length} ofertas normalizadas.`);

        const { ofertasDeduplicadas, duplicadasDescartadas } = deduplicarYConsolidarLote(ofertasNormalizadas);

        const maxResultados = opciones.maxResultados || 100;
        const resultado = ofertasDeduplicadas.slice(0, maxResultados);
        adjuntarMetricas(resultado, {
            maxResultados,
            ventanaDias: 30,
            consultasEjecutadas: urls.length,
            consultasOmitidas: 0,
            totalCrudos: itemsAplanados.length,
            totalElegibles: resultado.length,
            duplicadasDescartadas,
            antiguasDescartadas: 0,
            sinFechaConocida: resultado.length,
            motivoFinalizacion: resultado.length >= maxResultados ? 'limite_resultados' : 'agotado',
        });

        return control.finalizar(resultado);

    } catch (error) {
        return control.finalizar(null, error);
    }
}

/**
 * Ejecuto el scraping de Glassdoor Argentina.
 *
 * A diferencia de LinkedIn y Computrabajo (que reciben URLs de búsqueda),
 * este actor recibe keywords, location y country como parámetros directos,
 * al igual que Indeed. Por eso no necesito construir URLs de búsqueda.
 *
 * El actor soporta deduplicación nativa con saveOnlyUniqueItems, lo que
 * reduce el ruido antes de llegar a la normalización.
 *
 * @param {Object} opciones - Opciones de ejecución.
 * @param {number} [opciones.maxResultados=50] - Máximo de ofertas a extraer.
 * @param {string[]} [opciones.terminos] - Términos de búsqueda personalizados.
 * @returns {Object[]} Array de ofertas normalizadas listas para la BD.
 */
async function ejecutarScrapingGlassdoor(opciones = {}) {
    const preparada = prepararEjecucion('glassdoor', opciones);
    opciones = preparada.opciones;
    const control = preparada.ejecucion;
    if (!process.env.APIFY_TOKEN) return control.sinCredenciales();
    const maxResultados = opciones.maxResultados || 50;
    const terminos = opciones.terminos || TERMINOS_BUSQUEDA_DEFECTO;

    try {
        console.log(`Scraping Glassdoor: buscando ${terminos.length} término(s) en Argentina...`);

        // El actor recibe keywords como array de strings, location y country directamente.
        // No necesita URLs — similar al actor de Indeed.
        const { items } = await control.ejecutarActor(clienteApify, ACTORES.GLASSDOOR, {
            keywords: terminos,
            location: 'Buenos Aires',
            country: 'Argentina',
            maxItems: maxResultados,
            saveOnlyUniqueItems: true,
            includeNoSalaryJob: true,
            datePosted: '14',
        }, [JSON.stringify({ keywords: terminos, location: 'Buenos Aires', country: 'Argentina' })]);

        console.log(`Scraping Glassdoor: ${items.length} ofertas crudas obtenidas.`);

        const ofertasNormalizadas = normalizarLote(items, 'glassdoor');
        console.log(`Scraping Glassdoor: ${ofertasNormalizadas.length} ofertas normalizadas.`);

        const { ofertasDeduplicadas, duplicadasDescartadas } = deduplicarYConsolidarLote(ofertasNormalizadas);
        const resultado = ofertasDeduplicadas.slice(0, maxResultados);
        adjuntarMetricas(resultado, {
            maxResultados,
            ventanaDias: 14,
            consultasEjecutadas: 1,
            consultasOmitidas: 0,
            totalCrudos: items.length,
            totalElegibles: resultado.length,
            duplicadasDescartadas,
            antiguasDescartadas: 0,
            sinFechaConocida: resultado.filter(oferta => !oferta.fecha_publicacion).length,
            motivoFinalizacion: resultado.length >= maxResultados ? 'limite_resultados' : 'agotado',
        });

        return control.finalizar(resultado);

    } catch (error) {
        return control.finalizar(null, error);
    }
}

/**
 * Ejecuto el piloto GetOnBrd solo sobre un cliente inyectable y destino validado.
 */
async function ejecutarScrapingGetonbrd(opciones = {}) {
    const ahora = opciones.ahora instanceof Date ? opciones.ahora : new Date();
    const guardia = validarDestinoGetonbrd({
        destino: opciones.destino || DESTINO_PRODUCCION,
        evidencia: opciones.evidencia,
        habilitado: opciones.habilitado,
        ahora,
    });
    const checkpoint = {
        termino_indice: opciones.checkpointInicial?.termino_indice || 0,
        termino: opciones.checkpointInicial?.termino || null,
        pagina_confirmada: opciones.checkpointInicial?.pagina_confirmada || 0,
        pagina_siguiente: opciones.checkpointInicial?.pagina_siguiente || 1,
        item_offset: opciones.checkpointInicial?.item_offset || 0,
    };
    const resultado = {
        run_id: randomUUID(), estado: guardia.permitido ? 'completado' : 'bloqueado',
        motivo_terminacion: guardia.permitido ? 'paginas_agotadas' : guardia.motivo,
        destino: guardia.destino, ofertas: [], checkpoint,
        metricas: { requests: 0, paginas: 0, recibidas: 0, normalizadas: 0, dentro_ventana: 0, fuera_ventana: 0, duplicadas_intra_run: 0, invalidas: 0, latencia_ms: 0 },
    };
    const destino = opciones.destino || DESTINO_PRODUCCION;
    const acotar = (valor, defecto, techo) => Number.isInteger(valor) && valor > 0 ? Math.min(valor, techo) : defecto;
    const limitePaginas = acotar(opciones.limitePaginas ?? opciones.maxPeticiones, DEFAULTS_GETONBRD.paginas, LIMITES_GETONBRD.paginas);
    const limiteItems = acotar(opciones.maxResultados ?? opciones.limiteItems, DEFAULTS_GETONBRD.items, LIMITES_GETONBRD.items);
    const porPagina = acotar(opciones.porPagina, DEFAULTS_GETONBRD.porPagina, LIMITES_GETONBRD.porPagina);
    const timeoutMs = Math.max(1, Math.min(opciones.timeoutMs || LIMITES_GETONBRD.timeoutMs, LIMITES_GETONBRD.timeoutMs));
    const terminos = Array.isArray(opciones.terminos) && opciones.terminos.length ? opciones.terminos : TERMINOS_BUSQUEDA_DEFECTO;
    const cliente = opciones.cliente || fetch;
    const mapaPorIdentidad = new Map();
    const limiteFecha = ahora.getTime() - 30 * 24 * 60 * 60 * 1000;
    const inicio = Date.now();
    let paginasProcesadas = 0;
    const terminar = (estado, motivo) => {
        resultado.estado = estado;
        resultado.motivo_terminacion = motivo;
        resultado.metricas.latencia_ms = Date.now() - inicio;
        const fallida = ['error_http', 'timeout', 'red', 'respuesta_invalida', 'limite_solicitudes'].includes(motivo);
        const estadoComun = estado === 'bloqueado' ? 'deshabilitada' : estado === 'cancelado' ? 'cancelada'
            : fallida ? (resultado.ofertas.length ? 'parcial' : motivo === 'timeout' ? 'timeout' : 'error')
                : estado === 'completado' ? (resultado.ofertas.length ? 'completada' : 'sin_resultados') : estado;
        Object.assign(resultado.metricas, {
            estado: estadoComun, motivoFinalizacion: estado === 'bloqueado' ? guardia.motivo : motivo,
            maxResultados: limiteItems, ventanaDias: 30, peticionesRealizadas: resultado.metricas.requests,
            consultasEjecutadas: consultas.size, totalCrudos: resultado.metricas.recibidas,
            totalElegibles: resultado.ofertas.length, duplicadasDescartadas: resultado.metricas.duplicadas_intra_run,
            antiguasDescartadas: resultado.metricas.fuera_ventana, checkpoint: { ...checkpoint }, run_id: resultado.run_id,
            errores: motivo === 'cancelacion' ? [{ tipo: 'cancelacion' }] : fallida
                ? [{ tipo: motivo === 'error_http' ? 'http' : motivo, ...(resultado.codigoHttp ? { codigoHttp: resultado.codigoHttp } : {}) }] : [],
        });
        // Conservo metadatos del piloto sin romper el array que consume el ingreso común.
        const ofertas = resultado.ofertas;
        for (const [clave, valor] of Object.entries(resultado)) {
            Object.defineProperty(ofertas, clave, { value: valor, enumerable: false });
        }
        return ofertas;
    };
    const consultas = new Set();
    if (!guardia.permitido || destino === DESTINO_SANDBOX && typeof opciones.cliente !== 'function') {
        return terminar('bloqueado', 'politica_destino');
    }

    terminosPendientes: for (let indice = checkpoint.termino_indice; indice < terminos.length; indice++) {
        const termino = terminos[indice];
        if (indice !== checkpoint.termino_indice) {
            Object.assign(checkpoint, { termino_indice: indice, termino, pagina_confirmada: 0, pagina_siguiente: 1, item_offset: 0 });
        }
        checkpoint.termino = termino;
        let pagina = checkpoint.pagina_siguiente;
        let techoTotalPaginas = Infinity;

        while (pagina <= techoTotalPaginas && paginasProcesadas < limitePaginas) {
            if (opciones.signal?.aborted) return terminar('cancelado', 'cancelacion');
            if (resultado.ofertas.length >= limiteItems) return terminar('parcial', 'limite_items');
            const abortador = new AbortController();
            const cancelarExterno = () => abortador.abort();
            opciones.signal?.addEventListener('abort', cancelarExterno, { once: true });
            const temporizador = setTimeout(() => abortador.abort(), timeoutMs);
            let respuesta;
            try {
                resultado.metricas.requests++;
                consultas.add(indice);
                respuesta = await cliente(`${destino}/search/jobs?query=${encodeURIComponent(termino)}&page=${pagina}&per_page=${porPagina}`, { signal: abortador.signal, redirect: 'error' });
            } catch (error) {
                clearTimeout(temporizador);
                opciones.signal?.removeEventListener('abort', cancelarExterno);
                return terminar(opciones.signal?.aborted ? 'cancelado' : 'parcial', opciones.signal?.aborted ? 'cancelacion' : abortador.signal.aborted ? 'timeout' : 'red');
            }
            if (opciones.signal?.aborted) {
                clearTimeout(temporizador);
                opciones.signal.removeEventListener('abort', cancelarExterno);
                return terminar('cancelado', 'cancelacion');
            }
            if (!respuesta?.ok) {
                clearTimeout(temporizador);
                opciones.signal?.removeEventListener('abort', cancelarExterno);
                resultado.codigoHttp = respuesta?.status;
                return terminar('parcial', respuesta?.status === 429 ? 'limite_solicitudes' : 'error_http');
            }
            let cuerpo;
            try {
                cuerpo = await Promise.race([
                    respuesta.json(),
                    new Promise((_, rechazar) => abortador.signal.addEventListener(
                        'abort',
                        () => rechazar(new Error('Solicitud GetOnBrd abortada.')),
                        { once: true }
                    )),
                ]);
            } catch (error) {
                clearTimeout(temporizador);
                opciones.signal?.removeEventListener('abort', cancelarExterno);
                if (abortador.signal.aborted) {
                    return terminar(opciones.signal?.aborted ? 'cancelado' : 'parcial', opciones.signal?.aborted ? 'cancelacion' : 'timeout');
                }
                return terminar('parcial', 'respuesta_invalida');
            }
            clearTimeout(temporizador);
            opciones.signal?.removeEventListener('abort', cancelarExterno);
            if (!Array.isArray(cuerpo?.data)) return terminar('parcial', 'respuesta_invalida');

            const items = cuerpo.data;
            paginasProcesadas++;
            resultado.metricas.paginas++;
            resultado.metricas.recibidas += items.length;
            techoTotalPaginas = Math.max(1, Number(cuerpo.meta?.total_pages) || 1);
            const itemOffset = indice === checkpoint.termino_indice && pagina === checkpoint.pagina_siguiente
                ? checkpoint.item_offset
                : 0;
            for (let itemIndice = itemOffset; itemIndice < items.length; itemIndice++) {
                const item = items[itemIndice];
                checkpoint.item_offset = itemIndice + 1;
                const [oferta] = normalizarLote([item], 'getonbrd');
                if (!oferta || !oferta.fecha_publicacion || Number.isNaN(new Date(oferta.fecha_publicacion).getTime())) {
                    resultado.metricas.invalidas++;
                    continue;
                }
                resultado.metricas.normalizadas++;
                const urlCanonica = normalizarUrlGetonbrd(oferta.url);
                if (!urlCanonica) {
                    resultado.metricas.invalidas++;
                    continue;
                }
                if (new Date(oferta.fecha_publicacion).getTime() < limiteFecha) {
                    resultado.metricas.fuera_ventana++;
                    continue;
                }
                if (detectarIdioma(oferta.titulo, oferta.descripcion) === 'en') {
                    resultado.metricas.idiomaDescartadas = (resultado.metricas.idiomaDescartadas || 0) + 1;
                    continue;
                }
                const identidad = obtenerIdentidadCanonica(oferta);
                if (mapaPorIdentidad.has(identidad)) {
                    resultado.metricas.duplicadas_intra_run++;
                    const existente = mapaPorIdentidad.get(identidad);
                    const consolidada = consolidarOfertaDuplicada(existente, oferta);
                    mapaPorIdentidad.set(identidad, consolidada);
                    const idx = resultado.ofertas.indexOf(existente);
                    if (idx !== -1) {
                        resultado.ofertas[idx] = consolidada;
                    }
                    continue;
                }
                mapaPorIdentidad.set(identidad, oferta);
                oferta.url = urlCanonica;
                resultado.ofertas.push(oferta);
                resultado.metricas.dentro_ventana++;
                if (resultado.ofertas.length >= limiteItems) break;
            }
            checkpoint.termino_indice = indice;
            checkpoint.termino = termino;
            if (checkpoint.item_offset >= items.length) {
                checkpoint.pagina_confirmada = pagina;
                checkpoint.pagina_siguiente = pagina + 1;
                checkpoint.item_offset = 0;
            }
            if (opciones.alConfirmarCheckpoint) await opciones.alConfirmarCheckpoint({ ...checkpoint });
            if (resultado.ofertas.length >= limiteItems) return terminar('parcial', 'limite_items');
            if (paginasProcesadas >= limitePaginas && (pagina < techoTotalPaginas || indice < terminos.length - 1)) {
                return terminar('parcial', 'limite_paginas');
            }
            if (items.length === 0) {
                if (indice < terminos.length - 1) continue terminosPendientes;
                return terminar('completado', 'pagina_vacia');
            }
            pagina++;
        }
        if (pagina <= techoTotalPaginas) return terminar('parcial', 'limite_paginas');
    }
    return terminar('completado', 'paginas_agotadas');
}

function normalizarUrlGetonbrd(url) {
    try {
        const canonica = new URL(url);
        if (canonica.protocol !== 'https:' || canonica.hostname !== 'www.getonbrd.com'
            || canonica.username || canonica.password || canonica.port) {
            return null;
        }
        canonica.hash = '';
        canonica.pathname = canonica.pathname.replace(/\/$/, '');
        return canonica.toString();
    } catch (error) {
        return null;
    }
}

/**
 * Ejecuto el scraping de Jooble usando su API REST oficial (gratuita, requiere API key).
 *
 * Jooble es un agregador mundial de ofertas de empleo. La API acepta un único
 * país por llamada, por lo que itero sobre Argentina y España para cubrir tanto
 * el mercado local como empresas españolas que contratan remoto desde Latam.
 *
 * La API es POST en vez de GET (a diferencia de GetOnBrd):
 * POST https://jooble.org/api/{API_KEY}
 * Body: { "keywords": "término", "location": "Argentina", "page": N }
 *
 * Respuesta: { totalCount: N, jobs: [{ title, location, snippet, salary,
 *              source, type, link, company, updated }] }
 *
 * La paginación no tiene un campo "total_pages" — se calcula dividiendo
 * `totalCount` / 20 (20 resultados por página, límite de la API gratuita).
 * Limitamos a 2 páginas por combinación término+país para no inflar las llamadas.
 *
 * @param {Object} opciones - Opciones de ejecución.
 * @param {number} [opciones.maxResultados=50] - Máximo total de ofertas a extraer.
 * @param {string[]} [opciones.terminos] - Términos de búsqueda personalizados.
 * @returns {Object[]} Array de ofertas normalizadas listas para la BD.
 */
async function ejecutarScrapingJooble(opciones = {}) {
    const preparada = prepararEjecucion('jooble', opciones);
    opciones = preparada.opciones;
    const control = preparada.ejecucion;
    if (!JOOBLE_API_KEY) return control.sinCredenciales();
    const maxResultados = opciones.maxResultados || 50;
    const terminosBase = opciones.terminos || TERMINOS_BUSQUEDA_DEFECTO;
    const terminos = opciones.consultasJooble || terminosBase;
    const UBICACIONES_JOOBLE = ['Remote'];
    const MAX_PAGINAS_POR_TERMINO = opciones.maxPaginasPorTermino || 2;
    // Tope global independiente para proteger el cupo gratuito de Jooble
    const TOPE_GLOBAL_PETICIONES = 15;
    const MAX_PETICIONES = opciones.maxPeticiones || TOPE_GLOBAL_PETICIONES;
    const diasVentana = 30;
    const limite30Dias = Date.now() - diasVentana * 24 * 60 * 60 * 1000;

    try {
        console.log(`Scraping Jooble: buscando ${terminos.length} término(s) con round-robin (tope: ${MAX_PETICIONES} peticiones)...`);
        const mapaPorIdentidad = new Map();
        const ofertasElegibles = [];
        let totalCrudos = 0;
        let duplicadasDescartadas = 0;
        let antiguasDescartadas = 0;
        let sinFechaConocida = 0;
        let peticionesEjecutadas = 0;
        const terminosConsultados = new Set();
        let huboLimitePaginas = false;

        const estadosTerminos = terminos.map(termino => ({
            termino,
            totalPaginas: Infinity,
            agotado: false,
        }));

        control.conservar(() => ({ ofertas: ofertasElegibles.slice(0, maxResultados), metricas: {
            totalCrudos, duplicadasDescartadas, antiguasDescartadas, sinFechaConocida,
        } }));
        const urlApi = `${JOOBLE_API_URL}${JOOBLE_API_KEY}`;

        bucleRondas: for (let numeroPagina = 1; numeroPagina <= MAX_PAGINAS_POR_TERMINO; numeroPagina++) {
            let huboPeticionEnRonda = false;

            for (const estado of estadosTerminos) {
                if (ofertasElegibles.length >= maxResultados) break bucleRondas;
                if (peticionesEjecutadas >= MAX_PETICIONES) break bucleRondas;
                if (estado.agotado || numeroPagina > estado.totalPaginas) continue;

                for (const pais of UBICACIONES_JOOBLE) {
                    if (ofertasElegibles.length >= maxResultados) break bucleRondas;
                    if (peticionesEjecutadas >= MAX_PETICIONES) break bucleRondas;

                    huboPeticionEnRonda = true;
                    peticionesEjecutadas++;
                    terminosConsultados.add(estado.termino);
                    console.log(`Scraping Jooble: [Ronda ${numeroPagina}] buscando "${estado.termino}" en ${pais}...`);

                    const respuestaPagina = await control.solicitar(urlApi, {
                        method: 'POST',
                        redirect: 'error',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            keywords: estado.termino,
                            location: pais,
                            page: numeroPagina,
                        }),
                    }, estado.termino, 'json', 'jobs');

                    if (!respuestaPagina.ok) {
                        console.warn(`Scraping Jooble: error HTTP ${respuestaPagina.status} en página ${numeroPagina} para "${estado.termino}" en ${pais}. Saltando.`);
                        estado.agotado = true;
                        continue;
                    }

                    const jsonPagina = await respuestaPagina.json();
                    const totalCount = jsonPagina.totalCount || 0;
                    const totalPaginasPosibles = Math.ceil(totalCount / 20) || 1;
                    estado.totalPaginas = Math.min(totalPaginasPosibles, MAX_PAGINAS_POR_TERMINO);

                    if (totalPaginasPosibles > MAX_PAGINAS_POR_TERMINO) {
                        huboLimitePaginas = true;
                    }

                    const jobs = Array.isArray(jsonPagina.jobs) ? jsonPagina.jobs : [];
                    totalCrudos += jobs.length;
                    console.log(`Scraping Jooble: página ${numeroPagina}/${estado.totalPaginas} → ${jobs.length} ítem(s) para "${estado.termino}" (${pais}).`);

                    if (jobs.length === 0 || numeroPagina >= estado.totalPaginas) {
                        estado.agotado = true;
                    }

                    // Normalizo y evalúo elegibilidad de inmediato por página
                    const normalizadas = normalizarLote(jobs, 'jooble');
                    control.atribuirOfertas(estado.termino, []);

                    for (const oferta of normalizadas) {
                        const identidad = obtenerIdentidadCanonica(oferta);
                        if (!identidad) continue;

                        if (mapaPorIdentidad.has(identidad)) {
                            duplicadasDescartadas++;
                            const existente = mapaPorIdentidad.get(identidad);
                            const consolidada = consolidarOfertaDuplicada(existente, oferta);
                            mapaPorIdentidad.set(identidad, consolidada);
                            const idx = ofertasElegibles.indexOf(existente);
                            if (idx !== -1) {
                                ofertasElegibles[idx] = consolidada;
                            }
                            continue;
                        }

                        // Verificación de elegibilidad estricta (idioma y ventana temporal)
                        const evaluacion = evaluarElegibilidadOferta(oferta, limite30Dias, control);
                        if (!evaluacion.elegible) {
                            if (evaluacion.motivoDescarte === 'antigua') {
                                antiguasDescartadas++;
                            }
                            continue;
                        }

                        if (!oferta.fecha_publicacion) {
                            sinFechaConocida++;
                        }

                        mapaPorIdentidad.set(identidad, oferta);
                        control.atribuirOfertas(estado.termino, [oferta]);
                        ofertasElegibles.push(oferta);
                        if (ofertasElegibles.length >= maxResultados) break;
                    }
                }
            }

            if (!huboPeticionEnRonda) break;
        }

        const consultasEjecutadas = terminosConsultados.size;
        const consultasOmitidas = Math.max(0, terminos.length - consultasEjecutadas);

        let motivoFinalizacion = 'agotado';
        if (ofertasElegibles.length >= maxResultados) {
            motivoFinalizacion = 'limite_resultados';
        } else if (peticionesEjecutadas >= MAX_PETICIONES) {
            motivoFinalizacion = 'limite_peticiones';
        } else if (huboLimitePaginas) {
            motivoFinalizacion = 'limite_paginas';
        }

        const consultasOmitidasPorPresupuesto = motivoFinalizacion === 'limite_peticiones'
            ? terminos.filter(t => !terminosConsultados.has(t))
            : [];

        // HARD CAP: nunca retorno más de maxResultados
        const resultado = ofertasElegibles.slice(0, maxResultados);
        adjuntarMetricas(resultado, {
            maxResultados,
            ventanaDias: diasVentana,
            consultasEjecutadas,
            consultasOmitidas,
            consultasOmitidasPorPresupuesto,
            peticionesRealizadas: peticionesEjecutadas,
            totalCrudos,
            totalElegibles: resultado.length,
            duplicadasDescartadas,
            antiguasDescartadas,
            sinFechaConocida,
            motivoFinalizacion,
        });

        console.log(`Scraping Jooble: finalizado (${motivoFinalizacion}) con ${resultado.length} ofertas elegibles de ${totalCrudos} crudas.`);
        return control.finalizar(resultado);

    } catch (error) {
        return control.finalizar(null, error);
    }
}

/**
 * Ejecuto el scraping de Google Jobs usando el actor de Apify.
 *
 * Google Jobs es el agregador de empleo de Google: cuando buscás "empleos" en
 * Google, te muestra ofertas de LinkedIn, Indeed, Glassdoor, Computrabajo,
 * ZonaJobs, Bumeran y muchos otros portales. Esto nos permite capturar ofertas
 * de portales que no tenemos integrados individualmente.
 *
 * El actor recibe query + country + filtros directamente.
 *
 * IMPORTANTE: En vez de hacer UNA llamada por cada término (que generaba un
 * run separado de Apify por término y multiplicaba el costo de compute),
 * combinamos todos los términos en UNA sola query con OR.
 * Ejemplo: "qa tester OR programador OR frontend developer angular"
 * Google Jobs interpreta el OR y devuelve resultados de todos los términos
 * en una sola ejecución del actor. Esto redujo el costo de ~$1.80/ciclo a ~$0.30.
 *
 * IMPORTANTE: Google Jobs agrega ofertas de portales que YA scrapeamos
 * (LinkedIn, Indeed, etc.). La deduplicación por URL en la BD se encarga
 * de evitar duplicados exactos, pero además el normalizador registra el
 * `jobPublisher` (portal original) en los datos para trazabilidad.
 *
 * @param {Object} opciones - Opciones de ejecución.
 * @param {number} [opciones.maxResultados=50] - Máximo de ofertas a extraer.
 * @param {string[]} [opciones.terminos] - Términos de búsqueda personalizados.
 * @returns {Object[]} Array de ofertas normalizadas listas para la BD.
 */
async function ejecutarScrapingGoogleJobs() {
    // DESACTIVADO — Google Jobs consumió USD 1.50 sin devolver
    // resultados útiles. El actor igview-owner/google-jobs-scraper (CkLDY9GAQf6QlP6GP)
    // tiene costo de $5/1000 resultados y desempeño inconsistente para Argentina.
    // Mientras no tenga una estrategia 100% segura, esta función NO debe llamar a Apify.
    console.log('[Google Jobs] Plataforma desactivada. Retornando 0 ofertas sin llamar a Apify.');
    return [];
}

/**
 * Ejecuto el scraping de Remotive usando su API pública (gratuita, sin auth).
 *
 * Remotive es un portal de empleo exclusivamente remoto. Su API REST devuelve
 * los resultados directamente en JSON:
 * GET https://remotive.com/api/remote-jobs?search={termino}&limit={max}
 *
 * La respuesta tiene la forma: { job-count: N, jobs: [...] }
 *
 * Como Remotive es 100% remoto, la modalidad siempre será 'remoto'.
 * El campo candidate_required_location indica la ubicación requerida del candidato
 * (ej: 'Worldwide', 'Latin America', 'LATAM').
 *
 * @param {Object} opciones - Opciones de ejecución.
 * @param {number} [opciones.maxResultados=50] - Máximo de ofertas a extraer.
 * @param {string[]} [opciones.terminos] - Términos de búsqueda personalizados.
 * @returns {Object[]} Array de ofertas normalizadas listas para la BD.
 */
async function ejecutarScrapingRemotive(opciones = {}) {
    const preparada = prepararEjecucion('remotive', opciones);
    opciones = preparada.opciones;
    const control = preparada.ejecucion;
    const maxResultados = opciones.maxResultados || 50;
    const categorias = opciones.categoriasRemotive?.length ? opciones.categoriasRemotive : ['software-dev'];
    const diasVentana = 30;
    const limite30Dias = Date.now() - diasVentana * 24 * 60 * 60 * 1000;

    try {
        const mapaPorIdentidad = new Map();
        const ofertasElegibles = [];
        let totalCrudos = 0;
        let duplicadasDescartadas = 0;
        let antiguasDescartadas = 0;
        let sinFechaConocida = 0;
        let consultasEjecutadas = 0;
        control.conservar(() => ({ ofertas: ofertasElegibles.slice(0, maxResultados), metricas: {
            totalCrudos, duplicadasDescartadas, antiguasDescartadas, sinFechaConocida,
        } }));

        for (const categoria of categorias) {
            if (ofertasElegibles.length >= maxResultados) break;
            consultasEjecutadas++;
            console.log(`Scraping Remotive: buscando ofertas en categoría "${categoria}"...`);

            const url = `${REMOTIVE_API_BASE}/remote-jobs?category=${categoria}&limit=${maxResultados}`;
            const respuesta = await control.solicitar(url, {}, categoria, 'json', 'jobs');

            if (!respuesta.ok) {
                console.warn(`Scraping Remotive: error HTTP ${respuesta.status} para categoría ${categoria}. Saltando.`);
                continue;
            }

            const json = await respuesta.json();
            const jobs = json.jobs || [];
            totalCrudos += jobs.length;

            const normalizadas = normalizarLote(jobs, 'remotive');
            control.atribuirOfertas(categoria, []);
            for (const oferta of normalizadas) {
                const identidad = obtenerIdentidadCanonica(oferta);
                if (!identidad) continue;

                if (mapaPorIdentidad.has(identidad)) {
                    duplicadasDescartadas++;
                    const existente = mapaPorIdentidad.get(identidad);
                    const consolidada = consolidarOfertaDuplicada(existente, oferta);
                    mapaPorIdentidad.set(identidad, consolidada);
                    const idx = ofertasElegibles.indexOf(existente);
                    if (idx !== -1) {
                        ofertasElegibles[idx] = consolidada;
                    }
                    continue;
                }

                const evaluacion = evaluarElegibilidadOferta(oferta, limite30Dias, control);
                if (!evaluacion.elegible) {
                    if (evaluacion.motivoDescarte === 'antigua') {
                        antiguasDescartadas++;
                    }
                    continue;
                }

                if (!oferta.fecha_publicacion) {
                    sinFechaConocida++;
                }

                mapaPorIdentidad.set(identidad, oferta);
                control.atribuirOfertas(categoria, [oferta]);
                ofertasElegibles.push(oferta);
                if (ofertasElegibles.length >= maxResultados) break;
            }
        }
        console.log(`Scraping Remotive: ${totalCrudos} ítem(s) en total, ${ofertasElegibles.length} elegibles.`);

        const resultado = ofertasElegibles.slice(0, maxResultados);
        const consultasOmitidas = Math.max(0, categorias.length - consultasEjecutadas);
        const motivoFinalizacion = resultado.length >= maxResultados ? 'limite_resultados' : 'agotado';

        adjuntarMetricas(resultado, {
            maxResultados,
            ventanaDias: diasVentana,
            consultasEjecutadas,
            consultasOmitidas,
            totalCrudos,
            totalElegibles: resultado.length,
            duplicadasDescartadas,
            antiguasDescartadas,
            sinFechaConocida,
            motivoFinalizacion,
        });

        return control.finalizar(resultado);

    } catch (error) {
        return control.finalizar(null, error);
    }
}

/**
 * Ejecuto el scraping de RemoteOK usando su API pública (gratuita, sin auth).
 *
 * RemoteOK es un portal de empleo exclusivamente remoto. Su API REST devuelve
 * un array donde el primer elemento ES SIEMPRE un aviso legal (no una oferta)
 * y el resto son los trabajos:
 * GET https://remoteok.com/api?tags={tag}
 *
 * Los términos de búsqueda se pasan como "tags": los espacios se convierten
 * en guiones (ej: 'full stack node' → 'full-stack-node').
 * Los caracteres especiales no alfanuméricos se eliminan.
 *
 * El campo posición es 'position' (no 'title' como en el resto de las APIs).
 * El salario viene estructurado en salary_min y salary_max (en USD).
 *
 * @param {Object} opciones - Opciones de ejecución.
 * @param {number} [opciones.maxResultados=50] - Máximo de ofertas a extraer.
 * @param {string[]} [opciones.terminos] - Términos de búsqueda personalizados.
 * @returns {Object[]} Array de ofertas normalizadas listas para la BD.
 */
async function ejecutarScrapingRemoteOK(opciones = {}) {
    const preparada = prepararEjecucion('remoteok', opciones);
    opciones = preparada.opciones;
    const control = preparada.ejecucion;
    const maxResultados = opciones.maxResultados || 50;
    const terminos = opciones.tagsRemoteOK?.length ? opciones.tagsRemoteOK : [
        'frontend',
        'react',
        'angular',
        'node',
        'fullstack',
        'javascript',
        'qa',
    ];
    const diasVentana = 30;
    const limite30Dias = Date.now() - diasVentana * 24 * 60 * 60 * 1000;
    const cupoObjetivoPorTag = Math.max(1, Math.ceil(maxResultados / terminos.length));

    try {
        console.log(`Scraping RemoteOK: buscando ${terminos.length} término(s) con reparto equitativo de cupo...`);
        const mapaPorIdentidad = new Map();
        const ofertasElegibles = [];
        const ofertasSobrantes = [];
        let totalCrudos = 0;
        let duplicadasDescartadas = 0;
        let antiguasDescartadas = 0;
        let sinFechaConocida = 0;
        const tagsConsultados = new Set();
        control.conservar(() => ({ ofertas: [...ofertasElegibles, ...ofertasSobrantes].slice(0, maxResultados), metricas: {
            totalCrudos, duplicadasDescartadas, antiguasDescartadas, sinFechaConocida,
        } }));

        for (const termino of terminos) {
            if (ofertasElegibles.length >= maxResultados) break;

            tagsConsultados.add(termino);
            console.log(`Scraping RemoteOK: buscando tag "${termino}"...`);

            // RemoteOK filtra por etiquetas (tags). Convierto el término al formato
            // que espera la API: minúsculas, espacios a guiones, sin caracteres especiales.
            const tag = termino
                .toLowerCase()
                .replace(/[^a-z0-9\s]/g, '')
                .trim()
                .replace(/\s+/g, '-');

            const url = `${REMOTEOK_API_BASE}?tags=${encodeURIComponent(tag)}`;
            const respuesta = await control.solicitar(url, {
                headers: {
                    // RemoteOK requiere un User-Agent válido para no bloquear la request.
                    'User-Agent': 'Mozilla/5.0 BuscaEmpleos/1.0',
                },
            }, tag);

            if (!respuesta.ok) {
                console.warn(`Scraping RemoteOK: error HTTP ${respuesta.status} para "${termino}". Saltando.`);
                continue;
            }

            const json = await respuesta.json();

            // El primer elemento del array es SIEMPRE el aviso legal de RemoteOK.
            // Lo saltamos con slice(1) para no intentar normalizarlo como oferta.
            const trabajos = Array.isArray(json) ? json.slice(1) : [];
            totalCrudos += trabajos.length;
            console.log(`Scraping RemoteOK: ${trabajos.length} ítem(s) para "${termino}".`);

            const normalizadas = normalizarLote(trabajos, 'remoteok');
            control.atribuirOfertas(tag, []);
            let elegiblesTag = 0;

            for (const oferta of normalizadas) {
                const identidad = obtenerIdentidadCanonica(oferta);
                if (!identidad) continue;

                if (mapaPorIdentidad.has(identidad)) {
                    duplicadasDescartadas++;
                    const existente = mapaPorIdentidad.get(identidad);
                    const consolidada = consolidarOfertaDuplicada(existente, oferta);
                    mapaPorIdentidad.set(identidad, consolidada);
                    const idxEleg = ofertasElegibles.indexOf(existente);
                    if (idxEleg !== -1) {
                        ofertasElegibles[idxEleg] = consolidada;
                    } else {
                        const idxSobr = ofertasSobrantes.indexOf(existente);
                        if (idxSobr !== -1) {
                            ofertasSobrantes[idxSobr] = consolidada;
                        }
                    }
                    continue;
                }

                // Elegibilidad estricta: idioma admisible (no inglés) y ventana de publicación
                const evaluacion = evaluarElegibilidadOferta(oferta, limite30Dias, control);
                if (!evaluacion.elegible) {
                    if (evaluacion.motivoDescarte === 'antigua') {
                        antiguasDescartadas++;
                    }
                    continue;
                }

                if (!oferta.fecha_publicacion) {
                    sinFechaConocida++;
                }

                mapaPorIdentidad.set(identidad, oferta);
                control.atribuirOfertas(tag, [oferta]);

                if (elegiblesTag < cupoObjetivoPorTag && ofertasElegibles.length < maxResultados) {
                    ofertasElegibles.push(oferta);
                    elegiblesTag++;
                } else {
                    ofertasSobrantes.push(oferta);
                }
            }
        }

        while (ofertasElegibles.length < maxResultados && ofertasSobrantes.length > 0) {
            ofertasElegibles.push(ofertasSobrantes.shift());
        }

        const consultasEjecutadas = tagsConsultados.size;
        const consultasOmitidas = Math.max(0, terminos.length - consultasEjecutadas);
        const motivoFinalizacion = ofertasElegibles.length >= maxResultados ? 'limite_resultados' : 'agotado';
        const consultasOmitidasPorPresupuesto = motivoFinalizacion === 'limite_peticiones'
            ? terminos.filter(t => !tagsConsultados.has(t))
            : [];

        const resultado = ofertasElegibles.slice(0, maxResultados);
        adjuntarMetricas(resultado, {
            maxResultados,
            ventanaDias: diasVentana,
            consultasEjecutadas,
            consultasOmitidas,
            consultasOmitidasPorPresupuesto,
            totalCrudos,
            totalElegibles: resultado.length,
            duplicadasDescartadas,
            antiguasDescartadas,
            sinFechaConocida,
            motivoFinalizacion,
        });

        console.log(`Scraping RemoteOK: finalizado (${motivoFinalizacion}) con ${resultado.length} ofertas elegibles de ${totalCrudos} crudas.`);
        return control.finalizar(resultado);

    } catch (error) {
        return control.finalizar(null, error);
    }
}

/**
 * Ejecuto el scraping de InfoJobs España usando su API REST oficial.
 *
 * InfoJobs es el portal de empleo más grande de España. A diferencia de los
 * otros scrapers que usan Apify, este consume la API oficial directamente
 * con autenticación HTTP Basic (no hay actor involucrado).
 *
 * Regla crítica: solo se aceptan ofertas de remoto puro. El filtro se aplica
 * en DOS capas:
 *   - Capa 1 (en origen): parámetro `teleworking=solo-teletrabajo` en la query.
 *   - Capa 2 (en normalización): el normalizador descarta cualquier oferta cuyo
 *     campo `teleworking` no sea exactamente `'solo-teletrabajo'`.
 *
 * Autenticación:
 *   El header Authorization se construye como:
 *   `Basic ${base64(INFOJOBS_CLIENT_ID:INFOJOBS_CLIENT_SECRET)}`
 *
 * Comportamiento ante credenciales faltantes:
 *   - Ambas ausentes → retorna [] con advertencia en log.
 *   - Solo una presente → lanza error de configuración incompleta.
 *
 * @param {Object} opciones - Opciones de ejecución.
 * @param {number} [opciones.maxResultados=50] - Máximo de ofertas a extraer (cap: 50).
 * @param {string[]} [opciones.terminos] - Términos de búsqueda personalizados.
 * @returns {Promise<Object[]>} Array de ofertas normalizadas listas para la BD.
 */
async function ejecutarScrapingInfojobs(opciones = {}) {
    // Limito a 50 como máximo porque la API gratuita tiene rate limits estrictos.
    const maxResultados = Math.min(opciones.maxResultados || 50, 50);
    const terminos = opciones.terminos || TERMINOS_BUSQUEDA_DEFECTO;

    const clientId = process.env.INFOJOBS_CLIENT_ID;
    const clientSecret = process.env.INFOJOBS_CLIENT_SECRET;

    // Valido credenciales antes de hacer cualquier request.
    const tieneCid = Boolean(clientId);
    const tieneSecret = Boolean(clientSecret);

    if (!tieneCid && !tieneSecret) {
        // Ambas ausentes: InfoJobs deshabilitado silenciosamente (feature opcional).
        // Retorno un objeto especial para que el controlador pueda distinguir este caso
        // del caso de "scraping ejecutado pero sin resultados", y así el frontend
        // pueda mostrar una advertencia útil en lugar de un éxito engañoso de 0 extraídas.
        console.warn('Scraping InfoJobs: deshabilitado por falta de credenciales (INFOJOBS_CLIENT_ID e INFOJOBS_CLIENT_SECRET no definidas).');
        return {
            deshabilitado: true,
            codigo_resultado: 'infojobs_deshabilitado_sin_credenciales',
            advertencia: 'InfoJobs está deshabilitado. Configurá INFOJOBS_CLIENT_ID y INFOJOBS_CLIENT_SECRET en el backend para activarlo.',
            ofertas: [],
        };
    }

    if (tieneCid !== tieneSecret) {
        // Solo una presente: error de configuración explícito.
        throw new Error('Configuración incompleta de InfoJobs: se requieren CLIENT_ID y CLIENT_SECRET');
    }

    // Construyo el header de autenticación HTTP Basic.
    // Buffer.from().toString('base64') codifica en Base64 el par id:secret.
    const tokenBasico = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const headersAuth = {
        'Authorization': `Basic ${tokenBasico}`,
        'Content-Type': 'application/json',
    };

    const INFOJOBS_API_BASE = 'https://api.infojobs.net/api/9/offer';

    try {
        console.log(`Scraping InfoJobs: buscando ${terminos.length} término(s) con remoto puro...`);
        let itemsCrudos = [];

        for (const termino of terminos) {
            if (itemsCrudos.length >= maxResultados) break;

            console.log(`Scraping InfoJobs: buscando "${termino}"...`);

            // Construyo la URL con los parámetros de búsqueda.
            // teleworking=solo-teletrabajo es el filtro de remoto puro (Capa 1).
            const params = new URLSearchParams({
                q: termino,
                teleworking: 'solo-teletrabajo',
                maxResults: String(Math.min(maxResultados - itemsCrudos.length, 50)),
            });

            const url = `${INFOJOBS_API_BASE}?${params.toString()}`;
            const respuesta = await fetch(url, { headers: headersAuth });

            if (!respuesta.ok) {
                if (respuesta.status === 401) {
                    throw new Error('Credenciales de InfoJobs inválidas (401)');
                }
                if (respuesta.status === 429) {
                    throw new Error('Rate limit de InfoJobs excedido (429) — reintentar más tarde');
                }
                console.warn(`Scraping InfoJobs: error HTTP ${respuesta.status} para "${termino}". Saltando.`);
                continue;
            }

            const json = await respuesta.json();
            // La API de InfoJobs mostró variantes entre documentación y ejemplos públicos.
            // Priorizo `offers` (contrato oficial) pero tolero `items` por compatibilidad.
            const ofertas = Array.isArray(json.offers)
                ? json.offers
                : Array.isArray(json.items)
                    ? json.items
                    : [];
            itemsCrudos = itemsCrudos.concat(ofertas);
            console.log(`Scraping InfoJobs: ${ofertas.length} ítem(s) para "${termino}".`);
        }

        console.log(`Scraping InfoJobs: ${itemsCrudos.length} ofertas crudas en total.`);

        const diasVentana = 30;
        const ofertasNormalizadas = normalizarLote(itemsCrudos, 'infojobs');
        const { ofertasDeduplicadas: ofertasSinDuplicados, duplicadasDescartadas } = deduplicarYConsolidarLote(ofertasNormalizadas);

        const ofertasFiltradas = filtrarPorVentanaPublicacion(ofertasSinDuplicados, diasVentana);
        console.log(`Scraping InfoJobs: ${ofertasNormalizadas.length} normalizadas → ${ofertasFiltradas.length} dentro de ${diasVentana} días.`);

        const resultado = ofertasFiltradas.slice(0, maxResultados);
        const motivoFinalizacion = resultado.length >= maxResultados ? 'limite_resultados' : 'agotado';

        adjuntarMetricas(resultado, {
            maxResultados,
            ventanaDias: diasVentana,
            consultasEjecutadas: terminos.length,
            consultasOmitidas: 0,
            totalCrudos: itemsCrudos.length,
            totalElegibles: resultado.length,
            duplicadasDescartadas,
            antiguasDescartadas: ofertasFiltradas.antiguasDescartadas || 0,
            sinFechaConocida: ofertasFiltradas.sinFechaConocida || 0,
            motivoFinalizacion,
        });

        return resultado;

    } catch (error) {
        throw new Error(
            `Error al ejecutar scraping de InfoJobs: ${error.message}`,
            { cause: error }
        );
    }
}

// URL base de la API REST de Adzuna.
const ADZUNA_API_BASE = 'https://api.adzuna.com/v1/api/jobs';

/**
 * Ejecuto el scraping de Adzuna usando su API REST oficial.
 *
 * Adzuna requiere dos credenciales: app_id y app_key.
 * Si AMBAS están ausentes, retorno un objeto con { deshabilitado: true }
 * para que el controlador y la automatización puedan manejarlo con gracia
 * sin lanzar un error que interrumpa el ciclo.
 * Si solo UNA está presente, informo sin_credenciales sin emitir requests.
 *
 * La búsqueda cubre solo España (es). Adzuna NO soporta Argentina (ar) —
 * ese country code devuelve 404.
 *
 * Se filtra por teletrabajo/a distancia en dos capas:
 *   - Capa 1 (en origen): término de búsqueda + prefijos "remote" y "teletrabajo"
 *     para que la API priorice ofertas remotas.
 *   - Capa 2 (en normalización): el normalizador descarta ofertas cuya
 *     descripción o título no contengan indicadores de trabajo a distancia.
 *
 * Se hace una pausa de 2.5 segundos entre requests para no superar
 * el límite de 25 req/min de Adzuna.
 *
 * Atribución requerida por los términos de uso de Adzuna:
 * el frontend debe mostrar "Jobs by Adzuna" junto a los resultados.
 *
 * @param {Object} opciones - Opciones de ejecución.
 * @param {string[]} [opciones.terminos] - Términos de búsqueda personalizados.
 * @returns {Object[]|Object} Array de ofertas normalizadas, o { deshabilitado: true, ... }
 */
async function ejecutarScrapingAdzuna(opciones = {}) {
    const preparada = prepararEjecucion('adzuna', opciones);
    opciones = preparada.opciones;
    const control = preparada.ejecucion;
    const appId = process.env.ADZUNA_APP_ID;
    const appKey = process.env.ADZUNA_APP_KEY;

    // Soft-disable: si ambas credenciales faltan, avisamos sin romper el ciclo.
    if (!appId && !appKey) {
        const ofertas = control.sinCredenciales();
        return {
            deshabilitado: true,
            codigo_resultado: 'adzuna_deshabilitado_sin_credenciales',
            advertencia: 'Adzuna está deshabilitado: faltan ADZUNA_APP_ID y ADZUNA_APP_KEY en el .env.',
            ofertas,
            metricas: ofertas.metricas,
        };
    }

    // También informo credenciales ausentes si la configuración está incompleta.
    if (!appId || !appKey) return control.sinCredenciales();

    // Limito a 50 como máximo porque la API gratuita tiene rate limits estrictos.
    // El cap lo garantizo acá en el servicio — no dependo del controlador.
    const maxResultados = Math.min(opciones.maxResultados || 50, 50);
    const terminos = opciones.consultasAdzuna || opciones.terminos || [];
    // Solo España — Adzuna NO soporta Argentina (ar) → devuelve 404.
    // España tiene buen volumen de ofertas en español para trabajo remoto.
    const paises = ['es'];
    let itemsCrudos = [];
    let totalRecibidos = 0;
    const obtenerParcial = () => {
        const filtradas = filtrarPorVentanaPublicacion(normalizarLote(itemsCrudos, 'adzuna'), 30);
        const { ofertasDeduplicadas, duplicadasDescartadas } = deduplicarYConsolidarLote(filtradas);
        return { ofertas: ofertasDeduplicadas.slice(0, maxResultados), metricas: {
            totalCrudos: totalRecibidos, duplicadasDescartadas,
            antiguasDescartadas: filtradas.antiguasDescartadas, sinFechaConocida: filtradas.sinFechaConocida,
        } };
    };
    control.conservar(obtenerParcial);
    let cantidadElegibles = 0;

    try {
        for (const pais of paises) {
            if (cantidadElegibles >= maxResultados) break;

            for (const termino of terminos) {
                if (cantidadElegibles >= maxResultados) break;

                // La API de Adzuna permite pedir hasta 50 resultados por página.
                // Calculo cuántos necesito aún para no pedir de más.
                const resultadosPorPagina = Math.min(maxResultados - cantidadElegibles, 50);

                // Capa 1: agrego indicadores de trabajo remoto al término de búsqueda
                // para que la API priorice ofertas a distancia / teletrabajo.
                // Adzuna no tiene un parámetro de filtro por modalidad, así que
                // refuerzo la query con palabras clave de remoto.
                const terminoRemoto = `remote ${termino}`;
                const params = new URLSearchParams({
                    app_id: appId,
                    app_key: appKey,
                    results_per_page: String(resultadosPorPagina),
                    what: terminoRemoto,
                    'content-type': 'application/json',
                });

                const url = `${ADZUNA_API_BASE}/${pais}/search/1?${params.toString()}`;

                let respuesta;
                try {
                    respuesta = await control.solicitar(url, {
                        headers: { 'Accept': 'application/json' },
                    }, terminoRemoto, 'json', 'results');
                } catch (errorRed) {
                    if (errorRed.controlado) throw errorRed;
                    console.warn('Scraping Adzuna: no pude comunicarme con el proveedor.');
                    continue;
                }

                if (!respuesta.ok) {
                    // Conservo el error en telemetría y no gasto más peticiones con acceso rechazado.
                    if ([401, 403, 429].includes(respuesta.status)) break;
                    // Errores 5xx u otros: logueo y continúo con el siguiente par.
                    console.warn(`Scraping Adzuna: error HTTP ${respuesta.status} para "${termino}" en ${pais}. Saltando.`);
                    continue;
                }

                const json = await respuesta.json();
                // La API de Adzuna devuelve los resultados en el campo `results`.
                // Agrego `_pais` a cada resultado para que el normalizador pueda
                // inferir la moneda (ar → ARS, es → EUR) sin cambiar la firma de normalizarLote.
                const resultados = (Array.isArray(json.results) ? json.results : [])
                    .map(r => ({ ...r, _pais: pais }));
                totalRecibidos += resultados.length;
                itemsCrudos = itemsCrudos.concat(resultados);
                cantidadElegibles = obtenerParcial().ofertas.length;
                console.log(`Scraping Adzuna: ${resultados.length} ítem(s) para "${termino}" en ${pais}.`);

                // Pausa para respetar el límite de 25 req/min de la API.
                await control.esperar(2500);
            }
        }

        console.log(`Scraping Adzuna: ${itemsCrudos.length} ofertas crudas en total.`);

        const diasVentana = 30;
        const ofertasNormalizadas = normalizarLote(itemsCrudos, 'adzuna');
        const ofertasFiltradas = filtrarPorVentanaPublicacion(ofertasNormalizadas, diasVentana);
        const { ofertasDeduplicadas: ofertasSinDuplicados, duplicadasDescartadas } = deduplicarYConsolidarLote(ofertasFiltradas);
        console.log(`Scraping Adzuna: ${ofertasNormalizadas.length} normalizadas → ${ofertasFiltradas.length} dentro de ${diasVentana} días.`);

        const resultado = ofertasSinDuplicados.slice(0, maxResultados);
        const motivoFinalizacion = resultado.length >= maxResultados ? 'limite_resultados' : 'agotado';

        adjuntarMetricas(resultado, {
            maxResultados,
            ventanaDias: diasVentana,
            consultasEjecutadas: paises.length * terminos.length,
            consultasOmitidas: 0,
            totalCrudos: totalRecibidos,
            totalElegibles: resultado.length,
            duplicadasDescartadas,
            antiguasDescartadas: ofertasFiltradas.antiguasDescartadas || 0,
            sinFechaConocida: ofertasFiltradas.sinFechaConocida || 0,
            motivoFinalizacion,
        });

        return control.finalizar(resultado);

    } catch (error) {
        return control.finalizar(null, error);
    }
}

/**
 * Filtro un lote de ofertas reteniendo las que caen dentro de la ventana de publicación configurada
 * o que no tienen fecha conocida verificable.
 *
 * Reglas:
 * 1. Fechas inválidas o futuras (>24h respecto a 'ahora') se sanitizan defensivamente a null.
 * 2. Ofertas sin fecha (null) se conservan por precaución (sinFechaConocida++).
 * 3. Ofertas con fecha previa a (ahora - diasVentana) se descartan (antiguasDescartadas++).
 *
 * @param {Object[]} ofertas - Array de ofertas normalizadas.
 * @param {number} [diasVentana=30] - Días de ventana (default: 30).
 * @param {number} [ahora=Date.now()] - Timestamp de referencia para reloj controlado.
 * @returns {Object[]} Array de ofertas elegibles dentro de la ventana.
 */
function filtrarPorVentanaPublicacion(ofertas, diasVentana = 30, ahora = Date.now()) {
    const ventanaMs = diasVentana * 24 * 60 * 60 * 1000;
    const limite = ahora - ventanaMs;
    let antiguasDescartadas = 0;
    let sinFechaConocida = 0;

    const filtradas = ofertas.filter(oferta => {
        if (!oferta.fecha_publicacion) {
            sinFechaConocida++;
            return true;
        }

        const d = new Date(oferta.fecha_publicacion);
        const fechaMs = d.getTime();

        if (isNaN(fechaMs) || fechaMs > ahora + 24 * 60 * 60 * 1000) {
            oferta.fecha_publicacion = null;
            sinFechaConocida++;
            return true;
        }

        if (fechaMs < limite) {
            antiguasDescartadas++;
            return false;
        }

        return true;
    });

    Object.defineProperty(filtradas, 'antiguasDescartadas', {
        value: antiguasDescartadas,
        enumerable: false,
        configurable: true,
        writable: true,
    });
    Object.defineProperty(filtradas, 'sinFechaConocida', {
        value: sinFechaConocida,
        enumerable: false,
        configurable: true,
        writable: true,
    });
    return filtradas;
}

/**
 * Helper de compatibilidad: filtra reteniendo ofertas de los últimos 14 días.
 *
 * @param {Object[]} ofertas - Array de ofertas normalizadas.
 * @returns {Object[]} Ofertas dentro de 14 días + sin fecha.
 */
function filtrarPorUltimasDosemanas(ofertas) {
    return filtrarPorVentanaPublicacion(ofertas, 14);
}

module.exports = {
    ejecutarScrapingLinkedin,
    ejecutarScrapingComputrabajo,
    ejecutarScrapingIndeed,
    ejecutarScrapingBumeran,
    ejecutarScrapingGlassdoor,
    ejecutarScrapingGetonbrd,
    ejecutarScrapingJooble,
    ejecutarScrapingGoogleJobs,
    ejecutarScrapingRemotive,
    ejecutarScrapingRemoteOK,
    ejecutarScrapingInfojobs,
    ejecutarScrapingAdzuna,
    // Exporto los helpers para poder testearlos directamente.
    _filtrarPorUltimasDosemanas: filtrarPorUltimasDosemanas,
    _filtrarPorVentanaPublicacion: filtrarPorVentanaPublicacion,
    _normalizarUrlGetonbrd: normalizarUrlGetonbrd,
    consolidarOfertaDuplicada,
    deduplicarYConsolidarLote,
};
