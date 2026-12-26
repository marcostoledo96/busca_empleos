import { Oferta, UltimoIntentoEvaluacion } from '../modelos/oferta.model';

export function ultimoIntento(oferta: Oferta): UltimoIntentoEvaluacion | null {
    return oferta.ultimo_intento_evaluacion ?? null;
}

export function decisionLaboral(oferta: Oferta): 'aprobada' | 'rechazada' | null {
    switch (oferta.situacion_evaluacion) {
        case 'aprobada': return 'aprobada';
        case 'rechazada':
        case 'bajo_umbral': return 'rechazada';
        default: return null;
    }
}

export function compatibilidadVisible(oferta: Oferta): boolean {
    const porcentaje = oferta.porcentaje_match;
    return typeof porcentaje === 'number' && Number.isFinite(porcentaje) && porcentaje >= 0 && porcentaje <= 100
        && decisionLaboral(oferta) !== null;
}

export function estadoEtiqueta(oferta: Oferta): 'aprobada' | 'rechazada' | 'error' | 'pendiente' {
    return decisionLaboral(oferta) ?? (ultimoIntento(oferta) === 'fallo_tecnico' ? 'error' : 'pendiente');
}

export function etiquetaEvaluacion(oferta: Oferta): string {
    switch (estadoEtiqueta(oferta)) {
        case 'aprobada': return 'Aprobada';
        case 'rechazada': return 'Rechazada';
        case 'error': return 'Fallo técnico';
        case 'pendiente': return 'Sin evaluar';
    }
}
