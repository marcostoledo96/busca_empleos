import { ComponentFixture, TestBed } from '@angular/core/testing';
import { formatDate } from '@angular/common';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Dashboard } from './dashboard';
import { PanelControl } from '../../componentes/panel-control/panel-control';
import { By } from '@angular/platform-browser';
import { PersistenciaDashboardService } from '../../servicios/persistencia-dashboard.service';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { Preferencias } from '../preferencias/preferencias';
import { DemoService } from '../../servicios/demo.service';
import { TablaOfertas } from '../../componentes/tabla-ofertas/tabla-ofertas';
import { Oferta } from '../../modelos/oferta.model';
import { Signal, signal } from '@angular/core';
import { toObservable } from '@angular/core/rxjs-interop';
import { filter, firstValueFrom } from 'rxjs';

const AHORA = Date.parse('2026-06-15T12:00:00Z');
const fechaHaceDias = (dias: number) => new Date(Date.now() - dias * 86400000).toISOString();

const ofertaSintetica = (id: number, vigencia: Oferta['vigencia_evaluacion'] = 'anterior', dias = 1): Oferta => ({
    id, titulo: `Oferta sintética ${id}`, empresa: 'Empresa de prueba', ubicacion: null, modalidad: null,
    descripcion: null, url: 'https://prueba.invalid', plataforma: 'linkedin', nivel_requerido: null,
    salario_min: null, salario_max: null, moneda: null, estado_evaluacion: 'rechazada', situacion_evaluacion: 'rechazada',
    razon_evaluacion: 'Evaluación anterior', porcentaje_match: 20, estado_postulacion: 'cv_enviado',
    fecha_publicacion: null, fecha_extraccion: fechaHaceDias(dias),
    datos_crudos: null, firma_criterios_evaluacion: null, vigencia_evaluacion: vigencia,
});

const ofertaReaparecida = (): Oferta => ({
    ...ofertaSintetica(1, 'anterior', 40),
    fecha_ultima_extraccion: fechaHaceDias(1),
    fecha_publicacion: '2026-05-01',
    situacion_evaluacion: 'por_confirmar',
    estado_evaluacion: 'pendiente',
    razon_evaluacion: 'Motivo sintético de confirmación',
    porcentaje_match: 60,
    fecha_postulacion: '2026-05-08',
    nota_postulacion: 'Seguimiento manual sintético',
});

// Controlo solamente el reloj del polling; Angular y los demás timers siguen reales.
function controlarPolling() {
    const intervalos = new Map<number, () => void>();
    const setIntervalReal = window.setInterval.bind(window);
    const clearIntervalReal = window.clearInterval.bind(window);
    let siguienteId = -1;
    spyOn(window, 'setInterval').and.callFake((callback: TimerHandler, periodo?: number, ...args: any[]) => {
        if (periodo !== 2000 || typeof callback !== 'function') {
            return setIntervalReal(callback, periodo, ...args);
        }
        const id = siguienteId--;
        intervalos.set(id, () => callback(...args));
        return id;
    });
    spyOn(window, 'clearInterval').and.callFake((id?: number) => {
        if (id !== undefined && intervalos.delete(id)) return;
        clearIntervalReal(id);
    });
    return {
        avanzar: () => [...intervalos.values()].forEach(callback => callback()),
        activos: () => intervalos.size,
    };
}

// Verifico respuestas persistidas con servicios HTTP reales, sin proveedor ni red.
describe('Reevaluación — aviso del perfil guardado', () => {
    let fixture: ComponentFixture<Preferencias>;
    let http: HttpTestingController;
    const url = 'http://localhost:3000/api';
    const datos = { id: 1, nombre: 'Perfil sintético', tecnologias_detalle: [], roles_objetivo_detalle: [] };

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            imports: [Preferencias],
            providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([]),
                provideNoopAnimations(), { provide: DemoService, useValue: { esModoDemo: () => false } }],
        }).compileComponents();
        http = TestBed.inject(HttpTestingController);
        fixture = TestBed.createComponent(Preferencias);
        fixture.autoDetectChanges();
        http.expectOne(`${url}/preferencias`).flush({ exito: true, datos, firma_criterios_evaluacion: 'inicial' });
        http.expectOne(`${url}/preferencias/cv-base`).flush({ exito: true,
            datos: { cv_base: null, cv_base_actualizado_en: null } });
        await fixture.whenStable();
    });

    afterEach(() => http.verify());

    it('ofrece selección solamente cuando PUT confirma un cambio relevante, sin evaluar al guardar', async () => {
        fixture.componentInstance.nombre = 'Borrador';
        await fixture.whenStable();
        expect(fixture.nativeElement.textContent).not.toContain('Tu perfil cambió.');
        fixture.componentInstance.guardar();
        http.expectOne(`${url}/preferencias`).flush({ exito: true, datos, cambio_criterios: true,
            firma_criterios_evaluacion: 'guardada' });
        await fixture.whenStable();
        expect(fixture.nativeElement.textContent).toContain('Tu perfil cambió.');
        const enlace = fixture.nativeElement.querySelector('a[href="/?reevaluar=1"]');
        expect(enlace).not.toBeNull();
        http.expectNone(req => req.method === 'POST');
        const nombre = fixture.nativeElement.querySelector('#nombre') as HTMLInputElement;
        nombre.value = 'Otro borrador sin confirmar';
        nombre.dispatchEvent(new Event('input', { bubbles: true }));
        await fixture.whenStable();
        expect(fixture.nativeElement.textContent).toContain('Cambios sin guardar');
        expect(fixture.nativeElement.textContent).toContain('Tu perfil cambió.');
    });

    it('no inventa invalidaciones al guardar sin cambio relevante', async () => {
        fixture.componentInstance.guardar();
        http.expectOne(`${url}/preferencias`).flush({ exito: true, datos, cambio_criterios: false });
        await fixture.whenStable();
        expect(fixture.nativeElement.textContent).not.toContain('Tu perfil cambió.');
        http.expectNone(req => req.method === 'POST');
    });
});

describe('Reevaluación — selección visible', () => {
    let fixture: ComponentFixture<TablaOfertas>;

    beforeEach(async () => {
        spyOn(Date, 'now').and.returnValue(AHORA);
        await TestBed.configureTestingModule({ imports: [TablaOfertas],
            providers: [provideHttpClient(), provideHttpClientTesting(), provideNoopAnimations()],
        }).compileComponents();
        fixture = TestBed.createComponent(TablaOfertas);
        fixture.componentRef.setInput('ofertas', [ofertaSintetica(1), ofertaSintetica(2, 'desconocida')]);
        fixture.autoDetectChanges();
        await fixture.whenStable();
    });

    it('confirma la cantidad y los 30 días antes de emitir los IDs seleccionados', async () => {
        const casilla = fixture.nativeElement.querySelector('input[aria-label="Seleccionar Oferta sintética 1"]') as HTMLInputElement;
        casilla.click();
        await fixture.whenStable();
        const boton = fixture.nativeElement.querySelector('[data-accion="reevaluar"]') as HTMLButtonElement;
        expect(boton).not.toBeNull();
        boton?.click();
        await fixture.whenStable();
        const confirmacion = fixture.nativeElement.querySelector('[aria-label="Confirmar reevaluación"]');
        expect(confirmacion?.textContent).toContain('1 oferta');
        expect(confirmacion?.textContent).toContain('30 días');
        expect(confirmacion?.textContent).toContain('la última detección o, si no está registrada, la primera');
        expect(confirmacion?.textContent).toContain('perfil guardado');
        expect(confirmacion?.textContent).toContain('pagas');
    });

    it('muestra fallo separado junto al resultado anterior en tabla y cards', async () => {
        fixture.componentRef.setInput('ofertas', [{ ...ofertaSintetica(1), ultimo_intento_evaluacion: 'fallo_tecnico', evaluacion_error_mensaje: 'Timeout sintético' }]);
        await fixture.whenStable();
        for (const vista of ['.vista-desktop', '.vista-mobile']) {
            const texto = fixture.nativeElement.querySelector(vista).textContent;
            expect(texto).toContain('Timeout sintético');
            expect(texto).toContain('Resultado anterior conservado');
            expect(texto).toContain('20');
            expect(texto).toContain('Rechazada');
        }
    });

    it('identifica evaluaciones anteriores y desconocidas por texto en tabla y cards', () => {
        for (const vista of ['.vista-desktop', '.vista-mobile']) {
            const texto = fixture.nativeElement.querySelector(vista).textContent;
            expect(texto).toContain('Evaluación anterior');
            expect(texto).toContain('Vigencia desconocida');
        }
    });

    it('selecciona una oferta desde cards y solo la emite después de confirmar', async () => {
        const emitir = spyOn(fixture.componentInstance.reevaluarSeleccionadas, 'emit');
        const casilla = fixture.nativeElement.querySelector('input[aria-label="Seleccionar en tarjeta Oferta sintética 2"]') as HTMLInputElement;
        casilla.click();
        await fixture.whenStable();
        (fixture.nativeElement.querySelector('[data-accion="reevaluar"]') as HTMLButtonElement).click();
        await fixture.whenStable();
        expect(emitir).not.toHaveBeenCalled();
        (fixture.nativeElement.querySelector('[data-accion="confirmar-reevaluacion"]') as HTMLButtonElement).click();
        expect(emitir).toHaveBeenCalledOnceWith([2]);
        expect(fixture.componentInstance.seleccionadas().size).toBe(0);
    });

    it('habilita la confirmación en la tabla independiente para una oferta reaparecida', async () => {
        fixture.componentRef.setInput('ofertas', [ofertaReaparecida()]);
        await fixture.whenStable();
        const raiz = fixture.nativeElement as HTMLElement;
        const emitir = spyOn(fixture.componentInstance.reevaluarSeleccionadas, 'emit');
        raiz.querySelector<HTMLInputElement>('input[aria-label="Seleccionar Oferta sintética 1"]')!.click();
        await fixture.whenStable();
        const boton = raiz.querySelector<HTMLButtonElement>('[data-accion="reevaluar"]')!;
        expect(boton.disabled).withContext('primera detección hace 40 días; última hace 1 día').toBeFalse();
        expect(emitir).not.toHaveBeenCalled();
        if (boton.disabled) return;
        boton.click();
        await fixture.whenStable();
        expect(raiz.querySelector('[aria-label="Confirmar reevaluación"]')).not.toBeNull();
        expect(emitir).not.toHaveBeenCalled();
    });

    it('permite históricos solo con alcance completo, más de 200 recientes, y bloquea ocupación y demo', async () => {
        const componente = fixture.componentInstance;
        fixture.componentRef.setInput('ofertas', [ofertaSintetica(1, 'anterior', 31)]);
        await fixture.whenStable();
        componente.toggleSeleccion(1);
        componente.solicitarReevaluacion();
        expect(componente.confirmandoReevaluacion()).toBeFalse();
        fixture.componentRef.setInput('alcanceHistorial', 'completo');
        await fixture.whenStable();
        expect(componente.seleccionReevaluable()).toBeTrue();
        fixture.componentRef.setInput('alcanceHistorial', 'reciente');
        await fixture.whenStable();
        expect(componente.seleccionReevaluable()).toBeFalse();
        componente.limpiarSeleccion();
        fixture.componentRef.setInput('ofertas', Array.from({ length: 201 }, (_, i) => ofertaSintetica(i + 1)));
        await fixture.whenStable();
        componente.toggleSeleccionarTodas();
        expect(componente.seleccionReevaluable()).toBeTrue();
        expect(componente.cantidadLotesReevaluacion()).toBe(2);
        fixture.componentRef.setInput('evaluacionOcupada', true);
        componente.solicitarReevaluacion();
        expect(componente.confirmandoReevaluacion()).toBeFalse();
        fixture.componentRef.setInput('evaluacionOcupada', false);
        fixture.componentRef.setInput('modoDemo', true);
        componente.solicitarReevaluacion();
        expect(componente.confirmandoReevaluacion()).toBeFalse();
    });

    it('preserva selección multipágina, desmarcado individual y selección global filtrada (46, 190 y 250 IDs)', async () => {
        const ofertas = Array.from({ length: 46 }, (_, i) => ({
            ...ofertaSintetica(i + 1), titulo: i >= 40 ? `Grupo reciente ${i + 1}` : `Oferta sintética ${i + 1}`,
        }));
        fixture.componentRef.setInput('ofertas', ofertas);
        await fixture.whenStable();
        const cabecera = () => fixture.nativeElement.querySelector('input[aria-label="Seleccionar ofertas de esta página"]') as HTMLInputElement;
        cabecera().click();
        await fixture.whenStable();
        expect(fixture.componentInstance.seleccionadas().size).toBe(20);
        expect(cabecera().checked).toBeTrue();

        (fixture.nativeElement.querySelector('.p-paginator-next') as HTMLButtonElement).click();
        await fixture.whenStable();
        expect(fixture.componentInstance.seleccionadas().size).toBe(20);
        expect(cabecera().checked).toBeFalse();
        expect(cabecera().indeterminate).toBeFalse();

        cabecera().click();
        await fixture.whenStable();
        expect(fixture.componentInstance.seleccionadas().size).toBe(40);
        expect(cabecera().checked).toBeTrue();

        (fixture.nativeElement.querySelector('.p-paginator-prev') as HTMLButtonElement).click();
        await fixture.whenStable();
        (fixture.nativeElement.querySelector('input[aria-label="Seleccionar Oferta sintética 1"]') as HTMLInputElement).click();
        await fixture.whenStable();
        expect(fixture.componentInstance.seleccionadas().size).toBe(39);
        expect(cabecera().indeterminate).toBeTrue();

        (fixture.nativeElement.querySelector('[data-accion="seleccionar-todas-filtradas"]') as HTMLButtonElement).click();
        await fixture.whenStable();
        expect(fixture.componentInstance.seleccionadas().size).toBe(46);

        const buscador = fixture.nativeElement.querySelector('#filtro-busqueda-input') as HTMLInputElement;
        buscador.value = 'Grupo reciente';
        buscador.dispatchEvent(new Event('input', { bubbles: true }));
        await fixture.whenStable();
        expect([...fixture.componentInstance.seleccionadas()].sort((a, b) => a - b)).toEqual([41, 42, 43, 44, 45, 46]);
        expect(fixture.componentInstance.excluidasSeleccion()).toBe(40);

        (fixture.nativeElement.querySelector('[data-accion="deseleccionar-todas"]') as HTMLButtonElement).click();
        await fixture.whenStable();
        expect(fixture.componentInstance.seleccionadas().size).toBe(0);

        buscador.value = '';
        buscador.dispatchEvent(new Event('input', { bubbles: true }));
        await fixture.whenStable();

        for (const total of [190, 250]) {
            fixture.componentRef.setInput('ofertas', Array.from({ length: total }, (_, i) => ofertaSintetica(i + 1)));
            await fixture.whenStable();
            fixture.componentInstance.seleccionarTodasFiltradas();
            await fixture.whenStable();
            expect(fixture.componentInstance.seleccionadas().size).toBe(total);
            expect(fixture.componentInstance.seleccionReevaluable()).toBeTrue();
            expect(fixture.componentInstance.cantidadLotesReevaluacion()).toBe(Math.ceil(total / 200));
            fixture.componentInstance.solicitarReevaluacion();
            await fixture.whenStable();
            const confirmacion = fixture.nativeElement.querySelector('[aria-label="Confirmar reevaluación"]') as HTMLElement;
            expect(confirmacion.textContent).toContain(`${total} ofertas`);
            if (total > 200) expect(confirmacion.textContent).toContain('2 grupos secuenciales');
            fixture.componentInstance.limpiarSeleccion();
            await fixture.whenStable();
        }
    });

    it('revalida selección al filtrar, cambiar tamaño o refrescar sin perder IDs aún válidos', async () => {
        const componente = fixture.componentInstance;
        componente.toggleSeleccion(1);
        componente.toggleSeleccion(2);
        window.dispatchEvent(new Event('resize'));
        expect([...componente.seleccionadas()]).toEqual([1, 2]);

        const buscador = fixture.nativeElement.querySelector('#filtro-busqueda-input') as HTMLInputElement;
        buscador.value = 'Oferta sintética 2';
        buscador.dispatchEvent(new Event('input'));
        await fixture.whenStable();
        expect([...componente.seleccionadas()]).toEqual([2]);
        expect(componente.excluidasSeleccion()).toBe(1);

        buscador.value = '';
        buscador.dispatchEvent(new Event('input'));
        fixture.componentRef.setInput('ofertas', Array.from({ length: 25 }, (_, i) => ofertaSintetica(i + 1)));
        await fixture.whenStable();
        componente.toggleSeleccion(1);
        componente.irAPaginaCards(1);
        expect([...componente.seleccionadas()].sort((a, b) => a - b)).toEqual([1, 2]);
        componente.toggleSeleccion(21);
        fixture.componentRef.setInput('ofertas', [ofertaSintetica(2)]);
        await fixture.whenStable();
        expect([...componente.seleccionadas()]).toEqual([2]);
        expect(componente.confirmandoReevaluacion()).toBeFalse();
    });
});

describe('Reevaluación — recorrido HTTP y DOM integrado', () => {
    const url = 'http://localhost:3000/api';
    let http: HttpTestingController;
    let harness: RouterTestingHarness;
    let reloj: ReturnType<typeof controlarPolling>;
    const progreso = (activo: boolean) => ({ exito: true, datos: { activo, total: 1,
        evaluadas: activo ? 0 : 1, aprobadas: activo ? 0 : 1, rechazadas: 0, errores: 0, porcentaje: activo ? 0 : 100 } });
    const sincronizacion = (datos: Oferta[]) => ({ exito: true, datos, completada: true,
        cursor_siguiente: null, fecha_corte: '2026-01-01', max_id: 3, total_inicial: datos.length });
    const esSincronizacion = (req: { method: string; url: string }) =>
        req.method === 'GET' && req.url === `${url}/ofertas/sincronizacion`;
    const ofertaConResultado = (): Oferta => ({
        ...ofertaReaparecida(), estado_evaluacion: 'aprobada', situacion_evaluacion: 'aprobada',
        razon_evaluacion: 'Resultado actualizado por la evaluación aceptada', porcentaje_match: 90,
        explicacion_evaluacion: {
            desglose_disponible: true, cumplidos: [{ requisito: 'Requisito sintético', tipo: 'obligatorio' }],
            no_cumplidos: [], por_confirmar: [], exclusiones: [],
        },
    });
    const demo = signal(false);

    beforeEach(async () => {
        spyOn(Date, 'now').and.returnValue(AHORA);
        demo.set(false);
        await TestBed.configureTestingModule({
            providers: [provideHttpClient(), provideHttpClientTesting(), provideNoopAnimations(),
                provideRouter([{ path: 'preferencias', component: Preferencias }, { path: '', component: Dashboard }]),
                { provide: DemoService, useValue: { esModoDemo: demo } }],
        }).compileComponents();
        // Ejercito el fallback existente sin depender del almacenamiento de otros tests.
        spyOn(indexedDB, 'open').and.throwError('IndexedDB sintético no disponible');
        TestBed.inject(PersistenciaDashboardService).limpiarCache();
        http = TestBed.inject(HttpTestingController);
        reloj = controlarPolling();
        harness = await RouterTestingHarness.create();
        harness.fixture.autoDetectChanges();
    });

    afterEach(() => {
        harness.fixture.destroy();
        expect(reloj.activos()).toBe(0);
        reloj.avanzar();
        http.expectNone(`${url}/evaluacion/progreso`);
        http.verify();
        TestBed.inject(PersistenciaDashboardService).limpiarCache();
    });

    const esperar = <T>(estado: Signal<T>, condicion: (valor: T) => boolean) => firstValueFrom(
        toObservable(estado, { injector: harness.routeDebugElement!.injector }).pipe(filter(condicion))
    );

    async function abrirDashboardIndividual(demorarEstado = false, ruta = '/') {
        await harness.navigateByUrl(ruta);
        http.expectOne(`${url}/preferencias`).flush({ exito: true, datos: {} });
        http.expectOne(`${url}/automatizacion/estado`).flush({ exito: true, datos: { activo: false } });
        const cicloInicial = http.expectOne(`${url}/automatizacion/progreso`);
        http.expectOne(`${url}/automatizacion/historial`).flush({ exito: true, datos: [] });
        const evaluacionInicial = http.expectOne(`${url}/evaluacion/progreso`);
        if (!demorarEstado) {
            cicloInicial.flush({ exito: true, datos: { activo: false } });
            evaluacionInicial.flush(progreso(false));
        }
        http.expectOne(`${url}/scraping/previsualizacion`).flush({ exito: true, datos: { plataformas: [] } });
        const dashboard = harness.routeDebugElement!.componentInstance as Dashboard;
        await esperar(dashboard.estadoOperativoSincronizacion, estado => estado?.estado === 'en_progreso');
        http.expectOne(req => req.url === `${url}/ofertas/sincronizacion`).flush(sincronizacion([
            ofertaReaparecida(), ofertaSintetica(2), ofertaSintetica(3, 'actual', 31),
        ]));
        await esperar(dashboard.sincronizando, activo => !activo);
        const panel = harness.routeDebugElement!.query(By.directive(PanelControl)).componentInstance as PanelControl;
        const oferta = dashboard.ofertas()[0];
        dashboard.mostrarDetalle(oferta);
        await harness.fixture.whenStable();
        expect(dashboard.lecturaOfertasConfirmada()).toBeTrue();
        return { dashboard, panel, oferta, cicloInicial, evaluacionInicial };
    }

    it('#154 espera el estado inicial de evaluación y ciclo aunque ya tenga ofertas vigentes', async () => {
        const { dashboard, cicloInicial, evaluacionInicial } = await abrirDashboardIndividual(true);
        const intentar = () => {
            dashboard.prepararReevaluacionIndividual();
            expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
            dashboard.confirmarReevaluacionIndividual();
            const inicios = http.match(req => req.method === 'POST');
            expect(inicios.length).toBe(0);
            inicios.forEach(inicio => inicio.flush({}, { status: 409, statusText: 'Conflicto' }));
        };
        intentar();
        cicloInicial.flush({ exito: true, datos: { activo: false } });
        intentar();
        evaluacionInicial.flush(progreso(true));
        await harness.fixture.whenStable();
        intentar();
    });

    for (const [vista, ruta] of [['agrupadas', '/'], ['reevaluables', '/?reevaluar=1']]) {
        it(`#154 conserva la selección en ${vista} y concilia sólo las filas de su nueva lectura HTTP`, async () => {
            const { dashboard } = await abrirDashboardIndividual(false, ruta);
            dashboard.dialogoVisible.set(false);
            const raiz = harness.routeNativeElement!;
            if (ruta === '/') {
                [...raiz.querySelectorAll<HTMLButtonElement>('.resultados__ambitos button')]
                    .find(boton => boton.textContent?.trim() === 'Mis postulaciones')!.click();
            }
            await harness.fixture.whenStable();
            const seleccion = (id = 1) => raiz.querySelector<HTMLInputElement>(`input[aria-label="Seleccionar Oferta sintética ${id}"]`);
            const confirmar = () => raiz.querySelector<HTMLButtonElement>('[data-accion="confirmar-reevaluacion"]');
            const consultar = () => raiz.querySelector<HTMLButtonElement>('[aria-label="Consultar estado de evaluación"]')!;
            const progresoUrl = `${url}/evaluacion/progreso`;
            seleccion()!.click();
            seleccion(2)!.click();
            await harness.fixture.whenStable();
            expect(seleccion(2)?.checked).toBeTrue();
            raiz.querySelector<HTMLButtonElement>('[data-accion="reevaluar"]')!.click();
            await harness.fixture.whenStable();
            expect(confirmar()?.disabled).toBeFalse();
            const tabla = harness.routeDebugElement!.query(By.directive(TablaOfertas)).componentInstance as TablaOfertas;
            tabla.estadoBulkSeleccionado = 'descartada';

            raiz.querySelector<HTMLButtonElement>('[aria-label="Evaluar ofertas pendientes con IA"]')!.click();
            const global = http.expectOne({ method: 'POST', url: `${url}/evaluacion/ejecutar` });
            expect(global.request.body).toEqual({});
            await harness.fixture.whenStable();
            expect(confirmar()?.disabled).toBeTrue();
            global.flush({ exito: true, en_curso: true });
            for (let i = 0; i < 5; i++) {
                reloj.avanzar();
                http.expectOne({ method: 'GET', url: progresoUrl }).flush({}, { status: 429, statusText: 'Límite' });
            }
            await harness.fixture.whenStable();
            expect(confirmar()?.disabled).toBeTrue();
            expect(raiz.querySelector<HTMLButtonElement>('[aria-label="Aplicar acción masiva"]')?.disabled).toBeFalse();
            confirmar()?.click();
            await harness.fixture.whenStable();
            expect(seleccion()?.checked).toBeTrue();
            expect(seleccion(2)?.checked).toBeTrue();
            http.expectNone(req => req.method === 'POST' || req.url === progresoUrl);

            const persistencia = TestBed.inject(PersistenciaDashboardService);
            const compartidas = new Map<number, Oferta>();
            const leerCompartidas = spyOn(persistencia, 'obtenerOfertasSincronizadas')
                .and.callFake(async () => structuredClone([...compartidas.values()]));
            const limpiarCompartidas = spyOn(persistencia, 'limpiarSincronizacion')
                .and.callFake(async () => compartidas.clear());
            const escribirCompartidas = spyOn(persistencia, 'guardarBloqueSincronizacion').and.callFake(async bloque => {
                for (const oferta of bloque) compartidas.set(oferta.id, structuredClone(oferta));
                return { fallback: false, total: compartidas.size };
            });
            const guardarCache = spyOn(persistencia, 'guardarCache');
            dashboard.cargarDatos();
            await esperar(dashboard.estadoOperativoSincronizacion, estado => estado?.estado === 'en_progreso');
            const anterior = http.expectOne(esSincronizacion);
            const estadoAnterior = dashboard.estadoOperativoSincronizacion();
            consultar().click();
            const lectura = http.expectOne({ method: 'GET', url: progresoUrl });
            await harness.fixture.whenStable();
            expect(confirmar()?.disabled).toBeTrue();
            lectura.flush(progreso(false));
            await harness.fixture.whenStable();
            expect(seleccion()?.checked).toBeTrue();
            expect(seleccion(2)?.checked).toBeTrue();
            expect(confirmar()?.disabled).toBeTrue();
            expect(reloj.activos()).toBe(0);
            http.expectNone(req => req.method === 'POST');
            http.expectNone(esSincronizacion);
            const noElegible = (oferta: Oferta): Oferta => ({
                ...oferta, estado_postulacion: 'no_postulado', fecha_extraccion: fechaHaceDias(31),
                fecha_ultima_extraccion: fechaHaceDias(31),
            });
            anterior.flush(sincronizacion([noElegible(ofertaReaparecida()), ofertaSintetica(2)]));
            await esperar(dashboard.estadoOperativoSincronizacion, estado => estado !== estadoAnterior
                && estado?.estado === 'en_progreso' && estado.total_inicial === 0);
            const conciliacion = http.expectOne(esSincronizacion);
            expect(conciliacion.request.params.has('cursor')).toBeFalse();
            // Otra pestaña escribe un snapshot con los mismos IDs y total, pero sin el resultado nuevo.
            const snapshotAjeno = [ofertaReaparecida(), ofertaSintetica(2), ofertaSintetica(3)];
            for (const oferta of snapshotAjeno) compartidas.set(oferta.id, structuredClone(oferta));
            await harness.fixture.whenStable();
            expect(seleccion()?.checked).withContext('la respuesta previa no cambia la selección').toBeTrue();
            expect(confirmar()?.disabled).toBeTrue();

            conciliacion.flush({ ...sincronizacion([noElegible(ofertaSintetica(2))]),
                completada: false, cursor_siguiente: 'siguiente', total_inicial: 3 });
            await esperar(dashboard.estadoOperativoSincronizacion, estado => estado?.recibidos === 1);
            const ultimoBloque = http.expectOne(esSincronizacion);
            await harness.fixture.whenStable();
            expect(seleccion(2)?.checked).withContext('un bloque parcial no cambia la selección').toBeTrue();
            expect(confirmar()?.disabled).toBeTrue();
            expect(guardarCache).not.toHaveBeenCalled();
            http.expectNone(req => req.method !== 'GET' || req.url === progresoUrl);
            const resultado = ofertaConResultado();
            ultimoBloque.flush({ ...sincronizacion([resultado, ofertaSintetica(3, 'actual', 31)]), total_inicial: 3 });
            await esperar(dashboard.sincronizando, activo => !activo);
            await harness.fixture.whenStable();
            expect([...compartidas.values()]).toEqual(snapshotAjeno);
            expect(limpiarCompartidas).withContext('sólo la carga normal limpia el snapshot').toHaveBeenCalledTimes(1);
            expect(escribirCompartidas).withContext('sólo la carga normal escribe el snapshot').toHaveBeenCalledTimes(1);
            expect(leerCompartidas).withContext('sólo la carga normal lee el snapshot').toHaveBeenCalledTimes(1);
            expect(dashboard.fallbackSincronizacion()).toBeFalse();
            expect(dashboard.mensajeEstado()).toBeNull();
            expect(guardarCache).toHaveBeenCalledTimes(1);
            expect(guardarCache.calls.mostRecent().args[0].ofertas.find(oferta => oferta.id === 1)).toEqual(resultado);
            expect(seleccion()?.checked).toBeTrue();
            expect(seleccion(2)).toBeNull();
            expect(confirmar()).toBeNull();
            dashboard.mostrarDetalle(dashboard.ofertas().find(oferta => oferta.id === 1)!);
            await harness.fixture.whenStable();
            expect(raiz.textContent).toContain('Ver desglose y evidencias del matching');
            expect(raiz.querySelector('.btn-reevaluar-oferta')).toBeNull();
            dashboard.prepararReevaluacionIndividual();
            expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
            dashboard.confirmarReevaluacionIndividual();
            http.expectNone(req => req.method !== 'GET');
            dashboard.dialogoVisible.set(false);
            await harness.fixture.whenStable();

            raiz.querySelector<HTMLButtonElement>('[data-accion="reevaluar"]')!.click();
            await harness.fixture.whenStable();
            expect(confirmar()?.disabled).toBeFalse();
            confirmar()?.click();
            const explicito = http.expectOne({ method: 'POST', url: `${url}/evaluacion/ejecutar` });
            expect(explicito.request.body).toEqual({ ids: [1] });
            explicito.flush({ exito: true, en_curso: false });
            await harness.fixture.whenStable();
            expect(seleccion()?.checked).toBeFalse();
            expect(confirmar()).toBeNull();
        });
    }

    for (const { proceso, status } of [
        { proceso: 'evaluación', status: 429 }, { proceso: 'evaluación', status: 503 },
        { proceso: 'ciclo', status: 403 }, { proceso: 'ciclo', status: 503 },
    ]) {
        it(`#154 recupera por GET la lectura inicial de ${proceso} tras HTTP ${status}`, async () => {
            const { dashboard, panel, cicloInicial, evaluacionInicial } = await abrirDashboardIndividual(true);
            const esEvaluacion = proceso === 'evaluación';
            const inicial = esEvaluacion ? evaluacionInicial : cicloInicial;
            const otra = esEvaluacion ? cicloInicial : evaluacionInicial;
            const urlProgreso = inicial.request.url;
            const estadoRecuperadoActivo = status !== 503;
            const raiz = harness.routeNativeElement!;
            const consultar = () => raiz.querySelector<HTMLButtonElement>(`[aria-label="Consultar estado ${esEvaluacion ? 'de evaluación' : 'del ciclo'}"]`);
            const boton = () => raiz.querySelector<HTMLButtonElement>('.btn-reevaluar-oferta')!;
            const reintentos: (() => void)[] = [];
            const setTimeoutReal = window.setTimeout.bind(window);
            spyOn(window, 'setTimeout').and.callFake((callback: TimerHandler, espera?: number, ...args: any[]) => {
                if (espera !== 2000 || typeof callback !== 'function') return setTimeoutReal(callback, espera, ...args);
                return -reintentos.push(() => callback(...args));
            });
            const rechazar = (solicitud: typeof inicial, codigo: number) =>
                solicitud.flush({}, { status: codigo, statusText: 'Lectura no disponible' });
            const bloqueada = () => {
                expect(boton().disabled).toBeTrue();
                dashboard.prepararReevaluacionIndividual();
                dashboard.confirmarReevaluacionIndividual();
                expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
                http.expectNone(req => req.method === 'POST');
            };

            bloqueada();
            rechazar(inicial, status);
            if (status === 503) {
                for (let i = 0; i < 3; i++) {
                    expect(reintentos.length).toBe(1);
                    reintentos.shift()!();
                    rechazar(http.expectOne({ method: 'GET', url: urlProgreso }), status);
                }
            }
            await harness.fixture.whenStable();
            bloqueada();
            expect(reintentos.length).toBe(0);
            expect(consultar()?.disabled).toBeFalse();
            if (!consultar()) return;

            for (const codigo of [503, 429, null]) {
                consultar()!.click();
                const lectura = http.expectOne({ method: 'GET', url: urlProgreso });
                await harness.fixture.whenStable();
                expect(consultar()?.disabled).toBeTrue();
                bloqueada();
                panel.ejecutarEvaluacion([1]);
                http.expectNone(req => req.method === 'POST');
                if (codigo) rechazar(lectura, codigo);
                else if (esEvaluacion) lectura.flush(progreso(estadoRecuperadoActivo));
                else lectura.flush({ exito: true, datos: { activo: estadoRecuperadoActivo, porcentaje: 0, pasos: [] } });
                await harness.fixture.whenStable();
                expect(reintentos.length).toBe(0);
                expect(reloj.activos()).toBe(!codigo && estadoRecuperadoActivo ? 1 : 0);
                http.expectNone(req => req.method === 'POST' || req.url === urlProgreso);
                if (codigo) {
                    expect(consultar()?.disabled).toBeFalse();
                    bloqueada();
                }
            }
            expect(consultar()).toBeNull();
            bloqueada();
            otra.flush(progreso(false));
            await harness.fixture.whenStable();
            expect(boton().disabled).toBe(estadoRecuperadoActivo);
            expect(esEvaluacion ? panel.evaluando() : panel.ejecutandoCiclo()).toBe(estadoRecuperadoActivo);
            expect(raiz.textContent).not.toContain('Evaluación iniciada');
            expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
            http.expectNone(req => req.method === 'POST');
        });
    }

    for (const via of ['dashboard', 'llamada directa al panel']) {
        it(`#154 mantiene exclusivo el POST global pendiente ante ${via} tras un GET inicial interrumpido`, async () => {
            const { dashboard, panel, cicloInicial, evaluacionInicial } = await abrirDashboardIndividual(true);
            const raiz = harness.routeNativeElement!;
            cicloInicial.flush({ exito: true, datos: { activo: false } });
            raiz.querySelector<HTMLButtonElement>('[aria-label="Evaluar ofertas pendientes con IA"]')!.click();
            const inicioGlobal = http.expectOne(req => req.method === 'POST' && req.url === `${url}/evaluacion/ejecutar`);
            expect(inicioGlobal.request.body).toEqual({});
            evaluacionInicial.flush({ exito: true, datos: {
                ...progreso(false).datos, estado: 'error', mensaje_error: 'Evaluación interrumpida por reinicio.',
            } });
            await harness.fixture.whenStable();

            expect(panel.evaluando()).toBeFalse();
            expect(panel.busquedaOcupada()).toBeTrue();
            if (via === 'dashboard') {
                const accionIndividual = raiz.querySelector<HTMLButtonElement>('.btn-reevaluar-oferta')!;
                expect(accionIndividual.disabled).toBeTrue();
                accionIndividual.click();
                dashboard.prepararReevaluacionIndividual();
                expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
                dashboard.confirmarReevaluacionIndividual();
            } else {
                panel.ejecutarEvaluacion([1]);
            }
            http.expectNone(req => req.method === 'POST');
            expect(reloj.activos()).toBe(0);

            inicioGlobal.flush({ exito: true, en_curso: true });
            expect(panel.evaluando()).toBeTrue();
            expect(reloj.activos()).toBe(1);
            dashboard.prepararReevaluacionIndividual();
            expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
            http.expectNone(req => req.method === 'POST');
        });
    }

    it('#154 ignora la interrupción antigua después de aceptar el POST global y conserva su seguimiento', async () => {
        const { dashboard, panel, cicloInicial, evaluacionInicial } = await abrirDashboardIndividual(true);
        const raiz = harness.routeNativeElement!;
        const ofertas = dashboard.ofertas();
        const progresoUrl = `${url}/evaluacion/progreso`;
        const botonGlobal = raiz.querySelector<HTMLButtonElement>('[aria-label="Evaluar ofertas pendientes con IA"]')!;
        cicloInicial.flush({ exito: true, datos: { activo: false } });
        botonGlobal.click();
        const inicio = http.expectOne({ method: 'POST', url: `${url}/evaluacion/ejecutar` });
        expect(inicio.request.body).toEqual({});
        inicio.flush({ exito: true, en_curso: true });
        expect(panel.estadoProcesosConfirmado()).toBeTrue();
        expect(reloj.activos()).toBe(1);

        reloj.avanzar();
        const actual = progreso(true);
        http.expectOne({ method: 'GET', url: progresoUrl }).flush(actual);
        http.expectOne(`${url}/ofertas`).flush({ exito: true, datos: ofertas });
        evaluacionInicial.flush({ exito: true, datos: {
            ...progreso(false).datos, estado: 'error', mensaje_error: 'Evaluación antigua interrumpida por reinicio.',
        } });
        await harness.fixture.whenStable();
        expect(panel.evaluando()).toBeTrue();
        expect(panel.progresoEvaluacion()).toEqual(actual.datos);
        expect(raiz.textContent).not.toContain('Evaluación antigua interrumpida por reinicio.');
        expect(botonGlobal.disabled).toBeTrue();
        expect(reloj.activos()).toBe(1);
        dashboard.prepararReevaluacionIndividual();
        expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
        dashboard.confirmarReevaluacionIndividual();
        http.expectNone(req => req.method === 'POST');
        panel.ejecutarEvaluacion([1]);
        http.expectNone(req => req.method === 'POST');

        reloj.avanzar();
        http.expectOne({ method: 'GET', url: progresoUrl }).flush({ exito: true, datos: {
            ...progreso(false).datos, estado: 'cancelado',
        } });
        http.expectOne(`${url}/ofertas`).flush({ exito: true, datos: ofertas });
        await esperar(dashboard.estadoOperativoSincronizacion, estado => estado?.estado === 'en_progreso');
        http.expectOne(req => req.url === `${url}/ofertas/sincronizacion`).flush(sincronizacion(ofertas));
        await esperar(dashboard.sincronizando, activo => !activo);
        expect(panel.busquedaOcupada()).toBeFalse();
        expect(panel.estadoProcesosConfirmado()).toBeTrue();
        expect(reloj.activos()).toBe(0);
        http.expectNone(req => req.method === 'POST');
    });

    for (const respuestaAnterior of ['terminal', 'HTTP 401']) {
        it(`#154 ignora un sondeo anterior (${respuestaAnterior}) mientras el sondeo de la evaluación aceptada sigue en vuelo`, async () => {
            const { dashboard, panel, cicloInicial, evaluacionInicial } = await abrirDashboardIndividual(true);
            const raiz = harness.routeNativeElement!;
            const progresoUrl = `${url}/evaluacion/progreso`;
            cicloInicial.flush({ exito: true, datos: { activo: false } });
            raiz.querySelector<HTMLButtonElement>('[aria-label="Evaluar ofertas pendientes con IA"]')!.click();
            const inicio = http.expectOne({ method: 'POST', url: `${url}/evaluacion/ejecutar` });
            expect(inicio.request.body).toEqual({});
            const anterior = progreso(true);
            evaluacionInicial.flush({ ...anterior, datos: { ...anterior.datos, porcentaje: 60 } });
            reloj.avanzar();
            const sondeoAnterior = http.expectOne({ method: 'GET', url: progresoUrl });

            inicio.flush({ exito: true, en_curso: true });
            expect(reloj.activos()).toBe(1);
            reloj.avanzar();
            const sondeoActual = http.expectOne({ method: 'GET', url: progresoUrl });
            const antesDeResponder = panel.progresoEvaluacion();
            if (respuestaAnterior === 'terminal') {
                sondeoAnterior.flush({ exito: true, datos: { ...progreso(false).datos, estado: 'completado' } });
            } else {
                sondeoAnterior.flush({}, { status: 401, statusText: 'No autorizado' });
            }
            await harness.fixture.whenStable();
            expect(panel.evaluando()).toBeTrue();
            expect(panel.progresoEvaluacion()).toEqual(antesDeResponder);
            expect(panel.errorEvaluacion()).toBeNull();
            expect(raiz.textContent).not.toContain('Evaluación completada');
            expect(reloj.activos()).toBe(1);
            panel.ejecutarEvaluacion([1]);
            http.expectNone(req => req.method === 'POST');
            reloj.avanzar();
            http.expectNone(req => req.url === progresoUrl || req.url.startsWith(`${url}/ofertas`));

            const actual = progreso(true);
            sondeoActual.flush(actual);
            http.expectOne(`${url}/ofertas`).flush({ exito: true, datos: dashboard.ofertas() });
            expect(panel.progresoEvaluacion()).toEqual(actual.datos);
            reloj.avanzar();
            http.expectOne({ method: 'GET', url: progresoUrl }).flush(actual);
            http.expectOne(`${url}/ofertas`).flush({ exito: true, datos: dashboard.ofertas() });
            http.expectNone(req => req.method === 'POST');
        });
    }

    for (const status of [409, 429]) {
        it(`#154 HTTP ${status}: exige una consulta manual que confirme inactividad y una nueva decisión`, async () => {
            const { dashboard, panel, oferta } = await abrirDashboardIndividual();
            const anterior = structuredClone(oferta);
            const raiz = harness.routeNativeElement!;
            const consultar = () => raiz.querySelector<HTMLButtonElement>('[aria-label="Consultar estado de evaluación"]')!;
            const progresoUrl = `${url}/evaluacion/progreso`;
            const sinEnvio = () => {
                dashboard.confirmarReevaluacionIndividual();
                expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
                http.expectNone(req => req.method === 'POST');
            };
            const bloqueada = () => {
                dashboard.prepararReevaluacionIndividual();
                expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
                sinEnvio();
            };

            dashboard.prepararReevaluacionIndividual();
            expect(dashboard.reevaluacionIndividualPreparada()).toBeTrue();
            dashboard.confirmarReevaluacionIndividual();
            const inicio = http.expectOne(req => req.method === 'POST' && req.url === `${url}/evaluacion/ejecutar`);
            expect(inicio.request.body).toEqual({ ids: [1] });
            if (status === 409) {
                inicio.flush({}, { status, statusText: 'Conflicto' });
            } else {
                inicio.flush({ exito: true, en_curso: true });
                for (let i = 0; i < 5; i++) {
                    expect(reloj.activos()).toBe(1);
                    reloj.avanzar();
                    http.expectOne({ method: 'GET', url: progresoUrl })
                        .flush({}, { status, statusText: 'Límite de solicitudes' });
                }
            }

            expect(reloj.activos()).toBe(0);
            reloj.avanzar();
            http.expectNone(progresoUrl);
            expect(panel.evaluando()).toBeFalse();
            expect(panel.estadoProcesosConfirmado()).toBeFalse();
            expect(dashboard.ofertas()[0]).toEqual(anterior);
            await harness.fixture.whenStable();
            expect(raiz.textContent).toContain(status === 409 ? 'Ya hay un proceso en curso' : 'No pude confirmar cómo terminó la evaluación');
            expect(raiz.textContent).not.toContain('Evaluación completada');
            expect(consultar()).not.toBeNull();
            if (!consultar()) return;

            dashboard.mostrarDetalle(oferta);
            bloqueada();
            panel.ejecutarEvaluacion([oferta.id]);
            http.expectNone(req => req.method === 'POST');
            for (const lectura of [{ exito: false }, progreso(true), progreso(false)]) {
                consultar().click();
                await harness.fixture.whenStable();
                expect(consultar().disabled).toBeTrue();
                bloqueada();
                http.expectOne({ method: 'GET', url: progresoUrl }).flush(lectura);
                await harness.fixture.whenStable();
                expect(reloj.activos()).toBe(0);
                http.expectNone(req => req.method === 'POST' || req.url === progresoUrl);
                if (!lectura.exito || !('datos' in lectura) || lectura.datos.activo) {
                    bloqueada();
                    http.expectNone(esSincronizacion);
                }
            }
            if (status === 429) {
                bloqueada();
                panel.ejecutarEvaluacion([oferta.id]);
                http.expectNone(req => req.method === 'POST');
                http.expectOne(esSincronizacion).flush(sincronizacion([ofertaConResultado()]));
                await esperar(dashboard.sincronizando, activo => !activo);
                await harness.fixture.whenStable();
                expect(dashboard.ofertas()).toEqual([ofertaConResultado()]);
                expect(raiz.textContent).toContain('Ver desglose y evidencias del matching');
                expect(raiz.querySelector('.btn-reevaluar-oferta')).toBeNull();
                bloqueada();
            } else {
                http.expectNone(req => req.url.startsWith(`${url}/ofertas`));
                sinEnvio();
                dashboard.prepararReevaluacionIndividual();
                expect(dashboard.reevaluacionIndividualPreparada()).toBeTrue();
                expect(dashboard.ofertas()[0]).toEqual(anterior);
            }
            expect(panel.estadoProcesosConfirmado()).toBeTrue();
            expect(consultar()).toBeNull();
            http.expectNone(req => req.method === 'POST');
        });
    }

    it('#154 no muestra un refresco anterior ni concilia con una lectura parcial, cancelada o inválida', async () => {
        const { dashboard, panel, oferta } = await abrirDashboardIndividual();
        const raiz = harness.routeNativeElement!;
        const anteriores = structuredClone(dashboard.ofertas());
        const sinEnvio = () => {
            expect(dashboard.lecturaOfertasConfirmada()).toBeFalse();
            expect(raiz.querySelector<HTMLButtonElement>('.btn-reevaluar-oferta')?.disabled).toBeTrue();
            dashboard.prepararReevaluacionIndividual();
            expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
            dashboard.confirmarReevaluacionIndividual();
            panel.ejecutarEvaluacion([oferta.id]);
            http.expectNone(req => req.method === 'POST');
            expect(reloj.activos()).toBe(0);
        };
        raiz.querySelector<HTMLButtonElement>('.btn-reevaluar-oferta')!.click();
        dashboard.confirmarReevaluacionIndividual();
        http.expectOne({ method: 'POST', url: `${url}/evaluacion/ejecutar` }).flush({ exito: true, en_curso: true });
        reloj.avanzar();
        http.expectOne({ method: 'GET', url: `${url}/evaluacion/progreso` }).flush(progreso(true));
        const lecturaAnterior = http.expectOne({ method: 'GET', url: `${url}/ofertas` });
        for (let i = 0; i < 5; i++) {
            reloj.avanzar();
            http.expectOne({ method: 'GET', url: `${url}/evaluacion/progreso` }).flush({}, { status: 429, statusText: 'Límite' });
        }
        dashboard.mostrarDetalle(oferta);
        await harness.fixture.whenStable();
        raiz.querySelector<HTMLButtonElement>('[aria-label="Consultar estado de evaluación"]')!.click();
        http.expectOne({ method: 'GET', url: `${url}/evaluacion/progreso` }).flush(progreso(false));
        await harness.fixture.whenStable();
        sinEnvio();
        http.expectNone(esSincronizacion);

        lecturaAnterior.flush({ exito: true, datos: [ofertaConResultado()] });
        await esperar(dashboard.estadoOperativoSincronizacion, estado => estado?.estado === 'en_progreso');
        const lecturaNueva = http.expectOne(esSincronizacion);
        expect(lecturaNueva.request.params.has('cursor')).toBeFalse();
        expect(dashboard.ofertas()).toEqual(anteriores);
        sinEnvio();
        lecturaNueva.flush({ ...sincronizacion([anteriores[0]]), completada: false, cursor_siguiente: 'siguiente', total_inicial: anteriores.length });
        await esperar(dashboard.estadoOperativoSincronizacion, estado => estado?.recibidos === 1);
        const segundoBloque = http.expectOne(esSincronizacion);
        await harness.fixture.whenStable();
        sinEnvio();
        dashboard.cancelarSincronizacion();
        expect(segundoBloque.cancelled).toBeTrue();
        await esperar(dashboard.sincronizando, activo => !activo);
        await harness.fixture.whenStable();
        sinEnvio();

        dashboard.cargarDatos();
        await harness.fixture.whenStable();
        const despuesDeCancelar = http.expectOne(esSincronizacion);
        expect(despuesDeCancelar.request.params.has('cursor')).toBeFalse();
        despuesDeCancelar.flush({ ...sincronizacion([anteriores[0]]), completada: false,
            cursor_siguiente: 'reinicio', total_inicial: anteriores.length });
        await esperar(dashboard.estadoOperativoSincronizacion, estado => estado?.recibidos === 1);
        http.expectOne(esSincronizacion).flush({}, { status: 503, statusText: 'No disponible' });
        await esperar(dashboard.estadoOperativoSincronizacion, estado => estado?.estado === 'fallida');
        http.expectOne(`${url}/ofertas`).flush({ exito: true, datos: [ofertaConResultado(), ofertaConResultado()] });
        await esperar(dashboard.sincronizando, activo => !activo);
        await harness.fixture.whenStable();
        expect(dashboard.ofertas()).toEqual(anteriores);
        sinEnvio();

        dashboard.cargarDatos();
        await harness.fixture.whenStable();
        const despuesDeFallar = http.expectOne(esSincronizacion);
        expect(despuesDeFallar.request.params.has('cursor')).toBeFalse();
        despuesDeFallar.flush({}, { status: 503, statusText: 'No disponible' });
        await esperar(dashboard.cargando, activo => activo);
        http.expectOne(`${url}/ofertas`).flush({ exito: true, datos: [ofertaConResultado(), ...anteriores.slice(1)] });
        await esperar(dashboard.sincronizando, activo => !activo);
        await harness.fixture.whenStable();
        expect(dashboard.sincronizacionRecuperada()).toBeTrue();
        expect(dashboard.lecturaOfertasConfirmada()).toBeTrue();
        expect(raiz.querySelector('.btn-reevaluar-oferta')).toBeNull();
        expect(panel.seleccionEvaluable()).toBeTrue();
        http.expectNone(req => req.method === 'POST');
    });

    for (const respuesta of ['aceptada', 'lógica', '409', '503', 'timeout']) {
        it(`#154 envía un solo ID y conserva Por confirmar ante inicio ${respuesta}`, async () => {
            const { dashboard, panel, oferta } = await abrirDashboardIndividual();
            const anterior = structuredClone(oferta);
            dashboard.prepararReevaluacionIndividual();
            expect(dashboard.reevaluacionIndividualPreparada()).toBeTrue();
            http.expectNone(req => req.method === 'POST');
            dashboard.confirmarReevaluacionIndividual();
            dashboard.confirmarReevaluacionIndividual();
            dashboard.mostrarDetalle(oferta);
            dashboard.prepararReevaluacionIndividual();
            dashboard.confirmarReevaluacionIndividual();
            const inicio = http.expectOne(req => req.method === 'POST' && req.url === `${url}/evaluacion/ejecutar`);
            expect(inicio.request.body).toEqual({ ids: [1] });
            expect(reloj.activos()).toBe(0);
            await harness.fixture.whenStable();
            const raiz = harness.routeNativeElement!;
            expect(raiz.textContent).toContain('Enviando solicitud de evaluación');
            expect(raiz.querySelector('[aria-label="Progreso de evaluación"]')).toBeNull();
            expect(raiz.querySelector('[aria-label="Cancelar evaluación en progreso"]')).toBeNull();
            panel.cancelarEvaluacion();
            http.expectNone(`${url}/evaluacion/cancelar`);
            if (respuesta === 'aceptada') inicio.flush({ exito: true, en_curso: true });
            else if (respuesta === 'lógica') inicio.flush({ exito: true, en_curso: false, mensaje: 'No se inició' });
            else if (respuesta === 'timeout') inicio.error(new ProgressEvent('timeout'));
            else inicio.flush({ error: 'Servicio no disponible' }, { status: Number(respuesta), statusText: 'Rechazada' });
            await harness.fixture.whenStable();
            expect(reloj.activos()).toBe(respuesta === 'aceptada' ? 1 : 0);
            const errores: Record<string, string> = {
                lógica: 'No se inició', 409: 'Ya hay un proceso en curso', 503: 'Servicio no disponible',
                timeout: 'No pude iniciar la evaluación',
            };
            expect(raiz.textContent).not.toContain('Enviando solicitud de evaluación');
            if (respuesta === 'aceptada') {
                expect(panel.errorEvaluacion()).toBeNull();
                expect(raiz.querySelector('[aria-label="Progreso de evaluación"]')?.textContent).toContain('Evaluación iniciada');
            } else {
                expect(panel.errorEvaluacion()).toContain(errores[respuesta]);
                expect(raiz.querySelector('[aria-label="Progreso de evaluación"]')).toBeNull();
            }
            expect(panel.evaluando()).toBe(respuesta === 'aceptada');
            expect(harness.routeNativeElement!.textContent).not.toContain('Evaluación completada');
            expect(dashboard.ofertas()[0]).toEqual(anterior);
            expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
            http.expectNone(req => req.method === 'POST' || req.url.endsWith('/evaluacion/progreso'));
        });
    }

    it('#154 revalida por valor, no hereda confirmaciones y bloquea llamadas directas incompatibles', async () => {
        const { dashboard, panel, oferta } = await abrirDashboardIndividual();
        const sinEnvio = () => {
            dashboard.confirmarReevaluacionIndividual();
            expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
            http.expectNone(req => req.method === 'POST');
        };
        const bloqueada = () => {
            dashboard.prepararReevaluacionIndividual();
            sinEnvio();
        };
        dashboard.prepararReevaluacionIndividual();
        expect(dashboard.reevaluacionIndividualPreparada()).toBeTrue();
        oferta.nota_postulacion = 'Sólo cambió el seguimiento';
        dashboard.ofertas.update(ofertas => [...ofertas]);
        await harness.fixture.whenStable();
        expect(dashboard.reevaluacionIndividualPreparada()).toBeTrue();
        oferta.descripcion = 'La lectura cambió el contenido evaluable en el mismo objeto.';
        sinEnvio();

        dashboard.prepararReevaluacionIndividual();
        oferta.datos_crudos = { requirements: 'Se agregó un requisito obligatorio.' };
        sinEnvio();

        const actuales = dashboard.ofertas();
        dashboard.prepararReevaluacionIndividual();
        dashboard.ofertas.set(actuales.filter(actual => actual.id !== oferta.id));
        sinEnvio();
        dashboard.ofertas.set(actuales);
        sinEnvio();

        dashboard.prepararReevaluacionIndividual();
        dashboard.mostrarDetalle(dashboard.ofertas()[1]);
        sinEnvio();
        dashboard.mostrarDetalle(dashboard.ofertas()[2]);
        bloqueada();
        for (const id of [0, 1.5, Number.MAX_SAFE_INTEGER + 1, 99]) {
            dashboard.mostrarDetalle({ ...oferta, id });
            bloqueada();
        }
        dashboard.mostrarDetalle(oferta);
        dashboard.prepararReevaluacionIndividual();
        panel.ejecutandoCiclo.set(true);
        await harness.fixture.whenStable();
        expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
        bloqueada();
        panel.ejecutandoCiclo.set(false);
        sinEnvio();
        dashboard.onSeguimientoPendiente({ id: oferta.id, pendiente: true });
        bloqueada();
        dashboard.onSeguimientoPendiente({ id: oferta.id, pendiente: false });
        demo.set(true);
        bloqueada();
        demo.set(false);
        dashboard.prepararReevaluacionIndividual();
        (Date.now as jasmine.Spy).and.returnValue(AHORA + 31 * 86400000);
        sinEnvio();
    });

    it('#154 descarta la confirmación al cargar y no toma una edición ni la recuperación como consentimiento', async () => {
        const { dashboard } = await abrirDashboardIndividual();
        const lectura = () => http.expectOne(req => req.url === `${url}/ofertas/sincronizacion`);
        const sinEnvio = () => {
            dashboard.confirmarReevaluacionIndividual();
            expect(dashboard.reevaluacionIndividualPreparada()).toBeFalse();
            http.expectNone(req => req.method === 'POST');
        };
        dashboard.prepararReevaluacionIndividual();
        expect(dashboard.reevaluacionIndividualPreparada()).toBeTrue();
        dashboard.cargarDatos();
        await esperar(dashboard.estadoOperativoSincronizacion, estado => estado?.estado === 'en_progreso');
        const cancelada = lectura();
        dashboard.cancelarSincronizacion();
        expect(cancelada.cancelled).toBeTrue();
        await esperar(dashboard.sincronizando, activo => !activo);
        dashboard.onAccionCompletada();
        expect(dashboard.lecturaOfertasConfirmada()).toBeFalse();
        dashboard.prepararReevaluacionIndividual();
        sinEnvio();

        const anteriores = dashboard.ofertas();
        dashboard.cargarDatos();
        await esperar(dashboard.estadoOperativoSincronizacion, estado => estado?.estado === 'en_progreso');
        lectura().flush({ ...sincronizacion([anteriores[0]]), completada: false, cursor_siguiente: 'siguiente', total_inicial: anteriores.length });
        await esperar(dashboard.estadoOperativoSincronizacion, estado => estado?.recibidos === 1);
        expect(dashboard.lecturaOfertasConfirmada()).toBeFalse();
        dashboard.prepararReevaluacionIndividual();
        sinEnvio();
        lectura().flush({}, { status: 503, statusText: 'No disponible' });
        await esperar(dashboard.estadoOperativoSincronizacion, estado => estado?.estado === 'fallida');
        http.expectOne(`${url}/ofertas`).flush({ exito: false });
        await esperar(dashboard.sincronizando, activo => !activo);
        dashboard.prepararReevaluacionIndividual();
        sinEnvio();

        dashboard.cargarDatos();
        lectura().flush(sincronizacion(anteriores));
        await esperar(dashboard.sincronizando, activo => !activo);
        expect(dashboard.lecturaOfertasConfirmada()).toBeTrue();
        sinEnvio();
        dashboard.prepararReevaluacionIndividual();
        expect(dashboard.reevaluacionIndividualPreparada()).toBeTrue();
        http.expectNone(req => req.method === 'POST');
    });

    it('admite la oferta reaparecida, cancela sin POST, confirma un solo ID y refresca sin pisar postulación', async () => {
        const reaparecida = ofertaReaparecida();
        TestBed.inject(PersistenciaDashboardService).guardarCache({
            ofertas: [ofertaSintetica(1, 'actual')], estadisticas: null,
            fechaGuardado: new Date().toISOString(), version: 1,
        });
        await harness.navigateByUrl('/preferencias');
        http.expectOne(`${url}/preferencias`).flush({ exito: true, datos: { nombre: 'Guardado' } });
        http.expectOne(`${url}/preferencias/cv-base`).flush({ exito: true,
            datos: { cv_base: null, cv_base_actualizado_en: null } });
        await harness.fixture.whenStable();
        const preferencias = harness.routeDebugElement!.componentInstance as Preferencias;
        preferencias.nombre = 'Perfil confirmado nuevo';
        preferencias.guardar();
        http.expectOne(`${url}/preferencias`).flush({ exito: true,
            datos: { nombre: 'Perfil confirmado nuevo' }, cambio_criterios: true, firma_criterios_evaluacion: 'nueva' });
        await harness.fixture.whenStable();
        http.expectNone(req => req.method === 'POST');
        (harness.routeNativeElement!.querySelector('a[href="/?reevaluar=1"]') as HTMLAnchorElement).click();
        await harness.fixture.whenStable();
        http.expectOne(`${url}/preferencias`).flush({ exito: true, datos: {} });
        http.expectOne(`${url}/automatizacion/estado`).flush({ exito: true, datos: { activo: false } });
        http.expectOne(`${url}/automatizacion/progreso`).flush({ exito: true, datos: { activo: false } });
        http.expectOne(`${url}/automatizacion/historial`).flush({ exito: true, datos: [] });
        http.expectOne(`${url}/evaluacion/progreso`).flush(progreso(false));
        http.expectOne(`${url}/scraping/previsualizacion`).flush({ exito: true, datos: { plataformas: [] } });
        await harness.fixture.whenStable();
        const dashboardAntes = harness.routeDebugElement!.componentInstance as Dashboard;
        expect(dashboardAntes.ofertas()[0].vigencia_evaluacion).toBe('actual');
        const casillaCache = harness.routeNativeElement!.querySelector('input[aria-label="Seleccionar Oferta sintética 1"]') as HTMLInputElement;
        expect(casillaCache.disabled).toBeTrue();
        http.expectOne(req => req.url === `${url}/ofertas/sincronizacion`).flush(sincronizacion([
            reaparecida, ofertaSintetica(2, 'desconocida'), ofertaSintetica(3, 'anterior', 31),
        ]));
        await harness.fixture.whenStable();
        await new Promise(resolve => setTimeout(resolve, 0));
        await harness.fixture.whenStable();
        const raiz = harness.routeNativeElement!;
        expect(raiz.textContent).toContain('Seleccionar ofertas para reevaluar');
        expect(raiz.textContent).toContain('desde la última detección; si no está registrada, desde la primera');
        expect(raiz.textContent).not.toContain('Oferta sintética 3');
        expect(raiz.textContent).toContain('Vigencia desconocida');
        const tabla = harness.routeDebugElement!.query(By.directive(TablaOfertas)).componentInstance as TablaOfertas;
        expect(tabla.seleccionadas().size).toBe(0);
        const seleccion = raiz.querySelector<HTMLInputElement>('input[aria-label="Seleccionar Oferta sintética 1"]');
        expect(seleccion).withContext('primera detección hace 40 días; última hace 1 día').not.toBeNull();
        http.expectNone(req => req.method === 'POST');
        if (!seleccion) return;
        for (const vista of ['.vista-desktop', '.vista-mobile']) {
            const region = raiz.querySelector(vista)!;
            expect(region.querySelector('[data-estado="pendiente"]')?.textContent).toContain('Sin evaluar');
            expect(region.textContent).not.toContain('Motivo sintético de confirmación');
            expect(region.querySelector('[data-estado="pendiente"]')?.parentElement?.querySelector('.tag-vigencia')).toBeNull();
            const fecha = (valor: string) => formatDate(valor, 'dd/MM/yyyy HH:mm', 'en-US');
            expect(region.querySelector('[title^="Primera detección:"]')?.getAttribute('title')).toBe(
                `Primera detección: ${fecha(reaparecida.fecha_extraccion)} | Última detección: ${fecha(reaparecida.fecha_ultima_extraccion!)}`);
            expect(region.textContent).toContain('Pub: 01/05/26');
        }
        seleccion.click();
        await harness.fixture.whenStable();
        const abrirConfirmacion = async () => {
            raiz.querySelector<HTMLButtonElement>('[data-accion="reevaluar"]')!.click();
            await harness.fixture.whenStable();
            return raiz.querySelector<HTMLElement>('[aria-label="Confirmar reevaluación"]')!;
        };
        const confirmacion = await abrirConfirmacion();
        expect(confirmacion.textContent).toContain('1 oferta');
        expect(confirmacion.textContent).toContain('30 días');
        expect(confirmacion.textContent).toContain('perfil guardado');
        expect(confirmacion.textContent).toContain('pagas');
        http.expectNone(req => req.method === 'POST');
        confirmacion.querySelector<HTMLButtonElement>('.btn-bulk-cancelar')!.click();
        await harness.fixture.whenStable();
        expect(raiz.querySelector('[aria-label="Confirmar reevaluación"]')).toBeNull();
        expect(seleccion.checked).toBeTrue();
        http.expectNone(req => req.method === 'POST');
        await abrirConfirmacion();
        raiz.querySelector<HTMLButtonElement>('[data-accion="confirmar-reevaluacion"]')!.click();
        const inicio = http.expectOne(`${url}/evaluacion/ejecutar`);
        expect(inicio.request.method).toBe('POST');
        expect(inicio.request.body).toEqual({ ids: [1] });
        inicio.flush({ exito: true, mensaje: 'Evaluación iniciada.', en_curso: true, cantidad: 1, periodo_dias: 30 });
        await harness.fixture.whenStable();
        expect(raiz.querySelector('[aria-label="Cancelar evaluación en progreso"]')).not.toBeNull();
        expect(reloj.activos()).toBe(1);
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush(progreso(true));
        http.expectOne(`${url}/ofertas`).flush({ exito: true,
            datos: [reaparecida, ofertaSintetica(2, 'desconocida')] });
        await harness.fixture.whenStable();
        const barra = raiz.querySelector('[role="progressbar"][aria-label="Progreso de evaluación"]');
        expect(barra?.getAttribute('aria-valuenow')).toBe('0');
        expect(barra?.getAttribute('aria-valuetext')).toBe('Resultados válidos: 0/1 · Intentos procesados: 0%');
        (raiz.querySelector('[aria-label="Cancelar evaluación en progreso"]') as HTMLButtonElement).click();
        http.expectOne(`${url}/evaluacion/cancelar`).flush({ exito: true });
        http.expectNone(req => req.url.includes('scraping'));
        // Avanzo el polling reutilizado después de cancelar, con HTTP sintético.
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush(progreso(false));
        const actuales: Oferta[] = [{ ...reaparecida, estado_evaluacion: 'aprobada', situacion_evaluacion: 'aprobada',
            vigencia_evaluacion: 'actual', porcentaje_match: 90, razon_evaluacion: 'Nuevo resultado',
            firma_criterios_evaluacion: 'nueva' }, ofertaSintetica(2, 'desconocida')];
        http.expectOne(`${url}/ofertas`).flush({ exito: true, datos: actuales });
        await harness.fixture.whenStable();
        http.expectOne(req => req.url === `${url}/ofertas/sincronizacion`).flush(sincronizacion(actuales));
        await harness.fixture.whenStable();
        await new Promise(resolve => setTimeout(resolve, 0));
        await harness.fixture.whenStable();
        expect(raiz.textContent).toContain('Evaluación actual');
        expect(raiz.textContent).toContain('90');
        const dashboard = harness.routeDebugElement!.componentInstance as Dashboard;
        expect(dashboard.ofertas().find(o => o.id === 1)).toEqual(jasmine.objectContaining({
            estado_postulacion: 'cv_enviado', fecha_postulacion: reaparecida.fecha_postulacion,
            nota_postulacion: reaparecida.nota_postulacion, razon_evaluacion: 'Nuevo resultado',
            fecha_extraccion: reaparecida.fecha_extraccion, fecha_publicacion: reaparecida.fecha_publicacion,
        }));
        expect(raiz.querySelector('[aria-label="Confirmar reevaluación"]')).toBeNull();
        expect(tabla.seleccionadas().size).toBe(0);
        http.expectNone(`${url}/evaluacion/ejecutar`);
        expect(harness.routeDebugElement!.query(By.directive(PanelControl)).componentInstance.evaluando()).toBeFalse();
        expect(reloj.activos()).toBe(0);
        reloj.avanzar();
        http.expectNone(`${url}/evaluacion/progreso`);
    });
});

describe('Reevaluación — errores y exclusión mutua con HTTP real', () => {
    let fixture: ComponentFixture<PanelControl>;
    let http: HttpTestingController;
    let reloj: ReturnType<typeof controlarPolling>;
    const url = 'http://localhost:3000/api';

    beforeEach(async () => {
        await TestBed.configureTestingModule({ imports: [PanelControl],
            providers: [provideHttpClient(), provideHttpClientTesting(), provideNoopAnimations()],
        }).compileComponents();
        http = TestBed.inject(HttpTestingController);
        reloj = controlarPolling();
        fixture = TestBed.createComponent(PanelControl);
        fixture.autoDetectChanges();
        http.expectOne(`${url}/automatizacion/estado`).flush({ exito: true, datos: { activo: false } });
        http.expectOne(`${url}/automatizacion/progreso`).flush({ exito: true, datos: { activo: false } });
        http.expectOne(`${url}/automatizacion/historial`).flush({ exito: true, datos: [] });
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: { activo: false } });
        http.expectOne(`${url}/scraping/previsualizacion`).flush({ exito: true, datos: { plataformas: [] } });
        await fixture.whenStable();
    });

    afterEach(() => {
        fixture.destroy();
        expect(reloj.activos()).toBe(0);
        reloj.avanzar();
        http.expectNone(`${url}/evaluacion/progreso`);
        http.verify();
    });

    for (const status of [400, 409]) {
        it(`no inicia polling ni anuncia éxito cuando la selección recibe HTTP ${status}`, async () => {
            fixture.componentInstance.ejecutarEvaluacion([1]);
            http.expectOne(`${url}/evaluacion/ejecutar`).flush({ error: 'Selección rechazada por el servidor' },
                { status, statusText: 'Rechazada' });
            await fixture.whenStable();
            expect(fixture.componentInstance.evaluando()).toBeFalse();
            expect(fixture.nativeElement.querySelector('[role="alert"]')).not.toBeNull();
            expect(fixture.nativeElement.textContent).not.toContain('Evaluación completada');
            expect(reloj.activos()).toBe(0);
            reloj.avanzar();
            http.expectNone(`${url}/evaluacion/progreso`);
            http.expectNone(req => req.url.includes('scraping'));
        });
    }

    for (const terminal of [
        { estado: 'error', errores: 0, mensaje_error: 'Fallo de persistencia' },
        { estado: 'error', errores: 1, mensaje_error: 'Timeout del proveedor' },
        { errores: 1, mensaje_error: null },
        { estado: 'cancelado', errores: 0, mensaje_error: null },
    ]) {
        it(`detiene polling y muestra contadores parciales sin éxito falso: ${JSON.stringify(terminal)}`, async () => {
            const refrescar = spyOn(fixture.componentInstance.accionCompletada, 'emit');
            fixture.componentInstance.ejecutarEvaluacion([1, 2]);
            http.expectOne(`${url}/evaluacion/ejecutar`).flush({ exito: true, en_curso: true });
            expect(reloj.activos()).toBe(1);
            reloj.avanzar();
            http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
                activo: false, total: 2, evaluadas: 1, procesadas: 1 + terminal.errores,
                pendientes: 1, aprobadas: 1, rechazadas: 0, porcentaje: 50, ...terminal,
            } });
            await fixture.whenStable();
            const raiz = fixture.nativeElement as HTMLElement;
            expect(raiz.textContent).not.toContain('Evaluación completada');
            expect(raiz.textContent).toContain('1 resultado(s) actualizado(s), 1 pendiente(s)');
            if (terminal.estado !== 'cancelado') {
                expect(raiz.querySelector('[role="alert"]')?.textContent).toContain('último resultado válido');
            } else {
                expect(raiz.textContent).toContain('Evaluación cancelada');
            }
            expect(fixture.componentInstance.evaluando()).toBeFalse();
            expect(refrescar).toHaveBeenCalledTimes(1);
            expect(reloj.activos()).toBe(0);
            reloj.avanzar();
            http.expectNone(`${url}/evaluacion/progreso`);
        });
    }

    it('limpia el intervalo al destruir el panel durante una evaluación activa', () => {
        fixture.componentInstance.ejecutarEvaluacion([1]);
        http.expectOne(`${url}/evaluacion/ejecutar`).flush({ exito: true, en_curso: true });
        expect(reloj.activos()).toBe(1);
        fixture.destroy();
        expect(reloj.activos()).toBe(0);
        reloj.avanzar();
        http.expectNone(`${url}/evaluacion/progreso`);
    });

    it('valida IDs, demo y ocupación antes del POST, no duplica un inicio pendiente y encadena >200 secuencialmente', () => {
        const componente = fixture.componentInstance;
        for (const ids of [[], [1, 1], [0], [-1], [1.5], [Number.MAX_SAFE_INTEGER + 1]]) componente.ejecutarEvaluacion(ids);
        http.expectNone(`${url}/evaluacion/ejecutar`);
        fixture.componentRef.setInput('modoDemo', true);
        componente.ejecutarEvaluacion([1]);
        fixture.componentRef.setInput('modoDemo', false);
        componente.ejecutandoCiclo.set(true);
        componente.ejecutarEvaluacion([1]);
        componente.ejecutandoCiclo.set(false);
        componente.scrapeandoLinkedin.set(true);
        componente.ejecutarEvaluacion([1]);
        componente.scrapeandoLinkedin.set(false);
        http.expectNone(`${url}/evaluacion/ejecutar`);
        componente.ejecutarEvaluacion([1]);
        componente.ejecutarEvaluacion([2]);
        const solicitudes = http.match(`${url}/evaluacion/ejecutar`);
        expect(solicitudes.length).toBe(1);
        expect(solicitudes[0].request.body).toEqual({ ids: [1] });
        solicitudes[0].flush({ exito: false, en_curso: false, mensaje: 'No se inició' });
        expect(componente.evaluando()).toBeFalse();
        expect(componente.errorEvaluacion()).toBe('No se inició');
    });

    it('encadena 450 IDs en 3 lotes secuenciales sin duplicados y tolera fallo aislado', async () => {
        const refrescar = spyOn(fixture.componentInstance.accionCompletada, 'emit');
        const ids = Array.from({ length: 450 }, (_, i) => i + 1);
        fixture.componentInstance.ejecutarEvaluacion(ids, 'completo');

        const req1 = http.expectOne(`${url}/evaluacion/ejecutar`);
        expect(req1.request.body).toEqual(jasmine.objectContaining({ ids: ids.slice(0, 200), alcance: 'completo', ejecucion_id: jasmine.any(String) }));
        req1.flush({ exito: true, en_curso: true });
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, estado: 'error', total: 200, procesadas: 200, evaluadas: 199,
            aprobadas: 100, rechazadas: 99, errores: 1, corte_global: false, porcentaje: 100,
        } });

        const req2 = http.expectOne(`${url}/evaluacion/ejecutar`);
        expect(req2.request.body).toEqual(jasmine.objectContaining({ ids: ids.slice(200, 400), alcance: 'completo', ejecucion_id: jasmine.any(String) }));
        req2.flush({ exito: true, en_curso: true });
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, estado: 'completado', total: 200, procesadas: 200, evaluadas: 200,
            aprobadas: 120, rechazadas: 80, errores: 0, corte_global: false, porcentaje: 100,
        } });

        const req3 = http.expectOne(`${url}/evaluacion/ejecutar`);
        expect(req3.request.body).toEqual(jasmine.objectContaining({ ids: ids.slice(400, 450), alcance: 'completo', ejecucion_id: jasmine.any(String) }));
        req3.flush({ exito: true, en_curso: true });
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, estado: 'completado', total: 50, procesadas: 50, evaluadas: 50,
            aprobadas: 30, rechazadas: 20, errores: 0, corte_global: false, porcentaje: 100,
        } });
        await fixture.whenStable();

        expect(fixture.componentInstance.evaluando()).toBeFalse();
        expect(fixture.componentInstance.progresoEvaluacion()).toEqual(jasmine.objectContaining({
            total: 450, procesadas: 450, evaluadas: 449, aprobadas: 250, rechazadas: 199, errores: 1, pendientes: 1,
        }));
        expect(refrescar).toHaveBeenCalledTimes(1);
    });

    it('detiene el encadenamiento ante corte_global y deja los grupos restantes sin iniciar', async () => {
        const ids = Array.from({ length: 250 }, (_, i) => i + 1);
        fixture.componentInstance.ejecutarEvaluacion(ids);
        const req1 = http.expectOne(`${url}/evaluacion/ejecutar`);
        expect(req1.request.body).toEqual(jasmine.objectContaining({ ids: ids.slice(0, 200), ejecucion_id: jasmine.any(String) }));
        req1.flush({ exito: true, en_curso: true });
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, estado: 'error', total: 200, procesadas: 50, evaluadas: 49,
            aprobadas: 20, rechazadas: 29, errores: 1, corte_global: true, mensaje_error: 'CUOTA_AGOTADA', porcentaje: 25,
        } });
        await fixture.whenStable();
        http.expectNone(`${url}/evaluacion/ejecutar`);
        expect(fixture.componentInstance.evaluando()).toBeFalse();
        expect(fixture.componentInstance.progresoEvaluacion()).toEqual(jasmine.objectContaining({
            total: 250, procesadas: 50, evaluadas: 49, errores: 1, pendientes: 201, corte_global: true,
        }));
    });

    it('cancelar durante un grupo impide iniciar el siguiente grupo', async () => {
        const ids = Array.from({ length: 250 }, (_, i) => i + 1);
        fixture.componentInstance.ejecutarEvaluacion(ids);
        const req1 = http.expectOne(`${url}/evaluacion/ejecutar`);
        const id1 = req1.request.body.ejecucion_id as string;
        req1.flush({ exito: true, en_curso: true, ejecucion_id: id1 });
        fixture.componentInstance.cancelarEvaluacion();
        const reqCancel = http.expectOne(`${url}/evaluacion/cancelar`);
        expect(reqCancel.request.body).toEqual({ ejecucion_id: id1 });
        reqCancel.flush({ exito: true });
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, estado: 'cancelado', total: 200, procesadas: 100, evaluadas: 100,
            aprobadas: 50, rechazadas: 50, errores: 0, porcentaje: 50, ejecucion_id: id1,
        } });
        await fixture.whenStable();
        http.expectNone(`${url}/evaluacion/ejecutar`);
        expect(fixture.componentInstance.evaluando()).toBeFalse();
        expect(fixture.componentInstance.progresoEvaluacion()).toEqual(jasmine.objectContaining({
            total: 250, procesadas: 100, evaluadas: 100, pendientes: 150, estado: 'cancelado',
        }));
    });

    it('corta la cadena si el POST del segundo grupo falla y conserva el progreso del primero', async () => {
        const ids = Array.from({ length: 250 }, (_, i) => i + 1);
        fixture.componentInstance.ejecutarEvaluacion(ids);
        http.expectOne(`${url}/evaluacion/ejecutar`).flush({ exito: true, en_curso: true });
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, estado: 'completado', total: 200, procesadas: 200, evaluadas: 200,
            aprobadas: 110, rechazadas: 90, errores: 0, porcentaje: 100,
        } });
        const req2 = http.expectOne(`${url}/evaluacion/ejecutar`);
        expect(req2.request.body).toEqual(jasmine.objectContaining({ ids: ids.slice(200, 250), ejecucion_id: jasmine.any(String) }));
        req2.flush({ error: 'Ya hay una evaluación en curso.' }, { status: 409, statusText: 'Conflicto' });
        await fixture.whenStable();
        expect(fixture.componentInstance.evaluando()).toBeFalse();
        expect(fixture.componentInstance.progresoEvaluacion()).toEqual(jasmine.objectContaining({
            total: 250, procesadas: 200, evaluadas: 200, pendientes: 50, estado: 'error', corte_global: true,
        }));
    });

    it('#207 Codex P2: reintenta grupo encadenado tras HTTP 429 respetando Retry-After sin duplicar IDs', async () => {
        const timers = new Map<number, { fn: () => void; ms: number }>();
        let nextTimer = -100;
        const setTimeoutReal = window.setTimeout.bind(window);
        const clearTimeoutReal = window.clearTimeout.bind(window);
        spyOn(window, 'setTimeout').and.callFake((cb: TimerHandler, ms?: number, ...args: any[]) => {
            if (typeof cb === 'function' && ms === 2500) {
                const id = nextTimer--;
                timers.set(id, { fn: () => cb(...args), ms });
                return id;
            }
            return setTimeoutReal(cb, ms, ...args);
        });
        spyOn(window, 'clearTimeout').and.callFake((id?: number) => {
            if (id !== undefined && timers.delete(id)) return;
            clearTimeoutReal(id);
        });

        const ids = Array.from({ length: 250 }, (_, i) => i + 1);
        fixture.componentInstance.ejecutarEvaluacion(ids);
        const req1 = http.expectOne(`${url}/evaluacion/ejecutar`);
        expect(req1.request.body).toEqual(jasmine.objectContaining({ ids: ids.slice(0, 200), ejecucion_id: jasmine.any(String) }));
        req1.flush({ exito: true, en_curso: true });
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, estado: 'completado', total: 200, procesadas: 200, evaluadas: 200,
            aprobadas: 100, rechazadas: 100, errores: 0, porcentaje: 100,
        } });

        const req2 = http.expectOne(`${url}/evaluacion/ejecutar`);
        expect(req2.request.body).toEqual(jasmine.objectContaining({ ids: ids.slice(200, 250), ejecucion_id: jasmine.any(String) }));
        req2.flush(
            { error: 'Demasiadas solicitudes.' },
            { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '2' } }
        );
        expect(fixture.componentInstance.evaluando()).toBeTrue();
        expect(fixture.componentInstance.avisoRedEvaluacion()).toContain('grupo 2/2');
        expect(timers.size).toBe(1);
        const [timerEntry] = [...timers.values()];
        expect(timerEntry.ms).toBe(2500);
        timers.clear();
        timerEntry.fn();

        const req2Reintento = http.expectOne(`${url}/evaluacion/ejecutar`);
        expect(req2Reintento.request.body).toEqual(jasmine.objectContaining({ ids: ids.slice(200, 250), ejecucion_id: jasmine.any(String) }));
        req2Reintento.flush({ exito: true, en_curso: true });
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, estado: 'completado', total: 50, procesadas: 50, evaluadas: 50,
            aprobadas: 30, rechazadas: 20, errores: 0, porcentaje: 100,
        } });
        await fixture.whenStable();
        expect(fixture.componentInstance.evaluando()).toBeFalse();
        expect(fixture.componentInstance.progresoEvaluacion()).toEqual(jasmine.objectContaining({
            total: 250, procesadas: 250, evaluadas: 250, estado: 'completado',
        }));
    });

    it('#207 Codex P2: cancelar durante espera de 429 frena el reintento y tras agotar reintentos corta con pendientes exactas', async () => {
        const timers = new Map<number, { fn: () => void; ms: number }>();
        let nextTimer = -200;
        const setTimeoutReal = window.setTimeout.bind(window);
        const clearTimeoutReal = window.clearTimeout.bind(window);
        spyOn(window, 'setTimeout').and.callFake((cb: TimerHandler, ms?: number, ...args: any[]) => {
            if (typeof cb === 'function' && ms === 2500) {
                const id = nextTimer--;
                timers.set(id, { fn: () => cb(...args), ms });
                return id;
            }
            return setTimeoutReal(cb, ms, ...args);
        });
        spyOn(window, 'clearTimeout').and.callFake((id?: number) => {
            if (id !== undefined && timers.delete(id)) return;
            clearTimeoutReal(id);
        });

        const ids = Array.from({ length: 250 }, (_, i) => i + 1);
        fixture.componentInstance.ejecutarEvaluacion(ids);
        http.expectOne(`${url}/evaluacion/ejecutar`).flush({ exito: true, en_curso: true });
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, estado: 'completado', total: 200, procesadas: 200, evaluadas: 200,
            aprobadas: 100, rechazadas: 100, errores: 0, porcentaje: 100,
        } });
        http.expectOne(`${url}/evaluacion/ejecutar`).flush(
            { error: 'Demasiadas solicitudes.' },
            { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '2' } }
        );
        expect(timers.size).toBe(1);
        fixture.componentInstance.cancelarEvaluacion();
        http.expectNone(`${url}/evaluacion/cancelar`);
        expect(timers.size).toBe(0);
        expect(fixture.componentInstance.evaluando()).toBeFalse();
        expect(fixture.componentInstance.progresoEvaluacion()).toEqual(jasmine.objectContaining({
            estado: 'cancelado', total: 250, procesadas: 200, pendientes: 50,
        }));
        http.expectNone(`${url}/evaluacion/ejecutar`);

        // Segundo escenario: agotar los 2 reintentos 429 corta la cadena con pendientes exactas.
        fixture.componentInstance.ejecutarEvaluacion(ids);
        http.expectOne(`${url}/evaluacion/ejecutar`).flush({ exito: true, en_curso: true });
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, estado: 'completado', total: 200, procesadas: 200, evaluadas: 200,
            aprobadas: 100, rechazadas: 100, errores: 0, porcentaje: 100,
        } });
        for (let intento = 0; intento < 2; intento++) {
            http.expectOne(`${url}/evaluacion/ejecutar`).flush(
                { error: 'Demasiadas solicitudes.' },
                { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '2' } }
            );
            expect(timers.size).toBe(1);
            const [entry] = [...timers.values()];
            timers.clear();
            entry.fn();
        }
        http.expectOne(`${url}/evaluacion/ejecutar`).flush(
            { error: 'Demasiadas solicitudes.' },
            { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '2' } }
        );
        await fixture.whenStable();
        expect(timers.size).toBe(0);
        expect(fixture.componentInstance.evaluando()).toBeFalse();
        expect(fixture.componentInstance.progresoEvaluacion()?.mensaje_error).toContain('Quedaron 50 oferta(s) de grupos restantes sin iniciar.');
        expect(fixture.componentInstance.progresoEvaluacion()?.corte_global).toBeTrue();
    });

    it('#207 Work P1: concilia respuesta perdida del segundo POST por ejecucion_id sin duplicar inicio y detiene si no confirma', async () => {
        const ids = Array.from({ length: 245 }, (_, i) => i + 1);
        fixture.componentInstance.ejecutarEvaluacion(ids);
        const req1 = http.expectOne(`${url}/evaluacion/ejecutar`);
        const id1 = req1.request.body.ejecucion_id as string;
        expect(typeof id1).toBe('string');
        req1.flush({ exito: true, en_curso: true, ejecucion_id: id1 });
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, ejecucion_id: id1, estado: 'completado', total: 200, procesadas: 200, evaluadas: 200,
            aprobadas: 120, rechazadas: 80, errores: 0, porcentaje: 100,
        } });

        // El segundo POST fue aceptado por el servidor pero se perdió la respuesta HTTP (status 0).
        const req2 = http.expectOne(`${url}/evaluacion/ejecutar`);
        const id2 = req2.request.body.ejecucion_id as string;
        expect(id2).not.toBe(id1);
        req2.error(new ProgressEvent('error'));

        // Concilia vía GET /progreso y retoma exactamente el grupo 2 sin reenviar el POST.
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, ejecucion_id: id2, estado: 'completado', total: 45, procesadas: 45, evaluadas: 45,
            aprobadas: 25, rechazadas: 20, errores: 0, porcentaje: 100,
        } });
        await fixture.whenStable();
        http.expectNone(`${url}/evaluacion/ejecutar`);
        expect(fixture.componentInstance.evaluando()).toBeFalse();
        expect(fixture.componentInstance.progresoEvaluacion()).toEqual(jasmine.objectContaining({
            total: 245, procesadas: 245, evaluadas: 245, estado: 'completado',
        }));

        // Segundo caso: si GET /progreso tampoco confirma ese ejecucion_id, detiene como "sin confirmar".
        fixture.componentInstance.ejecutarEvaluacion(ids);
        const reqA = http.expectOne(`${url}/evaluacion/ejecutar`);
        const idA = reqA.request.body.ejecucion_id as string;
        reqA.flush({ exito: true, en_curso: true, ejecucion_id: idA });
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, ejecucion_id: idA, estado: 'completado', total: 200, procesadas: 200, evaluadas: 200,
            aprobadas: 100, rechazadas: 100, errores: 0, porcentaje: 100,
        } });
        http.expectOne(`${url}/evaluacion/ejecutar`).error(new ProgressEvent('error'));
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, ejecucion_id: 'otra-ejecucion-999', estado: 'completado', total: 30, procesadas: 30, evaluadas: 30,
            aprobadas: 15, rechazadas: 15, errores: 0, porcentaje: 100,
        } });
        await fixture.whenStable();
        expect(fixture.componentInstance.progresoEvaluacion()?.mensaje_error).toContain('quedó sin confirmar');
        expect(fixture.componentInstance.progresoEvaluacion()?.mensaje_error).not.toContain('45 oferta(s) de grupos restantes sin iniciar');
    });

    it('#207 Work P1: detiene la cadena si aparece un progreso ajeno con otro ejecucion_id sin mezclar contadores', async () => {
        const ids = Array.from({ length: 245 }, (_, i) => i + 1);
        fixture.componentInstance.ejecutarEvaluacion(ids);
        const req1 = http.expectOne(`${url}/evaluacion/ejecutar`);
        const id1 = req1.request.body.ejecucion_id as string;
        req1.flush({ exito: true, en_curso: true, ejecucion_id: id1 });
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, ejecucion_id: 'evaluacion-ajena-30', estado: 'completado', total: 30, procesadas: 30, evaluadas: 30,
            aprobadas: 15, rechazadas: 15, errores: 0, porcentaje: 100,
        } });
        await fixture.whenStable();
        http.expectNone(`${url}/evaluacion/ejecutar`);
        expect(fixture.componentInstance.evaluando()).toBeFalse();
        expect(fixture.componentInstance.progresoEvaluacion()).toEqual(jasmine.objectContaining({
            estado: 'error', corte_global: true, procesadas: 0, evaluadas: 0, pendientes: 245,
        }));
        expect(fixture.componentInstance.progresoEvaluacion()?.mensaje_error).toContain('otra evaluación');
    });

    it('#207 Work R2 P1: si B sustituyó a A entre sondeo y clic en Cancelar, envía ejecucion_id de A y ante 409 ignorada no cancela B', async () => {
        const ids = Array.from({ length: 245 }, (_, i) => i + 1);
        fixture.componentInstance.ejecutarEvaluacion(ids);
        const reqA = http.expectOne(`${url}/evaluacion/ejecutar`);
        const idA = reqA.request.body.ejecucion_id as string;
        reqA.flush({ exito: true, en_curso: true, ejecucion_id: idA });

        fixture.componentInstance.cancelarEvaluacion();
        const reqCancel = http.expectOne(`${url}/evaluacion/cancelar`);
        expect(reqCancel.request.body).toEqual({ ejecucion_id: idA });
        reqCancel.flush(
            { exito: false, activa: true, ignorada: true, mensaje: 'La evaluación indicada ya no está en curso.' },
            { status: 409, statusText: 'Conflict' }
        );
        await fixture.whenStable();
        http.expectNone(`${url}/evaluacion/ejecutar`);
        expect(fixture.componentInstance.evaluando()).toBeFalse();
        expect(fixture.componentInstance.errorEvaluacion()).toContain('reemplazado por otra evaluación');
    });

    it('#207 Work R3 P2: un 409 tardío de Cancelar sobre A no detiene ni limpia la cadena posterior C', async () => {
        const idsA = Array.from({ length: 245 }, (_, i) => i + 1);
        fixture.componentInstance.ejecutarEvaluacion(idsA);
        const reqA = http.expectOne(`${url}/evaluacion/ejecutar`);
        const idA = reqA.request.body.ejecucion_id as string;
        reqA.flush({ exito: true, en_curso: true, ejecucion_id: idA });

        fixture.componentInstance.cancelarEvaluacion();
        const reqCancelA = http.expectOne(`${url}/evaluacion/cancelar`);
        expect(reqCancelA.request.body).toEqual({ ejecucion_id: idA });

        // El último progreso de A cierra la cadena A antes de que responda Cancelar.
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, estado: 'cancelado', total: 200, procesadas: 100, evaluadas: 100,
            aprobadas: 50, rechazadas: 50, errores: 0, porcentaje: 50, ejecucion_id: idA,
        } });
        await fixture.whenStable();

        // Inicia una cadena nueva C y avanza su primer grupo.
        const idsC = Array.from({ length: 250 }, (_, i) => i + 1001);
        fixture.componentInstance.ejecutarEvaluacion(idsC);
        const reqC1 = http.expectOne(`${url}/evaluacion/ejecutar`);
        const idC1 = reqC1.request.body.ejecucion_id as string;
        expect(reqC1.request.body.ids.length).toBe(200);
        reqC1.flush({ exito: true, en_curso: true, ejecucion_id: idC1 });

        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: true, estado: 'evaluando', total: 200, procesadas: 60, evaluadas: 60,
            aprobadas: 30, rechazadas: 30, errores: 0, porcentaje: 30, ejecucion_id: idC1,
        } });
        await fixture.whenStable();

        // Recién ahora llega el 409 tardío de A: C debe quedar intacta.
        reqCancelA.flush(
            { exito: false, activa: true, ignorada: true, mensaje: 'La evaluación indicada ya no está en curso.' },
            { status: 409, statusText: 'Conflict' }
        );
        await fixture.whenStable();

        expect(fixture.componentInstance.evaluando()).toBeTrue();
        expect(fixture.componentInstance.errorEvaluacion()).toBeNull();
        expect(fixture.componentInstance.progresoEvaluacion()).toEqual(jasmine.objectContaining({
            total: 250, procesadas: 60, evaluadas: 60,
        }));

        // Al terminar el grupo 1 de C, inicia el grupo 2 con las 50 ofertas restantes.
        reloj.avanzar();
        http.expectOne(`${url}/evaluacion/progreso`).flush({ exito: true, datos: {
            activo: false, estado: 'completado', total: 200, procesadas: 200, evaluadas: 200,
            aprobadas: 100, rechazadas: 100, errores: 0, porcentaje: 100, ejecucion_id: idC1,
        } });
        const reqC2 = http.expectOne(`${url}/evaluacion/ejecutar`);
        expect(reqC2.request.body).toEqual(jasmine.objectContaining({
            ids: idsC.slice(200, 250),
            ejecucion_id: jasmine.any(String),
        }));
        reqC2.flush({ exito: true, en_curso: true, ejecucion_id: reqC2.request.body.ejecucion_id });
    });
});
