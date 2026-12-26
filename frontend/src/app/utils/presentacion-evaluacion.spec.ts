import { Oferta } from '../modelos/oferta.model';
import { etiquetaEvaluacion, ultimoIntento } from './presentacion-evaluacion';

describe('Presentación de evaluación #180', () => {
    it('respeta decisiones explícitas aunque el porcentaje o el último intento no coincidan', () => {
        const casos: [Partial<Oferta>, string][] = [
            [{ situacion_evaluacion: 'aprobada', porcentaje_match: 25, ultimo_intento_evaluacion: 'fallo_tecnico' }, 'Aprobada'],
            [{ situacion_evaluacion: 'rechazada', porcentaje_match: 90, ultimo_intento_evaluacion: 'aviso_insuficiente' }, 'Rechazada'],
            [{ situacion_evaluacion: 'bajo_umbral', porcentaje_match: 34 }, 'Rechazada'],
            [{ situacion_evaluacion: 'por_confirmar', porcentaje_match: 85 }, 'Sin evaluar'],
            [{ situacion_evaluacion: 'legado', estado_evaluacion: 'aprobada', porcentaje_match: 90 }, 'Sin evaluar'],
            [{ situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'aviso_insuficiente' }, 'Sin evaluar'],
            [{ situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'fallo_tecnico' }, 'Fallo técnico'],
            [{ estado_evaluacion: 'aprobada', firma_criterios_evaluacion: 'anterior', razon_evaluacion: 'Texto anterior', porcentaje_match: 90 }, 'Sin evaluar'],
        ];
        for (const [oferta, etiqueta] of casos) {
            expect(etiquetaEvaluacion(oferta as Oferta)).withContext(JSON.stringify(oferta)).toBe(etiqueta);
        }
        expect(ultimoIntento({ evaluacion_error_mensaje: 'Texto anterior' } as Oferta)).toBeNull();
    });
});
