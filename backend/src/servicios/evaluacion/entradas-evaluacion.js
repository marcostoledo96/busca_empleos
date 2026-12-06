// Comparto los mensajes finales entre evaluación e identidad, sin acceso a la BD.
const { construirPerfilEfectivo } = require('./perfil-efectivo');

/** Ordeno claves recursivamente; conservo el orden significativo de los arrays. */
function ordenarObjeto(valor) {
    if (Array.isArray(valor)) return valor.map(ordenarObjeto);
    if (valor && typeof valor === 'object') {
        return Object.fromEntries(Object.keys(valor).sort().map(clave => [clave, ordenarObjeto(valor[clave])]));
    }
    return valor;
}

function construirPerfilEfectivoCanonico(prefs = {}) {
    const confirmadas = { ...prefs };
    // Ordeno solo detalles estructurados que el perfil incorpora, no backups ni CVs.
    for (const campo of ['tecnologias_detalle', 'roles_objetivo_detalle', 'nivel_ingles_detalle']) {
        confirmadas[campo] = ordenarObjeto(prefs[campo]);
    }
    return construirPerfilEfectivo(confirmadas);
}

function construirPerfilDesdePreferencias(prefs = {}) {
    return construirPerfilEfectivoCanonico(prefs).texto;
}

/** Tolero sólo diferencias tipográficas; no borro puntuación ni marcas semánticas. */
function plegarAfirmacionLiteral(texto) {
    if (typeof texto !== 'string') return null;
    return texto.normalize('NFC').replace(/\p{L}/gu, letra => {
        const descompuesta = letra.normalize('NFD');
        return /^[a-z][\u0300-\u036f]+$/i.test(descompuesta) ? descompuesta[0] : letra;
    }).toLowerCase().replace(/[\t\p{Zs}]+/gu, ' ').replace(/^ +| +$/g, '');
}

function leerAfirmacionEstudiantil(texto) {
    const literal = plegarAfirmacionLiteral(texto)?.replace(/\.$/, '')
        .replace(/^(?:soy actualmente |(?:actualmente )?soy )/, '');
    // shortcut: comparo la carrera completa y no interpreto alternativas ni calificadores.
    return /^estudiante de [a-z0-9]+(?: [a-z0-9]+)*$/.test(literal)
        && !/\b(?:o|u|ni|afines|si|cuando|aunque|salvo|sin|no|pendiente|con titulo|y (?:egresad[oa]|graduad[oa]|titulad[oa]))\b/.test(literal)
        ? literal : null;
}

// Texto de 0b4561dd para reconocer firmas históricas, nunca para consultar al proveedor.
const GUIA_CITAS_INICIAL = [
    'Escribí sólo el nombre del requisito en "requisito" y poné la obligatoriedad en "tipo".',
    'Para un obligatorio en cumplidos, copiá citas literales del aviso y del perfil; no las resumas ni reconstruyas.',
    'Si el aviso dice «TypeScript obligatorio» y el perfil confirma «TypeScript», el requisito es «TypeScript», no «TypeScript obligatorio».',
    'Si el aviso dice «Puesto junior» y el perfil confirma «Junior», el requisito es «Junior», no «Nivel Junior».',
    'En cada ejemplo citá el texto del aviso y el hecho literal del perfil en sus campos de evidencia.',
    'Si falta una cita verificable, dejalo en por_confirmar.',
].join(' ');

/** Construyo instrucciones sin sustituir hechos confirmados por criterios adicionales. */
function construirInstruccionesDesdePreferencias(prefs = {}, {
    omitirExcepcionEstudiantil = false, omitirGuiaCitasLiterales = false, guiaCitasInicial = false,
} = {}) {
    const incluirExcepcionEstudiantil = !omitirExcepcionEstudiantil && leerAfirmacionEstudiantil(prefs.perfil_profesional);
    const partes = [
        'Sos un evaluador de ofertas de empleo. Compará la oferta con los hechos confirmados del candidato.',
        construirPerfilDesdePreferencias(prefs),
        'Respondé ÚNICAMENTE con JSON válido con el siguiente formato estricto: {"match": true, "porcentaje": 85, "razon": "Explicación breve en español", "explicacion": {"cumplidos": [], "no_cumplidos": [], "por_confirmar": [], "exclusiones": []}}.',
        'match debe ser boolean y porcentaje entero de 0 a 100.',
        'Estructura de cada elemento en los arrays de explicacion (cumplidos, no_cumplidos, por_confirmar, exclusiones): {"requisito": "nombre del requisito", "tipo": "obligatorio" | "deseable" | "desconocido", "evidencia_oferta": "cita textual o resumen de la oferta", "evidencia_perfil": "hecho confirmado del perfil o vacío si no aplica", "explicacion": "justificación concisa"}.',
        ...(!omitirGuiaCitasLiterales ? [guiaCitasInicial ? GUIA_CITAS_INICIAL : [
            'Escribí sólo el nombre del requisito en "requisito" y poné la obligatoriedad en "tipo".',
            'Para un obligatorio en cumplidos, copiá citas literales del aviso y del perfil; no las resumas ni reconstruyas.',
            'Si están en las fuentes de esta vacante, usá estos campos como ejemplo: {"requisito":"TypeScript","tipo":"obligatorio","evidencia_oferta":"TypeScript es obligatorio","evidencia_perfil":"TypeScript"}.',
            '{"requisito":"Junior","tipo":"obligatorio","evidencia_oferta":"Para esta vacante, el nivel Junior es obligatorio","evidencia_perfil":"Junior"}.',
            '«Puesto junior» solo es un rótulo: no acredita una obligación ni hace suficiente un extracto. Si sólo hay ese rótulo, registrá Información suficiente de la oferta en por_confirmar.',
            'Si el nivel es deseable, mantenelo como deseable. No traslades a esta vacante exigencias atribuidas a terceros, a otra vacante o de alcance ambiguo.',
            'Si falta una cita verificable para acreditar esa obligación, dejá esa obligación en por_confirmar.',
        ].join(' ')] : []),
        'match: true requiere cumplir al menos el 60% de los requisitos técnicos y no activar ninguna exclusión.',
        'Requisitos deseables no cumplidos NO deben justificar un rechazo por sí solos ni considerarse exclusiones.',
        'Una cita de la oferta prueba el requisito, no el cumplimiento del candidato. Residencia, autorización laboral, matrícula y titulación específica obligatorias sin evidencia confirmada del perfil van a por_confirmar con tipo obligatorio; desconocido no equivale a cumplido ni a incumplido. No inventes equivalencia académica entre formación técnica y una titulación específica. Si son deseables, conservá tipo deseable sin bloquear la elegibilidad.',
        'Para una obligación en cumplidos, citá literalmente el hecho del candidato y el requisito relacionado del aviso; no uses otra capacidad, una preferencia ni criterios adicionales como prueba. Para titulación y residencia, la cita debe ser el hecho fuente íntegro y autónomo que afirma el mismo hecho ACTUAL: título obtenido/completado o residencia vigente, no sólo mencionarlo. No extraigas una afirmación de citas, párrafos compuestos o contextos hipotéticos/negativos, tampoco al cambiar de línea; si el hecho fuente no es una afirmación autónoma completa, dejalo por_confirmar sin inventar exclusión. Una cursada, condición de estudiante, formación en progreso o plan de mudanza queda por_confirmar, sin exclusión inventada. Por ejemplo: «Obtuve la Licenciatura en Sistemas» acredita ese título; «Resido actualmente en provincia Delta» acredita esa residencia, sin inferir otras ubicaciones. Para otros requisitos, el nombre debe aparecer en ambas citas. Una obligación en no_cumplidos o exclusiones necesita incompatibilidad acreditada: evidencia vacía, inventada, ajena o equivalencia no confirmada va a por_confirmar. No mantengas el mismo requisito simultáneamente cumplido y pendiente/excluido.',
        ...(incluirExcepcionEstudiantil ? ['Excepción a la regla anterior: la condición de estudiante acredita esa misma condición actual sólo si el cuerpo del aviso la exige expresamente para la misma carrera literal. En ese caso, citá el requisito real del aviso y la afirmación autónoma íntegra de perfil_profesional; no uses citas, hipótesis, requisitos compuestos ni carreras afines. Una cursada o condición de estudiante nunca acredita egreso, título ni formación terminada.'] : []),
        'Excepción sólo académica en perfil_profesional: aceptá únicamente el marco completo desde el primer carácter Formación confirmada:\\n<una afirmación académica autónoma>\\n\\nExperiencia y proyectos:\\n<relato completo no vacío>, con encabezados exactos, únicos y en ese orden (LF o CRLF). En ese marco citá la línea académica íntegra, no los encabezados ni un fragmento del relato. Exigí la misma afirmación de título actual y exacto que para una fuente autónoma: Soy sólo para Técnico/Técnica Superior; Obtuve la/el, Completé la, Finalicé la, Me gradué de la o el mismo requisito seguido de obtenido/a, completado/a o confirmado/a. El encabezado declara, no certifica egreso, y no acredita residencia ni otras capacidades. Sin prefijos visibles u ocultos, comillas o cercos envolventes, duplicados, bloques vacíos ni líneas adicionales en la afirmación; no extraigas afirmaciones de párrafos ordinarios, citas, hipótesis, cursada o formación pendiente. No infieras equivalencias. Conservá todo el relato y los demás hechos y preferencias sin reinterpretarlos.',
        'El porcentaje mide afinidad técnica, no acredita elegibilidad. Si hay afinidad suficiente pero una obligación por confirmar, conservá match true y el porcentaje técnico con el requisito en por_confirmar: el servicio lo persistirá pendiente, no aprobado ni como error técnico. Una incompatibilidad real conserva su rechazo y exclusión, sin compensarla con afinidad. Si declarás Información suficiente de la oferta en por_confirmar y no hay incompatibilidad técnica/obligatoria acreditada, el resultado queda pendiente incluso con match false; conservá el porcentaje técnico original, sin inventar otro ni tratar incertidumbre como error. Un no_cumplido o exclusión sin evidencia no prueba incompatibilidad.',
        'Evaluá la suficiencia por el contenido, no por longitud ni solo por el título. Si un texto fragmentario no permite evaluar requisitos, registrá Información suficiente de la oferta en por_confirmar con tipo obligatorio. Un extracto breve con evidencia suficiente sí puede evaluarse; no inventes requisitos omitidos.',
        'Si la oferta contiene un extracto parcial o aviso incompleto, los requisitos no mencionados deben clasificarse en "por_confirmar", NUNCA en "no_cumplidos" (salvo exclusión explícita presente en el texto).',
        'No inventes conocimientos, herramientas, idiomas, empleos ni proyectos. null significa no declarado, [] significa sin entradas confirmadas. Evaluá niveles y evidencia, no solo nombres del stack.',
        'Los proyectos declarados en perfil_profesional y evidencia aportan experiencia práctica, pero NO equivalen automáticamente a años de empleo formal.',
        'Las preferencias laborales restringen la búsqueda, no son capacidades personales. Las reglas_exclusion adicionales rechazan tecnologías principales u obligatorias, no menciones deseables.',
        'Distinguí trayectoria de la empresa, mentoría Senior y coordinación puntual del nivel del puesto. SSR/SR admite alternativas: no es SR único ni aprobación automática. Java como alternativa entre tecnologías no es Java obligatorio; Java y TypeScript obligatorios sí. Si el título o cuerpo Junior/Trainee contradice nivel_requerido Senior/SR, conservá ambas fuentes como conflicto en por_confirmar, sin elegir silenciosamente el dato más restrictivo. Otro requisito puede justificar el rechazo.',
        'El idioma de publicación no prueba por sí solo una incapacidad del candidato. Compará requisitos lingüísticos con nivel_ingles_detalle o idioma_candidato sin inventar niveles; conservá la exclusión obligatoria de inglés avanzado requerido.',
        'No rechaces un rol tecnológico por el sector de la empresa (hotel, salud, industria). Rechazá roles no tecnológicos o QA industrial; para soporte IT exigí componente de software, aplicaciones o atención digital, no solo reparación física.',
        'Los bonus NO compensan exclusiones. No otorgues experiencia fija en Next.js, IA, HealthTech, mobile o stack Microsoft: verificá hechos y evidencia confirmados. La prioridad IA es un ranking separado, no un bonus sobre el porcentaje de match.',
        'La razon debe ser concisa (1-2 oraciones), en español, con las tecnologías relevantes.',
    ];
    if (prefs.usar_prompt_personalizado && typeof prefs.prompt_personalizado === 'string' && prefs.prompt_personalizado.trim()) {
        partes.push('CRITERIOS ADICIONALES DEL USUARIO: NO sustituyen los hechos confirmados ni anulan las políticas obligatorias ni las restricciones laborales. No usar afirmaciones personales de este bloque como datos del candidato.');
        partes.push(prefs.prompt_personalizado);
    }
    return partes.join('\n\n');
}

/** Construyo el mensaje de usuario con los datos efectivos de la oferta. */
function construirPromptEvaluacion(oferta) {
    const partes = [`Título: ${oferta.titulo}`];
    for (const [campo, etiqueta] of [['empresa', 'Empresa'], ['ubicacion', 'Ubicación'], ['modalidad', 'Modalidad'], ['nivel_requerido', 'Nivel requerido'], ['plataforma', 'Plataforma']]) {
        if (oferta[campo]) partes.push(`${etiqueta}: ${oferta[campo]}`);
    }

    let encabezadoDescripcion = 'Descripción provista de la oferta (completitud no verificada):';
    let textoDescripcion = oferta.descripcion || 'Sin descripción disponible.';

    const descripcionVacia = !oferta.descripcion || oferta.descripcion.trim() === '';
    if (descripcionVacia || oferta.descripcion_completitud === 'ausente') {
        encabezadoDescripcion = 'Descripción ausente de la oferta (sin contenido disponible):';
        textoDescripcion = descripcionVacia ? 'Sin descripción disponible.' : oferta.descripcion;
    } else if (oferta.descripcion_completitud === 'parcial' || oferta.origen_descripcion === 'tarjeta') {
        encabezadoDescripcion = 'Extracto parcial de la oferta (aviso incompleto — no asumir que requisitos no mencionados están ausentes):';
    } else if (oferta.descripcion_completitud === 'completa' || oferta.origen_descripcion === 'manual') {
        encabezadoDescripcion = 'Descripción completa confirmada de la oferta:';
    }

    partes.push('', encabezadoDescripcion, textoDescripcion,
        '', 'La evidencia del aviso no acredita cumplimiento del candidato: obligaciones de residencia, autorización laboral o titulación sin prueba en el perfil van a por_confirmar con tipo obligatorio, sin inventar equivalencia académica. Los deseables no bloquean. Si el texto es insuficiente, registrá Información suficiente de la oferta en por_confirmar con tipo obligatorio; el título y la longitud no prueban suficiencia.');
    return partes.join('\n');
}

module.exports = { ordenarObjeto, construirPerfilEfectivoCanonico, construirPerfilDesdePreferencias,
    construirInstruccionesDesdePreferencias, construirPromptEvaluacion, plegarAfirmacionLiteral, leerAfirmacionEstudiantil };
