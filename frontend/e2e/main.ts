import { Component, signal, viewChild } from '@angular/core';
import { provideRouter } from '@angular/router';
import { Auth } from '@angular/fire/auth';
import { App } from '../src/app/app';
import { routes } from '../src/app/app.routes';
import { AuthService } from '../src/app/servicios/auth.service';
import { bootstrapApplication } from '@angular/platform-browser';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { HttpErrorResponse, HttpInterceptorFn, HttpResponse, provideHttpClient, withInterceptors } from '@angular/common/http';
import { providePrimeNG } from 'primeng/config';
import Aura from '@primeng/themes/aura';
import { map, NEVER, Observable, of, throwError } from 'rxjs';
import { Dashboard } from '../src/app/paginas/dashboard/dashboard';
import { DemoService } from '../src/app/servicios/demo.service';
import { PersistenciaDashboardService } from '../src/app/servicios/persistencia-dashboard.service';
import { OFERTAS_DEMO } from '../src/app/datos/ofertas-demo';
import { ResumenBusqueda, ResultadoFuente } from '../src/app/modelos/respuesta-api.model';
import { crearOfertasDetalle, crearHttpDetalle } from './detalle-fixture';
import { crearOfertasTabla, crearHttpTabla } from './tabla-fixture';
import { crearHttpIssue58 } from './fixtures/issue-58';
import { fixtureHttpPreferencias } from './preferencias-fixture';

// Aíslo el fixture: no inicializo Firebase, no guardo datos ni uso el interceptor productivo.
const parametros = new URLSearchParams(location.search);
const mesa = parametros.has('mesa');
const visual = mesa && parametros.has('visual');
const rutasMesa = mesa && parametros.has('rutas');
const authLogin = mesa && rutasMesa ? parametros.get('authLogin') : null;
const demoraAuth = Math.max(0, Number(parametros.get('demoraAuth') || 0));
const escenario = parametros.get('estado') || 'parcial';
const detalle = parametros.get('detalle');
const tabla = parametros.has('tabla');
const issue58 = parametros.get('issue58');
const httpIssue58 = issue58 ? crearHttpIssue58(issue58) : null;
const llamadas = signal<string[]>([]);
const cuerpos = signal<{ metodo: string; ruta: string; cuerpo: unknown }[]>([]);
const ofertas = tabla ? crearOfertasTabla(parametros.get('issue122') === '1', parametros.has('gruposAprobadas'))
    : detalle ? crearOfertasDetalle(detalle)
        : escenario === 'vacio' ? [] : structuredClone(OFERTAS_DEMO).map(oferta => ({
            ...oferta,
            situacion_evaluacion: oferta.estado_evaluacion === 'pendiente' ? 'sin_evaluar' as const : oferta.estado_evaluacion,
            ultimo_intento_evaluacion: null,
        }));
const httpTabla = tabla ? crearHttpTabla(ofertas, parametros) : null;
const httpDetalle = httpTabla ?? (detalle ? crearHttpDetalle(ofertas, parametros) : null);
let bloqueGuardado = ofertas;
let evaluacionIniciada = false;
let cicloIniciado = false;
const casoCiclo = parametros.get('ciclo');
const cicloId = 'ciclo-sintetico';
let consultasCiclo = 0;

function progresoCicloSintetico() {
    const activo = sessionStorage.getItem('fixture-ciclo') === cicloId;
    const fase = activo ? consultasCiclo++ : 0;
    const faseGuardada = sessionStorage.getItem('fixture-ciclo-fase');
    const scrapeando = activo && fase === 0 && !faseGuardada;
    const preparando = activo && fase === 1 && !faseGuardada;
    if (casoCiclo === 'reinicio' && fase >= 4) return { activo: false, porcentaje: 0, pasos: [] };
    const terminal = activo && (faseGuardada === 'terminado' || (fase >= 3
        && ['exito', 'parcial', 'cero', 'error', 'cancelado', 'bloqueado'].includes(casoCiclo ?? '')));
    const avanzado = casoCiclo === 'activo' && (fase >= 3 || faseGuardada === 'ia-avanzada');
    if (terminal || (activo && fase >= 2)) {
        sessionStorage.setItem('fixture-ciclo-fase', terminal ? 'terminado' : avanzado ? 'ia-avanzada' : 'ia');
    }
    const estado = casoCiclo === 'error' || casoCiclo === 'bloqueado' ? 'error'
        : ['parcial', 'cancelado'].includes(casoCiclo ?? '') ? 'parcial'
            : casoCiclo === 'cero' ? 'sin_resultados' : 'completada';
    const iaFinalizada = casoCiclo === 'exito' || casoCiclo === 'cero' || casoCiclo === 'parcial';
    const pasos = [
        { nombre: 'linkedin', label: 'LinkedIn', estado: scrapeando ? 'procesando' : casoCiclo === 'error' ? 'error' : 'completada',
            extraidas: casoCiclo === 'cero' || casoCiclo === 'error' ? 0 : 3 },
        { nombre: 'computrabajo', label: 'Computrabajo', estado: scrapeando ? 'pendiente'
            : casoCiclo === 'error' || casoCiclo === 'parcial' ? 'error' : 'completada', extraidas: 0 },
        { nombre: 'guardado', label: 'Guardando en BD', estado: scrapeando ? 'pendiente' : 'completada',
            extraidas: casoCiclo === 'cero' || casoCiclo === 'error' ? 0 : 3 },
        { nombre: 'evaluacion', label: 'Evaluación IA', estado: scrapeando ? 'pendiente'
            : !terminal ? 'procesando' : iaFinalizada ? 'completada' : 'error', extraidas: 0 },
    ];
    const errores = ['exito', 'parcial', 'cancelado'].includes(casoCiclo ?? '') ? 0 : 2;
    const resultados = { aprobadas: 3, rechazadas: 4 - errores, avisosInsuficientes: 1, supersedidas: 0 };
    const evaluacion = scrapeando || preparando || casoCiclo === 'bloqueado' || (!terminal && casoCiclo === 'cero') ? null
        : terminal && casoCiclo === 'cero' ? { estado: 'completado', total: 0, procesadas: 0, porcentaje: 0, errores: 0,
            resultados: { aprobadas: 0, rechazadas: 0, avisosInsuficientes: 0, supersedidas: 0 } }
        : terminal && iaFinalizada ? { estado: 'completado', total: 40, procesadas: 40, porcentaje: 100, errores: 0,
            resultados: { aprobadas: 19, rechazadas: 19, avisosInsuficientes: 1, supersedidas: 1 } }
        : avanzado ? { estado: 'activo', total: 40, procesadas: 16, porcentaje: 40, errores: 2,
            resultados: { aprobadas: 7, rechazadas: 5, avisosInsuficientes: 1, supersedidas: 1 } }
        : { estado: terminal ? casoCiclo : 'activo', total: 40, procesadas: 8,
            porcentaje: casoCiclo === 'inconsistente' ? 25 : 20, errores, resultados };
    return activo ? { cicloId: casoCiclo === 'reemplazado' && fase >= 4 ? 'otro-ciclo' : cicloId,
        activo: !terminal, ...(terminal && { estado }), porcentaje: scrapeando ? 40 : terminal ? 100 : 85, pasos, evaluacion }
        : { activo: false, porcentaje: 0, pasos: [] };
}
const esContrato213 = parametros.has('contrato213') || parametros.has('fuentes213');
const configuracion: ResumenBusqueda[] = (esContrato213
    ? ['computrabajo', 'linkedin', 'indeed', 'bumeran', 'jooble']
    : ['linkedin', 'getonbrd', 'jooble']
).map(plataforma => ({
    plataforma,
    nombre: plataforma === 'getonbrd' ? 'GetOnBrd'
        : plataforma === 'computrabajo' ? 'Computrabajo'
        : plataforma === 'linkedin' ? 'LinkedIn'
        : plataforma === 'indeed' ? 'Indeed'
        : plataforma === 'bumeran' ? 'Bumeran'
        : plataforma === 'jooble' ? 'Jooble'
        : plataforma,
    habilitada: esContrato213 ? plataforma !== 'jooble' : true,
    ejecutable: plataforma !== 'jooble',
    terminos: ['desarrollador junior', 'QA trainee'],
    ubicacion: ['Argentina'],
    ventanaDias: esContrato213 && plataforma === 'linkedin' ? 14 : 30,
    maxResultados: esContrato213 ? (plataforma === 'computrabajo' ? 15 : 20) : 40,
    filtros: { nivel: 'junior' },
    advertencias: plataforma === 'jooble'
        ? [esContrato213 ? 'Desactivado temporalmente: sin cobertura verificada para Argentina.' : 'Falta la clave del proveedor; no puedo ejecutar esta fuente.']
        : [],
    origen: { terminos: 'preferencias', ubicacion: 'preferencias' },
}));
const fuentes: ResultadoFuente[] = [{
    plataforma: 'linkedin', nombre: 'LinkedIn', estado: escenario === 'completado' ? 'completada' : 'parcial',
    nuevas: 3, actualizadas: 2, totalCrudos: 8, totalElegibles: 5,
    motivoFinalizacion: 'Límite de peticiones alcanzado',
    errores: escenario === 'completado' ? [] : [{ tipo: 'proveedor', codigoHttp: 429, mensaje: 'Cuota del proveedor agotada' }],
}];
const resultado = { estado: fuentes[0].estado, estadoScraping: fuentes[0].estado,
    estadoEvaluacion: 'completada', fuentes, configuracion };
const progresoEvaluacion = () => ({ activo: escenario === 'cargando',
    estado: escenario === 'cargando' ? 'activo' : 'completado',
    total: 4, evaluadas: escenario === 'cargando' ? 2 : 4,
    aprobadas: 1, rechazadas: 1, errores: 0, porcentaje: escenario === 'cargando' ? 50 : 100 });

const fixtureHttp: HttpInterceptorFn = solicitud => {
    const ruta = new URL(solicitud.url, location.origin).pathname.replace(/^.*\/api/, '');
    llamadas.update(actuales => [...actuales, `${solicitud.method} ${ruta}`]);
    if (['POST', 'PATCH'].includes(solicitud.method)) {
        const entrada = { metodo: solicitud.method, ruta, cuerpo: structuredClone(solicitud.body) };
        cuerpos.update(actuales => [...actuales, entrada]);
        const win = window as unknown as { __posts213?: typeof entrada[] };
        win.__posts213 = [...(win.__posts213 ?? []), entrada];
    }
    if (parametros.has('focoCierreEvaluacion')) {
        if (ruta === '/evaluacion/ejecutar' && solicitud.method === 'POST') {
            evaluacionIniciada = true;
            return of(new HttpResponse({ body: { exito: true, en_curso: true, cantidad: 1 } }));
        }
        if (ruta === '/evaluacion/progreso' && evaluacionIniciada) {
            const cierre = sessionStorage.getItem('fixture:cierre-evaluacion');
            const evaluadas = cierre === 'completado' ? 1 : 0;
            return of(new HttpResponse({ body: { exito: true, datos: {
                activo: !cierre, estado: cierre ?? 'activo', total: 1, evaluadas, pendientes: 1 - evaluadas,
                aprobadas: evaluadas, rechazadas: 0, errores: cierre === 'error' ? 1 : 0, porcentaje: evaluadas * 100,
            } } }));
        }
    }
    if (parametros.has('escenario207')) {
        const total = Number(parametros.get('total207') || 245);
        const esCompleto = solicitud.params.get('alcance') === 'completo'
            || (solicitud.body as { alcance?: string } | null)?.alcance === 'completo';
        if (ruta === '/ofertas/sincronizacion' || ruta === '/ofertas') {
            const baseOferta = crearOfertasDetalle('aprobada')[0];
            const lista = Array.from({ length: total + 5 }, (_, i) => {
                const esHistorica = i >= total;
                return {
                    ...baseOferta,
                    id: 5001 + i,
                    titulo: esHistorica ? `Histórica antigua ${i + 1}` : `Fallo reciente ${String(i + 1).padStart(3, '0')}`,
                    plataforma: i % 3 === 0 ? 'computrabajo' : 'linkedin',
                    estado_evaluacion: 'pendiente' as const,
                    situacion_evaluacion: 'sin_evaluar' as const,
                    ultimo_intento_evaluacion: 'fallo_tecnico' as const,
                    evaluacion_error_mensaje: 'Timeout sintético #207',
                    porcentaje_match: null,
                    estado_postulacion: i === 0 ? 'cv_enviado' as const : i === 1 ? 'descartada' as const : 'no_postulado' as const,
                    fecha_extraccion: esHistorica ? '2025-01-01T12:00:00.000Z' : '2026-10-18T12:00:00.000Z',
                    fecha_ultima_extraccion: esHistorica ? null : '2026-10-19T12:00:00.000Z',
                };
            });
            const visibles = esCompleto ? lista : lista.filter(o => o.id < 5001 + total || o.estado_postulacion === 'cv_enviado');
            if (ruta === '/ofertas/sincronizacion') {
                return of(new HttpResponse({ body: {
                    exito: true, datos: visibles, total: visibles.length, total_inicial: visibles.length,
                    max_id: 5001 + total + 5, fecha_corte: '2026-10-19T12:00:00.000Z', cursor_siguiente: null, completada: true,
                } }));
            }
            return of(new HttpResponse({ body: { exito: true, datos: visibles } }));
        }
        if (ruta === '/evaluacion/ejecutar' && solicitud.method === 'POST') {
            evaluacionIniciada = true;
            const cuerpoEval = solicitud.body as { ids?: number[]; ejecucion_id?: string } | null;
            const cantidadLote = cuerpoEval?.ids?.length ?? 0;
            const ejecucionId = cuerpoEval?.ejecucion_id || `fixture-207-${Date.now()}`;
            const historialLotes = JSON.parse(sessionStorage.getItem('fixture:lotes207') || '[]') as unknown[];
            historialLotes.push({ metodo: solicitud.method, ruta, cuerpo: cuerpoEval });
            sessionStorage.setItem('fixture:lotes207', JSON.stringify(historialLotes));
            sessionStorage.setItem('fixture:lote207', String(cantidadLote));
            sessionStorage.setItem('fixture:ejecucionId207', ejecucionId);
            sessionStorage.setItem('fixture:polls207', '0');
            sessionStorage.setItem('fixture:cancelada207', '0');
            return of(new HttpResponse({ body: { exito: true, en_curso: true, cantidad: cantidadLote, ejecucion_id: ejecucionId } }));
        }
        if (ruta === '/evaluacion/cancelar' && solicitud.method === 'POST' && evaluacionIniciada) {
            sessionStorage.setItem('fixture:cancelada207', '1');
            return of(new HttpResponse({ body: { exito: true, activa: true, mensaje: 'Cancelación solicitada.' } }));
        }
        if (ruta === '/evaluacion/progreso' && evaluacionIniciada) {
            const cantidadLote = Number(sessionStorage.getItem('fixture:lote207') || 0);
            const ejecucionId = sessionStorage.getItem('fixture:ejecucionId207') || null;
            const polls = Number(sessionStorage.getItem('fixture:polls207') || 0) + 1;
            const cancelada = sessionStorage.getItem('fixture:cancelada207') === '1';
            sessionStorage.setItem('fixture:polls207', String(polls));
            const modo207 = parametros.get('modo207') || 'ok';
            if (modo207 === 'progreso') {
                const procesadas = Math.min(cantidadLote, 100);
                return of(new HttpResponse({ body: { exito: true, datos: {
                    activo: !cancelada,
                    ejecucion_id: ejecucionId,
                    estado: cancelada ? 'cancelado' : 'activo',
                    total: cantidadLote,
                    procesadas,
                    evaluadas: procesadas,
                    aprobadas: Math.round(procesadas * 0.6),
                    rechazadas: procesadas - Math.round(procesadas * 0.6),
                    errores: 0,
                    pendientes: Math.max(0, cantidadLote - procesadas),
                    corte_global: false,
                    mensaje_error: null,
                    porcentaje: cantidadLote > 0 ? Math.round((procesadas / cantidadLote) * 100) : 0,
                } } }));
            }
            const terminado = polls >= 1;
            const errores = modo207 === 'fallo-aislado' || modo207 === 'corte' ? 1 : 0;
            const procesadas = modo207 === 'corte' ? Math.max(1, Math.min(20, cantidadLote)) : cantidadLote;
            const evaluadas = Math.max(0, procesadas - errores);
            return of(new HttpResponse({ body: { exito: true, datos: {
                activo: !terminado,
                ejecucion_id: ejecucionId,
                estado: errores > 0 ? 'error' : 'completado',
                total: cantidadLote,
                procesadas,
                evaluadas,
                aprobadas: evaluadas,
                rechazadas: 0,
                errores,
                corte_global: modo207 === 'corte',
                mensaje_error: modo207 === 'corte' ? 'CUOTA_AGOTADA' : null,
                porcentaje: cantidadLote > 0 ? Math.round((procesadas / cantidadLote) * 100) : 0,
            } } }));
        }
    }
    if (visual && (ruta === '/preferencias' || ruta.startsWith('/preferencias/') || ruta === '/evaluacion/resetear')) {
        return fixtureHttpPreferencias(solicitud, () => { throw new Error('Egreso no permitido en la mesa sintética'); });
    }
    const respuestaIssue58 = httpIssue58?.(solicitud, ruta);
    if (respuestaIssue58) return respuestaIssue58;
    const respuestaDetalle = httpDetalle?.(solicitud, ruta);
    if (respuestaDetalle) {
        if (!mesa || !ruta.endsWith('/ofertas/sincronizacion')) return respuestaDetalle;
        // La sincronización declara el total de IDs únicos, incluso si un bloque trae duplicados.
        return respuestaDetalle.pipe(map(evento => {
            if (!(evento instanceof HttpResponse) || !evento.body || !('datos' in evento.body) || !Array.isArray(evento.body.datos)) return evento;
            const total = new Set(evento.body.datos.map((oferta: { id: number }) => oferta.id)).size;
            const datos = parametros.has('composicion')
                ? evento.body.datos.map(oferta => ({ ...oferta, empresa: 'Pampa Digital', ubicacion: 'Rosario' }))
                : evento.body.datos;
            return evento.clone({ body: { ...evento.body, datos, total_inicial: total } });
        }));
    }
    if (escenario === 'error' && /ofertas|historial|previsualizacion/.test(ruta)) {
        return throwError(() => new HttpErrorResponse({ status: 503, error: { error: 'Fallo sintético de carga' } }));
    }
    if (escenario === 'cargando' && ruta.endsWith('/ofertas/sincronizacion')) return NEVER;
    let datos: unknown;
    if (ruta.endsWith('/scraping/previsualizacion')) datos = { plataformas: configuracion };
    else if (ruta.endsWith('/automatizacion/historial')) datos = escenario === 'vacio' ? [] : [{
        id: 48, tipo: 'ciclo_manual', inicio: '2026-01-15T18:00:00Z', fin: '2026-01-15T18:01:00Z',
        duracion_ms: 60000, estado: fuentes[0].estado, resumen: resultado,
    }];
    else if (ruta.endsWith('/automatizacion/estado')) datos = { activo: false, expresionCron: null,
        ultimaEjecucion: null, zonaHoraria: 'America/Argentina/Buenos_Aires',
        ultimoResultado: escenario === 'vacio' ? null : resultado };
    else if (ruta.endsWith('/automatizacion/progreso')) {
        datos = casoCiclo ? progresoCicloSintetico() : { activo: false, porcentaje: cicloIniciado ? 100 : 0,
            pasos: cicloIniciado ? [{ nombre: 'linkedin', label: 'LinkedIn', estado: 'completada', extraidas: 3 }] : [],
        };
        if (['reinicio', 'reemplazado'].includes(casoCiclo ?? '') && consultasCiclo === 4) {
            return throwError(() => new HttpErrorResponse({ status: 503, error: { error: 'Corte sintético' } }));
        }
    }
    else if (ruta.endsWith('/automatizacion/tanda-acotada') && solicitud.method === 'POST') {
        datos = {
            tandaId: 'tanda-sintetica', activo: false, estado: 'completada', porcentaje: 100,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'completada', cantidad: 1 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'completada', cantidad: 1 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'completada', cantidad: 1 },
            ],
            extraccion: { fuente: 'computrabajo', consulta: 'desarrollador junior', ubicacion: 'Argentina', peticiones: 2, recibidasCrudas: 1, elegibles: 1, descartadasIdioma: 0, duplicadasIntraRun: 0 },
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 1, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [41] },
            evaluacion: { estado: 'completado', total: 1, procesadas: 1, evaluadas: 1, porcentaje: 100, idsEvaluados: [41], aprobadas: 1, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, no_procesadas_por_corte: 0, detalle: [] },
            limites: { maxOfertasNuevas: 5, maxSolicitudesHttpIa: 5, maxDuracionMs: 600000, maxPresupuestoUsd: 0.25, solicitudesHttpUsadas: 1, duracionMs: 120, costoReservadoNanoUsd: 10000000, costoReservadoUsd: 0.01, costoUsoEstimadoNanoUsd: 200000, costoUsoEstimadoUsd: 0.0002, modeloEfectivo: 'deepseek-flash', motivoCorte: null, motivoCierre: 'completada' },
            error: null,
        };
    }
    else if (ruta.endsWith('/automatizacion/tanda-acotada')) {
        datos = { tandaId: null, activo: false, estado: 'inactivo', porcentaje: 0, pasos: [], extraccion: null, guardado: null, evaluacion: null, limites: null, error: null };
    }
    else if (ruta.endsWith('/automatizacion/ejecutar')) {
        cicloIniciado = true;
        if (casoCiclo) {
            consultasCiclo = 0;
            sessionStorage.removeItem('fixture-ciclo-fase');
            sessionStorage.setItem('fixture-ciclo', cicloId);
        }
        datos = casoCiclo ? { configuracion, cicloId } : { configuracion };
    }
    else if (ruta.endsWith('/evaluacion/progreso')) datos = { ...progresoEvaluacion(), activo: escenario === 'cargando' && !evaluacionIniciada };
    else if (/\/evaluacion\/(ejecutar|reintentar-errores)$/.test(ruta)) {
        evaluacionIniciada = true;
        return of(new HttpResponse({ body: { exito: true, en_curso: true, cantidad: 4, mensaje: 'Evaluación sintética iniciada' } }));
    }
    else if (ruta.endsWith('/evaluacion/cancelar')) datos = null;
    else if (ruta.includes('/scraping/') && solicitud.method === 'POST') datos = {
        mensaje: 'Búsqueda sintética', plataforma: ruta.split('/').pop(), total_extraidas: 5,
        ofertas_nuevas: 3, ofertas_duplicadas: 0, fuente: fuentes[0], configuracion: configuracion[0],
    };
    else if (ruta.endsWith('/ofertas/sincronizacion')) return of(new HttpResponse({ body: {
        exito: true, datos: structuredClone(ofertas), total: ofertas.length, total_inicial: ofertas.length,
        max_id: 48, fecha_corte: '2026-01-15T18:00:00Z', cursor_siguiente: null, completada: true,
    } }));
    else if (ruta.endsWith('/ofertas')) datos = ofertas;
    else if (ruta.endsWith('/preferencias')) datos = { priorizar_ofertas_ia: false, bonus_maximo_prioridad_ia: 0 };
    else return throwError(() => new Error(`Solicitud no prevista por el fixture: ${solicitud.method} ${ruta}`));
    const respuesta = new HttpResponse({ body: { exito: true, datos } });
    if (mesa && parametros.has('retenerExtraccion') && ruta.endsWith('/scraping/linkedin') && solicitud.method === 'POST') {
        return new Observable<HttpResponse<unknown>>(suscriptor => {
            const liberar = () => {
                suscriptor.next(respuesta);
                suscriptor.complete();
            };
            window.addEventListener('fixture:liberar-extraccion', liberar, { once: true });
            return () => window.removeEventListener('fixture:liberar-extraccion', liberar);
        });
    }
    return of(respuesta);
};

@Component({
    selector: 'app-root', imports: [Dashboard],
    template: `<header>Busco Trabajo · Entorno sintético E2E</header><app-dashboard />
        <details><summary>Registro del fixture</summary><output aria-label="Llamadas simuladas">{{ llamadas().join('\n') }}</output>
        <output aria-label="Cuerpos simulados">{{ cuerposJson() }}</output></details>
        @if (tabla || issue58) {
            <button type="button" (click)="refrescar()">Refrescar datos sintéticos</button>
            <button type="button" (click)="recortar()">Reducir datos sintéticos a 15</button>
        }`,
    styles: `:host { display: block; max-width: 1280px; margin: auto; padding: 24px; }
        header { font-family: var(--font-mono); margin-bottom: 24px; }
        output { display: block; white-space: pre-wrap; overflow-wrap: anywhere; }
        @media (max-width: 768px) { :host { padding: 16px; } }`,
})
class EscenarioDashboard {
    readonly llamadas = llamadas;
    readonly tabla = tabla;
    readonly issue58 = issue58;
    readonly dashboard = viewChild.required(Dashboard);
    cuerposJson(): string { return JSON.stringify(cuerpos()); }
    refrescar(): void { this.dashboard().cargarDatos(); }
    recortar(): void { httpTabla?.recortar(); this.refrescar(); }
}

if (!rutasMesa && ['/preferencias', '/salida', '/cv'].includes(location.pathname)) {
    void import('./preferencias-fixture').then(fixture => fixture.iniciarPreferencias());
} else {
const oyentesAuthLogin = new Set<(usuario: unknown) => void>();
const usuarioAuthLogin = { uid: 'usuario-sintetico-211', email: 'sintetico-211@example.invalid', getIdToken: async () => 'token-sintetico-211' };
const authSinteticaLogin = {
    app: { name: 'prensa-login-sintetica' },
    currentUser: null as unknown,
    onIdTokenChanged(siguiente: (valor: unknown) => void) {
        oyentesAuthLogin.add(siguiente);
        queueMicrotask(() => siguiente(this.currentUser));
        return () => oyentesAuthLogin.delete(siguiente);
    },
    async signOut() {
        this.currentUser = null;
        oyentesAuthLogin.forEach(siguiente => siguiente(null));
    },
    _popupRedirectResolver: {
        async _initialize() {
            return {
                registerConsumer(operacion: { resolve: (valor: unknown) => void; onError: (error: unknown) => void }) {
                    const estadoVentana = window as unknown as { __popupsPrensa?: number };
                    estadoVentana.__popupsPrensa = (estadoVentana.__popupsPrensa ?? 0) + 1;
                    const resultado = sessionStorage.getItem('prensa-auth-resultado') || authLogin;
                    if (resultado === 'espera') return;
                    const completar = () => {
                        if (resultado === 'cancelado') {
                            operacion.onError({ code: 'auth/popup-closed-by-user' });
                            return;
                        }
                        if (resultado === 'error') {
                            operacion.onError({ code: 'auth/network-request-failed' });
                            return;
                        }
                        authSinteticaLogin.currentUser = usuarioAuthLogin;
                        oyentesAuthLogin.forEach(siguiente => siguiente(usuarioAuthLogin));
                        operacion.resolve({ user: usuarioAuthLogin });
                    };
                    if (demoraAuth > 0) setTimeout(completar, demoraAuth);
                    else completar();
                },
                unregisterConsumer() {},
            };
        },
        async _openPopup() { return { window: { closed: false }, close() {} }; },
        async _originValidation() {},
        _isIframeWebStorageSupported(_auth: unknown, siguiente: (valor: boolean) => void) { siguiente(true); },
    },
};

document.documentElement.classList.toggle('dark', parametros.get('tema') === 'oscuro');
bootstrapApplication(mesa ? App : EscenarioDashboard, { providers: [
    ...(mesa ? [
        provideRouter(visual ? routes.map(ruta => ruta.canActivate ? { ...ruta, canActivate: [() => true] } : ruta)
            : rutasMesa ? routes : [{ path: '', component: Dashboard }]),
        { provide: Auth, useValue: authLogin ? authSinteticaLogin : {} },
        { provide: AuthService, useValue: { logout: () => of(undefined) } },
    ] : []),
    provideNoopAnimations(),
    providePrimeNG({ theme: { preset: Aura, options: { darkModeSelector: mesa || detalle || tabla || issue58 ? '.dark' : 'none' } } }),
    provideHttpClient(withInterceptors(parametros.has('laboratorio') ? [] : [fixtureHttp])),
    ...(authLogin ? [] : [{ provide: DemoService, useValue: { esModoDemo: signal(rutasMesa && !visual), obtenerOfertasDemo: () => structuredClone(ofertas) } }]),
    { provide: PersistenciaDashboardService, useValue: {
        leerCache: () => issue58 ? { ofertas: structuredClone(ofertas), estadisticas: null,
            fechaGuardado: '2026-01-15T18:00:00Z', version: 1 } : null, guardarCache: () => {},
        limpiarSincronizacion: async () => { bloqueGuardado = []; },
        guardarBloqueSincronizacion: async (bloque: typeof ofertas) => {
            bloqueGuardado = bloque; return { fallback: false, total: bloque.length };
        },
        obtenerOfertasSincronizadas: async () => bloqueGuardado,
    } },
] }).catch(console.error);
}
