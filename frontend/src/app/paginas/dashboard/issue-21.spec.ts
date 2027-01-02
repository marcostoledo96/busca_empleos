import { Component, input, output, signal } from '@angular/core';
import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { By } from '@angular/platform-browser';
import { Dashboard } from './dashboard';
import { PanelControl } from '../../componentes/panel-control/panel-control';
import { TablaOfertas } from '../../componentes/tabla-ofertas/tabla-ofertas';
import { DetalleOferta } from '../../componentes/detalle-oferta/detalle-oferta';
import { PersistenciaDashboardService } from '../../servicios/persistencia-dashboard.service';
import { DemoService } from '../../servicios/demo.service';
import { Oferta } from '../../modelos/oferta.model';

// Aíslo scraping/polling del panel; tabla, diálogo, toast y HTTP de ofertas son reales.
@Component({ selector: 'app-panel-control', template: '' })
class PanelSintetico {
    readonly integradoEnMesa = input(false);
    readonly pendientesGlobales = input<number | null>(null);
    readonly modoDemo = input(false);
    readonly revisionFallosBloqueada = input(false);
    readonly revisionFallosSolicitada = output<void>();
    readonly accionCompletada = output<void>();
    readonly evaluacionEnProgreso = output<void>();
    readonly evaluando = signal(false);
    readonly ejecutandoCiclo = signal(false);
    readonly seleccionEvaluable = signal(true);
    readonly scrapeandoAlguno = signal(false);
    ejecutarEvaluacion(): void {}
}

const crearOfertas = (cantidad = 45): Oferta[] => Array.from({ length: cantidad }, (_, i) => ({
    id: i + 1, titulo: `${i < 7 ? 'Angular' : 'React'} ${i + 1}`, empresa: 'Empresa sintética',
    ubicacion: 'Buenos Aires', plataforma: 'linkedin', estado_evaluacion: 'aprobada',
    situacion_evaluacion: 'aprobada', ultimo_intento_evaluacion: null,
    estado_postulacion: 'no_postulado', porcentaje_match: 100 - i,
    fecha_extraccion: new Date().toISOString(), descripcion: 'Descripción manual sin cambios',
    url: 'https://example.test', datos_crudos: null,
} as Oferta));

describe('Issue 21 — integración dashboard, tabla y detalle', () => {
    let fixture: ComponentFixture<Dashboard>;
    let dashboard: Dashboard;
    let http: HttpTestingController;
    let sincronizadas: Oferta[];
    const url = 'http://localhost:3000/api/ofertas';
    const buscar = (selector: string): any => fixture.nativeElement.querySelector(selector);
    const renderizar = () => { fixture.detectChanges(); tick(400); fixture.detectChanges(); };
    const tabla = (): TablaOfertas => fixture.debugElement.query(By.directive(TablaOfertas)).componentInstance;
    const ambito = (nombre: string): HTMLButtonElement => Array.from(
        fixture.nativeElement.querySelectorAll('[role="group"][aria-label="Ámbito de seguimiento"] button') as NodeListOf<HTMLButtonElement>
    ).find(boton => boton.textContent?.trim() === nombre)!;
    const filtro = (nombre: string): HTMLButtonElement => Array.from(
        fixture.nativeElement.querySelectorAll('[role="group"][aria-label="Filtros de evaluación"] button') as NodeListOf<HTMLButtonElement>
    ).find(boton => boton.textContent?.trim().startsWith(nombre + ' '))!;
    const detalle = (): DetalleOferta => fixture.debugElement.query(By.directive(DetalleOferta)).componentInstance;
    const filtrar = (texto: string) => {
        const campo = buscar('input[id^="filtro-busqueda-input"]');
        campo.value = texto;
        campo.dispatchEvent(new Event('input', { bubbles: true }));
        renderizar();
    };
    const seleccionar = () => { buscar('thead input[type=checkbox]').click(); renderizar(); };
    const aplicar = () => {
        tabla().estadoBulkSeleccionado = 'en_proceso';
        renderizar();
        buscar('[aria-label="Aplicar acción masiva"]').click();
        renderizar();
    };
    const aviso = (texto: string) => {
        const toast = buscar('p-toast');
        expect(toast?.textContent).toContain(texto);
        expect(toast?.querySelector('[role="alert"]')).not.toBeNull();
    };

    const iniciarParcialPostuladas = (cantidad = 2) => {
        dashboard.ofertas.set(crearOfertas(3).map(o => ({ ...o, estado_postulacion: 'cv_enviado' })));
        renderizar();
        ambito('Mis postulaciones').click(); renderizar();
        seleccionar(); aplicar();
        const escritura = http.expectOne(`${url}/bulk/postulacion`);
        expect(escritura.request.body).toEqual({ ids: [1, 2, 3], estado_postulacion: 'en_proceso' });
        escritura.flush({ exito: true, datos: { actualizadas: cantidad } }); renderizar();
        return crearOfertas(3).map(o => ({ ...o,
            estado_postulacion: o.id <= cantidad ? 'en_proceso' : 'cv_enviado' } as Oferta));
    };
    const responderConciliacion = (datos: Oferta[]) => {
        const lectura = http.expectOne(r => r.method === 'GET' && r.url.startsWith(url));
        expect(lectura.request.url).toBe(url);
        lectura.flush({ exito: true, datos, total_inicial: datos.length, max_id: 45,
            completada: true, cursor_siguiente: null, fecha_corte: '2026-10-01' });
        renderizar();
    };

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            imports: [Dashboard],
            providers: [provideHttpClient(), provideHttpClientTesting(), provideNoopAnimations(),
                { provide: DemoService, useValue: { esModoDemo: () => false } },
                { provide: PersistenciaDashboardService, useValue: {
                    guardarCache: jasmine.createSpy('guardarCache'), leerCache: () => null,
                    limpiarSincronizacion: async () => { sincronizadas = []; },
                    guardarBloqueSincronizacion: async (datos: Oferta[]) => {
                        sincronizadas = datos;
                        return { fallback: false };
                    },
                    obtenerOfertasSincronizadas: async () => sincronizadas,
                } }],
        }).overrideComponent(Dashboard, {
            remove: { imports: [PanelControl] }, add: { imports: [PanelSintetico] },
        }).compileComponents();
        spyOn(Dashboard.prototype, 'ngOnInit');
        fixture = TestBed.createComponent(Dashboard);
        dashboard = fixture.componentInstance;
        dashboard.ofertas.set(crearOfertas());
        http = TestBed.inject(HttpTestingController);
        const original = window.matchMedia.bind(window);
        spyOn(window, 'matchMedia').and.callFake(consulta => consulta === '(max-width: 768px)'
            ? ({ matches: false } as MediaQueryList) : original(consulta));
    });
    afterEach(() => http.verify());

    it('filtro real → selección → 500 visible → conservo → reintento → confirmación completa', fakeAsync(() => {
        const refrescar = spyOn(dashboard, 'cargarDatos');
        renderizar(); filtrar('Angular'); seleccionar(); aplicar();
        const req = http.expectOne(`${url}/bulk/postulacion`);
        expect(req.request.body).toEqual({ ids: [1, 2, 3, 4, 5, 6, 7], estado_postulacion: 'en_proceso' });
        expect(buscar('[aria-label="Aplicar acción masiva"]').disabled).toBeTrue();
        expect(fixture.nativeElement.textContent).toContain('Procesando');
        expect(buscar('p-toast')?.textContent || '').not.toContain('actualizadas');
        dashboard.onAccionMasiva({ ids: [1], estadoPostulacion: 'en_proceso' });
        http.expectNone(r => r.method === 'PATCH');
        req.flush({}, { status: 500, statusText: 'Error sintético' }); renderizar();
        aviso('no se guardó');
        expect(tabla().seleccionadas().size).toBe(7);
        expect(dashboard.ofertas().every(o => o.estado_postulacion === 'no_postulado')).toBeTrue();
        aplicar();
        http.expectOne(`${url}/bulk/postulacion`).flush({ exito: true, datos: { actualizadas: 7 } }); renderizar();
        aviso('7 ofertas actualizadas');
        expect(tabla().seleccionadas().size).toBe(0);
        expect(dashboard.ofertas().filter(o => o.estado_postulacion === 'en_proceso').map(o => o.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
        expect(buscar('#filtro-busqueda-input').value).toBe('Angular');
        expect(refrescar).toHaveBeenCalledTimes(1);
    }));

    it('PrimeNG filtra y pagina antes de enviar sólo los IDs de esa página', fakeAsync(() => {
        renderizar(); filtrar('React'); buscar('.p-paginator-next').click(); renderizar(); seleccionar(); aplicar();
        const req = http.expectOne(`${url}/bulk/postulacion`);
        expect(req.request.body.ids).toEqual(Array.from({ length: 18 }, (_, i) => i + 28));
        req.flush({ exito: false }); renderizar();
        aviso('no se guardó');
        expect(tabla().seleccionadas().size).toBe(18);
    }));

    it('invalido selección al cambiar plataforma y ámbito; el padre rechaza IDs ocultos o inválidos', fakeAsync(() => {
        renderizar(); seleccionar();
        dashboard.filtroPlataforma.set('indeed'); renderizar();
        expect(tabla().seleccionadas().size).toBe(0);
        dashboard.onAccionMasiva({ ids: [1], estadoPostulacion: 'cv_enviado' });
        http.expectNone(r => r.method === 'PATCH');
        buscar('app-tabla-ofertas button')?.click(); renderizar();
        dashboard.filtroPlataforma.set(null); renderizar(); seleccionar();
        ambito('Mis postulaciones').click(); renderizar(); ambito('Ofertas').click(); renderizar();
        expect(tabla().seleccionadas().size).toBe(0);
        for (const evento of [{ ids: [], estadoPostulacion: 'cv_enviado' },
            { ids: [0, -1, 1.2, 999], estadoPostulacion: 'cv_enviado' },
            { ids: [1], estadoPostulacion: 'inventado' }]) dashboard.onAccionMasiva(evento);
        http.expectNone(r => r.method === 'PATCH');
    }));

    it('limpiar filtros restablece plataforma y texto real; separo vacío global y categoría', fakeAsync(() => {
        renderizar(); filtrar('inexistente'); dashboard.filtroPlataforma.set('linkedin'); renderizar();
        expect(fixture.nativeElement.textContent).toContain('No hay ofertas que coincidan con los filtros actuales');
        const limpiar = [...fixture.nativeElement.querySelectorAll('button')].find((boton: any) => boton.textContent.trim() === 'Limpiar filtros') as HTMLButtonElement;
        limpiar.click(); renderizar();
        expect(dashboard.filtroPlataforma()).toBeNull();
        expect(buscar('#filtro-busqueda-input').value).toBe('');
        ambito('Mis postulaciones').click(); renderizar();
        expect(fixture.nativeElement.textContent).toContain('Esta categoría no tiene ofertas disponibles');
        dashboard.ofertas.set([]); renderizar();
        dashboard.mensajeEstado.set('No pude sincronizar; conservo caché'); renderizar();
        expect(fixture.nativeElement.textContent).toContain('No hay ofertas guardadas');
        expect(fixture.nativeElement.textContent).toContain('No pude sincronizar; conservo caché');
    }));

    it('cambiar o limpiar el filtro invalida confirmación y vuelve a la primera página manteniendo la búsqueda', fakeAsync(() => {
        const ofertas = crearOfertas();
        ofertas[7] = { ...ofertas[7], estado_evaluacion: 'rechazada', situacion_evaluacion: 'rechazada' };
        dashboard.cargarDatos(); renderizar();
        http.expectOne(req => req.method === 'GET' && req.url === `${url}/sincronizacion`).flush({
            exito: true, datos: ofertas, total_inicial: ofertas.length, max_id: ofertas.length,
            completada: true, cursor_siguiente: null, fecha_corte: '2026-10-01',
        });
        renderizar();
        spyOn(dashboard, 'cargarDatos');
        filtrar('React');
        buscar('.p-paginator-next').click(); renderizar(); seleccionar();
        buscar('[data-accion="reevaluar"]').click(); renderizar();
        const confirmacionAnterior = buscar('[data-accion="confirmar-reevaluacion"]');
        expect(confirmacionAnterior).not.toBeNull();

        filtro('Rechazadas').click(); renderizar();
        expect(buscar('[data-accion="confirmar-reevaluacion"]')).toBeNull();
        expect(buscar('[aria-label="Acciones masivas sobre ofertas seleccionadas"]')).toBeNull();
        expect(buscar('#filtro-busqueda-input').value).toBe('React');
        expect(buscar('tbody .titulo-texto')?.textContent).toBe('React 8');
        dashboard.onAccionMasiva({ ids: [8, 9], estadoPostulacion: 'en_proceso' });
        http.expectNone(r => r.method === 'PATCH');

        const limpiarFiltro = Array.from(fixture.nativeElement.querySelectorAll('button') as NodeListOf<HTMLButtonElement>)
            .find(boton => boton.textContent?.trim() === 'Limpiar filtro');
        expect(limpiarFiltro).toBeDefined();
        limpiarFiltro!.click(); renderizar();
        expect(buscar('tbody .titulo-texto')?.textContent).toBe('React 8');
        expect(buscar('[aria-label="Acciones masivas sobre ofertas seleccionadas"]')).toBeNull();
        filtro('Rechazadas').click(); renderizar(); seleccionar(); aplicar();
        const escritura = http.expectOne(`${url}/bulk/postulacion`);
        expect(escritura.request.method).toBe('PATCH');
        expect(escritura.request.body).toEqual({ ids: [8], estado_postulacion: 'en_proceso' });
        escritura.flush({ exito: true, datos: { actualizadas: 1 } }); renderizar();
        expect(buscar('tbody .titulo-texto')).toBeNull();
        http.expectNone(r => r.method === 'PATCH');
    }));

    for (const fallo of ['false', '500', 'red']) {
        it(`detalle ${fallo}: cierro optimista, bloqueo mismo ID en tabla, revierto y notifico fuera del diálogo`, fakeAsync(() => {
            renderizar();
            const oferta = dashboard.ofertas()[0];
            dashboard.mostrarDetalle(oferta); renderizar();
            detalle().cambiarPostulacion('cv_enviado'); renderizar();
            expect(dashboard.dialogoVisible()).toBeFalse();
            expect(oferta.estado_postulacion).toBe('cv_enviado');
            expect(dashboard.postulacionesPendientes().has(1)).toBeTrue();
            tabla().cambiarPostulacion(oferta, 'en_proceso');
            detalle().cambiarPostulacion('en_proceso');
            dashboard.onAccionMasiva({ ids: [2], estadoPostulacion: 'en_proceso' });
            const req = http.expectOne(`${url}/1/postulacion`);
            http.expectNone(r => r.method === 'PATCH');
            if (fallo === 'false') req.flush({ exito: false });
            else if (fallo === '500') req.flush({}, { status: 500, statusText: 'Fallo' });
            else req.error(new ProgressEvent('error'));
            renderizar();
            expect(oferta.estado_postulacion).toBe('no_postulado');
            expect(dashboard.ofertas()[1].estado_postulacion).toBe('no_postulado');
            expect(dashboard.postulacionesPendientes().size).toBe(0);
            aviso('El cambio de postulación no se guardó');
        }));
    }

    it('confirmo detalle sólo después del backend y bloqueo detalle durante un cambio de tabla', fakeAsync(() => {
        renderizar(); const oferta = dashboard.ofertas()[0];
        dashboard.mostrarDetalle(oferta); renderizar();
        tabla().cambiarPostulacion(oferta, 'en_proceso'); renderizar();
        detalle().cambiarPostulacion('cv_enviado');
        const req = http.expectOne(`${url}/1/postulacion`);
        http.expectNone(r => r.method === 'PATCH');
        req.flush({ exito: true, datos: { estado_postulacion: 'en_proceso' } }); renderizar();
        aviso('Postulación actualizada: En proceso');
        detalle().cambiarPostulacion('cv_enviado'); renderizar();
        http.expectOne(`${url}/1/postulacion`).flush({ exito: true, datos: { estado_postulacion: 'cv_enviado' } }); renderizar();
        aviso('Postulación actualizada: CV enviado');
        expect(oferta.estado_postulacion).toBe('cv_enviado');
    }));

    it('parcial: muestro conteo real sin atribuir IDs y mantengo bloqueo hasta verificar', fakeAsync(() => {
        renderizar(); seleccionar(); aplicar();
        http.expectOne(`${url}/bulk/postulacion`).flush({ exito: true, datos: { actualizadas: 2 } }); renderizar();
        aviso('2 de 20');
        expect(dashboard.ofertas().every(o => o.estado_postulacion === 'no_postulado')).toBeTrue();
        expect(tabla().seleccionadas().size).toBe(20);
        expect(dashboard.postulacionesPendientes().size).toBe(20);
        expect(buscar('[aria-label="Aplicar acción masiva"]').disabled).toBeTrue();
        responderConciliacion(crearOfertas());
        expect(dashboard.postulacionesPendientes().size).toBe(0);
    }));

    it('parcial con refresh HTTP real conserva filtros y sólo los IDs válidos para reintento', fakeAsync(() => {
        renderizar(); filtrar('Angular'); seleccionar(); aplicar();
        http.expectOne(`${url}/bulk/postulacion`).flush({ exito: true, datos: { actualizadas: 2 } }); renderizar();
        const datos = crearOfertas().map(o => ({ ...o, estado_postulacion: o.id <= 2 ? 'en_proceso' : o.estado_postulacion } as Oferta));
        responderConciliacion(datos);
        expect(buscar('#filtro-busqueda-input').value).toBe('Angular');
        expect([...tabla().seleccionadas()]).toEqual([3, 4, 5, 6, 7]);
        expect(dashboard.ofertas().filter(o => o.estado_postulacion === 'en_proceso').map(o => o.id)).toEqual([1, 2]);
        expect(dashboard.sincronizando()).toBeFalse();
    }));

    it('B-01: Postuladas parcial 2/3 bloquea hasta GET y reintenta únicamente el ID no actualizado', fakeAsync(() => {
        const refrescar = spyOn(dashboard, 'cargarDatos').and.callThrough();
        const datos = iniciarParcialPostuladas();
        aviso('2 de 3');
        expect(buscar('[aria-label="Aplicar acción masiva"]').disabled).toBeTrue();
        expect(buscar('[aria-label="Aplicar acción masiva"]').textContent).toContain('Procesando');
        expect(dashboard.postulacionesPendientes().size).toBe(3);
        expect(dashboard.ofertas().every(o => o.estado_postulacion === 'cv_enviado')).toBeTrue();
        aplicar();
        tabla().cambiarPostulacion(dashboard.ofertas()[0], 'descartada');
        dashboard.mostrarDetalle(dashboard.ofertas()[0]); renderizar();
        detalle().cambiarPostulacion('descartada');
        http.expectNone(r => r.method === 'PATCH');
        responderConciliacion(datos);
        expect([...tabla().seleccionadas()]).toEqual([3]);
        expect(dashboard.accionMasivaConfirmada()).toBe(0);
        expect(dashboard.postulacionesPendientes().size).toBe(0);
        aplicar();
        const reintento = http.expectOne(`${url}/bulk/postulacion`);
        expect(reintento.request.body).toEqual({ ids: [3], estado_postulacion: 'en_proceso' });
        refrescar.and.stub();
        reintento.flush({ exito: true, datos: { actualizadas: 1 } }); renderizar();
        aviso('1 ofertas actualizadas.');
        expect(tabla().seleccionadas().size).toBe(0);
        expect(dashboard.ofertas().every(o => o.estado_postulacion === 'en_proceso')).toBeTrue();
    }));

    it('B-01 reproducción exacta: GET conserva tres Postuladas pero el segundo PATCH debe excluir los dos éxitos', fakeAsync(() => {
        const refrescar = spyOn(dashboard, 'cargarDatos').and.callThrough();
        const datos = iniciarParcialPostuladas();
        responderConciliacion(datos);
        expect([...tabla().seleccionadas()]).toEqual([3]);
        aplicar();
        const reintento = http.expectOne(`${url}/bulk/postulacion`);
        expect(reintento.request.body).toEqual({ ids: [3], estado_postulacion: 'en_proceso' });
        refrescar.and.stub();
        reintento.flush({ exito: true, datos: { actualizadas: 1 } }); renderizar();
        aviso('1 ofertas actualizadas.');
    }));

    it('cero confirmado también espera GET sin inventar éxitos por ID', fakeAsync(() => {
        const datos = iniciarParcialPostuladas(0);
        expect(dashboard.accionMasivaEnCurso()).toBeTrue();
        aviso('0 de 3');
        responderConciliacion(datos);
        expect([...tabla().seleccionadas()]).toEqual([1, 2, 3]);
        expect(dashboard.ofertas().every(o => o.estado_postulacion === 'cv_enviado')).toBeTrue();
        expect(dashboard.accionMasivaEnCurso()).toBeFalse();
    }));

    for (const fallo of ['false', '500', 'red', 'invalida', 'ausente', 'duplicada', 'estado', 'null', '204']) {
        it(`conciliación ${fallo}: advierto, no invento estados y exijo nueva selección explícita`, fakeAsync(() => {
            iniciarParcialPostuladas();
            const lectura = http.expectOne(r => r.method === 'GET' && r.url.startsWith(url));
            if (fallo === '500') lectura.flush({}, { status: 500, statusText: 'Fallo sintético' });
            else if (fallo === 'red') lectura.error(new ProgressEvent('error'));
            else if (fallo === 'null' || fallo === '204') lectura.flush(null, {
                status: fallo === '204' ? 204 : 200, statusText: fallo === '204' ? 'No Content' : 'OK',
            });
            else lectura.flush({ exito: fallo !== 'false', datos: fallo === 'invalida' ? null
                : fallo === 'duplicada' ? [...crearOfertas(3), crearOfertas(1)[0]]
                    : fallo === 'estado' ? crearOfertas(3).map(o => ({ ...o, estado_postulacion: 'inventado' })) : [] });
            renderizar();
            aviso('No pude confirmar los estados');
            aviso('Seleccioná nuevamente');
            expect(tabla().seleccionadas().size).toBe(0);
            expect(dashboard.ofertas().every(o => o.estado_postulacion === 'cv_enviado')).toBeTrue();
            expect(dashboard.postulacionesPendientes().size).toBe(0);
            expect(dashboard.accionMasivaEnCurso()).toBeFalse();
            tabla().aplicarAccionMasiva();
            http.expectNone(r => r.method === 'PATCH');
        }));
    }

    for (const cambio of ['busqueda', 'plataforma', 'ámbito', 'cancelar']) {
        it(`conciliación no restaura selección después de cambiar ${cambio}`, fakeAsync(() => {
            const datos = iniciarParcialPostuladas();
            const original = tabla();
            if (cambio === 'busqueda') filtrar('React');
            if (cambio === 'plataforma') dashboard.filtroPlataforma.set('indeed');
            if (cambio === 'ámbito') ambito('Ofertas').click();
            if (cambio === 'cancelar') buscar('[aria-label="Quitar selección de esta página"]').click();
            renderizar(); responderConciliacion(datos);
            expect(original.seleccionadas().size).toBe(0);
            expect(dashboard.ofertas().filter(o => o.estado_postulacion === 'en_proceso').map(o => o.id)).toEqual([1, 2]);
            original.aplicarAccionMasiva();
            http.expectNone(r => r.method === 'PATCH');
        }));
    }

    it('conciliación usa destino original aunque cambie el modelo y conserva filtros válidos', fakeAsync(() => {
        const datos = iniciarParcialPostuladas();
        tabla().estadoBulkSeleccionado = 'cv_enviado';
        responderConciliacion(datos);
        expect([...tabla().seleccionadas()]).toEqual([3]);
        expect(ambito('Mis postulaciones').getAttribute('aria-pressed')).toBe('true');
    }));

    for (const completarAntes of [true, false]) {
        it(`GET anterior al PATCH termina ${completarAntes ? 'durante' : 'después de'} conciliación sin reintroducir éxitos`, fakeAsync(() => {
            dashboard.ofertas.set(crearOfertas(3).map(o => ({ ...o, estado_postulacion: 'cv_enviado' })));
            renderizar(); ambito('Mis postulaciones').click(); renderizar();
            dashboard.onProgresoEvaluacion();
            const antigua = http.expectOne(url);
            seleccionar(); aplicar();
            http.expectOne(`${url}/bulk/postulacion`).flush({ exito: true, datos: { actualizadas: 2 } }); renderizar();
            const viejas = crearOfertas(3).map(o => ({ ...o, estado_postulacion: 'cv_enviado' } as Oferta));
            if (completarAntes) { antigua.flush({ exito: true, datos: viejas }); renderizar(); }
            responderConciliacion(viejas.map(o => ({ ...o, estado_postulacion: o.id <= 2 ? 'en_proceso' : 'cv_enviado' })));
            if (!completarAntes) { antigua.flush({ exito: true, datos: viejas }); renderizar(); }
            expect([...tabla().seleccionadas()]).toEqual([3]);
            expect(dashboard.ofertas().map(o => o.estado_postulacion)).toEqual(['en_proceso', 'en_proceso', 'cv_enviado']);
        }));
    }

    it('polling iniciado durante la conciliación no pisa estados confirmados ni reintroduce selección', fakeAsync(() => {
        const datos = iniciarParcialPostuladas();
        const conciliacion = http.expectOne(url);
        dashboard.onProgresoEvaluacion();
        const polling = http.expectOne(url);
        conciliacion.flush({ exito: true, datos }); renderizar();
        polling.flush({ exito: true, datos: crearOfertas(3).map(o => ({ ...o, estado_postulacion: 'cv_enviado' })) });
        renderizar();
        expect([...tabla().seleccionadas()]).toEqual([3]);
        expect(dashboard.ofertas().map(o => o.estado_postulacion)).toEqual(['en_proceso', 'en_proceso', 'cv_enviado']);
        expect(dashboard.postulacionesPendientes().size).toBe(0);
    }));

    it('una sola tabla visible queda en el flujo normal de los controles de ofertas', fakeAsync(() => {
        renderizar();
        const resultados = buscar('.resultados');
        expect(getComputedStyle(resultados).display).toBe('block');
        expect(getComputedStyle(resultados.querySelector('app-tabla-ofertas')).display).toBe('block');
        expect(resultados.querySelectorAll('app-tabla-ofertas').length).toBe(1);
    }));

    it('bulk bloquea detalle y protege confirmaciones ante GET iniciado antes de la escritura', fakeAsync(() => {
        spyOn(dashboard, 'cargarDatos'); renderizar();
        dashboard.onProgresoEvaluacion();
        const lectura = http.expectOne(url);
        seleccionar(); aplicar();
        dashboard.mostrarDetalle(dashboard.ofertas()[0]); renderizar();
        detalle().cambiarPostulacion('cv_enviado');
        const req = http.expectOne(`${url}/bulk/postulacion`);
        http.expectNone(r => r.method === 'PATCH');
        req.flush({ exito: true, datos: { actualizadas: 20 } }); renderizar();
        lectura.flush({ exito: true, datos: crearOfertas() }); renderizar();
        expect(dashboard.ofertas().filter(o => o.estado_postulacion === 'en_proceso').length).toBe(20);
    }));

    for (const fallo of ['false', 'red']) {
        it(`bulk ${fallo}: conservo estado y selección sin éxito ni refresh`, fakeAsync(() => {
            const refrescar = spyOn(dashboard, 'cargarDatos');
            renderizar(); seleccionar(); aplicar();
            const req = http.expectOne(`${url}/bulk/postulacion`);
            if (fallo === 'false') req.flush({ exito: false }); else req.error(new ProgressEvent('error'));
            renderizar(); aviso('no se guardó');
            expect(tabla().seleccionadas().size).toBe(20);
            expect(dashboard.ofertas().every(o => o.estado_postulacion === 'no_postulado')).toBeTrue();
            expect(refrescar).not.toHaveBeenCalled();
            expect(dashboard.postulacionesPendientes().size).toBe(0);
        }));
    }

    it('#207 Work R3 P2: acción masiva durante lectura incompleta aplica sólo la página visible sin descartar IDs de otro bloque', fakeAsync(() => {
        const persistencia = TestBed.inject(PersistenciaDashboardService);
        const almacen = new Map<number, Oferta>();
        spyOn(persistencia, 'limpiarSincronizacion').and.callFake(async () => { almacen.clear(); });
        spyOn(persistencia, 'guardarBloqueSincronizacion').and.callFake(async (datos: Oferta[]) => {
            for (const o of datos) almacen.set(o.id, o);
            return { fallback: false, total: almacen.size };
        });
        spyOn(persistencia, 'obtenerOfertasSincronizadas').and.callFake(async () => [...almacen.values()]);

        const todas = crearOfertas(502).map(o => ({ ...o, porcentaje_match: o.id }));
        const bloque1 = todas.slice(2).reverse(); // IDs 502..3 (500 ofertas; incluye 502 visible en pág. 1, sin 1 ni 2).
        const bloque2 = [todas[1], todas[0]]; // IDs 2 y 1.

        dashboard.ofertas.set(todas);
        renderizar();
        tabla().seleccionadas.set(new Set([1, 502]));
        renderizar();

        dashboard.cargarDatos();
        tick();
        const reqB1 = http.expectOne(`${url}/sincronizacion?limite=500`);
        reqB1.flush({
            exito: true, datos: bloque1, fecha_corte: '2026-10-01', max_id: 502,
            total_inicial: 502, cursor_siguiente: 'c2', completada: false,
        });
        tick();
        const reqB2Cancelada = http.expectOne(`${url}/sincronizacion?limite=500&cursor=c2`);
        dashboard.cancelarSincronizacion();
        expect(reqB2Cancelada.cancelled).toBeTrue();
        renderizar();

        expect(dashboard.revalidacionPausada()).toBeTrue();
        expect(tabla().seleccionadas().has(1)).toBeTrue();
        expect(tabla().seleccionadas().has(502)).toBeTrue();
        expect(tabla().excluidasSeleccion()).toBe(0);

        tabla().estadoBulkSeleccionado = 'cv_enviado';
        renderizar();
        buscar('[aria-label="Aplicar acción masiva"]').click();
        renderizar();

        const patch = http.expectOne(`${url}/bulk/postulacion`);
        expect(patch.request.body).toEqual({ ids: [502], estado_postulacion: 'cv_enviado' });
        expect(tabla().seleccionadas().has(1)).toBeTrue();
        expect(tabla().excluidasSeleccion()).toBe(0);

        patch.flush({ exito: true, datos: { actualizadas: 1 } });
        renderizar();
        expect([...tabla().seleccionadas()]).toEqual([1]);
        expect(tabla().excluidasSeleccion()).toBe(0);

        // El éxito del bulk reanuda la sincronización pendiente desde cursor=c2; al completar el bloque 2, el ID 1 sigue seleccionado.
        tick();
        const reqB2Final = http.expectOne(`${url}/sincronizacion?limite=500&cursor=c2`);
        reqB2Final.flush({
            exito: true, datos: bloque2, fecha_corte: '2026-10-01', max_id: 502,
            total_inicial: 502, cursor_siguiente: null, completada: true,
        });
        tick();
        renderizar();

        expect(dashboard.revalidacionPausada()).toBeFalse();
        expect([...tabla().seleccionadas()]).toEqual([1]);
        expect(tabla().excluidasSeleccion()).toBe(0);
    }));

    it('#207 Work R4 P2: durante una lectura cancelada, «Seleccionar todas las ofertas filtradas» espera la lectura completa y conserva el ID 1 hasta las 502', fakeAsync(() => {
        const persistencia = TestBed.inject(PersistenciaDashboardService);
        const almacen = new Map<number, Oferta>();
        spyOn(persistencia, 'limpiarSincronizacion').and.callFake(async () => { almacen.clear(); });
        spyOn(persistencia, 'guardarBloqueSincronizacion').and.callFake(async (datos: Oferta[]) => {
            for (const o of datos) almacen.set(o.id, o);
            return { fallback: false, total: almacen.size };
        });
        spyOn(persistencia, 'obtenerOfertasSincronizadas').and.callFake(async () => [...almacen.values()]);

        const todas = crearOfertas(502).map(o => ({ ...o, porcentaje_match: o.id }));
        const bloque1 = todas.slice(2).reverse(); // IDs 502..3 (500 ofertas; sin 1 ni 2).
        const bloque2 = [todas[1], todas[0]]; // IDs 2 y 1.

        dashboard.ofertas.set(todas);
        renderizar();
        tabla().seleccionadas.set(new Set([1, 502]));
        renderizar();

        dashboard.cargarDatos();
        tick();
        const reqB1 = http.expectOne(`${url}/sincronizacion?limite=500`);
        reqB1.flush({
            exito: true, datos: bloque1, fecha_corte: '2026-10-01', max_id: 502,
            total_inicial: 502, cursor_siguiente: 'c2', completada: false,
        });
        tick();
        const reqB2Cancelada = http.expectOne(`${url}/sincronizacion?limite=500&cursor=c2`);
        dashboard.cancelarSincronizacion();
        expect(reqB2Cancelada.cancelled).toBeTrue();
        renderizar();

        expect(dashboard.revalidacionPausada()).toBeTrue();
        const botonSeleccionGlobal = buscar('[data-accion="seleccionar-todas-filtradas"]') as HTMLButtonElement;
        expect(botonSeleccionGlobal).not.toBeNull();
        expect(botonSeleccionGlobal.disabled).toBeTrue();
        expect(botonSeleccionGlobal.textContent).toContain('lectura incompleta');
        expect(botonSeleccionGlobal.textContent).not.toContain('(500)');
        expect(tabla().todasFiltradasElegiblesSeleccionadas()).toBeFalse();

        // Aun invocando el método directamente, no reemplaza la selección por el bloque parcial de 500.
        tabla().seleccionarTodasFiltradas();
        renderizar();
        expect(tabla().seleccionadas().has(1)).toBeTrue();
        expect(tabla().seleccionadas().has(502)).toBeTrue();
        expect(tabla().seleccionadas().size).toBe(2);
        expect(tabla().excluidasSeleccion()).toBe(0);

        dashboard.cargarDatos('reanudar-sincronizacion');
        tick();
        const reqB2Final = http.expectOne(`${url}/sincronizacion?limite=500&cursor=c2`);
        reqB2Final.flush({
            exito: true, datos: bloque2, fecha_corte: '2026-10-01', max_id: 502,
            total_inicial: 502, cursor_siguiente: null, completada: true,
        });
        tick();
        renderizar();

        expect(dashboard.revalidacionPausada()).toBeFalse();
        expect(tabla().seleccionadas().has(1)).toBeTrue();
        expect(tabla().seleccionadas().has(502)).toBeTrue();
        expect(tabla().excluidasSeleccion()).toBe(0);

        const botonReanudado = buscar('[data-accion="seleccionar-todas-filtradas"]') as HTMLButtonElement;
        expect(botonReanudado.disabled).toBeFalse();
        expect(botonReanudado.textContent).toContain('(502)');
        botonReanudado.click();
        renderizar();

        expect(tabla().seleccionadas().size).toBe(502);
        expect(tabla().seleccionadas().has(1)).toBeTrue();
        expect(tabla().todasFiltradasElegiblesSeleccionadas()).toBeTrue();
    }));

    it('#207 Work R5 P2: durante lectura incompleta comunica la pausa sin atribuir antigüedad; al completar avisa sólo si una oferta consultada realmente supera los 30 días', fakeAsync(() => {
        const persistencia = TestBed.inject(PersistenciaDashboardService);
        const almacen = new Map<number, Oferta>();
        spyOn(persistencia, 'limpiarSincronizacion').and.callFake(async () => { almacen.clear(); });
        spyOn(persistencia, 'guardarBloqueSincronizacion').and.callFake(async (datos: Oferta[]) => {
            for (const o of datos) almacen.set(o.id, o);
            return { fallback: false, total: almacen.size };
        });
        spyOn(persistencia, 'obtenerOfertasSincronizadas').and.callFake(async () => [...almacen.values()]);

        const fechaAntigua = new Date(Date.now() - 45 * 86400000).toISOString();
        const todas = crearOfertas(502).map(o => ({
            ...o,
            porcentaje_match: o.id,
            ...(o.id === 2 ? { fecha_extraccion: fechaAntigua } : {}),
        }));
        const bloque1 = todas.slice(2).reverse(); // IDs 502..3 (500 recientes; sin 1 ni 2).
        const bloque2 = [todas[1], todas[0]]; // ID 2 (>30 días) e ID 1 (reciente).

        dashboard.ofertas.set(todas);
        renderizar();
        tabla().seleccionadas.set(new Set([1, 502]));
        renderizar();

        dashboard.cargarDatos();
        tick();
        const reqB1 = http.expectOne(`${url}/sincronizacion?limite=500`);
        reqB1.flush({
            exito: true, datos: bloque1, fecha_corte: '2026-10-01', max_id: 502,
            total_inicial: 502, cursor_siguiente: 'c2', completada: false,
        });
        tick();
        const reqB2Cancelada = http.expectOne(`${url}/sincronizacion?limite=500&cursor=c2`);
        dashboard.cancelarSincronizacion();
        expect(reqB2Cancelada.cancelled).toBeTrue();
        renderizar();

        const barraReeval = buscar('.reevaluacion-seleccion') as HTMLElement;
        expect(dashboard.revalidacionPausada()).toBeTrue();
        expect(barraReeval.textContent).toContain('Lectura de ofertas incompleta');
        expect(barraReeval.querySelector('[role="status"]')).not.toBeNull();
        expect(barraReeval.textContent).not.toContain('fuera de los últimos 30 días');
        expect(tabla().idsSeleccionadosNoElegibles()).toEqual([]);
        expect((buscar('[data-accion="reevaluar"]') as HTMLButtonElement).disabled).toBeTrue();

        // Al reanudar y completar el bloque 2 con ID 1 vigente, desaparece el estado de espera sin falso aviso.
        dashboard.cargarDatos('reanudar-sincronizacion');
        tick();
        const reqB2Final = http.expectOne(`${url}/sincronizacion?limite=500&cursor=c2`);
        reqB2Final.flush({
            exito: true, datos: bloque2, fecha_corte: '2026-10-01', max_id: 502,
            total_inicial: 502, cursor_siguiente: null, completada: true,
        });
        tick();
        renderizar();

        expect(dashboard.revalidacionPausada()).toBeFalse();
        expect(barraReeval.textContent).not.toContain('Lectura de ofertas incompleta');
        expect(barraReeval.textContent).not.toContain('fuera de los últimos 30 días');
        expect(tabla().idsSeleccionadosReevaluables().sort((a, b) => a - b)).toEqual([1, 502]);

        // Si se selecciona una oferta realmente mayor a 30 días con alcance reciente, sí aparece el aviso.
        tabla().toggleSeleccion(2);
        renderizar();
        const alerta = barraReeval.querySelector('[role="alert"]') as HTMLElement;
        expect(alerta).not.toBeNull();
        expect(alerta.textContent).toContain('1 oferta seleccionada queda fuera de los últimos 30 días');
    }));
});
