import { HttpErrorResponse, HttpRequest, HttpResponse } from '@angular/common/http';
import { defer, map, NEVER, of, switchMap, throwError, timer } from 'rxjs';
import { Oferta } from '../src/app/modelos/oferta.model';
import { crearHttpDetalle, crearOfertasDetalle } from './detalle-fixture';

export const FECHA_TABLA = '2026-10-19T12:00:00.000Z';

export function crearOfertasTabla(issue122 = false, gruposAprobadas = false): Oferta[] {
    const base = crearOfertasDetalle('aprobada')[0];
    if (gruposAprobadas) {
        const pendiente: Oferta = { ...base, estado_evaluacion: 'pendiente', situacion_evaluacion: 'por_confirmar',
            fecha_extraccion: FECHA_TABLA, fecha_ultima_extraccion: FECHA_TABLA, porcentaje_match: 83 };
        const bajo: Oferta = { ...pendiente, estado_evaluacion: 'rechazada', situacion_evaluacion: 'bajo_umbral', porcentaje_match: 34 };
        return [
            { ...pendiente, id: 1601, titulo: 'Angular #1601', plataforma: 'linkedin', descripcion: null },
            { ...pendiente, id: 1602, titulo: 'Angular #1602', plataforma: 'computrabajo', descripcion: '' },
            { ...pendiente, id: 1603, titulo: 'Soporte #1603', plataforma: 'linkedin', descripcion: 'Extracto guardado: Ángular…' },
            { ...bajo, id: 1604, titulo: 'Angular #1604', plataforma: 'linkedin', razon_evaluacion: 'Angular confinado a la razón' },
        ];
    }
    const aprobadas = Array.from({ length: 45 }, (_, indice): Oferta => ({
        ...structuredClone(base), id: 1001 + indice,
        titulo: `Angular junior ${String(indice + 1).padStart(2, '0')}`,
        empresa: indice === 0 ? 'Tecnología del Río' : 'Laboratorio del Sur',
        ubicacion: indice === 0 ? 'Córdoba, Argentina' : 'Buenos Aires, Argentina',
        plataforma: indice % 2 ? 'computrabajo' : 'linkedin', porcentaje_match: 90 - indice,
        fecha_extraccion: '2026-10-18T12:00:00.000Z', fecha_ultima_extraccion: FECHA_TABLA,
        fecha_publicacion: '2026-10-17T12:00:00.000Z', prioridad_ia: indice === 0,
        ...(issue122 && indice === 0 ? {
            fecha_extraccion: '2026-09-09T12:00:00.000Z', fecha_ultima_extraccion: '2026-10-18T12:00:00.000Z',
            estado_evaluacion: 'pendiente', situacion_evaluacion: 'por_confirmar',
            fecha_evaluacion: '2026-09-10T12:00:00.000Z', vigencia_evaluacion: 'anterior',
            razon_evaluacion: 'Evaluación sintética anterior: falta confirmar el horario.',
            estado_postulacion: 'cv_enviado', fecha_postulacion: '2026-09-11',
            nota_postulacion: 'Seguimiento sintético: pendiente de respuesta.',
        } : {}),
    }));
    const estados = ['rechazada', 'pendiente', 'error', 'reevaluacion-fallida', 'desactualizada', 'historica', 'postulada', 'textos-largos'];
    return [...aprobadas, ...estados.map((estado, indice): Oferta => ({
        ...crearOfertasDetalle(estado)[0], id: 2001 + indice,
        titulo: estado === 'textos-largos' ? crearOfertasDetalle(estado)[0].titulo : `Caso ${estado}`,
        fecha_extraccion: '2026-10-18T12:00:00.000Z', fecha_ultima_extraccion: FECHA_TABLA,
    })), { ...base, id: 3001, titulo: 'Caso descartada', estado_postulacion: 'descartada' },
    { ...base, id: 3002, titulo: 'Caso en proceso', estado_postulacion: 'en_proceso' },
    { ...base, id: 3003, titulo: 'Caso sin compatibilidad', porcentaje_match: null }];
}

export function crearHttpTabla(ofertas: Oferta[], parametros: URLSearchParams) {
    const base = crearOfertasDetalle('aprobada')[0];
    const caso = (id: number, titulo: string, cambios: Partial<Oferta>): Oferta => ({
        ...base, id, titulo, fecha_extraccion: FECHA_TABLA, fecha_ultima_extraccion: FECHA_TABLA,
        ultimo_intento_evaluacion: null, ...cambios,
    });
    const aprobada = caso(1801, 'Angular · 25', { situacion_evaluacion: 'aprobada', porcentaje_match: 25,
        ultimo_intento_evaluacion: 'fallo_tecnico', evaluacion_error_mensaje: 'Tiempo de espera sintético' });
    const guardadas = parametros.has('contrato213') ? [
        caso(901, 'QA Automation Junior', { situacion_evaluacion: 'aprobada', estado_evaluacion: 'aprobada', porcentaje_match: 25,
            plataforma: 'linkedin', empresa: 'Nexo Pruebas', ubicacion: 'Remoto · Argentina',
            ultimo_intento_evaluacion: 'fallo_tecnico', evaluacion_error_mensaje: 'Timeout sintético #213',
            fecha_extraccion: '2026-10-18T12:00:00.000Z', fecha_ultima_extraccion: FECHA_TABLA, fecha_publicacion: '2026-10-17T12:00:00.000Z' }),
        caso(902, parametros.has('fixtureAmbito') ? 'Desarrollador Backend' : 'Desarrollador Backend QA', {
            situacion_evaluacion: 'rechazada', estado_evaluacion: 'rechazada', porcentaje_match: 90,
            plataforma: parametros.has('fixtureAmbito') ? 'linkedin' : 'computrabajo',
            empresa: 'Prisma Gestión', ubicacion: 'Buenos Aires, Argentina',
            explicacion_evaluacion: null, ultimo_intento_evaluacion: 'aviso_insuficiente' }),
        caso(903, 'Soporte de Aplicaciones Junior', { situacion_evaluacion: 'aprobada', estado_evaluacion: 'aprobada', porcentaje_match: 72,
            plataforma: 'linkedin', empresa: 'Mesa Delta', ubicacion: 'Córdoba, Argentina',
            ultimo_intento_evaluacion: null }),
        caso(904, 'Analista QA sin veredicto', { situacion_evaluacion: 'sin_evaluar', estado_evaluacion: 'pendiente', porcentaje_match: null,
            plataforma: 'linkedin', empresa: 'Taller Lógico', ubicacion: 'Remoto',
            ultimo_intento_evaluacion: 'fallo_tecnico', evaluacion_error_mensaje: 'Fallo de red sintético #213' }),
        caso(905, 'Aviso insuficiente sin fallo', { situacion_evaluacion: 'sin_evaluar', estado_evaluacion: 'pendiente', porcentaje_match: null,
            plataforma: 'linkedin', empresa: 'Estudio Array', ubicacion: 'Buenos Aires, Argentina',
            ultimo_intento_evaluacion: 'aviso_insuficiente' }),
        ...(parametros.has('fixtureAmbito') ? [
            caso(906, 'QA Postulada LinkedIn', { situacion_evaluacion: 'aprobada', estado_evaluacion: 'aprobada', porcentaje_match: 80,
                plataforma: 'linkedin', estado_postulacion: 'cv_enviado', empresa: 'Red Sur', ubicacion: 'Remoto' }),
            caso(907, 'QA Adzuna Otra Plataforma', { situacion_evaluacion: 'aprobada', estado_evaluacion: 'aprobada', porcentaje_match: 68,
                plataforma: 'adzuna', estado_postulacion: 'no_postulado', empresa: 'Adzuna Demo', ubicacion: 'Remoto' }),
        ] : []),
    ] : parametros.has('issue180') ? [aprobada, { ...aprobada },
        caso(1802, 'Angular · 90', { situacion_evaluacion: 'rechazada', estado_evaluacion: 'rechazada', porcentaje_match: 90,
            explicacion_evaluacion: null, ultimo_intento_evaluacion: 'aviso_insuficiente', plataforma: 'computrabajo' }),
        caso(1803, 'Rechazo histórico', { situacion_evaluacion: 'bajo_umbral', estado_evaluacion: 'rechazada', porcentaje_match: 34 }),
        caso(1804, 'Duda histórica', { situacion_evaluacion: 'por_confirmar', estado_evaluacion: 'pendiente' }),
        caso(1805, 'Legado', { situacion_evaluacion: 'legado' }),
        caso(1806, 'Aviso insuficiente', { situacion_evaluacion: 'sin_evaluar', estado_evaluacion: 'pendiente', porcentaje_match: null,
            ultimo_intento_evaluacion: 'aviso_insuficiente' }),
        caso(1807, 'Fallo antiguo', { situacion_evaluacion: 'sin_evaluar', estado_evaluacion: 'pendiente', porcentaje_match: null,
            fecha_extraccion: '2025-01-01', fecha_ultima_extraccion: null, ultimo_intento_evaluacion: 'fallo_tecnico' }),
        caso(1808, 'Fallo sin fecha', { situacion_evaluacion: 'sin_evaluar', estado_evaluacion: 'pendiente', porcentaje_match: null,
            fecha_extraccion: '', fecha_ultima_extraccion: null, ultimo_intento_evaluacion: 'fallo_tecnico' }),
        caso(1809, 'Postulada', { situacion_evaluacion: 'aprobada', estado_postulacion: 'cv_enviado' }),
        caso(1810, 'Otro fallo reciente', { situacion_evaluacion: 'sin_evaluar', estado_evaluacion: 'pendiente', porcentaje_match: null,
            ultimo_intento_evaluacion: 'fallo_tecnico' }),
    ] : structuredClone(ofertas);
    let detalle = crearHttpDetalle(guardadas, parametros);
    let intentoBulk = 0;
    let sincronizaciones = 0;
    const lectura = parametros.get('lecturaFallos');
    const falloLectura = () => throwError(() => new HttpErrorResponse({ status: 503, error: { error: 'Lectura sintética no disponible' } }));
    const responder = (solicitud: HttpRequest<unknown>, ruta: string) => {
        if (solicitud.method === 'GET' && ruta === '/ofertas/sincronizacion') {
            sincronizaciones++;
            if (sincronizaciones === 2 && lectura === 'cancelada') return NEVER;
            if (sincronizaciones === 2 && lectura === 'fallida') return falloLectura();
            if (sincronizaciones === 3 && lectura === 'fallida') return falloLectura();
            if (sincronizaciones === 2 && parametros.has('refrescoPuntaje')) {
                guardadas.find(oferta => oferta.id === 1001)!.porcentaje_match = 65;
                detalle = crearHttpDetalle(guardadas, parametros);
            }
        }
        if (solicitud.method === 'GET' && ruta === '/ofertas' && lectura === 'fallida' && sincronizaciones === 2) {
            return falloLectura();
        }
        if (ruta !== '/ofertas/bulk/postulacion') {
            const respuesta = detalle(solicitud, ruta);
            if (lectura && sincronizaciones >= 3 && solicitud.method === 'GET' && ['/ofertas', '/ofertas/sincronizacion'].includes(ruta)) {
                return respuesta?.pipe(map(evento => {
                    if (evento instanceof HttpResponse && evento.body && 'datos' in evento.body && Array.isArray(evento.body.datos)) {
                        const recuperada = evento.body.datos.find((oferta: Oferta) => oferta.id === 2003);
                        if (recuperada) Object.assign(recuperada, { ultimo_intento_evaluacion: null, evaluacion_error_mensaje: null });
                    }
                    return evento;
                }));
            }
            return respuesta;
        }
        const cuerpo = solicitud.body as { ids: number[]; estado_postulacion: Oferta['estado_postulacion'] };
        const intento = ++intentoBulk;
        return timer(150).pipe(switchMap(() => defer(() => {
            if (parametros.get('errorBulk') === '1' && intento === 1) return throwError(() => new HttpErrorResponse({
                status: 503, error: { error: 'Guardado masivo sintético fallido' },
            }));
            if (solicitud.method !== 'PATCH' || !cuerpo.ids.length || !cuerpo.ids.every(id => guardadas.some(o => o.id === id))) {
                return throwError(() => new Error('IDs masivos inválidos en el fixture'));
            }
            guardadas.filter(o => cuerpo.ids.includes(o.id)).forEach(o => o.estado_postulacion = cuerpo.estado_postulacion);
            detalle = crearHttpDetalle(guardadas, parametros);
            return of(new HttpResponse({ body: { exito: true, datos: { actualizadas: cuerpo.ids.length } } }));
        })));
    };
    return Object.assign(responder, {
        recortar: () => {
            guardadas.splice(15);
            detalle = crearHttpDetalle(guardadas, parametros);
        },
    });
}
