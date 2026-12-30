const { UMBRAL_MATCH_MINIMO } = require('./parser-respuesta-ia');

const REEVALUACION_SOLICITADA = 'REEVALUACION_SOLICITADA';
const AVISO_INSUFICIENTE = 'AVISO_INSUFICIENTE';
const PERFIL_POR_CONFIRMAR = 'PERFIL_POR_CONFIRMAR';

const tieneTexto = valor => typeof valor === 'string' && Boolean(valor.trim());

function obtenerUltimoIntentoEvaluacion(oferta) {
    const mensaje = tieneTexto(oferta.evaluacion_error_mensaje) ? oferta.evaluacion_error_mensaje.trim() : null;
    if (!mensaje) return null;
    if (mensaje === REEVALUACION_SOLICITADA) return 'reevaluacion_solicitada';
    if (mensaje === AVISO_INSUFICIENTE) return 'aviso_insuficiente';
    if (mensaje === PERFIL_POR_CONFIRMAR) return 'perfil_por_confirmar';
    return 'fallo_tecnico';
}

// Reconozco el contrato anterior de guardado sin inventar un desglose ni reclasificar la fila.
function tieneVeredictoFirmadoSinDesglose(oferta) {
    const { estado_evaluacion, porcentaje_match, explicacion_evaluacion, firma_criterios_evaluacion,
        fecha_evaluacion, razon_evaluacion, evaluacion_error_mensaje } = oferta;
    return ['aprobada', 'rechazada'].includes(estado_evaluacion) && explicacion_evaluacion == null
        && typeof firma_criterios_evaluacion === 'string' && /^[a-f0-9]{64}$/.test(firma_criterios_evaluacion)
        && Boolean(fecha_evaluacion) && Number.isFinite(new Date(fecha_evaluacion).getTime())
        && Number.isInteger(porcentaje_match) && porcentaje_match >= 0 && porcentaje_match <= 100
        && tieneTexto(razon_evaluacion) && razon_evaluacion !== evaluacion_error_mensaje
        && obtenerUltimoIntentoEvaluacion(oferta) !== 'reevaluacion_solicitada';
}

/** Proyecto lo que quedó persistido sin volver a evaluar la oferta ni llenar evidencia ausente. */
function obtenerSituacionEvaluacion(oferta) {
    const { estado_evaluacion: estado, porcentaje_match: porcentaje, explicacion_evaluacion: explicacion,
        fecha_evaluacion: fecha, razon_evaluacion: razon, firma_criterios_evaluacion: firma } = oferta;
    const intento = obtenerUltimoIntentoEvaluacion(oferta);
    const pendiente = estado === 'pendiente' || !estado;
    if (pendiente && (intento === 'reevaluacion_solicitada' || (intento === 'fallo_tecnico' && razon === oferta.evaluacion_error_mensaje))) {
        return 'sin_evaluar';
    }
    // Reconozco el diagnóstico estructurado anterior, no una ausencia inferida de la razón o del score.
    if (pendiente && porcentaje == null && !tieneTexto(oferta.descripcion) && Array.isArray(explicacion?.por_confirmar) && explicacion.por_confirmar.some(item =>
        item?.requisito === 'Descripción de la oferta' && item.tipo === 'desconocido'
        && item.explicacion === 'Necesito la descripción para evaluar requisitos; el título no basta.')) {
        return 'sin_evaluar';
    }
    const porcentajeValido = Number.isInteger(porcentaje) && porcentaje >= 0 && porcentaje <= 100;
    if (tieneTexto(firma) && fecha && tieneTexto(razon) && intento !== 'reevaluacion_solicitada' && razon !== oferta.evaluacion_error_mensaje) {
        if (estado === 'pendiente' && (porcentajeValido || porcentaje == null)
            && Array.isArray(explicacion?.por_confirmar) && explicacion.por_confirmar.some(item => tieneTexto(item?.requisito))) {
            return 'por_confirmar';
        }
        // La marca proviene del guardado de una decisión validada, no del score histórico.
        if (porcentajeValido && explicacion?.decision_binaria === true && ['aprobada', 'rechazada'].includes(estado)) return estado;
        if (!Array.isArray(explicacion?.exclusiones) || explicacion.desglose_disponible === false) return 'legado';
        if (estado === 'aprobada' && porcentajeValido && porcentaje >= UMBRAL_MATCH_MINIMO) return 'aprobada';
        if (estado === 'rechazada' && porcentajeValido) {
            const exclusiones = explicacion.exclusiones.filter(item => item?.tipo === 'obligatorio');
            if (exclusiones.some(item => tieneTexto(item.evidencia_oferta) && tieneTexto(item.evidencia_perfil))) return 'rechazada';
            if (exclusiones.length) return 'legado';
            if (porcentaje < UMBRAL_MATCH_MINIMO) return 'bajo_umbral';
        }
    }
    return !pendiente || firma || porcentaje != null ? 'legado' : 'sin_evaluar';
}

module.exports = { REEVALUACION_SOLICITADA, AVISO_INSUFICIENTE, PERFIL_POR_CONFIRMAR, obtenerSituacionEvaluacion, obtenerUltimoIntentoEvaluacion, tieneVeredictoFirmadoSinDesglose };
