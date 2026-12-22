// Servicio de evaluación con IA — decide si una oferta hace match con mi perfil.
//
// Flujo para cada oferta:
// 1. Construyo un prompt con los datos de la oferta + mi perfil.
// 2. Se lo mando a DeepSeek (IA).
// 3. DeepSeek responde con JSON: { match: true/false, razon: "..." }.
// 4. Parseo la respuesta y actualizo el estado en la base de datos.
//
// ¿Por qué le pido que responda en JSON y no en texto libre?
// Porque el JSON lo puedo parsear programáticamente con JSON.parse().
// Si respondiera en texto libre, tendría que adivinar si dijo "sí" o "no"
// analizando el texto — mucho más frágil y propenso a errores.
//
// ¿Qué es "prompt engineering"? Es el arte de escribir instrucciones claras
// para la IA. Cuanto más específico y estructurado sea el prompt, mejor
// la respuesta. Es como darle un brief a un diseñador: si le decís
// "haceme algo lindo" te da cualquier cosa. Si le decís exactamente qué
// querés, colores, medidas, tipografía — te clava el diseño.

const { consultarDeepSeek, DEEPSEEK_MODELO, normalizarModeloDeepSeek } = require('../config/deepseek');
const modeloOferta = require('../modelos/oferta');
const modeloPreferencia = require('../modelos/preferencia');
const evaluacionCache = require('../modelos/evaluacion-cache');
const evaluacionLote = require('../modelos/evaluacion-lote');
const { parsearRespuestaEvaluacionIa, esInsuficienciaExplicita, INSUFICIENCIA_CRUDA, validarCoherenciaRespuesta,
    UMBRAL_MATCH_MINIMO, normalizarTextoComparacion, PATRON_OPCIONAL_EVIDENCIA, PATRON_NEGACION_EVIDENCIA,
    _internas: { contieneTokenNormalizado, extraerClausulasConContexto, aplicaAlRequisito, mencionesDelRequisito,
        noObligatoriaEnOferta, literalClausula, esDecorativa, citaContradictoria, normalizarIdentidadTecnica } } = require('./evaluacion/parser-respuesta-ia');
const reglasExclusion = require('./evaluacion/reglas-exclusion');
const { rangosDeCitasHtml } = require('./evaluacion/citas-html');
const { resolverModalidadOferta } = require('./servicio-normalizacion');
const { estaEnZonasPreferidas, detectarRestriccionRemotaIncompatible } = require('./evaluacion/criterio-ubicacion');
const { detectarPrioridadIa } = require('./evaluacion/detector-prioridad-ia');
const { construirPerfilDesdePreferencias, construirPerfilEfectivoCanonico, construirInstruccionesDesdePreferencias, construirPromptEvaluacion,
    plegarAfirmacionLiteral, leerAfirmacionEstudiantil } = require('./evaluacion/entradas-evaluacion');
const { construirIdentidadEvaluacion, crearFirmaCriterios, crearHash, construirEntradaOferta,
    VERSION_CONTRATO_EVALUACION } = require('./evaluacion/identidad-evaluacion');
const { REEVALUACION_SOLICITADA, AVISO_INSUFICIENTE, obtenerSituacionEvaluacion,
    tieneVeredictoFirmadoSinDesglose } = require('./evaluacion/situacion-evaluacion');

// Progreso de la evaluación en curso.
// ¿Por qué un objeto en memoria y no en la BD? Porque el progreso es efímero:
// nace cuando arranca la evaluación y muere cuando termina. No tiene sentido
// guardarlo en la base de datos; alcanza con que sea accesible dentro del
// mismo proceso de Node.js. El frontend hace polling cada 2 segundos.
let progresoEvaluacion = {
    activo: false,
    total: 0,
    evaluadas: 0,
    aprobadas: 0,
    rechazadas: 0,
    errores: 0,
    supersedidas: 0,
    porcentaje: 0,
    estado: 'inactivo',
    mensaje_error: null,
    procesadas: 0,
    pendientes: 0,
};

// Bandera para interrumpir el loop de evaluación.
let _cancelarEvaluacion = false;

// Estado del worker en memoria y lote en curso.
let _workerActivo = false;
let _loteActivoId = null;
let _ultimoLoteInterrumpidoId = null;
let _guardiaActivaLote = null;

/**
 * Devuelvo una copia del estado actual del progreso.
 * @returns {Object} Estado del progreso de evaluación.
 */
function obtenerProgresoEvaluacion() {
    return { ...progresoEvaluacion };
}

/**
 * Cancela la evaluación pendiente o limpia un lote interrumpido/huérfano.
 *
 * Contemplo dos casos:
 * a) Si hay un worker corriendo en memoria: activo la bandera _cancelarEvaluacion = true
 *    para que el loop de evaluarOfertasPendientes se detenga ordenadamente.
 * b) Si no hay worker activo pero el progreso en memoria o la BD quedaron en estado 'activo':
 *    fuerzo la limpieza inmediata del estado en memoria y finalizo el lote en BD como 'cancelado'.
 *
 * @returns {Promise<Object>} Resultado de la cancelación informando si fue activa o limpieza.
 */
async function cancelarEvaluacionPendiente() {
    if (_workerActivo) {
        _cancelarEvaluacion = true;
        if (_guardiaActivaLote && !_guardiaActivaLote.cerrada) {
            _guardiaActivaLote.cerrar('cancelada');
        }
        return {
            activa: true,
            cancelada: true,
            mensaje: 'Se solicitó la cancelación de la evaluación activa en curso.',
        };
    }

    _cancelarEvaluacion = false;
    const habiaEstadoActivo = progresoEvaluacion.activo;
    progresoEvaluacion.activo = false;
    progresoEvaluacion.estado = 'cancelado';
    progresoEvaluacion.mensaje_error = 'Evaluación cancelada.';

    let loteIdParaCerrar = _loteActivoId;
    try {
        if (!loteIdParaCerrar) {
            const ultimoLote = await evaluacionLote.obtenerUltimoLote();
            if (ultimoLote && ultimoLote.estado === 'activo') {
                loteIdParaCerrar = ultimoLote.id;
            }
        }
        if (loteIdParaCerrar) {
            await evaluacionLote.finalizarLote(loteIdParaCerrar, 'cancelado');
        }
    } catch (err) {
        console.warn('[Evaluación] Error al finalizar lote huérfano en cancelación:', err.message);
    }
    _loteActivoId = null;

    return {
        activa: false,
        cancelada: true,
        mensaje: habiaEstadoActivo || loteIdParaCerrar
            ? 'Se canceló y limpió el estado de evaluación interrumpido.'
            : 'No había evaluación activa; se restableció el estado a cancelado.',
    };
}

/**
 * Verifico si una ubicación coincide con alguna de las zonas preferidas.
 * Comparo en minúsculas para que sea insensible a mayúsculas.
 *
 * @param {string} ubicacion - Ubicación de la oferta.
 * @param {string[]} zonas - Lista de zonas preferidas.
 * @returns {boolean}
 */
function ubicacionEnZonas(ubicacion, zonas) {
    return estaEnZonasPreferidas(ubicacion, zonas) === true;
}

/** Reconozco sólo el marco declarado completo; no interpreto secciones arbitrarias del relato. */
function extraerFormacionConfirmada(perfil) {
    if (typeof perfil !== 'string') return null;
    const texto = perfil.replace(/\r\n/g, '\n');
    if (texto.split('Formación confirmada:').length !== 2 || texto.split('Experiencia y proyectos:').length !== 2) return null;
    const bloque = texto.match(/^Formación confirmada:\n([^\r\n]+)\n\nExperiencia y proyectos:\n([\s\S]+)$/);
    // Exijo inicio textual y rechazo marcas antes de que la normalización borre su significado.
    if (!bloque || !/^\s*\p{L}/u.test(bloque[1]) || /`|~~|<!--|-->/.test(bloque[1])) return null;
    return bloque[1].trim() && bloque[2].trim() ? bloque[1] : null;
}

function esRequisitoAcademico(requisito) {
    return /\b(?:tecnic[oa] superior|licenciatura|licenciad[oa]|titulo|titulacion|grado|doctorado|maestria|tecnicatura)\b/.test(requisito);
}

function esRequisitoPersonal(requisito) {
    return ROTULO_ESTUDIANTE.test(requisito) || esRequisitoAcademico(requisito) || /\b(?:residir|residencia)\b/.test(requisito);
}

function formasAfirmacionAcademica(requisito, tituloSuperior) {
    return [
        ...(tituloSuperior ? [`soy ${requisito}`] : []),
        ...['obtuve la ', 'obtuve el ', 'complete la ', 'finalice la ', 'me gradue de la '].map(prefijo => `${prefijo}${requisito}`),
        ...[' confirmado', ' confirmada', ' obtenida', ' obtenido', ' completada', ' completado'].map(sufijo => `${requisito}${sufijo}`),
    ];
}

function acreditarFormacionLiteral(requisito, evidencia, fuente) {
    const titulo = plegarAfirmacionLiteral(requisito)?.replace(/\.$/, '');
    const cita = plegarAfirmacionLiteral(evidencia);
    const afirmacion = plegarAfirmacionLiteral(fuente);
    if (!titulo || !cita || !afirmacion) return false;
    return formasAfirmacionAcademica(titulo, /\btecnic[oa] superior\b/.test(titulo)).some(forma =>
        [forma, `${forma}.`].includes(afirmacion) && [forma, `${forma}.`].includes(cita));
}

/** Exijo una afirmación completa del hecho actual; una mención literal no acredita título ni residencia. */
function acreditarHechoActual(requisito, evidencia, hechos) {
    const tituloSuperior = /\btecnic[oa] superior\b/.test(requisito);
    const titulacion = esRequisitoAcademico(requisito);
    if (!hechos.some(texto => {
        if (typeof texto !== 'string') return false;
        // Una sección de formación sólo acredita la línea validada por su contrato propio.
        if (/formaci[oó]n confirmada:|experiencia y proyectos:/i.test(texto)) return false;
        const proyectada = proyectarOrigenDeCitas(normalizarBloquesDeOrigen(texto));
        const fuentes = proyectada.rangosCitados.length ? clausulasPropiasDePerfil(proyectada, true) : [texto.trim()];
        return fuentes.some(fuente => !/[¿?«»“”"'‘’\r\n`~<>]/.test(fuente) && normalizarTextoComparacion(fuente) === evidencia);
    })) return false;
    const confirmado = [' confirmado', ' confirmada'].some(sufijo => evidencia === `${requisito}${sufijo}`);
    if (titulacion) return formasAfirmacionAcademica(requisito, tituloSuperior).includes(evidencia);
    const lugar = requisito.match(/^(?:residir|residencia(?: actual)?) (en .+)$/)?.[1];
    return confirmado || Boolean(lugar && ['resido ', 'resido actualmente ', 'vivo actualmente ']
        .some(prefijo => evidencia === `${prefijo}${lugar}`));
}

const ROTULO_ESTUDIANTE = /^(?:ser )?estudiantes? de /;

const ENCABEZADO_OBLIGATORIO = /^(?:requisitos? (?:obligatori[oa]s?|excluyentes?)|obligatori[oa]s?|excluyentes?|se (?:requiere|exige|necesita)) *:/;
const ENCABEZADO_REQUISITOS = /^requisitos? *:/;
const ENCABEZADO_DESEABLE = /^(?:requisitos? )?(?:deseables?|opcionales?) *:/;
const DEMANDA_ACADEMICA = /^(?:se (?:requiere|exige|necesita)|es (?:obligatorio|excluyente)) /;
const SUFIJO_OBLIGATORIO = / (?:es )?(?:obligatorio|excluyente|requerido)$/;
const VINETA_ACADEMICA = /^[-*•–—][\t\p{Zs}]+/u;
const ROTULO_TITULO = /^(?:(?:(?:contar con|tener) )?(?:el )?)?(?:egreso|egresad[oa]|graduad[oa]|titulo) de /;
const CONTINUACION_ACADEMICA = /^(?:con (?:el )?titulo|o de|esta condicion|aplica exclusivamente|solo para)\b|^(?:debe|se (?:debe|exige|requiere))\b.*\b(?:titulo|egreso)\b/;
const OBJETO_CONDICION = /^para (?:acreditar|cumplir|satisfacer) (?:este requisito|esta condicion|esta exigencia|(?<cursada>(?:el requisito|la condicion|la exigencia) de estudiantes?)),? /;
const CARRERA_EN_OBJETO = /^de (?:la carrera(?=, | )|(?:la carrera de |(?:la|el) (?=(?:licenciatura|tecnicatura|ingenieria|grado|maestria|doctorado)\b))?(?<carrera>[a-z0-9]+(?: [a-z0-9]+)*?))(?:, | (?=(?:(?:tambien )?(?:se (?:debe|exige|requiere|necesita)|es (?:obligatorio|necesario|indispensable)|debe|hace falta)|(?:ya )?no (?:basta|alcanza)|basta)\b))/;
const RESTRICCION_ACADEMICA = /^(?:(se (?:debe|exige|requiere|necesita)|es (?:obligatorio|necesario|indispensable)|debe|hace falta)|tambien (?:se (?:debe|exige|requiere|necesita)|es (?:obligatorio|necesario|indispensable)|debe|hace falta)|(?:ya )?no (?:basta|alcanza))\b/;
const RETIRO_GENERICO = /^(?:(?:ya )?no se (?:exige|requiere|necesita) (?:este requisito|esta condicion|esta exigencia)|(?:este requisito|esta condicion|esta exigencia) (?:ya )?no se (?:exige|requiere|necesita))\b/;
const RETIRO_ESTUDIANTE = /^(?:(?<cursada>(?:el requisito|la condicion|la exigencia) de estudiantes?)(?: de (?:la carrera(?=,? )|(?:la carrera de |(?:la|el) (?=(?:licenciatura|tecnicatura|ingenieria|grado|maestria|doctorado)\b))?(?<carrera>[a-z0-9]+(?: [a-z0-9]+)*?)))?,? (?:ya )?no (?:es (?:obligatori[oa]|excluyente|requerid[oa])|se (?:exige|requiere|necesita))\b|(?:ya )?no se (?:exige|requiere|necesita) (?<cursadaFinal>(?:el requisito|la condicion|la exigencia) de estudiantes?)(?: de (?:la carrera$|(?:la carrera de |(?:la|el) (?=(?:licenciatura|tecnicatura|ingenieria|grado|maestria|doctorado)\b))?(?<carreraFinal>[a-z0-9]+(?: [a-z0-9]+)*)))?$)/;
const CONTENIDO_ACADEMICO = /\b(?:estudiantes?|titulo|titulacion|egreso|graduacion)\b/;
const DESTINO_VACANTE_ACTUAL = /,? (?:(?:solo|solamente|unicamente|exclusivamente) )?(?:para|en) (?:(?<vacanteActual>(?:esta|la) (?:vacante|busqueda)(?: actual)?|(?:este|el) puesto(?: actual)?)|(?<otraVacante>otra (?:vacante|busqueda)|otro puesto))$/;
const DESTINO_ACLARACION = /,? (?:(?:solo|solamente|unicamente|exclusivamente) )?(?:(?:para|en) (?:el puesto|la vacante|la busqueda) de (?<puesto>[a-z0-9]+(?: [a-z0-9]+)*)|para (?:(?:la carrera de|la|el) )?(?<carrera>(?:licenciatura|tecnicatura|ingenieria|grado|maestria|doctorado) [a-z0-9]+(?: [a-z0-9]+)*))$/;

function separarAlcanceAcademico(texto) {
    const alcance = texto.match(DESTINO_VACANTE_ACTUAL);
    const sinAlcance = alcance ? texto.slice(0, alcance.index) : texto;
    const destino = sinAlcance.match(DESTINO_ACLARACION);
    const base = destino ? sinAlcance.slice(0, destino.index) : sinAlcance;
    return { base, destino, alcance };
}
const ARTICULO_CARRERA = /^(?:la carrera de |(?:la|el) (?=(?:licenciatura|tecnicatura|ingenieria|grado|maestria|doctorado|tecnic[oa] superior)\b))/;

function normalizarCarreraAcademica(texto) {
    return typeof texto === 'string' ? texto.replace(ARTICULO_CARRERA, '') : texto;
}

function normalizarTituloAcademico(texto) {
    const plegado = plegarAfirmacionLiteral(texto)?.replace(/\.$/, '');
    if (!plegado || ROTULO_ESTUDIANTE.test(plegado)) return null;
    const carrera = normalizarCarreraAcademica(plegado.replace(ROTULO_TITULO, ''));
    return ROTULO_TITULO.test(plegado) || /^(?:licenciatura|tecnicatura|ingenieria|grado|maestria|doctorado|tecnic[oa] superior)\b/.test(carrera)
        ? carrera : null;
}

const PREFIJO_CLAUSULA_TITULO = /^(?:(?:requisitos? (?:obligatori[oa]s?|excluyentes?|deseables?|opcionales?)|obligatori[oa]s?|excluyentes?|requisitos?|deseables?|opcionales?|se (?:requiere|exige|necesita))(?:: *| )|(?:se (?:requiere|exige|necesita)|es (?:obligatorio|excluyente)) )+/;
const COMILLAS_CITA = /[«»“”‘’"'`]/;
const PALABRA_CARACTER = /[\p{L}\p{N}]/u;
const SEPARADOR_HORIZONTAL = /[\t\p{Zs}]/u;
const ATRIBUCION_TRAS_CITA = /^(?:(?:(?:[a-z]+mente|[a-z]+ly|literal|textual|solo|solamente|unicamente|tambien|tampoco|ya|aun|todavia) +(?:(?:y|e|and) +)?){0,2})(?:como|segun|durante|para|por|en|de|del|al|a|con|sin|sobre|entre|hasta|desde|tras|ante|hacia|bajo|mediante|versus|vs|y|e|o|u|ni|pero|sino|aunque|porque|pues|que|quien|cual|donde|cuando|mientras|si|ya|no|solo|solamente|unicamente|tambien|tampoco|era|eran|es|son|fue|fueron|dijo|dice|decia|indica|indicaba|senala|senalaba|aclara|aclaraba|explica|explicaba|as|for|during|by|in|on|at|to|from|of|with|without|about|into|onto|over|under|through|between|after|before|until|since|and|or|nor|but|yet|so|because|while|when|where|if|that|which|who|is|are|was|were|be|been|has|have|had|said|says|stated|noted|explained|indicates|according)(?=$|[ ,;:!?)\]}])/;

function indicesSiguienteVisible(linea) {
    const siguientes = new Int32Array(linea.length);
    let sig = linea.length;
    for (let i = linea.length - 1; i >= 0; i--) {
        siguientes[i] = sig;
        if (!SEPARADOR_HORIZONTAL.test(linea[i])) sig = i;
    }
    return siguientes;
}

function esAtribucionPosterior(linea, pos, siguientes) {
    // Recorro hasta cuatro palabras visibles desde el primer no separador, sin depender de cuántos espacios precedan.
    const palabras = [];
    let cursor = siguientes[pos];
    let usados = 0;
    while (cursor < linea.length && palabras.length < 4) {
        if (linea[cursor] === '.') break;
        let fin = cursor;
        while (fin < linea.length && linea[fin] !== '.' && !SEPARADOR_HORIZONTAL.test(linea[fin]) && usados + (fin - cursor) < 64) {
            fin++;
        }
        if (fin === cursor || (fin < linea.length && linea[fin] !== '.' && !SEPARADOR_HORIZONTAL.test(linea[fin]))) break;
        palabras.push(linea.slice(cursor, fin));
        usados += fin - cursor;
        if (linea[fin] === '.') break;
        cursor = siguientes[fin];
    }
    return Boolean(palabras.length && ATRIBUCION_TRAS_CITA.test(plegarAfirmacionLiteral(palabras.join(' '))));
}

function reducirSimplesO1(linea, tipo, siguientes, tokens, intervalos) {
    const esCurva = tipo === 'curva';
    const pila = [];
    for (let pos = 0; pos < linea.length; pos++) {
        const ch = linea[pos];
        const prev = pos > 0 ? linea[pos - 1] : '';
        const next = pos + 1 < linea.length ? linea[pos + 1] : '';
        if (PALABRA_CARACTER.test(prev) && PALABRA_CARACTER.test(next)) continue;
        if (esCurva ? (ch !== '‘' && ch !== '’') : ch !== "'") continue;
        const esApertura = esCurva
            ? ch === '‘'
            : (!prev || SEPARADOR_HORIZONTAL.test(prev) || /[([:¿¡]/.test(prev))
                && (!next || (!SEPARADOR_HORIZONTAL.test(next) && !/[.,;:!?)\]}]/.test(next)));
        if (esApertura) {
            pila.push(tokens.length);
            tokens.push({ pos, clase: 'O' });
            continue;
        }
        const clase = /[sS]/.test(prev) ? 'A' : 'C';
        const sig = siguientes[pos];
        const cp = sig < linea.length ? linea.codePointAt(sig) : undefined;
        const antesDePalabra = sig > pos + 1 && cp !== undefined && PALABRA_CARACTER.test(String.fromCodePoint(cp));
        const tope = pila.at(-1);
        const apertura = tope !== undefined ? tokens[tope] : null;
        // Cierres sin ambigüedad de posesión prenominal se reducen en O(n).
        const cierreDirecto = apertura && tope === tokens.length - 1
            && (clase === 'C' || (!antesDePalabra && !SEPARADOR_HORIZONTAL.test(linea.slice(apertura.pos + 1, pos))));
        if (cierreDirecto) {
            tokens.pop();
            pila.pop();
            intervalos.push([apertura.pos, pos]);
            continue;
        }
        tokens.push({ pos, clase, antesDePalabra });
        if (clase !== 'A') pila.length = 0;
    }
}

function unificarIntervalos(intervalos) {
    if (intervalos.length <= 1) return intervalos;
    const ordenados = [...intervalos].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const resultado = [[ordenados[0][0], ordenados[0][1]]];
    for (let i = 1; i < ordenados.length; i++) {
        const [inicio, fin] = ordenados[i];
        const ultimo = resultado.at(-1);
        if (inicio <= ultimo[1]) ultimo[1] = Math.max(ultimo[1], fin);
        else resultado.push([inicio, fin]);
    }
    return resultado;
}

function resolverIntervalosSimples(linea, tipo, siguientes) {
    const tokens = [];
    const intervalos = [];
    reducirSimplesO1(linea, tipo, siguientes, tokens, intervalos);
    const m = tokens.length;
    if (m === 0) return { desbalanceada: false, intervalos };
    if (m > 48) {
        let minOpen = 0;
        let maxOpen = 0;
        for (const tk of tokens) {
            if (tk.clase === 'O') { minOpen++; maxOpen++; }
            else if (tk.clase === 'C') {
                if (maxOpen === 0) return { desbalanceada: true, intervalos: [] };
                minOpen = Math.max(0, minOpen - 1);
                maxOpen--;
            } else {
                minOpen = Math.max(0, minOpen - 1);
            }
        }
        return { desbalanceada: minOpen !== 0, intervalos: minOpen === 0 ? [[0, linea.length - 1]] : [] };
    }
    const puntosHasta = new Int32Array(linea.length);
    let puntos = 0;
    for (let i = 0; i < linea.length; i++) {
        if (linea[i] === '.' && (i + 1 === linea.length || SEPARADOR_HORIZONTAL.test(linea[i + 1]))) puntos++;
        puntosHasta[i] = puntos;
    }
    const puedeCerrar = (l, k) => {
        const tk = tokens[k];
        if (tk.clase === 'C') return true;
        if (tk.clase !== 'A') return false;
        if (!tk.antesDePalabra || puntosHasta[tk.pos - 1] === puntosHasta[tokens[l].pos]) return true;
        return tk.atribucion ??= esAtribucionPosterior(linea, tk.pos, siguientes);
    };
    const ok = Array.from({ length: m + 1 }, () => new Uint8Array(m + 1));
    for (let i = 0; i <= m; i++) ok[i][i] = 1;
    for (let len = 1; len <= m; len++) {
        for (let l = 0; l + len <= m; l++) {
            const r = l + len;
            const tk = tokens[l];
            if (tk.clase === 'A' && ok[l + 1][r]) {
                ok[l][r] = 1;
                continue;
            }
            if (tk.clase !== 'O') continue;
            for (let k = l + 1; k < r; k++) {
                if (puedeCerrar(l, k) && ok[l + 1][k] && ok[k + 1][r]) {
                    ok[l][r] = 1;
                    break;
                }
            }
        }
    }
    if (!ok[0][m]) return { desbalanceada: true, intervalos: [] };
    const outOk = Array.from({ length: m + 1 }, () => new Uint8Array(m + 1));
    const pares = Array.from({ length: m }, () => new Uint8Array(m));
    outOk[0][m] = 1;
    for (let len = m; len >= 1; len--) {
        for (let l = 0; l + len <= m; l++) {
            const r = l + len;
            if (!outOk[l][r]) continue;
            const tk = tokens[l];
            if (tk.clase === 'A' && ok[l + 1][r]) outOk[l + 1][r] = 1;
            if (tk.clase !== 'O') continue;
            for (let k = l + 1; k < r; k++) {
                if (puedeCerrar(l, k) && ok[l + 1][k] && ok[k + 1][r]) {
                    pares[l][k] = 1;
                    outOk[l + 1][k] = 1;
                    outOk[k + 1][r] = 1;
                }
            }
        }
    }
    for (let l = 0; l < m; l++) {
        for (let k = l + 1; k < m; k++) {
            if (pares[l][k]) intervalos.push([tokens[l].pos, tokens[k].pos]);
        }
    }
    return { desbalanceada: false, intervalos };
}

function analizarComillasLinea(linea, dividir = false) {
    const siguientes = indicesSiguienteVisible(linea);
    const curvasSimples = resolverIntervalosSimples(linea, 'curva', siguientes);
    const rectasSimples = resolverIntervalosSimples(linea, 'recta', siguientes);
    let guillemets = 0;
    let curvas = 0;
    let dobles = false;
    let backticks = false;
    let negativa = false;
    const tramos = [];
    let inicio = 0;
    const intervalos = dividir ? unificarIntervalos([...curvasSimples.intervalos, ...rectasSimples.intervalos]) : [];
    let idxIntervalo = 0;
    for (let i = 0; i < linea.length; i++) {
        const ch = linea[i];
        const next = i + 1 < linea.length ? linea[i + 1] : '';
        if (ch === '«') guillemets++;
        else if (ch === '»') { if (--guillemets < 0) negativa = true; }
        else if (ch === '“') curvas++;
        else if (ch === '”') { if (--curvas < 0) negativa = true; }
        else if (ch === '"') dobles = !dobles;
        else if (ch === '`') backticks = !backticks;
        else if (dividir && ch === '.' && !guillemets && !curvas && !dobles && !backticks
            && (!next || SEPARADOR_HORIZONTAL.test(next))) {
            while (idxIntervalo < intervalos.length && intervalos[idxIntervalo][1] < i) idxIntervalo++;
            if (idxIntervalo >= intervalos.length || i < intervalos[idxIntervalo][0]) {
                const fragmento = linea.slice(inicio, i).trim();
                if (fragmento) tramos.push(fragmento);
                inicio = i + 1;
            }
        }
    }
    if (dividir) {
        const resto = linea.slice(inicio).trim();
        if (resto) tramos.push(resto);
    }
    const desbalanceada = negativa || guillemets !== 0 || curvas !== 0 || dobles || backticks
        || curvasSimples.desbalanceada || rectasSimples.desbalanceada;
    return { desbalanceada, tramos };
}

function descomponerClausulaTitulo(contenido) {
    const sinDemanda = contenido.replace(DEMANDA_ACADEMICA, '');
    const sinSufijoInicial = sinDemanda.replace(SUFIJO_OBLIGATORIO, '');
    const primero = separarAlcanceAcademico(sinSufijoInicial);
    const trasAlcance = primero.alcance || primero.destino?.groups.puesto ? primero.base : sinSufijoInicial;
    const sinSufijoFinal = trasAlcance.replace(SUFIJO_OBLIGATORIO, '');
    const demandaExplicita = sinDemanda !== contenido
        || sinSufijoInicial !== sinDemanda
        || sinSufijoFinal !== trasAlcance;
    return {
        base: sinSufijoFinal,
        alcance: primero.alcance || null,
        destino: primero.destino?.groups.puesto ? primero.destino : null,
        demandaExplicita,
    };
}

function normalizarClausulaTitulo(texto) {
    const clausula = plegarAfirmacionLiteral(texto)?.replace(/\.$/, '');
    if (!clausula) return null;
    const sinPrefijo = clausula.replace(PREFIJO_CLAUSULA_TITULO, '');
    return normalizarTituloAcademico(descomponerClausulaTitulo(sinPrefijo).base);
}
const REFERENCIAS_HISTORICAS = [
    ['retirada', /^(?:texto|fragmento|bloque|seccion) (?:eliminad[oa]|retirad[oa])$/],
    ['anterior', /^(?:vacante|aviso|version|texto|seccion) (?:anterior|previ[oa])$/],
    ['referencia', /^(?:texto|fragmento|bloque|seccion) de referencia$/],
];
const COMENTARIO_HISTORICO = /^(?:est[ea]|es[ea]) (?:texto|bloque|seccion|fragmento)(?: (?:anterior|previ[oa]|eliminad[oa]|retirad[oa]))? (?:era|fue|se incluyo) (?:solo|unicamente) (?:una|como) referencia$/;

function clasificarTramoAcademico(literal, lista, carreras) {
    const clausula = plegarAfirmacionLiteral(literal);
    const encabezado = clausula.match(ENCABEZADO_OBLIGATORIO) || clausula.match(ENCABEZADO_REQUISITOS)
        || clausula.match(ENCABEZADO_DESEABLE);
    const contenido = encabezado ? clausula.slice(encabezado[0].length).trim() : clausula;
    const exigencia = contenido.replace(DEMANDA_ACADEMICA, '').replace(SUFIJO_OBLIGATORIO, '');
    const obligatoria = lista === 'obligatoria' || ENCABEZADO_OBLIGATORIO.test(clausula) || exigencia !== contenido;
    const tramo = { literal, clausula, exigencia, obligatoria };
    if (COMILLAS_CITA.test(literal)) return { ...tramo, rol: 'ambiguo' };
    const opcional = exigencia.match(/^(?:para ([a-z0-9 ]+), )?(?:el )?(?:egreso|titulo)(?: de ([a-z0-9 ]+?))? (?:es )?(?:deseable|opcional)$/);
    if (opcional && !(opcional[1] && opcional[2])) return { ...tramo, rol: 'tituloOpcional', carrera: normalizarCarreraAcademica(opcional[1] ?? opcional[2]) };
    const sufijoDeseable = / (?:es )?(?:deseable|opcional)$/;
    const deseable = lista === 'deseable' || ENCABEZADO_DESEABLE.test(clausula)
        || /^se valora /.test(exigencia) || sufijoDeseable.test(exigencia);
    const estudiante = leerAfirmacionEstudiantil(exigencia.replace(/^se valora (?:ser )?|^ser /, '').replace(sufijoDeseable, ''));
    if (estudiante && (encabezado || lista || obligatoria || deseable)) {
        return { ...tramo, rol: 'estudiante', estudiante, deseable };
    }
    const { base: nucleoTitulo, alcance: alcanceTitulo, destino: destinoTitulo, demandaExplicita } = descomponerClausulaTitulo(contenido);
    const obligatoriaTitulo = !deseable && (lista === 'obligatoria' || ENCABEZADO_OBLIGATORIO.test(clausula) || demandaExplicita);
    const carreraTitulo = normalizarCarreraAcademica(nucleoTitulo.replace(ROTULO_TITULO, ''));
    if ((encabezado || lista || obligatoriaTitulo)
        && /^[a-z0-9]+(?: [a-z0-9]+)*$/.test(nucleoTitulo)
        && (carreras.has(carreraTitulo) || ROTULO_TITULO.test(nucleoTitulo)
            || /^(?:licenciatura|tecnicatura|maestria|doctorado|grado|tecnic[oa] superior)\b/.test(carreraTitulo))) {
        return {
            ...tramo,
            exigencia: nucleoTitulo,
            obligatoria: obligatoriaTitulo,
            ...(deseable ? { deseable: true } : {}),
            rol: 'titulo',
            carrera: carreraTitulo,
            ...(destinoTitulo?.groups.puesto ? { puesto: destinoTitulo.groups.puesto } : {}),
            ...(alcanceTitulo?.groups.otraVacante ? { otraVacante: true } : {}),
        };
    }
    const actual = clausula.match(/^la busqueda actual es para (?:(?:el puesto|la vacante|el equipo) de )?([a-z0-9]+(?: [a-z0-9]+)*)$/);
    if (actual) return { ...tramo, rol: 'vacanteActual', puesto: actual[1] };
    const destino = clausula.match(/^(?:lo indicado a continuacion aplica|la condicion siguiente corresponde) (?:al puesto|a la vacante|al equipo) de ([a-z0-9 ]+)$/)
        || clausula.match(/^(?:(?:solo|solamente|unicamente|exclusivamente|exclusiv[oa]) )?para (?:el puesto|la vacante|el equipo|el area) de ([a-z0-9]+(?: [a-z0-9]+)*):$/);
    if (destino) return { ...tramo, rol: 'destino', puesto: destino[1] };
    const cierre = clausula.match(/^(?:fin|cierre) (?:del|de la) (.+?):?$/);
    const apertura = clausula.match(/^(?:(?:reproducimos|se reproduce|citamos) (?:a continuacion|debajo) (?:el|la)|(?:lo que sigue|lo siguiente|lo indicado a continuacion) (?:corresponde|pertenece|aplica) a (?:una?|la|el)) (.+?):?$/);
    const claseReferencia = REFERENCIAS_HISTORICAS.find(([, etiqueta]) => etiqueta.test((cierre ?? apertura)?.[1]))?.[0];
    if (claseReferencia) return { ...tramo, rol: cierre ? 'cierreReferencia' : 'aperturaReferencia', claseReferencia };
    if (/^(?:lo|la) reproducimos (?:a continuacion|debajo) (?:solo|unicamente) como referencia:?$/.test(clausula)) {
        return { ...tramo, rol: 'aperturaReferencia', claseReferencia: 'referencia' };
    }
    if (/^modalidad(?: de trabajo)? *: *(?:remot[ao]|hibrid[ao]|presencial)$/.test(clausula)) {
        return { ...tramo, rol: 'modalidad' };
    }
    if (/^desarrollo con [a-z0-9.+#]+$/.test(clausula)
        || /^(?:postulacion: *|para postular(?:te|se)?, )?envia (?:tu|el) (?:cv|postulacion)(?: hasta el (?:lunes|martes|miercoles|jueves|viernes|sabado|domingo))?$/.test(clausula)
        || /^postulacion: *completa (?:el|tu) formulario(?: (?:en el portal|de postulacion))?$/.test(clausula)
        || ((lista || encabezado || obligatoria) && /^(?:(?:experiencia|conocimientos?) (?:en|con|de) )?[a-z][a-z0-9.+#]*$/.test(exigencia))) {
        return { ...tramo, rol: 'independiente' };
    }
    return { ...tramo, rol: 'ambiguo' };
}

function exigenciasAcademicasLiterales(descripcion, cumplidos) {
    if (!descripcion) return [];
    // No interpreto declaraciones de vacante dentro de citas multilínea o bloques que puedan atravesar párrafos.
    if (/(?:^|\n)[\t ]*(?:>|`{3,}|~{3,})|<!--|<\/?(?:q|blockquote)\b|(?:^|[\s([:])'[^']*\n[^']*'|‘[^’]*\n/i.test(descripcion)) return [];
    const renglones = descripcion.split(/\r?\n/);
    if (renglones.some(linea => analizarComillasLinea(linea).desbalanceada)) return [];
    // El nombre permite distinguir una carrera sin prefijo; la obligación se toma del aviso.
    const carreras = new Set(cumplidos.map(({ requisito }) => plegarAfirmacionLiteral(requisito)?.replace(/\.$/, ''))
        .filter(rotulo => ROTULO_ESTUDIANTE.test(rotulo)).map(rotulo => rotulo.replace(ROTULO_ESTUDIANTE, '')));
    let puestoActual;
    let alcance = { vigente: true };
    const tramos = [];
    const cursadasVigentes = new Set();
    const cursadasRestringidas = new Set();
    const obligacionesRetiradas = new Set();
    const aclaracionesPendientes = [];
    let ultimaCursada;
    let lista = null;
    let listaConVinetas = false;
    let bloque = 0;
    const referencias = [];
    let trasCierre = false;
    let previo;
    for (const renglon of renglones) {
        const linea = renglon.trim();
        if (!linea) { bloque++; lista = null; listaConVinetas = false; continue; }
        const plegada = plegarAfirmacionLiteral(linea);
        const encabezado = plegada.match(ENCABEZADO_OBLIGATORIO) || plegada.match(ENCABEZADO_REQUISITOS)
            || plegada.match(ENCABEZADO_DESEABLE);
        if (encabezado?.[0] === plegada && !COMILLAS_CITA.test(linea)) {
            if (!referencias.length) {
                lista = ENCABEZADO_OBLIGATORIO.test(plegada) ? 'obligatoria' : ENCABEZADO_DESEABLE.test(plegada) ? 'deseable' : 'generica';
                listaConVinetas = false;
                ultimaCursada = undefined;
            }
            continue;
        }
        const esVineta = VINETA_ACADEMICA.test(linea);
        if (esVineta && lista) listaConVinetas = true;
        else if (!esVineta && listaConVinetas) {
            lista = null;
            listaConVinetas = false;
        }
        let listaRenglonValida = Boolean(lista && !esVineta);
        const tramosLinea = analizarComillasLinea(linea.replace(VINETA_ACADEMICA, ''), true).tramos;
        if (!tramosLinea.length) listaRenglonValida = false;
        for (const literal of tramosLinea) {
            const tramo = clasificarTramoAcademico(literal, lista, carreras);
            if (tramo.rol === 'aperturaReferencia') {
                referencias.push(tramo.claseReferencia);
                previo = undefined;
                ultimaCursada = undefined;
                lista = null;
                listaConVinetas = false;
                listaRenglonValida = false;
                bloque++;
                continue;
            }
            if (referencias.length) {
                // Una cabecera interna no redefine la vacante y un cierre sólo termina su propio alcance.
                if (tramo.rol === 'cierreReferencia' && tramo.claseReferencia === referencias.at(-1)) {
                    referencias.pop();
                    trasCierre = !referencias.length;
                    bloque++;
                }
                continue;
            }
            if (trasCierre && COMENTARIO_HISTORICO.test(tramo.clausula)) continue;
            trasCierre = false;
            const otroBloque = previo?.bloque !== bloque;
            if (tramo.rol === 'vacanteActual') {
                if (!alcance.vigente && otroBloque) alcance = { vigente: true };
                if (puestoActual && puestoActual !== tramo.puesto) alcance.ambiguo = true;
                puestoActual = tramo.puesto;
            } else if (tramo.rol === 'destino') {
                if (tramo.puesto !== puestoActual) alcance = { vigente: false };
                else if (!alcance.vigente && otroBloque) alcance = { vigente: true };
            }
            const encabezadoPrevio = previo?.alcance === alcance && previo.rol === 'ambiguo' && previo.literal.endsWith(':');
            const contexto = previo?.alcance === alcance && !otroBloque ? previo.contexto : {
                ambiguo: encabezadoPrevio,
                encabezadoAbierto: encabezadoPrevio,
            };
            let esContinuacion = false;
            if (tramo.rol === 'ambiguo' || tramo.rol === 'cierreReferencia') {
                const final = separarAlcanceAcademico(tramo.clausula);
                const objeto = tramo.clausula.match(OBJETO_CONDICION);
                const retiroEstudiante = final.base.match(RETIRO_ESTUDIANTE);
                const retiro = retiroEstudiante || tramo.clausula.match(RETIRO_GENERICO);
                const referenciaExplicita = objeto?.groups.cursada
                    || retiroEstudiante?.groups.cursada || retiroEstudiante?.groups.cursadaFinal;
                const alcanceExplicito = referenciaExplicita ? final.alcance : null;
                const destino = referenciaExplicita ? final.destino : null;
                const carreraEnObjeto = objeto?.groups.cursada
                    ? final.base.slice(objeto[0].length).match(CARRERA_EN_OBJETO) : null;
                const carreraBruta = carreraEnObjeto?.groups.carrera
                    || retiroEstudiante?.groups.carrera || retiroEstudiante?.groups.carreraFinal;
                const interna = carreraBruta ? separarAlcanceAcademico(carreraBruta) : null;
                const carreraReferencia = interna?.base || undefined;
                const finBase = alcanceExplicito ? alcanceExplicito.index : tramo.clausula.length;
                const recortaDestino = Boolean(destino && (destino.groups.puesto
                    || !carreraReferencia || destino.groups.carrera === carreraReferencia));
                const finPredicado = recortaDestino ? destino.index : finBase;
                const predicado = objeto
                    ? tramo.clausula.slice(objeto[0].length + (carreraEnObjeto?.[0].length || 0), finPredicado) : '';
                const restriccion = predicado.match(RESTRICCION_ACADEMICA);
                const carrera = carreraReferencia || destino?.groups.carrera;
                const cursadaNombrada = carrera && `estudiante de ${carrera}`;
                // Sin un antecedente local, sólo recupero una cursada vigente inequívoca si la aclaración la nombra.
                const cursada = cursadaNombrada ? (cursadasVigentes.has(cursadaNombrada) ? cursadaNombrada : undefined)
                    : ultimaCursada ?? (referenciaExplicita && alcance.vigente && cursadasVigentes.size === 1
                        ? cursadasVigentes.values().next().value : undefined);
                const puesto = destino?.groups.puesto || interna?.destino?.groups.puesto;
                const otraVacante = Boolean(alcanceExplicito?.groups.otraVacante || interna?.alcance?.groups.otraVacante
                    || (destino?.groups.puesto && interna?.destino?.groups.puesto
                        && destino.groups.puesto !== interna.destino.groups.puesto));
                const otroDestino = otraVacante || (puesto && puesto !== puestoActual)
                    || (cursadaNombrada && cursadaNombrada !== cursada);
                // Tras modalidad, una referencia genérica puede apuntar a la modalidad, no a la cursada.
                const aludeACursada = previo?.rol !== 'modalidad' || CONTENIDO_ACADEMICO.test(tramo.clausula);
                esContinuacion = Boolean((cursada || cursadaNombrada || destino || alcanceExplicito) && aludeACursada
                    && (retiro || restriccion || CONTINUACION_ACADEMICA.test(tramo.clausula)));
                if (otroDestino || (cursadaNombrada && cursadaNombrada !== ultimaCursada)) ultimaCursada = undefined;
                if (esContinuacion && cursada && !otroDestino && alcance.vigente && !alcance.ambiguo && !contexto.encabezadoAbierto) {
                    const reafirmaCursada = restriccion?.[1]
                        && predicado.slice(restriccion[1].length).trim().replace(/^ser /, '') === cursada;
                    if (retiro) obligacionesRetiradas.add(cursada);
                    else if (!reafirmaCursada) cursadasRestringidas.add(cursada);
                }
                if (referenciaExplicita && !cursada && !otraVacante && alcance.vigente && !alcance.ambiguo && !contexto.encabezadoAbierto
                    && (retiro || restriccion) && (cursadaNombrada || cursadasVigentes.size === 0)) {
                    aclaracionesPendientes.push({ retiro, restriccion, predicado, cursadaNombrada, puesto, alcance });
                }
                if (!esContinuacion || tramo.literal.endsWith(':')) contexto.ambiguo = true;
                if (tramo.literal.endsWith(':')) contexto.encabezadoAbierto = true;
            }
            if (tramo.rol === 'estudiante') {
                ultimaCursada = tramo.estudiante;
                if (alcance.vigente && !alcance.ambiguo) cursadasVigentes.add(ultimaCursada);
            } else if (tramo.rol !== 'modalidad' && !esContinuacion) ultimaCursada = undefined;
            if (listaRenglonValida && !['titulo', 'estudiante', 'independiente'].includes(tramo.rol)) {
                listaRenglonValida = false;
            }
            previo = { ...tramo, bloque, alcance, contexto, posicion: tramos.length };
            tramos.push(previo);
        }
        if (!esVineta && !listaRenglonValida) {
            lista = null;
            listaConVinetas = false;
        }
    }
    for (const pendiente of aclaracionesPendientes) {
        if (pendiente.alcance.ambiguo || (pendiente.puesto && pendiente.puesto !== puestoActual)) continue;
        const objetivos = pendiente.cursadaNombrada
            ? (cursadasVigentes.has(pendiente.cursadaNombrada) ? [pendiente.cursadaNombrada] : [])
            : [...cursadasVigentes];
        for (const objetivo of objetivos) {
            const reafirmaCursada = pendiente.restriccion?.[1]
                && pendiente.predicado.slice(pendiente.restriccion[1].length).trim().replace(/^ser /, '') === objetivo;
            if (pendiente.retiro) obligacionesRetiradas.add(objetivo);
            else if (!reafirmaCursada) cursadasRestringidas.add(objetivo);
        }
    }
    // shortcut: si no puedo separar el contexto de una condición dentro de la misma vacante, la dejo por confirmar.
    const vigentes = tramos.filter(({ alcance }) => alcance.vigente);
    const titulos = vigentes.filter(({ rol, otraVacante, puesto }) =>
        rol === 'titulo' && !otraVacante && (!puesto || puesto === puestoActual));
    const sinAmbiguedad = vigentes.filter(({ alcance, contexto }) => !alcance.ambiguo && !contexto.ambiguo);
    const opcionales = sinAmbiguedad.filter(({ rol }) => rol === 'tituloOpcional');
    const mencionesTitulo = [...titulos, ...opcionales.filter(({ carrera }) => carrera)];
    // La incertidumbre no acredita una cursada, pero tampoco permite omitir un título explícito.
    // Una segunda cita de la misma cursada vigente no elude su retiro o condición adicional.
    const estudiantes = sinAmbiguedad.filter(({ rol, estudiante, deseable }) => rol === 'estudiante'
        && !cursadasRestringidas.has(estudiante) && (deseable || !obligacionesRetiradas.has(estudiante)));
    return [...estudiantes, ...titulos.filter(titulo => !opcionales.some(opcional => {
        if (opcional.alcance !== titulo.alcance) return false;
        if (opcional.carrera) return opcional.carrera === titulo.carrera;
        return opcional.bloque === titulo.bloque && opcional.posicion > titulo.posicion
            && mencionesTitulo.every(otra => otra.alcance !== titulo.alcance || otra.bloque !== titulo.bloque
                || otra.carrera === titulo.carrera);
    }))];
}

function acreditarEstudianteLiteral(item, fuente, exigencias, esDeseable = false) {
    const afirmacion = leerAfirmacionEstudiantil(fuente);
    const requisito = plegarAfirmacionLiteral(item.requisito)?.replace(/^ser |\.$/g, '');
    if (!afirmacion || afirmacion !== requisito || plegarAfirmacionLiteral(fuente).replace(/\.$/, '')
        !== plegarAfirmacionLiteral(item.evidencia_perfil)?.replace(/\.$/, '')) return false;
    const cita = plegarAfirmacionLiteral(item.evidencia_oferta)?.replace(/\.$/, '');
    return exigencias.some(({ rol, clausula, exigencia, estudiante, deseable }) =>
        rol === 'estudiante' && deseable === esDeseable
        && (deseable ? estudiante : exigencia.replace(/^ser /, '')) === requisito
        && (cita === exigencia || cita === requisito || cita === clausula));
}

function requisitoVigilado(texto) {
    return texto.match(/\b(?:active directory|directorio activo|autorizacion laboral)\b/)?.[0];
}

const PATRON_OBLIGACION_EXPLICITA = /\b(?:obligatori[oa]s?|excluyentes?|mandatory|required|requerid[oa]s?|(?:se )?(?:requiere|exige|necesita)n?)\b/;
const NIVEL_INICIAL = /\b(?:junior|jr|trainee)\b/;
const ROTULO_NIVEL_INICIAL = /^(?:(?:nivel|puesto|perfil|desarrolladora?) (?:de )?)?(?:junior|jr|trainee)(?: (?:o |y )?(?:junior|jr|trainee))*(?: (?:es )?obligatori[oa])?$/;
const ROTULO_PUESTO = /^(?:(?:el )?(?:puesto|rol|vacante|posicion)|busqueda de)\b/;
const CALIFICACION_NIVEL = /^(?:(?:a|de) )?nivel (?:junior|jr|trainee)\b/;
const ROL_CON_NIVEL_INICIAL = /^(?:desarrolladora?|programadora?|analista|tester|ingenier[oa]) (?:[a-z0-9+#]+ ){0,4}(?:junior|jr|trainee)\b/;
const VACANTE_AJENA = /\b(?:otr[ao]s? (?:vacantes?|puestos?|ofertas?|busquedas?|roles?)|(?:vacante|puesto|oferta|busqueda|rol) (?:anterior|previo|previa|distinto|distinta|ajeno|ajena))\b/;
const ENCABEZADO_VACANTE_AJENA = /^(?:(?:para|en) )?(?:otr[ao]s? (?:vacantes?|puestos?|ofertas?|busquedas?|roles?)|(?:la |el )?(?:vacante|puesto|oferta|busqueda|rol) (?:anterior|previo|previa|distinto|distinta|ajeno|ajena))$/;
const ALCANCE_VACANTE_ACTUAL = /^(?:(?:requisitos|exigencias|condiciones)(?: (?:obligatori[oa]s|deseables))? )?(?:(?:para|en) )?(?:esta (?:vacante|oferta|busqueda)|este (?:puesto|rol))\b/;
const MARCADOR_OBLIGATORIO = 'obligatori[oa]s?|excluyentes?|mandatory|required|requerid[oa]s?';
const MARCADOR_NIVEL_OBLIGATORIO = `${MARCADOR_OBLIGATORIO}|(?:un requisito )?indispensable`;
const SUFIJO_OBLIGATORIO_CITADO = new RegExp(`^\\s*(?:(?:es|son|resulta) )?(?:${MARCADOR_OBLIGATORIO})\\b`);
const SUFIJO_NIVEL_OBLIGATORIO_CITADO = new RegExp(`^\\s*(?:(?:es|son|resulta) )?(?:${MARCADOR_NIVEL_OBLIGATORIO})\\b`);
const SUFIJO_OBLIGACION_COMPLETO = new RegExp(`^(?:(?:es|son|resulta) )?(?:${MARCADOR_NIVEL_OBLIGATORIO})$`);
const SUFIJO_INGLES_OBLIGATORIO = /^\s*is (?:required|mandatory)\s*$/;
const MARCADOR_ENUMERADO = '(?:obligatori[oa]s|excluyentes|requerid[oa]s)';
const PREDICADO_ENUMERADO = new RegExp(`^(.+?) son ${MARCADOR_ENUMERADO}\\b`);
const PREDICADO_ENUMERADO_LITERAL = new RegExp(`^(.+?)\\s+son\\s+${MARCADOR_ENUMERADO}[.!?\\s]*$`, 'isu');
const ALCANCE_EQUIPO = / (?:solo|solamente|unicamente) para el equipo (.+)$/;
const INICIO_ALCANCE_EQUIPO = /^(?:(?:solo|solamente|unicamente) )?para el equipo (.+)$/;
const SEPARADOR_EXIGENCIAS = / (?:y|e) (?=se (?:requiere|exige|necesita)n?\b)/;

function aplicaAlEquipoDeLaVacante(texto, equiposVacante) {
    const equipo = texto.match(/ (?:(?:solo|solamente|unicamente) )?para el equipo (.+)$/)?.[1];
    return !equipo || (equiposVacante.size === 1 && equiposVacante.has(equipo));
}

function condicionDelEquipoActual(texto, equiposVacante, evidencia) {
    const destino = texto.match(INICIO_ALCANCE_EQUIPO)?.[1];
    if (!destino) return texto;
    if (equiposVacante.size !== 1) return null;
    const [equipo] = equiposVacante;
    if (!destino.startsWith(`${equipo} `)) return null;
    const condicion = destino.slice(equipo.length + 1);
    if (!condicion.startsWith(`${evidencia} `)
        && !/^(?:(?:el|un) )?(?:nivel|perfil|junior|jr|trainee|(?:se )?(?:requiere|exige|necesita)n?)\b/.test(condicion)) return null;
    return condicion;
}

function requisitoEnListaLiteral(predicado, sujeto, requisito) {
    const lista = predicado.match(PREDICADO_ENUMERADO_LITERAL)?.[1];
    if (!lista || normalizarIdentidadTecnica(lista) !== sujeto) return false;
    const cierres = [];
    const items = [];
    let desde = 0;
    let coma = false;
    for (const token of lista.matchAll(/[()[\]{}]|,\s*(?:[ye]\s+)?|\s+[ye]\s+/giu)) {
        const separador = token[0];
        const abre = '([{'.indexOf(separador);
        if (abre >= 0) cierres.push(')]}'[abre]);
        else if (')]}'.includes(separador)) {
            if (cierres.pop() !== separador) return false;
        } else if (!cierres.length) {
            coma ||= separador.startsWith(',');
            items.push(normalizarIdentidadTecnica(lista.slice(desde, token.index)));
            desde = token.index + separador.length;
        }
    }
    items.push(normalizarIdentidadTecnica(lista.slice(desde)));
    return coma && !cierres.length && items.every(Boolean) && items.includes(requisito);
}

function predicadoExigeRequisito(fragmento, requisito, nivelTecnico, predicadoLiteral) {
    const sinDestino = fragmento.replace(ALCANCE_EQUIPO, '');
    const condicion = nivelTecnico ? sinDestino.replace(/^(?:el )?dominio de /, '') : sinDestino;
    if (!contieneTokenNormalizado(condicion, requisito) || /\b(?:o|u|or|(?:solo|solamente|unicamente) para)\b/.test(condicion)) return false;
    const listaEnumerada = condicion.match(PREDICADO_ENUMERADO)?.[1];
    const lista = condicion.match(/^(?:obligatorio|(?:se )?(?:requiere|exige|necesita)n?|es obligatori[oa])(?: (?:conocer|dominar|manejar|contar con|experiencia (?:en|con)|conocimientos? (?:en|de)))? (.+)$/)?.[1]
        ?? listaEnumerada;
    const [antes, despues = ''] = ` ${condicion} `.split(` ${requisito} `);
    return lista?.split(/ (?:y|e) /).includes(requisito)
        || (listaEnumerada && predicadoLiteral?.includes(',') && requisitoEnListaLiteral(predicadoLiteral, listaEnumerada, requisito))
        || (!antes.trim() && (nivelTecnico ? SUFIJO_NIVEL_OBLIGATORIO_CITADO : SUFIJO_OBLIGATORIO_CITADO).test(despues));
}

function acreditaObligacionCitada(cita, requisito, evidencia, nivelTecnico = false) {
    const literal = literalClausula(cita);
    const citaConEncabezado = cita.texto === `obligatorio ${literal}` && contieneTokenNormalizado(evidencia, literal);
    if (!contieneTokenNormalizado(literal, evidencia) && cita.oracionMixta !== evidencia && !citaConEncabezado) return false;
    if (esDecorativa(cita.texto) || noObligatoriaEnOferta(cita)) return false;
    return cita.texto.split(SEPARADOR_EXIGENCIAS).some(fragmento => predicadoExigeRequisito(fragmento, requisito, nivelTecnico));
}

function esEncabezadoDeOferta(cita) {
    return cita.encabezado || cita.encabezadoEquipo || cita.encabezadoDeAlcance;
}

function esEncabezadoDeOtraVacante(cita, literal) {
    return ENCABEZADO_VACANTE_AJENA.test(literal)
        || ((cita.encabezado || cita.encabezadoDeAlcance) && VACANTE_AJENA.test(literal));
}

function tramoDeVacanteActual({ alcanceAjeno, equipoSeccion }, equiposVacante) {
    return !alcanceAjeno && (!equipoSeccion || (equiposVacante.size === 1 && equiposVacante.has(equipoSeccion)));
}

function fragmentoDeVacanteActual(fragmento, equiposVacante, evidencia) {
    const condicion = condicionDelEquipoActual(fragmento, equiposVacante, evidencia);
    return !VACANTE_AJENA.test(fragmento) && condicion && aplicaAlEquipoDeLaVacante(condicion, equiposVacante);
}

function origenesAplicablesDeNivel(evidencia, clausulas, equiposVacante) {
    const origenes = [];
    // La cita recortada nunca reemplaza el alcance de la cláusula y de sus encabezados fuente.
    for (const tramo of clausulas) {
        const { cita } = tramo;
        if (!tramoDeVacanteActual(tramo, equiposVacante) || !contieneTokenNormalizado(literalClausula(cita), evidencia)) continue;
        const contexto = cita.oracionMixta ?? cita.texto;
        const fragmentos = contexto.split(SEPARADOR_EXIGENCIAS).filter(fragmento => NIVEL_INICIAL.test(fragmento)
            && (contieneTokenNormalizado(fragmento, evidencia) || contieneTokenNormalizado(evidencia, fragmento)));
        const alcance = fragmentos.length ? fragmentos : [contexto];
        if (alcance.some(fragmento => !fragmentoDeVacanteActual(fragmento, equiposVacante, evidencia))) continue;
        if (alcance.some(fragmento => /\b(?:o|u|or|segun|dependiendo)\b/.test(fragmento))) return [];
        origenes.push(cita);
    }
    return origenes;
}

function esRotuloPuesto(texto) {
    return ROTULO_PUESTO.test(texto) || (!PATRON_OBLIGACION_EXPLICITA.test(texto) && ROL_CON_NIVEL_INICIAL.test(texto));
}

const NOMBRES_DE_ROL = '(?:desarrolladora?|programadora?|analista|tester|ingenier[oa]|especialista|soporte|administradora?|arquitect[oa]|consultora?|coordinadora?|disenadora?|developer|programmer|analyst|engineer|specialist|designer|architect|consultant|manager|administrator|support)';
const NOMBRE_DE_ROL = new RegExp(`^${NOMBRES_DE_ROL}$`);
const SUJETO_SENIORITY = /^(?:(?:(?:el|un) )?(?:nivel|seniority|perfil|puesto|rol|candidat[oa])(?: (?:de|del|para) (?:(?:el|la|este|esta) )?(?:puesto|rol|vacante|busqueda|candidat[oa]))?|ser)$/;
const PREFIJO_OBLIGACION_NIVEL = /^(?:obligatorio|(?:se )?(?:requiere|exige|necesita)n?|es obligatori[oa]) /;
const PREFIJO_CAPACIDAD_EN_OFERTA = /^(?:(?:conocer|dominar|manejar|contar con|experiencia (?:en|con)|conocimientos? (?:en|de)|(?:el )?dominio de) )+/;
const PREFIJO_ROL_EN_OFERTA = /^(?:(?:ser|el|la|un|una|perfil de|puesto de|rol de) )+/;
const PALABRA_FUNCIONAL_SUJETO = /\b(?:el|la|los|las|un|una|de|del|a|en|con|para|ser|y|e|o|u|nivel|perfil|puesto|rol|vacante|oferta|busqueda|equipo|candidat[oa]|se|es|son|como|que|por|sin|manejo|dominio|experiencia|conocimientos?)\b/;

const ETIQUETA_DE_BLOQUE = /<\/?(?:p|div|ul|ol|br|h[1-6])\b[^>]*>/gi;

function normalizarBloquesDeOrigen(texto) {
    return typeof texto === 'string' ? texto.replace(/•|<li\b[^>]*>/gi, '\n- ').replace(ETIQUETA_DE_BLOQUE, '\n') : '';
}

function mapearOrigenCrudo(texto) {
    const chars = [];
    for (let i = 0; i < texto.length;) {
        const cp = texto.codePointAt(i);
        const chRaw = String.fromCodePoint(cp);
        const step = chRaw.length;
        const norm = chRaw.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, ' ');
        for (const c of norm) {
            if (c === ' ') {
                if (chars.length > 0 && chars[chars.length - 1].ch !== ' ') {
                    chars.push({ ch: ' ', inicio: i, fin: i + step });
                }
            } else {
                chars.push({ ch: c, inicio: i, fin: i + step });
            }
        }
        i += step;
    }
    if (chars.at(-1)?.ch === ' ') chars.pop();
    return { texto, origenTexto: chars.map(c => c.ch).join(''), chars };
}

function extraerLiteralEnRango(mapaOrigen, desdeNorm, hastaNorm, fragmentoNormalizado) {
    if (!mapaOrigen?.origenTexto || !fragmentoNormalizado) {
        return { texto: fragmentoNormalizado, inicioNorm: desdeNorm, finNorm: hastaNorm };
    }
    const inicio = Math.max(0, Number.isInteger(desdeNorm) ? desdeNorm : 0);
    const fin = Math.min(mapaOrigen.origenTexto.length, Number.isInteger(hastaNorm) ? hastaNorm : mapaOrigen.origenTexto.length);
    const sub = mapaOrigen.origenTexto.slice(inicio, fin);
    const match = sub.match(new RegExp(`(?:^| )(${fragmentoNormalizado.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})(?=$| )`));
    if (!match) return { texto: fragmentoNormalizado, inicioNorm: inicio, finNorm: fin };
    const posAbs = inicio + match.index + (match[0].length - match[1].length);
    let rawInicio = mapaOrigen.chars[posAbs].inicio;
    let rawFin = mapaOrigen.chars[posAbs + fragmentoNormalizado.length - 1].fin;
    while (rawFin < mapaOrigen.texto.length && /[\u0300-\u036f+#]/.test(mapaOrigen.texto[rawFin])) {
        rawFin++;
    }
    if (rawInicio > 0 && mapaOrigen.texto[rawInicio - 1] === '.'
        && (rawInicio === 1 || /[\s([:]/.test(mapaOrigen.texto[rawInicio - 2]))) {
        rawInicio--;
    }
    return {
        texto: mapaOrigen.texto.slice(rawInicio, rawFin),
        inicioCrudo: rawInicio,
        inicioNorm: posAbs,
        finNorm: posAbs + fragmentoNormalizado.length,
    };
}

function esTecnologiaCompacta(sujeto) {
    return /^[a-z0-9]+(?: [a-z0-9]+){0,2}$/.test(sujeto)
        && !PALABRA_FUNCIONAL_SUJETO.test(sujeto)
        && !ROTULO_NIVEL_INICIAL.test(sujeto)
        && !esRotuloPuesto(sujeto)
        && !sujeto.split(' ').some(palabra => NOMBRE_DE_ROL.test(palabra))
        && !/^(?:buscamos|frontend|backend|full stack|qa)\b/.test(sujeto);
}

/** Atribuyo seniority sólo cuando la cláusula vincula el nivel con un rol; si no, conservo la capacidad o la incertidumbre. */
function clasificarClausulaDeNivel(literalPropio, cita, mapaOrigen, { permitirNoObligatoria = false } = {}) {
    if (!literalPropio || esDecorativa(cita.texto) || esRotuloPuesto(literalPropio)) return null;
    if (!permitirNoObligatoria && noObligatoriaEnOferta(cita)) return null;
    const tieneObligacionSeccion = cita.texto.startsWith('obligatorio ') && !literalPropio.startsWith('obligatorio ');
    for (const fragmento of literalPropio.split(SEPARADOR_EXIGENCIAS)) {
        if (!NIVEL_INICIAL.test(fragmento)) continue;
        const sinDestino = fragmento.replace(ALCANCE_EQUIPO, '').trim();
        const alcance = sinDestino.match(ALCANCE_VACANTE_ACTUAL);
        const trasAlcance = alcance ? sinDestino.slice(alcance[0].length).replace(/^ +/, '') : sinDestino;
        const prefijo = trasAlcance.match(PREFIJO_OBLIGACION_NIVEL);
        const tieneObligacionPrefijo = Boolean(prefijo) || tieneObligacionSeccion;
        const cuerpo = prefijo ? trasAlcance.slice(prefijo[0].length).trim() : trasAlcance;
        const matchNivel = cuerpo.match(/^(.*?)\b(junior|jr|trainee)\b(.*)$/);
        if (!matchNivel) continue;
        const antesBruto = matchNivel[1].trim();
        const nivel = matchNivel[2];
        const despuesBruto = matchNivel[3].trim();
        const sufijoDeseable = /^(?:(?:es|son|resulta) )?(?:deseables?|opcional(?:es)?)$/;
        const sufijoPosterior = despuesBruto.match(new RegExp(`^(.+?) (?:(?:es|son|resulta) )?(?:${MARCADOR_NIVEL_OBLIGATORIO})$`));
        const tieneObligacionSufijo = SUFIJO_OBLIGACION_COMPLETO.test(despuesBruto) || Boolean(sufijoPosterior);
        if (!permitirNoObligatoria && !tieneObligacionPrefijo && !tieneObligacionSufijo) continue;
        if (permitirNoObligatoria && !tieneObligacionPrefijo && !tieneObligacionSufijo && !sufijoDeseable.test(despuesBruto)) continue;

        const sufijoValidoRol = !despuesBruto || SUFIJO_OBLIGACION_COMPLETO.test(despuesBruto)
            || (permitirNoObligatoria && sufijoDeseable.test(despuesBruto));
        const matchConNivel = antesBruto.match(/^(.*?) ((?:(?:a|de) )?nivel)$/);
        const sujetoBase = (matchConNivel ? matchConNivel[1] : antesBruto).trim();
        const conPalabraNivel = matchConNivel?.[2];

        const palabrasSujetoRol = sujetoBase.replace(PREFIJO_ROL_EN_OFERTA, '').split(' ').filter(Boolean);
        const tieneCapacidadEnSujeto = /\b(?:experiencia|conocimientos?|dominio|manejo)\b/.test(sujetoBase)
            || PREFIJO_CAPACIDAD_EN_OFERTA.test(sujetoBase);
        const palabrasDespues = (sufijoPosterior?.[1] ?? (tieneObligacionPrefijo ? despuesBruto : '')).split(' ').filter(Boolean);
        const rolEnSujeto = !tieneCapacidadEnSujeto && palabrasSujetoRol.some(palabra => NOMBRE_DE_ROL.test(palabra))
            && (sufijoValidoRol || (tieneObligacionPrefijo && /^(?:de|en) [a-z0-9 ]+$/.test(despuesBruto)));
        const rolPosterior = (!antesBruto || PREFIJO_ROL_EN_OFERTA.test(`${antesBruto} `))
            && palabrasDespues.some(palabra => NOMBRE_DE_ROL.test(palabra));
        const seniorityExplicito = SUJETO_SENIORITY.test(antesBruto) && sufijoValidoRol;
        const nivelAisladoObligatorio = antesBruto === '' && (Boolean(alcance) || tieneObligacionPrefijo) && sufijoValidoRol;

        if (seniorityExplicito || nivelAisladoObligatorio || rolEnSujeto || rolPosterior) {
            return { tipo: 'rol' };
        }

        const sujetoTecnico = sujetoBase.replace(PREFIJO_CAPACIDAD_EN_OFERTA, '').trim();
        const clausula = extraerLiteralEnRango(mapaOrigen, cita?.inicio, cita?.fin, sinDestino);
        const sujetoExtraido = sujetoTecnico
            ? extraerLiteralEnRango(mapaOrigen, clausula.inicioNorm, clausula.finNorm, sujetoTecnico).texto
            : 'Nivel de capacidad requerido';
        if (sufijoValidoRol && esTecnologiaCompacta(sujetoTecnico)) {
            const calificacion = conPalabraNivel ? `${conPalabraNivel} ${nivel}` : nivel;
            return {
                tipo: 'tecnica',
                tecnologia: sujetoTecnico,
                calificacion,
                capacidad: `${sujetoTecnico} ${calificacion}`,
                tecnologiaLiteral: sujetoExtraido,
                clausulaLiteral: clausula.texto,
            };
        }

        return {
            tipo: 'ambigua',
            sujeto: sujetoTecnico,
            sujetoLiteral: sujetoExtraido,
            clausulaLiteral: clausula.texto,
        };
    }
    return null;
}

function tecnologiaSinNivelIdentidad(requisitoCrudo) {
    const norm = normalizarIdentidadTecnica(requisitoCrudo);
    const sinPalabraNivel = norm.replace(/ (?:(?:a|de) )?nivel (?:junior|jr|trainee)$/, '');
    if (sinPalabraNivel !== norm) return sinPalabraNivel;
    const directo = norm.match(/^(.+?) (?:junior|jr|trainee)$/)?.[1];
    const baseAlfanum = normalizarTextoComparacion(requisitoCrudo).match(/^(.+?) (?:junior|jr|trainee)$/)?.[1];
    return directo && baseAlfanum && !SUJETO_SENIORITY.test(baseAlfanum) && esTecnologiaCompacta(baseAlfanum)
        ? directo : norm;
}

function tecnologiaSinNivel(requisito) {
    const sinPalabraNivel = requisito.replace(/ (?:(?:a|de) )?nivel (?:junior|jr|trainee)$/, '');
    if (sinPalabraNivel !== requisito) return sinPalabraNivel;
    const directo = requisito.match(/^(.+?) (?:junior|jr|trainee)$/)?.[1];
    return directo && !SUJETO_SENIORITY.test(directo) && esTecnologiaCompacta(directo) ? directo : requisito;
}

function calificacionDeTecnologia(literal, tecnologia, cita) {
    const trasTecnologia = ` ${literal} `.split(` ${tecnologia} `)[1] ?? '';
    const explicita = trasTecnologia.match(CALIFICACION_NIVEL)?.[0];
    if (explicita) return explicita;
    const clasificacion = clasificarClausulaDeNivel(literal, cita ?? { texto: literal, inicio: 0, fin: literal.length },
        undefined, { permitirNoObligatoria: true });
    return clasificacion?.tipo === 'tecnica' && clasificacion.tecnologia === tecnologia ? clasificacion.calificacion : undefined;
}

const SOLO_CONDICION = '(?:solo|solamente|unicamente|exclusivamente)';
const INICIO_RESTRICCION_VETO = `(?:(?:${SOLO_CONDICION} )?si|salvo|excepto|a menos que|siempre que|en caso (?:de|que)|a condicion de que|${SOLO_CONDICION} para(?! el equipo\\b))`;
const RESTRICCION_DE_VETO = new RegExp(` (?:(?:aunque|pero|mientras que) )?(${INICIO_RESTRICCION_VETO}\\b.*)$`);
const SI_AFIRMATIVO_VETO = /(?<![\p{L}\p{M}\p{N}_])(?<!\bs(?:í|i\u0301?)\s+o\s+)s(?:í|i\u0301)(?=\s+(?:es|son)\s+obligatori[oa]s?\b)/giu;
const ROL_DE_VACANTE = '(?:(?:el|este) (?:puesto|rol)|(?:la|esta) vacante) es (?:de|para)';
const CUANDO_VETO = `(?:${SOLO_CONDICION} )?cuando (?=${ROL_DE_VACANTE}\\b)`;
const RESTRICCION_DE_VETO_SEMANTICA = new RegExp(` (?:(?:aunque|pero|mientras que) )?((?:${INICIO_RESTRICCION_VETO}\\b|${CUANDO_VETO}).*)$`);
const INCISO_INDIFERENTE_VETO = new RegExp(`\\bsin importar si\\b[^,]*?(?=,|$| +(?:${INICIO_RESTRICCION_VETO}\\b|${CUANDO_VETO}|o bien se acepta\\b))`, 'gi');
const ROL_VIGENTE_EXPLICITO = /^(?:(?:esta|la) (?:vacante|busqueda)|(?:este|el) (?:puesto|rol)) es (?:de|para) (.+?)(?: (?:y )?no (?:es )?(?:de|para) (.+))?$/;
const ROL_REQUERIDO_POR_CONDICION = new RegExp(`^(?:(?:${SOLO_CONDICION} )?(?:si|cuando) ${ROL_DE_VACANTE}|${SOLO_CONDICION} para) (.+)$`);
const ROL_EXCEPTUADO = /^(?:salvo|excepto) para (.+)$/;

// shortcut: separo predicados reconocibles, no listas ni condiciones adjuntas; amplío sólo con casos verificados.
const SEPARADOR_PREDICADOS_TECNICOS = new RegExp(`${SEPARADOR_EXIGENCIAS.source}| (?:aunque|pero|mientras que) (?!${INICIO_RESTRICCION_VETO}\\b)| (?:y|e) (?=`
    + `es obligatori[oa] |se valora(?:n)? |(?:(?!(?:y|e|o|u) )[a-z0-9]+ ){1,8}`
    + `(?:(?:es|resulta) (?:${MARCADOR_OBLIGATORIO}|deseable|opcional)\\b|(?:usa|utiliza|trabaja|emplea)n? ))`);
const INICIO_VACANTE_AJENA = new RegExp(`^(?:(?:para|en) )?(?:(?:la|el) )?${VACANTE_AJENA.source}`);
const SUJETO_MANEJO_OBLIGATORIO = new RegExp(`^(?:el )?manejo de (.+?) (?:es|resulta) (?:${MARCADOR_OBLIGATORIO})\\b`);
const SUJETO_REQUISITO_OBLIGATORIO = new RegExp(`^(.+?) (?:es|son) (?:un )?requisitos? (?:${MARCADOR_OBLIGATORIO})\\b`);
const TECNOLOGIAS_TRAS_OBLIGACION = /^(?:son obligatori[oa]s|es obligatori[oa] (?:el )?manejo de) (.+)$/;
const REFERENCIA_REQUISITO_CONTIGUO = new RegExp(`^el requisito de (.+?) (?:aplica|rige) (${INICIO_RESTRICCION_VETO}\\b.*)$`);
const INICIO_REFERENCIA_AJENA = /^(?:ejemplos?|citas?|referencias?|anuncio (?:anterior|previo))\b/;
// Marcadores internos no alfanuméricos: preservo los dos delimitadores de las listas numeradas.
const MARCAS_NUMERADAS = { '.': '\uE000', ')': '\uE001' };
const LIMITE_LISTA_HTML = '\n\uE002\n';
const PREFIJO_VINETA = /^([\t\p{Zs}]*[-*+–—\uE000\uE001])[\t\p{Zs}]+/u;
const SALTO_CONTIGUO_VETO = /^[+#\u0300-\u036f]*[\t\p{Zs}*_]*(?:[.!?;]+[\t\p{Zs}*_]*)?(?:(?:\r?\n[\t\p{Zs}]*)+([-*+–—\uE000\uE001])[\t\p{Zs}]+[\t\p{Zs}*_]*|\r?\n[\t\p{Zs}*_]*)?$/u;

function proyectarParrafosDeItems(texto) {
    const partes = [];
    let desde = 0;
    let profundidad = 0;
    const listas = [];
    const etiquetas = /<(\/?)(li|ul|ol)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>|(?:<\/?(?:p|div)(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>\s*)+/gi;
    for (const etiqueta of texto.matchAll(etiquetas)) {
        const anterior = texto.slice(desde, etiqueta.index);
        const [, cierre, tag] = etiqueta;
        if (tag) {
            const nombre = tag.toLowerCase();
            const lista = listas.at(-1);
            // Un hermano o el cierre del contenedor también puede cerrar el ítem.
            if (nombre === 'li') profundidad = (lista?.profundidad ?? 0) + (cierre ? 0 : 1);
            else if (!cierre) listas.push({ nombre, profundidad });
            else if (lista?.nombre === nombre) profundidad = listas.pop().profundidad;
            partes.push(anterior, etiqueta[0]);
        } else if (profundidad) {
            // Los párrafos del ítem delimitan cláusulas, no listas o bloques nuevos.
            partes.push(anterior.trimEnd(), '\n');
        } else {
            partes.push(anterior, etiqueta[0]);
        }
        desde = etiqueta.index + etiqueta[0].length;
    }
    partes.push(texto.slice(desde));
    return partes.join('');
}

function proyectarFormatoDeVeto(texto) {
    if (typeof texto !== 'string') return texto;
    const fuente = proyectarParrafosDeItems(texto.replace(/[\uE000-\uE002]/gu, ' ')
        .replace(/<\/?(?:b|strong|em|i|span|code)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi, ''))
        .replace(/^([\t\p{Zs}]*)•(?=[\t\p{Zs}])/gmu, '$1-')
        .replace(/^([\t\p{Zs}]*)\d+([.)])(?=[\t\p{Zs}])/gmu, (_, sangria, delimitador) => sangria + MARCAS_NUMERADAS[delimitador]);
    const partes = [];
    let desde = 0;
    let itemAbierto = false;
    let itemCerrado = false;
    for (const etiqueta of fuente.matchAll(/<(\/?)(ul|ol|li)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
        const [, cierre, nombre] = etiqueta;
        const item = nombre.toLowerCase() === 'li';
        const entrada = item && !cierre;
        let contenido = fuente.slice(desde, etiqueta.index);
        if (itemAbierto) contenido = contenido.trimStart();
        if (item && cierre) contenido = contenido.trimEnd();
        // Sólo hermanos de una misma lista pierden el espacio de indentación HTML.
        if (!itemCerrado || contenido.trim()) partes.push(contenido);
        if (!item || (itemCerrado && (!entrada || contenido.trim()))) partes.push(LIMITE_LISTA_HTML);
        if (entrada) partes.push('\n- ');
        itemAbierto = entrada;
        itemCerrado = item && Boolean(cierre);
        desde = etiqueta.index + etiqueta[0].length;
    }
    if (itemCerrado) partes.push(LIMITE_LISTA_HTML);
    partes.push(fuente.slice(desde));
    return partes.join('');
}

function rangosDeComillas(texto, bloquesCitados) {
    const vista = [];
    let desde = 0;
    for (const [inicio, fin] of bloquesCitados) {
        if (fin <= desde) continue;
        vista.push(texto.slice(desde, inicio), ' '.repeat(fin - Math.max(inicio, desde)));
        desde = fin;
    }
    vista.push(texto.slice(desde));
    // Las comillas de una cita en bloque no alteran la atribución fuera de ese bloque.
    return Array.from(vista.join('').matchAll(/«[^»]*(?:»|$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|"[^"]*(?:"|$)|`[^`]*(?:`|$)|(?<![\p{L}\p{N}])'[^']*(?:'|$)/gu),
        cita => [cita.index, cita.index + cita[0].length]);
}

function enunciadosEntreComillas(texto, comillas) {
    return comillas.filter(([inicio, fin]) => {
        if (!/[»”’"'`]$/.test(texto.slice(fin - 1, fin))) return false;
        if (/[.!?;]/.test(texto[fin - 2] ?? '')) return true;
        const prefijo = texto.slice(texto.lastIndexOf('\n', inicio - 1) + 1, inicio);
        // Distingo un requisito citado al inicio de un nombre o inciso entrecomillado.
        return /^[\t\p{Zs}]*$/u.test(prefijo)
            && PATRON_OBLIGACION_EXPLICITA.test(normalizarTextoComparacion(texto.slice(inicio, fin)));
    });
}

function separarCierresDeCita(texto, enunciados) {
    let desde = 0;
    const partes = [];
    for (const [, fin] of enunciados) {
        if (!/^[\t\p{Zs}]*(?:[-–—][\t\p{Zs}]+)?[\p{L}\p{N}]/u.test(texto.slice(fin))) continue;
        // En la vista del parser el cierre separa cláusulas sin cambiar los rangos del original.
        partes.push(texto.slice(desde, fin - 1), '\n');
        desde = fin;
    }
    return partes.length ? partes.join('') + texto.slice(desde) : texto;
}

const ETIQUETA_CITA_HTML = /<\/?(q|blockquote)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;

function proyectarOrigenDeCitas(texto) {
    const citasHtml = rangosDeCitasHtml(texto);
    const citasMarkdown = Array.from(texto.matchAll(/^[\t ]*>[^\r\n]*/gm), linea => [linea.index, linea.index + linea[0].length]);
    const bloques = [...citasHtml, ...citasMarkdown].sort(([a], [b]) => a - b);
    const comillas = rangosDeComillas(texto, bloques);
    const enunciados = enunciadosEntreComillas(texto, comillas);
    const autonomas = new Set();
    let desde = 0;
    const partes = [];
    for (const rango of citasHtml) {
        const [inicio, fin] = rango;
        const anterior = texto.slice(texto.lastIndexOf('\n', inicio - 1) + 1, inicio).trim();
        const despues = texto.slice(fin);
        const crudo = texto.slice(inicio, fin);
        const inline = /^<q\b/i.test(crudo);
        // Una palabra funcional en minúscula puede continuar la frase; no absorbo un nuevo enunciado capitalizado.
        const continuacion = /^[\t\p{Zs}]*(?:es|son|y|e|o|u|ni|que)\b/u.test(despues);
        const terminaEnunciado = /[.!?;]\s*<\/q\s*>$/i.test(crudo);
        const autonoma = !inline || ((!anterior || /[.!?;:]$/.test(anterior)) && (terminaEnunciado || !continuacion));
        if (autonoma) autonomas.add(rango);
        let proyectado = crudo.replace(ETIQUETA_CITA_HTML, (tag, nombre) => nombre.toLowerCase() === 'blockquote'
            ? ' '.repeat(tag.length - 1) + '\n' : ' '.repeat(tag.length));
        // El bloque delimita por estructura; un inciso en línea conserva su contexto.
        if (inline && !autonoma) proyectado = proyectado.replace(/[.!?;:\r\n]/g, ' ');
        else if (inline && /<\/q\s*>$/i.test(crudo) && /^[\t\p{Zs}]*(?:[-–—][\t\p{Zs}]+)?[\p{L}\p{N}]/u.test(despues)) {
            proyectado = proyectado.slice(0, -1) + '\n';
        }
        partes.push(texto.slice(desde, inicio), proyectado);
        desde = fin;
    }
    partes.push(texto.slice(desde));
    const fuente = partes.join('');
    return { fuente, vista: separarCierresDeCita(fuente, enunciados), citasHtml, citasMarkdown, comillas, enunciados, autonomas,
        rangosCitados: bloques.concat(comillas), bloques };
}

function fuenteAcademicaPropia(descripcion) {
    const proyectada = proyectarOrigenDeCitas(normalizarBloquesDeOrigen(descripcion));
    if (!proyectada.bloques.length) return descripcion;
    const { vista, bloques, autonomas } = proyectada;
    let desde = 0;
    let propia = '';
    for (const rango of bloques) {
        const [inicio, fin] = rango;
        if (fin <= desde) continue;
        propia += vista.slice(desde, inicio);
        propia += vista.slice(Math.max(inicio, desde), fin).replace(/[^\r\n]/g, ' ');
        if (proyectada.citasHtml.includes(rango) && !autonomas.has(rango)) propia += '«»';
        desde = fin;
    }
    return propia + vista.slice(desde);
}

function tramosDeVetoConOrigen(clausulas, { texto, chars }, citasHtml, comillas, paraSuficiencia = false) {
    let indiceComillas = 0;
    let indiceHtml = 0;
    let alcanceAjeno = false;
    let finLineaVigente = -1;
    let lineaListaAjena = -1;
    let equipoSeccion;
    const tramos = [];
    for (const cita of clausulas) {
        const inicioCrudo = chars[cita.inicio]?.inicio;
        const finCrudo = chars[cita.fin - 1]?.fin;
        if (inicioCrudo === undefined || finCrudo === undefined) continue;
        const literal = literalClausula(cita);
        while (comillas[indiceComillas] && comillas[indiceComillas][1] <= inicioCrudo) indiceComillas++;
        const citaCruda = comillas[indiceComillas];
        const inicioLinea = texto.lastIndexOf('\n', inicioCrudo - 1) + 1;
        const saltoDeLinea = texto.indexOf('\n', finCrudo);
        const finLinea = saltoDeLinea < 0 ? texto.length : saltoDeLinea;
        const prefijoCrudo = texto.slice(inicioLinea, inicioCrudo);
        const citaMarkdown = /^[\t ]*>/.test(prefijoCrudo);
        while (citasHtml[indiceHtml] && citasHtml[indiceHtml][1] <= inicioCrudo) indiceHtml++;
        const citaHtml = citasHtml[indiceHtml];
        const bajoCitaHtml = Boolean(citaHtml && citaHtml[0] <= inicioCrudo);
        const entreComillas = Boolean(citaCruda && citaCruda[0] < inicioCrudo);
        const atribuida = citaMarkdown || bajoCitaHtml || entreComillas;
        const atribuidaCompleta = citaMarkdown || (bajoCitaHtml && finCrudo <= citaHtml[1])
            || (entreComillas && finCrudo <= citaCruda[1]);
        const alInicioDeLinea = /^[\t \r]*[-*–—]?[\t ]*$/.test(prefijoCrudo);
        const encabezadoAutonomo = alInicioDeLinea && /^[\t ]*:?[\t \r]*$/.test(texto.slice(finCrudo, finLinea));
        const prefijoActual = literal.match(ALCANCE_VACANTE_ACTUAL)?.[0];
        const encabezadoActual = encabezadoAutonomo && prefijoActual === literal;
        const encabezadoDeReferencia = encabezadoAutonomo && INICIO_REFERENCIA_AJENA.test(literal);
        const vineta = prefijoCrudo.match(PREFIJO_VINETA)?.[1];
        if (!atribuida) {
            // El párrafo base retoma el aviso al salir de la lista de otra vacante.
            if (paraSuficiencia && alcanceAjeno && vineta) lineaListaAjena = inicioLinea;
            const fueraDeLista = lineaListaAjena >= 0 && inicioLinea > lineaListaAjena && inicioCrudo === inicioLinea;
            if (encabezadoActual || (paraSuficiencia && prefijoActual) || fueraDeLista) {
                lineaListaAjena = -1;
                alcanceAjeno = false;
                equipoSeccion = undefined;
            } else if (esEncabezadoDeOtraVacante(cita, literal) || encabezadoDeReferencia) {
                alcanceAjeno = true;
                finLineaVigente = -1;
                lineaListaAjena = -1;
                equipoSeccion = undefined;
            }
            if (cita.encabezadoEquipo) equipoSeccion = cita.encabezadoEquipo;
        }
        if (!esEncabezadoDeOferta(cita) && !encabezadoActual && !encabezadoDeReferencia) {
            // La coma limita el alcance al tramo; los dos puntos abarcan la línea, no el bloque.
            const prefijoPropio = !atribuida && /\b(?:para|en) (?:esta|este)\b/.test(prefijoActual ?? '');
            if (prefijoPropio && alInicioDeLinea) {
                const finPrefijo = chars[cita.inicio + prefijoActual.length - 1]?.fin;
                if (finPrefijo !== undefined && /^[\t\p{Zs}]*:/u.test(texto.slice(finPrefijo, finCrudo))) finLineaVigente = finLinea;
            }
            const alcancePropio = !atribuida && (prefijoPropio || inicioCrudo < finLineaVigente);
            tramos.push({ cita, alcanceAjeno: alcanceAjeno && !alcancePropio, equipoSeccion: alcancePropio ? undefined : equipoSeccion,
                atribuida, atribuidaCompleta, inicioCrudo, finCrudo, vineta });
        }
    }
    return tramos;
}

function restriccionContiguaDelRequisito(tramo, siguiente, equiposVacante, mapaOrigen) {
    if (!siguiente || siguiente.atribuida || !tramoDeVacanteActual(siguiente, equiposVacante)
        || tramo.equipoSeccion !== siguiente.equipoSeccion) return null;
    const salto = mapaOrigen.texto.slice(tramo.finCrudo, siguiente.inicioCrudo);
    const formato = salto.match(SALTO_CONTIGUO_VETO);
    if (!formato || !/[.!?;\n]/.test(salto)) return null;
    if (formato[1] && (!tramo.vineta || tramo.vineta !== siguiente.vineta)) return null;
    const { cita } = siguiente;
    const crudo = extraerLiteralEnRango(mapaOrigen, cita.inicio, cita.fin, literalClausula(cita)).texto;
    const identidad = normalizarIdentidadTecnica(crudo);
    const [, tecnologia, restriccion] = identidad.match(REFERENCIA_REQUISITO_CONTIGUO) ?? [];
    if (tecnologia) return { tecnologia, restriccion };
    return /^(?:(?:but|however) )?(?:(?:only )?if|unless)\b/.test(identidad) ? { condicionEnIngles: true } : null;
}

function rangosDeCitaTecnica(mapaOrigen, cita, identidad) {
    const fuente = ` ${mapaOrigen.origenTexto} `;
    const buscado = ` ${cita} `;
    const rangos = [];
    for (let inicio = fuente.indexOf(buscado); inicio >= 0; inicio = fuente.indexOf(buscado, inicio + 1)) {
        const fin = inicio + cita.length;
        const literal = extraerLiteralEnRango(mapaOrigen, inicio, fin, cita).texto;
        if (normalizarIdentidadTecnica(literal) === identidad) rangos.push([inicio, fin]);
    }
    return rangos;
}

function tramoPropioParaCita(tramo, equipos, evidencia) {
    return !tramo.atribuida && tramoDeVacanteActual(tramo, equipos)
        && fragmentoDeVacanteActual(literalClausula(tramo.cita), equipos, evidencia);
}

function solapaCita(rangos, inicio, fin) {
    return rangos.some(([abre, cierra]) => inicio < cierra && fin > abre);
}

function ocurrenciasPropias(rangos, { mapa, tramos, equipos, rangosCitados }, evidencia) {
    return rangos.flatMap(rango => {
        const [desde, hasta] = rango;
        const inicio = mapa.chars[desde]?.inicio;
        const fin = mapa.chars[hasta - 1]?.fin;
        if (inicio === undefined || fin === undefined || solapaCita(rangosCitados, inicio, fin)) return [];
        const cubiertos = tramos.filter(tramo => desde < tramo.cita.fin && hasta > tramo.cita.inicio);
        if (!cubiertos.length || desde < cubiertos[0].cita.inicio || hasta > cubiertos.at(-1).cita.fin
            || cubiertos.some(tramo => !tramoPropioParaCita(tramo, equipos, evidencia))) return [];
        return [{ rango, cubiertos }];
    });
}

function origenDeCita(contexto, evidencia, identidad) {
    const rangos = rangosDeCitaTecnica(contexto.mapa, evidencia, identidad);
    return { rangos, propias: ocurrenciasPropias(rangos, contexto, evidencia) };
}

function soloOrigenAjenoConfirmado(rangos, { mapa, tramos, rangosCitados, equipos }, completo = false) {
    // Un equipo sin identificar deja una duda, pero no convierte la exigencia en cita ajena.
    const coincide = completo ? (desde, hasta, abre, cierra) => desde >= abre && hasta <= cierra
        : (desde, hasta, abre, cierra) => desde < cierra && hasta > abre;
    return rangos.length > 0 && rangos.every(([desde, hasta]) =>
        rangosCitados.some(([abre, cierra]) => coincide(mapa.chars[desde].inicio, mapa.chars[hasta - 1].fin, abre, cierra))
        || tramos.some(tramo => coincide(desde, hasta, tramo.cita.inicio, tramo.cita.fin)
            && (tramo.atribuida || tramo.alcanceAjeno || VACANTE_AJENA.test(literalClausula(tramo.cita))
                || (tramo.equipoSeccion && equipos.size === 1 && !equipos.has(tramo.equipoSeccion)))));
}

function citaMencionaIdentidad(cita, identidad, mapaOrigen) {
    const crudo = extraerLiteralEnRango(mapaOrigen, cita.inicio, cita.fin, literalClausula(cita)).texto;
    return contieneTokenNormalizado(normalizarIdentidadTecnica(crudo), identidad);
}

function equiposDeclaradosDeVacante(tramos) {
    return new Set(tramos.filter(({ alcanceAjeno, equipoSeccion, atribuida }) => !alcanceAjeno && !equipoSeccion && !atribuida)
        .map(({ cita }) => literalClausula(cita).match(/^la vacante corresponde al equipo (.+)$/)?.[1]).filter(Boolean));
}

function rolVigenteParaVeto(tramos, equiposVacante) {
    let nombre;
    const descartados = new Set();
    const ambiguo = /\b(?:y|e|o|u|ni|no|tambien|salvo|excepto|si)\b/;
    for (const tramo of tramos) {
        if (tramo.atribuida || !tramoDeVacanteActual(tramo, equiposVacante)) continue;
        const declaracion = literalClausula(tramo.cita);
        if (VACANTE_AJENA.test(declaracion) || !aplicaAlEquipoDeLaVacante(declaracion, equiposVacante)) continue;
        const [, rol, descartado] = declaracion.match(ROL_VIGENTE_EXPLICITO) ?? [];
        if (!rol) continue;
        if (ambiguo.test(rol) || (nombre && nombre !== rol)) return null;
        nombre = rol;
        if (descartado && !ambiguo.test(descartado)) descartados.add(descartado);
    }
    return nombre && !descartados.has(nombre) ? { nombre, descartados } : null;
}

function restriccionDeVetoAcreditada(restriccion, rolVigente) {
    if (!rolVigente) return false;
    const exigido = restriccion.match(ROL_REQUERIDO_POR_CONDICION)?.[1];
    if (exigido) return rolVigente.nombre === exigido;
    const excepcion = restriccion.match(ROL_EXCEPTUADO)?.[1];
    // Un rótulo diferente no descarta por sí solo una excepción.
    return Boolean(excepcion && rolVigente.descartados.has(excepcion));
}

const PREDICADO_OBLIGATORIO_NEGADO = /\b(?:no|tampoco) (?:es|son|resultan?) (?:obligatori[oa]s?|excluyentes?|requerid[oa]s?)\b/i;

function obligacionAntesDeNegacion(fragmento, mapa, inicio, fin, identidadReq) {
    const { texto: crudo } = extraerLiteralEnRango(mapa, inicio, fin, fragmento);
    for (const pausa of crudo.matchAll(/,\s*(?:y|e)\s+/gi)) {
        const anterior = normalizarTextoComparacion(crudo.slice(0, pausa.index));
        const posterior = crudo.slice(pausa.index + pausa[0].length).replace(/\s+/g, ' ');
        const negacion = posterior.match(PREDICADO_OBLIGATORIO_NEGADO);
        if (!negacion || !fragmento.startsWith(`${anterior} `) || !PATRON_OBLIGACION_EXPLICITA.test(anterior)
            || PREDICADO_OBLIGATORIO_NEGADO.test(anterior)) continue;
        const sujeto = posterior.slice(0, negacion.index).trim();
        const negados = integrantesDeRequisito(sujeto).map(normalizarCapacidad);
        // Sólo separo predicados cuando la negación no incluye al requisito ni a sus integrantes.
        const evaluados = [identidadReq, ...integrantesDeRequisito(identidadReq).map(normalizarCapacidad)];
        if (negados.length && !evaluados.some(nombre => negados.includes(nombre))) return anterior;
    }
    return '';
}

function pruebaObligacionDeOferta(requisito, identidadReq, evidencia, identidadEvidencia, tramos, equiposVacante, mapaOrigen,
    origenVerificado) {
    if (!contieneTokenNormalizado(identidadEvidencia, identidadReq)) return null;
    const rangos = origenVerificado?.rangos ?? rangosDeCitaTecnica(mapaOrigen, evidencia, identidadEvidencia)
        .filter(([desde, hasta]) => !solapaCita(origenVerificado?.rangosCitados ?? [], mapaOrigen.chars[desde].inicio, mapaOrigen.chars[hasta - 1].fin));
    if (!rangos.length) return null;
    const base = tecnologiaSinNivel(identidadReq);
    const requiereConfirmarVersion = origenVerificado?.requiereConfirmarVersion;
    const [equipoActual] = equiposVacante;
    const esOtroEquipo = destino => equiposVacante.size !== 1 || !destino.startsWith(`${equipoActual} `);
    let rolVigente;
    for (const [indice, tramo] of tramos.entries()) {
        if (tramo.atribuidaCompleta || !tramoDeVacanteActual(tramo, equiposVacante)) continue;
        const { cita } = tramo;
        if (!aplicaAlRequisito(cita, requisito)) continue;
        const continuacion = restriccionContiguaDelRequisito(tramo, tramos[indice + 1], equiposVacante, mapaOrigen);
        const literal = literalClausula(cita);
        if (cita.texto === `deseable ${literal}`) continue;
        const encabezado = cita.texto === `obligatorio ${literal}`;
        // Una lista regida por «el manejo de» pertenece al mismo sujeto, hasta su marcador.
        const finSujeto = literal.match(SUJETO_MANEJO_OBLIGATORIO)?.[0].length ?? 0;
        const fragmentos = literal.slice(finSujeto).split(SEPARADOR_PREDICADOS_TECNICOS);
        fragmentos[0] = literal.slice(0, finSujeto) + fragmentos[0];
        let cursor = 0;
        const origenMixto = cita.oracionMixta ?? '';
        let vacanteAjena = INICIO_VACANTE_AJENA.test(origenMixto);
        const equipoMixto = origenMixto.match(INICIO_ALCANCE_EQUIPO)?.[1];
        let equipoAjeno = Boolean(equipoMixto && esOtroEquipo(equipoMixto));
        for (let fragmento of fragmentos) {
            const posicion = literal.indexOf(fragmento, cursor);
            cursor = posicion + fragmento.length;
            // Un alcance explícito al inicio sigue vigente para los predicados coordinados.
            if (INICIO_VACANTE_AJENA.test(fragmento)) vacanteAjena = true;
            else if (ALCANCE_VACANTE_ACTUAL.test(fragmento)) {
                vacanteAjena = false;
                equipoAjeno = false;
            }
            const equipo = fragmento.match(INICIO_ALCANCE_EQUIPO)?.[1];
            if (equipo) equipoAjeno = esOtroEquipo(equipo);
            if (vacanteAjena || equipoAjeno) continue;
            const inicio = cita.inicio + posicion;
            if (origenVerificado?.contrasteDeseable && PREDICADO_OBLIGATORIO_NEGADO.test(fragmento)) {
                fragmento = obligacionAntesDeNegacion(fragmento, mapaOrigen, inicio, cita.inicio + cursor, identidadReq);
                if (!fragmento) continue;
            }
            const fin = inicio + fragmento.length;
            const citaCorta = rangos.some(([desde, hasta]) => desde >= inicio && hasta <= fin);
            const citaAlcanzaRequisito = citaCorta || rangos.some(([desde, hasta]) => {
                const inicioComun = Math.max(desde, inicio);
                const finComun = Math.min(hasta, fin);
                if (inicioComun >= finComun) return false;
                const normalizada = mapaOrigen.origenTexto.slice(inicioComun, finComun);
                const interseccion = extraerLiteralEnRango(mapaOrigen, inicioComun, finComun, normalizada).texto;
                return contieneTokenNormalizado(normalizarIdentidadTecnica(interseccion), identidadReq);
            });
            if (!citaAlcanzaRequisito || !fragmentoDeVacanteActual(fragmento, equiposVacante, requisito) || esDecorativa(fragmento)
                || noObligatoriaEnOferta({ texto: fragmento })) continue;
            const propio = condicionDelEquipoActual(fragmento, equiposVacante, requisito).replace(ALCANCE_VACANTE_ACTUAL, '').trim();
            if (!propio) continue;
            const literalPropio = extraerLiteralEnRango(mapaOrigen, fin - propio.length, fin, propio);
            const crudo = literalPropio.texto;
            let aliasDeclarado;
            // La vista del predicado no cambia la cita, la procedencia ni los offsets de versión.
            const sinAfirmativo = crudo.replace(SI_AFIRMATIVO_VETO, ' ');
            const predicado = /\bsin\s+importar\s+si\b/i.test(sinAfirmativo)
                ? sinAfirmativo.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').replace(INCISO_INDIFERENTE_VETO, ' ')
                : sinAfirmativo;
            const identidad = normalizarIdentidadTecnica(predicado.replace(/\b(Active Directory) \(AD\)/gi, (_, nombre) => {
                aliasDeclarado = identidadReq === 'ad' ? 'active directory' : base === 'active directory' ? 'ad' : undefined;
                return identidadReq === 'ad' ? 'AD' : nombre;
            }));
            const restriccion = identidad.match(predicado === crudo ? RESTRICCION_DE_VETO : RESTRICCION_DE_VETO_SEMANTICA);
            const aplicaAlRol = (...sujetosVersionados) => {
                const contigua = continuacion && [identidadReq, base, aliasDeclarado, ...sujetosVersionados].includes(continuacion.tecnologia)
                    ? continuacion.restriccion : null;
                if (!restriccion && !contigua) return true;
                if (rolVigente === undefined) rolVigente = rolVigenteParaVeto(tramos, equiposVacante);
                return (!restriccion || restriccionDeVetoAcreditada(restriccion[1], rolVigente))
                    && (!contigua || restriccionDeVetoAcreditada(contigua, rolVigente));
            };
            const identidadAplicable = restriccion ? identidad.slice(0, restriccion.index) : identidad;
            const calificacion = calificacionDeTecnologia(identidadAplicable, base);
            const capacidad = calificacion && base === identidadReq ? `${identidadReq} ${calificacion}` : identidadReq;
            const sujetoAplicable = requiereConfirmarVersion
                ? identidadAplicable.replace(/^para este requisito (?=(?:se )?(?:requiere|exige|necesita)\b)/, '')
                : identidadAplicable;
            const condicion = sujetoAplicable.replace(/^(es obligatori[oa]|(?:se )?(?:requiere|exige|necesita)n?) (?:utilizar|usar) /, '$1 ');
            const tecnologiasExigidas = condicion.match(SUJETO_MANEJO_OBLIGATORIO)?.[1]
                ?? condicion.match(SUJETO_REQUISITO_OBLIGATORIO)?.[1]
                ?? condicion.match(TECNOLOGIAS_TRAS_OBLIGACION)?.[1];
            const exige = sujeto => predicadoExigeRequisito(condicion, sujeto, Boolean(calificacion), requiereConfirmarVersion ? undefined : predicado)
                || (!requiereConfirmarVersion && !continuacion?.condicionEnIngles && condicion.startsWith(`${sujeto} `)
                    && SUFIJO_INGLES_OBLIGATORIO.test(condicion.slice(sujeto.length)))
                || (tecnologiasExigidas && predicadoExigeRequisito(`obligatorio ${tecnologiasExigidas}`, sujeto, Boolean(calificacion)))
                || (encabezado && predicadoExigeRequisito(`obligatorio ${condicion}`, sujeto, Boolean(calificacion)));
            if (requiereConfirmarVersion) {
                const { inicioCrudo } = literalPropio;
                if (inicioCrudo === undefined) continue;
                for (const token of crudo.matchAll(VERSION_LITERAL)) {
                    const finVersion = token.index + token[0].length;
                    const resto = crudo.slice(finVersion);
                    const inciso = resto.match(INCISO_LTS_VERSION)?.[0] ?? '';
                    const antes = normalizarIdentidadTecnica(crudo.slice(0, token.index));
                    if (!` ${antes}`.endsWith(` ${capacidad}`) || esSufijoDePorcentaje(resto)
                        || solapaCita(origenVerificado.rangosCitados, inicioCrudo + token.index, inicioCrudo + finVersion + inciso.length)) continue;
                    const sujetoVersionado = `${capacidad} ${normalizarIdentidadTecnica(token[0])}`;
                    const sujeto = inciso ? `${sujetoVersionado} ${normalizarIdentidadTecnica(inciso)}` : sujetoVersionado;
                    const referencias = [sujeto, normalizarIdentidadTecnica(`${capacidad} ${token[1]}`),
                        normalizarIdentidadTecnica(`${capacidad} v${token[1]}`)];
                    if (exige(sujeto) && aplicaAlRol(...referencias) && requiereConfirmarVersion(token[1])) return crudo;
                }
            } else if (exige(capacidad) && aplicaAlRol()) {
                return origenVerificado?.devolverPredicadoLiteral ? crudo : citaCorta ? evidencia : fragmento;
            }
        }
    }
    return null;
}

function citaAcreditadaEnPerfil(perfil, hechos, evidenciaCruda) {
    const textos = hechos.filter(texto => typeof texto === 'string');
    const identidadEvidencia = evidenciaCruda ? normalizarIdentidadTecnica(evidenciaCruda) : null;
    return textos.some(texto => contieneTokenNormalizado(normalizarTextoComparacion(texto), perfil)
        && (!identidadEvidencia || contieneTokenNormalizado(normalizarIdentidadTecnica(texto), identidadEvidencia)))
        && textos.some(texto => extraerClausulasConContexto(proyectarOrigenDeCitas(normalizarBloquesDeOrigen(texto)).vista).includes(perfil))
        && !/\b(?:no|sin|nunca|not|never|ningun[oa]?|carezco|aspiro|pendiente)\b/.test(perfil)
        && !PATRON_OPCIONAL_EVIDENCIA.test(perfil);
}

const MODIFICADOR_ACTUAL = '(?:(?:actualmente|hoy|en la actualidad) )?';
const VERBO_CAPACIDAD_ACTUAL = '(?:domino|manejo|uso|utilizo|conozco|aplico|acredito|confirmo|tengo|poseo)';
const VERBO_TRABAJO_ACTUAL = '(?:trabajo como|desarrollo (?:junior|jr|trainee)|(?:trabajo|desarrollo|programo)(?: (?:web|backend|frontend|full stack|aplicaciones|proyectos|sistemas|software|soluciones|apis))? (?:con|en))';
const SUSTANTIVO_CAPACIDAD_ACTUAL = '(?:(?:tengo|cuento con|poseo) )?(?:experiencia(?: practica| laboral| profesional)? (?:en|con)|conocimientos?(?: practicos?| tecnicos?)? (?:en|de|con)|dominio (?:de|en)|manejo (?:de|en)|uso (?:de|practico de))';
const ROL_CAPACIDAD_ACTUAL = 'soy (?:[a-z0-9]+ ){1,4}(?:con|en)';
const INGLES_ACTUAL = '(?:(?:i )?(?:use|work with|know|have experience (?:with|in))|experience (?:with|in)|proficient in|working knowledge of)';
const PREFIJO_CAPACIDAD_ACTUAL = new RegExp(`^${MODIFICADOR_ACTUAL}(?:${VERBO_CAPACIDAD_ACTUAL}|${VERBO_TRABAJO_ACTUAL}|${SUSTANTIVO_CAPACIDAD_ACTUAL}|${ROL_CAPACIDAD_ACTUAL}|cuento con|${INGLES_ACTUAL})$`);
const PREFIJO_CONOCIMIENTO_BASICO = /^tengo conocimientos? basic[oa]s? (?:de|en|con)$/;
const CONECTOR_PROSPECTIVO_NO_USO = 'que|quien|quienes|cual|cuales|cuyo|cuya|cuyos|cuyas|donde|adonde|por|a|hacia|hasta';
const TERMINO_PROSPECTIVO_NO_USO = 'manana|luego|pronto|despues|proximamente|pendiente|pendientes|planead[oa]s?|planificad[oa]s?|previst[oa]s?|proyectad[oa]s?|programad[oa]s?|proxim[oa]s?|futur[oa]s?|siguiente|siguientes|venider[oa]s?|posibles?|potenciales?|eventual(?:es)?|hipotetic[oa]s?|fictici[oa]s?|tentativ[oa]s?|todavia|aun|jamas|semestre|cuatrimestre|trimestre';
const INTENCION_O_FUTURO_NO_USO = 'empezar|iniciar|comenzar|arrancar|estrenar|estudiar|aprender|cursar|practicar|entrenar|ensayar|preparar|definir|hacer|realizar|voy|vas|va|vamos|van|ire|iras|ira|iremos|iran|quiero|pienso|planeo|espero|busco|aspiro|deseo|intento|pretendo|necesito|debo|(?:empez|inici|comenz|arranc|us|utiliz|trabaj|desarroll|program|aplic|aprend|estudi|curs|practic|realiz|constru|implement|cre|lanz)(?:are|ere|ire|aras|eras|iras|ara|era|ira|aremos|eremos|iremos|aran|eran|iran|aria|eria|iria)|(?:h|tend|pond|vend|pod|sab|querr)(?:are|ere|ire|re|ras|ra|remos|ran|ria)';
const PALABRA_NO_USO = `en|para|con|desde|durante|hace|segun|como|pero|aunque|si|cuando|mientras|y|e|o|u|ni|sin|no|ejemplo|ejemplos|muestra|plantilla|curso|cursos|temario|simulacion|hipotesis|cv|curriculum|lista|teoria|borrador|referencia|tercero|terceros|ajeno|ajena|objetivo|meta|${CONECTOR_PROSPECTIVO_NO_USO}|${TERMINO_PROSPECTIVO_NO_USO}|${INTENCION_O_FUTURO_NO_USO}`;
const MODIFICADOR_DOMINIO = `(?: (?:(?:de|del|para) )?(?!(?:${PALABRA_NO_USO})\\b)[a-z0-9]+){0,4}`;
const VERBO_RELATIVO_PRESENTE = 'mantengo|mantenemos|desarrollo|desarrollamos|programo|programamos|construyo|construimos|creo|creamos|implemento|implementamos|escribo|escribimos|diseno|disenamos|integro|integramos|automatizo|automatizamos|gestiono|gestionamos|opero|operamos|administro|administramos|despliego|desplegamos|pruebo|probamos|testeo|testeamos|uso|usamos|utilizo|utilizamos|aplico|aplicamos|trabajo|trabajamos|colaboro|colaboramos|participo|participamos|atiendo|atendemos|resuelvo|resolvemos|lidero|lideramos|ejecuto|ejecutamos|corro|corremos|llevo|llevamos|sostengo|sostenemos|actualizo|actualizamos|mejoro|mejoramos|optimizo|optimizamos|publico|publicamos';
const MODIFICADOR_OBJETO_RELATIVO = `(?: (?:(?:de|del|para|en|con) )?(?:(?:el|la|los|las|un|una|mis?|nuestros?) )?(?!(?:${PALABRA_NO_USO})\\b)[a-z0-9]+){0,4}`;
const CLAUSULA_RELATIVA_ACTUAL = `(?:(?:que|donde|en (?:el|la|los|las) que|en donde) (?:(?:actualmente|hoy|ya) )?(?:${VERBO_RELATIVO_PRESENTE})${MODIFICADOR_OBJETO_RELATIVO})`;
const cantidadTiempo = (numeral = '[0-9]+') => `(?:(?:mas de |casi |alrededor de |aproximadamente )?(?:${numeral}|un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|quince|veinte|medio|media|varios|varias|algunos|algunas|pocos|pocas))`;
const CANTIDAD_TIEMPO = cantidadTiempo();
const UNIDAD_TIEMPO = '(?:dias?|semanas?|mes|meses|ano|anos)';
const prefijoExperiencia = cantidad => new RegExp(`^${MODIFICADOR_ACTUAL}(?:tengo|cuento con|poseo) (${cantidad}) ${UNIDAD_TIEMPO} de experiencia(?: practica| laboral| profesional)? (?:en|con)(?= |$)`);
const PREFIJO_EXPERIENCIA_CUANTIFICADA = prefijoExperiencia(CANTIDAD_TIEMPO);
const PREFIJO_EXPERIENCIA_LITERAL = prefijoExperiencia(cantidadTiempo('[0-9]+(?:[.,][0-9]+)?'));
const FECHA_INICIO = '(?:(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)(?: de)? )?(?:19|20)[0-9]{2}';
const UNIDAD_COMPLEMENTO_ACTUAL = [
    'confirmad[oa]|acreditad[oa]|actualmente|hoy|a diario|cotidianamente|en el dia a dia|en la actualidad',
    `en (?:(?:mis?|el|la|los|las|un|una|unos|unas) )?(?:proyectos?|produccion|aplicaciones?|desarrollo|trabajo|equipo|equipos|entornos?|apis?|sistemas?|frontend|backend|full stack|software|servicios?|empresas?|clientes?|plataformas?|sitios?|paginas?|productos?|herramientas?)${MODIFICADOR_DOMINIO}(?: ${CLAUSULA_RELATIVA_ACTUAL})?`,
    `para (?:desarrollar|construir|mantener|crear|implementar|escribir|automatizar|integrar|gestionar|disenar) (?:(?:el|la|los|las|un|una|mis?|nuestros?) )?(?!(?:${PALABRA_NO_USO})\\b)[a-z0-9]+${MODIFICADOR_DOMINIO}`,
    `con (?:proyectos?|aplicaciones?|experiencia|entregas?|clientes?|equipos?)${MODIFICADOR_DOMINIO}(?: ${CLAUSULA_RELATIVA_ACTUAL})?`,
    `(?:desde (?:hace ${CANTIDAD_TIEMPO} ${UNIDAD_TIEMPO}|${FECHA_INICIO})|(?:durante|hace) ${CANTIDAD_TIEMPO} ${UNIDAD_TIEMPO})`,
    'para desarrollo(?: (?:web|backend|frontend|full stack|de software))?',
].join('|');
const COMPLEMENTO_USO_ACTUAL = new RegExp(`^(?:${UNIDAD_COMPLEMENTO_ACTUAL})(?: (?:${UNIDAD_COMPLEMENTO_ACTUAL})){0,2}$`);
const NIVEL_DOMINIO = /\ba nivel (?:basico|intermedio|avanzado|experto)\b/;

function prefijoExperienciaLiteral(literal) {
    return typeof literal === 'string' ? literal.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
        .replace(/[\t\p{Zs}]+/gu, ' ').match(PREFIJO_EXPERIENCIA_LITERAL) : null;
}

function complementoDeUsoActualValido(despuesBruto) {
    if (!despuesBruto) return true;
    if (COMPLEMENTO_USO_ACTUAL.test(despuesBruto)) return true;
    const matchCoord = despuesBruto.match(/^(?:(.+?) )?(?:y|e) (.+)$/);
    if (!matchCoord) return false;
    const [, local = '', coordinada] = matchCoord;
    if (local && !COMPLEMENTO_USO_ACTUAL.test(local)) return false;
    if (/\b(?:curso|cursos|temario|ejemplo|muestra|plantilla|segun|cv|curriculum|lista|semestre|cuatrimestre|hipotesis|supuesto|modelo|referencia|lo|la|eso|esto)\b/.test(coordinada)) {
        return false;
    }
    return esTecnologiaCompacta(coordinada)
        || /^(?:quiero|busco|espero|planeo|aspiro|trabajo|uso|utilizo|domino|manejo|desarrollo|programo|cuento|tengo)\b/.test(coordinada);
}

const ATRIBUCION_DE_PERFIL = /\b(?:escribi[oó]|dijo|afirmó|indicó|comentó)(?: lo siguiente)?$/iu;
const SEGUN_TERCERO_DEL_PERFIL = /^segun (?:(?:mi|mis|nuestro|nuestra|nuestros|nuestras|el|la|los|las|un|una) )?(?:colegas?|companer[oa]s?|reclutador(?:a|es|as)?|tercer[oa]s?|otra persona)$/;
const SEPARADOR_CLAUSULAS_PERFIL = /(?:\.(?:\s+|$)|[!?;]|\r?\n)+|$/g;

function abreAtribucionDePerfil(clausula) {
    const dosPuntos = clausula.indexOf(':');
    if (dosPuntos < 0) return false;
    const encabezado = clausula.slice(0, dosPuntos).trim().normalize('NFC');
    const comparable = normalizarTextoComparacion(encabezado);
    return INICIO_REFERENCIA_AJENA.test(comparable) || SEGUN_TERCERO_DEL_PERFIL.test(comparable) || ATRIBUCION_DE_PERFIL.test(encabezado);
}

function clausulasPropiasDePerfil({ fuente, vista, rangosCitados, citasMarkdown, autonomas, enunciados, comillas },
    hechoAutonomo = false, continuacionDeAusencia = null) {
    const comillasConPuntoExterno = comillas.filter(([, fin]) => /[»”’"'`]$/.test(fuente[fin - 1])
        && /^[\t\p{Zs}]*[.!?;]/u.test(fuente.slice(fin)));
    const cierres = [...autonomas, ...citasMarkdown, ...enunciados, ...comillasConPuntoExterno]
        .map(([, fin]) => fin).sort((a, b) => a - b);
    const inicioTexto = fuente.length - fuente.trimStart().length;
    const propias = [];
    let inicio = 0;
    let indiceCierre = 0;
    let alcanceAjeno = false;
    let finPropio;
    for (const { index: fin, 0: separador } of vista.matchAll(SEPARADOR_CLAUSULAS_PERFIL)) {
        const crudo = fuente.slice(inicio, fin);
        const clausula = crudo.trim();
        const desde = inicio + crudo.length - crudo.trimStart().length;
        const hasta = desde + clausula.length;
        while (cierres[indiceCierre] <= desde) indiceCierre++;
        const cierre = cierres[indiceCierre - 1];
        const trasCierre = cierre !== undefined && /^[\s.!?;]*$/.test(vista.slice(cierre, desde));
        if (trasCierre) alcanceAjeno = false;
        if (abreAtribucionDePerfil(clausula) && !solapaCita(rangosCitados, desde, desde + clausula.indexOf(':') + 1)) {
            alcanceAjeno = true;
        }
        // La presencia de una cita no convierte cualquier cláusula del relato en un hecho personal autónomo.
        if (clausula && !alcanceAjeno && (!hechoAutonomo || desde === inicioTexto || trasCierre)
            && !solapaCita(rangosCitados, desde, hasta) && !COMILLAS_CITA.test(clausula) && !/[¿?]/.test(clausula + separador)) {
            const continuacion = finPropio === undefined ? '' : fuente.slice(finPropio, hasta);
            const trasComa = fuente[finPropio - 1] === ',';
            // La coma queda en la cláusula anterior; compruebo el enlace sin duplicarla en el texto.
            if (!trasCierre && (continuacionDeAusencia?.test(continuacion) || (trasComa && continuacionDeAusencia?.test(`,${continuacion}`)))
                && !solapaCita(rangosCitados, finPropio, hasta)
                && PREFIJO_AUSENCIA.test(normalizarIdentidadTecnica(propias.at(-1)))) {
                propias[propias.length - 1] += continuacion;
            } else {
                propias.push(clausula);
            }
            if (continuacionDeAusencia) finPropio = hasta;
        } else if (clausula) {
            finPropio = undefined;
        }
        inicio = fin + separador.length;
    }
    return propias;
}

function clausulasPropiasDelHecho(texto) {
    return typeof texto === 'string' ? clausulasPropiasDePerfil(proyectarOrigenDeCitas(normalizarBloquesDeOrigen(texto))) : [];
}

function rectificaCapacidadActual(clausula, capacidad, versionExigida) {
    if (!capacidad) return false;
    let literal = normalizarIdentidadTecnica(clausula);
    if (versionExigida) {
        // Sustituyo un separador por un espacio sin mover los índices; el inciso se reconoce en el literal original.
        const clausulaVersionada = clausula.replace(/(\d)[:,](?=$|[\t\p{Zs}\p{L}])/gu, '$1 ');
        for (const version of clausulaVersionada.matchAll(VERSION_LITERAL)) {
            if (version[1] !== versionExigida) continue;
            const prefijo = normalizarIdentidadTecnica(clausula.slice(0, version.index));
            if (!` ${prefijo}`.endsWith(` ${capacidad}`)) continue;
            const resto = clausula.slice(version.index + version[0].length)
                .replace(INCISO_LTS_VERSION, '').replace(/^[\t\p{Zs}]*[:,]/u, '');
            if (!esSufijoDePorcentaje(resto)) literal = `${prefijo} ${normalizarIdentidadTecnica(resto)}`;
            break;
        }
    }
    const partes = ` ${literal.replace(/^correccion /, '')} `.split(` ${capacidad} `).map(tramo => tramo.trim());
    if (partes.length !== 2) return false;
    const [antes, despues] = partes;
    return (!antes && /^(?:(?:aun|todavia) )?por aprender$/.test(despues))
        || (/^(?:aun|todavia|actualmente|hoy)?$/.test(despues)
            && /^(?:(?:aun|todavia|actualmente|hoy) )?no (?:(?:tengo|cuento con|poseo) experiencia(?: practica| laboral| profesional)? (?:en|con)|uso|utilizo|manejo|conozco|domino|trabajo con)$/.test(antes));
}

function tieneClausulaPropiaDePerfil(texto, perfil, identidad, capacidad, validaClausula, versionExigida) {
    let acreditada = false;
    for (const clausula of clausulasPropiasDelHecho(texto)) {
        if (normalizarTextoComparacion(clausula) === perfil && (!identidad || normalizarIdentidadTecnica(clausula) === identidad)
            && (!validaClausula || validaClausula(clausula))) acreditada = true;
        else if (acreditada && rectificaCapacidadActual(clausula, capacidad, versionExigida)) acreditada = false;
    }
    return acreditada;
}

// Busco en el literal: la normalización haría indistinguibles una versión y un porcentaje.
const VERSION_LITERAL = /(?<=[\p{L}\p{N}+#])[\t\p{Zs}]+v?(\d+(?:\.\d+)*)(?=$|[\t\p{Zs}(]|[.!?]$)/giu;
const INCISO_LTS_VERSION = /^[\t\p{Zs}]*\(LTS\)/iu;
const esSufijoDePorcentaje = resto => /^[%‰]/u.test(resto.trimStart());
const EXPLICACION_PENDIENTE_SIN_RESPALDO = 'Necesito confirmar el requisito y su cumplimiento con evidencia relacionada del aviso y del perfil; no acredito equivalencias ni incompatibilidad por omisión.';

function complementoTrasVersionLiteral(evidencia, prefijo, versionExigida) {
    if (typeof evidencia !== 'string') return null;
    for (const version of evidencia.matchAll(VERSION_LITERAL)) {
        if (normalizarIdentidadTecnica(evidencia.slice(0, version.index)) === prefijo) {
            const resto = evidencia.slice(version.index + version[0].length);
            const sinInciso = resto.replace(INCISO_LTS_VERSION, '');
            const posiblePorcentaje = sinInciso === resto ? resto : sinInciso.replace(/^[\s(:,]+/u, '');
            return esSufijoDePorcentaje(posiblePorcentaje) || (versionExigida && version[1] !== versionExigida)
                ? null : normalizarIdentidadTecnica(sinInciso);
        }
    }
    return null;
}

const ELEMENTO_LISTA_TECNICA = /^\.?\p{L}[\p{L}\p{N}+#.-]*(?:[\t\p{Zs}]+\p{L}[\p{L}\p{N}+#.-]*){0,2}$/u;
const TERMINO_NO_ENUMERABLE = new RegExp(`\\b(?:${PALABRA_NO_USO}|${VERBO_CAPACIDAD_ACTUAL}|${VERBO_RELATIVO_PRESENTE}|[a-z]+mente|quizas?|acaso)\\b`);
// El tramo del rol debe ser un nombre reconocido, no palabras que puedan ocultar una condición.
const ROL_ENUMERACION_ACTUAL = `soy (?:(?:un|una) )?${NOMBRES_DE_ROL} que (?:usa|utiliza|maneja|domina|conoce|aplica|trabaja (?:con|en))`;
const PREFIJO_ENUMERACION_ACTUAL = new RegExp(`^${MODIFICADOR_ACTUAL}(?:${VERBO_CAPACIDAD_ACTUAL}|${VERBO_TRABAJO_ACTUAL}|${SUSTANTIVO_CAPACIDAD_ACTUAL}|${ROL_ENUMERACION_ACTUAL}|cuento con|${INGLES_ACTUAL})$`);

function elementosDeEnumeracion(literal) {
    if (typeof literal !== 'string') return [];
    const partes = literal.trim().replace(/[.!]$/, '').split(/\s*,\s*(?:[ye]\s+)?|\s+[ye]\s+/iu);
    return partes.length >= 3 || (partes.length === 2 && literal.includes(',')) ? partes : [];
}

function acreditaEnumeracionActual(literal, capacidad, versionExigida, stackIdentidades) {
    const [primero, ...resto] = elementosDeEnumeracion(literal);
    if (!primero) return false;
    const palabras = primero.trim().split(/[\t\p{Zs}]+/u);
    // El prefijo más largo es «en la actualidad soy un desarrollador que trabaja con».
    const inicio = palabras.findLastIndex((_, i) => i > 0 && i <= 9
        && PREFIJO_ENUMERACION_ACTUAL.test(normalizarIdentidadTecnica(palabras.slice(0, i).join(' '))));
    if (inicio < 0) return false;
    let acredita = false;
    for (const tramo of [palabras.slice(inicio).join(' '), ...resto]) {
        const texto = tramo.trim();
        const version = texto.match(/[\t\p{Zs}]+v?(\d+(?:\.\d+)*)$/iu);
        const literalNombre = version ? texto.slice(0, version.index) : texto;
        const nombre = normalizarIdentidadTecnica(literalNombre);
        const comparable = normalizarTextoComparacion(literalNombre);
        if (!ELEMENTO_LISTA_TECNICA.test(literalNombre) || !esTecnologiaCompacta(comparable) || TERMINO_NO_ENUMERABLE.test(comparable)) return false;
        const esCapacidad = nombre === capacidad || normalizarIdentidadTecnica(texto) === capacidad;
        // Un tramo de varias palabras ajeno a la capacidad no se toma por nombre técnico sin corroboración.
        if (!esCapacidad && /[\t\p{Zs}]/u.test(literalNombre) && !stackIdentidades.includes(nombre)) return false;
        acredita ||= versionExigida ? nombre === capacidad && version?.[1] === versionExigida : esCapacidad;
    }
    return acredita;
}

/** Exijo posesión o uso actual de la capacidad citada, con su nivel si corresponde. */
function afirmaCapacidadActual(perfil, capacidad, hechos, identidadPerfil, identidadCapacidad, evidenciaCruda,
    { versionExigida, stackIdentidades, contrasteDeAusencia }) {
    if (!citaAcreditadaEnPerfil(perfil, hechos, evidenciaCruda)) return false;
    const textoSeparar = identidadPerfil && identidadCapacidad ? identidadPerfil : perfil;
    const tokenSeparar = identidadPerfil && identidadCapacidad ? identidadCapacidad : capacidad;
    const acreditaLista = literal => acreditaEnumeracionActual(literal, tokenSeparar, versionExigida, stackIdentidades);
    // Las comas no sobreviven a la normalización; verifico la enumeración también en la fuente propia.
    if (acreditaLista(evidenciaCruda) && hechos.some(texto =>
        tieneClausulaPropiaDePerfil(texto, perfil, identidadPerfil, tokenSeparar, acreditaLista, versionExigida))) return true;
    const partes = ` ${textoSeparar} `.split(` ${tokenSeparar} `).map(parte => parte.trim());
    const [antesBruto, despuesBruto = ''] = partes;
    const nivelDominioActual = partes.length === 2 && despuesBruto.match(NIVEL_DOMINIO)?.[0] === despuesBruto;
    let validaClausula;
    if (versionExigida || (!nivelDominioActual && !complementoDeUsoActualValido(despuesBruto))) {
        const prefijo = `${antesBruto} ${tokenSeparar}`.trim();
        // Contrasto el sufijo tanto en la cita como en la cláusula propia: no admito que la cita omita el porcentaje.
        validaClausula = literal => {
            const resto = complementoTrasVersionLiteral(literal, prefijo, versionExigida);
            return resto !== null && complementoDeUsoActualValido(resto);
        };
        if (!validaClausula(evidenciaCruda)) return false;
    }
    // Leo la cantidad antes de normalizar: se perderían separadores decimales, porcentajes y signos.
    const duracion = partes.length === 2 ? prefijoExperienciaLiteral(evidenciaCruda) : null;
    const experienciaCuantificada = duracion && normalizarIdentidadTecnica(duracion[0]) === antesBruto
        && !/(?:^| )0+(?:[.,]0+)?$/.test(duracion[1]);
    if (experienciaCuantificada) {
        const validaVersion = validaClausula;
        validaClausula = literal => prefijoExperienciaLiteral(literal)?.[0] === duracion[0]
            && (!validaVersion || validaVersion(literal));
    }
    if (!hechos.some(texto =>
        tieneClausulaPropiaDePerfil(texto, perfil, identidadPerfil, tokenSeparar, validaClausula, versionExigida))) return false;
    if (!antesBruto) return true;
    if (experienciaCuantificada || PREFIJO_CAPACIDAD_ACTUAL.test(antesBruto)
        || (contrasteDeAusencia && PREFIJO_CONOCIMIENTO_BASICO.test(antesBruto))) return true;
    const sinLista = antesBruto.replace(/ [a-z0-9]+(?: [a-z0-9]+){0,2} (?:y|e)$/, '');
    if (sinLista !== antesBruto && PREFIJO_CAPACIDAD_ACTUAL.test(sinLista)) return true;
    const coordinadas = antesBruto.split(/ (?:y|e) /);
    return coordinadas.length === 2
        && PREFIJO_CAPACIDAD_ACTUAL.test(coordinadas[0].replace(/ [a-z0-9]+(?: [a-z0-9]+){0,2}$/, ''))
        && PREFIJO_CAPACIDAD_ACTUAL.test(coordinadas[1]);
}

function evaluarDudaDeNivel(item, contexto) {
    const { mapa: mapaOrigen, tramos, equipos: equiposVacante } = contexto;
    const requisito = normalizarTextoComparacion(item.requisito);
    const evidencia = normalizarTextoComparacion(item.evidencia_oferta);
    if (!evidencia) return { item, reatribuido: false };
    const identidadOferta = normalizarIdentidadTecnica(item.evidencia_oferta);
    const { rangos, propias: ocurrencias } = origenDeCita(contexto, evidencia, identidadOferta);
    if (!rangos.length) return { item, reatribuido: false };
    if (esRequisitoPersonal(requisito)) {
        return !ocurrencias.length && soloOrigenAjenoConfirmado(rangos, contexto) ? null : { item, reatribuido: false };
    }
    if (!ocurrencias.length) {
        // Un encabezado puede impedir la cobertura propia sin acreditar origen ajeno.
        if (ROTULO_NIVEL_INICIAL.test(requisito) || item.tipo !== 'obligatorio') return null;
        const citaDeLista = item.evidencia_oferta.match(/^[^:\r\n]+:\s*([^\r\n]+)/);
        const identidad = normalizarIdentidadTecnica(item.requisito);
        if (!citaDeLista?.[1].split(',').some(entrada => normalizarIdentidadTecnica(entrada.replace(/^\s*[-*•–—]\s*/, '')) === identidad)) return null;
        const [encabezado, ...clausulas] = extraerClausulasConContexto(citaDeLista[0], true);
        // La categoría obligatoria tiene que venir de la lista, no de la respuesta del modelo.
        if (!encabezado?.encabezado || !clausulas.some(clausula => clausula.texto.startsWith('obligatorio ')
            && !noObligatoriaEnOferta(clausula) && contieneTokenNormalizado(literalClausula(clausula), requisito))) return null;
        const citaAjena = rangos.every(rango => {
            if (soloOrigenAjenoConfirmado([rango], contexto, true)) return true;
            const [desde, hasta] = rango;
            const primeraLinea = mapaOrigen.texto.lastIndexOf('\n', mapaOrigen.chars[desde].inicio - 1) + 1;
            // Una cita Markdown puede estar repartida en varias líneas marcadas.
            return mapaOrigen.texto.slice(primeraLinea, mapaOrigen.chars[hasta - 1].fin).split('\n')
                .every(linea => /^[\t ]*>/.test(linea));
        });
        return citaAjena ? null : { item, reatribuido: false };
    }
    const propios = ocurrencias.flatMap(({ cubiertos }) => cubiertos);
    if (!ROTULO_NIVEL_INICIAL.test(requisito)) {
        if (ocurrencias.length !== rangos.length) {
            const identidadReq = normalizarIdentidadTecnica(item.requisito);
            const tecnologia = tecnologiaSinNivel(requisito);
            const mencionaNivel = ({ cita }) => {
                const literal = literalClausula(cita);
                return !noObligatoriaEnOferta(cita) && contieneTokenNormalizado(literal, evidencia)
                    && citaMencionaIdentidad(cita, identidadReq, mapaOrigen) && calificacionDeTecnologia(literal, tecnologia, cita);
            };
            // Repetir el nombre técnico en el aviso no vuelve propia la obligación citada.
            if (!propios.some(mencionaNivel) && tramos.some(mencionaNivel)
                && !pruebaObligacionDeOferta(requisito, identidadReq, evidencia, identidadOferta, tramos, equiposVacante, mapaOrigen,
                    { rangos: ocurrencias.map(({ rango }) => rango) })) return null;
        }
        return { item, reatribuido: false };
    }
    const origenes = origenesAplicablesDeNivel(evidencia, propios, equiposVacante);
    const clasificaciones = [];
    for (const cita of origenes) {
        const literal = literalClausula(cita);
        const literalPropio = condicionDelEquipoActual(literal, equiposVacante, evidencia);
        if (!literalPropio) continue;
        const clasificacion = clasificarClausulaDeNivel(literalPropio, cita, mapaOrigen);
        if (clasificacion) clasificaciones.push(clasificacion);
    }
    if (clasificaciones.some(({ tipo }) => tipo === 'rol')) return { item, reatribuido: false };
    const tecnica = clasificaciones.find(({ tipo }) => tipo === 'tecnica');
    if (tecnica) {
        return {
            item: {
                ...item,
                requisito: tecnica.tecnologiaLiteral,
                tipo: 'obligatorio',
                evidencia_oferta: tecnica.clausulaLiteral,
                evidencia_perfil: '',
                explicacion: 'El perfil no confirma el nivel técnico exigido en el aviso.',
            },
            reatribuido: true,
            alcanceNivel: {
                clave: normalizarIdentidadTecnica(tecnica.tecnologiaLiteral),
                calificacion: tecnica.calificacion,
                citaNorm: normalizarTextoComparacion(tecnica.clausulaLiteral),
            },
        };
    }
    const ambigua = clasificaciones.find(({ tipo }) => tipo === 'ambigua');
    if (ambigua) {
        return {
            item: {
                ...item,
                requisito: ambigua.sujetoLiteral,
                tipo: 'obligatorio',
                evidencia_oferta: ambigua.clausulaLiteral,
                evidencia_perfil: '',
                explicacion: 'No se pudo confirmar a qué capacidad aplica el nivel exigido ni su respaldo en el perfil.',
            },
            reatribuido: true,
            alcanceNivel: null,
        };
    }
    return null;
}

function contrastarCumplimientoConNivel(item, contexto, stackIdentidades, hechos, parcial, cumplimientoYaAcreditado) {
    const { tramos, equipos: equiposVacante, mapa: mapaOrigen } = contexto;
    const requisito = normalizarTextoComparacion(item.requisito);
    const perfil = normalizarTextoComparacion(item.evidencia_perfil);
    const evidencia = normalizarTextoComparacion(item.evidencia_oferta);
    const identidadBase = tecnologiaSinNivelIdentidad(item.requisito);
    const identidadOferta = normalizarIdentidadTecnica(item.evidencia_oferta);
    const identidadPerfil = normalizarIdentidadTecnica(item.evidencia_perfil);
    const origenesDeCitaPropia = (cita, identidad) => origenDeCita(contexto, cita, identidad).propias;
    const origenesPropios = origenesDeCitaPropia(evidencia, identidadOferta);
    const clausulas = origenesPropios.flatMap(({ cubiertos }) => cubiertos);
    const citaEnContextoDeNivel = clausulas.some(({ cita }) => {
        const literal = literalClausula(cita);
        if (!NIVEL_INICIAL.test(literal) || !contieneTokenNormalizado(literal, evidencia)) return false;
        if (cita.contenidoTrasRotulo && !NIVEL_INICIAL.test(cita.contenidoTrasRotulo)
            && contieneTokenNormalizado(cita.contenidoTrasRotulo, evidencia)) return false;
        const [antes, despues = ''] = ` ${literal} `.split(` ${evidencia} `);
        return esRotuloPuesto(literal) || CALIFICACION_NIVEL.test(despues)
            || /\b(?:junior|jr|trainee)$/.test(antes.trim()) || /^(?:junior|jr|trainee)\b/.test(despues);
    });
    const identidadReq = normalizarIdentidadTecnica(item.requisito);
    const exigir = (cita, identidad, origenes, opciones) => pruebaObligacionDeOferta(requisito, identidadReq,
        cita, identidad, tramos, equiposVacante, mapaOrigen, { rangos: origenes.map(({ rango }) => rango), ...opciones });
    // Una cita deseable no reemplaza un predicado obligatorio de la misma capacidad.
    const obligacionCitada = exigir(evidencia, identidadOferta, origenesPropios);
    let origenesDelRequisito;
    const origenesDeRequisito = () => origenesDelRequisito ??= origenesDeCitaPropia(requisito, identidadReq);
    const otraObligacion = !obligacionCitada && exigir(requisito, identidadReq, origenesDeRequisito(), { devolverPredicadoLiteral: true });
    if (obligacionCitada && item.tipo !== 'obligatorio') item = { ...item, tipo: 'obligatorio' };
    const confirmar = (evidencia_oferta, explicacion = elementosDeEnumeracion(item.evidencia_perfil).length
        || NIVEL_DOMINIO.test(perfil) || PREFIJO_EXPERIENCIA_CUANTIFICADA.test(perfil) || prefijoExperienciaLiteral(item.evidencia_perfil)
        ? EXPLICACION_PENDIENTE_SIN_RESPALDO
        : 'Necesito confirmar el requisito y su cumplimiento con evidencia relacionada del aviso y del perfil.') => ({
        ...item, tipo: 'obligatorio', evidencia_oferta, evidencia_perfil: '', explicacion,
    });
    const porConfirmar = otraObligacion ? confirmar(otraObligacion) : undefined;
    // Una nota legada sin citas no acredita suficiencia ni reemplaza una obligación del aviso.
    if (!porConfirmar && !parcial && item.tipo === 'desconocido' && !evidencia && !perfil) return { item };
    if (!clausulas.length) return { porConfirmar };
    // Una disponibilidad explícita es un dato de modalidad, no evidencia de capacidad técnica.
    if (cumplimientoYaAcreditado && perfil === `disponibilidad presencial en ${evidencia}`
        && clausulas.some(({ cita }) => /\bpresencial\b/.test(literalClausula(cita)))) return { item, porConfirmar };
    if (!NIVEL_INICIAL.test(`${requisito} ${evidencia}`) && !ROTULO_NIVEL_INICIAL.test(perfil) && !citaEnContextoDeNivel) {
        const versionEnRotulo = Array.from(item.requisito.matchAll(VERSION_LITERAL))
            .find(token => token.index + token[0].length === item.requisito.length);
        const nombreCapacidad = versionEnRotulo ? item.requisito.slice(0, versionEnRotulo.index) : item.requisito;
        const capacidad = normalizarTextoComparacion(nombreCapacidad);
        const identidadCapacidad = normalizarIdentidadTecnica(nombreCapacidad);
        const autoridadPerfil = (nombre, identidad, versionExigida) => contieneTokenNormalizado(identidadPerfil, identidad)
            && afirmaCapacidadActual(perfil, nombre, hechos, identidadPerfil, identidad,
                item.evidencia_perfil, { versionExigida, stackIdentidades });
        // El rótulo abreviado permite buscar la fuente, pero un número sólo es versión si el aviso la exige literalmente.
        const origenesVersion = versionEnRotulo ? origenesDeCitaPropia(capacidad, identidadCapacidad) : origenesDeRequisito();
        let respaldoVersionado;
        const versionPorConfirmar = pruebaObligacionDeOferta(capacidad, identidadCapacidad, capacidad, identidadCapacidad,
            tramos, equiposVacante, mapaOrigen, {
                rangos: origenesVersion.map(({ rango }) => rango), rangosCitados: contexto.rangosCitados,
                requiereConfirmarVersion: version => {
                    respaldoVersionado = (!versionEnRotulo || version === versionEnRotulo[1])
                        && autoridadPerfil(capacidad, identidadCapacidad, version);
                    return !respaldoVersionado;
                },
            });
        if (versionPorConfirmar) return { porConfirmar: confirmar(versionPorConfirmar, EXPLICACION_PENDIENTE_SIN_RESPALDO) };
        const respaldo = respaldoVersionado ?? autoridadPerfil(requisito, identidadReq);
        const origenPropio = clausulas.some(({ cita }) => aplicaAlRequisito(cita, requisito) && !esDecorativa(cita.texto)
            && !PATRON_NEGACION_EVIDENCIA.test(cita.texto));
        if (respaldo && origenPropio && contieneTokenNormalizado(identidadOferta, identidadReq)) {
            return { item, evidenciaTecnica: true, nivelesAcreditados: [], porConfirmar };
        }
        if (!obligacionCitada) return { porConfirmar };
        const rectificada = hechos.some(texto => clausulasPropiasDelHecho(texto).some(clausula => rectificaCapacidadActual(clausula, identidadReq)));
        return { porConfirmar: confirmar(item.evidencia_oferta, rectificada ? EXPLICACION_PENDIENTE_SIN_RESPALDO : undefined) };
    }
    const origenes = origenesAplicablesDeNivel(evidencia, clausulas, equiposVacante);
    if (!origenes.length) return { porConfirmar };

    const esRol = ROTULO_NIVEL_INICIAL.test(requisito);
    const tecnologia = tecnologiaSinNivel(requisito);
    // Si el modelo abrevia el nombre o la cita, recupero la calificación del aviso, no de la respuesta.
    let evidenciaTecnica = false;
    let faltaNivelTecnico = false;
    const nivelesAcreditados = [];
    const clasificacionesNivel = [];
    for (const cita of origenes) {
        const literal = literalClausula(cita);
        const literalPropio = condicionDelEquipoActual(literal, equiposVacante, evidencia);
        if (!literalPropio || esRotuloPuesto(literalPropio)) continue;
        if (esRol) {
            const clasificacion = clasificarClausulaDeNivel(literalPropio, cita, mapaOrigen);
            if (clasificacion) clasificacionesNivel.push(clasificacion);
            continue;
        }
        const prefijo = literal.slice(0, literal.length - literalPropio.length);
        const citaTecnica = prefijo ? {
            ...cita,
            texto: literalPropio,
            inicio: cita.inicio + prefijo.length,
            fin: cita.fin,
            oracionMixta: undefined,
        } : cita;
        const evidenciaPropia = evidencia.startsWith(prefijo) ? evidencia.slice(prefijo.length) : evidencia;
        const calificacion = calificacionDeTecnologia(literalPropio, tecnologia, citaTecnica);
        const capacidad = tecnologia === requisito && calificacion ? `${tecnologia} ${calificacion}` : requisito;
        if (!acreditaObligacionCitada(citaTecnica, capacidad, evidenciaPropia, Boolean(calificacion))) continue;
        const clausulaCruda = extraerLiteralEnRango(mapaOrigen, citaTecnica.inicio, citaTecnica.fin, literalPropio).texto;
        const identidadClausula = normalizarIdentidadTecnica(clausulaCruda);
        const identidadCapacidad = calificacion ? `${identidadBase} ${calificacion}` : identidadBase;
        const capacidadAcreditada = contieneTokenNormalizado(evidencia, tecnologia)
            && contieneTokenNormalizado(identidadOferta, identidadBase)
            && contieneTokenNormalizado(identidadClausula, identidadBase)
            && contieneTokenNormalizado(perfil, capacidad)
            && contieneTokenNormalizado(identidadPerfil, identidadCapacidad)
            && (calificacion
                ? afirmaCapacidadActual(perfil, capacidad, hechos, identidadPerfil, identidadCapacidad, item.evidencia_perfil, { stackIdentidades })
                : stackIdentidades.includes(identidadBase));
        evidenciaTecnica ||= capacidadAcreditada;
        faltaNivelTecnico ||= Boolean(calificacion) && !capacidadAcreditada;
        if (capacidadAcreditada && calificacion && item.tipo === 'obligatorio') {
            nivelesAcreditados.push(`${identidadBase}|${calificacion}`, `${identidadBase}|${normalizarTextoComparacion(clausulaCruda)}`);
        }
    }
    if (!esRol && faltaNivelTecnico) return { porConfirmar: { ...item, tipo: 'obligatorio', evidencia_perfil: '',
        explicacion: 'El perfil no confirma el nivel técnico exigido en el aviso.' } };
    if (evidenciaTecnica) return { item, evidenciaTecnica: true, nivelesAcreditados, porConfirmar };

    if (esRol) {
        if (clasificacionesNivel.some(({ tipo }) => tipo === 'rol')) return { item, porConfirmar };
        if (item.tipo === 'obligatorio') {
            const tecnica = clasificacionesNivel.find(({ tipo }) => tipo === 'tecnica');
            if (tecnica) return { porConfirmar: {
                requisito: tecnica.tecnologiaLiteral, tipo: 'obligatorio',
                evidencia_oferta: tecnica.clausulaLiteral, evidencia_perfil: '',
                explicacion: 'El perfil no confirma el nivel técnico exigido en el aviso.',
            }, reatribuido: true, alcanceNivel: {
                clave: normalizarIdentidadTecnica(tecnica.tecnologiaLiteral),
                calificacion: tecnica.calificacion,
                citaNorm: normalizarTextoComparacion(tecnica.clausulaLiteral),
            } };
            const ambigua = clasificacionesNivel.find(({ tipo }) => tipo === 'ambigua');
            if (ambigua) return { porConfirmar: {
                requisito: ambigua.sujetoLiteral, tipo: 'obligatorio',
                evidencia_oferta: ambigua.clausulaLiteral, evidencia_perfil: '',
                explicacion: 'No se pudo confirmar a qué capacidad aplica el nivel exigido ni su respaldo en el perfil.',
            }, reatribuido: true, alcanceNivel: null };
        } else if (origenes.some(cita => !esDecorativa(cita.texto) && !esRotuloPuesto(literalClausula(cita)))) {
            return { item, porConfirmar };
        }
    } else if (item.tipo !== 'obligatorio') {
        return porConfirmar ? { porConfirmar } : { item };
    }

    // Una descripción de búsqueda puede aportar contexto sin convertirse en un requisito obligatorio ni en prueba de suficiencia.
    const tecnologiaConfirmada = stackIdentidades.includes(identidadBase)
        && contieneTokenNormalizado(identidadOferta, identidadBase)
        && contieneTokenNormalizado(identidadPerfil, identidadBase);
    if ((!parcial || tecnologiaConfirmada) && origenes.some(cita => /^buscamos\b/.test(literalClausula(cita)))) {
        return { item: { ...item, tipo: 'desconocido' }, porConfirmar };
    }
    return { porConfirmar };
}

function dudaContextualBloqueante(item, contexto, descripcion) {
    const requisito = normalizarTextoComparacion(item.requisito);
    const cita = normalizarTextoComparacion(item.evidencia_oferta);
    if (!contieneTokenNormalizado(cita, requisito)) return false;
    const identidad = normalizarIdentidadTecnica(item.evidencia_oferta);
    const { propias: ocurrencias } = origenDeCita(contexto, cita, identidad);
    if (!ocurrencias.length) return false;
    const citadas = new Set(ocurrencias.flatMap(({ cubiertos }) => cubiertos.map(tramo => tramo.cita)));
    const identidadReq = normalizarIdentidadTecnica(item.requisito);
    const propias = contexto.tramos.filter(tramo => tramoPropioParaCita(tramo, contexto.equipos, requisito)).map(tramo => tramo.cita);
    const relacionadas = mencionesDelRequisito(propias, requisito).filter(clausula => citaMencionaIdentidad(clausula, identidadReq, contexto.mapa));
    if (relacionadas.some(noObligatoriaEnOferta)) {
        return citaContradictoria(relacionadas.filter(clausula => citadas.has(clausula) || noObligatoriaEnOferta(clausula)), requisito, cita, descripcion);
    }
    return relacionadas.some(clausula => {
        if (!citadas.has(clausula) || !contieneTokenNormalizado(literalClausula(clausula), cita) || esDecorativa(clausula.texto)) return false;
        const { texto } = clausula;
        const [antes, despues] = ` ${texto} `.split(` ${requisito} `);
        // El contexto se aplica también a los elementos coordinados de la misma cláusula.
        return /\b(?:obligatori[oa]|excluyente|se requiere|se solicita|se busca|experiencia (?:en|con)|conocimientos? (?:de|en)|trabaj(?:a|an|amos|ar) con|us(?:a|an|amos|ar)|utiliz(?:a|an|amos|ar)|menciona|stack(?: del equipo| tecnologico)?)(?: (?:[a-z0-9]+ )+(?:y|e|o))?\s*$/.test(antes)
            || /^\s*(?:(?:es|resulta) )?(?:obligatori[oa]|excluyente|requerid[oa])\b/.test(despues || '');
    });
}

// Normalizo rótulos sintácticos preservando identidad simbólica (ej. C#, C++) sin reemplazar la cita del aviso.
const normalizarCapacidad = texto => normalizarIdentidadTecnica(texto)
    .replace(/^(?:experiencia|conocimientos?|manejo|dominio) (?:con|en|de) /, '');
const claveRequisito = item => normalizarCapacidad(item.requisito);
const PREDICADO_AUSENCIA = 'no (?:cuento con|tengo|poseo|dispongo de)|carezco de';
const PREFIJO_AUSENCIA = new RegExp(`^(?:${PREDICADO_AUSENCIA}|sin) `);
const PREDICADO_AUSENCIA_TRAS_PAUSA = `(?:${PREDICADO_AUSENCIA.replaceAll(' ', '[ \\t]+')})[ \\t]`;
const PAUSA_ANTES_DE_OTRA_AUSENCIA = new RegExp(`[;,](?=[ \\t]*${PREDICADO_AUSENCIA_TRAS_PAUSA})`, 'i');
const INICIO_SALVEDAD_AUSENCIA = String.raw`(?:salvo|excepto|(?:a|con) excepci[oó]n)\b`;
const PAUSA_DE_SERIE = String.raw`;[\t\p{Zs}]*`;
const SALTO_DE_SERIE = String.raw`\r?\n[\t\p{Zs}]*`;
const PAUSA_ENTRE_NEGACIONES_DE_SERIE = new RegExp(
    String.raw`[,;][\t\p{Zs}]*(?:${SALTO_DE_SERIE})?(?=${PREDICADO_AUSENCIA_TRAS_PAUSA})`, 'giu');
const CONTINUACION_AUSENCIA = new RegExp(
    String.raw`^[\t\p{Zs}]*${PAUSA_DE_SERIE}(?:(?:${SALTO_DE_SERIE})?${INICIO_SALVEDAD_AUSENCIA}|${PREDICADO_AUSENCIA_TRAS_PAUSA})`, 'iu');
const PAUSA_MULTILINEA_DE_SERIE = new RegExp(
    String.raw`([,;])[\t\p{Zs}]*${SALTO_DE_SERIE}(?=${PREDICADO_AUSENCIA_TRAS_PAUSA}|${INICIO_SALVEDAD_AUSENCIA})`, 'giu');
const CONTINUACION_AUSENCIA_MULTILINEA = new RegExp(
    String.raw`${CONTINUACION_AUSENCIA.source}|^[\t\p{Zs}]*${PAUSA_MULTILINEA_DE_SERIE.source}`, 'iu');
const SALVEDAD_DE_CAPACIDAD = /^(?:salvo|excepto) lo basico (?:de|en) (.+)$/;
const SEPARADOR_INCISOS_AUSENCIA = /[,;]/;
const capacidadConSalvedad = inciso => normalizarCapacidad(normalizarIdentidadTecnica(inciso).match(SALVEDAD_DE_CAPACIDAD)?.[1]);
const SALVEDAD_SIN_SUJETO = /^(?:salvo|excepto) lo basico$/;
const SALVEDAD_DE_AMBAS_CAPACIDADES = /^(?:salvo|excepto) lo basico de (?:ambas|las dos) (?:tecnologias|capacidades)$/;
const CORTA_LISTA_NEGADA = /[()[\]{}:!]|\.\s+(?=\S)/;

function quitarPreposicionRepetida(partes) {
    const preposicion = normalizarIdentidadTecnica(partes[0]).match(/^(?:experiencia|conocimientos?|manejo|dominio) (con|en|de) /)?.[1];
    const repetida = preposicion && new RegExp(`^${preposicion}\\s+`, 'i');
    return partes.map((parte, i) => i && repetida ? parte.trim().replace(repetida, '') : parte.trim());
}

function integrantesDeNegacion(declaracion, nombresConocidos, nombresEvaluados = []) {
    const identidad = normalizarIdentidadTecnica(declaracion);
    if (CORTA_LISTA_NEGADA.test(declaracion) || !PREFIJO_AUSENCIA.test(identidad)) return [];
    const partes = identidad.replace(PREFIJO_AUSENCIA, '').split(' ni ');
    const capacidades = quitarPreposicionRepetida(partes).map(normalizarCapacidad);
    // Un punto interno pertenece al nombre literal (p. ej., Node.js), no separa palabras de un calificador.
    const nombresConPunto = (declaracion.match(/\b[a-z0-9]+(?:\.[a-z0-9]+)+\b/gi) || []).map(normalizarIdentidadTecnica);
    // No interpreto un nombre compuesto desconocido como otro integrante: puede ser un calificativo de toda la lista.
    return capacidades.every(nombre => /^[a-z0-9]+$/.test(nombre) || nombresConPunto.includes(nombre)
        || nombresConocidos.has(nombre) || nombresEvaluados.includes(nombre)) ? capacidades : [];
}

function capacidadesNegadasPorNi(literal, nombresConocidos, nombresEvaluados) {
    const [declaracion, ...incisos] = literal.split(SEPARADOR_INCISOS_AUSENCIA);
    if (CORTA_LISTA_NEGADA.test(literal) || incisos.length > 1) return [];
    const capacidades = integrantesDeNegacion(declaracion, nombresConocidos, nombresEvaluados);
    if (capacidades.length < 2) return [];
    if (!incisos.length) return capacidades;
    const exceptuada = capacidadConSalvedad(incisos[0]);
    return capacidades.includes(exceptuada) ? capacidades.filter(capacidad => capacidad !== exceptuada) : [];
}

function separarAusenciasDeseables(oracion) {
    const declaraciones = oracion.split(PAUSA_ANTES_DE_OTRA_AUSENCIA);
    if (declaraciones.length === 1) return declaraciones;
    // Una salvedad, incluso tras punto y coma, puede alcanzar a toda la serie de negaciones.
    const independientes = declaraciones.every(declaracion => {
        const [negacion, ...incisos] = declaracion.split(SEPARADOR_INCISOS_AUSENCIA);
        if (!incisos.length) return true;
        if (incisos.length !== 1) return false;
        const capacidad = normalizarCapacidad(normalizarIdentidadTecnica(negacion).replace(PREFIJO_AUSENCIA, ''));
        const exceptuada = capacidadConSalvedad(incisos[0]);
        return Boolean(exceptuada) && exceptuada === capacidad;
    });
    return independientes ? declaraciones : [oracion];
}

function sujetoDeSalvedadSingular(serie, nombresConocidos) {
    const [, declaracion, salvedad] = serie.match(/^([^,;]+)[,;]([^,;]+)$/) ?? [];
    if (!salvedad) return '';
    const nombres = integrantesDeNegacion(declaracion, nombresConocidos);
    if (nombres.length !== 1 || /\s+(?:y|e|o|u)\s+/i.test(nombres[0])) return '';
    return SALVEDAD_SIN_SUJETO.test(normalizarIdentidadTecnica(salvedad)) || capacidadConSalvedad(salvedad) === nombres[0]
        ? nombres[0] : '';
}

function separarTrasSalvedadPropia(serie, nombresConocidos) {
    const segmentos = [];
    let inicio = 0;
    for (const { index, 0: pausa } of serie.matchAll(PAUSA_ENTRE_NEGACIONES_DE_SERIE)) {
        const previo = serie.slice(inicio, index);
        // Sin un cierre inequívoco queda una negación pendiente; el resto pertenece a la misma serie.
        if (!sujetoDeSalvedadSingular(previo, nombresConocidos)) break;
        segmentos.push(previo);
        inicio = index + pausa.length;
    }
    segmentos.push(serie.slice(inicio));
    return segmentos;
}

function prepararContrasteAusencia(candidato, normalizarRotuloAusencia = false) {
    const ausencias = new Map(candidato.conocimientos_ausentes.map(nombre => [normalizarCapacidad(nombre), nombre]));
    const stackIdentidades = candidato.stack_tecnologico.map(normalizarCapacidad);
    const nombresConocidos = normalizarRotuloAusencia && new Set([...ausencias.keys(), ...stackIdentidades,
        ...candidato.tecnologias_detalle.map(({ nombre }) => normalizarCapacidad(nombre))]);
    const separadorLineas = normalizarRotuloAusencia
        ? new RegExp(String.raw`\r?\n(?![ \t]*${INICIO_SALVEDAD_AUSENCIA})`, 'i') : /\r?\n/;
    // Una pregunta o una frase citada no acredita una ausencia actual.
    const campos = [candidato.perfil_profesional, candidato.limitaciones_explicitas].filter(texto => typeof texto === 'string');
    const esLimitacionPropia = linea => !/[¿?«»“”"'‘’`~<>]/.test(linea);
    const limitaciones = campos.flatMap(texto => {
        const proyectada = proyectarOrigenDeCitas(normalizarBloquesDeOrigen(texto));
        return proyectada.rangosCitados.length || proyectada.fuente.split(SEPARADOR_CLAUSULAS_PERFIL).some(abreAtribucionDePerfil)
            ? clausulasPropiasDePerfil(proyectada, false, normalizarRotuloAusencia ? CONTINUACION_AUSENCIA : null)
            : texto.split(separadorLineas);
    }).filter(esLimitacionPropia);
    const tramosDeLimitacion = normalizarRotuloAusencia
        ? limitaciones.flatMap(linea => separarTrasSalvedadPropia(linea, nombresConocidos)) : limitaciones;
    // Conservo la serie de negaciones hasta determinar el alcance de sus salvedades.
    const separadorAusencias = normalizarRotuloAusencia
        ? new RegExp(String.raw`(?:\.(?:\s+|$)|[!?]|(?:;(?![ \t]*${PREDICADO_AUSENCIA_TRAS_PAUSA})|\n)(?!\s*${INICIO_SALVEDAD_AUSENCIA}))+`, 'i')
        : /(?:\.(?:\s+|$)|[,!?;]|\r?\n)+/;
    const ausenciasConSalvedad = new Set();
    if (normalizarRotuloAusencia) {
        const seriesPropias = campos.filter(texto => /\b(?:salvo|excepto)\b/i.test(texto))
            .flatMap(texto => clausulasPropiasDePerfil(proyectarOrigenDeCitas(texto), false, CONTINUACION_AUSENCIA_MULTILINEA))
            .filter(esLimitacionPropia)
            .flatMap(serie => separarTrasSalvedadPropia(serie, nombresConocidos));
        for (const serie of seriesPropias) {
            const sujeto = sujetoDeSalvedadSingular(serie, nombresConocidos);
            if (sujeto) ausenciasConSalvedad.add(sujeto);
        }
        // Normalizo el salto sólo para resolver el alcance, nunca para acreditar una ausencia literal.
        const seriesMultilinea = seriesPropias.filter(serie => serie.search(PAUSA_MULTILINEA_DE_SERIE) !== -1)
            .map(serie => serie.replaceAll(PAUSA_MULTILINEA_DE_SERIE, '$1 '));
        for (const tramo of [...tramosDeLimitacion, ...seriesMultilinea].flatMap(linea => linea.split(separadorAusencias))) {
            const [, declaraciones, salvedad] = tramo.match(/^(.*)[,;]([^,;]*)$/s) ?? [];
            if (!SALVEDAD_DE_AMBAS_CAPACIDADES.test(normalizarIdentidadTecnica(salvedad))) continue;
            const porDeclaracion = declaraciones.split(PAUSA_ANTES_DE_OTRA_AUSENCIA)
                .map(declaracion => integrantesDeNegacion(declaracion, nombresConocidos));
            const integrantes = porDeclaracion.flat();
            if (porDeclaracion.every(nombres => nombres.length) && integrantes.length === 2 && integrantes[0] !== integrantes[1]) {
                integrantes.forEach(nombre => ausenciasConSalvedad.add(nombre));
            }
        }
    }
    const acreditarAusencia = (item, vigilado) => {
        const identidadItem = normalizarIdentidadTecnica(item.requisito);
        const clave = claveRequisito(item);
        const baseSinNivel = tecnologiaSinNivelIdentidad(item.requisito);
        const identidadOferta = normalizarIdentidadTecnica(item.evidencia_oferta);
        const cita = ` ${identidadOferta} `;
        const base = ` ${baseSinNivel} `;
        const primera = cita.indexOf(base);
        // Una cita con varias menciones de la misma tecnología no acredita una ausencia de nivel inequívoca.
        const calificacionOferta = primera >= 0 && primera === cita.lastIndexOf(base) && calificacionDeTecnologia(identidadOferta, baseSinNivel);
        const conCalificacionOferta = calificacionOferta && baseSinNivel === clave ? `${clave} ${calificacionOferta}` : null;
        const nombresExactos = [...new Set([identidadItem, clave, ...(vigilado ? [vigilado] : [])].filter(Boolean))];
        const nombresAusencia = [...new Set([...nombresExactos,
            ...(baseSinNivel && baseSinNivel !== clave ? [baseSinNivel] : []),
            ...(conCalificacionOferta ? [conCalificacionOferta] : []),
        ])];
        const ausenciaDeclarada = nombresAusencia.map(nombre => ausencias.get(nombre)).find(Boolean);
        const niegaRequisito = literal => {
            const clausula = normalizarIdentidadTecnica(literal);
            const prefijo = clausula.match(PREFIJO_AUSENCIA)?.[0];
            if (!prefijo) return false;
            const negada = clausula.slice(prefijo.length);
            return nombresAusencia.includes(negada) || (normalizarRotuloAusencia && (
                nombresAusencia.includes(normalizarCapacidad(negada))
                || capacidadesNegadasPorNi(literal, nombresConocidos, nombresExactos).some(capacidad => nombresAusencia.includes(capacidad))));
        };
        const buscarAusenciaLiteral = lineas => lineas.find(niegaRequisito)?.trim()
            || lineas.flatMap(linea => linea.split(separadorAusencias))
                .flatMap(tramo => normalizarRotuloAusencia ? separarAusenciasDeseables(tramo) : [tramo])
                .map(tramo => tramo.trim()).find(niegaRequisito);
        // Los segmentos nuevos sólo aportan evidencia si el recorrido anterior no encontró una cita válida.
        const ausenciaLiteral = buscarAusenciaLiteral(limitaciones)
            || (normalizarRotuloAusencia ? buscarAusenciaLiteral(tramosDeLimitacion) : undefined);
        return !nombresExactos.some(nombre => stackIdentidades.includes(nombre)) && (ausenciaDeclarada || ausenciaLiteral);
    };
    return { ausencias, stackIdentidades, acreditarAusencia, ausenciasConSalvedad };
}

function construirContextoDeVeto(textoOferta, paraDesgloseDeseable = false) {
    const fuente = proyectarFormatoDeVeto(textoOferta);
    // Los rangos y el equipo del veto proceden de la misma vista estructural del aviso.
    const { fuente: proyectada, vista, citasHtml, comillas, enunciados, bloques } = proyectarOrigenDeCitas(normalizarBloquesDeOrigen(fuente));
    const mapa = mapearOrigenCrudo(proyectada);
    const bloqueDeCita = citasHtml.length ? (inicio, fin) => {
        const desde = mapa.chars[inicio]?.inicio;
        const hasta = mapa.chars[fin - 1]?.fin;
        return citasHtml.find(([abre, cierra]) => abre <= desde && hasta <= cierra);
    } : undefined;
    // Separo la apertura interrogativa sólo en la vista de cláusulas, sin cambiar la fuente ni sus offsets.
    const clausulas = extraerClausulasConContexto(paraDesgloseDeseable ? vista.replaceAll('¿', ';') : vista,
        true, true, bloqueDeCita, paraDesgloseDeseable);
    const tramos = tramosDeVetoConOrigen(clausulas, mapa, citasHtml, comillas);
    return { fuente, mapa, clausulas, tramos, equipos: equiposDeclaradosDeVacante(tramos), citasHtml, comillas,
        rangosCitados: bloques.concat(enunciados) };
}

function encabezadoAfirmativoPropio({ rangoEncabezado }, { mapa, preguntas, comillas, rangosCitados }) {
    if (!rangoEncabezado) return false;
    const [inicio, fin] = rangoEncabezado;
    const desde = mapa.chars[inicio]?.inicio;
    const hasta = mapa.chars[fin - 1]?.fin;
    const encabezado = mapa.origenTexto.slice(inicio, fin);
    return desde !== undefined && hasta !== undefined
        && !/\b(?:no|tampoco) (?:(?:es|son|resultan?) )?(?:deseables?|opcional(?:es)?)\b/.test(encabezado)
        && [preguntas, comillas, rangosCitados].every(rangos => !solapaCita(rangos, desde, hasta));
}

const SEPARADOR_SUJETO_COORDINADO = /[,;]|\s+(?:y|e)\s+/i;
const integrantesDeRequisito = requisito => quitarPreposicionRepetida(requisito.split(SEPARADOR_SUJETO_COORDINADO)).filter(Boolean);
const sujetoConPredicadoDeseable = frase => frase.match(/^(?:se valoran?|valoramos)\s+(.+?)[.!]?$/i)?.[1]
    ?? frase.match(/^(.+?)(?:\s+(?:es|son|resultan?))?\s+(?:deseables?|opcional(?:es)?)[.!]?$/i)?.[1]
    ?? frase.match(/^(.+?)\s+es\s+un\s+plus[.!]?$/i)?.[1];

function acreditaDeseablePropio(item, contexto, requisito) {
    const identidad = normalizarIdentidadTecnica(item.evidencia_oferta);
    if (!requisito || !contieneTokenNormalizado(identidad, requisito)) return false;
    const evidencia = normalizarTextoComparacion(item.evidencia_oferta);
    const { mapa, comillas, preguntas, tramosSinInterrogaciones, rangosAfirmativos } = contexto;
    const deseable = origenDeCita(contexto, evidencia, identidad).propias.some(({ rango: [desde, hasta], cubiertos }) => {
        if (solapaCita(comillas, mapa.chars[desde].inicio, mapa.chars[hasta - 1].fin)) return false;
        return cubiertos.some(({ cita }) => {
            const literal = literalClausula(cita);
            const { texto: crudo, inicioCrudo } = extraerLiteralEnRango(mapa, cita.inicio, cita.fin, literal);
            if (inicioCrudo === undefined) return false;
            const finCrudo = inicioCrudo + crudo.length;
            const siguiente = mapa.texto.slice(finCrudo).trimStart();
            // La vista normalizada pierde los signos, incluso si la pregunta contiene varias cláusulas.
            if (solapaCita(preguntas, inicioCrudo, finCrudo) || /[¿?]/.test(crudo)
                || mapa.texto.slice(0, inicioCrudo).trimEnd().endsWith('¿') || siguiente.startsWith('?')) return false;
            // La marca afirmativa debe calificar a este sujeto, no sólo aparecer cerca.
            const frase = crudo.trim();
            const sujeto = sujetoConPredicadoDeseable(frase)
                ?? (siguiente.startsWith(')') ? frase.match(/^(.+?)\s+\(\s*(?:deseables?|opcional(?:es)?)$/i)?.[1] : null)
                ?? (cita.texto === `deseable ${literal}` && encabezadoAfirmativoPropio(cita, contexto) ? crudo : null);
            // La negación puede aplicar a una lista completa, no sólo al último integrante.
            if (!sujeto || /\b(?:no|tampoco)\b/.test(normalizarTextoComparacion(sujeto))) return false;
            return normalizarCapacidad(sujeto) === requisito
                || integrantesDeRequisito(sujeto).some(nombre => normalizarCapacidad(nombre) === requisito);
        });
    });
    if (!deseable) return false;
    // El recorte o la agrupación del proveedor no pueden ocultar una obligación afirmativa de la vacante actual.
    const capacidades = new Set([requisito, ...integrantesDeRequisito(item.requisito).map(normalizarCapacidad).filter(Boolean)]);
    return ![...capacidades].some(capacidad => {
        const nombre = normalizarTextoComparacion(capacidad);
        return pruebaObligacionDeOferta(nombre, capacidad, nombre, capacidad,
            tramosSinInterrogaciones, contexto.equipos, mapa, {
                rangos: rangosAfirmativos, rangosCitados: contexto.rangosCitados, contrasteDeseable: true,
            });
    });
}

/** Una corrección del desglose deseable no modifica la decisión de elegibilidad. */
function corregirDeseablesNoAcreditados(resultado, oferta, preferencias, deseablesSinCitaVerificada) {
    const original = resultado.explicacion;
    if (!original?.no_cumplidos?.some(item => item.tipo === 'deseable')) return resultado;
    const contexto = construirContextoDeVeto(oferta.descripcion, true);
    // Sin «¿», la pregunta continúa tras coma o punto y coma aunque cambie de línea.
    const interrogacion = /¿[^¿?]*\?|(?:^|(?<=[\r\n!?])|(?<=\.\s))(?:(?!\.(?:\s|$))(?:[;,][^\S\r\n]*\r?\n(?=[^\S\r\n]*\S)|[^¿?!\r\n]))+\?/g;
    const { mapa } = contexto;
    contexto.preguntas = Array.from(mapa.texto.matchAll(interrogacion), m => [m.index, m.index + m[0].length]);
    contexto.rangosAfirmativos = [];
    // Mantengo las posiciones y la contigüidad original al excluir el contenido de las preguntas.
    contexto.tramosSinInterrogaciones = contexto.tramos.map(tramo => {
        const { inicio, fin } = tramo.cita;
        const comienzo = mapa.chars[inicio];
        const final = mapa.chars[fin - 1];
        if (!comienzo || !final || solapaCita(contexto.preguntas, comienzo.inicio, final.fin)) {
            return { ...tramo, atribuida: true, atribuidaCompleta: true };
        }
        contexto.rangosAfirmativos.push([inicio, fin]);
        const literal = literalClausula(tramo.cita);
        // El predicado obligatorio explícito se contrasta aunque la sección declare deseables.
        if (tramo.cita.texto === `deseable ${literal}`
            || (tramo.cita.rangoEncabezado && !encabezadoAfirmativoPropio(tramo.cita, contexto))) {
            return { ...tramo, cita: { ...tramo.cita, texto: literal } };
        }
        return tramo;
    });
    const { candidato } = construirPerfilEfectivoCanonico(preferencias);
    const { acreditarAusencia, stackIdentidades, ausenciasConSalvedad } = prepararContrasteAusencia(candidato, true);
    const hechos = [candidato.perfil_profesional, candidato.limitaciones_explicitas].filter(texto => typeof texto === 'string');
    const afirmaciones = hechos.flatMap(clausulasPropiasDelHecho);
    const ausenciasDetalle = new Map(candidato.tecnologias_detalle.filter(({ nivel }) => nivel === 'ninguno')
        .map(({ nombre }) => [normalizarCapacidad(nombre), `${nombre}: nivel ninguno`]));
    const contradiceAusencia = requisito => stackIdentidades.includes(requisito) || ausenciasConSalvedad.has(requisito) || afirmaciones.some(clausula => {
        const identidad = normalizarIdentidadTecnica(clausula);
        // «Salvo lo básico de Redis» contradice una ausencia total de Redis, no la de otro integrante.
        if (clausula.split(SEPARADOR_INCISOS_AUSENCIA).some(inciso => capacidadConSalvedad(inciso) === requisito)) return true;
        return contieneTokenNormalizado(identidad, requisito) && afirmaCapacidadActual(
            normalizarTextoComparacion(clausula), normalizarTextoComparacion(requisito), hechos,
            identidad, requisito, clausula, { stackIdentidades, contrasteDeAusencia: true });
    });
    const evidenciaDeAusencia = item => acreditarAusencia(item) || ausenciasDetalle.get(claveRequisito(item));
    const porConfirmar = [...(original.por_confirmar || [])];
    const noCumplidos = [];
    let cambio = false;
    for (const item of original.no_cumplidos) {
        const requisito = claveRequisito(item);
        const esDeseable = item.tipo === 'deseable';
        if (!esDeseable || !acreditaDeseablePropio(item, contexto, requisito)) {
            if (esDeseable) deseablesSinCitaVerificada?.add(item);
            noCumplidos.push(item);
            continue;
        }
        const integrantes = integrantesDeRequisito(item.requisito);
        let ausencia = evidenciaDeAusencia(item);
        if (!ausencia && integrantes.length > 1) {
            const evidencias = integrantes.map(nombre => evidenciaDeAusencia({ ...item, requisito: nombre }));
            if (evidencias.every(Boolean)) ausencia = [...new Set(evidencias)].join('\n');
        }
        if (ausencia && !contradiceAusencia(requisito)
            && (integrantes.length < 2 || !integrantes.some(nombre => contradiceAusencia(normalizarCapacidad(nombre))))) {
            cambio ||= item.evidencia_perfil !== ausencia;
            noCumplidos.push(item.evidencia_perfil === ausencia ? item : { ...item, evidencia_perfil: ausencia,
                explicacion: 'Ausencia confirmada en el perfil.' });
            continue;
        }
        cambio = true;
        const duda = { ...item, evidencia_perfil: '', explicacion: 'Deseable sin evidencia confirmada en el perfil.' };
        const duplicada = porConfirmar.findIndex(otra => otra.tipo === 'deseable' && claveRequisito(otra) === requisito);
        if (duplicada >= 0) porConfirmar[duplicada] = duda;
        else if (!porConfirmar.some(otra => claveRequisito(otra) === requisito)) porConfirmar.push(duda);
    }
    return cambio ? { ...resultado, explicacion: { ...original, no_cumplidos: noCumplidos, por_confirmar: porConfirmar } } : resultado;
}

const COPULA_DESEABLE = '(?:es|son|resultan?|se consideran?) ';
const COPULA_OPCIONAL = '(?:es|son|resultan?|se consideran?|serian?|siguen? siendo|pueden? ser)';
const COPULA_PLURAL_OPCIONAL = /^(?:son|resultan|se consideran|serian|siguen siendo|pueden ser)$/;
const GRADO_OPCIONAL = '(?:muy|mas|menos|bastante|algo|poco|tan|bien|si|no|solo|[a-z]+mente)';
const CONECTOR_OPCIONAL = '(?:pero|aunque|sino|tambien|ademas|incluso|asimismo|igualmente|aun|asi|sin embargo)';
const MODIFICADOR_TRAS_COPULA = `(?:${GRADO_OPCIONAL}|tambien|ademas|incluso)`;
const ADJETIVO_OPCIONAL = '(?:deseables?|opcional(?:es)?|preferibles?|preferentes?|valorables?|un (?:(?:gran|buen|verdadero) )?plus|nice to have|optional|preferred)';
const NEGACION_OBLIGATORIA = `(?:no (?:${COPULA_OPCIONAL} )?(?:(?:un )?requisitos? )?(?:${MARCADOR_OBLIGATORIO}|necesari[oa]s?|indispensables?))`;
const SEPARADOR_PREDICADOS_DUDA_MIXTA = new RegExp(`${SEPARADOR_PREDICADOS_TECNICOS.source}| (?:y|e) (?=`
    + `${COPULA_DESEABLE}(?:${MODIFICADOR_TRAS_COPULA} )*(?:deseables?|opcional(?:es)?)\\b)`);
const PREFIJO_DESEABLE_CON_SUJETO = new RegExp(
    `^(?:(?:pero|aunque|sino|tambien|ademas|incluso|asimismo|igualmente) )?(?:(?:se valoran?|valoramos)(?: (?:muy|mucho|bastante|algo|poco|bien|si|tambien|ademas|incluso|[a-z]+mente))?|${COPULA_OPCIONAL} (?:${MODIFICADOR_TRAS_COPULA} )*${ADJETIVO_OPCIONAL}) (.+)$`
);
const PREDICADO_SUFIJO_CON_VERBO = new RegExp(
    `(?:^|[\\s,;]+)(?:(?:${CONECTOR_OPCIONAL}[\\s,;]+)*${NEGACION_OBLIGATORIA}(?:[\\s,;]+(?:(?:${CONECTOR_OPCIONAL}|${COPULA_OPCIONAL}|${GRADO_OPCIONAL}) )*(?:${ADJETIVO_OPCIONAL}))?`
    + `|(?:${CONECTOR_OPCIONAL}[\\s,;]+)*(${COPULA_OPCIONAL}) (?:${MODIFICADOR_TRAS_COPULA} )*${ADJETIVO_OPCIONAL})`
    + `(?:$|[,\\s;]+(?:para|en|como|pero|aunque|no)\\b|[,;])`
);
const PREDICADO_SUFIJO_ADJETIVO = new RegExp(
    `(?:^|[\\s,;]+)(?:(?:${CONECTOR_OPCIONAL}|${GRADO_OPCIONAL})[\\s,;]+)*${ADJETIVO_OPCIONAL}`
    + `(?:$|[,\\s;]+(?:para|en|como|pero|aunque|no)\\b|[,;])`
);
const INTRODUCTOR_CLAUSULA_SUJETO = /^(?:(?:pero|aunque|sino|tambien|ademas|incluso|asimismo|igualmente|por ejemplo|en cambio|sin embargo|por otro lado|a su vez|[a-z]+mente)(?:,\s*|\s+))+/i;
const MODIFICADOR_ANTE_ITEM = /^(?:(?:tambien|ademas|incluso|asimismo|igualmente|especialmente|particularmente|principalmente|idealmente|preferentemente|por ejemplo)\s+)+/i;
const PREFIJO_CAPACIDAD_CRUDO = /^(?:experiencia|conocimientos?|manejo|dominio|uso) (?:con|en|de) /i;
const PALABRA_NIVEL_ES = '(?:basic[oa]s?|intermedi[oa]s?|avanzad[oa]s?|inicial(?:es)?|elemental(?:es)?|principiantes?|medi[oa]s?|expert[oa]s?|solid[oa]s?|practic[oa]s?|teoric[oa]s?|(?:junior|jr|trainee|ssr|semi\\s+senior|semisenior|senior|sr|lead)\\+?)';
const PALABRA_NIVEL_EN = '(?:basic|intermediate|advanced|beginner|expert|mid\\+?)';
const PALABRA_NIVEL_TODOS = `(?:${PALABRA_NIVEL_ES}|${PALABRA_NIVEL_EN})`;
const CONECTOR_RANGO_NIVEL = '(?:\\s*[,/]\\s*|\\s+(?:a|al|hasta|y/o|o|u|y|e|or|to)\\s+|\\s+)(?:nivel\\s+)?';
const PREFIJO_NIVEL_OPCIONAL = '(?:(?:(?:a|de|en|con)\\s+)?nivel\\s+|(?:de|entre)\\s+)';
const RANGO_NIVEL_TODOS = `${PALABRA_NIVEL_TODOS}(?:(?:\\s+(?:a|al|hasta|y/o|o|u|y|e|or|to))?(?:\\s+nivel)?\\s+${PALABRA_NIVEL_TODOS})*`;
const RANGO_NIVEL_ES = `${PALABRA_NIVEL_ES}(?:(?:\\s+(?:a|al|hasta|y/o|o|u|y|e|or))?(?:\\s+nivel)?\\s+${PALABRA_NIVEL_ES})*`;
const SOLO_NIVEL_OPCIONAL = new RegExp(`^${PREFIJO_NIVEL_OPCIONAL}?${RANGO_NIVEL_TODOS}$`, 'i');
const SUFIJO_NIVEL_OPCIONAL = new RegExp(`\\s+${PREFIJO_NIVEL_OPCIONAL}?${RANGO_NIVEL_ES}$`, 'i');
const SECUENCIA_RANGO_NIVEL = new RegExp(
    `(?<=^|[\\s,;/])(?:${PALABRA_NIVEL_ES}(?:${CONECTOR_RANGO_NIVEL}${PALABRA_NIVEL_ES})+|${PALABRA_NIVEL_EN}(?:${CONECTOR_RANGO_NIVEL}${PALABRA_NIVEL_EN})+)(?=$|[\\s,;/])`,
    'gi'
);
const SEPARADOR_INTERNO_RANGO_NIVEL = /(?:\s*[,/]\s*|\s+(?:a|al|hasta|y\/o|o|u|y|e|or|to)\s+)(?:nivel\s+)?/gi;
const MARCA_IDENTIDAD_TECNICA = /[A-Z0-9+#]|\.[A-Za-z0-9]/;
const SEPARADOR_SUJETO_DESEABLE = /\s+(?:y\/o|y|e|o|u|or)\s+|\s*[,;/]\s*/i;
const dividirSujetoDeseable = texto => String(texto || '')
    .replace(SECUENCIA_RANGO_NIVEL, tramo => tramo.replace(SEPARADOR_INTERNO_RANGO_NIVEL, ' ').replace(/\s+/g, ' ').trim())
    .split(SEPARADOR_SUJETO_DESEABLE)
    .filter(Boolean);
const PALABRA_NO_SUJETO_DESEABLE = new RegExp(
    `\\b(?:pero|aunque|sino|mas|menos|ni|si|no|pues|bien|ya|aun|todavia|tambien|tampoco|incluso|ademas|asimismo|igualmente|mientras|cuando|donde|embargo|obstante`
    + `|muy|much[oa]s?|poc[oa]s?|algo|bastante|demasiado|tan|tant[oa]s?|casi|solo|hoy|ahora|luego|siempre|nunca|jamas|nada|aqui|alli|asi|ideal|posible`
    + `|est[eao]s?|es[eao]s?|aquell?[oa]s?|ello|mism[oa]s?|dich[oa]s?|anterior(?:es)?|mencionad[oa]s?|sus?|tus?|mis?|nuestr[oa]s?`
    + `|requisitos?|exigencias?|tecnologias?|herramientas?|capacidades?|habilidades?|puntos?|items?|aspectos?|criterios?|detalles?|uso|seniority`
    + `|serian?|eran?|fue|fueron|sean?|sido|siendo|resultan?|parecen?|quedan?|siguen?|estan?|estar|hay|haber|pueden?|podrian?|deben?|deberian?`
    + `|consideran?|valoran?|valoramos|requieren?|exigen?|necesitan?|piden?|pedimos`
    + `|${MARCADOR_OBLIGATORIO}|necesari[oa]s?|indispensables?|deseables?|opcional(?:es)?|preferibles?|preferentes?|valorables?|plus|optional|preferred`
    + `|recomendad[oa]s?|recomendables?|sugerid[oa]s?|valorad[oa]s?|apreciad[oa]s?|apreciables?|estimad[oa]s?|preferid[oa]s?|desead[oa]s?|optativ[oa]s?|facultativ[oa]s?|potestativ[oa]s?|discrecional(?:es)?|voluntari[oa]s?|adicional(?:es)?|complementari[oa]s?|secundari[oa]s?|accesori[oa]s?|extras?|auxiliar(?:es)?|favorables?|convenientes?|ventajos[oa]s?|positiv[oa]s?|util(?:es)?|valios[oa]s?|beneficios[oa]s?|bienvenid[oa]s?|interesantes?|importantes?|relevantes?|buen[oa]s?|mejor(?:es)?|imprescindibles?|mandatori[oa]s?|exigid[oa]s?|exigibles?|forzos[oa]s?|estrict[oa]s?|esencial(?:es)?|fundamentales?|prioritari[oa]s?|critic[oa]s?|recommended|suggested|appreciated|valued|desirable|beneficial|helpful|useful|bonus`
    + `|aconsejables?|aconsejad[oa]s?|adecuad[oa]s?|apropiad[oa]s?|oportun[oa]s?|optim[oa]s?|provechos[oa]s?|sumatori[oa]s?|suplementari[oa]s?|plausibles?|aceptables?|esperables?|esperad[oa]s?|buscad[oa]s?|solicitad[oa]s?|ponderad[oa]s?|previst[oa]s?|indicad[oa]s?|aclarad[oa]s?|destacables?|notables?|agradecibles?|grat[oa]s?|razonables?|viables?|factibles?`
    + `|[a-z]+mente|[a-z]+(?:ar|er|ir)l[oa]s?)\\b`
);
const MOTIVO_EXTRACTO_INSUFICIENTE = 'El extracto no aporta evidencia de cumplimiento suficiente; el título no acredita elegibilidad.';

const normalizarClausulaOpcionalConCaso = texto => String(texto || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9+#.,;/\s]/g, ' ').replace(/\s+/g, ' ')
    .replace(/[.!?]+$/, '').trim();

function extraerSujetoOpcional(texto, { permiteSinCopula = false } = {}) {
    const clausulaConCaso = normalizarClausulaOpcionalConCaso(texto);
    if (!clausulaConCaso) return null;
    const clausula = clausulaConCaso.toLowerCase();
    const limpiarIntroductor = bruto => {
        const recortado = bruto.replace(/[,;\s]+$/, '').trim();
        if (!recortado) return null;
        const limpio = recortado.replace(INTRODUCTOR_CLAUSULA_SUJETO, '').trim();
        return limpio || recortado;
    };
    const prefijo = clausula.match(PREFIJO_DESEABLE_CON_SUJETO);
    if (prefijo) return limpiarIntroductor(clausulaConCaso.slice(prefijo[0].length - prefijo[1].length));
    const sufijoVerbo = clausula.match(PREDICADO_SUFIJO_CON_VERBO);
    if (sufijoVerbo) {
        const candidato = limpiarIntroductor(clausulaConCaso.slice(0, sufijoVerbo.index));
        if (!candidato) return null;
        if (!permiteSinCopula && sufijoVerbo[1] && COPULA_PLURAL_OPCIONAL.test(sufijoVerbo[1])) {
            const integrantes = dividirSujetoDeseable(candidato);
            if (integrantes.length < 2 && !/\bconocimientos\b/i.test(candidato)) return null;
        }
        return candidato;
    }
    if (!permiteSinCopula) return null;
    const sufijoAdjetivo = clausula.match(PREDICADO_SUFIJO_ADJETIVO);
    if (!sufijoAdjetivo) return null;
    return limpiarIntroductor(clausulaConCaso.slice(0, sufijoAdjetivo.index));
}

function esSujetoTecnicoDistinto(sujetoCrudo, identidadReq) {
    if (!sujetoCrudo) return false;
    const completo = normalizarIdentidadTecnica(sujetoCrudo);
    if (!completo || contieneTokenNormalizado(completo, identidadReq)) return false;
    const partes = quitarPreposicionRepetida(dividirSujetoDeseable(sujetoCrudo)).filter(Boolean);
    if (!partes.length) return false;
    const integrantes = partes.map(parte => {
        const sinMod = parte.replace(MODIFICADOR_ANTE_ITEM, '').trim() || parte;
        const tienePrefijoCapacidad = PREFIJO_CAPACIDAD_CRUDO.test(sinMod);
        const sinPrefijo = sinMod.replace(PREFIJO_CAPACIDAD_CRUDO, '').trim();
        const nucleoCrudo = SOLO_NIVEL_OPCIONAL.test(sinPrefijo) ? '' : sinPrefijo.replace(SUFIJO_NIVEL_OPCIONAL, '').trim();
        const nombre = normalizarCapacidad(nucleoCrudo).replace(/^uso de /, '');
        return {
            seguro: Boolean(nombre)
                && !contieneTokenNormalizado(nombre, identidadReq)
                && esTecnologiaCompacta(nombre)
                && !PALABRA_NO_SUJETO_DESEABLE.test(nombre),
            tieneIdentidadTecnica: tienePrefijoCapacidad || MARCA_IDENTIDAD_TECNICA.test(nucleoCrudo),
        };
    });
    return integrantes.every(item => item.seguro) && integrantes.some(item => item.tieneIdentidadTecnica);
}

function obligacionAnteDeseableAjeno(mapa, inicioPredicado, finClausula, finAncla, identidadReq) {
    if (finAncla === finClausula) return;
    const prefijo = mapa.origenTexto.slice(inicioPredicado, finAncla);
    if (noObligatoriaEnOferta({ texto: prefijo })) return;
    const { texto, inicioCrudo } = extraerLiteralEnRango(mapa, inicioPredicado, finAncla, prefijo);
    if (inicioCrudo === undefined || !predicadoExigeRequisito(normalizarIdentidadTecnica(texto), identidadReq)) return;
    const finCrudo = mapa.chars[finClausula - 1].fin;
    const trasClausula = mapa.texto.slice(finCrudo).trimStart();
    if (/^\)?\s*\?/.test(trasClausula) || mapa.texto.slice(0, inicioCrudo).trimEnd().endsWith('¿')) return;
    const cola = mapa.texto.slice(inicioCrudo + texto.length, finCrudo).trim();
    // Leo el grupo entero: una coma interna no borra una mención posterior del requisito.
    const inciso = trasClausula.startsWith(')') ? cola.match(/^\(([^()]*)$/)?.[1] : null;
    if (inciso !== null && noObligatoriaEnOferta({ texto: normalizarTextoComparacion(inciso) })) {
        if (contieneTokenNormalizado(normalizarIdentidadTecnica(inciso), identidadReq)) return false;
        return esSujetoTecnicoDistinto(extraerSujetoOpcional(inciso, { permiteSinCopula: true }), identidadReq);
    }
    const coordinado = cola.match(/^(?:[,;]\s*(?:(?:y|e)\s+)?|(?:y|e|pero|aunque)\s+)(.+)$/i);
    if (coordinado && noObligatoriaEnOferta({ texto: normalizarTextoComparacion(coordinado[1]) })) {
        if (contieneTokenNormalizado(normalizarIdentidadTecnica(coordinado[1]), identidadReq)) return false;
        const permiteSinCopula = /^[,;]/.test(cola);
        return esSujetoTecnicoDistinto(extraerSujetoOpcional(coordinado[1], { permiteSinCopula }), identidadReq);
    }
}

function citaAnclaObligacionEnClausulaMixta(contexto, evidencia, identidadEvidencia, requisito, identidadReq) {
    const { mapa } = contexto;
    const anclas = rangosDeCitaTecnica(mapa, requisito, identidadReq);
    return origenDeCita(contexto, evidencia, identidadEvidencia).propias.some(({ rango: [inicioCita, finCita], cubiertos }) => {
        const anclasCitadas = anclas.filter(([inicio, fin]) => inicio >= inicioCita && fin <= finCita);
        return anclasCitadas.length > 0 && cubiertos.some(({ cita }) => {
            const { texto } = extraerLiteralEnRango(mapa, cita.inicio, cita.fin, literalClausula(cita));
            const fragmentos = texto.split(',').flatMap(tramo => normalizarTextoComparacion(tramo)
                .split(SEPARADOR_PREDICADOS_DUDA_MIXTA)).filter(Boolean);
            let cursor = cita.inicio;
            return fragmentos.some(fragmento => {
                const { texto, inicioCrudo, inicioNorm, finNorm } = extraerLiteralEnRango(mapa, cursor, cita.fin, fragmento);
                cursor = finNorm;
                if (inicioCrudo === undefined) return false;
                const obligacionSeparada = fragmentos.length > 1 && !noObligatoriaEnOferta({ texto: fragmento })
                    && predicadoExigeRequisito(normalizarIdentidadTecnica(texto), identidadReq);
                // Si reconozco el alcance opcional en la fuente, no lo reemplazo por un fragmento más corto.
                return anclasCitadas.some(([inicio, fin]) => inicio >= inicioNorm && fin <= finNorm
                    && (obligacionAnteDeseableAjeno(mapa, inicioNorm, cita.fin, fin, identidadReq) ?? obligacionSeparada));
            });
        });
    });
}

/** Conservo afinidad y evidencia sin confundir elegibilidad desconocida con rechazo. */
function resolverElegibilidad(resultado, oferta, preferencias, respuestaNueva) {
    if (resultado.error || resultado.invalido || resultado.inconsistente) return resultado;
    const original = resultado.explicacion || { cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [] };
    const parcial = oferta.descripcion_completitud === 'parcial' || oferta.origen_descripcion === 'tarjeta';
    const usaProcedencia = Object.hasOwn(original, INSUFICIENCIA_CRUDA);
    const esMarcador = item => esInsuficienciaExplicita(item) && (!usaProcedencia || item[INSUFICIENCIA_CRUDA] === true);
    const contrasteAcotado = !resultado.match && !usaProcedencia && !original.por_confirmar?.some(esMarcador);
    const exclusionesObligatorias = new Set((original.exclusiones || []).filter(item => item.tipo === 'obligatorio').map(claveRequisito));
    const duplicaExclusion = item => exclusionesObligatorias.has(claveRequisito(item));
    const requiereContraste = item => (item.tipo !== 'deseable' && requisitoVigilado(normalizarTextoComparacion(item.requisito)))
        || (item.tipo === 'obligatorio' && resultado.porcentaje >= UMBRAL_MATCH_MINIMO && !item.evidencia_perfil?.trim());
    const bajoUmbral = contrasteAcotado && resultado.porcentaje < UMBRAL_MATCH_MINIMO;
    const contrastePrevio = !contrasteAcotado || [...(original.exclusiones || []), ...(original.por_confirmar || [])].some(requiereContraste);
    if (!bajoUmbral && !contrastePrevio && !exclusionesObligatorias.size) return resultado;
    const candidato = construirPerfilEfectivoCanonico(preferencias).candidato;
    const hechos = [candidato.perfil_profesional, candidato.nivel_real_seniority, candidato.idioma_candidato,
        ...candidato.stack_tecnologico, ...candidato.tecnologias_detalle.filter(t => t.nivel !== 'ninguno').flatMap(t => [t.nombre, t.evidencia])];
    if (Number.isFinite(candidato.anios_experiencia_reales) && candidato.anios_experiencia_reales >= 0) {
        const anios = candidato.anios_experiencia_reales;
        hechos.push(`${anios} ${anios === 1 ? 'año' : 'años'} de experiencia`);
    }
    const formacionConfirmada = extraerFormacionConfirmada(candidato.perfil_profesional);
    const { ausencias, stackIdentidades, acreditarAusencia } = prepararContrasteAusencia(candidato);
    // El título no convierte una mención deseable del cuerpo en obligación acreditada.
    const textoOferta = oferta.descripcion;
    const descripcionNormalizada = normalizarTextoComparacion(textoOferta);
    let contextoParaVeto;
    const obtenerContextoParaVeto = () => {
        if (!contextoParaVeto) {
            contextoParaVeto = construirContextoDeVeto(textoOferta);
        }
        return contextoParaVeto;
    };
    let contextoParaCumplidos;
    const obtenerContextoParaCumplidos = () => {
        if (!contextoParaCumplidos) {
            const { clausulas, mapa, citasHtml, comillas, rangosCitados } = obtenerContextoParaVeto();
            const tramos = tramosDeVetoConOrigen(clausulas, mapa, citasHtml, comillas, true);
            contextoParaCumplidos = { mapa, tramos, rangosCitados, equipos: equiposDeclaradosDeVacante(tramos) };
        }
        return contextoParaCumplidos;
    };
    const citaSoloAjena = (literal, prueba = 'posible') => {
        const contexto = obtenerContextoParaCumplidos();
        const { rangos, propias } = origenDeCita(contexto, normalizarTextoComparacion(literal), normalizarIdentidadTecnica(literal));
        return !propias.length && (prueba === 'posible' ? rangos.length > 0
            : soloOrigenAjenoConfirmado(rangos, contexto, prueba === 'completa'));
    };
    const citaPropiaDelRequisito = item => {
        const cita = normalizarIdentidadTecnica(item.evidencia_oferta);
        return contieneTokenNormalizado(cita, normalizarIdentidadTecnica(item.requisito))
            && origenDeCita(obtenerContextoParaCumplidos(), normalizarTextoComparacion(item.evidencia_oferta), cita).propias.length > 0;
    };
    const acreditaPerfilDeseable = item => {
        const identidad = normalizarIdentidadTecnica(item.evidencia_perfil);
        if (!contieneTokenNormalizado(identidad, normalizarIdentidadTecnica(item.requisito))) return false;
        const ausencia = acreditarAusencia(item);
        return (identidad === normalizarIdentidadTecnica(ausencia)
            || citaAcreditadaEnPerfil(normalizarTextoComparacion(item.evidencia_perfil), hechos, item.evidencia_perfil))
            && citaPropiaDelRequisito(item);
    };
    let exigencias;
    const exigenciasLiterales = () => exigencias ??= exigenciasAcademicasLiterales(fuenteAcademicaPropia(textoOferta), original.cumplidos || []);
    const cursadaAcreditada = item => acreditarEstudianteLiteral(item, candidato.perfil_profesional, exigenciasLiterales())
        || (item.tipo === 'deseable' && acreditarEstudianteLiteral(item, candidato.perfil_profesional, exigenciasLiterales(), true));
    const acreditarDatoPersonal = (item, requisito, perfil) => {
        if (ROTULO_ESTUDIANTE.test(requisito)) return cursadaAcreditada(item);
        const fuentes = esRequisitoAcademico(requisito) && formacionConfirmada
            && acreditarFormacionLiteral(item.requisito, item.evidencia_perfil, formacionConfirmada)
            ? [...hechos, formacionConfirmada] : hechos;
        return acreditarHechoActual(requisito, perfil, fuentes) && citaAcreditadaEnPerfil(perfil, fuentes);
    };
    const titulosOmitidos = new Map();
    const cursadasSinRespaldo = new Set();
    if (!contrasteAcotado && !bajoUmbral) for (const item of original.cumplidos || []) {
        const rotulo = plegarAfirmacionLiteral(item.requisito)?.replace(/\.$/, '');
        if (!ROTULO_ESTUDIANTE.test(rotulo)) continue;
        const obligatorio = item.tipo === 'obligatorio';
        // Un rótulo obligatorio sin respaldo ya queda pendiente en la guarda principal.
        if (obligatorio && !acreditarEstudianteLiteral(item, candidato.perfil_profesional, exigenciasLiterales())) continue;
        const carrera = normalizarCarreraAcademica(rotulo.replace(ROTULO_ESTUDIANTE, ''));
        const titulo = exigenciasLiterales().find(tramo => tramo.rol === 'titulo' && tramo.obligatoria && tramo.carrera === carrera);
        if (!titulo) continue;
        const deseableAcreditado = item.tipo === 'deseable'
            && acreditarEstudianteLiteral(item, candidato.perfil_profesional, exigenciasLiterales(), true);
        if (!obligatorio && !deseableAcreditado) cursadasSinRespaldo.add(item);
        const explicito = Object.values(original).flat().some(hecho => hecho?.tipo === 'obligatorio'
            && (normalizarTituloAcademico(hecho.requisito) === carrera
                || normalizarCarreraAcademica(plegarAfirmacionLiteral(hecho.requisito)?.replace(/\.$/, '')) === carrera
                || plegarAfirmacionLiteral(hecho.requisito)?.replace(/\.$/, '') === titulo.exigencia)
            && !citaSoloAjena(hecho.evidencia_oferta, 'confirmada'));
        if (!explicito) titulosOmitidos.set(titulo.exigencia, { requisito: titulo.exigencia, tipo: 'obligatorio',
            evidencia_oferta: titulo.literal, evidencia_perfil: '' });
    }
    const dudasOriginales = bajoUmbral ? [] : (original.por_confirmar || [])
        .filter(item => evaluarDudaDeNivel(item, obtenerContextoParaCumplidos()));
    const itemsDe = categoria => categoria === 'por_confirmar' ? [...dudasOriginales, ...titulosOmitidos.values()]
        : (original[categoria] || []).filter(item => !cursadasSinRespaldo.has(item));
    const revisarObligacion = (item, categoria) => (contrastePrevio && (requiereContraste(item) || (!contrasteAcotado && item.tipo === 'obligatorio')))
        || (categoria === 'exclusiones' && item.tipo === 'obligatorio');
    if (bajoUmbral) {
        const categorias = ['no_cumplidos', 'exclusiones', 'por_confirmar'];
        const dudas = (original.por_confirmar || []).filter(item =>
            !citaSoloAjena(item.evidencia_oferta, esRequisitoPersonal(normalizarTextoComparacion(item.requisito)) ? 'confirmada' : 'posible'));
        const itemsDe = categoria => categoria === 'por_confirmar' ? dudas : original[categoria] || [];
        const nombre = item => normalizarIdentidadTecnica(item.requisito);
        const grupos = new Map();
        for (const categoria of categorias) {
            for (const item of itemsDe(categoria)) {
                const identidadReq = nombre(item);
                const grupo = grupos.get(identidadReq) || [];
                grupo.push({ item, afirmaIncumplimiento: categoria !== 'por_confirmar' && item.tipo === 'obligatorio' });
                grupos.set(identidadReq, grupo);
            }
        }
        const decisiones = new Map();
        let corregirRazon = false;
        for (const [identidadReq, grupo] of grupos) {
            const requisito = normalizarTextoComparacion(grupo[0].item.requisito);
            const negativas = grupo.filter(({ afirmaIncumplimiento }) => afirmaIncumplimiento).map(({ item }) => item);
            const contexto = obtenerContextoParaVeto();
            const relacionadas = mencionesDelRequisito(contexto.tramos.filter(tramo => tramoPropioParaCita(tramo, contexto.equipos, requisito))
                .map(({ cita }) => cita), requisito).filter(cita => citaMencionaIdentidad(cita, identidadReq, contexto.mapa));
            const evidencias = grupo.map(({ item }) => {
                const cita = normalizarTextoComparacion(item.evidencia_oferta);
                const relacionada = contieneTokenNormalizado(cita, requisito)
                    && contieneTokenNormalizado(normalizarIdentidadTecnica(item.evidencia_oferta), identidadReq);
                return { item, cita, relacionada, contradictoria: relacionada
                    && citaContradictoria(relacionadas, requisito, cita, descripcionNormalizada) };
            });
            const acreditado = evidencias.find(({ item, cita: evidencia, relacionada, contradictoria }) => {
                if (!relacionada || contradictoria || (!negativas.length && item.tipo === 'deseable')) return false;
                const citaLiteral = pruebaObligacionDeOferta(requisito, identidadReq, evidencia, normalizarIdentidadTecnica(item.evidencia_oferta),
                    contexto.tramos, contexto.equipos, contexto.mapa, { rangosCitados: contexto.rangosCitados });
                return citaLiteral && !validarCoherenciaRespuesta(false, UMBRAL_MATCH_MINIMO,
                    { exclusiones: [{ ...item, tipo: 'obligatorio', evidencia_oferta: citaLiteral }] }, contexto.fuente, true).invalido;
            })?.item;
            const vigilado = requisitoVigilado(requisito);
            const ausencia = acreditado && acreditarAusencia(acreditado, vigilado);
            // Una duda aislada sólo cambia si las dos fuentes respaldan el veto.
            if (!negativas.length && !ausencia) continue;
            const contradiccion = !acreditado && evidencias.find(({ contradictoria }) => contradictoria)?.item;
            const deseable = !acreditado && !contradiccion && evidencias.find(({ cita: evidencia, relacionada }) => {
                if (!relacionada) return false;
                const citadas = relacionadas.filter(cita => contieneTokenNormalizado(literalClausula(cita), evidencia));
                return citadas.length && citadas.every(noObligatoriaEnOferta);
            })?.item;
            const item = acreditado || contradiccion || deseable || negativas[0];
            if (ausencia) {
                const veto = { ...item, tipo: 'obligatorio', evidencia_perfil: ausencia,
                    explicacion: 'Incompatibilidad respaldada por una ausencia declarada del candidato.' };
                decisiones.set(identidadReq, { destino: 'exclusiones', item: veto });
                corregirRazon ||= grupo.some(({ item: previo }) =>
                    normalizarTextoComparacion(previo.evidencia_oferta) !== normalizarTextoComparacion(veto.evidencia_oferta)
                    || normalizarTextoComparacion(previo.evidencia_perfil) !== normalizarTextoComparacion(ausencia));
                continue;
            }
            corregirRazon = true;
            decisiones.set(identidadReq, { destino: 'por_confirmar', item: {
                ...item, tipo: contradiccion || (!acreditado && !deseable && vigilado) ? 'desconocido' : deseable ? 'deseable' : 'obligatorio',
                evidencia_oferta: acreditado || contradiccion || deseable ? item.evidencia_oferta : '', evidencia_perfil: '',
                explicacion: !acreditado && !deseable && vigilado && vigilado !== 'autorizacion laboral'
                    ? 'Confirmar si Active Directory es obligatorio y si contás con esa experiencia'
                    : EXPLICACION_PENDIENTE_SIN_RESPALDO,
            } });
        }
        if (!decisiones.size) return dudas.length === (original.por_confirmar?.length || 0) ? resultado
            : { ...resultado, explicacion: { ...original, por_confirmar: dudas } };
        const explicacion = Object.fromEntries(['cumplidos', ...categorias].map(categoria =>
            [categoria, itemsDe(categoria).filter(item => !decisiones.has(nombre(item)))]));
        explicacion.no_cumplidos.push(...explicacion.exclusiones.filter(item => item.tipo === 'deseable'));
        explicacion.exclusiones = explicacion.exclusiones.filter(item => item.tipo !== 'deseable');
        for (const { destino, item } of decisiones.values()) {
            explicacion[destino].push(item);
            if (destino === 'exclusiones') explicacion.no_cumplidos.push(item);
        }
        const vetos = explicacion.exclusiones.filter(item => item.tipo === 'obligatorio');
        const { pendiente, ...base } = resultado;
        const afinidad = `Afinidad técnica estimada: ${resultado.porcentaje}%`;
        const razon = !corregirRazon ? resultado.razon : vetos.length
            ? `Incompatibilidad confirmada: ${vetos.map(item => item.requisito).join('; ')}. ${afinidad}.`
            : `${afinidad} (por debajo del umbral del ${UMBRAL_MATCH_MINIMO}%).`;
        return { ...base, ...(vetos.length ? { pendiente: false, prioridad_ia: null, desglose_disponible: true }
            : pendiente === true ? { pendiente } : {}), explicacion, razon };
    }
    const exclusionesCorroboradas = new Set();
    let descartoRespaldoAjeno = false;
    const revisados = new Map();
    const deseablesContrastados = new Set();
    const marcadoresOpcionales = new Set();
    let dudaMixtaReleida = false;
    for (const categoria of ['cumplidos', 'no_cumplidos', 'exclusiones', 'por_confirmar']) {
        for (const item of itemsDe(categoria)) {
            const soloContrastarCita = !revisarObligacion(item, categoria);
            if (soloContrastarCita && !(usaProcedencia && categoria === 'por_confirmar'
                && item.tipo === 'desconocido' && item.evidencia_oferta && esMarcador(item))) continue;
            const requisito = normalizarTextoComparacion(item.requisito);
            const perfil = normalizarTextoComparacion(item.evidencia_perfil);
            const ofertaCitada = normalizarTextoComparacion(item.evidencia_oferta);
            const identidadItem = normalizarIdentidadTecnica(item.requisito);
            const identidadOferta = normalizarIdentidadTecnica(item.evidencia_oferta);
            const identidadPerfil = normalizarIdentidadTecnica(item.evidencia_perfil);
            const vigilado = requisitoVigilado(requisito);
            const exclusionObligatoria = categoria === 'exclusiones' && item.tipo === 'obligatorio';
            const esDatoPersonal = esRequisitoPersonal(requisito);
            const ausenciaAcreditada = acreditarAusencia(item, vigilado);
            const contrasteEstricto = !esDatoPersonal && (ausenciaAcreditada || exclusionObligatoria);
            const contexto = contrasteEstricto ? obtenerContextoParaVeto() : obtenerContextoParaCumplidos();
            const origenPersonal = esDatoPersonal ? origenDeCita(contexto, ofertaCitada, identidadOferta) : null;
            const cursadaPropia = esDatoPersonal && categoria === 'cumplidos' && !ausenciaAcreditada
                && ROTULO_ESTUDIANTE.test(requisito) && cursadaAcreditada(item);
            const origenPersonalAcreditado = !origenPersonal || origenPersonal.propias.length > 0 || cursadaPropia;
            if (!origenPersonalAcreditado && soloOrigenAjenoConfirmado(origenPersonal.rangos, contexto)) {
                descartoRespaldoAjeno ||= categoria === 'cumplidos' || exclusionObligatoria;
                continue;
            }
            const clausulasOferta = contexto.tramos.filter(tramo => !esDatoPersonal || tramoPropioParaCita(tramo, contexto.equipos, requisito))
                .map(({ cita }) => cita).filter(cita => aplicaAlRequisito(cita, requisito)
                    && (!contrasteEstricto || citaMencionaIdentidad(cita, identidadItem, contexto.mapa)));
            const citasRelacionadas = clausulasOferta.map(cita => cita.texto).filter(clausula => contieneTokenNormalizado(clausula, ofertaCitada) && contieneTokenNormalizado(ofertaCitada, requisito));
            // En una cita extensa, sólo cuenta el tramo anclado que menciona el marcador.
            const rangosMarcador = usaProcedencia && categoria === 'por_confirmar' && esMarcador(item)
                && contieneTokenNormalizado(descripcionNormalizada, ofertaCitada)
                ? rangosDeCitaTecnica(contexto.mapa, ofertaCitada, identidadOferta) : [];
            const mencionesCitadas = rangosMarcador.length
                ? rangosDeCitaTecnica(contexto.mapa, requisito, identidadItem).filter(([inicio, fin]) =>
                    rangosMarcador.some(([desde, hasta]) => inicio >= desde && fin <= hasta)) : [];
            const predicadosMarcador = mencionesCitadas.flatMap(([inicio, fin]) => clausulasOferta
                .filter(clausula => inicio >= clausula.inicio && fin <= clausula.fin)
                .map(clausula => {
                    // La cita identifica la mención; su predicado contiguo puede quedar fuera de la cita.
                    const antes = contexto.mapa.origenTexto.slice(clausula.inicio, inicio).trim();
                    const despues = contexto.mapa.origenTexto.slice(fin, clausula.fin).trim();
                    const deseablePorSeccion = clausula.texto === `deseable ${literalClausula(clausula)}`;
                    return /^(?:(?:es|resulta|se considera) )?(?:opcional|deseable|preferible|un plus)\b|^no (?:es )?(?:obligatoria|excluyente|requerida|necesaria)\b/.test(despues)
                        || /\bse valora la$/.test(antes)
                        || (deseablePorSeccion && !/^(?:es )?(?:obligatoria|excluyente|requerida|necesaria)\b/.test(despues));
                }));
            // Una cláusula mixta no permite atribuir el deseable de otro requisito a una obligación explícita.
            const soloDeseable = predicadosMarcador.length ? predicadosMarcador.every(Boolean)
                : citasRelacionadas.length > 0 && citasRelacionadas.every(clausula =>
                PATRON_NEGACION_EVIDENCIA.test(clausula) || /\bno (?:es )?(?:obligatori[oa]|excluyente)\b/.test(clausula)
                || (!/\b(?:obligatori[oa]s?|excluyentes?|mandatory|required)\b/.test(clausula)
                    && (PATRON_OPCIONAL_EVIDENCIA.test(clausula) || /\bse valora(?:n)?\b/.test(clausula))));
            const menciones = vigilado ? clausulasOferta.filter(({ texto }) => requisitoVigilado(texto) === vigilado) : [];
            const noObligatorio = ({ texto }) => PATRON_OPCIONAL_EVIDENCIA.test(texto) || PATRON_NEGACION_EVIDENCIA.test(texto) || /\bse valora(?:n)?\b/.test(texto);
            const contradiccion = citaContradictoria(mencionesDelRequisito(clausulasOferta, requisito), requisito, ofertaCitada, descripcionNormalizada);
            const mencionaOpcionalidad = !contradiccion && (vigilado ? menciones.length > 0 && menciones.every(noObligatorio) : soloDeseable);
            // En un extracto no uso el deseable vecino para borrar una obligación propia citada.
            const obligacionEnClausulaMixta = mencionaOpcionalidad && parcial && resultado.match
                && categoria !== 'cumplidos' && item.tipo === 'obligatorio' && !esMarcador(item) && !ausenciaAcreditada
                && citaAnclaObligacionEnClausulaMixta(obtenerContextoParaCumplidos(), ofertaCitada, identidadOferta, requisito, identidadItem);
            dudaMixtaReleida ||= !respuestaNueva && obligacionEnClausulaMixta;
            const noBloquea = mencionaOpcionalidad && !obligacionEnClausulaMixta;
            if (soloContrastarCita) {
                if (noBloquea) marcadoresOpcionales.add(item);
                continue;
            }
            const coincideCita = ({ texto, oracionMixta }) => contieneTokenNormalizado(texto, ofertaCitada) || oracionMixta === ofertaCitada;
            const citaVigilada = vigilado && requisitoVigilado(ofertaCitada) === vigilado && menciones.some(coincideCita);
            const carreraTituloItem = normalizarTituloAcademico(item.requisito);
            const carreraOferta = normalizarClausulaTitulo(item.evidencia_oferta) ?? normalizarClausulaTitulo(ofertaCitada);
            const coincideOfertaTitulo = Boolean(carreraTituloItem && carreraOferta === carreraTituloItem
                && clausulasOferta.some(cita => !noObligatoriaEnOferta(cita)
                    && (contieneTokenNormalizado(literalClausula(cita), ofertaCitada)
                        || contieneTokenNormalizado(ofertaCitada, literalClausula(cita))
                        || cita.oracionMixta === ofertaCitada)
                    && normalizarClausulaTitulo(literalClausula(cita)) === carreraTituloItem)
                && exigenciasLiterales().some(tramo => tramo.rol === 'titulo'
                    && !tramo.deseable
                    && tramo.carrera === carreraTituloItem
                    && !tramo.alcance?.ambiguo && !tramo.contexto?.encabezadoAbierto
                    && (contieneTokenNormalizado(normalizarTextoComparacion(tramo.literal), ofertaCitada)
                        || contieneTokenNormalizado(ofertaCitada, normalizarTextoComparacion(tramo.literal))))
                && (!ROTULO_TITULO.test(requisito) || /\b(?:egreso|egresad[oa]|graduad[oa]|titulo)\b/.test(ofertaCitada)));
            // Una tarea neutral puede repetir un requisito; una contradicción explícita sí impide acreditarlo.
            const exigeCapacidad = (cita = ofertaCitada, identidad = identidadOferta) => pruebaObligacionDeOferta(vigilado || requisito,
                vigilado || identidadItem, cita, identidad, contexto.tramos, contexto.equipos, contexto.mapa, { rangosCitados: contexto.rangosCitados });
            if (contrasteEstricto && resultado.match && categoria !== 'cumplidos'
                && citaSoloAjena(item.evidencia_oferta, 'confirmada') && citaSoloAjena(item.requisito, 'completa')
                && !exigeCapacidad(requisito, identidadItem)) {
                descartoRespaldoAjeno ||= exclusionObligatoria;
                continue;
            }
            const ofertaAcreditada = origenPersonalAcreditado && !contradiccion && (vigilado ? !menciones.some(noObligatorio)
                && (contrasteEstricto && vigilado === 'active directory' ? exigeCapacidad()
                    : citaVigilada && menciones.some(cita => coincideCita(cita) && PATRON_OBLIGACION_EXPLICITA.test(cita.texto)))
                : ((contrasteEstricto
                    ? exigeCapacidad()
                    : contieneTokenNormalizado(ofertaCitada, requisito) && contieneTokenNormalizado(identidadOferta, identidadItem)
                        && (esDatoPersonal || contieneTokenNormalizado(normalizarIdentidadTecnica(textoOferta), identidadItem)))
                    || coincideOfertaTitulo)
                    && (exclusionObligatoria || resultado.match || citasRelacionadas.length > 0)
                    && !validarCoherenciaRespuesta(false, UMBRAL_MATCH_MINIMO, { exclusiones: [item] }, contexto.fuente ?? textoOferta, contrasteEstricto).invalido);
            const cumplimientoAcreditado = ofertaAcreditada
                && !ausencias.has(claveRequisito(item)) && !ausencias.has(tecnologiaSinNivelIdentidad(item.requisito))
                && (esDatoPersonal ? acreditarDatoPersonal(item, requisito, perfil)
                    : contieneTokenNormalizado(perfil, requisito) && contieneTokenNormalizado(identidadPerfil, identidadItem)
                        && citaAcreditadaEnPerfil(perfil, hechos, item.evidencia_perfil));
            if (!contrastePrevio && exclusionObligatoria && ofertaAcreditada && !noBloquea && ausenciaAcreditada && ausenciaAcreditada === item.evidencia_perfil) {
                exclusionesCorroboradas.add(item);
            }
            if (respuestaNueva && noBloquea && citaPropiaDelRequisito(item)) deseablesContrastados.add(item);
            const destino = noBloquea ? 'por_confirmar' : ofertaAcreditada && ausenciaAcreditada ? 'exclusiones'
                : categoria === 'cumplidos' && cumplimientoAcreditado ? 'cumplidos' : 'por_confirmar';
            const motivoAmbiguo = vigilado && vigilado !== 'autorizacion laboral' && !noBloquea && !ofertaAcreditada
                ? 'Confirmar si Active Directory es obligatorio y si contás con esa experiencia' : null;
            const prioridad = { cumplidos: 1, por_confirmar: 2, exclusiones: 3 };
            const previo = revisados.get(identidadItem);
            if (prioridad[previo?.destino] > prioridad[destino]) continue;
            const contrastado = destino === 'cumplidos' ? item : {
                ...item, tipo: contradiccion ? 'desconocido'
                    : noBloquea ? 'deseable' : vigilado ? (ofertaAcreditada ? 'obligatorio' : 'desconocido') : item.tipo,
                evidencia_oferta: contradiccion || ofertaAcreditada || noBloquea || citaVigilada || obligacionEnClausulaMixta ? item.evidencia_oferta : '',
                evidencia_perfil: destino === 'exclusiones' ? ausenciaAcreditada : '',
                explicacion: destino === 'exclusiones' ? 'Incompatibilidad respaldada por una ausencia declarada del candidato.'
                    : motivoAmbiguo || EXPLICACION_PENDIENTE_SIN_RESPALDO,
            };
            // Entre dudas equivalentes, no pierdo el marcador canónico antes de la deduplicación final.
            if (destino === 'por_confirmar' && previo?.destino === destino
                && esMarcador(previo.item) && !esMarcador(contrastado)) continue;
            revisados.set(identidadItem, { destino, item: contrastado });
        }
    }
    if (!contrastePrevio && (original.exclusiones || []).every(item => exclusionesCorroboradas.has(item))
        && !(original.no_cumplidos || []).some(duplicaExclusion)) return resultado;
    const explicacion = Object.fromEntries(['cumplidos', 'no_cumplidos', 'por_confirmar', 'exclusiones']
        .map(categoria => [categoria, itemsDe(categoria).filter(item => !revisarObligacion(item, categoria)
            && !marcadoresOpcionales.has(item) && !(categoria === 'no_cumplidos' && duplicaExclusion(item)))]));
    // Un deseable no constituye una exclusión, tampoco en la presentación.
    explicacion.no_cumplidos.push(...explicacion.exclusiones.filter(item => item.tipo === 'deseable'));
    explicacion.exclusiones = explicacion.exclusiones.filter(item => item.tipo !== 'deseable');
    for (const { destino, item } of revisados.values()) {
        explicacion[destino].push(item);
        if (destino === 'exclusiones') explicacion.no_cumplidos.push(item);
    }
    const vetos = explicacion.exclusiones.filter(item => item.tipo === 'obligatorio');
    if (vetos.length) return {
        ...resultado, match: false, pendiente: false, prioridad_ia: null, explicacion, desglose_disponible: true,
        razon: `Incompatibilidad confirmada: ${vetos.map(item => item.requisito).join('; ')}. Afinidad técnica estimada: ${resultado.porcentaje}%.`,
    };
    const contrastados = explicacion.cumplidos.map(item => {
        const contexto = obtenerContextoParaCumplidos();
        const acreditado = revisados.get(normalizarIdentidadTecnica(item.requisito))?.item === item;
        const requisito = normalizarTextoComparacion(item.requisito);
        if (!esRequisitoPersonal(requisito)) return contrastarCumplimientoConNivel(item, contexto, stackIdentidades, hechos, parcial, acreditado);
        if (ROTULO_ESTUDIANTE.test(requisito)) return cursadaAcreditada(item) ? { item, evidenciaTecnica: true } : {};
        const { propias } = origenDeCita(contexto, normalizarTextoComparacion(item.evidencia_oferta), normalizarIdentidadTecnica(item.evidencia_oferta));
        return propias.length && (acreditado || acreditarDatoPersonal(item, requisito, normalizarTextoComparacion(item.evidencia_perfil)))
            ? { item, evidenciaTecnica: true } : {};
    });
    explicacion.cumplidos = contrastados.map(({ item }) => item).filter(Boolean);
    const requiereConfirmacion = item => item.tipo === 'obligatorio' || (item.tipo === 'desconocido'
        && dudaContextualBloqueante(item, obtenerContextoParaCumplidos(), descripcionNormalizada));
    // La variante deduplicada no puede perder el marcador que permitió diferir la decisión.
    const prioridadDuda = item => esMarcador(item) ? 4
        : item.tipo === 'obligatorio' ? 3 : requiereConfirmacion(item) ? 2 : item.tipo === 'desconocido' ? 1 : 0;
    const nivelesAcreditados = new Set(contrastados.flatMap(({ item, nivelesAcreditados: acc }) =>
        (item?.tipo === 'obligatorio' && acc ? acc : [])));
    const entradasDudas = [
        ...explicacion.por_confirmar
            .map(item => item.tipo === 'deseable'
                ? { item, reatribuido: false }
                : evaluarDudaDeNivel(item, obtenerContextoParaCumplidos()))
            .filter(Boolean),
        ...contrastados
            .filter(({ porConfirmar }) => porConfirmar)
            .map(({ porConfirmar, reatribuido, alcanceNivel }) => ({ item: porConfirmar, reatribuido: Boolean(reatribuido), alcanceNivel })),
    ];
    explicacion.por_confirmar = [];
    const indicePorObligacion = new Map();
    for (const { item: duda, reatribuido } of entradasDudas.filter(({ reatribuido }) => !reatribuido)) {
        const clave = claveRequisito(duda);
        const claveObligacion = `${clave}|${normalizarTextoComparacion(duda.evidencia_oferta)}`;
        const existenteIdx = indicePorObligacion.get(claveObligacion);
        if (existenteIdx === undefined) {
            indicePorObligacion.set(claveObligacion, explicacion.por_confirmar.length);
            explicacion.por_confirmar.push(duda);
        } else if (prioridadDuda(duda) > prioridadDuda(explicacion.por_confirmar[existenteIdx])) {
            explicacion.por_confirmar[existenteIdx] = duda;
        }
    }
    for (const { item: duda, alcanceNivel } of entradasDudas.filter(({ reatribuido }) => reatribuido)) {
        const clave = claveRequisito(duda);
        if (alcanceNivel && (nivelesAcreditados.has(`${alcanceNivel.clave}|${alcanceNivel.calificacion}`)
            || nivelesAcreditados.has(`${alcanceNivel.clave}|${alcanceNivel.citaNorm}`))) continue;
        const tieneDudaNivelEquivalente = explicacion.por_confirmar.some(existente => {
            if (claveRequisito(existente) !== clave || !requiereConfirmacion(existente)) return false;
            if (!alcanceNivel) return true;
            if (normalizarTextoComparacion(existente.evidencia_oferta) === alcanceNivel.citaNorm) return true;
            const reqExistente = normalizarTextoComparacion(existente.requisito);
            return Boolean(calificacionDeTecnologia(normalizarTextoComparacion(existente.evidencia_oferta), tecnologiaSinNivel(reqExistente)));
        });
        if (tieneDudaNivelEquivalente) continue;
        const claveObligacion = `${clave}|${normalizarTextoComparacion(duda.evidencia_oferta)}`;
        const existenteIdx = indicePorObligacion.get(claveObligacion);
        if (existenteIdx === undefined) {
            indicePorObligacion.set(claveObligacion, explicacion.por_confirmar.length);
            explicacion.por_confirmar.push(duda);
        } else if (prioridadDuda(duda) > prioridadDuda(explicacion.por_confirmar[existenteIdx])) {
            explicacion.por_confirmar[existenteIdx] = duda;
        }
    }
    const evidenciaSuficiente = contrastados.some(({ evidenciaTecnica }) => evidenciaTecnica);
    const perdioRespaldo = resultado.desglose_disponible !== false && !explicacion.cumplidos.length
        && (descartoRespaldoAjeno || (resultado.match && contrastados.length > 0));
    if (usaProcedencia) {
        // Un homónimo inferido o reatribuido no hereda la excepción ni se guarda como otro marcador.
        explicacion.por_confirmar = explicacion.por_confirmar.filter(item =>
            item.requisito !== 'Información suficiente de la oferta' || esMarcador(item));
    }
    const marcadorSobrevive = explicacion.por_confirmar.some(esMarcador);
    const perdioMarcadorCrudo = original[INSUFICIENCIA_CRUDA] === true && !marcadorSobrevive;
    const obligatoriosPendientes = explicacion.por_confirmar.filter(requiereConfirmacion);
    const extractoInsuficiente = parcial && !evidenciaSuficiente;
    const faltaInformacion = extractoInsuficiente || (perdioRespaldo && !obligatoriosPendientes.length) || marcadorSobrevive;
    if (perdioMarcadorCrudo || (!faltaInformacion && !obligatoriosPendientes.length)) {
        if (!resultado.match && (contrasteAcotado || resultado.porcentaje >= UMBRAL_MATCH_MINIMO)) {
            const coherencia = validarCoherenciaRespuesta(false, resultado.porcentaje, explicacion, textoOferta);
            if (coherencia.invalido || perdioMarcadorCrudo) return { ...resultado, pendiente: false, error: true, invalido: true, inconsistente: true,
                razon: `No se pudo validar la respuesta de DeepSeek: ${coherencia.motivo || 'No quedó un marcador válido de información insuficiente.'}`, explicacion };
        }
        return { ...resultado, explicacion };
    }
    const porConfirmar = [...(explicacion.por_confirmar || [])];
    if (dudaMixtaReleida) {
        // El rótulo derivado vuelve a quedar después de la duda real, sin recuperar procedencia cruda.
        const indiceDerivado = porConfirmar.findIndex(item => esMarcador(item) && item.tipo === 'desconocido'
            && !item.evidencia_oferta && !item.evidencia_perfil && item.explicacion === MOTIVO_EXTRACTO_INSUFICIENTE);
        if (indiceDerivado >= 0) porConfirmar.push(...porConfirmar.splice(indiceDerivado, 1));
    }
    let insuficienciaDerivada = false;
    if (faltaInformacion && !porConfirmar.some(item => item.requisito === 'Información suficiente de la oferta')) {
        // Una afirmación descartada no equivale a un deseable: sólo el contraste de una cita propia puede reclasificarla.
        insuficienciaDerivada = respuestaNueva && extractoInsuficiente && !original.cumplidos?.length
            && porConfirmar.every(item => item.tipo === 'deseable' && !acreditaPerfilDeseable(item))
            && !['no_cumplidos', 'por_confirmar', 'exclusiones'].some(categoria => original[categoria]?.some(item =>
                item.tipo !== 'deseable' && (!deseablesContrastados.has(item) || acreditaPerfilDeseable(item))));
        porConfirmar.push({
            requisito: 'Información suficiente de la oferta', tipo: 'desconocido',
            evidencia_oferta: '', evidencia_perfil: '',
            explicacion: parcial ? MOTIVO_EXTRACTO_INSUFICIENTE
                : 'El aviso y el perfil no aportan evidencia propia de cumplimiento suficiente.',
        });
    }
    return {
        ...resultado, pendiente: true, prioridad_ia: null,
        ...(usaProcedencia && marcadorSobrevive ? { aviso_insuficiente: true } : {}),
        ...(insuficienciaDerivada ? { insuficienciaDerivada } : {}),
        razon: `Pendiente de confirmación: ${porConfirmar.filter(item => requiereConfirmacion(item) || item.requisito === 'Información suficiente de la oferta').map(item => item.requisito).join('; ')}. Afinidad técnica estimada: ${resultado.porcentaje}%.`,
        explicacion: { ...explicacion, por_confirmar: porConfirmar }, desglose_disponible: true,
    };
}

/**
 * Evalúo una oferta individual con DeepSeek.
 *
 * Ahora recibe las instrucciones y el modelo como parámetros para no
 * leer de la BD en cada oferta (se lee UNA vez por lote en
 * evaluarOfertasPendientes y se pasa a cada evaluación individual).
 *
 * @param {Object} oferta - La oferta de la base de datos.
 * @param {string} instrucciones - Instrucciones de sistema armadas desde preferencias.
 * @param {string} [modelo] - Modelo de IA a usar (ej: 'deepseek-flash').
 * @param {Object} [preferencias] - Preferencias guardadas del lote (para defensas programáticas).
 * @param {{forzar?: boolean, diferirCache?: boolean, guardarCache?: Function}} [opciones] - Difiero la caché del worker hasta persistir la oferta.
 * @returns {Object} Resultado firmado sin fallo técnico; pendiente impide aprobar aunque match indique afinidad.
 */
async function evaluarOferta(oferta, instrucciones, modelo, preferencias, opciones = {}) {
    let metadatos = {};
    const registrarFallo = codigo => {
        console.error('[Evaluación] Fallo técnico de IA', {
            ...(Number.isSafeInteger(oferta.id) && oferta.id > 0 ? { oferta_id: oferta.id } : {}),
            ...metadatos,
            codigo,
        });
    };
    try {
        // Si recibo instrucciones como parámetro las uso; si no,
        // leo las preferencias de la BD (para llamadas sueltas desde la API).
        let instruccionesFinal = instrucciones;
        let modeloFinal = modelo;
        let preferenciasFinal = preferencias;

        if (!preferenciasFinal) {
            preferenciasFinal = await modeloPreferencia.obtenerPreferencias();
        }
        preferenciasFinal = preferenciasFinal || {};
        instruccionesFinal = instruccionesFinal || construirInstruccionesDesdePreferencias(preferenciasFinal);

        const identidad = construirIdentidadEvaluacion(oferta, preferenciasFinal, {
            instrucciones: instruccionesFinal,
            modelo: modeloFinal,
        });
        modeloFinal = identidad.criterios.modelo;
        const firma = identidad.firma_criterios_evaluacion;
        let conflictos = [];
        function incorporarConflictos(resultado) {
            if (!conflictos.length) return resultado;
            const explicacion = resultado.explicacion || { cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [] };
            return {
                ...resultado,
                explicacion: { ...explicacion, por_confirmar: [
                    ...(explicacion.por_confirmar || []).filter(item => !conflictos.some(conflicto => conflicto.requisito === item.requisito)),
                    ...conflictos,
                ] },
                desglose_disponible: true,
            };
        }
        function resolverYFirmar(resultado, respuestaNueva = false) {
            const { insuficienciaDerivada, ...resuelto } = resolverElegibilidad(incorporarConflictos(resultado), oferta, preferenciasFinal, respuestaNueva);
            const fallo = resuelto.error || resuelto.invalido || resuelto.inconsistente;
            if (fallo && !resultado.error) registrarFallo('RESPUESTA_INVALIDA');
            const deseablesSinCitaVerificada = insuficienciaDerivada ? new Set() : undefined;
            const conDesglose = fallo ? resuelto : corregirDeseablesNoAcreditados(resuelto, oferta, preferenciasFinal, deseablesSinCitaVerificada);
            const explicacion = conDesglose.explicacion;
            // Conservar un deseable sin cita verificada en el desglose no lo convierte en evidencia de una decisión.
            const avisoDerivado = insuficienciaDerivada
                && !explicacion.cumplidos.length && !explicacion.exclusiones.length
                && explicacion.no_cumplidos.every(item => deseablesSinCitaVerificada.has(item));
            // La procedencia existe sólo durante el contraste de una respuesta recién parseada.
            if (resultado.explicacion && Object.hasOwn(resultado.explicacion, INSUFICIENCIA_CRUDA)) {
                delete conDesglose.explicacion[INSUFICIENCIA_CRUDA];
                for (const items of Object.values(conDesglose.explicacion)) {
                    if (Array.isArray(items)) for (const item of items) delete item[INSUFICIENCIA_CRUDA];
                }
            }
            return { ...conDesglose, ...(avisoDerivado ? { aviso_insuficiente: true } : {}),
                firma_criterios_evaluacion: fallo || resuelto.aviso_insuficiente || avisoDerivado ? null : firma };
        }
        async function guardarResultado(resultado, deterministico = false) {
            const firmado = deterministico ? { ...resultado, firma_criterios_evaluacion: firma } : resolverYFirmar(resultado, true);
            // La caché es opcional; en el worker la confirmo después del UPDATE.
            const confirmar = async () => {
                if (!firmado.firma_criterios_evaluacion) return;
                try {
                    await evaluacionCache.guardarCache(identidad.hash_oferta, firma, modeloFinal, firmado);
                } catch (errorCache) {
                    console.warn('[Evaluación] No se pudo guardar caché:', errorCache.message);
                }
            };
            if (opciones.diferirCache) opciones.guardarCache = confirmar;
            else await confirmar();
            return firmado;
        }

        // ── Paso 1: Pre-evaluación con reglas de exclusión ──
        // Si la oferta cumple algún criterio de exclusión determinístico
        // (Java, Senior, 3+ años, inglés avanzado, presencial fuera de zona),
        // la rechazo SIN llamar a DeepSeek.
        if (preferenciasFinal) {
            const resultadoExclusion = reglasExclusion.evaluarReglasExclusion(oferta, preferenciasFinal);
            conflictos = resultadoExclusion.explicacion?.por_confirmar || [];
            if (resultadoExclusion.excluida) {
                const rechazo = {
                    match: false,
                    porcentaje: resultadoExclusion.porcentaje,
                    razon: resultadoExclusion.razon,
                    error: false,
                    firma_criterios_evaluacion: firma,
                    explicacion: resultadoExclusion.explicacion,
                    desglose_disponible: true,
                };
                return opciones.forzar ? await guardarResultado(rechazo, true) : rechazo;
            }
        }

        // Defensa programática: presencial fuera de zona o remoto restringido a otro país → rechazo sin consultar IA.
        // (Esta defensa se mantiene unificada con las reglas de exclusión como respaldo extra.)
        const interpretacionModalidad = resolverModalidadOferta(oferta);
        const modalidadOferta = interpretacionModalidad.modalidad;
        const zonasPreferidas = (preferenciasFinal || {}).zonas_preferidas || [];
        const ubicacionOferta = oferta.ubicacion || '';

        if (modalidadOferta === 'presencial') {
            const compatibilidadPresencial = estaEnZonasPreferidas(ubicacionOferta, zonasPreferidas);
            // Solo rechaza si está confirmadamente fuera de zona (false).
            // Si la ubicación está ausente o desconocida (null), conservo la incertidumbre y no fuerzo rechazo.
            if (zonasPreferidas.length > 0 && compatibilidadPresencial === false) {
                const itemExclusion = {
                    requisito: 'Ubicación presencial en zonas preferidas',
                    tipo: 'obligatorio',
                    evidencia_oferta: ubicacionOferta,
                    evidencia_perfil: `Zonas preferidas: ${zonasPreferidas.join(', ')}`,
                    explicacion: `La oferta es presencial en ${ubicacionOferta} (fuera de las zonas preferidas).`,
                };
                const rechazo = {
                    match: false,
                    porcentaje: 0,
                    razon: `La oferta es presencial en ${ubicacionOferta} (fuera de las zonas preferidas) => rechazada.`,
                    firma_criterios_evaluacion: firma,
                    explicacion: {
                        cumplidos: [],
                        no_cumplidos: [itemExclusion],
                        por_confirmar: [],
                        exclusiones: [itemExclusion],
                    },
                    desglose_disponible: true,
                };
                return opciones.forzar ? await guardarResultado(rechazo, true) : rechazo;
            }
        } else if ([modalidadOferta, interpretacionModalidad.metadatos, interpretacionModalidad.titulo, interpretacionModalidad.descripcion].includes('remoto')) {
            const restriccionRemota = detectarRestriccionRemotaIncompatible({ ...oferta, modalidad: 'remoto' });
            if (restriccionRemota.detectado) {
                const itemExclusion = {
                    requisito: 'Residencia territorial remota compatible',
                    tipo: 'obligatorio',
                    evidencia_oferta: restriccionRemota.evidencia || 'Restricción geográfica en oferta remota',
                    evidencia_perfil: 'Candidato radicado en Argentina',
                    explicacion: `La oferta es remota pero está restringida a residentes de otro país («${restriccionRemota.evidencia}»).`,
                };
                const rechazo = {
                    match: false,
                    porcentaje: 0,
                    razon: `La oferta es remota pero está restringida a residentes de otro país («${restriccionRemota.evidencia}») => rechazada.`,
                    firma_criterios_evaluacion: firma,
                    explicacion: {
                        cumplidos: [],
                        no_cumplidos: [itemExclusion],
                        por_confirmar: [],
                        exclusiones: [itemExclusion],
                    },
                    desglose_disponible: true,
                };
                return opciones.forzar ? await guardarResultado(rechazo, true) : rechazo;
            }
        }

        // Sin cuerpo no hay evaluación válida, salvo que una defensa anterior ya haya acreditado un veto.
        if (!oferta.descripcion?.trim()) {
            return {
                match: false, pendiente: true, aviso_insuficiente: true, porcentaje: null, error: false,
                razon: 'Sin evaluar: falta la descripción de la oferta.',
                firma_criterios_evaluacion: null,
                explicacion: { cumplidos: [], no_cumplidos: [], exclusiones: [], por_confirmar: [] },
                desglose_disponible: false,
            };
        }

        // ── Paso 2: Llamada a DeepSeek ──
        // Solo llego acá si las reglas de exclusión no se activaron.
        // Las defensas vigentes siempre se ejecutan antes de aceptar un hit.
        if (!opciones.forzar) {
            try {
                const cacheado = await evaluacionCache.buscarCache(identidad.hash_oferta, firma, modeloFinal);
                if (cacheado && !cacheado.error) return resolverYFirmar(cacheado);
            } catch (errorCache) {
                console.warn('[Evaluación] No se pudo leer caché:', errorCache.message);
            }
        }
        const promptEvaluacion = identidad.oferta.mensaje_usuario;
        const respuestaTexto = await consultarDeepSeek(
            instruccionesFinal,
            promptEvaluacion,
            modeloFinal,
            {
                alRecibirMetadatos: datos => { metadatos = datos; },
                ...(opciones.guardiaIa ? { guardiaIa: opciones.guardiaIa, ofertaId: oferta?.id ?? null } : {}),
            }
        );

        // ── Paso 3: Parsear la respuesta de DeepSeek con el parser estricto ──
        const textoOferta = [oferta.titulo, oferta.descripcion].filter(Boolean).join('\n');
        const respuesta = parsearRespuestaEvaluacionIa(respuestaTexto, textoOferta, oferta.descripcion,
            { admitirInsuficienciaExplicita: true, admitirAprobacionBaja: true });

        // Registro solo clasificación y métricas, nunca evidencias ni texto del parser.
        if (respuesta.error || respuesta.invalido || respuesta.inconsistente) {
            registrarFallo('RESPUESTA_INVALIDA');
        }
        if (respuesta.error && !respuesta.inconsistente) {
            return {
                match: false,
                porcentaje: 15,
                razon: 'No se pudo interpretar la respuesta de DeepSeek: respuesta inválida.',
                error: true,
                explicacion: respuesta.explicacion,
                desglose_disponible: false,
            };
        }

        // ── Paso 4: Post-evaluación con reglas de exclusión ──
        // Si DeepSeek aprobó la oferta pero las reglas determinísticas dicen
        // que debe ser rechazada (Java, Senior, 3+ años, inglés avanzado),
        // sobreescribo el resultado y enriquezco la explicación con la exclusión detectada.
        if (respuesta.match && !respuesta.error && preferenciasFinal) {
            const resultadoPostExclusion = reglasExclusion.evaluarReglasExclusion(oferta, preferenciasFinal);
            if (resultadoPostExclusion.excluida) {
                const explicacionBase = respuesta.explicacion || { cumplidos: [], no_cumplidos: [], por_confirmar: [], exclusiones: [] };
                const exclusionesNuevas = resultadoPostExclusion.explicacion?.exclusiones || [];
                const explicacionFinal = {
                    cumplidos: explicacionBase.cumplidos || [],
                    no_cumplidos: [...(explicacionBase.no_cumplidos || []), ...exclusionesNuevas],
                    por_confirmar: explicacionBase.por_confirmar || [],
                    exclusiones: [...(explicacionBase.exclusiones || []), ...exclusionesNuevas],
                };
                return await guardarResultado({
                    match: false,
                    porcentaje: resultadoPostExclusion.porcentaje,
                    razon: resultadoPostExclusion.razon,
                    error: false,
                    explicacion: explicacionFinal,
                    desglose_disponible: true,
                }, true);
            }
        }

        // Si la IA dijo match:false con porcentaje bajo, las reglas también
        // pueden enriquecer la razón si detectan algo que la IA no mencionó.
        // Pero no sobreescribimos si ya fue rechazada — dejamos la razón de la IA.
        const prioridadIa = respuesta.match ? detectarPrioridadIa(oferta) : null;
        return await guardarResultado({
            match: respuesta.match,
            razon: respuesta.razon,
            porcentaje: respuesta.porcentaje,
            prioridad_ia: prioridadIa,
            explicacion: respuesta.explicacion,
            desglose_disponible: respuesta.desglose_disponible,
            ...(respuesta.inconsistente ? { inconsistente: true } : {}),
            ...(respuesta.invalido ? { invalido: true } : {}),
            ...(respuesta.error ? { error: true } : {}),
        });

    } catch (error) {
        const codigoRecibido = metadatos.codigo || error?.codigo;
        const codigo = /^(?:SALIDA_TRUNCADA|SALIDA_INCOMPLETA|CHOICES_AUSENTES|SALIDA_VACIA|JSON_INVALIDO|TIMEOUT|CANCELADA|ERROR_TRANSPORTE|HTTP_[45]\d{2}|LIMITE_SOLICITUDES_IA|LIMITE_TIEMPO|LIMITE_PRESUPUESTO_IA|LIMITE_TANDA_CERRADA|LIMITE_TANDA_CONCURRENTE|PRESUPUESTO_NO_VERIFICABLE|MODELO_DIVERGENTE)$/.test(codigoRecibido)
            ? codigoRecibido : 'ERROR_EVALUACION';
        const mensajes = {
            SALIDA_TRUNCADA: 'DeepSeek terminó la respuesta antes de completarla. No se obtuvo una evaluación nueva válida.',
            SALIDA_INCOMPLETA: 'DeepSeek devolvió una respuesta incompleta. Volvé a intentar.',
            CHOICES_AUSENTES: 'DeepSeek devolvió una respuesta sin opciones. Volvé a intentar.',
            SALIDA_VACIA: 'DeepSeek devolvió una respuesta vacía. Volvé a intentar.',
            JSON_INVALIDO: 'DeepSeek no devolvió un objeto JSON válido. Volvé a intentar.',
            LIMITE_SOLICITUDES_IA: 'Tope de solicitudes HTTP a DeepSeek alcanzado en la tanda acotada. No se envió la solicitud.',
            LIMITE_TIEMPO: 'Tope de 10 minutos alcanzado en la tanda acotada. No se envió la solicitud.',
            LIMITE_PRESUPUESTO_IA: 'Tope de presupuesto de USD 0,25 alcanzado en la tanda acotada. No se envió la solicitud.',
            LIMITE_TANDA_CERRADA: 'La tanda acotada fue cerrada antes de evaluar esta oferta.',
            LIMITE_TANDA_CONCURRENTE: 'Solicitud concurrente bloqueada durante la tanda acotada.',
            PRESUPUESTO_NO_VERIFICABLE: 'No se pudo verificar el presupuesto antes de enviar a DeepSeek.',
            MODELO_DIVERGENTE: 'DeepSeek respondió con un modelo distinto al validado para la tanda acotada; el resultado fue descartado.',
        };
        const razonError = `Error al evaluar con DeepSeek: ${mensajes[codigo] || `Error técnico (${codigo}). Volvé a intentar.`}`;
        registrarFallo(codigo);

        return {
            match: false,
            razon: razonError,
            error: true,
            codigo_error: codigo,
            ...(error?.detenerLote ? { detener_lote: true } : {}),
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: [],
                exclusiones: [],
            },
            desglose_disponible: false,
        };
    }
}

/**
 * Evalúo pendientes recientes o el snapshot completo seleccionado por el controlador.
 *
 * Proceso:
 * 1. Busco todas las ofertas con estado_evaluacion = 'pendiente'.
 * 2. Evalúo cada una con DeepSeek (una por una, para no saturar la API).
 * 3. Actualizo el estado en la BD según el resultado.
 * 4. Retorno un resumen con los contadores.
 *
 * ¿Por qué una por una y no en paralelo? Porque DeepSeek tiene rate limits
 * (límites de velocidad). Si mando 100 requests al mismo tiempo, me bloquean.
 * Procesando de a una, respetamos los límites y además podemos debuggear
 * fácilmente si algo falla.
 *
 * @param {Object[]} [seleccionadas] - Ofertas recientes validadas; siempre fuerzo esta selección.
 * @param {Function} [informarProgreso] - Recibe copias del lote de esta invocación.
 * @returns {Object} Resumen: { total, aprobadas, rechazadas, errores, detalle }.
 */
async function evaluarOfertasPendientes(seleccionadas, informarProgreso, opcionesLote = {}) {
    const guardiaIa = opcionesLote?.guardiaIa || null;
    const idsPermitidos = opcionesLote?.idsPermitidos instanceof Set ? opcionesLote.idsPermitidos : null;
    const soloLecturaPreferencias = Boolean(opcionesLote?.soloLecturaPreferencias);
    const preferenciasFijadas = opcionesLote?.preferenciasFijadas || null;
    const modeloFijado = opcionesLote?.modeloFijado || null;
    const requerirLotePersistido = Boolean(guardiaIa || idsPermitidos);
    const alCambiarEscritura = guardiaIa && opcionesLote.alCambiarEscritura;
    const escribir = alCambiarEscritura ? async operacion => {
        alCambiarEscritura(true);
        try { return await operacion(); } finally { alCambiarEscritura(false); }
    } : operacion => operacion();

    function vencioPlazo() {
        if (!guardiaIa?.tiempoAgotado()) return false;
        guardiaIa.cerrar('tiempo_agotado');
        return true;
    }

    // Inicializo el progreso y reseteo la bandera de cancelación.
    _cancelarEvaluacion = false;
    _workerActivo = true;
    _guardiaActivaLote = guardiaIa;
    let loteId = null;
    _loteActivoId = null;
    let errorLote = null;
    let resumen;
    let totalConfirmado = null;
    progresoEvaluacion = {
        activo: true,
        total: 0,
        evaluadas: 0,
        aprobadas: 0,
        rechazadas: 0,
        errores: 0,
        supersedidas: 0,
        porcentaje: 0,
        estado: 'activo',
        mensaje_error: null,
        procesadas: 0,
        pendientes: 0,
        por_confirmar: 0,
        bajo_umbral: 0,
    };

    function publicarProgreso() {
        if (!informarProgreso) return;
        const { estado, procesadas, errores, porcentaje } = progresoEvaluacion;
        informarProgreso({
            estado,
            total: totalConfirmado,
            procesadas,
            errores,
            porcentaje,
            ...(requerirLotePersistido ? { loteId } : {}),
        });
    }

    try {
        publicarProgreso();
        // Si la tanda ya validó y congeló preferencias, reutilizo ese snapshot exacto sin releer BD.
        const preferenciasRaw = preferenciasFijadas
            ? preferenciasFijadas
            : soloLecturaPreferencias
                ? await modeloPreferencia.obtenerPreferencias({ soloLectura: true })
                : await modeloPreferencia.obtenerPreferencias();
        const prefs = structuredClone(preferenciasRaw || {});
        const instrucciones = construirInstruccionesDesdePreferencias(prefs);
        const modeloIA = normalizarModeloDeepSeek(prefs.modelo_ia_evaluacion || prefs.modelo_ia || DEEPSEEK_MODELO);
        if (modeloFijado && modeloIA !== modeloFijado) {
            if (guardiaIa && !guardiaIa.cerrada) guardiaIa.cerrar('modelo_divergente');
            throw Object.assign(
                new Error('El modelo de evaluación divergió de la configuración verificada al iniciar la tanda.'),
                { codigo: 'PRESUPUESTO_NO_VERIFICABLE' }
            );
        }

        let pendientes = seleccionadas;
        if (!pendientes) {
            // Reconozco las firmas anteriores sólo para no reactivar pendientes históricos por cambios de instrucciones.
            const mensajesEstables = new Set([
                instrucciones,
                construirInstruccionesDesdePreferencias(prefs, { omitirGuiaCitasLiterales: true }),
                construirInstruccionesDesdePreferencias(prefs, { omitirGuiaCitasLiterales: true, omitirExcepcionEstudiantil: true }),
            ]);
            const versionGuiaInicial = 'evaluacion-v14';
            const versionesEstables = new Map([VERSION_CONTRATO_EVALUACION, 'evaluacion-v30', 'evaluacion-v29', 'evaluacion-v28', 'evaluacion-v27', 'evaluacion-v26', 'evaluacion-v25', 'evaluacion-v24', 'evaluacion-v23', 'evaluacion-v22', 'evaluacion-v21', 'evaluacion-v20', 'evaluacion-v19', 'evaluacion-v18', 'evaluacion-v17', 'evaluacion-v16', 'evaluacion-v15', versionGuiaInicial, 'evaluacion-v13']
                .flatMap(version => [...mensajesEstables].map(mensaje =>
                    [crearFirmaCriterios(prefs, { instrucciones: mensaje, modelo: modeloIA, version }), version])));
            const guiaInicial = construirInstruccionesDesdePreferencias(prefs, { guiaCitasInicial: true });
            versionesEstables.set(crearFirmaCriterios(prefs, {
                instrucciones: guiaInicial, modelo: modeloIA, version: versionGuiaInicial,
            }), versionGuiaInicial);
            pendientes = (await modeloOferta.obtenerOfertasPendientes()).filter(oferta => {
                const version = versionesEstables.get(oferta.firma_criterios_evaluacion);
                if (!version || obtenerSituacionEvaluacion(oferta) !== 'por_confirmar') return true;
                const hashAnterior = oferta.explicacion_evaluacion.hash_oferta;
                // La versión sola no crea trabajo ordinario. Sin huella, conservo las invalidaciones SQL existentes.
                return hashAnterior != null && hashAnterior !== crearHash(construirEntradaOferta(oferta, version));
            });
        }

        if (idsPermitidos) {
            if (!Array.isArray(pendientes)) {
                throw new Error('idsPermitidos requiere una lista explícita de ofertas insertadas.');
            }
            for (const oferta of pendientes) {
                const idOferta = Number(oferta?.id);
                if (!Number.isSafeInteger(idOferta) || !idsPermitidos.has(idOferta)) {
                    throw new Error(`ID ajeno detectado (${oferta?.id}): la oferta no pertenece a los IDs insertados en esta tanda.`);
                }
            }
        }

        totalConfirmado = pendientes.length;
        progresoEvaluacion.total = totalConfirmado;
        progresoEvaluacion.pendientes = totalConfirmado;
        publicarProgreso();

        // Creo un lote persistente en BD para que el progreso sobreviva reinicios.
        if (vencioPlazo()) return { detalle: [], loteId: null };
        try {
            const lote = await escribir(() => evaluacionLote.crearLote(pendientes.length, modeloIA));
            if (!lote || !Number.isSafeInteger(Number(lote.id))) {
                throw new Error('La creación del lote no devolvió un identificador válido.');
            }
            loteId = lote.id;
            _loteActivoId = loteId;
            if (requerirLotePersistido) publicarProgreso();
        } catch (err) {
            if (requerirLotePersistido) {
                throw Object.assign(
                    new Error(`No se pudo registrar el lote de evaluación en la base de datos: ${err.message}`),
                    { codigo: 'ERROR_REGISTRO_LOTE' }
                );
            }
            console.warn('[Evaluación] No se pudo crear lote en BD, el progreso solo estará en memoria:', err.message);
        }

        resumen = {
            total: pendientes.length,
            aprobadas: 0,
            rechazadas: 0,
            errores: 0,
            supersedidas: 0,
            detalle: [],
            ...(requerirLotePersistido ? { loteId } : {}),
        };

        if (pendientes.length === 0) {
            console.log('[Evaluación] No hay ofertas pendientes para evaluar.');
            return resumen;
        }

        console.log(`[Evaluación] Evaluando ${pendientes.length} ofertas pendientes...`);

        for (const oferta of pendientes) {
            // Si el usuario canceló, detengo el loop antes de la siguiente oferta.
            if (_cancelarEvaluacion) {
                console.log('[Evaluación] Cancelada por el usuario.');
                if (guardiaIa && !guardiaIa.cerrada) guardiaIa.cerrar('cancelada');
                break;
            }
            if (vencioPlazo() || guardiaIa?.cerrada) break;

            console.log(`[Evaluación] Procesando oferta ID ${oferta.id}: "${oferta.titulo}"...`);

            // El reset deja un marcador persistido: omito caché solo en esa próxima evaluación.
            const forzar = Boolean(seleccionadas) || oferta.evaluacion_error_mensaje === REEVALUACION_SOLICITADA;
            const opciones = { forzar, diferirCache: true, ...(guardiaIa ? { guardiaIa } : {}) };
            const resultado = await evaluarOferta(oferta, instrucciones, modeloIA, prefs, opciones);
            // En modo tanda acotada, si se canceló mientras esperaba respuesta, descarto la respuesta tardía
            // sin persistir aprobación ni error técnico, conservando la reserva irrevocable de la guardia.
            if (guardiaIa && (_cancelarEvaluacion || guardiaIa.cancelada)) {
                console.log('[Evaluación] Cancelada durante la evaluación; descarto respuesta tardía sin persistir.');
                break;
            }
            const esInconsistente = Boolean(resultado.invalido || resultado.inconsistente);
            const tieneFallo = Boolean(resultado.error || esInconsistente);
            const sinEvaluar = !tieneFallo && !resultado.firma_criterios_evaluacion;
            const situacionAnterior = obtenerSituacionEvaluacion(oferta);
            const eraPorConfirmar = situacionAnterior === 'por_confirmar';
            const veredictoAnterior = forzar && ['aprobada', 'rechazada'].includes(oferta.estado_evaluacion)
                && Boolean(oferta.fecha_evaluacion)
                && (!oferta.evaluacion_error_mensaje || oferta.razon_evaluacion !== oferta.evaluacion_error_mensaje);
            const avisoInsuficiente = !tieneFallo && resultado.aviso_insuficiente === true;
            const conservarAnterior = (tieneFallo && (eraPorConfirmar || veredictoAnterior))
                || (avisoInsuficiente && (eraPorConfirmar || (veredictoAnterior
                    && (situacionAnterior !== 'legado' || tieneVeredictoFirmadoSinDesglose(oferta)))
                    || (situacionAnterior === 'sin_evaluar' && oferta.explicacion_evaluacion)));
            const estado = tieneFallo && conservarAnterior ? oferta.estado_evaluacion
                : (tieneFallo || resultado.pendiente ? 'pendiente' : (resultado.match ? 'aprobada' : 'rechazada'));
            const razonIntento = avisoInsuficiente && resultado.desglose_disponible
                ? 'Aviso insuficiente para confirmar los requisitos de la oferta.' : resultado.razon;
            const errorMensaje = avisoInsuficiente ? AVISO_INSUFICIENTE : (tieneFallo ? resultado.razon : null);

            let explicacionParaGuardar = (
                resultado.explicacion && (
                    resultado.desglose_disponible ||
                    resultado.explicacion.cumplidos?.length ||
                    resultado.explicacion.no_cumplidos?.length ||
                    resultado.explicacion.exclusiones?.length ||
                    resultado.explicacion.por_confirmar?.length
                )
            ) ? resultado.explicacion : null;
            if (!tieneFallo && !sinEvaluar && ['aprobada', 'rechazada'].includes(estado)
                && (!explicacionParaGuardar || (estado === 'aprobada' && resultado.porcentaje < UMBRAL_MATCH_MINIMO))) {
                explicacionParaGuardar = { ...explicacionParaGuardar, decision_binaria: true };
            }

            if (vencioPlazo()) break;
            let resActualizacion = null;

            if (!avisoInsuficiente && !conservarAnterior && sinEvaluar && (eraPorConfirmar || oferta.evaluacion_error_mensaje)) {
                // No sobrescribo una decisión o un intento previo si no pude evaluar contenido nuevo.
                resActualizacion = oferta;
            } else if (conservarAnterior) {
                resActualizacion = await escribir(() => modeloOferta.registrarErrorEvaluacion(
                    oferta.id,
                    errorMensaje,
                    oferta.descripcion,
                    ...(oferta.descripcion_modificada_en !== undefined ? [oferta.descripcion_modificada_en] : [])
                ));
            } else if (tieneFallo || avisoInsuficiente) {
                resActualizacion = await escribir(() => modeloOferta.actualizarEvaluacion(
                    oferta.id,
                    'pendiente',
                    razonIntento,
                    null,
                    errorMensaje,
                    null,
                    null,
                    explicacionParaGuardar,
                    oferta.descripcion,
                    ...(oferta.descripcion_modificada_en !== undefined ? [oferta.descripcion_modificada_en] : [])
                ));
            } else if (explicacionParaGuardar) {
                resActualizacion = await escribir(() => modeloOferta.actualizarEvaluacion(
                    oferta.id,
                    estado,
                    resultado.razon,
                    resultado.porcentaje,
                    errorMensaje,
                    resultado.prioridad_ia || null,
                    resultado.error ? null : resultado.firma_criterios_evaluacion,
                    estado === 'pendiente' ? { ...explicacionParaGuardar, hash_oferta: crearHash(construirEntradaOferta(oferta)) } : explicacionParaGuardar,
                    oferta.descripcion,
                    ...(oferta.descripcion_modificada_en !== undefined ? [oferta.descripcion_modificada_en] : [])
                ));
            } else {
                resActualizacion = await escribir(() => modeloOferta.actualizarEvaluacion(
                    oferta.id,
                    estado,
                    resultado.razon,
                    resultado.porcentaje,
                    errorMensaje,
                    resultado.prioridad_ia || null,
                    resultado.error ? null : resultado.firma_criterios_evaluacion,
                    null,
                    oferta.descripcion,
                    ...(oferta.descripcion_modificada_en !== undefined ? [oferta.descripcion_modificada_en] : [])
                ));
            }

            if (resActualizacion === null) {
                // La oferta fue modificada concurrentemente (p. ej. el usuario editó la descripción).
                // La evaluación se descarta como supersedida y la oferta permanece 'pendiente' con el nuevo texto.
                progresoEvaluacion.procesadas++;
                progresoEvaluacion.supersedidas++;
                resumen.supersedidas = (resumen.supersedidas || 0) + 1;
                resumen.detalle.push({
                    id: oferta.id,
                    titulo: oferta.titulo,
                    estado: 'supersedida_concurrencia',
                    razon: 'Evaluación descartada porque la oferta fue modificada concurrentemente; se conserva pendiente para el nuevo texto.',
                    error: false,
                    supersedida: true,
                });
            } else {
                if (opciones.guardarCache && !vencioPlazo()) {
                    await escribir(opciones.guardarCache);
                }

                progresoEvaluacion.procesadas++;
                let situacionValidada = null;
                if (tieneFallo) {
                    resumen.errores++;
                    progresoEvaluacion.errores++;
                    progresoEvaluacion.mensaje_error = resultado.razon;
                    situacionValidada = 'sin_evaluar';
                } else if (avisoInsuficiente) {
                    situacionValidada = 'sin_evaluar';
                } else if (!sinEvaluar) {
                    // Cuento todo resultado válido persistido, aunque su elegibilidad siga pendiente.
                    progresoEvaluacion.evaluadas++;
                    const situacion = resActualizacion && obtenerSituacionEvaluacion(resActualizacion);
                    // En este lote sí conozco la respuesta validada, aun si no trajo desglose persistible.
                    const bajoUmbralSinDesglose = estado === 'rechazada' && resultado.desglose_disponible === false
                        && (situacion === 'legado' || explicacionParaGuardar?.decision_binaria === true)
                        && Number.isInteger(resultado.porcentaje) && resultado.porcentaje < UMBRAL_MATCH_MINIMO;
                    situacionValidada = bajoUmbralSinDesglose
                        ? 'bajo_umbral'
                        : (situacion === 'legado' && (estado === 'aprobada' || estado === 'rechazada'))
                            ? estado
                            : situacion;
                    if (situacion === 'por_confirmar') progresoEvaluacion.por_confirmar++;
                    if (situacion === 'bajo_umbral' || bajoUmbralSinDesglose) progresoEvaluacion.bajo_umbral++;
                    if (estado === 'aprobada') {
                        resumen.aprobadas++;
                        progresoEvaluacion.aprobadas++;
                    } else if (estado === 'rechazada') {
                        resumen.rechazadas++;
                        progresoEvaluacion.rechazadas++;
                    }
                }

                const detalleItem = {
                    id: oferta.id,
                    titulo: oferta.titulo,
                    estado,
                    razon: razonIntento,
                    error: tieneFallo,
                };
                if (guardiaIa || idsPermitidos) {
                    detalleItem.situacion = situacionValidada || (resActualizacion ? obtenerSituacionEvaluacion(resActualizacion) : (tieneFallo ? 'sin_evaluar' : estado));
                    detalleItem.codigo_error = resultado.codigo_error || null;
                    detalleItem.porcentaje_match = avisoInsuficiente ? null : resActualizacion?.porcentaje_match ?? null;
                }
                resumen.detalle.push(detalleItem);
            }

            progresoEvaluacion.pendientes = progresoEvaluacion.total - progresoEvaluacion.evaluadas;
            progresoEvaluacion.porcentaje = progresoEvaluacion.total > 0
                ? Math.round((progresoEvaluacion.procesadas / progresoEvaluacion.total) * 100)
                : 0;
            publicarProgreso();

            // Actualizo el lote en BD cada 5 ofertas (o en la última) para no
            // saturar PostgreSQL con writes. Si el servidor se reinicia, el
            // frontend ve el último snapshot persistido.
            if (loteId && !vencioPlazo() && (progresoEvaluacion.procesadas % 5 === 0 || progresoEvaluacion.procesadas === progresoEvaluacion.total)) {
                await escribir(() => evaluacionLote.actualizarProgreso(loteId, progresoEvaluacion));
            }

            if (resultado.detener_lote) {
                break;
            }
        }

        console.log(`[Evaluación] Procesamiento finalizado. Aprobadas: ${resumen.aprobadas}, Rechazadas: ${resumen.rechazadas}, Errores: ${resumen.errores}`);

        return resumen;
    } catch (error) {
        errorLote = error;
        progresoEvaluacion.mensaje_error = error.message;
        if (resumen && requerirLotePersistido) {
            error.resumenParcial = {
                ...resumen,
                ...progresoEvaluacion,
                loteId,
                cancelada: Boolean(_cancelarEvaluacion),
                detalle: [...(resumen.detalle || [])],
            };
        }
        throw error;
    } finally {
        progresoEvaluacion.supersedidas = resumen?.supersedidas || 0;
        // Retengo el mutex del llamador hasta terminar todas las escrituras finales.
        progresoEvaluacion.estado = errorLote || progresoEvaluacion.errores > 0
            ? 'error' : _cancelarEvaluacion ? 'cancelado' : 'completado';
        let cierreLoteConfirmado = false;
        try {
            if (loteId && !vencioPlazo()) {
                await escribir(() => evaluacionLote.actualizarProgreso(loteId, progresoEvaluacion));
                if (!vencioPlazo()) {
                    cierreLoteConfirmado = Boolean(await escribir(() => evaluacionLote.finalizarLote(loteId, progresoEvaluacion.estado)));
                }
            }
        } catch (errorFinal) {
            progresoEvaluacion.estado = 'error';
            progresoEvaluacion.mensaje_error = errorLote?.message || errorFinal.message;
            // Intento dejar el estado terminal solo si todavía puedo iniciar una escritura.
            if (loteId && !vencioPlazo()) {
                cierreLoteConfirmado = Boolean(await escribir(() => evaluacionLote.finalizarLote(loteId, 'error')).catch(
                    err => console.warn('[Evaluación] No se pudo persistir el error del lote:', err.message)
                ));
            }
            if (!errorLote) errorLote = errorFinal;
        }
        // Una escritura puede concluir justo antes de que se ejecute el timer del plazo.
        vencioPlazo();
        if (guardiaIa && loteId) progresoEvaluacion.cierreLoteConfirmado = cierreLoteConfirmado;
        progresoEvaluacion.activo = false;
        _workerActivo = false;
        _loteActivoId = null;
        _guardiaActivaLote = null;
        if (resumen) {
            Object.assign(resumen, progresoEvaluacion);
            if (guardiaIa || idsPermitidos) {
                resumen.loteId = loteId;
                resumen.cancelada = Boolean(_cancelarEvaluacion);
            }
        }
        publicarProgreso();
        if (errorLote) {
            if (resumen && requerirLotePersistido && !errorLote.resumenParcial) {
                errorLote.resumenParcial = {
                    ...resumen,
                    loteId,
                    cancelada: Boolean(_cancelarEvaluacion),
                    detalle: [...(resumen.detalle || [])],
                };
            }
            if (errorLote.resumenParcial && guardiaIa && loteId) {
                errorLote.resumenParcial.cierreLoteConfirmado = cierreLoteConfirmado;
            }
            throw errorLote;
        }
    }
}

/**
 * Rehidrata el progreso de evaluación desde el último lote persistido en BD.
 * Se ejecuta al arrancar el servidor para recuperar el estado si se reinició.
 * Si el último lote está 'activo' en BD pero no hay worker corriendo en memoria,
 * lo finaliza como 'error' y deja el progreso inactivo para no bloquear nuevas evaluaciones.
 * Esta función es completamente idempotente: llamadas sucesivas no duplican operaciones.
 */
async function rehidratarProgreso() {
    // Si ya hay un worker en curso en este proceso, evito clasificar erróneamente su lote.
    if (_workerActivo) {
        return;
    }

    try {
        const lote = await evaluacionLote.obtenerUltimoLote();

        if (lote) {
            let estadoFinal = lote.estado;
            let mensajeError = null;

            if (lote.estado === 'activo') {
                if (_workerActivo) {
                    return;
                }

                if (_ultimoLoteInterrumpidoId !== lote.id) {
                    let loteFinalizado = null;
                    try {
                        loteFinalizado = await evaluacionLote.finalizarLote(lote.id, 'error');
                    } catch (errLote) {
                        console.warn('[Evaluación] No se pudo finalizar lote interrumpido en BD:', errLote.message);
                        return;
                    }

                    if (!loteFinalizado || loteFinalizado.estado !== 'error') {
                        console.warn(`[Evaluación] No se pudo finalizar lote #${lote.id} interrumpido en BD: actualización retornó vacío.`);
                        return;
                    }

                    _ultimoLoteInterrumpidoId = lote.id;
                    lote.estado = 'error';
                    estadoFinal = 'error';
                    mensajeError = 'La evaluación previa fue interrumpida por reinicio del servidor.';
                } else {
                    lote.estado = 'error';
                    estadoFinal = 'error';
                    mensajeError = 'La evaluación previa fue interrumpida por reinicio del servidor.';
                }
            } else if (lote.estado === 'error') {
                mensajeError = progresoEvaluacion.mensaje_error || 'El lote terminó con errores. Revisá los resultados y las ofertas pendientes.';
            }

            progresoEvaluacion = {
                activo: false,
                estado: estadoFinal,
                mensaje_error: mensajeError,
                procesadas: estadoFinal === 'completado' ? (lote.total || 0) : (lote.evaluadas || 0) + (lote.errores || 0),
                pendientes: Math.max(0, (lote.total || 0) - (lote.evaluadas || 0)),
                total: lote.total || 0,
                evaluadas: lote.evaluadas || 0,
                aprobadas: lote.aprobadas || 0,
                rechazadas: lote.rechazadas || 0,
                errores: lote.errores || 0,
                supersedidas: 0,
                porcentaje: lote.porcentaje || 0,
            };

            console.log(`[Evaluación] Progreso rehidratado: lote #${lote.id}, estado: ${estadoFinal}, ${lote.porcentaje}%`);
        }
    } catch (err) {
        console.warn('[Evaluación] No se pudo rehidratar el progreso:', err.message);
    }
}

/**
 * Reintenta evaluar las ofertas que tuvieron un error técnico en los últimos 30 días.
 * Consulta las ofertas usando modeloOferta.obtenerOfertasConErrores().
 * Si no hay ofertas con errores, retorna de inmediato informándolo.
 * Si las hay, dispara el worker de evaluación en segundo plano únicamente para esas ofertas.
 *
 * @returns {Promise<Object>} Resumen con total de ofertas a reintentar y estado.
 */
async function reintentarErroresEvaluacion() {
    const ofertasConError = await modeloOferta.obtenerOfertasConErrores();

    if (!ofertasConError || ofertasConError.length === 0) {
        return {
            exito: true,
            total: 0,
            mensaje: 'No hay ofertas con errores de evaluación para reintentar.',
        };
    }

    evaluarOfertasPendientes(ofertasConError).catch((error) => {
        console.error('[Evaluación] Error en segundo plano al reintentar errores:', error.message);
    });

    return {
        exito: true,
        en_curso: true,
        total: ofertasConError.length,
        mensaje: `Reintento de evaluación iniciado para ${ofertasConError.length} oferta(s) con error.`,
    };
}

/**
 * Helper interno para pruebas: expone el estado interno del worker y lotes.
 */
function _obtenerEstadoInterno() {
    return {
        cancelarEvaluacion: _cancelarEvaluacion,
        workerActivo: _workerActivo,
        loteActivoId: _loteActivoId,
        ultimoLoteInterrumpidoId: _ultimoLoteInterrumpidoId,
    };
}

/**
 * Helper interno para pruebas: permite fijar workerActivo en tests unitarios.
 */
function _establecerWorkerActivo(activo) {
    _workerActivo = Boolean(activo);
}

/**
 * Helper interno para pruebas: resetea el estado interno entre ejecuciones de tests.
 */
function _resetearEstadoInterno() {
    _cancelarEvaluacion = false;
    _workerActivo = false;
    _loteActivoId = null;
    _ultimoLoteInterrumpidoId = null;
    _guardiaActivaLote = null;
    progresoEvaluacion = {
        activo: false,
        total: 0,
        evaluadas: 0,
        aprobadas: 0,
        rechazadas: 0,
        errores: 0,
        supersedidas: 0,
        porcentaje: 0,
        estado: 'inactivo',
        mensaje_error: null,
        procesadas: 0,
        pendientes: 0,
    };
}

module.exports = {
    construirPromptEvaluacion,
    construirPerfilDesdePreferencias,
    construirInstruccionesDesdePreferencias,
    evaluarOferta,
    evaluarOfertasPendientes,
    obtenerProgresoEvaluacion,
    cancelarEvaluacionPendiente,
    rehidratarProgreso,
    reintentarErroresEvaluacion,
    _obtenerEstadoInterno,
    _establecerWorkerActivo,
    _resetearEstadoInterno,
};
