// Detectores contextuales consultivos. El formato histórico facilita reconocer
// los vetos antiguos; no se usa para tomar una decisión laboral nueva.

'use strict';

const {
    estaEnZonasPreferidas,
    detectarRestriccionRemotaIncompatible,
    detectarSedeContradictoria,
    extraerAsistenciasEnSede,
} = require('./criterio-ubicacion');
const { resolverModalidadOferta } = require('../servicio-normalizacion');
const { rangosDeCitasHtml } = require('./citas-html');
const { extraerRequisitosAdicionales, extraerGruposRequisitosAdicionales } = require('./entradas-evaluacion');

// ──────────────────────────────────────────────────────────────
// Patrones de detección
// ──────────────────────────────────────────────────────────────

// Java excluyente: detecta "Java" como tecnología principal o excluyente,
// sin confundir con JavaScript.
// Estrategia: busca "Java" como palabra completa (\b) y se asegura
// de que NO esté seguido por "Script" o "script" (lo que sería JavaScript).
const PATRON_JAVA_EXCLUYENTE = [
    /\bjava\b(?!\s*script)/i,
    /\bspring\s*boot\b/i,
    /\bj2ee\b/i,
    /\bjee\b/i,
    /\bjakarta\s*ee\b/i,
    /\bhibernate\b/i,
];

// Seniority excluyente: Senior, SR, y roles de liderazgo (Tech Lead, Team Lead, etc.).
// Se elimina el patrón `\blead\b` genérico porque causa falsos positivos:
// "lead initiatives", "lead generation" (marketing), etc. En su lugar, se
// detectan solo los títulos de rol que implican seniority de liderazgo.
const PATRON_SENIORITY_EXCLUYENTE = [
    /\bsenior\b/i,
    /\bsr\b(?!\.)[\s.,;:)]/i,  // "SR" seguido de espacio/puntación, no "Sr." como abreviatura
    /\bsr[\s.,;:)]/i,
    /\bsr$/im,
    /\btech\s*lead\b/i,
    /\bteam\s*lead\b/i,
    /\bengineering\s*lead\b/i,
    /\blead\s+developer\b/i,
    /\blead\s+engineer\b/i,
    /\bl[ií]der\b/i,
];

// Inglés excluyente: avanzado, fluido, bilingüe, conversational, upper-intermediate.
// Solo se activa si la oferta LO REQUIERE como condición (no como "deseable" o "plus").
const PATRON_INGLES_EXCLUYENTE = [
    /\bfluent\s+english\b/i,
    /\benglish\s+fluent\b/i,
    /\bingl[eé]s\s+fluido\b/i,
    /\bfluido\s+en\s+ingl[eé]s\b/i,
    /\bingl[eé]s\s+avanzado\b/i,
    /\bavanzado\s+ingl[eé]s\b/i,
    /\bbilingual\b/i,
    /\bbiling[uü]e\b/i,
    /\bingl[eé]s\s+biling[uü]e\b/i,
    /\bconversational\s+english\b/i,
    /\bupper.?intermediate\b/i,
    /\bingl[eé]s\s+excluyente\b/i,
    /\benglish\s+required\b/i,
    /\bingl[eé]s\s+requerido\b/i,
    /\bingl[eé]s\s+obligatorio\b/i,
    /\bdaily\s+(standups?|meetings?)\s+in\s+english\b/i,
    /\benglish.?speaking\s+team\b/i,
    /\bcommunicate\s+in\s+english\b/i,
];

// ──────────────────────────────────────────────────────────────
// Funciones de detección
// ──────────────────────────────────────────────────────────────

/**
 * Normaliza texto: minúsculas, sin acentos, sin HTML, sin espacios extra.
 * Reutiliza la misma lógica de normalización para consistencia con otros servicios.
 *
 * @param {string} texto - Texto a normalizar.
 * @returns {string} Texto normalizado.
 */
function normalizarTexto(texto = '') {
    return String(texto)
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Extrae el texto analizable de una oferta.
 * Combina título, descripción y datos_crudos en un solo texto normalizado.
 *
 * @param {Object} oferta - Fila de la tabla ofertas.
 * @returns {string} Texto normalizado para análisis de patrones.
 */
function extraerTextoOferta(oferta) {
    const datosCrudosTexto = oferta.datos_crudos
        && typeof oferta.datos_crudos === 'object'
        ? [
            oferta.datos_crudos.description || '',
            oferta.datos_crudos.descriptionHtml || '',
            oferta.datos_crudos.jobDescription || '',
            oferta.datos_crudos.job_description || '',
            oferta.datos_crudos.requirements || '',
            oferta.datos_crudos.requisitos || '',
        ].filter(Boolean).join(' ')
        : '';

    return normalizarTexto([
        oferta.titulo,
        oferta.descripcion,
        datosCrudosTexto,
    ].filter(Boolean).join(' '));
}

/**
 * Detecta si la oferta requiere Java como tecnología principal o excluyente.
 * NO confunde con JavaScript — si el texto dice "JavaScript" pero no "Java"
 * (o dice "Java" seguido de "Script"), no se activa.
 *
 * @param {Object} oferta - Fila de la tabla ofertas.
 * @returns {{ detectado: boolean, patron: string|null }}
 */
function detectarJavaExcluyente(oferta) {
    return detectarRequisito(oferta, PATRON_JAVA_EXCLUYENTE, NOMBRES_PATRON_JAVA, 'java');
}

const MARCA_CITA_JAVA = '\uE003';
const MARCA_AFIRMACION_JAVA = '\uE006';
// Reservo la marca para el «sí» simple: la locución completa ya tiene su propia regla.
const SI_AFIRMATIVO_JAVA = /(?<![\p{L}\p{M}\p{N}_])(?<!\bs(?:í|i\u0301?)\s+o\s+)s(?:í|i\u0301)(?=\s+(?:es|son)\s+obligatori[oa]s?\b)/giu;
const CITAS_INICIALES_JAVA = new RegExp(`^(?:${MARCA_CITA_JAVA} *)+`);
const SOLO_JAVA = '(?:solo|solamente|unicamente|exclusivamente)';
const DESTINO_EQUIPO_JAVA = `(?:${SOLO_JAVA} )?para el equipo`;
const FIN_PREFIJO_EQUIPO_JAVA = '(?: *[,:] *| (?=(?:java|spring|j2ee|jee|jakarta|hibernate|se (?:requiere|exige|necesita))\\b))';
const PREFIJO_EQUIPO_JAVA = new RegExp(`^${DESTINO_EQUIPO_JAVA} ([^,:]+?)${FIN_PREFIJO_EQUIPO_JAVA}`);
const RESTRICCION_EQUIPO_JAVA = new RegExp(`^${DESTINO_EQUIPO_JAVA} (.+)$`);
const SECCION_EQUIPO_JAVA = new RegExp(`^(?:(?:requisitos|exigencias|condiciones|tareas)(?: (?:obligatori[oa]s|deseables))? )?${DESTINO_EQUIPO_JAVA} ([^,:]+):$`);
const ALCANCE_PROPIO_JAVA = /^(?:(?:requisitos|exigencias|condiciones)(?: (?:obligatori[oa]s|deseables))? )?(?:(?:para|en) )?(?:esta (?:vacante|oferta|busqueda)|este (?:puesto|rol))\b/;
// La locución completa no es una condición, esté antes o después del objeto.
const SI_AFIRMATIVO_NORMALIZADO_JAVA = String.raw`s${MARCA_AFIRMACION_JAVA}?i\s+(?:es|son)\s+obligatori[oa]s?`;
const ENFASIS_JAVA = new RegExp(String.raw`\b(?:si o si|${SI_AFIRMATIVO_NORMALIZADO_JAVA})\b`);
// «Sin importar si» no limita la obligación; un «si» separado sí puede limitarla.
const LIMITACION_JAVA = `(?:(?:${SOLO_JAVA} )?(?<!\\b(?:si o|sin importar) )si(?! o si\\b)|salvo|excepto|a menos que|siempre que|en caso (?:de|que)|a condicion de que|${SOLO_JAVA} para(?! el equipo\\b))`;
const MARCADOR_ALCANCE_JAVA = `(?:${LIMITACION_JAVA}|${DESTINO_EQUIPO_JAVA})`;
const INCISO_INDIFERENTE_JAVA = new RegExp(`\\bsin importar si\\b[^,]*?(?=,|$| +${MARCADOR_ALCANCE_JAVA}\\b)`, 'g');
const CONDICION_INICIAL_JAVA = new RegExp(`^(${LIMITACION_JAVA}\\b[^,]*), *`);
const SUFIJO_ALCANCE_JAVA = new RegExp(` +(?:(?:aunque|pero|mientras que) )?(${MARCADOR_ALCANCE_JAVA}\\b.*)$`);
const ENLACE_ALCANCE_JAVA = new RegExp(`(?: *, *(?:[ye] +)?| +[ye] +)(?=${MARCADOR_ALCANCE_JAVA}\\b)`);
const INICIO_ALCANCE_JAVA = new RegExp(`^${MARCADOR_ALCANCE_JAVA}\\b`);
const ROL_VIGENTE_JAVA = /^(?:(?:esta|la) (?:vacante|busqueda)|(?:este|el) (?:puesto|rol)) es (?:de|para) (.+?)(?: (?:y )?no (?:es )?(?:de|para) (.+))?$/;
const ROL_CONDICION_JAVA = new RegExp(`^(?:(?:${SOLO_JAVA} )?si (?:(?:el|este) (?:puesto|rol)|(?:la|esta) vacante) es (?:de|para)|${SOLO_JAVA} para) (.+)$`);
const ROL_EXCEPCION_JAVA = /^(?:salvo|excepto) para (.+)$/;
const ROL_AMBIGUO_JAVA = /\b(?:y|e|o|u|ni|no|tambien|salvo|excepto|si)\b/;
const CONTRASTE_JAVA = new RegExp(`(\\b(?:pero|aunque|mientras que)\\b(?! +${MARCADOR_ALCANCE_JAVA}\\b)|\\b(?:but|sin embargo|en cambio)\\b|\\b[ye] +(?=(?:(?:buscamos|somos|se +busca)\\b|${DESTINO_EQUIPO_JAVA} [^,:]+?${FIN_PREFIJO_EQUIPO_JAVA})))`, 'i');
const ALCANCE_AJENO_JAVA = /^(?:(?:para|en) )?(?:(?:la|el) )?(?:otr[ao]s? (?:vacantes?|puestos?|ofertas?|busquedas?|roles?)|(?:vacante|puesto|oferta|busqueda|rol) (?:anterior|previ[oa]|distint[oa]|ajen[oa]))\b/;
const REFERENCIA_CONTIGUA_JAVA = /^el requisito de (.+?) (?:aplica|rige)\b(?: (.*))?$/;
const LIMITE_ORACION_JAVA = /((?:[.!?;\r\n]|<\/?(?:p|div|li|ul|ol|br|h[1-6]|section|article)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>)+)/gi;
const VINETA_JAVA = /^[\t\p{Zs}]*(?:•[\t\p{Zs}]*|[-*+–—\uE004\uE005][\t\p{Zs}]+)/u;
const VINETA_NUMERADA_JAVA = /^([\t\p{Zs}]*)\d+([.)])(?=[\t\p{Zs}])/u;
const HERMANOS_HTML_JAVA = /^(?:[.!?;\s]|<\/(?:p|div)\s*>)*(?:<\/li\s*>\s*)?<li\b[^>]*>\s*(?:<(?:p|div)\b[^>]*>\s*)*$/i;
const SALTO_INTERNO_HTML_JAVA = /^(?:[.!?;\s]|<\/?(?:p|div|br)\b[^>]*>)+$/i;
const SALTO_CONTINUACION_VINETA_JAVA = /^[.!?;\t\p{Zs}]*(?:\r?\n|<br(?=[\s/>])(?:[^"'<>]|"[^"]*"|'[^']*')*>[\t\p{Zs}]*(?:\r?\n)?)$/iu;

function empiezaConVinetaJava(texto) {
    const vineta = texto.match(VINETA_JAVA)?.[0].trim();
    return Boolean(vineta && vineta !== '\uE004' && vineta !== '\uE005') || VINETA_NUMERADA_JAVA.test(texto);
}

function proyectarCitasParaJava(texto) {
    const fuente = texto.replace(/[\uE003-\uE005]/gu, ' ')
        .replace(/^[\t\p{Zs}]*(?:>|&gt;)[^\r\n]*/gmu, MARCA_CITA_JAVA)
        .replace(new RegExp(VINETA_NUMERADA_JAVA, 'gmu'), (_, sangria, delimitador) => `${sangria}${delimitador === '.' ? '\uE004' : '\uE005'}`);
    const partes = [];
    let desde = 0;
    for (const [inicio, fin] of rangosDeCitasHtml(fuente)) {
        const cita = fuente.slice(inicio, fin);
        const bloque = /<\/?(?:blockquote|p|div|li|ul|ol|br|h[1-6]|section|article)\b/i.test(cita);
        partes.push(fuente.slice(desde, inicio), MARCA_CITA_JAVA, bloque ? '\n' : '');
        desde = fin;
    }
    partes.push(fuente.slice(desde));
    // Mantengo el límite de una cita de bloque sin reconstruir declaraciones con incisos citados.
    const citasYEtiquetas = /(<\/?[a-z](?:[^"'<>]|"[^"]*"|'[^']*')*>)|«[^»]*(?:»|$)|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|"[^"]*(?:"|$)|(?<![\p{L}\p{N}])'[^']*(?:'|$)|&quot;[\s\S]*?(?:&quot;|$)|&laquo;[\s\S]*?(?:&raquo;|$)|(?<=\S[\t\p{Zs}]*)•/giu;
    return partes.join('').replace(citasYEtiquetas, (tramo, etiqueta, indice, fuenteProyectada) => {
        if (etiqueta) return etiqueta;
        if (tramo === '•') {
            const inicioLinea = Math.max(fuenteProyectada.lastIndexOf('\n', indice - 1), fuenteProyectada.lastIndexOf('\r', indice - 1)) + 1;
            const [sangria] = fuenteProyectada.slice(inicioLinea, indice).match(/^[\t\p{Zs}]*/u);
            return `\n${sangria}•`;
        }
        const bloque = /[\r\n]|[.!?](?:[»”’"']|&quot;|&raquo;)$/i.test(tramo);
        return MARCA_CITA_JAVA + (bloque ? '\n' : '');
    });
}

function sonContiguosParaJava(anterior, siguiente) {
    if (!anterior || !siguiente || anterior.ajeno || siguiente.ajeno || anterior.equipoSeccion !== siguiente.equipoSeccion
        || CITAS_INICIALES_JAVA.test(siguiente.declaracion)) return false;
    const { salto } = siguiente;
    if (anterior.itemHtml && siguiente.itemHtml) {
        if (HERMANOS_HTML_JAVA.test(salto)) return true;
        if (SALTO_INTERNO_HTML_JAVA.test(salto) && salto.includes('<')) return true;
    }
    if (anterior.vineta?.trimStart() === '•' && !siguiente.vineta && siguiente.sangria > anterior.sangria
        && SALTO_CONTINUACION_VINETA_JAVA.test(salto)) return true;
    if (anterior.vineta || siguiente.vineta) {
        if (salto.includes('\n')) return Boolean(anterior.vineta && anterior.vineta === siguiente.vineta && /^[.!?;\s]+$/.test(salto));
    }
    return /^[.!?;\t\p{Zs}]*(?:\r?\n[\t\p{Zs}]*)?$/u.test(salto);
}

function oracionesConAmbitoJava(fuente) {
    let equipoSeccion;
    let bloqueAjeno = false;
    let itemHtml = false;
    let desde = 0;
    let finAnterior = 0;
    const listas = [];
    const tramos = [];
    const equipos = new Set();
    const partes = fuente.split(LIMITE_ORACION_JAVA);
    for (let indice = 0; indice < partes.length; indice += 2) {
        const crudo = partes[indice];
        const inicio = desde;
        const fin = inicio + crudo.length;
        desde = fin + (partes[indice + 1]?.length ?? 0);
        const vineta = crudo.match(VINETA_JAVA)?.[0].trimEnd();
        const texto = vineta ? crudo.slice(vineta.length) : crudo;
        // Conservo la tilde afirmativa hasta delimitar condiciones; la evidencia sigue normalizada.
        const declaracion = normalizarTexto(texto.replace(SI_AFIRMATIVO_JAVA, `s${MARCA_AFIRMACION_JAVA}i`))
            .replace(/^[-*_+–—#\s]+|[*_]+$/g, '').trim();
        if (!declaracion) continue;
        const salto = fuente.slice(finAnterior, inicio);
        finAnterior = fin;
        for (const [, cierre, nombre] of salto.matchAll(/<(\/?)(li|ul|ol)\b[^>]*>/gi)) {
            if (nombre.toLowerCase() === 'li') itemHtml = !cierre;
            else if (cierre) itemHtml = listas.pop() ?? false;
            else {
                listas.push(itemHtml);
                itemHtml = false;
            }
        }
        // Leo el ámbito después de la cita, sin usar preguntas ni alternativas partidas como afirmaciones.
        const despuesDeCita = declaracion.replace(CITAS_INICIALES_JAVA, '');
        const limite = partes[indice + 1] ?? '';
        const continuaConAlternativa = /^\s*<br\b/i.test(limite)
            && /^(?:[yeou]|ni|segun|dependiendo)\b/.test(normalizarTexto(partes[indice + 2] ?? '').trim());
        const ambitoIncierto = despuesDeCita !== declaracion && (limite.startsWith('?') || continuaConAlternativa);
        const declaracionDeAmbito = ambitoIncierto ? '' : despuesDeCita;
        const ajeno = despuesDeCita.match(ALCANCE_AJENO_JAVA);
        const restoAjeno = ajeno && despuesDeCita.slice(ajeno[0].length).trimStart();
        const propio = ALCANCE_PROPIO_JAVA.test(declaracionDeAmbito)
            && (/^(?:para|en)\b/.test(declaracionDeAmbito) || declaracionDeAmbito.endsWith(':'));
        if (ajeno && (!restoAjeno || restoAjeno.startsWith(':'))) bloqueAjeno = true;
        else if (propio) {
            bloqueAjeno = false;
            equipoSeccion = undefined;
        }
        const sangria = crudo.length - crudo.trimStart().length;
        const tramo = { declaracion, declaracionDeAmbito, salto, vineta, sangria, itemHtml, ajeno: Boolean(ajeno) || bloqueAjeno, equipoSeccion };
        tramos.push(tramo);
        if (tramo.ajeno) continue;
        const encabezadoEquipo = declaracion.match(SECCION_EQUIPO_JAVA)?.[1];
        if (encabezadoEquipo && !declaracion.includes(MARCA_CITA_JAVA)) equipoSeccion = encabezadoEquipo;
        tramo.equipoSeccion = equipoSeccion;
        if (!equipoSeccion && !declaracionDeAmbito.includes(MARCA_CITA_JAVA)) {
            const equipo = declaracionDeAmbito.match(/^la vacante corresponde al equipo (.+)$/)?.[1];
            if (equipo) equipos.add(equipo);
        }
    }
    const equipoVigente = equipos.size === 1 ? [...equipos][0] : undefined;
    let rolVigente;
    const descartados = new Set();
    for (const { declaracionDeAmbito, equipoSeccion, ajeno } of tramos) {
        if (ajeno || (equipoSeccion && equipoSeccion !== equipoVigente) || declaracionDeAmbito.includes(MARCA_CITA_JAVA)) continue;
        const [, rol, descartado] = declaracionDeAmbito.match(ROL_VIGENTE_JAVA) ?? [];
        if (!rol) continue;
        if (ROL_AMBIGUO_JAVA.test(rol) || (rolVigente && rolVigente !== rol)) {
            rolVigente = undefined;
            break;
        }
        rolVigente = rol;
        if (descartado && !ROL_AMBIGUO_JAVA.test(descartado)) descartados.add(descartado);
    }
    if (descartados.has(rolVigente)) rolVigente = undefined;
    const contextoVigente = { equipoVigente, rolVigente, descartados };
    return tramos.flatMap((tramo, indice) => {
        if (tramo.ajeno) return [];
        const { declaracion, equipoSeccion, vineta, itemHtml } = tramo;
        let equipo = equipoSeccion;
        const partes = declaracion.split(CONTRASTE_JAVA);
        return partes.flatMap((parte, i) => i % 2 ? [] : separarRetornoPropioJava(parte, partes[i + 1])).flatMap(({ fragmento, retornoPropio }) => {
            const parte = fragmento.trim();
            const prefijo = parte.endsWith(':') ? null : parte.match(PREFIJO_EQUIPO_JAVA);
            if (prefijo) equipo = prefijo[1].trim();
            else if (/^(?:para|en)\b/.test(parte) && ALCANCE_PROPIO_JAVA.test(parte)) equipo = undefined;
            const oracion = prefijo ? parte.slice(prefijo[0].length) : parte;
            const inicioPropio = oracion.match(ALCANCE_PROPIO_JAVA)?.[0];
            const referencia = (inicioPropio ? oracion.slice(inicioPropio.length).replace(/^ *[:,] */, '') : oracion).match(REFERENCIA_CONTIGUA_JAVA);
            if (referencia) {
                const [, tecnologia, alcance = ''] = referencia;
                if (parte.includes(MARCA_CITA_JAVA) || !INICIO_ALCANCE_JAVA.test(alcance)) return [];
                const anterior = tramos[indice - 1];
                const siguiente = tramos[indice + 1];
                const vecinos = [sonContiguosParaJava(anterior, tramo) && anterior, sonContiguosParaJava(tramo, siguiente) && siguiente].filter(Boolean);
                return { referenciaJava: { tecnologia, restricciones: alcance.split(ENLACE_ALCANCE_JAVA), vecinos, contextoVigente,
                    equipoJava: equipo ?? equipoVigente } };
            }
            return { oracion, contextoJava: { ...contextoVigente, equipo, tramo, retornoPropio, item: Boolean(vineta || itemHtml) } };
        });
    });
}

function separarRetornoPropioJava(fragmento, contrasteSiguiente) {
    const retorno = fragmento.match(/(?: *, *| +)[ye] +(?=para esta vacante\b)/);
    const prefijo = retorno && fragmento.match(PREFIJO_EQUIPO_JAVA);
    if (!prefijo) return [{ fragmento }];
    const anterior = fragmento.slice(prefijo[0].length, retorno.index);
    const previo = retorno[0].includes(',') ? anterior.replace(INCISO_INDIFERENTE_JAVA, ' ').trim() : anterior;
    const propio = fragmento.slice(retorno.index + retorno[0].length);
    const predicado = propio.replace(/^para esta vacante\b[ :,]*/, '');
    // Con coma, una concesión o un alcance universal separan la obligación de una condición no enumerada.
    const regresoIncondicional = retorno[0].includes(',') && !/[:,]/.test(previo)
        && (/\ben todos los casos$/.test(predicado) || contrasteSiguiente === 'aunque');
    const alcancePrevio = INICIO_ALCANCE_JAVA.test(previo) || SUFIJO_ALCANCE_JAVA.test(previo) || /\b(?:cuando|sin importar si)\b/.test(previo);
    if (!PREDICADO_DISTINTO_JAVA.test(predicado) || (alcancePrevio && !regresoIncondicional)) return [{ fragmento }];
    return [{ fragmento: fragmento.slice(0, retorno.index) }, { fragmento: propio, retornoPropio: true }];
}

function restriccionAcreditadaParaJava(restriccion, { equipoVigente, rolVigente, descartados }) {
    const destino = restriccion.match(RESTRICCION_EQUIPO_JAVA)?.[1];
    if (destino) return destino === equipoVigente;
    const requerido = restriccion.match(ROL_CONDICION_JAVA)?.[1];
    const excepcion = restriccion.match(ROL_EXCEPCION_JAVA)?.[1];
    return Boolean(rolVigente && (requerido === rolVigente || descartados.has(excepcion)));
}

function alcanceInicialParaJava(fragmento) {
    const condicion = fragmento.match(CONDICION_INICIAL_JAVA);
    const prefijo = condicion && fragmento.slice(condicion[0].length).match(PREFIJO_EQUIPO_JAVA);
    return { longitud: (condicion?.[0].length ?? 0) + (prefijo?.[0].length ?? 0), condicion: condicion?.[1], equipo: prefijo?.[1] };
}

function textoComparableJava(texto) {
    return normalizarTexto(texto.replaceAll(MARCA_CITA_JAVA, ' ').replaceAll(MARCA_AFIRMACION_JAVA, ''));
}

function delimitarPredicadoParaJava(fragmento, contexto) {
    // El inciso no acredita tecnologías; sólo retiro su contenido del predicado, no de la evidencia.
    const sinInciso = fragmento.replace(INCISO_INDIFERENTE_JAVA, '');
    const declaracion = sinInciso === fragmento ? fragmento : sinInciso.trim().replace(/^, *| *, *$/g, '');
    const { longitud, condicion, equipo } = alcanceInicialParaJava(declaracion);
    let predicado = declaracion.slice(longitud);
    const final = predicado.match(SUFIJO_ALCANCE_JAVA);
    const restricciones = condicion ? [condicion] : [];
    if (final) {
        restricciones.push(...final[1].split(ENLACE_ALCANCE_JAVA));
        predicado = predicado.slice(0, final.index);
    }
    const aplicable = [equipo, contexto.equipo].every(destino => !destino || destino === contexto.equipoVigente)
        && restricciones.every(restriccion => restriccionAcreditadaParaJava(restriccion, contexto));
    return { predicado: textoComparableJava(predicado), aplicable,
        equipoJava: equipo ?? contexto.equipo ?? contexto.equipoVigente };
}

// shortcut: enlazo sólo una referencia explícita y literal, sin inferir alias ni sujetos tácitos.
function aplicarReferenciasContiguasJava(referencias, clausulas) {
    for (const { tecnologia, restricciones, vecinos, contextoVigente, equipoJava } of referencias) {
        const patron = PATRON_JAVA_EXCLUYENTE.find(expresion => tecnologia.match(expresion)?.[0] === tecnologia);
        if (!patron || restricciones.every(restriccion => restriccionAcreditadaParaJava(restriccion, contextoVigente))) continue;
        const aparicion = new RegExp(patron.source, 'gi');
        for (const vecino of vecinos) {
            const afectadas = clausulas.filter(clausula => clausula.tramoJava === vecino && clausula.equipoJava === equipoJava &&
                [...clausula.predicadoJava.matchAll(aparicion)].some(coincidencia =>
                    coincidencia[0] === tecnologia && esRequisito(clausula, 'java', coincidencia)));
            if (!afectadas.length) continue;
            for (const clausula of afectadas) (clausula.javaNoAplicable ??= new Set()).add(tecnologia);
            // Una referencia pospuesta no se arrastra al siguiente requisito independiente.
            break;
        }
    }
}

const CONECTOR_DE_CLAUSULA = String.raw`\b(?:pero|but|sin embargo|aunque|en cambio|mientras que)\b|\b[ye]\s+(?=(?:buscamos|somos|se\s+busca)\b)`;
const CORTE_DE_CLAUSULA = new RegExp(String.raw`[.!?;\n]+|${CONECTOR_DE_CLAUSULA}`, 'i');
// En listas compactas, el punto seguido por parte de un nombre no corta el requisito.
const CORTE_DE_LISTA_COMPACTA = new RegExp(String.raw`[!?;\n]+|\.(?![a-z0-9])|${CONECTOR_DE_CLAUSULA}`, 'i');

/* Sustituyo las menciones globales por evidencia local del requisito.
 * ponytail: uso cláusulas y vocabulario acotado; lo ambiguo sigue hacia IA,
 * no intento resolver dependencias gramaticales generales.
 */
function extraerClausulas(oferta, soloVacanteParaJava = false, { campoRequisitosComoLista = false } = {}) {
    const crudos = oferta.datos_crudos && typeof oferta.datos_crudos === 'object' ? oferta.datos_crudos : {};
    const fuentes = [
        [oferta.titulo, true],
        [oferta.descripcion, false],
        ...['description', 'descriptionHtml', 'jobDescription', 'job_description', 'requirements', 'requisitos']
            .map(campo => [crudos[campo], false, /^(?:requirements|requisitos)$/.test(campo)]),
    ];
    return fuentes.flatMap(([texto, titulo, campoRequisitos = false]) => {
        const crudo = String(texto || '');
        const fuente = soloVacanteParaJava ? proyectarCitasParaJava(crudo) : crudo;
        let seccion = null;
        let requisitosActivos = campoRequisitos;
        // Conservo límites de párrafos/listas antes de normalizar espacios.
        const conservarUbicacion = campoRequisitosComoLista && !soloVacanteParaJava;
        const conLimites = conservarUbicacion
            ? fuente.replace(/•|<li\b[^>]*>/gi, marca => marca === '•' ? '\n' : '\n-'.padEnd(marca.length))
                .replace(/<\/?(?:p|div|li|ul|ol|br|h[1-6])\b[^>]*>/gi, marca => '\n'.padEnd(marca.length))
                .replace(/^(\s*(?:(?:requisitos|requirements)(?: +(?:obligatorios|deseables|opcionales))?|obligatorios|deseables|opcionales):)[ \t]/gim, '$1\n')
            : fuente.replace(/•|<li\b[^>]*>/gi, '\n- ')
                .replace(/<\/?(?:p|div|li|ul|ol|br|h[1-6])\b[^>]*>/gi, '\n');
        let fin = 0;
        const oraciones = soloVacanteParaJava ? oracionesConAmbitoJava(fuente)
            : conLimites.split(campoRequisitosComoLista ? CORTE_DE_LISTA_COMPACTA : CORTE_DE_CLAUSULA)
                .map(oracion => {
                    if (!conservarUbicacion) return { oracion };
                    const inicio = conLimites.indexOf(oracion, fin);
                    fin = inicio + oracion.length;
                    return { oracion, ubicacion: { inicio, fin } };
                });
        const referencias = [];
        const clausulas = oraciones.flatMap(({ oracion, contextoJava, referenciaJava, ubicacion }) => {
                if (referenciaJava) {
                    referencias.push(referenciaJava);
                    return [];
                }
                const encabezado = normalizarTexto(contextoJava ? oracion.replaceAll(MARCA_CITA_JAVA, ' ') : oracion);
                if (!encabezado) return [];
                const encabezadoRequisitos = esEncabezadoDeListaRequisitos(encabezado);
                if (encabezadoRequisitos || /^[\w\s-]+:$/.test(encabezado)) {
                    seccion = PATRON_OPCIONAL.test(encabezado) ? 'opcional' : encabezadoRequisitos ? 'obligatoria' : null;
                    requisitosActivos = encabezadoRequisitos;
                    return [];
                }
                // Heredo filas breves de requisitos, no párrafos narrativos.
                const sujetoNarrativo = PATRON_EMPRESA.test(encabezado) || PATRON_MENTORIA.test(encabezado)
                    || /\b(?:producto|product|equipo|team)\b/.test(encabezado);
                const item = !sujetoNarrativo && ((conservarUbicacion && (campoRequisitos || requisitosActivos)) || contextoJava?.item
                    || /^\s*-/.test(oracion) || (encabezado.split(' ').length <= 12
                    && /^(?:conocimientos\s+(?:en|de)|java|spring|j2ee|jee|jakarta|hibernate|angular|typescript|ingles|english|experiencia|puesto|senior|\d)\b/.test(encabezado)));
                if (!item) {
                    seccion = null;
                    requisitosActivos = false;
                }
                let modificadorCompartido = seccion === 'opcional';
                const coordinada = oracion.replace(/\bcon\b/gi, (con, indice) =>
                    PATRON_OBLIGATORIO.test(normalizarTexto(oracion.slice(0, indice))) || PATRON_OPCIONAL.test(normalizarTexto(oracion.slice(0, indice))) ? ',' : con);
                // Separo coordinaciones por señales, no por frases de prefijos.
                // Los sufijos sin señal ("no excluyente") siguen con su requisito.
                const fragmentos = [];
                const alternativas = [...coordinada.matchAll(patronDeAlternativasTecnologicas(coordinada, Boolean(contextoJava), contextoJava?.retornoPropio))];
                const listaInglesa = contextoJava && coordinada.match(LISTA_UNA_TECNOLOGIA_INGLESA);
                if (listaInglesa) alternativas.push(listaInglesa);
                const sufijoIngles = listaInglesa && coordinada.slice(listaInglesa[0].length).match(CIERRE_LISTA_INGLESA)?.[0];
                const corteIngles = sufijoIngles ? listaInglesa[0].length + sufijoIngles.length : -1;
                const complementoIngles = sufijoIngles && coordinada.slice(corteIngles).match(COMPLEMENTO_OBLIGATORIO_INGLES)?.[1];
                const condicionInicial = contextoJava ? alcanceInicialParaJava(coordinada).longitud : 0;
                const listaAcotada = contextoJava ? coordinada.slice(condicionInicial).match(LISTA_ACOTADA_JAVA)?.[0].length ?? 0 : 0;
                // No separo una restricción antepuesta ni condiciones que rigen juntas sobre el mismo predicado.
                const separada = coordinada.replace(/,|\b[ye]\b|\band\b| +(?=(?:as well as|along with|in addition to|plus)\b)/gi, (separador, indice) => {
                    if (separador.startsWith(' ')) return complementoIngles && indice === corteIngles ? '\n' : separador;
                    const enlaceDeAlcance = contextoJava && /^[,ye]$/i.test(separador)
                        && (SUFIJO_ALCANCE_JAVA.test(coordinada.slice(condicionInicial, indice))
                            || /\bsi o si *$/.test(coordinada.slice(condicionInicial, indice)))
                        && INICIO_ALCANCE_JAVA.test(coordinada.slice(indice + separador.length).trimStart().replace(/^[ye] +/, ''));
                    return enlaceDeAlcance || indice < condicionInicial + listaAcotada
                        || alternativas.some(item => indice >= item.index && indice < item.index + item[0].length) ? separador : '\n';
                });
                for (const parte of separada.split('\n')) {
                    const siguiente = normalizarTexto(parte);
                    if (fragmentos.length && !PATRON_SENAL.test(siguiente)
                        && !(contextoJava && PREDICADO_DISTINTO_JAVA.test(siguiente))) {
                        fragmentos[fragmentos.length - 1] += `, ${parte}`;
                    } else {
                        fragmentos.push(parte);
                    }
                }
                // Comparto hacia atrás el sufijo opcional de la lista; una
                // obligación propia corta el alcance, no se vuelve deseable.
                const opcionalesColectivos = new Set();
                for (let indice = fragmentos.length - 1; indice >= 0; indice--) {
                    const texto = normalizarTexto(fragmentos[indice]);
                    const sufijo = texto.match(PATRON_OPCIONAL_FINAL);
                    if (!sufijo || PATRON_OBLIGATORIO.test(texto.slice(0, sufijo.index))) continue;
                    for (let anterior = indice - 1; anterior >= 0; anterior--) {
                        const previo = normalizarTexto(fragmentos[anterior]);
                        if (PATRON_OBLIGATORIO.test(previo) || PATRON_OPCIONAL.test(previo) || PATRON_NEGACION.test(previo)) break;
                        opcionalesColectivos.add(anterior);
                    }
                }
                return fragmentos.map((fragmento, indice) => {
                        const original = normalizarTexto(fragmento).replace(/^[-\s]+/, '');
                        const alcance = contextoJava ? delimitarPredicadoParaJava(original, contextoJava) : undefined;
                        const texto = contextoJava ? textoComparableJava(original) : original;
                        const predicado = alcance?.predicado ?? texto;
                        const complementoObligatorio = indice === 1 && complementoIngles && predicado.startsWith(complementoIngles);
                        // «Plus» suma una obligación si el complemento trae su propio marcador obligatorio.
                        const textoOpcional = complementoObligatorio ? predicado.replace(/^plus /, '') : predicado;
                        const opcional = PATRON_OPCIONAL.test(textoOpcional) || PATRON_NEGACION.test(predicado);
                        // Una lista comparte su modificador, salvo requisito propio explícito.
                        const omitida = opcional || opcionalesColectivos.has(indice) || (modificadorCompartido && !PATRON_OBLIGATORIO.test(predicado));
                        if (alcance?.aplicable !== false) modificadorCompartido = omitida;
                        return { texto, predicadoJava: alcance?.predicado, aplicableJava: alcance?.aplicable, equipoJava: alcance?.equipoJava,
                            tramoJava: contextoJava?.tramo, retornoPropioJava: contextoJava?.retornoPropio, titulo, omitida,
                            obligatorioHeredado: seccion === 'obligatoria' || Boolean(complementoObligatorio), campoRequisitos: requisitosActivos,
                            ...(ubicacion && { ubicacion, opcionalHeredado: seccion === 'opcional' && omitida }) };
                    });
            })
            .filter(clausula => clausula.texto);
        aplicarReferenciasContiguasJava(referencias, clausulas);
        return clausulas;
    });
}

function esEncabezadoDeListaRequisitos(encabezadoNormalizado) {
    return /^(?:requisitos|requirements)(?:\s+(?:obligatorios?|excluyentes?|mandatory|required|deseables?|opcionales?|optional|preferred|nice\s+to\s+have))?:?$/.test(encabezadoNormalizado)
        || /^(?:deseables|opcionales|obligatorios):?$/.test(encabezadoNormalizado);
}

const PATRON_SENAL = /\b(?:java|spring|j2ee|jee|jakarta|hibernate|ingles|english|bilingual|bilingue|senior|sr|lead|lider|experiencia|experience|candidat\w*|\d+\s*\+?\s*(?:anos?|years?))\b/;
const PATRON_OPCIONAL = /\b(?:deseables?|opcional(?:es)?|plus|preferible|preferentemente|valorable|nice\s+to\s+have|optional|preferred)\b|\bno\s+(?:es\s+)?(?:excluyente|obligatori[oa]|requerid[oa]|necesari[oa])\b/;
const PATRON_NEGACION = /\b(?:no\s+(?:se\s+)?(?:requiere\w*|exige\w*|necesita\w*|pedimos)|sin\s+(?:necesidad|experiencia)|not\s+required|do\s+not\s+require)\b/;
const PATRON_OPCIONAL_FINAL = new RegExp(`(?:${PATRON_OPCIONAL.source}|${PATRON_NEGACION.source})\\s*$`);
const PATRON_OBLIGATORIO = /\b(?:requiere\w*|requerid\w*|requisito\w*|obligatori\w*|excluyente\w*|exige\w*|imprescindible\w*|required|mandatory|must|need)\b/;
// shortcut: separo predicados reconocibles sin cortar el sufijo común de una lista.
const PREDICADO_DISTINTO_JAVA = new RegExp(`^(?:se (?:requiere|exige|necesita)n? |(?:es|resulta) obligatori[oa] (?!${MARCADOR_ALCANCE_JAVA}\\b)\\S|(?:[a-z0-9#+-]+ ){1,8}(?:(?:es|resulta) (?:${PATRON_OBLIGATORIO.source}|deseable|opcional)\\b|(?:usa|utiliza|emplea)n? ))|${ROL_VIGENTE_JAVA.source}`);
const PATRON_ROL = /\b(?:desarrollador\w*|developer|engineer|ingenier\w*|puesto|posicion|rol|perfil|candidat\w*)\b/;
const PATRON_MENTORIA = /\b(?:mentor\w*|aprend\w*|junto\s+a|acompan\w*|guiad\w*|reportar\w*|report\s+to)\b/;
const PATRON_EMPRESA = /\b(?:empresa|compania|organizacion|mercado|trayectoria|company|founded)\b/;

// Reconozco alternativas locales, sin anular otra obligación de la misma oferta.
const PATRON_NIVELES_ALTERNATIVOS = /\b(?:ssr|semi[\s-]*senior)(?:\s*(?:\/|[-–—]|\bo\b)\s*(?:sr|senior)\b)?|\b(?:sr|senior)\s*(?:\/|[-–—]|\bo\b)\s*(?:ssr|semi[\s-]*senior)\b/gi;
const NOMBRES_PATRON_JAVA = ['java', 'spring_boot', 'j2ee', 'jee', 'jakarta_ee', 'hibernate'];
const NOMBRE_TECNOLOGIA = String.raw`[a-z][\w#+-]*(?:\s+(?:boot|ee))?`;
const NOMBRE_TECNOLOGIA_COMPACTO = String.raw`[a-z][\w#+-]*(?:\.[\w#+-]+)*(?:\s+(?:boot|ee))?`;
const ES_NOMBRE_TECNOLOGIA = new RegExp(`^${NOMBRE_TECNOLOGIA}$`);
const OPCION_INGLESA = String.raw`(?!(?:required|mandatory|preferred|optional)\b)${NOMBRE_TECNOLOGIA}`;
const CONJUNCION_FINAL_INGLESA = String.raw`(?:\s*,\s*|\s+)(?:and|or)\s+`;
const SEPARADOR_LISTA_INGLESA = new RegExp(String.raw`${CONJUNCION_FINAL_INGLESA}|\s*,\s*`, 'i');
const MARCA_OBLIGATORIA_INGLESA = String.raw`(?:required|mandatory)\b`;
const COPULA_INGLESA = String.raw`\s+(?:is|are)\s+`;
const PREDICADO_OBLIGATORIO_INGLES = `${COPULA_INGLESA}${MARCA_OBLIGATORIA_INGLESA}`;
const OBJETO_NEGADO_INGLES = new RegExp(String.raw`^(.+?)${COPULA_INGLESA}not\s+${MARCA_OBLIGATORIA_INGLESA}\.?$`, 'i');
const OBJETO_NEGADO_INICIAL_INGLES = new RegExp(String.raw`^no\s+(.+?)${PREDICADO_OBLIGATORIO_INGLES}\.?$`, 'i');
const SUFIJO_OBLIGATORIO_INGLES = String.raw`(?:${PREDICADO_OBLIGATORIO_INGLES}|\s*,\s*${MARCA_OBLIGATORIA_INGLESA})`;
const CIERRE_LISTA_INGLESA = new RegExp(`^${SUFIJO_OBLIGATORIO_INGLES}`, 'i');
const OBJETO_OBLIGATORIO = new RegExp(`^(?:se requiere (.+)|(.+)${PREDICADO_OBLIGATORIO_INGLES})$`, 'i');
const OBJETO_OBLIGATORIO_COMPACTO = new RegExp(`^se requieren (.+)$`, 'i');
const CAPACIDAD_NOMINAL_INGLESA = String.raw`(?:experience|skills|proficiency)`;
const CAPACIDAD_TECNOLOGICA_INGLESA = String.raw`${NOMBRE_TECNOLOGIA}(?: ${CAPACIDAD_NOMINAL_INGLESA})?`;
const EXPERIENCIA_PREPOSICIONAL_INGLESA = String.raw`(?:experience|proficiency) (?:in|with) `;
const EXPERIENCIA_TECNOLOGICA_INGLESA = `(?:${EXPERIENCIA_PREPOSICIONAL_INGLESA}${NOMBRE_TECNOLOGIA}|${NOMBRE_TECNOLOGIA} ${CAPACIDAD_NOMINAL_INGLESA})`;
const CALIFICADOR_CAPACIDAD_INGLESA = String.raw`(?:(?!(?:no|not|without)\b)[a-z]+(?:-[a-z]+)* ){0,2}`;
const CAPACIDAD_SIMPLE_INGLESA = `(?:${NOMBRE_TECNOLOGIA}|${CALIFICADOR_CAPACIDAD_INGLESA}${EXPERIENCIA_TECNOLOGICA_INGLESA})`;
const crearMarcoCapacidadInglesa = nombre => new RegExp(
    `^(${CALIFICADOR_CAPACIDAD_INGLESA}?)(?:${EXPERIENCIA_PREPOSICIONAL_INGLESA}(.+)|(${nombre}) ${CAPACIDAD_NOMINAL_INGLESA})$`);
const MARCO_CAPACIDAD_INGLESA = crearMarcoCapacidadInglesa(NOMBRE_TECNOLOGIA);
const MARCO_CAPACIDAD_INGLESA_COMPACTA = crearMarcoCapacidadInglesa(NOMBRE_TECNOLOGIA_COMPACTO);
const COMPLEMENTO_OBLIGATORIO_INGLES = new RegExp(
    String.raw`^\s*,?\s*(as well as ${EXPERIENCIA_TECNOLOGICA_INGLESA}\b|(?:along with|in addition to) ${CAPACIDAD_TECNOLOGICA_INGLESA}(?=\s*(?:$|[,.;]))`
    + String.raw`|plus (?:${MARCA_OBLIGATORIA_INGLESA}|${CAPACIDAD_SIMPLE_INGLESA}${PREDICADO_OBLIGATORIO_INGLES}))`, 'i');
// El cierre separa el modificador común de los nombres; sólo hay una conjunción final de lista.
const LISTA_UNA_TECNOLOGIA_INGLESA = new RegExp(
    String.raw`^(?:(?:required|requirements)\s*:\s*)?(?:at least )?one of (${OPCION_INGLESA}(?:\s*,\s*${OPCION_INGLESA})*(?:${CONJUNCION_FINAL_INGLESA}${OPCION_INGLESA})?)(?=$|${SUFIJO_OBLIGATORIO_INGLES})`, 'i');
const LISTA_ACOTADA_JAVA = new RegExp(`^(?:(?:se (?:requiere|exige|necesita)n?|(?:es )?obligatori[oa]) )?${NOMBRE_TECNOLOGIA}`
    + `(?: *(?:,|\\b(?:y|e|and)\\b) *${NOMBRE_TECNOLOGIA})+`
    + `(?:(?: (?:son )?(?:obligatori[oa]s|excluyentes|requerid[oa]s))(?=$| ${MARCADOR_ALCANCE_JAVA}\\b)|(?= ${MARCADOR_ALCANCE_JAVA}\\b))`);
const PATRON_TECNOLOGIAS_ALTERNATIVAS = new RegExp(
    String.raw`\b(?:al\s+menos\s+un[oa]\s+(?:entre|de)\s+${NOMBRE_TECNOLOGIA}(?:\s*(?:,|\b(?:y|o|or)\b)\s*${NOMBRE_TECNOLOGIA})+|${NOMBRE_TECNOLOGIA}(?:\s+(?:o|or)\s+${NOMBRE_TECNOLOGIA})+)`, 'gi');
const ENLACE_ALTERNATIVA_ENFATICA_JAVA = String.raw`(?:\s+(?:${SI_AFIRMATIVO_NORMALIZADO_JAVA}|(?:es\s+)?obligatori[oa]))?(?:\s+si o si)?(?:\s*,\s*|\s+)(?:o(?:\s+bien)?|or)\s+(?:se acepta\s+)?(?:(?:en|con|de)\s+)?`;

function ramasListaTecnologicaInglesa(texto, clausulaCompleta = false) {
    const lista = texto.match(LISTA_UNA_TECNOLOGIA_INGLESA);
    if (!lista) return [];
    if (clausulaCompleta) {
        const cierre = texto.slice(lista[0].length);
        if (cierre && cierre.match(CIERRE_LISTA_INGLESA)?.[0] !== cierre) return [];
    }
    return lista[1].split(SEPARADOR_LISTA_INGLESA);
}

const separarDisyuncionInglesa = objeto => objeto.split(/\s+or\s+/i);

function extraerRamasObligatorias(texto, separarRamas = separarDisyuncionInglesa, contratoCompacto = false) {
    if (contratoCompacto && OBJETO_NEGADO_INICIAL_INGLES.test(texto)) return [];
    const [, objetoPospuesto, objetoAntepuesto] = texto.match(OBJETO_OBLIGATORIO)
        ?? (contratoCompacto ? texto.match(OBJETO_OBLIGATORIO_COMPACTO) : null) ?? [];
    const objeto = objetoPospuesto ?? objetoAntepuesto;
    return objeto ? separarRamas(objeto) : [];
}

function separarMarcoCapacidadInglesa(texto, contratoCompacto = false) {
    const rama = texto.toLowerCase().replace(/\s+/g, ' ').trim();
    const marco = contratoCompacto ? MARCO_CAPACIDAD_INGLESA_COMPACTA : MARCO_CAPACIDAD_INGLESA;
    const [, calificador = '', conPreposicion, conSufijo] = rama.match(marco) ?? [];
    return { tecnologia: conPreposicion ?? conSufijo ?? rama, calificador: calificador.trim() };
}

function identidadCapacidadInglesaSimple({ tecnologia, calificador }) {
    return /^(?:hands[- ]on|practical)?$/.test(calificador) ? tecnologia : '';
}

function extraerCapacidadesNegadasIngles(texto, separarRamas = separarDisyuncionInglesa, contratoCompacto = false) {
    const objeto = texto.match(OBJETO_NEGADO_INGLES)?.[1]
        ?? (contratoCompacto ? texto.match(OBJETO_NEGADO_INICIAL_INGLES)?.[1] : null);
    return objeto ? separarRamas(objeto).map(rama => separarMarcoCapacidadInglesa(rama, contratoCompacto)) : [];
}

function esTecnologiaAjenaAJava(tecnologia) {
    return !PATRON_JAVA_EXCLUYENTE.some(patron => patron.test(tecnologia));
}

function patronDeAlternativasTecnologicas(texto, paraJava, incisoIndiferente = false) {
    const base = PATRON_TECNOLOGIAS_ALTERNATIVAS.source;
    return paraJava && (incisoIndiferente || ENFASIS_JAVA.test(texto))
        ? new RegExp(String.raw`\b${NOMBRE_TECNOLOGIA}(?:${ENLACE_ALTERNATIVA_ENFATICA_JAVA}${NOMBRE_TECNOLOGIA})+|${base}`, 'gi')
        : new RegExp(base, 'gi');
}

function esAlternativa(texto, tipo, coincidencia, incisoIndiferente = false) {
    if (tipo === 'java') {
        const listaInglesa = texto.match(LISTA_UNA_TECNOLOGIA_INGLESA);
        if (listaInglesa && coincidencia.index < listaInglesa[0].length) {
            return ramasListaTecnologicaInglesa(texto).some(esTecnologiaAjenaAJava);
        }
        // Reconozco el requisito completo: «experience» no es una rama por sí sola.
        const capacidades = extraerRamasObligatorias(texto)
            .map(rama => identidadCapacidadInglesaSimple(separarMarcoCapacidadInglesa(rama)));
        if (capacidades.every(tecnologia => ES_NOMBRE_TECNOLOGIA.test(tecnologia))
            && capacidades.some(tecnologia => !esTecnologiaAjenaAJava(tecnologia))
            && capacidades.some(esTecnologiaAjenaAJava)) return true;
    }
    const patron = tipo === 'seniority' ? new RegExp(PATRON_NIVELES_ALTERNATIVOS.source, 'gi')
        : patronDeAlternativasTecnologicas(texto, tipo === 'java', incisoIndiferente);
    return [...texto.matchAll(patron)].some(alternativa => {
        if (coincidencia.index < alternativa.index || coincidencia.index >= alternativa.index + alternativa[0].length) return false;
        if (tipo === 'seniority') return true;
        const antesOpcion = texto.slice(alternativa.index, coincidencia.index);
        const despuesOpcion = texto.slice(coincidencia.index + coincidencia[0].length);
        // Una obligación propia coordinada no es otra opción de la lista.
        if (/(?:,|\by\b)\s*$/.test(antesOpcion)
            && new RegExp(`^\\s*(?:${PATRON_OBLIGATORIO.source})`).test(despuesOpcion)) return false;
        const separador = tipo === 'java' && (incisoIndiferente || ENFASIS_JAVA.test(texto))
            ? new RegExp(String.raw`${ENLACE_ALTERNATIVA_ENFATICA_JAVA}|\s*(?:,|\b(?:y|o|or)\b)\s*`)
            : /\s*(?:,|\b(?:y|o|or)\b)\s*/;
        const tecnologias = alternativa[0].replace(/^al\s+menos\s+un[oa]\s+(?:entre|de)\s+/, '').split(separador);
        // Si todas las opciones son del ecosistema Java, conservo la exclusión.
        return tecnologias.some(esTecnologiaAjenaAJava);
    });
}

function esRequisito(clausula, tipo, coincidencia) {
    const { titulo, omitida, obligatorioHeredado, campoRequisitos } = clausula;
    if (omitida) return false;

    const texto = tipo === 'java' ? clausula.predicadoJava : clausula.texto;
    const obligatorio = obligatorioHeredado || PATRON_OBLIGATORIO.test(texto);
    const antes = texto.slice(0, coincidencia.index);
    const ultimoRol = [...antes.matchAll(new RegExp(PATRON_ROL.source, 'g'))].at(-1)?.index ?? -1;
    const ultimaEmpresa = [...antes.matchAll(new RegExp(PATRON_EMPRESA.source, 'g'))].at(-1)?.index ?? -1;
    const rol = PATRON_ROL.test(texto);
    if (tipo === 'seniority') {
        if (esAlternativa(texto, tipo, coincidencia) || /\bno\s+(?:buscamos|se\s+busca)\b/.test(antes)) return false;
        // El sujeto anterior a la señal distingue candidato de empresa/mentor;
        // acompañar juniors DESPUÉS del nivel no vuelve opcional el puesto Senior.
        const despues = texto.slice(coincidencia.index + coincidencia[0].length);
        if (/^\s+(?:equipo|team|profesionales)\b/.test(despues)) return false;
        const ultimoEquipo = [...antes.matchAll(/\b(?:equipo|team|profesionales)\b/g)].at(-1)?.index ?? -1;
        if (ultimoEquipo > ultimoRol) return false;
        const ultimaMentoria = [...antes.matchAll(new RegExp(PATRON_MENTORIA.source, 'g'))].at(-1)?.index ?? -1;
        const rolMentor = ultimaMentoria >= 0 && ultimoRol > ultimaMentoria
            && /^(?:junto\s+a|report\s+to|reportar\w*\s+a|guiad\w*\s+por)\b/.test(antes.slice(ultimaMentoria));
        if (rolMentor || ultimaMentoria > ultimoRol || ultimaEmpresa > ultimoRol) return false;
        const rolLocal = ultimoRol >= 0 || /^\s+(?:developer|engineer|desarrollador\w*)\b/.test(despues);
        return titulo || obligatorio || rolLocal || /^(?:buscamos\s+|se\s+busca\s+)?(?:junior|trainee|senior|sr|tech\s+lead|team\s+lead|lider\s+de\s+equipo|lead\s+(?:developer|engineer))\b/.test(texto);
    }
    if (tipo === 'java') {
        const capacidadesNegadas = extraerCapacidadesNegadasIngles(texto);
        // La negación afecta al objeto tecnológico, no a una mención de Java fuera de él.
        if (capacidadesNegadas.some(({ tecnologia }) => !esTecnologiaAjenaAJava(tecnologia))
            && capacidadesNegadas.every(({ tecnologia }) => ES_NOMBRE_TECNOLOGIA.test(tecnologia))) return false;
        const alternativaExplicita = clausula.retornoPropioJava || /\bsin importar si\b/.test(clausula.texto);
        if (esAlternativa(texto, tipo, coincidencia, alternativaExplicita)) return false;
        return titulo || obligatorio || (campoRequisitos && /^(?:java|spring\s*boot|j2ee|jee|jakarta\s*ee|hibernate)\b/.test(texto)) || rol || /\b(?:experiencia|conocimientos)\s+(?:en|con|de)\b/.test(texto);
    }
    // Un nivel lingüístico declarado sin condición opcional es un requisito;
    // las menciones narrativas sin evidencia quedan para IA.
    return obligatorio || rol || /^(?:ingles|english|fluent|conversational|upper.?intermediate|bilingual|bilingue)\b/.test(texto)
        || /\b(?:daily\s+(?:standups?|meetings?)\s+in\s+english|join\s+our\s+english.?speaking\s+team)\b/.test(texto);
}

function detectarRequisito(oferta, patrones, nombres, tipo) {
    for (const clausula of extraerClausulas(oferta, tipo === 'java')) {
        if (clausula.aplicableJava === false) continue;
        for (const [indice, patron] of patrones.entries()) {
            // Evalúo cada aparición: un mentor anterior no define otro puesto.
            const predicado = tipo === 'java' ? clausula.predicadoJava : clausula.texto;
            for (const coincidencia of predicado.matchAll(new RegExp(patron.source, 'gi'))) {
                if (!clausula.javaNoAplicable?.has(coincidencia[0]) && esRequisito(clausula, tipo, coincidencia)) {
                    const inicio = Math.max(0, coincidencia.index - 100);
                    const fin = Math.min(clausula.texto.length, inicio + 240);
                    const evidencia = `${inicio ? '…' : ''}${clausula.texto.slice(inicio, fin)}${fin < clausula.texto.length ? '…' : ''}`;
                    return { detectado: true, patron: nombres[indice] || nombres[0], evidencia };
                }
            }
        }
    }
    return { detectado: false, patron: null };
}

/**
 * Detecta si la oferta pide nivel Senior, SR o un rol de liderazgo (Lead, Líder).
 *
 * @param {Object} oferta - Fila de la tabla ofertas.
 * @returns {{ detectado: boolean, patron: string|null }}
 */
function detectarSeniorityExcluyente(oferta) {
    const patronesConNombre = [
        { patron: /\bsenior\b/i, nombre: 'senior' },
        { patron: /\bsr\b(?!\.)[\s.,;:)]/i, nombre: 'sr' },
        { patron: /\bsr[\s.,;:)]/i, nombre: 'sr' },
        { patron: /\bsr$/im, nombre: 'sr' },
        { patron: /\btech\s*lead\b/i, nombre: 'tech_lead' },
        { patron: /\bteam\s*lead\b/i, nombre: 'team_lead' },
        { patron: /\bengineering\s*lead\b/i, nombre: 'engineering_lead' },
        { patron: /\blead\s+developer\b/i, nombre: 'lead_developer' },
        { patron: /\blead\s+engineer\b/i, nombre: 'lead_engineer' },
        { patron: /\bl[ií]der\b/i, nombre: 'lider' },
    ];

    return detectarRequisito(oferta, patronesConNombre.map(item => item.patron), patronesConNombre.map(item => item.nombre), 'seniority');
}

/**
 * Detecta si la oferta requiere inglés avanzado/fluido/bilingüe como condición excluyente.
 * Solo se activa si el requisito es explícitamente excluyente (no "deseable" o "plus").
 *
 * @param {Object} oferta - Fila de la tabla ofertas.
 * @returns {{ detectado: boolean, patron: string|null, evidencia?: string }}
 */
function detectarInglesExcluyente(oferta) {
    return detectarRequisito(oferta, PATRON_INGLES_EXCLUYENTE, ['ingles_avanzado'], 'idioma');
}

/**
 * Detecta si la oferta es incompatible en modalidad o ubicación geográfica:
 * - Oferta remota con restricción territorial a otro país (incompatible con candidato en Argentina).
 * - Oferta presencial fuera de las zonas preferidas del candidato.
 * - Ubicación ausente o desconocida: conserva la incertidumbre y NO activa exclusión automática.
 *
 * @param {Object} oferta - Fila de la tabla ofertas.
 * @param {Object} preferencias - Fila de la tabla preferencias.
 * @returns {{ detectado: boolean, patron: string|null, evidencia?: string }}
 */
function detectarUbicacionIncompatible(oferta, preferencias) {
    const interpretacion = resolverModalidadOferta(oferta);
    const { modalidad } = interpretacion;
    const zonas = preferencias.zonas_preferidas || [];

    // Caso 1: Ofertas remotas restringidas a residentes de otro país.
    if ([modalidad, interpretacion.metadatos, interpretacion.titulo, interpretacion.descripcion].includes('remoto')) {
        const restriccionRemota = detectarRestriccionRemotaIncompatible({ ...oferta, modalidad: 'remoto' });
        if (restriccionRemota.detectado) {
            return {
                detectado: true,
                patron: 'remoto_restringido_pais',
                evidencia: restriccionRemota.evidencia,
            };
        }
    }

    // Solo aplica para ofertas presenciales (híbrido no se excluye determinísticamente).
    if (modalidad !== 'presencial') {
        return { detectado: false, patron: null };
    }

    // Si no hay zonas preferidas definidas, no se puede excluir por ubicación.
    if (zonas.length === 0) {
        return { detectado: false, patron: null };
    }

    // Verifico si la ubicación de la oferta coincide con alguna zona preferida o alias.
    const compatibilidad = estaEnZonasPreferidas(oferta.ubicacion, zonas);

    // Si la ubicación es vacía o null, compatibilidad es null:
    // Conservo la incertidumbre y NO excluyo de forma automática.
    if (compatibilidad === null) {
        return { detectado: false, patron: null };
    }

    if (!compatibilidad) {
        return { detectado: true, patron: 'presencial_fuera_de_zona' };
    }

    return { detectado: false, patron: null };
}

// ──────────────────────────────────────────────────────────────
// Porcentajes de rechazo por regla
// ──────────────────────────────────────────────────────────────

// Cada regla de exclusión tiene un porcentaje fijo bajo.
// ¿Por qué porcentajes bajos? Porque la oferta fue excluida por un criterio
// determinístico — el porcentaje refleja que la oferta no es compatible,
// no que tenga un 10% de compatibilidad. Son valores simbólicos.
const PORCENTAJE_EXCLUSION = {
    java: 10,
    seniority: 15,
    idioma: 15,
    ubicacion_modalidad: 10,
};

// ──────────────────────────────────────────────────────────────
// Función principal
// ──────────────────────────────────────────────────────────────

/**
 * Construye un item de desglose estructurado para una regla de exclusión activada.
 *
 * @param {string} regla - Identificador de la regla ('java', 'seniority', 'experiencia', 'idioma', 'ubicacion_modalidad').
 * @param {Object} detalle - Objeto con datos de la detección (patron, evidencia, etc.).
 * @param {Object} oferta - Oferta evaluada.
 * @returns {{ requisito: string, tipo: string, evidencia_oferta: string, evidencia_perfil: string, explicacion: string }}
 */
function construirItemExclusion(regla, detalle = {}, oferta = {}) {
    switch (regla) {
        case 'java':
            return {
                requisito: `Tecnología no permitida: Java${detalle.patron && detalle.patron !== 'java' ? ` (${detalle.patron})` : ''}`,
                tipo: 'obligatorio',
                evidencia_oferta: detalle.evidencia || 'Requisito Java detectado en la oferta',
                evidencia_perfil: 'Perfil excluye explícitamente posiciones con Java',
                explicacion: 'Se activó la regla de exclusión estricta: el perfil no acepta tecnologías del ecosistema Java.',
            };
        case 'seniority': {
            const detalleSeniority = {
                senior: 'Senior',
                sr: 'SR',
                tech_lead: 'Tech Lead',
                team_lead: 'Team Lead',
                engineering_lead: 'Engineering Lead',
                lead_developer: 'Lead Developer',
                lead_engineer: 'Lead Engineer',
                lider: 'Líder',
            }[detalle.patron] || detalle.patron || 'Senior / Lead';
            return {
                requisito: `Seniority máximo: ${detalleSeniority}`,
                tipo: 'obligatorio',
                evidencia_oferta: detalle.evidencia || `Nivel ${detalleSeniority} detectado`,
                evidencia_perfil: 'Perfil Trainee / Junior',
                explicacion: `La oferta exige nivel ${detalleSeniority}, incompatible con el perfil Trainee/Junior.`,
            };
        }
        case 'idioma':
            return {
                requisito: 'Inglés avanzado / bilingüe',
                tipo: 'obligatorio',
                evidencia_oferta: detalle.evidencia || 'Inglés avanzado o fluido requerido',
                evidencia_perfil: 'Perfil no cuenta con nivel de inglés avanzado/fluido confirmado',
                explicacion: 'La oferta exige inglés avanzado, fluido o bilingüe como condición excluyente.',
            };
        case 'ubicacion_modalidad':
            if (detalle.patron === 'remoto_restringido_pais') {
                return {
                    requisito: 'Residencia territorial remota compatible',
                    tipo: 'obligatorio',
                    evidencia_oferta: detalle.evidencia || 'Restricción geográfica en oferta remota',
                    evidencia_perfil: 'Candidato radicado en Argentina',
                    explicacion: 'La oferta es remota pero está restringida a residentes de otro país.',
                };
            }
            return {
                requisito: 'Ubicación presencial en zonas preferidas',
                tipo: 'obligatorio',
                evidencia_oferta: oferta.ubicacion || 'Ubicación presencial fuera de zona',
                evidencia_perfil: 'Zonas preferidas: CABA / GBA',
                explicacion: `La oferta es presencial en ${oferta.ubicacion || 'ubicación no especificada'}, fuera de las zonas preferidas.`,
            };
        default:
            return {
                requisito: `Exclusión: ${regla}`,
                tipo: 'obligatorio',
                evidencia_oferta: detalle.evidencia || '',
                evidencia_perfil: '',
                explicacion: `Regla de exclusión activada: ${regla}.`,
            };
    }
}

function esMarcaVetoLocalRecalculable(item) {
    const evidencia = item?.evidencia_oferta;
    if (typeof evidencia !== 'string' || !evidencia.trim()) return false;
    const coincide = (regla, patron) => Object.entries(construirItemExclusion(regla, { patron, evidencia }, { ubicacion: evidencia }))
        .every(([clave, valor]) => item[clave] === valor);
    return coincide('ubicacion_modalidad', 'remoto_restringido_pais') || coincide('ubicacion_modalidad') || coincide('idioma')
        || NOMBRES_PATRON_JAVA.some(patron => coincide('java', patron))
        || ['senior', 'sr', 'tech_lead', 'team_lead', 'engineering_lead', 'lead_developer', 'lead_engineer', 'lider']
            .some(patron => coincide('seniority', patron));
}

/**
 * Crea un desglose estructurado con cumplidos, no_cumplidos, por_confirmar y exclusiones
 * a partir de las exclusiones detectadas.
 *
 * @param {Array<{ regla: string, detalle: Object }>} exclusionesDetectadas - Lista de exclusiones detectadas.
 * @param {Object} oferta - Oferta evaluada.
 * @returns {{ cumplidos: Array, no_cumplidos: Array, por_confirmar: Array, exclusiones: Array }}
 */
function construirDesgloseExclusion(exclusionesDetectadas = [], oferta = {}) {
    const items = exclusionesDetectadas.map(e => construirItemExclusion(e.regla, e.detalle, oferta));
    return {
        cumplidos: [],
        no_cumplidos: [...items],
        por_confirmar: [],
        exclusiones: [...items],
        desglose_disponible: items.length > 0,
    };
}

/**
 * Evalúa todas las reglas de exclusión determinísticas sobre una oferta.
 *
 * Ejecuta las reglas en orden y devuelve el primer rechazo encontrado,
 * o false si la oferta pasa todas las reglas (y debe evaluarse con IA).
 *
 * El resultado SIEMPRE tiene `match: false` cuando la oferta es excluida,
 * porque las exclusiones determinísticas son incondicionales — ningún
 * bonus de IA o Next.js puede compensarlas.
 *
 * @param {Object} oferta - Fila de la tabla ofertas.
 * @param {Object} preferencias - Fila de la tabla preferencias.
 * @returns {{ excluida: boolean, match: boolean, porcentaje: number|null, razon: string, reglas: string[], explicacion: Object }}
 */
function evaluarReglasExclusion(oferta, preferencias) {
    const nombrePersona = String.raw`(?:desarrollador(?:es)?|developers?|ingenieros?|engineers?|personal|perfil(?:es)?|colegas?)`;
    // Conservo las dos fuentes; el metadato contradictorio no decide por sí solo.
    const junior = extraerClausulas(oferta).find(clausula =>
        [...clausula.texto.matchAll(/\b(?:junior|trainee)\b/g)]
            .some(coincidencia => {
                const antes = clausula.texto.slice(0, coincidencia.index);
                const personaAntes = antes.match(new RegExp(`\\b${nombrePersona}\\s*$`));
                const vacanteNominal = personaAntes && /\b(?:busca\w*|queremos|puesto|posicion|rol|vacante)\s+(?:para\s+)?(?:(?:un|una|unos|unas)\s+)?$/.test(antes.slice(0, personaAntes.index));
                // Amplío solo el conflicto: no altero los roles de las otras exclusiones.
                if (!esRequisito(clausula, 'seniority', coincidencia) && (clausula.omitida || !vacanteNominal)) return false;
                const ultimaVacante = [...antes.matchAll(/\b(?:busca\w*|queremos|puesto|posicion|rol|vacante)\b/g)].at(-1)?.index ?? -1;
                const negacion = [...antes.matchAll(/\bno\s+(?:se\s+)?(?:busca\w*|queremos)\b/g)].at(-1);
                const ultimoAjeno = [...antes.matchAll(new RegExp(`${PATRON_EMPRESA.source}|${PATRON_MENTORIA.source}|\\b(?:equipo|team|capacita\\w*|ensen\\w*|formar\\w*)\\b`, 'g'))].at(-1)?.index ?? -1;
                const conduccionTerceros = antes.match(/\b(?:liderar|coordinar|train)\s+(?:(?:un|a|the)\s+)?(?:(?:grupo|equipo|group|team)\s+(?:de|of)\s+)?(?:(?:desarrollador\w*|developers?)\s+)?$/);
                const despues = clausula.texto.slice(coincidencia.index + coincidencia[0].length);
                const personas = personaAntes || new RegExp(`^\\s+${nombrePersona}\\b`).test(despues);
                const rolPropio = new RegExp(`\\b(?:como|as|trabajar\\s+de)\\s+(?:(?:un|una|a|an|the)\\s+)?(?:${nombrePersona}\\s*)?$`).test(antes);
                // Entre personas con nivel, la coma continúa la enumeración de terceros.
                const enumeracionPersonas = personaAntes && antes.slice(0, personaAntes.index)
                    .match(new RegExp(`\\b${nombrePersona}\\s+(?:junior|trainee)\\s*,\\s*$`));
                const complementoTerceros = personas && !rolPropio ? [...antes.matchAll(/\bpara\s+\w+(?:ar|er|ir)\b/g)]
                    .filter(actividad => actividad.index > antes.lastIndexOf(',')
                        || (enumeracionPersonas && actividad.index < enumeracionPersonas.index)).at(-1) : null;
                // Exijo una actividad infinitiva: «para desarrolladores» designa la vacante.
                return (!negacion || negacion.index + negacion[0].length <= ultimaVacante)
                    && Math.max(ultimoAjeno, conduccionTerceros?.index ?? -1, complementoTerceros?.index ?? -1) <= ultimaVacante;
            }));
    const conflicto = junior && /^(?:senior|sr)$/i.test(String(oferta.nivel_requerido || '').trim()) ? [{
        requisito: 'Conflicto de seniority',
        tipo: 'desconocido',
        evidencia_oferta: `Texto: ${junior.texto.slice(0, 240)}; nivel_requerido: ${oferta.nivel_requerido}`,
        evidencia_perfil: '',
        explicacion: 'El texto indica Junior/Trainee y el metadato indica Senior/SR; conservo el conflicto por confirmar, sin elegir silenciosamente el nivel más restrictivo.',
    }] : [];
    const avisoCompleto = { ...oferta, descripcion: [oferta.descripcion, extraerRequisitosAdicionales(oferta)].filter(Boolean).join('\n') };
    const interpretacionModalidad = resolverModalidadOferta(avisoCompleto);
    if (interpretacionModalidad.conflicto) {
        conflicto.push({
            requisito: 'Conflicto de modalidad',
            tipo: 'desconocido',
            evidencia_oferta: `Metadatos: ${interpretacionModalidad.metadatos || 'desconocido'}; título: ${interpretacionModalidad.titulo || 'desconocido'}; descripción: ${interpretacionModalidad.descripcion || 'desconocido'}; negación de remoto: ${interpretacionModalidad.negacion_remoto ? 'sí' : 'no'}`,
            evidencia_perfil: '',
            explicacion: 'Conservo las fuentes contradictorias por confirmar; la asistencia obligatoria periódica impide remoto pleno y las demás contradicciones permanecen desconocidas.',
        });
    }
    const asistencias = [oferta.descripcion, ...Object.values(extraerGruposRequisitosAdicionales(oferta)).map(lineas => lineas.join('\n'))]
        .flatMap(extraerAsistenciasEnSede);
    const sedeContradictoria = detectarSedeContradictoria(oferta.ubicacion, asistencias);
    if (sedeContradictoria) {
        conflicto.push({ requisito: 'Conflicto de ubicación', tipo: 'desconocido',
            evidencia_oferta: `Ubicación de la fuente: ${oferta.ubicacion}; texto: ${sedeContradictoria}`,
            evidencia_perfil: '', explicacion: 'La ubicación de la fuente y la sede indicada en el aviso no coinciden.' });
    }
    const reglasActivadas = [];
    const exclusionesDetectadas = [];
    let excluida = false;
    let porcentaje = null;
    let razon = '';

    // Regla 1: Java excluyente (sin confundir con JavaScript).
    const java = detectarJavaExcluyente(oferta);
    if (java.detectado) {
        reglasActivadas.push('java');
        exclusionesDetectadas.push({ regla: 'java', detalle: java });
        excluida = true;
        porcentaje = PORCENTAJE_EXCLUSION.java;
        razon = `La oferta requiere Java${java.patron && java.patron !== 'java' ? ` (ecosistema: ${java.patron})` : ''} como tecnología principal o excluyente. Evidencia: «${java.evidencia}».`;
    }

    // Regla 2: Seniority excluyente (Senior, SR, roles de liderazgo).
    // Solo verifico si no se activó Java (no se acumulan exclusiones,
    // pero registramos todas las reglas que se activaron).
    const seniority = detectarSeniorityExcluyente(oferta);
    if (seniority.detectado) {
        reglasActivadas.push('seniority');
        exclusionesDetectadas.push({ regla: 'seniority', detalle: seniority });
        if (!excluida) {
            excluida = true;
            porcentaje = PORCENTAJE_EXCLUSION.seniority;
            // Mencionar el tipo de seniority detectado en la razón.
            const detalleSeniority = {
                senior: 'Senior',
                sr: 'SR',
                tech_lead: 'Tech Lead',
                team_lead: 'Team Lead',
                engineering_lead: 'Engineering Lead',
                lead_developer: 'Lead Developer',
                lead_engineer: 'Lead Engineer',
                lider: 'Líder',
            }[seniority.patron] || seniority.patron;
            razon = `La oferta requiere nivel ${detalleSeniority}, incompatible con perfil junior/trainee. Evidencia: «${seniority.evidencia}».`;
        }
    }

    // Regla 3: Inglés excluyente (avanzado, fluido, bilingüe).
    const ingles = detectarInglesExcluyente(oferta, preferencias);
    if (ingles.detectado) {
        reglasActivadas.push('idioma');
        exclusionesDetectadas.push({ regla: 'idioma', detalle: ingles });
        if (!excluida) {
            excluida = true;
            porcentaje = PORCENTAJE_EXCLUSION.idioma;
            razon = `La oferta requiere inglés avanzado, fluido o bilingüe como condición excluyente. Evidencia: «${ingles.evidencia}».`;
        }
    }

    // Regla 4: Ubicación/modalidad incompatible (presencial fuera de zona o remoto restringido a otro país).
    const ubicacion = detectarUbicacionIncompatible(oferta, preferencias);
    if (ubicacion.detectado) {
        reglasActivadas.push('ubicacion_modalidad');
        exclusionesDetectadas.push({ regla: 'ubicacion_modalidad', detalle: ubicacion });
        if (!excluida) {
            excluida = true;
            porcentaje = PORCENTAJE_EXCLUSION.ubicacion_modalidad;
            if (ubicacion.patron === 'remoto_restringido_pais') {
                razon = `La oferta es remota pero está restringida a residentes de otro país («${ubicacion.evidencia}»), incompatible con candidato en Argentina.`;
            } else {
                razon = `La oferta es presencial en ${(oferta.ubicacion || 'ubicación no especificada')}, fuera de las zonas preferidas.`;
            }
        }
    }

    // Si no se activó ninguna regla, la oferta no es excluida.
    if (!excluida) {
        return {
            excluida: false,
            match: true,  // No hay exclusiones, pasa a evaluación por IA.
            porcentaje: null,
            razon: '',
            reglas: [],
            explicacion: {
                cumplidos: [],
                no_cumplidos: [],
                por_confirmar: conflicto,
                exclusiones: [],
            },
        };
    }

    // Si se activó alguna regla, devuelvo el rechazo con la primera razón,
    // la lista completa de reglas activadas y el desglose estructurado.
    return {
        excluida: true,
        match: false,
        porcentaje,
        razon,
        reglas: reglasActivadas,
        explicacion: { ...construirDesgloseExclusion(exclusionesDetectadas, oferta), por_confirmar: conflicto },
    };
}

module.exports = {
    evaluarReglasExclusion,
    detectarJavaExcluyente, detectarSeniorityExcluyente, detectarInglesExcluyente,
    extraerClausulas,
    empiezaConVinetaJava,
    esEncabezadoDeListaRequisitos,
    ramasListaTecnologicaInglesa,
    extraerRamasObligatorias,
    separarMarcoCapacidadInglesa,
    identidadCapacidadInglesaSimple,
    extraerCapacidadesNegadasIngles,
    esTecnologiaAjenaAJava,
    construirItemExclusion,
    esMarcaVetoLocalRecalculable,
    construirDesgloseExclusion,
    // Exporto funciones de detección y constantes para testing unitario.
    _internas: {
        detectarJavaExcluyente,
        detectarSeniorityExcluyente,
        detectarInglesExcluyente,
        detectarUbicacionIncompatible,
        normalizarTexto,
        extraerTextoOferta,
        construirItemExclusion,
        construirDesgloseExclusion,
        PORCENTAJE_EXCLUSION,
        PATRON_JAVA_EXCLUYENTE,
        PATRON_SENIORITY_EXCLUYENTE,
        PATRON_INGLES_EXCLUYENTE,
    },
};