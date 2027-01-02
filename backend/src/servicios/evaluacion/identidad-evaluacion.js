// Identifico entradas efectivas, no toda la configuración ni metadatos visuales.
const { createHash } = require('crypto');
const { obtenerSituacionEvaluacion, obtenerUltimoIntentoEvaluacion, tieneVeredictoFirmadoSinDesglose } = require('./situacion-evaluacion');
const { CONFIGURACION_DECISION, DEEPSEEK_MODELO, normalizarModeloDeepSeek } = require('../../config/deepseek');
const { evaluarReglasExclusion } = require('./reglas-exclusion');
const { VERSION_PRIORIDAD_IA } = require('./detector-prioridad-ia');
const { ordenarObjeto, construirInstruccionesDesdePreferencias, construirPromptEvaluacion, INSTRUCCIONES_CONTRATO_COMPACTO,
    INSTRUCCIONES_DECISION_EVIDENCIA } = require('./entradas-evaluacion');

// Incremento esta versión cuando cambia el contrato de reglas, semántica o del parser.
const VERSION_COMPACTA_HISTORICA = 'evaluacion-v33';
const VERSION_EVIDENCIA_HISTORICA = 'evaluacion-v34';
const VERSION_COMPACTA_V35_HISTORICA = 'evaluacion-v35';
const VERSION_CONTRATO_EVALUACION = 'evaluacion-v36';

const VERSIONES_COMPACTAS = [
    VERSION_COMPACTA_HISTORICA,
    VERSION_EVIDENCIA_HISTORICA,
    VERSION_COMPACTA_V35_HISTORICA,
    VERSION_CONTRATO_EVALUACION,
];
const VERSIONES_POR_EVIDENCIA = [
    VERSION_EVIDENCIA_HISTORICA,
    VERSION_COMPACTA_V35_HISTORICA,
    VERSION_CONTRATO_EVALUACION,
];

function serializarCanonico(valor) {
    return JSON.stringify(ordenarObjeto(valor));
}

function crearHash(valor) {
    return createHash('sha256').update(serializarCanonico(valor)).digest('hex');
}

function construirCriteriosEvaluacion(prefs = {}, opciones = {}) {
    const version = opciones.version || VERSION_CONTRATO_EVALUACION;
    const compacto = VERSIONES_COMPACTAS.includes(version);
    const porEvidenciaHistorica = version === VERSION_EVIDENCIA_HISTORICA;
    const instrucciones = opciones.instrucciones
        ? (compacto ? `${opciones.instrucciones}\n\n${INSTRUCCIONES_CONTRATO_COMPACTO}` : opciones.instrucciones)
        : construirInstruccionesDesdePreferencias(prefs, { compacto });
    return {
        mensaje_sistema: porEvidenciaHistorica ? `${instrucciones}\n\n${INSTRUCCIONES_DECISION_EVIDENCIA}` : instrucciones,
        modelo: normalizarModeloDeepSeek(opciones.modelo || prefs.modelo_ia_evaluacion || prefs.modelo_ia || DEEPSEEK_MODELO),
        proveedor: CONFIGURACION_DECISION,
        // La defensa geográfica utiliza preferencias aun con instrucciones explícitas.
        zonas_defensa: prefs.zonas_preferidas || [],
        version,
        version_prioridad_ia: VERSION_PRIORIDAD_IA,
    };
}

function construirEntradaOferta(oferta, version = VERSION_CONTRATO_EVALUACION, observaciones) {
    const crudos = oferta.datos_crudos && typeof oferta.datos_crudos === 'object' ? oferta.datos_crudos : {};
    // Estas son las fuentes textuales utilizadas por las exclusiones contextuales.
    const datosCrudos = Object.fromEntries(['description', 'descriptionHtml', 'jobDescription', 'job_description', 'requirements', 'requisitos']
        .map(campo => [campo, crudos[campo] || '']));
    return {
        mensaje_usuario: construirPromptEvaluacion(oferta, {
            compacto: VERSIONES_COMPACTAS.includes(version),
            porEvidencia: VERSIONES_POR_EVIDENCIA.includes(version),
            observaciones,
        }),
        datos_crudos: datosCrudos,
        modalidad_metadatos: crudos.normalizacion_modalidad?.metadatos ?? oferta.modalidad ?? null,
        version,
    };
}

function crearFirmaCriterios(prefs = {}, opciones = {}) {
    return crearHash(construirCriteriosEvaluacion(prefs, opciones));
}

function construirIdentidadEvaluacion(oferta, prefs = {}, opciones = {}) {
    const criterios = construirCriteriosEvaluacion(prefs, opciones);
    const observaciones = VERSIONES_POR_EVIDENCIA.includes(criterios.version) ? evaluarReglasExclusion(oferta, prefs) : null;
    const entradaOferta = construirEntradaOferta(oferta, criterios.version, observaciones);
    return {
        conflictos: observaciones?.explicacion?.por_confirmar || [],
        criterios,
        oferta: entradaOferta,
        hash_oferta: crearHash(entradaOferta),
        firma_criterios_evaluacion: crearHash(criterios),
    };
}

/** Comparo la firma del resultado conservado, no la del último intento. */
function obtenerVigenciaEvaluacion(oferta, firmaActual) {
    if (!firmaActual || !oferta.firma_criterios_evaluacion) return 'desconocida';
    const situacion = obtenerSituacionEvaluacion(oferta);
    const respuestaCompatible = !oferta.evaluacion_error_mensaje && ['aprobada', 'rechazada'].includes(oferta.estado_evaluacion);
    const diagnosticoConVeredicto = ['aviso_insuficiente', 'perfil_por_confirmar'].includes(obtenerUltimoIntentoEvaluacion(oferta))
        && tieneVeredictoFirmadoSinDesglose(oferta);
    if (!respuestaCompatible && !diagnosticoConVeredicto && ['legado', 'sin_evaluar'].includes(situacion)) return 'desconocida';
    return oferta.firma_criterios_evaluacion === firmaActual ? 'actual' : 'anterior';
}

module.exports = { VERSION_CONTRATO_EVALUACION, VERSION_COMPACTA_V35_HISTORICA, VERSION_EVIDENCIA_HISTORICA, VERSION_COMPACTA_HISTORICA,
    serializarCanonico, crearHash, construirCriteriosEvaluacion,
    construirEntradaOferta, construirIdentidadEvaluacion, crearFirmaCriterios, obtenerVigenciaEvaluacion };
