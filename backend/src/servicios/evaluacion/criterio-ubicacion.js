// Criterio unificado de normalización y compatibilidad geográfica de ofertas.
// Resuelve equivalencias y localidades de zonas preferidas sin recurrir a geocodificación externa.

const { marcarTextoCitado } = require('./citas-html');

/**
 * Zonas amplias metropolitanas y sus sinónimos formales.
 * No se incluyen puntos cardinales aislados ('oeste', 'norte', 'sur') para evitar
 * asimilar erróneamente zonas de otras provincias (ej: "Zona Oeste de Córdoba").
 */
const ZONAS_AMPLIAS = {
    caba: {
        sinonimos: [
            'caba',
            'capital federal',
            'ciudad autonoma de buenos aires',
            'ciudad de buenos aires',
            'buenos aires caba',
            'caba buenos aires',
            'capital federal buenos aires',
            'buenos aires capital federal',
        ],
        localidades: [
            'palermo',
            'recoleta',
            'belgrano',
            'microcentro',
            'puerto madero',
            'caballito',
            'almagro',
            'villa urquiza',
            'villa crespo',
            'nunez',
            'nuñez',
            'saavedra',
            'colegiales',
            'barracas',
            'parque patricios',
            'san telmo',
            'retiro',
            'balvanera',
            'monserrat',
            'constitucion',
            'flores',
            'floresta',
            'villa devoto',
            'villa del parque',
            'chacarita',
        ],
    },
    'gba oeste': {
        sinonimos: ['gba oeste', 'zona oeste', 'gran buenos aires oeste'],
        localidades: [
            'moron',
            'morón',
            'hurlingham',
            'castelar',
            'haedo',
            'ituzaingo',
            'ituzaingó',
            'merlo',
            'moreno',
            'san justo',
            'la matanza',
            'ramos mejia',
            'ramos mejía',
            'tres de febrero',
            'caseros',
            'ciudadela',
            'el palomar',
            'palomar',
            'villa sarmiento',
            'san antonio de padua',
            'padua',
            'paso del rey',
            'villa luzuriaga',
            'lomas del mirador',
        ],
    },
    'gba norte': {
        sinonimos: ['gba norte', 'zona norte', 'gran buenos aires norte'],
        localidades: [
            'vicente lopez',
            'vicente lópez',
            'olivos',
            'florida',
            'san isidro',
            'martinez',
            'martínez',
            'acassuso',
            'beccar',
            'tigre',
            'benavidez',
            'general pacheco',
            'don torcuato',
            'el talar',
            'san fernando',
            'victoria',
            'pilar',
            'escobar',
            'nordelta',
        ],
    },
    'gba sur': {
        sinonimos: ['gba sur', 'zona sur', 'gran buenos aires sur'],
        localidades: [
            'avellaneda',
            'lanus',
            'lanús',
            'quilmes',
            'bernal',
            'lomas de zamora',
            'banfield',
            'temperley',
            'adrogue',
            'adrogué',
            'berazategui',
            'florencio varela',
        ],
    },
};

/**
 * Marcadores geográficos de otras provincias y localidades del interior ajenas al AMBA (CABA/GBA).
 * Si la ubicación incluye alguno de estos términos (ej: "Córdoba", "Rosario", "Tierra del Fuego"),
 * no se asimila a las zonas del AMBA.
 */
const MARCADORES_EXTRAPROVINCIALES = [
    'cordoba',
    'santa fe',
    'rosario',
    'mendoza',
    'tucuman',
    'tierra del fuego',
    'neuquen',
    'salta',
    'entre rios',
    'misiones',
    'corrientes',
    'chaco',
    'san juan',
    'san luis',
    'rio negro',
    'chubut',
    'la pampa',
    'formosa',
    'jujuy',
    'catamarca',
    'la rioja',
    'santiago del estero',
    'mar del plata',
    'bahia blanca',
    'tandil',
];

/**
 * Marcadores geográficos de países y jurisdicciones extranjeras explícitas.
 * Evita que homonimias (ej: "Palermo, Italia" con CABA o "Florida, USA" con GBA Norte)
 * pasen indebidamente como compatibles con el AMBA o la Argentina.
 */
const MARCADORES_EXTRANJEROS = [
    'italia',
    'italy',
    'usa',
    'eeuu',
    'u s a',
    'united states',
    'estados unidos',
    'espana',
    'spain',
    'mexico',
    'colombia',
    'chile',
    'peru',
    'uruguay',
    'brasil',
    'brazil',
    'canada',
    'uk',
    'united kingdom',
    'reino unido',
    'england',
    'inglaterra',
    'alemania',
    'germany',
    'deutschland',
    'francia',
    'france',
    'portugal',
    'australia',
    'paraguay',
    'bolivia',
    'ecuador',
    'venezuela',
    'netherlands',
    'paises bajos',
    'holanda',
    'irlanda',
    'ireland',
    'polonia',
    'poland',
    'suiza',
    'switzerland',
    'austria',
    'belgica',
    'belgium',
    'europa',
    'europe',
];

/**
 * Marcadores textuales que representan ubicación no especificada, a convenir o desconocida.
 * Permite preservar la incertidumbre (null) sin forzar compatibilidad ni incompatibilidad.
 */
const MARCADORES_UBICACION_DESCONOCIDA = [
    'a convenir',
    'sin especificar',
    'no especificada',
    'no especificado',
    'indistinto',
    'desconocida',
    'desconocido',
    'unknown',
    'n a',
    'presencial',
];

// Variantes directas para localidades individuales específicas
const SINONIMOS_LOCALIDADES = {
    tigre: ['benavidez', 'general pacheco', 'don torcuato', 'el talar'],
    'el palomar': ['palomar'],
    palomar: ['el palomar'],
    'san antonio de padua': ['padua'],
    padua: ['san antonio de padua'],
};

/**
 * Divide una cadena de ubicación que declara múltiples sedes o alternativas
 * (ej: "Palermo, CABA o Rosario, Santa Fe", "CABA / Córdoba").
 *
 * @param {string} ubicacionRaw
 * @returns {string[]}
 */
function dividirUbicacionesAlternativas(ubicacionRaw) {
    if (!ubicacionRaw || typeof ubicacionRaw !== 'string') return [];
    return ubicacionRaw
        .split(/\s+(?:o|or)\s+|[/|;\n]+/i)
        .map(p => p.trim())
        .filter(Boolean);
}

/**
 * Tabla plana de equivalencias y localidades para compatibilidad con consumidores externos.
 */
const ALIASES_ZONAS = {
    caba: [...ZONAS_AMPLIAS.caba.sinonimos, ...ZONAS_AMPLIAS.caba.localidades],
    'gba oeste': [...ZONAS_AMPLIAS['gba oeste'].sinonimos, ...ZONAS_AMPLIAS['gba oeste'].localidades],
    'gba norte': [...ZONAS_AMPLIAS['gba norte'].sinonimos, ...ZONAS_AMPLIAS['gba norte'].localidades],
    'gba sur': [...ZONAS_AMPLIAS['gba sur'].sinonimos, ...ZONAS_AMPLIAS['gba sur'].localidades],
};

/**
 * Normaliza una cadena para comparación geográfica:
 * minúsculas, sin acentos (NFD), sin signos de puntuación innecesarios.
 *
 * @param {string} texto
 * @returns {string}
 */
function normalizarTextoGeografico(texto = '') {
    if (!texto || typeof texto !== 'string') return '';
    return texto
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[.,;/\\-]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Verifica si un texto normalizado contiene un término específico respetando límites de palabra.
 *
 * @param {string} textoNorm
 * @param {string} terminoNorm
 * @returns {boolean}
 */
function contieneTerminoConLimites(textoNorm, terminoNorm) {
    if (!textoNorm || !terminoNorm) return false;
    const escaped = terminoNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(textoNorm);
}

/**
 * Determina si una mención de un marcador geográfico corresponde exclusivamente al nombre de una calle
 * dentro de una dirección declarada en CABA o AMBA (ej: "Avenida Santa Fe 1600, Recoleta, CABA",
 * "Calle Chile 1200, San Telmo, CABA").
 *
 * @param {string} textoNorm - Ubicación normalizada.
 * @param {string} marcadorNorm - Marcador geográfico a comprobar (ej: "santa fe", "chile").
 * @returns {boolean}
 */
function esSoloNombreDeCalleLocal(textoNorm, marcadorNorm) {
    if (!textoNorm || !marcadorNorm) return false;

    // Verificar si la sede declara pertenecer a CABA o AMBA
    const tieneJurisdiccionLocal = /\b(?:caba|capital federal|ciudad autonoma de buenos aires|ciudad de buenos aires|buenos aires|gran buenos aires|gba)\b/i.test(textoNorm) ||
        Object.values(ZONAS_AMPLIAS).some(def =>
            def.localidades.some(loc => contieneTerminoConLimites(textoNorm, normalizarTextoGeografico(loc)))
        );

    if (!tieneJurisdiccionLocal) return false;

    const regexCalle = new RegExp(
        `(?:\\b(?:av|ave|avenida|calle|pasaje|diagonal|bv|boulevard|ruta)\\s+${marcadorNorm}\\b|\\b${marcadorNorm}\\s+\\d{1,5}\\b)`,
        'gi'
    );

    if (!regexCalle.test(textoNorm)) return false;

    // Quitamos las ocurrencias de calles y verificamos si aún queda el marcador como jurisdicción aislada
    const sinCalles = textoNorm.replace(regexCalle, ' ');
    return !contieneTerminoConLimites(sinCalles, marcadorNorm);
}

/**
 * Determina si una zona dada (ej: "CABA" o "GBA Oeste") coincide con una localidad/ubicación.
 *
 * Reglas:
 * - Si la ubicación contiene una jurisdicción extranjera explícita y la preferencia no es dicho país,
 *   no se asimila a CABA ni GBA (evita homonimias como "Palermo, Italia" o "Florida, USA"),
 *   salvo que se trate exclusivamente del nombre de una calle en una dirección local (ej: "Calle Chile 1200, CABA").
 * - Si la preferencia es una ZONA AMPLIA (ej: "GBA Oeste", "CABA", "Capital Federal"),
 *   coincide tanto con el nombre de la zona como con cualquiera de sus localidades o barrios componentes,
 *   siempre que la ubicación no pertenezca expresamente a otra provincia o jurisdicción exterior.
 * - Si la preferencia es una LOCALIDAD ESPECÍFICA (ej: "Morón", "Caseros", "Palermo"),
 *   solo coincide con dicha localidad o sus variantes directas exactas con límites de palabra,
 *   evitando expandir indebidamente a otras localidades del mismo cordón geográfico.
 *
 * @param {string} ubicacionTextoNorm - Ubicación ya normalizada.
 * @param {string} zonaTextoNorm - Zona preferida ya normalizada.
 * @returns {boolean}
 */
function coincideZonaConUbicacion(ubicacionTextoNorm, zonaTextoNorm) {
    if (!ubicacionTextoNorm || !zonaTextoNorm) return false;

    // Si la cadena normalizada aún conserva una disyunción ("o", "or"), se evalúa cada rama.
    if (/\b(?:o|or)\b/i.test(ubicacionTextoNorm)) {
        const partes = ubicacionTextoNorm.split(/\b(?:o|or)\b/i).map(p => p.trim()).filter(Boolean);
        if (partes.length > 1) {
            return partes.some(p => coincideZonaConUbicacion(p, zonaTextoNorm));
        }
    }

    // 1. Verificación de jurisdicción extranjera explícita:
    // Si la ubicación contiene un país o región del exterior y NO menciona "argentina",
    // comprobamos si dicho marcador es en realidad el nombre de una calle dentro de una dirección
    // explícitamente ubicada en CABA / Buenos Aires (ej: "Calle Chile 1200, San Telmo, CABA").
    // Si no es un nombre de calle en CABA/AMBA, es una jurisdicción extranjera incompatible.
    const esExtranjera = MARCADORES_EXTRANJEROS.some(p => {
        if (!contieneTerminoConLimites(ubicacionTextoNorm, p)) return false;
        if (contieneTerminoConLimites(ubicacionTextoNorm, 'argentina')) return false;
        if (esSoloNombreDeCalleLocal(ubicacionTextoNorm, p)) return false;
        return true;
    });

    if (esExtranjera) {
        const coincideConPais = MARCADORES_EXTRANJEROS.some(
            p => contieneTerminoConLimites(ubicacionTextoNorm, p) && contieneTerminoConLimites(zonaTextoNorm, p)
        );
        if (!coincideConPais) {
            return false;
        }
    }

    // 2. Determino si la zona preferida es una ZONA AMPLIA del AMBA (ej: "CABA", "Capital Federal", "GBA Oeste", "Zona Oeste").
    let zonaAmpliaDefinida = null;
    for (const def of Object.values(ZONAS_AMPLIAS)) {
        const coincideSinonimo = def.sinonimos.some(sin => {
            const sinNorm = normalizarTextoGeografico(sin);
            return contieneTerminoConLimites(zonaTextoNorm, sinNorm) || contieneTerminoConLimites(sinNorm, zonaTextoNorm);
        });
        if (coincideSinonimo) {
            zonaAmpliaDefinida = def;
            break;
        }
    }

    // 3. Si la preferencia corresponde al AMBA (zona amplia o localidad específica del AMBA),
    // comprobamos si la ubicación contiene un marcador extraprovincial explícito (ej: "Zona Oeste de Córdoba").
    // Si el marcador corresponde a una calle local (ej: "Avenida Santa Fe 1600, CABA"), no se trata de otra provincia.
    const esZonaAmba = Boolean(zonaAmpliaDefinida) ||
        Object.values(ZONAS_AMPLIAS).some(def =>
            def.localidades.some(loc => {
                const locNorm = normalizarTextoGeografico(loc);
                return contieneTerminoConLimites(zonaTextoNorm, locNorm);
            })
        );

    if (esZonaAmba) {
        const esExtraprovincial = MARCADORES_EXTRAPROVINCIALES.some(m => {
            if (!contieneTerminoConLimites(ubicacionTextoNorm, m)) return false;
            if (esSoloNombreDeCalleLocal(ubicacionTextoNorm, m)) return false;
            return true;
        });
        if (esExtraprovincial) {
            return false;
        }
    }

    if (zonaAmpliaDefinida) {
        const terminosPermitidos = [...zonaAmpliaDefinida.sinonimos, ...zonaAmpliaDefinida.localidades];
        for (const termino of terminosPermitidos) {
            const termNorm = normalizarTextoGeografico(termino);
            if (contieneTerminoConLimites(ubicacionTextoNorm, termNorm)) {
                return true;
            }
        }
        return false;
    }

    // 4. Coincidencia directa con límites de palabra para preferencias generales (ej: "Córdoba" en "Córdoba, Argentina").
    if (contieneTerminoConLimites(ubicacionTextoNorm, zonaTextoNorm)) {
        return true;
    }

    // 5. Si la preferencia es una LOCALIDAD ESPECÍFICA (ej: "Morón", "Caseros", "Palermo"),
    // NO se expande a todo el clúster. Solo se cotejan sus variantes directas conocidas con límites de palabra.
    const sinonimosLoc = SINONIMOS_LOCALIDADES[zonaTextoNorm] || [];
    for (const sin of sinonimosLoc) {
        const sinNorm = normalizarTextoGeografico(sin);
        if (contieneTerminoConLimites(ubicacionTextoNorm, sinNorm)) {
            return true;
        }
    }

    return false;
}

/**
 * Verifica si la ubicación de una oferta es compatible con la lista de zonas preferidas.
 *
 * Devuelve:
 * - true si coincide con alguna zona preferida (o no hay zonas configuradas).
 * - false si la ubicación está especificada y no coincide con ninguna zona preferida.
 * - null si la ubicación está ausente o no especificada (incertidumbre conservada).
 *
 * Soporta sedes alternativas (ej: "Palermo, CABA o Rosario, Santa Fe", "CABA / Córdoba"):
 * si al menos una de las alternativas coincide con las zonas preferidas, devuelve true.
 *
 * @param {string|null} ubicacionOferta - Ubicación declarada en la oferta.
 * @param {string[]} zonasPreferidas - Zonas preferidas del candidato.
 * @returns {boolean|null}
 */
function estaEnZonasPreferidas(ubicacionOferta, zonasPreferidas = [], { exigirUbicacionConocida = false } = {}) {
    if (!Array.isArray(zonasPreferidas) || zonasPreferidas.length === 0) {
        return true;
    }

    if (!ubicacionOferta || typeof ubicacionOferta !== 'string' || ubicacionOferta.trim() === '') {
        return null; // Ubicación desconocida: no afirma compatibilidad ni incompatibilidad.
    }

    const sedes = dividirUbicacionesAlternativas(ubicacionOferta);
    if (sedes.length === 0) {
        return null;
    }

    let algunNull = false;
    let algunTrue = false;

    for (const sede of sedes) {
        const sedeNorm = normalizarTextoGeografico(sede);
        if (!sedeNorm || MARCADORES_UBICACION_DESCONOCIDA.includes(sedeNorm)) {
            algunNull = true;
            continue;
        }

        let sedeCoincide = false;
        for (const zona of zonasPreferidas) {
            const zonaNorm = normalizarTextoGeografico(zona);
            if (coincideZonaConUbicacion(sedeNorm, zonaNorm)) {
                sedeCoincide = true;
                break;
            }
        }

        if (sedeCoincide) {
            algunTrue = true;
            break;
        }
        if (exigirUbicacionConocida && ![...MARCADORES_EXTRANJEROS, ...MARCADORES_EXTRAPROVINCIALES,
            ...Object.values(ALIASES_ZONAS).flat()].some(lugar => contieneTerminoConLimites(sedeNorm, normalizarTextoGeografico(lugar)))) {
            algunNull = true;
        }
    }

    // Si al menos una sede alternativa es compatible (ej: "Palermo, CABA o Rosario, Santa Fe"),
    // la oferta ofrece una ubicación compatible.
    if (algunTrue) {
        return true;
    }

    // Si no hubo ninguna sede confirmada como compatible pero hay incertidumbre en alguna sede,
    // se conserva la incertidumbre (null).
    if (algunNull) {
        return null;
    }

    // Si todas las sedes evaluadas son confirmadamente incompatibles, devuelve false.
    return false;
}

const SUJETO_ASISTENCIA_ES = '(?:(?:el|este) (?:trabajo|puesto|rol|cargo)|(?:la|esta) vacante)';
const ASISTENCIA_ES = new RegExp(`^(?:(?:trabajo|modalidad)\\s+|${SUJETO_ASISTENCIA_ES}\\s+es\\s+)?(presencial|h[ií]brid[oa])\\s+en\\s+([^.!?]+)[.!]?$`, 'i');
const DESEMPENO_ES = new RegExp(`^${SUJETO_ASISTENCIA_ES}\\s+se\\s+(?:desempeña|realiza)\\s+(?:de (?:forma|manera)\\s+)?(presencial(?:mente)?|h[ií]brid[oa])\\s+en\\s+([^.!?]+)[.!]?$`, 'i');
const ASISTENCIA_EN = /^(?:(?:the|this) (?:job|role|position)\s+is\s+)?(on[- ]?site|hybrid)\s+in\s+([^.!?]+)[.!]?$/i;
const AMBITO_SEDE_AJENA = /\b(?:otr[oa]s? (?:equipos?|puestos?|roles?|vacantes?|ofertas?|empresas?)|(?:other|another) (?:teams?|jobs?|roles?|positions?|companies|company)|clientes?|clients?|proveedores?|vendors?|ejemplos?|examples?)\b/i;
const ENCABEZADO_SEDE_PROPIA = /^(?:para )?(?:(?:el|este) (?:puesto|rol|cargo)|(?:la|esta) vacante|this (?:job|role|position))$/i;
const ROTULO_SEDE_NEUTRO = /^(?:modalidad|requisitos|requirements)$/i;

function extraerAsistenciasEnSede(texto) {
    if (typeof texto !== 'string') return [];
    let seccionPropia = true;
    return marcarTextoCitado(texto).replace(/<\/?(?:p|div|li|br|h[1-6])\b[^>]*>/gi, '\n')
        .split(/[\r\n;•]+|(?<=[.!?])\s+/).flatMap(tramo => {
            const literal = tramo.trim();
            const encabezado = literal.match(/^([^:]+):\s*/);
            if (encabezado) {
                const nombre = encabezado[1].trim();
                // Un rótulo neutro hereda el ámbito: «Modalidad:» no vuelve propia una sección ajena o desconocida.
                if (!ROTULO_SEDE_NEUTRO.test(nombre)) seccionPropia = ENCABEZADO_SEDE_PROPIA.test(nombre);
            }
            if (!seccionPropia || AMBITO_SEDE_AJENA.test(literal) || literal.includes('[cita]')) return [];
            const predicado = encabezado ? literal.slice(encabezado[0].length) : literal;
            const [, etiqueta, sede] = predicado.match(ASISTENCIA_ES) ?? predicado.match(DESEMPENO_ES) ?? predicado.match(ASISTENCIA_EN) ?? [];
            if (!sede || /\b(?:si|if|salvo|except|para|for)\b/i.test(sede)) return [];
            // La cláusula en línea se puede citar con su rótulo o desde el predicado.
            return (encabezado ? [literal, predicado] : [predicado])
                .map(cita => ({ cita, sede: sede.trim(), modalidad: /^h/i.test(etiqueta) ? 'hibrido' : 'presencial' }));
        });
}

function corroboraSedeTextual(asistencia, ubicacion) {
    const citadas = dividirUbicacionesAlternativas(asistencia).map(normalizarTextoGeografico);
    const registradas = dividirUbicacionesAlternativas(ubicacion).map(normalizarTextoGeografico);
    if (citadas.length && citadas.length === registradas.length && citadas.every((sede, i) => sede === registradas[i])) return true;
    if (citadas.length !== 1 || registradas.length !== 1) return false;

    // Una coincidencia de zona no identifica la sede. Sólo omito el país para un lugar local conocido.
    const localidad = citadas[0].replace(/ argentina$/, '');
    return localidad === registradas[0].replace(/ argentina$/, '')
        && (MARCADORES_EXTRAPROVINCIALES.includes(localidad)
            || Object.values(ZONAS_AMPLIAS).some(({ localidades }) => localidades.some(lugar => normalizarTextoGeografico(lugar) === localidad)));
}

// Una sede textual explícita puede contradecir al metadato; una mención a terceros no basta.
function detectarSedeContradictoria(ubicacion, asistencias) {
    if (typeof ubicacion !== 'string' || !ubicacion.trim()) return null;
    const conocido = { exigirUbicacionConocida: true };
    return asistencias.find(({ sede }) => estaEnZonasPreferidas(sede, [ubicacion], conocido) === false
        && estaEnZonasPreferidas(ubicacion, [sede], conocido) === false)?.cita ?? null;
}

function residenciaPropiaEnArgentina(prosa) {
    const texto = marcarTextoCitado(prosa || '').split(/\b(?:ejemplos?|citas?|examples?|quotes?)\b[^\r\n:]*:/i, 1)[0];
    const oraciones = texto.split(/(?<=[.!?])\s+/).map(oracion => oracion.trim());
    const declaracion = /^(?:(?:yo|actualmente|ahora) +){0,2}(?:resido|vivo)(?: +(?:actualmente|ahora))? +en +(?:([^,]+), *)?([\p{L}]+(?: [\p{L}]+)*)[.!]?$/iu;
    const pais = oracion => {
        const [, ciudad, nombre] = oracion.match(declaracion) ?? [];
        return nombre && (!ciudad || /^\p{Lu}[\p{L}\p{M}-]+(?:(?: +(?:de|del|la|las|los))* +\p{Lu}[\p{L}\p{M}-]+)*$/u.test(ciudad))
            ? normalizarTextoGeografico(nombre) : '';
    };
    const residencia = oraciones.find((oracion, indice) => pais(oracion) === 'argentina'
        && !/^(?:o(?: bien)?|u|alternativamente,?)\s+\S/i.test(oraciones[indice + 1] || ''));
    if (!residencia) return null;
    const hayDeclaracionIncompatible = oraciones.some(oracion => !/^(?:si|en caso|hip[oó]tesis)\b|:/i.test(oracion)
        && oracion.split(/\s*[;\r\n]+\s*/).some(tramo => {
            const declaracionActual = tramo.replace(/^mi residencia actual es +(?:en +)?/i, 'Resido en ');
            return MARCADORES_EXTRANJEROS.includes(pais(declaracionActual));
        }));
    return hayDeclaracionIncompatible ? null : residencia;
}

// Patrones donde Argentina o Latam forman parte explícita de la misma cláusula de elegibilidad
const PATRONES_APERTURA_ELEGIBILIDAD = [
    /\b(?:us|usa|united\s+states|canada|spain|espana)\s+(?:or|y|\/)\s+(?:argentina|latam|latin\s+america|sudamerica|south\s+america)\s+residents?\b/i,
    /\b(?:argentina|latam|latin\s+america|sudamerica|south\s+america)\s+(?:or|y|\/)\s+(?:us|usa|united\s+states|canada|spain|espana)\s+residents?\b/i,
    /\b(?:us|usa|united\s+states|canada|spain|espana)\s+(?:or|y|\/)\s+(?:argentina|latam|latin\s+america|sudamerica|south\s+america)\s*[-–—]?\s*based\b/i,
    /\b(?:argentina|latam|latin\s+america|sudamerica|south\s+america)\s+(?:or|y|\/)\s+(?:us|usa|united\s+states|canada|spain|espana)\s*[-–—]?\s*based\b/i,
    /\bmust\s+reside\s+in\s+(?:the\s+)?(?:us|usa|united\s+states|canada|spain|espana)\s+(?:or|y|\/)\s+(?:the\s+)?(?:argentina|latam|latin\s+america|sudamerica|south\s+america)\b/i,
    /\bremote\s*[-–—:]\s*(?:us|usa|united\s+states|canada|spain|espana)\s+(?:or|y|\/)\s+(?:argentina|latam|latin\s+america|sudamerica|south\s+america)\s*(?:only\b|residents?\s+only)?/i,
    /\b(?:residents?\s+(?:of|in)|residentes\s+en)\s+(?:the\s+)?(?:us|usa|united\s+states|canada|spain|espana)\s+(?:or|y|\/)\s+(?:the\s+)?(?:argentina|latam|latin\s+america|sudamerica|south\s+america)\b/i,
];

// La región alternativa debe ser el destino de la misma condición, no el sujeto de otro predicado.
const REGION_CANDIDATO = /^(?:argentina|latam|latin\s+america|sudamerica|south\s+america)$/i;
const MARCA_EXCLUSION_TERRITORIAL = String.raw`(?:but\s+not|pero\s+no|except(?:\s+for)?|excepto|salvo|excluding|excluyendo)\b`;
const INICIO_EXCLUSION_TERRITORIAL = String.raw`\s*(?:[,–—]\s*)?${MARCA_EXCLUSION_TERRITORIAL}`;
const ENLACE_MENCION_AJENA = String.raw`(?:and|y|while|mientras|but|pero)\s+`;
const SEPARADOR_MENCION_AJENA = String.raw`(?:\s*,\s*(?:${ENLACE_MENCION_AJENA})?|\s+${ENLACE_MENCION_AJENA})`;
const LIMITE_DESTINO = String.raw`(?=\s*(?:$|[,.;!\r\n]|\b(?:and|y|but|pero|or|o)\b))`;
const CIERRE_LISTA_DESTINOS = String.raw`(?:\s+(?:only|solamente|unicamente)\b)?`;
const PALABRA_DESTINO = String.raw`(?!(?:or|o|and|y|but|pero|is|are|must|may|can|not|no|only|solamente|unicamente|except|excepto|excluding|excluyendo|salvo)\b)[\p{L}]+`;
const NOMBRE_DESTINO = String.raw`${PALABRA_DESTINO}(?:[ \t-]+${PALABRA_DESTINO}){0,2}`;
const SEPARADOR_DESTINOS = /\s*,\s*(?:(?:or|o|and|y)\s+)?|\s+(?:or|o|and|y)\s+/i;
const patronListaDestinos = destino => String.raw`${destino}(?:(?:${SEPARADOR_DESTINOS.source})${destino})*`;
const LISTA_DESTINOS = patronListaDestinos(NOMBRE_DESTINO);
const PUNTUACION_DISYUNCION = /[,–—]/;
const DISYUNCION_TERRITORIAL = String.raw`(?:${PUNTUACION_DISYUNCION.source}\s*)?(?:or|o)\b`;
const MODALIDAD_DESDE = String.raw`(?:remote\s+from|remoto\s+desde)`;
const LOCATIVO_TERRITORIAL = String.raw`(?:in|en)`;
const INICIO_LOCATIVO_TERRITORIAL = new RegExp(String.raw`^${LOCATIVO_TERRITORIAL}\s+`, 'i');
const ENTRADA_RAMA_TERRITORIAL = String.raw`(?:(?:${MODALIDAD_DESDE}|${LOCATIVO_TERRITORIAL}|the)\s+)?`;
const PREFIJO_RESIDENCIA = String.raw`(?:residents?\s+(?:of|in)|residentes?\s+(?:de|en))\s+(?:the\s+)?`;
const INICIO_SUJETO_RESIDENTE = new RegExp(String.raw`^${PREFIJO_RESIDENCIA}`, 'i');
const LISTA_EXCLUIDA = patronListaDestinos(String.raw`(?:${PREFIJO_RESIDENCIA})?${NOMBRE_DESTINO}`);
const FIN_INELEGIBILIDAD = String.raw`\s+(?:(?:is|are)\s+(?:not\s+eligible|ineligible)|no\s+(?:es|son)\s+elegibles?)\b${LIMITE_DESTINO}`;
const EXCLUSION_TERRITORIAL = new RegExp(String.raw`\b(?:${MARCA_EXCLUSION_TERRITORIAL}\s+${LISTA_EXCLUIDA}|${PREFIJO_RESIDENCIA}${LISTA_EXCLUIDA}${FIN_INELEGIBILIDAD})`, 'giu');
// Una coma puede cerrar la lista, salvo si introduce una exclusión de esa misma condición.
const INICIO_INELEGIBILIDAD = String.raw`${SEPARADOR_MENCION_AJENA}${LISTA_EXCLUIDA}${FIN_INELEGIBILIDAD}`;
// Sólo en la vista geográfica, los incisos no separan una exclusión explícita de su condición.
const INCISO_NO_TERRITORIAL = String.raw`\s*,\s*(?:(?:(?:and\s+)?must\s+be\s+available|con\s+disponibilidad\s+horaria)\b[^,.;!\r\n]*?|con\s+clientes\s+en\s+${NOMBRE_DESTINO})`;
const INCISOS_ANTES_DE_EXCLUSION = new RegExp(String.raw`(?:${INCISO_NO_TERRITORIAL})+(?=${INICIO_EXCLUSION_TERRITORIAL}|${INICIO_INELEGIBILIDAD})`, 'giu');
const FIN_DESTINO = String.raw`(?!${INICIO_EXCLUSION_TERRITORIAL}|${INICIO_INELEGIBILIDAD})${LIMITE_DESTINO}`;
// Una coma sin disyunción inicial sólo abre una enumeración con una opción final explícita.
const ITEM_ENUMERACION = String.raw`\s*,\s*${NOMBRE_DESTINO}`;
const OPCION_FINAL_ENUMERACION = String.raw`(?:or|o)\s+${NOMBRE_DESTINO}`;
const ENUMERACION_DESTINOS = String.raw`${NOMBRE_DESTINO}(?:${ITEM_ENUMERACION})*(?:\s*,\s*|\s+)${OPCION_FINAL_ENUMERACION}`;
const FIN_ENUMERACION_CON_OXFORD = new RegExp(String.raw`\b${NOMBRE_DESTINO}(?:${ITEM_ENUMERACION})+\s*,\s*${OPCION_FINAL_ENUMERACION}\s*$`, 'iu');
const ALTERNATIVA_TERRITORIAL = new RegExp(String.raw`^\s*(?:${DISYUNCION_TERRITORIAL}\s+${ENTRADA_RAMA_TERRITORIAL}(?<destinos>${LISTA_DESTINOS})|,\s*(?<enumeracion>${ENUMERACION_DESTINOS}))${CIERRE_LISTA_DESTINOS}`
    + String.raw`(?:\s*\(\s*(?:(?:including|incluyendo)\s+(?<incluidos>${LISTA_DESTINOS})|(?:excluding|excluyendo)\s+(?<excluidosEntreParentesis>${LISTA_EXCLUIDA}))\s*\)${CIERRE_LISTA_DESTINOS})?`
    + String.raw`(?:${INICIO_EXCLUSION_TERRITORIAL}\s+(?<excluidos>${LISTA_EXCLUIDA}))?`
    + String.raw`(?:${SEPARADOR_MENCION_AJENA}(?<inelegibles>${LISTA_EXCLUIDA})${FIN_INELEGIBILIDAD})?${FIN_DESTINO}`, 'iu');
const ETIQUETA_REMOTA_EUROPEA = /^\s*(remote\s*(?:[-–—:]\s*(?:europe|eu)\s+only|\(\s*(?:europe|eu)\s+only\s*\)))/i;
const INCISO_JORNADA = /^\s*,\s*(?:full|part)[ -]time(?=\s*(?:$|,))/i;
const FIN_ETIQUETA_REMOTA = new RegExp(String.raw`^\s*(?:$|${DISYUNCION_TERRITORIAL}|,\s*(?:our\s+(?:clients|offices)|nuestros\s+clientes|nuestras\s+oficinas)\b)`, 'i');
const CORTE_ETIQUETA_REMOTA = new RegExp(String.raw`[.;!]+|\r?\n(?![ \t]*${DISYUNCION_TERRITORIAL})`, 'i');
const OTROS_PUESTOS = String.raw`otr(?:os?|as?)\s+(?:puestos?|roles?|posiciones?|vacantes?)`;
const REFERENCIA_OTRO_ROL = new RegExp(String.raw`\b(?:for\s+other\s+(?:roles?|positions?|jobs?|openings?)|para\s+${OTROS_PUESTOS})\b`, 'i');
const MARCA_EXCLUSIVA = String.raw`\b(?:only|solo|sólo|solamente|[uú]nicamente)\b`;
const FIN_ALCANCE_AJENO = new RegExp(String.raw`(?:${REFERENCIA_OTRO_ROL.source}\s+${MARCA_EXCLUSIVA}|${MARCA_EXCLUSIVA}\s+${REFERENCIA_OTRO_ROL.source})\s*$`, 'i');
const VERBO_FINITO = String.raw`\b(?:is|are|must|may|can|es|son|deben?|pueden?)\b`;
const REFERENCIA_PUESTO_ACTUAL = String.raw`(?:(?:for\s+)?this\s+(?:role|position|job|opening|vacancy)|(?:para\s+)?(?:esta\s+(?:vacante|oferta)|este\s+(?:puesto|rol)))\b(?!-)`;
const MARCA_POSPUESTA_PUESTO = String.raw`\s+(?=(?:for|para)\s)${REFERENCIA_PUESTO_ACTUAL}`;
const MARCA_PUESTO_EN_LIMITE = new RegExp(String.raw`^${MARCA_POSPUESTA_PUESTO}|${MARCA_POSPUESTA_PUESTO}${LIMITE_DESTINO}`, 'gi');
const PREDICADO_PUESTO_ACTUAL = new RegExp(String.raw`\b${REFERENCIA_PUESTO_ACTUAL}.*${VERBO_FINITO}|${VERBO_FINITO}.*${MARCA_POSPUESTA_PUESTO}\s*$`, 'i');
const PREDICADO_PREVIO = new RegExp(String.raw`${VERBO_FINITO}|${MARCA_EXCLUSIVA}\s*\)?\s*$`, 'i');
const INICIO_PREDICADO_AJENO = new RegExp(String.raw`(?<independiente>(?:\s*,\s*|\s+)(?:while|mientras|but|pero)\s+(?=${LISTA_DESTINOS}\s+${VERBO_FINITO})`
    + String.raw`|\s*${DISYUNCION_TERRITORIAL}\s+(?=${MODALIDAD_DESDE}\b))`
    + String.raw`|\s*${DISYUNCION_TERRITORIAL}\s+(?=${ENTRADA_RAMA_TERRITORIAL}(?<destino>${LISTA_DESTINOS})\s*$)`
    + String.raw`|${SEPARADOR_MENCION_AJENA}(?=${LISTA_DESTINOS}\s+${VERBO_FINITO})`, 'giu');
const CORTE_CLAUSULA_TERRITORIAL = new RegExp(String.raw`[.\n;!]+|[–—](?!\s*${MARCA_EXCLUSION_TERRITORIAL})|(?:${SEPARADOR_MENCION_AJENA}|\s+)(?=(?:our\s+clients|(?:nuestros|con)\s+clientes|our\s+offices|nuestras\s+oficinas)\b)`, 'i');
const FIN_ANTES_DE_OTRO_ROL = new RegExp(`${SEPARADOR_MENCION_AJENA}$`, 'i');
const ENCABEZADO_OTRO_ROL = new RegExp(String.raw`^\s*(?:${REFERENCIA_OTRO_ROL.source}|other\s+(?:roles?|positions?|jobs?|openings?)|${OTROS_PUESTOS})\s*(?:[:–—-].*)?$`, 'i');
const RETORNO_AL_PUESTO = new RegExp(String.raw`^\s*${REFERENCIA_PUESTO_ACTUAL}(\s*[:–—]\s*|[ \t]+-[ \t]+)?`, 'i');

function alternativaAdmiteArgentina(texto) {
    const alternativa = texto.replace(MARCA_PUESTO_EN_LIMITE, '').match(ALTERNATIVA_TERRITORIAL)?.groups;
    if (!alternativa) return false;
    const incluyeCandidato = lista => lista?.split(SEPARADOR_DESTINOS).some(destino =>
        REGION_CANDIDATO.test(destino.trim().replace(INICIO_SUJETO_RESIDENTE, '')));
    return ![alternativa.excluidos, alternativa.inelegibles, alternativa.excluidosEntreParentesis].some(incluyeCandidato)
        && (incluyeCandidato(alternativa.destinos ?? alternativa.enumeracion) || incluyeCandidato(alternativa.incluidos));
}

// Patrones estrictos de restricción territorial a otros países / regiones.
// Requieren contexto expreso de contratación, residencia o elegibilidad para evitar colisiones
// con presencia de oficinas ("offices in the US only") o con el pronombre en inglés ("send us only your resume").
const PATRON_RESIDENCIA_EXPLICITA = new RegExp(String.raw`^\s*(?:solo|solamente|unicamente)\s+(?:para\s+)?${PREFIJO_RESIDENCIA}(?:${MARCADORES_EXTRANJEROS.join('|')})\s*$`, 'i');
const PATRONES_RESTRICCION = [
    /\b(?:usa|united\s+states|u\s*s\s*a|ee\s*uu)\s+(?:residents?\s+only|based\s+only|citizens?\s+only)\b/i,
    /\b(?:usa|united\s+states|u\s*s\s*a|ee\s*uu)\s*[-–—]?\s*based\s+(?:candidates?|applicants?|engineers?|developers?|roles?)?\s*only\b/i,
    /\bus\s+(?:residents?\s+only|based\s+only|citizens?\s+only)\b/i,
    /\bus\s*[-–—]?\s*based\s+(?:candidates?|applicants?|engineers?|developers?|roles?)?\s*only\b/i,
    /\bcanada\s+(?:residents?\s+only|based\s+only|citizens?\s+only)\b/i,
    /\b(?:residents?\s+(?:of|in)|residentes\s+(?:de|en))\s+(?:the\s+)?(?:us|usa|united\s+states|ee\s*uu|canada|spain|espana|uk|europe|europa)\s+(?:only|solamente|unicamente)\b/i,
    /\b(?:residents?\s+(?:of|in)|residentes\s+(?:de|en))\s+(?:the\s+)?(?:us|usa|united\s+states|ee\s*uu|canada|spain|espana|uk|europe|europa)\b/i,
    /\b(?:only|solo)\s+(?:para\s+)?(?:residentes\s+(?:de|en)\s+)?(?:us|usa|united\s+states|ee\s*uu|canada|spain|espana|uk|europa|europe)\s+(?:residents?|residentes)\b/i,
    /\bmust\s+reside\s+in\s+(?:the\s+)?(?:us|usa|united\s+states|canada|spain|uk|europe)\b/i,
    /\bremote\s*[-–—:]\s*(?:us|usa|united\s+states|canada|spain|espana)\s+(?:residents?\s+only|only\b)/i,
    /\bremote\s*\(\s*(?:us|usa|united\s+states|canada|spain|espana)\s+(?:only|residents?\s+only)\s*\)/i,
    /\b(?:candidates?|applicants?)\s+must\s+be\s+(?:located|based)\s+in\s+(?:the\s+)?(?:us|usa|united\s+states|canada|spain|uk|europe)\b/i,
].map(patron => new RegExp(patron.source, 'gi'));

function buscarVetoEnClausula(clausula, conComas) {
    if (PATRONES_APERTURA_ELEGIBILIDAD.some(patron => patron.test(clausula))) return null;
    if (PATRON_RESIDENCIA_EXPLICITA.test(clausula)) return normalizarTextoGeografico(clausula);
    const exclusiones = [...conComas.matchAll(EXCLUSION_TERRITORIAL)];
    for (const patron of PATRONES_RESTRICCION) {
        for (const coincidencia of clausula.matchAll(patron)) {
            const fin = coincidencia.index + coincidencia[0].length;
            if (exclusiones.some(exclusion => exclusion.index <= coincidencia.index && fin <= exclusion.index + exclusion[0].length)) continue;
            if (/\b(?:europe|europa)\b/i.test(coincidencia[0]) && alternativaAdmiteArgentina(conComas.slice(fin))) continue;
            return normalizarTextoGeografico(coincidencia[0]);
        }
    }
    return null;
}

function conservarTextoDelPuesto(texto) {
    let otroPuesto = false;
    return texto.replace(/[^.\r\n;!]+/g, tramo => {
        if (ENCABEZADO_OTRO_ROL.test(tramo)) otroPuesto = true;
        const retorno = tramo.match(RETORNO_AL_PUESTO);
        if (retorno) otroPuesto = false;
        if (otroPuesto) return '';
        // Un encabezado en línea no forma parte de la evidencia del requisito que le sigue.
        const inicio = retorno?.[1] ? retorno[0].length : 0;
        const contenido = tramo.slice(inicio);
        const alcanceAjeno = contenido.match(FIN_ALCANCE_AJENO);
        if (!alcanceAjeno) return contenido;
        const condicionado = contenido.slice(0, alcanceAjeno.index);
        const separadores = [...condicionado.matchAll(INICIO_PREDICADO_AJENO)].filter(({ groups, index }) => {
            // Una rama territorial sin verbo propio sólo se separa si el predicado previo identifica el puesto actual.
            if (groups.destino) return PREDICADO_PUESTO_ACTUAL.test(tramo.slice(0, inicio + index));
            return groups.independiente || PREDICADO_PREVIO.test(condicionado.slice(0, index));
        });
        const [inicioLista, siguiente] = separadores;
        const cierraEnumeracionPropia = siguiente && inicioLista[0].includes(',')
            && PUNTUACION_DISYUNCION.test(siguiente[0])
            && FIN_ENUMERACION_CON_OXFORD.test(condicionado.slice(0, siguiente.index));
        const separador = separadores.findLast(({ groups }) => !groups.destino)
            ?? (cierraEnumeracionPropia ? siguiente : undefined)
            ?? separadores.find(({ 0: enlace, index }) => {
                if (!PUNTUACION_DISYUNCION.test(enlace)) return false;
                // Una coma interna no abre otra rama, salvo que se reinicie la construcción locativa.
                const destinosPrevios = condicionado.slice(inicioLista.index + inicioLista[0].length, index);
                return !destinosPrevios.includes(',') || INICIO_LOCATIVO_TERRITORIAL.test(condicionado.slice(index + enlace.length));
            })
            ?? inicioLista;
        return separador ? condicionado.slice(0, separador.index) : '';
    });
}

/**
 * Detecta si una oferta de modalidad remota posee una restricción territorial excluyente
 * incompatible con un candidato radicado en Argentina (ej: "Remote — US residents only", "US-based candidates only").
 *
 * Prioriza requisitos explícitos en el texto del puesto y en candidate_required_location.
 * Una mención incidental a la sede administrativa o de búsqueda (ej: "Buenos Aires, Argentina")
 * no invalida un requisito explícito de residencia extranjera en la descripción, ni una mención de
 * clientes/servicios en otra frase ("Our clients are in the US or Argentina") anula una cláusula obligatoria.
 *
 * @param {Object} oferta - Oferta laboral con titulo, descripcion, ubicacion, datos_crudos.
 * @returns {{ detectado: boolean, patron: string|null, evidencia: string|null }}
 */
function detectarRestriccionRemotaIncompatible(oferta = {}) {
    const modalidad = (oferta.modalidad || '').toLowerCase().trim();
    if (modalidad !== 'remoto') {
        return { detectado: false, patron: null, evidencia: null };
    }

    // 1. Verificación estructurada si la plataforma provee candidate_required_location (ej. Remotive, etc.)
    if (oferta.datos_crudos && typeof oferta.datos_crudos === 'object' && oferta.datos_crudos.candidate_required_location) {
        const reqLocRaw = String(oferta.datos_crudos.candidate_required_location).trim();
        const reqLocNorm = normalizarTextoGeografico(reqLocRaw);

        const esAptaReqLoc = /\b(?:argentina|latam|latin\s+america|sudamerica|south\s+america|worldwide|anywhere|global)\b/i.test(reqLocNorm);
        const esRestriccionTerritorialReqLoc = /\b(?:us|usa|united\s+states|u\s*s\s*a|canada|uk|united\s+kingdom|europe|europa|spain|espana|germany|alemania|france|francia)\b/i.test(reqLocNorm);

        if (esRestriccionTerritorialReqLoc && !esAptaReqLoc) {
            return {
                detectado: true,
                patron: 'remoto_restringido_pais',
                evidencia: `candidate_required_location: ${reqLocRaw}`,
            };
        }
    }

    // 2. Verificación en el texto del puesto (título y descripción).
    const camposDelPuesto = [oferta.titulo || '', oferta.descripcion || ''].map(campo =>
        conservarTextoDelPuesto(campo).replace(INCISOS_ANTES_DE_EXCLUSION, inciso => {
            // Sin una coma, el inciso puede contener otra obligación de residencia.
            const comparable = normalizarTextoGeografico(inciso);
            return PATRONES_RESTRICCION.some(patron => comparable.search(patron) !== -1) ? inciso : '';
        }));
    const textoPuesto = camposDelPuesto.join('\n');

    // Dividimos por oraciones y separadores mayores, contemplando también cortes cuando una coma,
    // una conjunción («and», «y», «while», «mientras», «but», «pero») o espacio introduce clientes u oficinas.
    const clausulas = textoPuesto.split(CORTE_CLAUSULA_TERRITORIAL);

    for (const cruda of clausulas) {
        // Conservo las comas de la lista en una vista con los mismos índices que la cláusula comparable.
        const conComas = cruda.split(',').map(normalizarTextoGeografico).join(' , ');
        const clausula = conComas.replaceAll(',', ' ');
        if (!clausula.trim()) continue;
        // Si la cláusula contiene una referencia a otros roles:
        // Evaluamos si el texto previo a dicha mención contiene una restricción explícita para la vacante actual.
        const coincidenciaOtroRol = clausula.match(REFERENCIA_OTRO_ROL);

        if (coincidenciaOtroRol) {
            const fin = coincidenciaOtroRol.index;
            // Sin separador explícito, el destino que sigue ligado a «for other roles» no abre esta vacante.
            const separador = conComas.slice(0, fin).match(FIN_ANTES_DE_OTRO_ROL);
            const evidencia = buscarVetoEnClausula(clausula.slice(0, fin), conComas.slice(0, separador?.index));
            if (evidencia) return { detectado: true, patron: 'remoto_restringido_pais', evidencia };
            continue;
        }

        // Ignoramos cláusulas que solo describen presencia de oficinas, sedes o clientes
        // (ej: "We have offices in the United States only", "Our clients are in the US or Argentina")
        // sin establecer requisitos hacia los candidatos/postulantes.
        const esMencionExclusivaSedesOClientes = /\b(?:offices?|oficinas?|headquarters?|hq|clientes?|clients?|customers?)\b/i.test(clausula) &&
            !/\b(?:residents?|candidates?|applicants?|engineers?|developers?|roles?|contratacion|hiring)\b/i.test(clausula);
        if (esMencionExclusivaSedesOClientes) {
            continue;
        }

        const evidencia = buscarVetoEnClausula(clausula, conComas);
        if (evidencia) return { detectado: true, patron: 'remoto_restringido_pais', evidencia };
    }

    // Un salto conserva una alternativa explícita de la etiqueta, no una mención incidental.
    for (const campo of camposDelPuesto) {
        for (const oracion of campo.split(CORTE_ETIQUETA_REMOTA)) {
            const etiqueta = oracion.match(ETIQUETA_REMOTA_EUROPEA);
            if (!etiqueta) continue;
            const resto = oracion.slice(etiqueta[0].length).replace(INCISO_JORNADA, '');
            if (FIN_ETIQUETA_REMOTA.test(resto) && !alternativaAdmiteArgentina(resto)) {
                return { detectado: true, patron: 'remoto_restringido_pais', evidencia: etiqueta[1].toLowerCase() };
            }
        }
    }

    return { detectado: false, patron: null, evidencia: null };
}

module.exports = {
    ALIASES_ZONAS,
    normalizarTextoGeografico,
    dividirUbicacionesAlternativas,
    coincideZonaConUbicacion,
    estaEnZonasPreferidas,
    detectarRestriccionRemotaIncompatible,
    detectarSedeContradictoria,
    extraerAsistenciasEnSede,
    corroboraSedeTextual,
    residenciaPropiaEnArgentina,
};
