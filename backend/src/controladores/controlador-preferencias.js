// Controlador de preferencias — maneja las requests HTTP para leer y actualizar
// la configuración del usuario (perfil, stack, keywords, prompt IA, etc.).
//
// Operaciones: obtener (GET), actualizar (PUT), importar CV (POST).
// No hay creación ni eliminación porque la tabla tiene una sola fila fija.

const modeloPreferencia = require('../modelos/preferencia');
const { construirPerfilEfectivoCanonico } = require('../servicios/evaluacion/entradas-evaluacion');
const { crearFirmaCriterios } = require('../servicios/evaluacion/identidad-evaluacion');
const { consultarDeepSeek, MODELOS_DEEPSEEK } = require('../config/deepseek');
const bloqueo = require('../utils/bloqueo-concurrente');
const { hayGuardiaActiva } = require('../utils/guardia-tanda-acotada');
const { validarExtraccionCv } = require('../utils/validacion-extraccion-cv');
const { IDS_PLATAFORMAS, normalizarIdPlataforma } = require('../config/plataformas');

/**
 * Normaliza los campos de plataformas en el objeto datos, convirtiendo
 * slugs HTTP (ej: 'google-jobs') a ids internos canónicos (ej: 'google_jobs').
 *
 * Se llama DESPUÉS de la validación y ANTES de persistir, para garantizar
 * que la BD siempre reciba el id interno, nunca el slug HTTP.
 */
function normalizarPlataformasEnDatos(datos) {
    if (datos.plataformas_preferidas && Array.isArray(datos.plataformas_preferidas)) {
        datos.plataformas_preferidas = datos.plataformas_preferidas.map(p => normalizarIdPlataforma(p) || p);
    }
    if (datos.plataformas_excluidas && Array.isArray(datos.plataformas_excluidas)) {
        datos.plataformas_excluidas = datos.plataformas_excluidas.map(p => normalizarIdPlataforma(p) || p);
    }
}

// Valores válidos para los campos con opciones fijas.
// Los defino acá para validar en el boundary del sistema (la API HTTP).
const NIVELES_VALIDOS = ['trainee', 'junior', 'semi-senior'];
const MODALIDADES_VALIDAS = ['cualquiera', 'remoto', 'hibrido', 'presencial'];
const ZONAS_VALIDAS = ['CABA', 'GBA Oeste', 'GBA Norte', 'GBA Sur', 'Interior'];
const MODELOS_IA_VALIDOS = [...MODELOS_DEEPSEEK, 'deepseek-v4-flash'];

// Valores válidos para tecnologias_detalle.
const NIVELES_TECNOLOGIA = new Set(['ninguno', 'basico', 'medio', 'avanzado']);
const CATEGORIAS_TECNOLOGIA = new Set([
    'frontend', 'backend', 'base_de_datos', 'lenguaje',
    'testing', 'herramienta', 'metodologia', 'cloud', 'mobile', 'otro',
]);
const IMPORTANCIAS_TECNOLOGIA = new Set(['principal', 'secundaria', 'penalizable', 'no_prioritaria']);
const PRIORIDADES_ROL = new Set(['alta', 'media', 'baja']);
const DISPONIBILIDADES_VALIDAS = ['full_time', 'part_time', 'freelance', 'a_coordinar'];
const MONEDAS_SALARIALES_VALIDAS = ['ARS', 'USD', 'NO_FILTRAR'];

function validarArrayStrings(valor, campo, { maxItems = 100, permitirVacio = true } = {}) {
    if (!Array.isArray(valor)) {
        return `${campo} debe ser un array.`;
    }
    // Filtro strings vacías en silencio — el AutoComplete puede dejar items en blanco.
    const filtrado = valor.filter(item => typeof item === 'string' && item.trim().length > 0);
    if (!permitirVacio && filtrado.length === 0) {
        return `${campo} debe tener al menos un elemento.`;
    }
    if (filtrado.length > maxItems) {
        return `${campo} no puede superar ${maxItems} elementos.`;
    }
    return null;
}

function validarModeloIa(valor, campo) {
    if (valor === undefined) return null;
    if (!MODELOS_IA_VALIDOS.includes(valor)) {
        return `${campo} debe ser uno de: ${MODELOS_IA_VALIDOS.join(', ')}.`;
    }
    return null;
}

function validarNumeroEnRango(valor, campo, min, max) {
    if (valor === undefined || valor === null || valor === '') return null;
    const numero = Number(valor);
    if (Number.isNaN(numero) || numero < min || numero > max) {
        return `${campo} debe estar entre ${min} y ${max}.`;
    }
    return null;
}

function validarNivelInglesDetalle(valor) {
    if (valor === undefined) return null;
    if (!valor || typeof valor !== 'object' || Array.isArray(valor)) {
        return 'nivel_ingles_detalle debe ser un objeto.';
    }
    const campos = ['espanol', 'reading', 'writing', 'speaking', 'listening', 'regla'];
    for (const campo of campos) {
        if (valor[campo] !== undefined && valor[campo] !== null && typeof valor[campo] !== 'string') {
            return `nivel_ingles_detalle.${campo} debe ser string o null.`;
        }
    }
    return null;
}

function validarPlataformas(valor, campo) {
    if (valor === undefined) return null;
    const error = validarArrayStrings(valor, campo, { maxItems: 20, permitirVacio: true });
    if (error) return error;
    // Normalizo cada valor: acepto ids internos (google_jobs) y slugs HTTP (google-jobs).
    // Si un valor no se puede normalizar (no existe en el registry), es inválido.
    const invalidas = valor.filter(item => normalizarIdPlataforma(item) === null);
    if (invalidas.length > 0) {
        return `${campo} contiene plataformas inválidas: ${invalidas.join(', ')}.`;
    }
    return null;
}

/**
 * Valida que tecnologias_detalle sea un array JSON bien formado.
 * Cada item debe tener nombre (string), nivel, categoria, importancia y aliases opcionales.
 */
function validarTecnologiasDetalle(tecnologias) {
    if (!Array.isArray(tecnologias)) {
        return 'tecnologias_detalle debe ser un array.';
    }

    if (tecnologias.length > 100) {
        return 'tecnologias_detalle no puede superar 100 tecnologías.';
    }

    for (let i = 0; i < tecnologias.length; i++) {
        const tech = tecnologias[i];
        const prefijo = `tecnologias_detalle[${i}]`;

        if (!tech || typeof tech !== 'object' || Array.isArray(tech)) {
            return `${prefijo}: debe ser un objeto.`;
        }
        if (tech.evidencia !== undefined && typeof tech.evidencia !== 'string') {
            return `${prefijo}: evidencia debe ser string.`;
        }
        if (!tech.nombre || typeof tech.nombre !== 'string' || tech.nombre.trim().length === 0) {
            return `${prefijo}: nombre es obligatorio.`;
        }

        if (!NIVELES_TECNOLOGIA.has(tech.nivel)) {
            return `${prefijo}: nivel inválido "${tech.nivel}". Debe ser: ${[...NIVELES_TECNOLOGIA].join(', ')}.`;
        }

        if (!CATEGORIAS_TECNOLOGIA.has(tech.categoria)) {
            return `${prefijo}: categoria inválida "${tech.categoria}". Debe ser: ${[...CATEGORIAS_TECNOLOGIA].join(', ')}.`;
        }

        if (tech.importancia && !IMPORTANCIAS_TECNOLOGIA.has(tech.importancia)) {
            return `${prefijo}: importancia inválida "${tech.importancia}".`;
        }

        if (tech.aliases !== undefined) {
            if (!Array.isArray(tech.aliases)) {
                return `${prefijo}: aliases debe ser un array.`;
            }
            if (!tech.aliases.every(a => typeof a === 'string')) {
                return `${prefijo}: aliases debe contener strings.`;
            }
            if (tech.aliases.length > 20) {
                return `${prefijo}: aliases no puede superar 20.`;
            }
        }
    }

    return null; // sin errores
}

/**
 * Valida que roles_objetivo_detalle sea un array JSON bien formado.
 */
function validarRolesObjetivoDetalle(roles) {
    if (!Array.isArray(roles)) {
        return 'roles_objetivo_detalle debe ser un array.';
    }

    if (roles.length > 30) {
        return 'roles_objetivo_detalle no puede superar 30 roles.';
    }

    for (let i = 0; i < roles.length; i++) {
        const rol = roles[i];
        const prefijo = `roles_objetivo_detalle[${i}]`;

        if (!rol || typeof rol !== 'object' || Array.isArray(rol)) {
            return `${prefijo}: debe ser un objeto.`;
        }
        if (rol.evidencia !== undefined && typeof rol.evidencia !== 'string') {
            return `${prefijo}: evidencia debe ser string.`;
        }
        if (rol.aliases !== undefined && (!Array.isArray(rol.aliases) || !rol.aliases.every(a => typeof a === 'string'))) {
            return `${prefijo}: aliases debe ser un array de strings.`;
        }
        if (!rol.rol || typeof rol.rol !== 'string' || rol.rol.trim().length === 0) {
            return `${prefijo}: rol es obligatorio.`;
        }

        if (!PRIORIDADES_ROL.has(rol.prioridad)) {
            return `${prefijo}: prioridad inválida "${rol.prioridad}". Debe ser: ${[...PRIORIDADES_ROL].join(', ')}.`;
        }
    }

    return null;
}

/**
 * GET /api/preferencias
 * Retorno las preferencias actuales del usuario.
 */
async function obtenerPreferencias(req, res) {
    const preferencias = await modeloPreferencia.obtenerPreferencias({ soloLectura: true });

    res.json({
        exito: true,
        datos: { ...preferencias, perfil_efectivo: construirPerfilEfectivoCanonico(preferencias) },
        firma_criterios_evaluacion: crearFirmaCriterios(preferencias || {}),
    });
}

/**
 * PUT /api/preferencias
 * Actualizo las preferencias del usuario.
 * Valido los campos en el boundary antes de pasarlos al modelo.
 *
 * El body puede contener cualquier combinación de campos válidos.
 * Los campos no enviados no se modifican.
 */
async function actualizarPreferencias(req, res) {
    try {
    const datos = req.body;
    const errores = [];

    for (const campo of ['nombre', 'perfil_profesional', 'prompt_personalizado', 'nivel_real_seniority', 'limitaciones_explicitas']) {
        if (datos[campo] !== undefined && typeof datos[campo] !== 'string') {
            errores.push(`${campo} debe ser un texto.`);
        }
    }
    for (const campo of ['conocimientos_ausentes']) {
        if (datos[campo] !== undefined && (!Array.isArray(datos[campo]) || !datos[campo].every(v => typeof v === 'string'))) {
            errores.push(`${campo} debe ser un array de strings.`);
        }
    }

    // Valido nivel_experiencia si viene.
    if (datos.nivel_experiencia !== undefined) {
        if (!NIVELES_VALIDOS.includes(datos.nivel_experiencia)) {
            errores.push(`nivel_experiencia debe ser uno de: ${NIVELES_VALIDOS.join(', ')}.`);
        }
    }

    // Valido modalidad_aceptada si viene.
    if (datos.modalidad_aceptada !== undefined) {
        if (!MODALIDADES_VALIDAS.includes(datos.modalidad_aceptada)) {
            errores.push(`modalidad_aceptada debe ser uno de: ${MODALIDADES_VALIDAS.join(', ')}.`);
        }
    }

    // Valido modelo_ia si viene.
    const errorModeloIa = validarModeloIa(datos.modelo_ia, 'modelo_ia');
    if (errorModeloIa) errores.push(errorModeloIa);
    const errorModeloEval = validarModeloIa(datos.modelo_ia_evaluacion, 'modelo_ia_evaluacion');
    if (errorModeloEval) errores.push(errorModeloEval);
    const errorModeloImport = validarModeloIa(datos.modelo_ia_importacion, 'modelo_ia_importacion');
    if (errorModeloImport) errores.push(errorModeloImport);

    // Valido stack_tecnologico: debe ser un array de strings.
    // [] expresa eliminación; el detalle, si viene, deriva el stack persistido.
    if (datos.stack_tecnologico !== undefined) {
        if (!Array.isArray(datos.stack_tecnologico)) {
            errores.push('stack_tecnologico debe ser un array.');

        } else if (datos.stack_tecnologico.length > 0 && !datos.stack_tecnologico.every(item => typeof item === 'string' && item.trim().length > 0)) {
            errores.push('stack_tecnologico debe contener solo strings no vacíos.');
        }
    }

    // Valido terminos_busqueda: debe ser un array de strings no vacío.
    if (datos.terminos_busqueda !== undefined) {
        const error = validarArrayStrings(datos.terminos_busqueda, 'terminos_busqueda', { maxItems: 100, permitirVacio: false });
        if (error) errores.push(error);
    }

    // Valido zonas_preferidas: si viene, debe ser un array de strings.
    // Ya no restringimos a zonas predefinidas porque el CV importado puede
    // contener ubicaciones reales como "Buenos Aires, Argentina".
    if (datos.zonas_preferidas !== undefined) {
        if (!Array.isArray(datos.zonas_preferidas)) {
            errores.push('zonas_preferidas debe ser un array.');
        } else if (datos.zonas_preferidas.length > 0) {
            // Validar contra zonas del enum si los valores no son conocidos
            // Permitimos valores personalizados del CV, pero no arrays vacíos.
            const zonasInvalidas = datos.zonas_preferidas.filter(
                z => typeof z !== 'string' || z.trim().length === 0
            );
            if (zonasInvalidas.length > 0) {
                errores.push('zonas_preferidas contiene valores inválidos.');
            }
        }
    }

    // Valido reglas_exclusion: debe ser un array de strings (puede estar vacío).
    if (datos.reglas_exclusion !== undefined) {
        const error = validarArrayStrings(datos.reglas_exclusion, 'reglas_exclusion', { maxItems: 100, permitirVacio: true });
        if (error) errores.push(error);
    }

    // Valido usar_prompt_personalizado: debe ser boolean.
    if (datos.usar_prompt_personalizado !== undefined) {
        if (typeof datos.usar_prompt_personalizado !== 'boolean') {
            errores.push('usar_prompt_personalizado debe ser true o false.');
        }
    }

    // Admito null como borrado explícito; si hay texto, exijo un idioma no vacío.
    if (datos.idioma_candidato !== undefined && datos.idioma_candidato !== null) {
        if (typeof datos.idioma_candidato !== 'string' || datos.idioma_candidato.trim().length === 0) {
            errores.push('idioma_candidato debe ser un texto no vacío.');
        }
    }

    // Valido tecnologias_detalle: array JSON con nivel, categoria, nombre y aliases.
    if (datos.tecnologias_detalle !== undefined) {
        const errorTecnologias = validarTecnologiasDetalle(datos.tecnologias_detalle);
        if (errorTecnologias) errores.push(errorTecnologias);
    }

    // Valido roles_objetivo_detalle: array JSON con rol y prioridad.
    if (datos.roles_objetivo_detalle !== undefined) {
        const errorRoles = validarRolesObjetivoDetalle(datos.roles_objetivo_detalle);
        if (errorRoles) errores.push(errorRoles);
    }

    // Valido preguntas_perfil_pendientes: array JSON de preguntas.
    if (datos.preguntas_perfil_pendientes !== undefined) {
        if (!Array.isArray(datos.preguntas_perfil_pendientes)) {
            errores.push('preguntas_perfil_pendientes debe ser un array.');
        }
    }

    if (datos.disponibilidad !== undefined) {
        if (!DISPONIBILIDADES_VALIDAS.includes(datos.disponibilidad)) {
            errores.push(`disponibilidad debe ser una de: ${DISPONIBILIDADES_VALIDAS.join(', ')}.`);
        }
    }

    if (datos.moneda_salarial !== undefined) {
        if (!MONEDAS_SALARIALES_VALIDAS.includes(datos.moneda_salarial)) {
            errores.push(`moneda_salarial debe ser una de: ${MONEDAS_SALARIALES_VALIDAS.join(', ')}.`);
        }
    }

    const errorSalarioMin = validarNumeroEnRango(datos.expectativa_salarial_min, 'expectativa_salarial_min', 0, 999999999);
    if (errorSalarioMin) errores.push(errorSalarioMin);
    const errorSalarioMax = validarNumeroEnRango(datos.expectativa_salarial_max, 'expectativa_salarial_max', 0, 999999999);
    if (errorSalarioMax) errores.push(errorSalarioMax);
    if (
        datos.expectativa_salarial_min !== undefined && datos.expectativa_salarial_max !== undefined &&
        datos.expectativa_salarial_min !== null && datos.expectativa_salarial_max !== null &&
        Number(datos.expectativa_salarial_min) > Number(datos.expectativa_salarial_max)
    ) {
        errores.push('expectativa_salarial_min no puede ser mayor que expectativa_salarial_max.');
    }

    const errorNivelIngles = validarNivelInglesDetalle(datos.nivel_ingles_detalle);
    if (errorNivelIngles) errores.push(errorNivelIngles);

    const errorKeywordsPos = datos.keywords_positivas !== undefined
        ? validarArrayStrings(datos.keywords_positivas, 'keywords_positivas', { maxItems: 100, permitirVacio: true })
        : null;
    if (errorKeywordsPos) errores.push(errorKeywordsPos);

    const errorKeywordsNeg = datos.keywords_negativas !== undefined
        ? validarArrayStrings(datos.keywords_negativas, 'keywords_negativas', { maxItems: 100, permitirVacio: true })
        : null;
    if (errorKeywordsNeg) errores.push(errorKeywordsNeg);

    const errorPlataformasPref = validarPlataformas(datos.plataformas_preferidas, 'plataformas_preferidas');
    if (errorPlataformasPref) errores.push(errorPlataformasPref);
    const errorPlataformasExc = validarPlataformas(datos.plataformas_excluidas, 'plataformas_excluidas');
    if (errorPlataformasExc) errores.push(errorPlataformasExc);

    const errorMaxChars = validarNumeroEnRango(datos.max_caracteres_descripcion_ia, 'max_caracteres_descripcion_ia', 500, 10000);
    if (errorMaxChars) errores.push(errorMaxChars);
    const errorTempEval = validarNumeroEnRango(datos.temperatura_evaluacion, 'temperatura_evaluacion', 0, 1);
    if (errorTempEval) errores.push(errorTempEval);
    const errorTempImport = validarNumeroEnRango(datos.temperatura_importacion, 'temperatura_importacion', 0, 1);
    if (errorTempImport) errores.push(errorTempImport);

    const errorAniosExperiencia = validarNumeroEnRango(datos.anios_experiencia_reales, 'anios_experiencia_reales', 0, 50);
    if (errorAniosExperiencia) errores.push(errorAniosExperiencia);

    if (datos.priorizar_ofertas_ia !== undefined && typeof datos.priorizar_ofertas_ia !== 'boolean') {
        errores.push('priorizar_ofertas_ia debe ser true o false.');
    }
    const errorBonusPrioridad = validarNumeroEnRango(datos.bonus_maximo_prioridad_ia, 'bonus_maximo_prioridad_ia', 0, 6);
    if (errorBonusPrioridad) errores.push(errorBonusPrioridad);

    // Si hay errores de validación, respondo 400 con todos los errores juntos.
    if (errores.length > 0) {
        return res.status(400).json({
            exito: false,
            error: errores.join(' '),
        });
    }

    // Sanitizo JSONB antes de pasar al modelo: elimino undefined que rompen PostgreSQL.
    if (datos.nivel_ingles_detalle) {
        datos.nivel_ingles_detalle = JSON.parse(JSON.stringify(datos.nivel_ingles_detalle));
    }
    if (datos.preguntas_perfil_pendientes) {
        datos.preguntas_perfil_pendientes = JSON.parse(JSON.stringify(datos.preguntas_perfil_pendientes));
    }

    // Normalizo slugs HTTP a ids internos antes de persistir.
    // Si el cliente mandó 'google-jobs', lo convierto a 'google_jobs'
    // para que la BD siempre reciba el id canónico.
    normalizarPlataformasEnDatos(datos);

    const anteriores = await modeloPreferencia.obtenerPreferencias();
    const firmaAnterior = crearFirmaCriterios(anteriores || {});
    // RETURNING * entrega el perfil efectivamente guardado, no el formulario parcial.
    const preferencias = await modeloPreferencia.actualizarPreferencias(datos);

    if (!preferencias) {
        return res.status(404).json({
            exito: false,
            error: 'No se encontraron preferencias para actualizar.',
        });
    }

    const firmaActual = crearFirmaCriterios(preferencias);
    res.json({
        exito: true,
        datos: { ...preferencias, perfil_efectivo: construirPerfilEfectivoCanonico(preferencias) },
        cambio_criterios: firmaAnterior !== firmaActual,
        firma_criterios_evaluacion: firmaActual,
        mensaje: 'Preferencias actualizadas correctamente.',
    });
} catch (err) {
    console.error('[PUT /api/preferencias] Error interno:', err.message, err.stack);
    return res.status(500).json({
        exito: false,
        error: 'Error interno al guardar preferencias.',
    });
}
}

/**
 * POST /api/preferencias/importar-cv/analizar
 * Recibe un archivo Markdown con el CV y lo analiza con DeepSeek para extraer
 * preferencias estructuradas (tecnologías, roles, idioma, zonas, etc.).
 * No guarda nada — solo devuelve la sugerencia para que el usuario confirme.
 */
async function extraerTextoCv(req, res) {
    const { extraerTextoDocumento } = require('../servicios/servicio-extraccion-documento-cv');
    const { responderErrorDocumento } = require('../utils/validacion-documento-cv');
    try {
        const datos = await extraerTextoDocumento(req.file);
        return res.json({ exito: true, datos });
    } catch (error) {
        // No registro el error original: puede contener bytes o texto privados del CV.
        return responderErrorDocumento(res, error.codigo || 'DOCUMENTO_INVALIDO');
    }
}

async function analizarCvMarkdown(req, res) {
    // Multer ya validó que el archivo existe y es .md. Si no, no llega acá.
    const archivo = req.file;

    if (!archivo) {
        return res.status(400).json({
            exito: false,
            codigo: 'CARGA_INVALIDA',
            error: 'No se recibió un archivo Markdown (.md).',
        });
    }

    let contenidoMarkdown;
    try {
        contenidoMarkdown = new TextDecoder('utf-8', { fatal: true }).decode(archivo.buffer);
    } catch {
        return res.status(400).json({ exito: false, codigo: 'CARGA_INVALIDA',
            error: 'El archivo debe contener texto UTF-8 válido.' });
    }

    if (!contenidoMarkdown || contenidoMarkdown.trim().length === 0) {
        return res.status(400).json({
            exito: false,
            codigo: 'CARGA_INVALIDA',
            error: 'El archivo está vacío.',
        });
    }

    if (hayGuardiaActiva()) {
        return res.status(409).json({
            exito: false,
            codigo: 'LIMITE_TANDA_CONCURRENTE',
            error: 'Hay una tanda acotada en curso. Esperá a que finalice antes de analizar el CV.',
        });
    }

    let lock = null;
    try {
        lock = await bloqueo.intentarAdquirirLock(bloqueo.CLAVES.EVALUACION_OFERTAS);
        if (!lock.ok) {
            return res.status(409).json({
                exito: false,
                codigo: 'LIMITE_TANDA_CONCURRENTE',
                error: 'Hay una evaluación o tanda acotada en curso. Esperá a que finalice antes de analizar el CV.',
            });
        }
        // Obtener preferencias actuales para usar el modelo configurado.
        let modeloImportacion = 'deepseek-v4-pro';
        try {
            const prefs = await modeloPreferencia.obtenerPreferencias();
            modeloImportacion = prefs.modelo_ia_importacion || 'deepseek-v4-pro';
        } catch {
            // Si falla la lectura, usar V4 Pro por defecto.
        }

        const promptSistema = construirPromptExtraccionSistema();
        const promptUsuario = construirPromptExtraccionUsuario(contenidoMarkdown);

        // ponytail: uso bytes UTF-8 como cota conservadora, no como tokens exactos.
        // Reservo la salida máxima de 384 Ki tokens (393216) y 4096 para el formato del contexto de 1M.
        if (Buffer.byteLength(promptSistema + promptUsuario, 'utf8') > 1000000 - 393216 - 4096) {
            return res.status(413).json({ exito: false, codigo: 'PRESUPUESTO_DOCUMENTO',
                error: 'El documento completo supera el presupuesto de análisis. Reducí el archivo y volvé a intentar.' });
        }
        const respuestaTexto = await consultarDeepSeek(promptSistema, promptUsuario, modeloImportacion, { importacionCv: true });

        // Quito solo el envoltorio Markdown, sin modificar evidencia dentro del JSON.
        const jsonLimpio = respuestaTexto.trim()
            .replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, '$1');

        let datos;
        try {
            datos = JSON.parse(jsonLimpio);
        } catch {
            return res.status(422).json({ exito: false, codigo: 'JSON_INVALIDO',
                error: 'La respuesta del análisis no es JSON válido. Volvé a intentar.' });
        }

        const valido = validarExtraccionCv(datos, {
            validarTecnologias: validarTecnologiasDetalle,
            validarRoles: validarRolesObjetivoDetalle,
            validarIngles: validarNivelInglesDetalle,
            importancias: IMPORTANCIAS_TECNOLOGIA,
            plataformas: IDS_PLATAFORMAS,
            enums: {
                nivel_experiencia: NIVELES_VALIDOS, modalidad_aceptada: MODALIDADES_VALIDAS,
                disponibilidad: DISPONIBILIDADES_VALIDAS, moneda_salarial: MONEDAS_SALARIALES_VALIDAS,
            },
        });
        if (!valido) {
            return res.status(422).json({ exito: false, codigo: 'CONTRATO_INVALIDO',
                error: 'La extracción del CV contiene datos inválidos. Volvé a intentar.' });
        }
        // Conservo ausencia, null y listas vacías sin inventar valores ni persistir.
        res.json({ exito: true, datos });
    } catch (error) {
        const truncada = error.codigo === 'SALIDA_TRUNCADA';
        const incompleta = error.codigo === 'SALIDA_INCOMPLETA';
        const jsonInvalido = error.codigo === 'JSON_INVALIDO';
        return res.status(truncada || incompleta || jsonInvalido ? 422 : 502).json({
            exito: false,
            codigo: truncada ? 'SALIDA_TRUNCADA' : incompleta ? 'SALIDA_INCOMPLETA' : jsonInvalido ? 'JSON_INVALIDO' : 'PROVEEDOR_NO_DISPONIBLE',
            error: truncada || incompleta ? 'El proveedor devolvió una extracción incompleta. Volvé a intentar.'
                : jsonInvalido ? 'La respuesta del análisis no es JSON válido. Volvé a intentar.'
                    : 'No se pudo consultar el proveedor de análisis. Volvé a intentar.',
        });
    } finally {
        if (lock?.ok) {
            await bloqueo.liberarBloqueoSeguro(lock.client, bloqueo.CLAVES.EVALUACION_OFERTAS);
        }
    }
}

/**
 * Prompt de sistema para extracción de CV.
 */
function construirPromptExtraccionSistema() {
    return `Sos un extractor de perfiles laborales. Tu trabajo es leer un CV en Markdown y devolver datos estructurados en JSON.

Reglas estrictas:
- NO inventes tecnologías que no aparezcan en el CV.
- Si una tecnología aparece en proyectos reales y en producción, nivel "avanzado".
- Si aparece en proyectos reales pero de forma parcial, nivel "medio".
- Si aparece solo como formación, cursada o mención secundaria, nivel "basico" o "medio".
- Si el CV incluye una sección "Perfil estructurado para Busca Empleos AI", usala como fuente prioritaria.
- Si una tecnología aparece como "penalizable" o "no dominada", nivel "ninguno".
- NO confundas Java con JavaScript. Son tecnologías distintas.
- Los aliases técnicos son opcionales: podés omitirlos o usar un array vacío, máximo 20. NO inventes aliases.
- Si hay datos que no podés inferir con certeza, ponelos en "advertencias".
- Si detectás que faltan datos importantes, generá "preguntas" para el usuario.

Devolvé SOLO JSON válido con este formato:
{
  "nombre": string | null,
  "nivel_experiencia": "trainee" | "junior" | "semi-senior" | null,
  "perfil_profesional": string | null,
  "idioma_candidato": string | null,
  "modalidad_aceptada": "cualquiera" | "remoto" | "hibrido" | "presencial" | null,
  "zonas_preferidas": string[],
  "disponibilidad": "full_time" | "part_time" | "freelance" | "a_coordinar" | null,
  "expectativa_salarial_min": number | null,
  "expectativa_salarial_max": number | null,
  "moneda_salarial": "ARS" | "USD" | "NO_FILTRAR" | null,
  "nivel_ingles_detalle": {
    "espanol": string | null,
    "reading": string | null,
    "writing": string | null,
    "speaking": string | null,
    "listening": string | null,
    "regla": string | null
  },
  "tecnologias_detalle": [
    {
      "nombre": string,
      "nivel": "ninguno" | "basico" | "medio" | "avanzado",
      "categoria": "frontend" | "backend" | "base_de_datos" | "lenguaje" | "testing" | "herramienta" | "metodologia" | "cloud" | "mobile" | "otro",
      "importancia": "principal" | "secundaria" | "penalizable" | "no_prioritaria",
      "aliases": string[],
      "evidencia": string
    }
  ],
  "roles_objetivo_detalle": [
    {
      "rol": string,
      "prioridad": "alta" | "media" | "baja",
      "aliases": string[],
      "evidencia": string
    }
  ],
  "terminos_busqueda": string[],
  "reglas_exclusion": string[],
  "keywords_positivas": string[],
  "keywords_negativas": string[],
  "plataformas_preferidas": string[],
  "plataformas_excluidas": string[],
  "preguntas": [
    {
      "campo": string,
      "pregunta": string,
      "motivo": string,
      "sugerencia": string | null
    }
  ],
  "preguntas_perfil_pendientes": [
    {
      "campo": string,
      "pregunta": string,
      "motivo": string,
      "sugerencia": string | null
    }
  ],
  "advertencias": string[]
}`;
}

/**
 * Prompt de usuario con el contenido del CV.
 */
function construirPromptExtraccionUsuario(contenidoMarkdown) {
    return `Analizá este CV en Markdown y extraé los datos estructurados.

CV:
"""${contenidoMarkdown}"""`;
}

module.exports = {
    obtenerPreferencias,
    actualizarPreferencias,
    analizarCvMarkdown,
    extraerTextoCv,
    NIVELES_VALIDOS,
    MODALIDADES_VALIDAS,
    ZONAS_VALIDAS,
    MODELOS_IA_VALIDOS,
};
