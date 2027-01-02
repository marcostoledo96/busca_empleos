import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Dashboard } from './dashboard';
import { OfertasService } from '../../servicios/ofertas.service';
import { CLAVE_TANDA_CIEGA_PENDIENTE, guardarTandaCiegaPendiente, leerMarcaTandaCiega, limpiarTandaCiegaPendiente } from '../../servicios/automatizacion.service';
import { DemoService } from '../../servicios/demo.service';
import { PersistenciaDashboardService } from '../../servicios/persistencia-dashboard.service';
import { PreferenciasService } from '../../servicios/preferencias.service';
import { RespuestaApi, RespuestaSincronizacionOfertas } from '../../modelos/respuesta-api.model';
import { Oferta } from '../../modelos/oferta.model';
import { Observable, of, Subject, throwError } from 'rxjs';

const crearOferta = (id: number, porcentaje: number, bonus: number): Oferta => ({
    id,
    titulo: `Oferta ${id}`,
    empresa: null,
    ubicacion: null,
    modalidad: null,
    descripcion: null,
    url: `https://example.com/${id}`,
    plataforma: 'linkedin',
    nivel_requerido: null,
    salario_min: null,
    salario_max: null,
    moneda: null,
    estado_evaluacion: 'aprobada',
    razon_evaluacion: null,
    porcentaje_match: porcentaje,
    estado_postulacion: 'no_postulado',
    fecha_publicacion: null,
    fecha_extraccion: '2026-07-15T00:00:00.000Z',
    datos_crudos: null,
    puntaje_prioridad_ia: bonus,
});

// Mock del servicio de ofertas.
const crearMockOfertasService = () => ({
    obtenerOfertas: jasmine.createSpy('obtenerOfertas').and.returnValue(of({
        exito: true,
        datos: [],
        total: 0,
    } as RespuestaApi<[]>)),
    actualizarPostulacionMasiva: jasmine.createSpy('actualizarPostulacionMasiva').and.returnValue(of({
        exito: true,
        datos: { actualizadas: 0 },
    } as RespuestaApi<{ actualizadas: number }>)),
    obtenerBloqueSincronizacion: jasmine.createSpy('obtenerBloqueSincronizacion').and.returnValue(of({
        exito: true,
        datos: [],
        total: 0,
        fecha_corte: '2026-06-15T00:00:00.000Z',
        max_id: 0,
        total_inicial: 0,
        cursor_siguiente: null,
        completada: true,
    })),
});

// Mock del servicio de persistencia del dashboard.
const crearMockPersistenciaDashboardService = () => ({
    guardarCache: jasmine.createSpy('guardarCache'),
    leerCache: jasmine.createSpy('leerCache').and.returnValue(null),
    limpiarSincronizacion: jasmine.createSpy('limpiarSincronizacion').and.resolveTo(),
    guardarBloqueSincronizacion: jasmine.createSpy('guardarBloqueSincronizacion').and.resolveTo({ fallback: false, total: 0 }),
    obtenerOfertasSincronizadas: jasmine.createSpy('obtenerOfertasSincronizadas').and.returnValue([]),
});

// Mock del servicio demo.
const crearMockDemoService = () => ({
    esModoDemo: jasmine.createSpy('esModoDemo').and.returnValue(false),
    obtenerOfertasDemo: jasmine.createSpy('obtenerOfertasDemo').and.returnValue([]),
});

const crearMockPreferenciasService = () => ({
    obtenerPreferencias: jasmine.createSpy('obtenerPreferencias').and.returnValue(of({
        exito: true,
        datos: { priorizar_ofertas_ia: false },
    })),
});

describe('Dashboard', () => {
    let componente: Dashboard;
    let fixture: ComponentFixture<Dashboard>;
    let mockOfertasService: ReturnType<typeof crearMockOfertasService>;
    let mockPersistenciaService: ReturnType<typeof crearMockPersistenciaDashboardService>;
    let mockDemoService: ReturnType<typeof crearMockDemoService>;
    let mockPreferenciasService: ReturnType<typeof crearMockPreferenciasService>;

    beforeEach(async () => {
        mockOfertasService = crearMockOfertasService();
        mockPersistenciaService = crearMockPersistenciaDashboardService();
        mockDemoService = crearMockDemoService();
        mockPreferenciasService = crearMockPreferenciasService();

        await TestBed.configureTestingModule({
            imports: [Dashboard],
            providers: [
                { provide: OfertasService, useValue: mockOfertasService },
                { provide: PersistenciaDashboardService, useValue: mockPersistenciaService },
                { provide: DemoService, useValue: mockDemoService },
                { provide: PreferenciasService, useValue: mockPreferenciasService },
                provideHttpClient(),
                provideHttpClientTesting(),
                provideNoopAnimations(),
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(Dashboard);
        componente = fixture.componentInstance;
    });

    it('S2/S3: las decisiones 25/90 y el último intento alimentan filtros y conteos separados', () => {
        const fecha_extraccion = new Date().toISOString();
        const aprobada: Oferta = { ...crearOferta(1, 25, 0), fecha_extraccion, situacion_evaluacion: 'aprobada', ultimo_intento_evaluacion: 'fallo_tecnico' };
        const rechazada: Oferta = { ...crearOferta(2, 90, 0), fecha_extraccion, estado_evaluacion: 'rechazada',
            situacion_evaluacion: 'rechazada', ultimo_intento_evaluacion: 'aviso_insuficiente' };
        componente.ofertas.set(JSON.parse(JSON.stringify([aprobada, rechazada,
            { ...crearOferta(3, 90, 0), situacion_evaluacion: 'legado' },
            { ...crearOferta(4, 80, 0), estado_evaluacion: 'pendiente', situacion_evaluacion: 'por_confirmar' },
            { ...crearOferta(5, 0, 0), estado_evaluacion: 'pendiente', situacion_evaluacion: 'sin_evaluar', porcentaje_match: null, ultimo_intento_evaluacion: 'aviso_insuficiente' },
            { ...crearOferta(6, 0, 0), estado_evaluacion: 'pendiente', situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'fallo_tecnico' },
            { ...crearOferta(7, 34, 0), estado_evaluacion: 'rechazada', situacion_evaluacion: 'bajo_umbral' },
            aprobada,
        ])));
        expect(componente.statTotal()).toBe(7);
        const ids = (ofertas: Oferta[] | undefined) => ofertas?.map(oferta => oferta.id);
        const filtros = componente.ofertasPorFiltro();
        expect(ids(filtros.get('aprobada'))).toEqual([1]);
        expect([...filtros.keys()]).toEqual(['aprobada', 'rechazada', 'sin_evaluar', 'fallo_tecnico']);
        expect(ids(filtros.get('rechazada'))).toEqual([2, 7]);
        expect(ids(filtros.get('sin_evaluar'))).toEqual([3, 4, 5]);
        expect(ids(filtros.get('fallo_tecnico'))).toEqual([1, 6]);
        componente.soloUltimasEvaluacionesFallidas.set(true);
        expect(ids(componente.ofertasReevaluables())).toEqual([1]);
        componente.alternarFiltroEvaluacion('aprobada');
        expect(ids(componente.ofertasDeLaVista())).toEqual([1]);
        componente.alternarFiltroEvaluacion('aprobada');
        expect(componente.ofertasDeLaVista().length).toBe(7);
    });

    it('T5/S2: al recrear el dashboard, sincroniza ambos bloques y conserva decisiones y filtros', async () => {
        const contratos: Oferta[] = [
            { ...crearOferta(2, 90, 0), estado_evaluacion: 'rechazada', situacion_evaluacion: 'rechazada' },
            { ...crearOferta(1, 25, 0), situacion_evaluacion: 'aprobada' },
        ];
        let guardadas: Oferta[] = [];
        const solicitudes: Array<string | null> = [];
        mockOfertasService.obtenerBloqueSincronizacion.and.callFake((_limite: number, cursor: string | null) => {
            solicitudes.push(cursor);
            return of({ exito: true, datos: JSON.parse(JSON.stringify([contratos[cursor ? 1 : 0]])), total: 2,
                fecha_corte: '2026-07-01T00:00:00Z', max_id: 2, total_inicial: 2,
                cursor_siguiente: cursor ? null : 'cursor-sintetico', completada: Boolean(cursor) });
        });
        mockPersistenciaService.limpiarSincronizacion.and.callFake(async () => { guardadas = []; });
        mockPersistenciaService.guardarBloqueSincronizacion.and.callFake(async (bloque: Oferta[]) => {
            guardadas.push(...bloque);
            return { fallback: false, total: guardadas.length };
        });
        mockPersistenciaService.obtenerOfertasSincronizadas.and.callFake(async () => [...guardadas]);

        for (const recarga of [false, true]) {
            if (recarga) {
                fixture.destroy();
                fixture = TestBed.createComponent(Dashboard);
                componente = fixture.componentInstance;
            }
            expect(componente.ofertas()).toEqual([]);
            fixture.detectChanges();
            await fixture.whenStable();
            fixture.detectChanges();
            expect(componente.lecturaOfertasConfirmada()).toBeTrue();
            expect(componente.statTotal()).toBe(2);
            expect(componente.ofertasPorFiltro().get('aprobada')?.map(o => [o.id, o.porcentaje_match])).toEqual([[1, 25]]);
            expect(componente.ofertasPorFiltro().get('rechazada')?.map(o => [o.id, o.porcentaje_match])).toEqual([[2, 90]]);
            expect(componente.ofertasPorFiltro().get('sin_evaluar')).toEqual([]);
        }
        expect(solicitudes).toEqual([null, 'cursor-sintetico', null, 'cursor-sintetico']);
    });

    it('S7: consulta IDs únicos por ámbito, plataforma y estado sin cambiar el resultado laboral', () => {
        const porConfirmar = { ...crearOferta(1, 80, 0), estado_evaluacion: 'pendiente',
            situacion_evaluacion: 'por_confirmar', ultimo_intento_evaluacion: 'fallo_tecnico' } as const;
        const fallo = 'fallo_tecnico';
        mockDemoService.esModoDemo.and.returnValue(true);
        mockDemoService.obtenerOfertasDemo.and.returnValue([
            porConfirmar, { ...porConfirmar },
            { ...crearOferta(2, 59, 0), plataforma: 'indeed', estado_evaluacion: 'rechazada',
                situacion_evaluacion: 'bajo_umbral', ultimo_intento_evaluacion: fallo, razon_evaluacion: 'Compatibilidad baja' },
            { ...crearOferta(3, 80, 0), situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: fallo },
            { ...crearOferta(4, 80, 0), situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'reevaluacion_solicitada' },
            { ...crearOferta(5, 80, 0), estado_evaluacion: 'pendiente' },
            { ...porConfirmar, id: 6, titulo: 'Oferta 6', estado_postulacion: 'cv_enviado' },
            { ...porConfirmar, id: 7, titulo: 'Oferta 7', estado_postulacion: 'descartada' },
            { ...crearOferta(8, 81, 0), situacion_evaluacion: 'aprobada', ultimo_intento_evaluacion: fallo },
            { ...crearOferta(9, 60, 0), estado_evaluacion: 'rechazada',
                situacion_evaluacion: 'rechazada', ultimo_intento_evaluacion: fallo, razon_evaluacion: 'Java es excluyente' },
            { ...crearOferta(10, 80, 0), ultimo_intento_evaluacion: null, evaluacion_error_mensaje: 'Error anterior' },
            { ...crearOferta(11, 80, 0), situacion_evaluacion: 'aprobada', ultimo_intento_evaluacion: fallo, evaluacion_error_mensaje: 'Fallo del último intento',
                fecha_evaluacion: '2026-07-14T00:00:00.000Z', razon_evaluacion: 'Resultado anterior' },
            { ...crearOferta(12, 80, 0), estado_postulacion: 'en_proceso' },
        ]);
        fixture.detectChanges();
        const raiz: HTMLElement = fixture.nativeElement;
        const resultados = raiz.querySelector('.resultados');
        const ambitos = resultados?.querySelector('[role="group"][aria-label="Ámbito de seguimiento"]');
        const filtros = resultados?.querySelector('[role="group"][aria-label="Filtros de evaluación"]');
        const secundarios = resultados?.querySelector<HTMLSelectElement>('select[aria-label="Filtros secundarios"]');
        const texto = (el: Element) => el.textContent!.trim().replace(/\s+/g, ' ');
        const botones = (grupo: Element | null | undefined) => Array.from(grupo?.querySelectorAll('button') ?? []);
        const pulsar = (grupo: Element | null | undefined, nombre: string) => {
            const boton = botones(grupo).find(el => texto(el) === nombre);
            expect(boton).withContext(nombre).toBeDefined();
            boton?.click();
            fixture.detectChanges();
        };
        const fila = (id: number) => Array.from(resultados?.querySelectorAll('tbody tr') ?? [])
            .find(el => el.querySelector('.titulo-texto')?.textContent?.trim() === `Oferta ${id}`);
        const esperarOfertas = (...ids: number[]) => {
            expect(Array.from(resultados?.querySelectorAll('tbody .titulo-texto') ?? []).map(texto))
                .toEqual(jasmine.arrayWithExactContents(ids.map(id => `Oferta ${id}`)));
        };
        const total = () => raiz.querySelector('[aria-labelledby="stat-label-total"]')?.textContent?.trim();
        expect(resultados?.querySelectorAll('app-tabla-ofertas').length).toBe(1);
        expect(total()).toBe('12');
        expect(botones(ambitos).map(texto)).toEqual(['Ofertas', 'Mis postulaciones', 'Descartadas manualmente']);
        expect(botones(filtros).map(texto)).toEqual(['Aprobadas 3', 'Rechazadas 2', 'Sin evaluar 2', 'Con fallo técnico 6']);
        expect(secundarios).toBeNull();
        esperarOfertas(1, 2, 3, 4, 5, 8, 9, 10, 11);

        pulsar(filtros, 'Aprobadas 3');
        esperarOfertas(8, 10, 11);
        expect(fila(8)?.textContent).toMatch(/aprobada/i);
        pulsar(filtros, 'Rechazadas 2');
        esperarOfertas(2, 9);
        expect(fila(2)?.textContent).toMatch(/rechazada/i);
        expect(fila(9)?.textContent).toMatch(/rechazada/i);
        for (const [id, motivo] of [[2, 'Compatibilidad baja'], [9, 'Java es excluyente']] as const) {
            fila(id)?.querySelector<HTMLButtonElement>('button[aria-label^="Ver detalle"]')?.click();
            fixture.detectChanges();
            expect(raiz.textContent).toContain(motivo);
            componente.dialogoVisible.set(false);
            fixture.detectChanges();
        }
        pulsar(filtros, 'Sin evaluar 2');
        esperarOfertas(4, 5);
        pulsar(filtros, 'Con fallo técnico 6');
        esperarOfertas(1, 2, 3, 8, 9, 11);
        expect(fila(8)?.textContent).toMatch(/aprobada/i);
        pulsar(filtros, 'Con fallo técnico 6');
        esperarOfertas(1, 2, 3, 4, 5, 8, 9, 10, 11);

        pulsar(filtros, 'Aprobadas 3');
        pulsar(resultados, 'Limpiar filtro');
        esperarOfertas(1, 2, 3, 4, 5, 8, 9, 10, 11);

        pulsar(ambitos, 'Mis postulaciones');
        esperarOfertas(6, 12);
        pulsar(filtros, 'Con fallo técnico 1');
        esperarOfertas(6);
        pulsar(ambitos, 'Descartadas manualmente');
        esperarOfertas(7);
        pulsar(ambitos, 'Ofertas');
        componente.filtroPlataforma.set('linkedin');
        fixture.detectChanges();
        expect(total()).toBe('11');
        expect(botones(filtros).map(texto)).toEqual(['Aprobadas 3', 'Rechazadas 1', 'Sin evaluar 2', 'Con fallo técnico 5']);
        expect(fila(2)).toBeUndefined();
        expect(mockOfertasService.obtenerBloqueSincronizacion).not.toHaveBeenCalled();
        expect(mockOfertasService.obtenerOfertas).not.toHaveBeenCalled();
        expect(mockOfertasService.actualizarPostulacionMasiva).not.toHaveBeenCalled();
        TestBed.inject(HttpTestingController).expectNone(() => true);
    });

    it('#180: combina búsqueda y plataforma con filtros sin subgrupos ni cambios de seguimiento', async () => {
        const desglose = (tipo: 'obligatorio' | 'deseable' | 'desconocido', evidenciaPerfil = 'Perfil sintético') => ({
            cumplidos: [], no_cumplidos: [], por_confirmar: [],
            exclusiones: [{ tipo, requisito: 'Java', evidencia_oferta: 'Texto sintético', evidencia_perfil: evidenciaPerfil }],
        });
        const fallo = 'fallo_tecnico' as const;
        const duda: Oferta = { ...crearOferta(1, 98, 0), situacion_evaluacion: 'por_confirmar',
            estado_evaluacion: 'pendiente', explicacion_evaluacion: desglose('desconocido'),
            ultimo_intento_evaluacion: fallo, evaluacion_error_mensaje: 'Fallo sintético posterior' };
        const bajo: Oferta = { ...crearOferta(2, 30, 0), situacion_evaluacion: 'bajo_umbral',
            estado_evaluacion: 'rechazada', explicacion_evaluacion: desglose('deseable') };
        mockDemoService.esModoDemo.and.returnValue(true);
        mockDemoService.obtenerOfertasDemo.and.returnValue([
            duda, bajo,
            { ...duda, id: 3, titulo: 'Oferta 3', explicacion_evaluacion: desglose('obligatorio') },
            { ...bajo, id: 4, titulo: 'Oferta 4', explicacion_evaluacion: desglose('obligatorio') },
            { ...crearOferta(5, 15, 0), estado_evaluacion: 'rechazada', situacion_evaluacion: 'legado' },
            { ...crearOferta(6, 85, 0), estado_evaluacion: 'pendiente', situacion_evaluacion: 'sin_evaluar' },
            { ...crearOferta(7, 95, 0), estado_evaluacion: 'pendiente', situacion_evaluacion: 'sin_evaluar',
                ultimo_intento_evaluacion: fallo, evaluacion_error_mensaje: 'Por confirmar' },
            { ...crearOferta(8, 40, 0), estado_evaluacion: 'rechazada' },
            { ...duda, id: 9, titulo: 'Oferta 9', plataforma: 'computrabajo', explicacion_evaluacion: desglose('obligatorio', ' ') },
            { ...bajo, id: 10, titulo: 'Oferta 10', estado_postulacion: 'cv_enviado' },
        ]);
        fixture.detectChanges();
        const raiz: HTMLElement = fixture.nativeElement;
        const pulsar = (grupo: string, nombre: string) => {
            const boton = Array.from(raiz.querySelectorAll<HTMLButtonElement>(`[aria-label="${grupo}"] button`))
                .find(el => el.textContent?.trim() === nombre);
            expect(boton).withContext(nombre).toBeDefined();
            boton?.click();
            fixture.detectChanges();
        };
        const filtros = 'Filtros de evaluación';
        const filas = () => Array.from(raiz.querySelectorAll('tbody .titulo-texto')).map(el => el.textContent?.trim());
        pulsar(filtros, 'Aprobadas 0');
        expect(filas()).toEqual([]);
        expect(raiz.querySelector('[aria-label="Grupos de Aprobadas"]')).toBeNull();
        pulsar(filtros, 'Con fallo técnico 4');
        expect(filas()).toEqual(jasmine.arrayWithExactContents(['Oferta 1', 'Oferta 3', 'Oferta 7', 'Oferta 9']));
        const buscador = raiz.querySelector<HTMLInputElement>('#filtro-busqueda-input')!;
        buscador.value = 'Oferta 9';
        buscador.dispatchEvent(new Event('input'));
        await fixture.whenStable();
        fixture.detectChanges();
        expect(filas()).toEqual(['Oferta 9']);
        pulsar(filtros, 'Rechazadas 3');
        expect(filas()).toEqual([]);
        expect(raiz.querySelector('#filtro-busqueda-input')).toBe(buscador);
        buscador.value = '';
        buscador.dispatchEvent(new Event('input'));
        await fixture.whenStable();
        fixture.detectChanges();
        expect(filas()).toEqual(jasmine.arrayWithExactContents(['Oferta 2', 'Oferta 4', 'Oferta 8']));
        componente.filtroPlataforma.set('computrabajo');
        fixture.detectChanges();
        expect(filas()).toEqual([]);
        pulsar(filtros, 'Con fallo técnico 1');
        expect(filas()).toEqual(['Oferta 9']);
        componente.filtroPlataforma.set(null);
        pulsar('Ámbito de seguimiento', 'Mis postulaciones');
        pulsar(filtros, 'Rechazadas 1');
        expect(filas()).toEqual(['Oferta 10']);
        expect(raiz.querySelectorAll('app-tabla-ofertas').length).toBe(1);
        expect(raiz.querySelector('[aria-labelledby="stat-label-total"]')?.textContent?.trim()).toBe('10');
        expect(mockOfertasService.obtenerBloqueSincronizacion).not.toHaveBeenCalled();
        expect(mockOfertasService.obtenerOfertas).not.toHaveBeenCalled();
        expect(mockOfertasService.actualizarPostulacionMasiva).not.toHaveBeenCalled();
        TestBed.inject(HttpTestingController).expectNone(() => true);
    });

    it('vuelve a una página válida al reducir la lista sin perder la búsqueda', async () => {
        mockDemoService.esModoDemo.and.returnValue(true);
        mockDemoService.obtenerOfertasDemo.and.returnValue(Array.from({ length: 24 }, (_, i) => ({
            ...crearOferta(i + 1, 100 - i, 0),
            estado_evaluacion: i === 0 ? 'rechazada' : 'aprobada',
        })));
        fixture.detectChanges();
        const raiz: HTMLElement = fixture.nativeElement;
        const buscador = raiz.querySelector<HTMLInputElement>('#filtro-busqueda-input')!;
        buscador.value = 'Oferta';
        buscador.dispatchEvent(new Event('input'));
        await fixture.whenStable();
        fixture.detectChanges();
        const primeraFila = () => raiz.querySelector('.resultados tbody .titulo-texto')?.textContent?.trim();
        raiz.querySelector<HTMLButtonElement>('.p-paginator-next')!.click();
        fixture.detectChanges();
        expect(primeraFila()).toBe('Oferta 21');

        Array.from(raiz.querySelectorAll<HTMLButtonElement>('[aria-label="Filtros de evaluación"] button'))
            .find(boton => boton.textContent?.trim().startsWith('Rechazadas '))!.click();
        fixture.detectChanges();
        expect(primeraFila()).toBe('Oferta 1');
        expect(raiz.querySelector('#filtro-busqueda-input')).toBe(buscador);
        expect(buscador.value).toBe('Oferta');
    });

    it('#142: combina recencia y plataforma con el último intento sin reclasificar ofertas', () => {
        fixture.detectChanges();
        const reciente = new Date().toISOString();
        const base = (id: number) => ({ ...crearOferta(id, 80, 0), fecha_extraccion: reciente });
        const fallo = 'fallo_tecnico' as const;
        const ofertas: Oferta[] = [
            { ...base(1), estado_evaluacion: 'pendiente', situacion_evaluacion: 'por_confirmar', ultimo_intento_evaluacion: fallo,
                estado_postulacion: 'cv_enviado' },
            { ...base(2), plataforma: 'computrabajo', situacion_evaluacion: 'bajo_umbral', porcentaje_match: 59, ultimo_intento_evaluacion: fallo },
            { ...base(3), estado_evaluacion: 'pendiente', situacion_evaluacion: 'sin_evaluar', porcentaje_match: null, ultimo_intento_evaluacion: fallo },
            { ...base(4), ultimo_intento_evaluacion: null, evaluacion_error_mensaje: 'Mensaje previo que no define el intento actual' },
            { ...base(5), ultimo_intento_evaluacion: 'reevaluacion_solicitada' },
            { ...base(6), fecha_extraccion: '2020-01-01', ultimo_intento_evaluacion: fallo },
            { ...base(7), evaluacion_error_mensaje: 'Error histórico sintético', fecha_evaluacion: reciente },
            { ...base(8), situacion_evaluacion: 'bajo_umbral', porcentaje_match: 59 },
            { ...base(9), evaluacion_error_mensaje: 'REEVALUACION_SOLICITADA' },
            { ...base(10), fecha_extraccion: 'inválida', ultimo_intento_evaluacion: fallo, estado_postulacion: 'descartada' },
        ];
        componente.ofertas.set(ofertas);
        componente.modoReevaluacion.set(true);
        fixture.detectChanges();

        const raiz: HTMLElement = fixture.nativeElement;
        const control = raiz.querySelector<HTMLInputElement>('#filtro-ultimas-evaluaciones-fallidas');
        expect(control).not.toBeNull();
        expect(control?.checked).toBeFalse();
        const ids = () => componente.ofertasReevaluables().map(oferta => oferta.id);
        expect(ids()).toEqual(jasmine.arrayWithExactContents([1, 2, 3, 4, 5, 7, 8, 9]));
        const vista = componente.ofertasDeLaVista();
        const total = componente.statTotal();
        const lecturas = mockOfertasService.obtenerBloqueSincronizacion.calls.count();
        control?.click();
        fixture.detectChanges();
        expect(ids()).toEqual(jasmine.arrayWithExactContents([1, 2, 3]));
        expect(componente.ofertasReevaluables().find(oferta => oferta.id === 1)?.estado_postulacion).toBe('cv_enviado');
        componente.ambitoActivo.set('descartadas');
        expect(componente.ofertasPorFiltro().get('fallo_tecnico')?.map(oferta => oferta.id)).toEqual([10]);
        componente.ambitoActivo.set('ofertas');
        expect(componente.ofertasDeLaVista()).toEqual(vista);
        expect(componente.statTotal()).toBe(total);
        expect(mockOfertasService.obtenerBloqueSincronizacion.calls.count()).toBe(lecturas);
        expect(mockOfertasService.actualizarPostulacionMasiva).not.toHaveBeenCalled();
        componente.filtroPlataforma.set('computrabajo');
        fixture.detectChanges();
        expect(ids()).toEqual([2]);
    });

    it('#142: invalida la confirmación al filtrar o refrescar y sólo envía la selección nueva', async () => {
        const fecha_extraccion = new Date().toISOString();
        const primera: Oferta = { ...crearOferta(1, 80, 0), fecha_extraccion, ultimo_intento_evaluacion: 'fallo_tecnico' };
        const segunda: Oferta = { ...primera, id: 2, titulo: 'Oferta 2' };
        const tercera: Oferta = { ...primera, id: 3, titulo: 'Oferta 3', ultimo_intento_evaluacion: null };
        mockPersistenciaService.obtenerOfertasSincronizadas.and.resolveTo([primera, segunda, tercera]);
        fixture.detectChanges();
        const http = TestBed.inject(HttpTestingController);
        for (const recurso of ['evaluacion', 'automatizacion']) {
            http.expectOne(req => req.method === 'GET' && req.url.endsWith(`/${recurso}/progreso`))
                .flush({ exito: true, datos: { activo: false } });
        }
        componente.seleccionarParaReevaluar();
        await fixture.whenStable();
        fixture.detectChanges();

        const raiz: HTMLElement = fixture.nativeElement;
        const checkbox = (titulo: string) => Array.from(raiz.querySelectorAll<HTMLTableRowElement>('.vista-desktop tbody tr'))
            .find(fila => fila.textContent?.includes(titulo))?.querySelector<HTMLInputElement>('input[type="checkbox"]');
        const boton = (accion: string) => raiz.querySelector<HTMLButtonElement>(`button[data-accion="${accion}"]`);
        const filtro = raiz.querySelector<HTMLInputElement>('#filtro-ultimas-evaluaciones-fallidas');
        expect(filtro).not.toBeNull();
        const escritura = (req: { method: string }) => req.method === 'POST' || req.method === 'PATCH';
        const seleccionar = (titulo: string) => {
            expect(checkbox(titulo)).toBeDefined();
            checkbox(titulo)?.click();
            fixture.detectChanges();
            expect(checkbox(titulo)?.checked).toBeTrue();
        };
        const preparar = () => {
            expect(boton('reevaluar')?.disabled).toBeFalse();
            boton('reevaluar')?.click();
            fixture.detectChanges();
            expect(boton('confirmar-reevaluacion')?.parentElement?.textContent).toContain('llamadas pagas');
        };
        seleccionar('Oferta 1');
        seleccionar('Oferta 3');
        preparar();
        filtro?.click();
        fixture.detectChanges();
        expect(checkbox('Oferta 1')?.checked).toBeTrue();
        expect(checkbox('Oferta 3')).toBeUndefined();
        expect(boton('confirmar-reevaluacion')).toBeNull();
        http.expectNone(escritura);

        preparar();
        mockPersistenciaService.obtenerOfertasSincronizadas.and.resolveTo([
            { ...primera, ultimo_intento_evaluacion: null }, segunda, tercera,
        ]);
        componente.cargarDatos();
        await fixture.whenStable();
        fixture.detectChanges();
        expect(filtro?.checked).toBeTrue();
        expect(checkbox('Oferta 1')).toBeUndefined();
        expect(boton('reevaluar')).toBeNull();
        expect(boton('confirmar-reevaluacion')).toBeNull();
        http.expectNone(escritura);

        seleccionar('Oferta 2');
        preparar();
        boton('confirmar-reevaluacion')?.click();
        const envio = http.expectOne(escritura);
        expect(envio.request.method).toBe('POST');
        expect(envio.request.url).toMatch(/\/evaluacion\/ejecutar$/);
        expect(envio.request.body).toEqual({ ids: [2] });
        envio.flush({ exito: true, en_curso: false });
        http.expectNone(escritura);
    });

    it('mantengo la falla visible y el payload técnico cerrado sin perder contadores', () => {
        mockDemoService.esModoDemo.and.returnValue(true);
        mockDemoService.obtenerOfertasDemo.and.returnValue([crearOferta(1, 80, 0)] as any);
        componente.estadoOperativoSincronizacion.set({ estado: 'fallida', fecha_corte: '2026-01-15',
            max_id: 48, total_inicial: 1, recibidos: 0, duplicados: 0 });
        fixture.detectChanges();
        const raiz: HTMLElement = fixture.nativeElement;
        const detalle = raiz.querySelector<HTMLDetailsElement>('.dashboard__sincronizacion details');
        expect(detalle?.open).toBeFalse();
        expect(raiz.querySelector('.dashboard__sincronizacion [role="alert"]')?.textContent).toContain('fallida');
        expect(raiz.querySelector('[aria-labelledby="stat-label-total"]')?.textContent).toContain('1');
        detalle!.open = true;
        expect(detalle?.textContent).toContain('Máximo ID: 48');
        expect(mockOfertasService.obtenerBloqueSincronizacion).not.toHaveBeenCalled();
    });

    it('issue58: informo la recuperación alternativa y limpio la falla al sincronizar nuevamente', async () => {
        mockDemoService.esModoDemo.and.returnValue(true);
        fixture.detectChanges();
        mockDemoService.esModoDemo.and.returnValue(false);
        mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(throwError(() => ({
            status: 500, error: { error: 'Servicio temporalmente no disponible' },
        })));
        mockOfertasService.obtenerOfertas.and.returnValue(of({ exito: true, datos: [crearOferta(58, 80, 0)] }) as any);
        componente.cargarDatos();
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        expect(componente.ofertas().map(oferta => oferta.id)).toEqual([58]);
        expect(componente.mensajeEstado()).toContain('vía alternativa');
        expect(componente.mensajeEstado()).toContain('Servicio temporalmente no disponible');
        // Renderizo sin inicializar peticiones de los hijos.
        mockDemoService.esModoDemo.and.returnValue(true);
        mockDemoService.obtenerOfertasDemo.and.returnValue(componente.ofertas() as any);
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('.dashboard__sincronizacion [role="alert"]')).toBeNull();
        expect(fixture.nativeElement.textContent).toContain('sincronización falló');
        mockDemoService.esModoDemo.and.returnValue(false);
        mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(of({ exito: true, datos: [],
            completada: true, total_inicial: 0, fecha_corte: '', max_id: 0, cursor_siguiente: null }));
        componente.cargarDatos();
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        expect(componente.estadoOperativoSincronizacion()?.estado).toBe('completada');
        expect(componente.mensajeEstado()).toBeNull();
    });

    it('#150: si ambas lecturas fallan, permite revisar pero no confirmar con datos anteriores', async () => {
        fixture.detectChanges();
        const http = TestBed.inject(HttpTestingController);
        http.expectOne(req => req.url.endsWith('/scraping/previsualizacion'))
            .flush({ exito: true, datos: { plataformas: [] } });
        await fixture.whenStable();
        const fallo: Oferta = { ...crearOferta(1, 80, 0), fecha_extraccion: new Date().toISOString(),
            ultimo_intento_evaluacion: 'fallo_tecnico' };
        componente.ofertas.set([fallo]);
        mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(throwError(() => new Error('Bloque no disponible')));
        mockOfertasService.obtenerOfertas.and.returnValue(throwError(() => new Error('Listado no disponible')));
        fixture.detectChanges();
        const raiz: HTMLElement = fixture.nativeElement;
        const revisar = Array.from(raiz.querySelectorAll('button')).find(boton => boton.textContent?.trim() === 'Revisar fallos');
        expect(revisar?.disabled).toBeFalse();
        revisar?.click();
        await fixture.whenStable();
        fixture.detectChanges();

        const selector = raiz.querySelector('section[aria-label="Selección para reevaluación"]');
        expect(selector?.textContent).toContain('Oferta 1');
        expect(raiz.querySelector('.dashboard__sincronizacion [role="alert"]')?.textContent).toContain('fallida');
        expect(componente.datosDesdeCache()).toBeTrue();
        const seleccionar = selector?.querySelector<HTMLInputElement>('input[aria-label="Seleccionar Oferta 1"]');
        expect(seleccionar?.disabled).toBeTrue();
        seleccionar?.click();
        fixture.detectChanges();
        expect(seleccionar?.checked).toBeFalse();
        expect(selector?.querySelector('[data-accion="reevaluar"]')).toBeNull();
        expect(selector?.querySelector('[data-accion="confirmar-reevaluacion"]')).toBeNull();
        expect(raiz.textContent).not.toContain('Evaluación iniciada');
        http.expectNone(req => req.method === 'POST');
    });

    it('issue58: conservo datos y causa visible cuando fallan sincronización y alternativa', async () => {
        mockDemoService.esModoDemo.and.returnValue(true);
        fixture.detectChanges();
        mockDemoService.esModoDemo.and.returnValue(false);
        componente.ofertas.set([crearOferta(58, 80, 0)]);
        mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(throwError(() => ({
            status: 500, error: { error: 'No pude consultar el bloque de ofertas' },
        })));
        mockOfertasService.obtenerOfertas.and.returnValue(throwError(() => new Error('Listado no disponible')));
        componente.cargarDatos();
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        mockDemoService.esModoDemo.and.returnValue(true);
        mockDemoService.obtenerOfertasDemo.and.returnValue(componente.ofertas() as any);
        fixture.detectChanges();
        const alerta = fixture.nativeElement.querySelector('.dashboard__sincronizacion [role="alert"]');
        expect(alerta?.textContent).toContain('No pude consultar el bloque de ofertas');
        expect(alerta?.closest('details')).toBeNull();
        expect(fixture.nativeElement.textContent).toContain('REINTENTAR');
        expect(componente.ofertas().map(oferta => oferta.id)).toEqual([58]);
        expect(componente.datosDesdeCache()).toBeTrue();
    });

    it('encola una sola recarga cuando la acción termina durante una sincronización', async () => {
        const bloque = new Subject<any>();
        mockOfertasService.obtenerBloqueSincronizacion.and.returnValues(bloque, of({
            exito: true, datos: [], total: 0, fecha_corte: '', max_id: 0,
            total_inicial: 0, cursor_siguiente: null, completada: true,
        }));
        const trabajo = (componente as any).sincronizarOfertas();
        await Promise.resolve();
        componente.cargarDatos();
        componente.cargarDatos();
        bloque.next({ exito: true, datos: [], total: 0, fecha_corte: '', max_id: 0,
            total_inicial: 0, cursor_siguiente: null, completada: true });
        await trabajo;
        await Promise.resolve();
        expect(mockOfertasService.obtenerBloqueSincronizacion).toHaveBeenCalledTimes(2);
    });

    it('conserva una postulación que termina mientras el GET sigue pendiente', async () => {
        const local = crearOferta(1, 80, 0);
        componente.ofertas.set([local]);
        componente.filtroPlataforma.set('linkedin');
        componente.mostrarDetalle(local);
        const bloque = new Subject<any>();
        mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(bloque);
        const trabajo = (componente as any).sincronizarOfertas();
        await Promise.resolve();
        local.estado_postulacion = 'cv_enviado';
        componente.onPostulacionPendiente({ id: 1, pendiente: true });
        componente.onPostulacionPendiente({ id: 1, pendiente: false });
        mockPersistenciaService.obtenerOfertasSincronizadas.and.resolveTo([crearOferta(1, 80, 0)]);
        bloque.next({ exito: true, datos: [crearOferta(1, 80, 0)], total: 1, fecha_corte: '',
            max_id: 1, total_inicial: 1, cursor_siguiente: null, completada: true });
        await trabajo;
        expect(componente.ofertas()[0].estado_postulacion).toBe('cv_enviado');
        expect(componente.ofertaSeleccionada()).toBe(componente.ofertas()[0]);
        expect(componente.filtroPlataforma()).toBe('linkedin');
    });

    it('no solapo polling y sincronización; la finalización espera el GET en curso', async () => {
        const lectura = new Subject<any>();
        mockOfertasService.obtenerOfertas.and.returnValue(lectura);
        componente.onProgresoEvaluacion();
        componente.cargarDatos();
        componente.cargarDatos();
        expect(mockOfertasService.obtenerBloqueSincronizacion).not.toHaveBeenCalled();
        lectura.next({ exito: true, datos: [] });
        lectura.complete();
        await Promise.resolve();
        expect(mockOfertasService.obtenerBloqueSincronizacion).toHaveBeenCalledTimes(1);
        componente.onProgresoEvaluacion();
        expect(mockOfertasService.obtenerOfertas).toHaveBeenCalledTimes(1);
    });

    it('destruir el dashboard cancela GET y descarta la recarga encolada', async () => {
        const bloque = new Subject<any>();
        mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(bloque);
        const trabajo = (componente as any).sincronizarOfertas();
        await Promise.resolve();
        componente.cargarDatos();
        fixture.destroy();
        await trabajo;
        bloque.next({ exito: true, datos: [], completada: true });
        expect(mockOfertasService.obtenerBloqueSincronizacion).toHaveBeenCalledTimes(1);
        expect(mockOfertasService.obtenerOfertas).not.toHaveBeenCalled();
    });

    it('preservo el estado optimista también cuando la sincronización usa fallback', async () => {
        const local = crearOferta(1, 80, 0);
        componente.ofertas.set([local]);
        const lectura = new Subject<any>();
        mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(throwError(() => new Error('sin cursor')));
        mockOfertasService.obtenerOfertas.and.returnValue(lectura);
        const trabajo = (componente as any).sincronizarOfertas();
        await Promise.resolve();
        local.estado_postulacion = 'en_proceso';
        componente.onPostulacionPendiente({ id: 1, pendiente: true });
        componente.onPostulacionPendiente({ id: 1, pendiente: false });
        await Promise.resolve();
        lectura.next({ exito: true, datos: [crearOferta(1, 80, 0)] });
        await trabajo;
        expect(componente.ofertas()[0].estado_postulacion).toBe('en_proceso');
        expect(componente.sincronizando()).toBeFalse();
    });

    it('should create', () => {
        expect(componente).toBeTruthy();
    });

    it('cargarDatos() inicia la sincronización por cursor', async () => {
        await (componente as any).sincronizarOfertas();
        expect(mockOfertasService.obtenerBloqueSincronizacion).toHaveBeenCalledWith(500, null);
    });

    it('espera el reset persistente antes del primer bloque de un snapshot nuevo', async () => {
        let resolverReset!: () => void;
        mockPersistenciaService.limpiarSincronizacion.and.returnValue(new Promise<void>(resolve => {
            resolverReset = resolve;
        }));

        const sincronizacion = (componente as any).sincronizarOfertas();
        expect(mockOfertasService.obtenerBloqueSincronizacion).not.toHaveBeenCalled();

        resolverReset();
        await sincronizacion;
        expect(mockOfertasService.obtenerBloqueSincronizacion).toHaveBeenCalledWith(500, null);
    });

    it('informa fallback en memoria y conserva el progreso del bloque confirmado', async () => {
        const oferta = crearOferta(11, 80, 2);
        mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(of({
            exito: true,
            datos: [oferta],
            total: 1,
            fecha_corte: '2026-06-15T00:00:00.000Z',
            max_id: 11,
            total_inicial: 1,
            cursor_siguiente: null,
            completada: true,
        }));
        mockPersistenciaService.guardarBloqueSincronizacion.and.resolveTo({ fallback: true, total: 1 });
        mockPersistenciaService.obtenerOfertasSincronizadas.and.resolveTo([oferta]);

        await (componente as any).sincronizarOfertas();

        expect(componente.progresoSincronizacion()).toBe(100);
        expect(componente.fallbackSincronizacion()).toBeTrue();
        expect(componente.mensajeEstado()).toContain('memoria temporal');
        expect(componente.ofertas().map(ofertaActual => ofertaActual.id)).toEqual([11]);
    });

    it('cancela, conserva el snapshot accesible y reanuda sin duplicar IDs', async () => {
        const oferta = crearOferta(12, 80, 0);
        const ofertaNueva = crearOferta(13, 75, 0);
        mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(of({
            exito: true,
            datos: [oferta],
            total: 2,
            fecha_corte: '2026-06-15T00:00:00.000Z',
            max_id: 13,
            total_inicial: 2,
            cursor_siguiente: 'cursor-confirmado',
            completada: false,
        }));
        mockPersistenciaService.guardarBloqueSincronizacion.and.resolveTo({ fallback: false, total: 1 });
        mockPersistenciaService.obtenerOfertasSincronizadas.and.callFake(async () => {
            componente.cancelarSincronizacion();
            return [oferta];
        });

        await (componente as any).sincronizarOfertas();
        expect(componente.mensajeEstado()).toContain('cancelada');
        expect(componente.estadoOperativoSincronizacion()).toEqual({
            estado: 'cancelada',
            fecha_corte: '2026-06-15T00:00:00.000Z',
            max_id: 13,
            total_inicial: 2,
            recibidos: 1,
            duplicados: 0,
        });
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('Recibidos únicos: 1');
        expect(fixture.nativeElement.textContent).not.toContain('Sincronización completada');

        mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(of({
            exito: true,
            datos: [oferta, ofertaNueva],
            total: 2,
            fecha_corte: '2026-06-15T00:00:00.000Z',
            max_id: 13,
            total_inicial: 2,
            cursor_siguiente: null,
            completada: true,
        }));
        mockPersistenciaService.obtenerOfertasSincronizadas.and.resolveTo([oferta, ofertaNueva]);
        await (componente as any).sincronizarOfertas();

        expect(mockPersistenciaService.limpiarSincronizacion).toHaveBeenCalledTimes(1);
        expect(componente.ofertas().map(ofertaActual => ofertaActual.id)).toEqual([12, 13]);
        expect(componente.estadoOperativoSincronizacion()).toEqual(jasmine.objectContaining({
            estado: 'completada',
            recibidos: 2,
            duplicados: 1,
        }));
    });

    it('aborta el bloque pendiente, conserva el cursor confirmado y no usa el listado legacy', async () => {
        let abortada = false;
        const ofertaConfirmada = crearOferta(15, 80, 0);
        (componente as any).cursorSincronizacion = 'cursor-confirmado';
        (componente as any).idsSincronizacion.add(ofertaConfirmada.id);
        componente.estadoOperativoSincronizacion.set({
            estado: 'en_progreso',
            fecha_corte: '2026-06-15T00:00:00.000Z',
            max_id: 16,
            total_inicial: 2,
            recibidos: 1,
            duplicados: 0,
        });
        mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(new Observable(() => () => {
            abortada = true;
        }));

        const sincronizacion = (componente as any).sincronizarOfertas();
        componente.cancelarSincronizacion();

        expect(abortada).toBeTrue();
        await sincronizacion;
        expect((componente as any).cursorSincronizacion).toBe('cursor-confirmado');
        expect(componente.estadoOperativoSincronizacion()).toEqual(jasmine.objectContaining({
            estado: 'cancelada',
            recibidos: 1,
        }));
        expect(mockOfertasService.obtenerOfertas).not.toHaveBeenCalled();
    });

    it('cancela el primer bloque pendiente y permite reanudar desde cero', async () => {
        let abortada = false;
        mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(new Observable(() => () => {
            abortada = true;
        }));

        const sincronizacion = (componente as any).sincronizarOfertas();
        await Promise.resolve();
        componente.cancelarSincronizacion();
        await sincronizacion;

        expect(abortada).toBeTrue();
        expect(componente.estadoOperativoSincronizacion()).toEqual({
            estado: 'cancelada',
            fecha_corte: '',
            max_id: 0,
            total_inicial: 0,
            recibidos: 0,
            duplicados: 0,
        });
        fixture.detectChanges();
        expect(fixture.nativeElement.textContent).toContain('REANUDAR');
        expect(mockOfertasService.obtenerOfertas).not.toHaveBeenCalled();
    });

    it('no reemplaza el estado completada por cancelada', async () => {
        mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(of({
            exito: true,
            datos: [crearOferta(14, 80, 0)],
            total: 1,
            fecha_corte: '2026-06-15T00:00:00.000Z',
            max_id: 14,
            total_inicial: 1,
            cursor_siguiente: null,
            completada: true,
        }));
        mockPersistenciaService.obtenerOfertasSincronizadas.and.resolveTo([crearOferta(14, 80, 0)]);

        await (componente as any).sincronizarOfertas();
        componente.cancelarSincronizacion();

        expect(componente.estadoOperativoSincronizacion()?.estado).toBe('completada');
    });

    it('conserva el orden habitual cuando la preferencia no está disponible', () => {
        mockPreferenciasService.obtenerPreferencias.and.returnValue(throwError(() => new Error('sin preferencias')));

        fixture.detectChanges();

        expect(componente.priorizarOfertasIa()).toBeFalse();
        expect(componente.mensajeEstado()).toContain('orden habitual');
    });

    it('limita el bonus de prioridad IA según la preferencia y conserva el orden observable', () => {
        mockPreferenciasService.obtenerPreferencias.and.returnValue(of({
            exito: true,
            datos: { priorizar_ofertas_ia: true, bonus_maximo_prioridad_ia: 5 },
        }));
        fixture.detectChanges();
        componente.ofertas.set([
            crearOferta(1, 96, 0),
            crearOferta(2, 92, 10),
            crearOferta(3, 89, 100),
        ]);

        expect(componente.ofertasDeLaVista().map(oferta => oferta.id)).toEqual([2, 1, 3]);
    });

    it('#194 ORD-01: prioriza roles explícitos sólo en Aprobadas de Ofertas, sin cambiar veredictos', () => {
        mockPreferenciasService.obtenerPreferencias.and.returnValue(of({
            exito: true, datos: { priorizar_ofertas_ia: true, bonus_maximo_prioridad_ia: 5 },
        }));
        fixture.detectChanges();
        const aprobada = (id: number, titulo: string, score: number, bonus = 0): Oferta =>
            ({ ...crearOferta(id, score, bonus), titulo, situacion_evaluacion: 'aprobada' });
        const dev = aprobada(19401, 'Desarrolladora Frontend Jr.', 25);
        const qa = aprobada(19402, 'QA Tester', 75);
        const soporte = aprobada(19403, 'Soporte IT', 99, 5);
        const rechazada: Oferta = { ...aprobada(19404, 'Desarrollador Junior', 90),
            estado_evaluacion: 'rechazada', situacion_evaluacion: 'rechazada' };
        const sinNivel = aprobada(19405, 'Software Developer', 87);
        const sinRol = aprobada(19406, 'Analista Junior', 92);
        const devNivel: Oferta = { ...aprobada(19407, 'Software Engineer', 31), nivel_requerido: 'junior' };
        const qaBonus = aprobada(19408, 'Analista QA', 72, 5);
        const inglesNoIT = aprobada(19409, 'Customer Support', 95);
        const nivelContradictorio: Oferta = { ...aprobada(19410, 'Software Engineer Lead', 94), nivel_requerido: 'junior' };
        componente.ofertas.set([
            dev, qa, soporte, rechazada, sinNivel, sinRol, devNivel, qaBonus, inglesNoIT, nivelContradictorio,
            { ...dev, id: 19411, estado_postulacion: 'cv_enviado' },
            { ...soporte, id: 19412, estado_postulacion: 'cv_enviado' },
            { ...dev, id: 19413, estado_postulacion: 'descartada' },
            { ...soporte, id: 19414, estado_postulacion: 'descartada' },
        ]);
        const ids = () => componente.ofertasDeLaVista().map(oferta => oferta.id);
        expect(componente.filtroEvaluacion()).toBeNull();
        expect(ids()).toEqual([19403, 19409, 19410, 19406, 19404, 19405, 19408, 19402, 19407, 19401]);
        componente.alternarFiltroEvaluacion('aprobada');
        expect(ids()).toEqual([19407, 19401, 19408, 19402, 19403, 19409, 19410, 19406, 19405]);
        componente.ambitoActivo.set('postuladas');
        expect(ids()).toEqual([19412, 19411]);
        componente.ambitoActivo.set('descartadas');
        expect(ids()).toEqual([19414, 19413]);
        componente.ambitoActivo.set('ofertas');
        componente.alternarFiltroEvaluacion('rechazada');
        expect(componente.ofertasDeLaVista().map(o => [o.id, o.porcentaje_match])).toEqual([[19404, 90]]);
        expect(dev.porcentaje_match).toBe(25);
        expect(dev.situacion_evaluacion).toBe('aprobada');
    });

    describe('#194 ORD-01: orden en la tabla visible', () => {
        const desarrollo = 'Desarrollo Jr';
        const python = 'Junior Python Developer';
        const mentoria = 'Desarrollador Jr con mentor Senior';
        const sinNivelPropio = 'Desarrollador con mentor Junior';
        const qa = 'QA Tester';
        const soporte = 'Soporte IT';
        const rechazada = 'Desarrollo Jr rechazado';
        const historica = 'Soporte IT rechazado';
        let raiz: HTMLElement;
        let angosta: boolean;
        const texto = (elemento: Element) => elemento.textContent!.trim().replace(/\s+/g, ' ');
        const buscar = <T extends HTMLElement>(selector: string) => raiz.querySelector<T>(selector)!;
        const titulos = (selector: string) => [...raiz.querySelectorAll(selector)].map(texto);
        const filas = () => titulos('.vista-desktop tbody .titulo-texto');
        const pulsar = (selector: string) => {
            buscar<HTMLElement>(selector).click();
            fixture.detectChanges();
        };
        const pulsarPorNombre = (grupo: string, nombre: string) => {
            const boton = [...raiz.querySelectorAll<HTMLButtonElement>(`[aria-label="${grupo}"] button`)]
                .find(elemento => texto(elemento) === nombre);
            expect(boton).withContext(nombre).toBeDefined();
            boton!.click();
            fixture.detectChanges();
        };
        const evaluar = (nombre: string) => pulsarPorNombre('Filtros de evaluación', nombre);

        beforeEach(async () => {
            angosta = false;
            const matchMedia = window.matchMedia.bind(window);
            spyOn(window, 'matchMedia').and.callFake(consulta => consulta === '(max-width: 990px)'
                ? ({ matches: angosta } as MediaQueryList) : matchMedia(consulta));
            componente.integradaEnMesa.set(true);
            const dev: Oferta = { ...crearOferta(1, 25, 0), titulo: desarrollo, empresa: 'Empresa Z',
                situacion_evaluacion: 'aprobada' };
            const calidad: Oferta = { ...crearOferta(2, 75, 0), titulo: qa, empresa: 'Empresa A',
                situacion_evaluacion: 'aprobada', ultimo_intento_evaluacion: 'fallo_tecnico' };
            const ayuda: Oferta = { ...crearOferta(3, 99, 5), titulo: soporte, empresa: 'Empresa M',
                situacion_evaluacion: 'aprobada', ultimo_intento_evaluacion: 'fallo_tecnico' };
            const ofertas: Oferta[] = [
                { ...dev, id: 4, titulo: rechazada, porcentaje_match: 90, estado_evaluacion: 'rechazada',
                    situacion_evaluacion: 'rechazada', fecha_extraccion: '2026-07-17T00:00:00.000Z' },
                { ...dev, id: 5, titulo: 'Desarrollo Jr pendiente reciente', porcentaje_match: null, estado_evaluacion: 'pendiente',
                    situacion_evaluacion: 'sin_evaluar', fecha_extraccion: '2026-07-17T00:00:00.000Z' },
                { ...ayuda, id: 6, titulo: 'Soporte IT pendiente anterior', porcentaje_match: null, estado_evaluacion: 'pendiente',
                    situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: null },
                { ...dev, id: 7, estado_postulacion: 'cv_enviado' }, { ...ayuda, id: 8, estado_postulacion: 'cv_enviado' },
                { ...dev, id: 9, estado_postulacion: 'descartada' }, { ...ayuda, id: 10, estado_postulacion: 'descartada' },
                { ...ayuda, id: 11, titulo: historica, porcentaje_match: 95, estado_evaluacion: 'rechazada',
                    situacion_evaluacion: 'bajo_umbral', ultimo_intento_evaluacion: null },
                { ...dev, id: 12, titulo: python, porcentaje_match: 40, empresa: 'Empresa B' },
                { ...dev, id: 13, titulo: mentoria, porcentaje_match: 60, empresa: 'Empresa C' },
                { ...dev, id: 14, titulo: sinNivelPropio, porcentaje_match: 85, empresa: 'Empresa D' },
                ayuda, calidad, dev,
            ];
            mockOfertasService.obtenerBloqueSincronizacion.and.returnValue(of({
                exito: true, datos: ofertas, total: ofertas.length, fecha_corte: '2026-07-18T00:00:00.000Z',
                max_id: 14, total_inicial: ofertas.length, cursor_siguiente: null, completada: true,
            }));
            mockPersistenciaService.obtenerOfertasSincronizadas.and.resolveTo(ofertas);
            fixture.detectChanges();
            const http = TestBed.inject(HttpTestingController);
            http.expectOne(req => req.url.endsWith('/scraping/previsualizacion'))
                .flush({ exito: true, datos: { plataformas: [] } });
            await fixture.whenStable();
            fixture.detectChanges();
            raiz = fixture.nativeElement;
            pulsar('[aria-controls="filtros-mesa"]');
        });

        it('prioriza Junior Python Developer sobre QA y Soporte IT', () => {
            evaluar('Aprobadas 6');
            expect(filas().filter(titulo => titulo !== mentoria && titulo !== sinNivelPropio))
                .toEqual([python, desarrollo, qa, soporte]);
        });

        it('prioriza Desarrollador Jr con mentor Senior por el nivel del puesto, no del mentor', () => {
            evaluar('Aprobadas 6');
            expect(filas().filter(titulo => titulo !== python)).toEqual([mentoria, desarrollo, qa, soporte, sinNivelPropio]);
        });

        it('prioriza Desarrollo Jr sin depender de la tecnología y conserva los otros roles', () => {
            const puestos = [
                ['Junior Business Developer', 99], ['Junior QA Automation Developer', 90], [soporte, 80],
                ['Junior JavaScript Developer', 40], ['Junior React Developer', 25],
            ] as const;
            componente.ofertas.set(puestos.map(([titulo, puntaje], indice) => ({
                ...crearOferta(indice + 50, puntaje, 0), titulo, situacion_evaluacion: 'aprobada',
            })));
            fixture.detectChanges();
            evaluar('Aprobadas 5');
            expect(filas()).toEqual([puestos[3][0], puestos[4][0], puestos[1][0], soporte, puestos[0][0]]);
        });

        it('usa el rol y nivel del puesto, no los de quien lo orienta en un título en inglés', () => {
            const puestos = [
                ['Junior Account Manager mentored by a Senior Software Developer', 99],
                ['Senior Developer mentored by a Junior Engineer', 90],
                ['Developer mentored by a Junior Engineer', 85],
                [qa, 75], [soporte, 80], ['Junior Developer mentored by a Senior Engineer', 25],
            ] as const;
            componente.ofertas.set(puestos.map(([titulo, puntaje], indice) => ({
                ...crearOferta(indice + 50, puntaje, 0), titulo, situacion_evaluacion: 'aprobada',
            })));
            fixture.detectChanges();
            evaluar('Aprobadas 6');
            expect(filas()).toEqual([puestos[5][0], qa, soporte, puestos[0][0], puestos[1][0], puestos[2][0]]);
        });

        it('conserva los puntajes y veredictos; puesto, empresa, selección y tarjetas no alteran el orden inicial', () => {
            evaluar('Aprobadas 6');
            const ordenInicial = filas();
            const puntajes = titulos('.vista-desktop tbody .celda-match');
            expect(puntajes[ordenInicial.indexOf(desarrollo)]).toBe('25%');
            expect(ordenInicial).not.toContain(rechazada);
            expect(buscar('[aria-label="Ordenar por puesto"]').getAttribute('aria-pressed')).toBe('false');
            expect(buscar('.vista-desktop th.columna-match').getAttribute('aria-sort')).toBe('none');
            const casilla = () => buscar<HTMLInputElement>(`.vista-desktop input[aria-label="Seleccionar ${mentoria}"]`);
            casilla().click();
            fixture.detectChanges();
            expect(casilla().checked).toBeTrue();
            expect(filas()).toEqual(ordenInicial);
            const porPuesto = [sinNivelPropio, mentoria, desarrollo, python, qa, soporte];
            pulsar('[aria-label="Ordenar por puesto"]');
            expect(filas()).toEqual(porPuesto);
            expect(casilla().checked).toBeTrue();
            pulsar('[aria-label="Ordenar por puesto"]');
            expect(filas()).toEqual([...porPuesto].reverse());
            pulsar('[aria-label="Ordenar por empresa"]');
            expect(filas()).toEqual([qa, python, mentoria, sinNivelPropio, soporte, desarrollo]);
            expect(buscar('[aria-label="Ordenar por empresa"]').getAttribute('aria-pressed')).toBe('true');

            angosta = true;
            window.dispatchEvent(new Event('resize'));
            fixture.detectChanges();
            expect(getComputedStyle(buscar('.vista-desktop')).display).toBe('none');
            expect(getComputedStyle(buscar('.vista-mobile')).display).not.toBe('none');
            expect(titulos('.vista-mobile .card-oferta__titulo')).toEqual(ordenInicial);

            angosta = false;
            window.dispatchEvent(new Event('resize'));
            fixture.detectChanges();
            evaluar('Aprobadas 6');
            evaluar('Aprobadas 6');
            expect(filas()).toEqual(ordenInicial);
        });

        it('Rechazadas conserva 95% histórico antes de 90% reciente; ordenar por puesto es manual', () => {
            evaluar('Rechazadas 2');
            expect(filas()).toEqual([historica, rechazada]);
            expect(titulos('.vista-desktop tbody .celda-match')).toEqual(['95%', '90%']);
            expect(buscar('.vista-desktop th.columna-match').getAttribute('aria-sort')).toBe('descending');
            const selectorCasilla = `.vista-desktop input[aria-label="Seleccionar ${historica}"]`;
            pulsar(selectorCasilla);
            expect(buscar<HTMLInputElement>(selectorCasilla).checked).toBeTrue();
            expect(filas()).toEqual([historica, rechazada]);
            pulsar('[aria-label="Ordenar por puesto"]');
            expect(filas()).toEqual([rechazada, historica]);
            expect(buscar<HTMLInputElement>(selectorCasilla).checked).toBeTrue();
        });

        it('conserva el orden anterior por match o detección en la lista general y los otros filtros y ámbitos', () => {
            expect(filas().slice(0, 5)).toEqual([soporte, historica, rechazada, sinNivelPropio, qa]);
            evaluar('Sin evaluar 2');
            expect(filas()).toEqual(['Desarrollo Jr pendiente reciente', 'Soporte IT pendiente anterior']);
            expect(buscar('.vista-desktop th.columna-extraida').getAttribute('aria-sort')).toBe('descending');
            evaluar('Con fallo técnico 2');
            expect(filas()).toEqual([soporte, qa]);
            evaluar('Aprobadas 6');
            for (const ambito of ['Mis postulaciones 2', 'Descartadas manualmente 2']) {
                pulsarPorNombre('Ámbito de seguimiento', ambito);
                expect(filas()).withContext(ambito).toEqual([soporte, desarrollo]);
            }
        });
    });

    it('onPostulacionPendiente({ id: 1, pendiente: true }) agrega al set', () => {
        componente.onPostulacionPendiente({ id: 1, pendiente: true });
        expect(componente.postulacionesPendientes().has(1)).toBeTrue();
    });

    it('onPostulacionPendiente({ id: 1, pendiente: false }) elimina del set', () => {
        // Primero agrega el ID.
        componente.onPostulacionPendiente({ id: 1, pendiente: true });
        // Luego lo elimina.
        componente.onPostulacionPendiente({ id: 1, pendiente: false });
        expect(componente.postulacionesPendientes().has(1)).toBeFalse();
    });

    it('mantiene IDs únicos de buscador y no duplica el landmark main', () => {
        fixture.detectChanges();
        const raiz: HTMLElement = fixture.nativeElement;

        const ids = Array.from(raiz.querySelectorAll('[id]')).map(el => el.id);
        const duplicados = ids.filter((id, idx) => ids.indexOf(id) !== idx);
        expect(duplicados).toEqual([]);

        // Conservo los IDs por defecto del buscador para compatibilidad.
        expect(raiz.querySelector('#filtro-busqueda-input')).not.toBeNull();
        expect(raiz.querySelector('#filtro-busqueda-cards')).not.toBeNull();

        // No debe anidar otro landmark role="main" dentro del <main> del shell.
        expect(raiz.querySelector('section.dashboard')?.getAttribute('role')).toBeNull();
    });

    it('Work P2 ronda 2: con tanda ciega pendiente no restaura caché ni sincroniza ni habilita tabla/reevaluación hasta revelar', () => {
        guardarTandaCiegaPendiente('tanda-ciega-dashboard-171', null);
        try {
            mockPersistenciaService.leerCache.and.returnValue({
                ofertas: [crearOferta(77, 92, 0)],
                estadisticas: null,
                fechaGuardado: '2026-12-18T10:00:00.000Z',
                version: 1,
            });
            mockOfertasService.obtenerBloqueSincronizacion.calls.reset();
            mockOfertasService.obtenerOfertas.calls.reset();
            mockPersistenciaService.leerCache.calls.reset();

            const fixtureCiego = TestBed.createComponent(Dashboard);
            const compCiego = fixtureCiego.componentInstance;
            fixtureCiego.detectChanges();

            expect(compCiego.bloqueoCiegoTanda()).toBeTrue();
            expect(mockPersistenciaService.leerCache).not.toHaveBeenCalled();
            expect(mockOfertasService.obtenerBloqueSincronizacion).not.toHaveBeenCalled();
            expect(mockOfertasService.obtenerOfertas).not.toHaveBeenCalled();
            expect(compCiego.ofertas()).toEqual([]);

            // Intentos de recarga, progreso de evaluación o reevaluación quedan bloqueados mientras sigue ciego.
            compCiego.cargarDatos();
            compCiego.onProgresoEvaluacion();
            compCiego.seleccionarParaReevaluar();
            expect(compCiego.modoReevaluacion()).toBeFalse();
            expect(mockOfertasService.obtenerBloqueSincronizacion).not.toHaveBeenCalled();
            expect(mockOfertasService.obtenerOfertas).not.toHaveBeenCalled();

            const texto = (fixtureCiego.nativeElement as HTMLElement).textContent || '';
            expect(texto).toContain('Modo etiquetado ciego activo');
            expect(texto).not.toContain('Total general');
            expect(texto).not.toContain('Seleccionar ofertas para reevaluar');
            expect(texto).not.toContain('Oferta 77');
            fixtureCiego.destroy();
        } finally {
            localStorage.removeItem(CLAVE_TANDA_CIEGA_PENDIENTE);
        }
    });

    it('descarta una lectura anterior a una tanda aunque el navegador todavía no haya entregado los eventos de almacenamiento', async () => {
        fixture.detectChanges();
        await fixture.whenStable();
        const tardia = new Subject<RespuestaApi<Oferta[]>>();
        mockOfertasService.obtenerOfertas.and.returnValue(tardia);
        mockPersistenciaService.guardarCache.calls.reset();
        componente.onProgresoEvaluacion();
        expect(mockOfertasService.obtenerOfertas).toHaveBeenCalledTimes(1);

        guardarTandaCiegaPendiente('tanda-entre-respuestas', null);
        limpiarTandaCiegaPendiente(leerMarcaTandaCiega()!);
        tardia.next({ exito: true, datos: [crearOferta(999, 99, 0)] });
        tardia.complete();
        fixture.detectChanges();
        expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('Oferta 999');
        expect(mockPersistenciaService.guardarCache).not.toHaveBeenCalled();
        await fixture.whenStable();
        expect(mockOfertasService.obtenerBloqueSincronizacion).toHaveBeenCalledTimes(2);
        expect(mockOfertasService.obtenerBloqueSincronizacion.calls.mostRecent().args).toEqual([500, null]);
        localStorage.removeItem(CLAVE_TANDA_CIEGA_PENDIENTE);
    });

    it('Work P2 ronda 3: al cancelar una sincronización de dos páginas por modo ciego y revelar tras un alta posterior, consulta desde el primer bloque sin cursor anterior', async () => {
        const ofertaInicial = crearOferta(10, 75, 0);
        const ofertaNuevaTanda = crearOferta(2001, 91, 0);
        const cursoresSolicitados: Array<string | null> = [];
        const segundoBloquePendiente = new Subject<any>();

        mockOfertasService.obtenerBloqueSincronizacion.and.callFake((_limite: number, cursor: string | null) => {
            cursoresSolicitados.push(cursor);
            if (cursoresSolicitados.length === 1) {
                return of({
                    exito: true,
                    datos: [ofertaInicial],
                    total: 1,
                    fecha_corte: '2026-12-18T10:00:00.000Z',
                    max_id: 10,
                    total_inicial: 2,
                    cursor_siguiente: 'cursor-pagina-2-viejo',
                    completada: false,
                });
            }
            if (cursoresSolicitados.length === 2) {
                return segundoBloquePendiente.asObservable();
            }
            return of({
                exito: true,
                datos: [ofertaInicial, ofertaNuevaTanda],
                total: 2,
                fecha_corte: '2026-12-18T10:05:00.000Z',
                max_id: 2001,
                total_inicial: 2,
                cursor_siguiente: null,
                completada: true,
            });
        });
        let acumulado: Oferta[] = [];
        mockPersistenciaService.limpiarSincronizacion.and.callFake(async () => { acumulado = []; });
        mockPersistenciaService.guardarBloqueSincronizacion.and.callFake(async (bloque: Oferta[]) => {
            acumulado = [...acumulado, ...bloque];
            return { fallback: false, total: acumulado.length };
        });
        mockPersistenciaService.obtenerOfertasSincronizadas.and.callFake(async () => [...acumulado]);

        // 1. Arranca sincronización de 2 páginas: recibe bloque 1 (max_id 10, cursor-pagina-2-viejo) y queda esperando bloque 2.
        const syncInicial = (componente as any).sincronizarOfertas(false);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(cursoresSolicitados).toEqual([null, 'cursor-pagina-2-viejo']);

        // 2. Entrar en modo ciego cancela la lectura en curso.
        componente.onCambioEstadoCiegoTanda(true);
        await syncInicial;
        expect(componente.bloqueoCiegoTanda()).toBeTrue();

        // 3. Al revelar resultados de la tanda (con alta ID 2001 posterior al corte), debe reiniciar sin cursor anterior.
        componente.onCambioEstadoCiegoTanda(false);
        componente.cargarDatos('revelar-tanda');
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(cursoresSolicitados).toEqual([null, 'cursor-pagina-2-viejo', null]);
        expect(componente.ofertas().map(o => o.id).sort((a, b) => a - b)).toEqual([10, 2001]);
    });

    for (const accion of ['revelar otra tanda', 'actualizar selección', 'reanudar']) {
        it(`tras cancelar la lectura posterior a revelar: ${accion}`, async () => {
            fixture.detectChanges();
            await fixture.whenStable();
            mockOfertasService.obtenerBloqueSincronizacion.calls.reset();
            mockPersistenciaService.limpiarSincronizacion.calls.reset();
            mockPersistenciaService.guardarBloqueSincronizacion.calls.reset();
            mockPersistenciaService.obtenerOfertasSincronizadas.calls.reset();
            const raiz: HTMLElement = fixture.nativeElement;
            const boton = (nombre: string) => Array.from(raiz.querySelectorAll('button'))
                .find(elemento => elemento.textContent?.trim() === nombre);
            const total = () => raiz.querySelector('[aria-labelledby="stat-label-total"]')?.textContent?.trim();
            const sincronizacion = () => raiz.querySelector('.dashboard__sincronizacion')?.textContent;
            const corte = '2026-12-18T10:05:00.000Z';
            const primera = crearOferta(10, 81, 0);
            const repetida = crearOferta(11, 82, 0);
            const alta = crearOferta(2001, 91, 0);
            const bloque = {
                exito: true, datos: [primera, repetida], total: 2,
                fecha_corte: corte, max_id: alta.id, total_inicial: 3,
                cursor_siguiente: 'C1', completada: false,
            };
            const pendiente = new Subject<RespuestaSincronizacionOfertas<Oferta>>();
            const siguiente = new Subject<RespuestaSincronizacionOfertas<Oferta>>();
            const abortar = jasmine.createSpy('abortar bloque pendiente');
            mockOfertasService.obtenerBloqueSincronizacion.and.returnValues(
                of(bloque),
                new Observable(suscriptor => {
                    const suscripcion = pendiente.subscribe(suscriptor);
                    return () => { abortar(); suscripcion.unsubscribe(); };
                }),
                siguiente,
            );
            const entrarEnCiego = (id: string) => {
                expect(guardarTandaCiegaPendiente(id, null)).toBeTrue();
                componente.onCambioEstadoCiegoTanda(true);
                fixture.detectChanges();
                expect(total()).toBeUndefined();
            };
            const revelar = () => {
                expect(limpiarTandaCiegaPendiente(leerMarcaTandaCiega()!)).toBeTrue();
                componente.onCambioEstadoCiegoTanda(false);
                componente.cargarDatos('revelar-tanda');
            };

            try {
                entrarEnCiego('tanda-reanudar');
                revelar();
                await fixture.whenStable();
                fixture.detectChanges();
                expect(mockOfertasService.obtenerBloqueSincronizacion.calls.allArgs()).toEqual([[500, null], [500, 'C1']]);
                expect(total()).toBe('2');
                expect(abortar).not.toHaveBeenCalled();

                boton('CANCELAR')!.click();
                expect(abortar).toHaveBeenCalledTimes(1);
                pendiente.next({ ...bloque, datos: [alta], total: 1 });
                await fixture.whenStable();
                fixture.detectChanges();
                expect(sincronizacion()).toContain('Estado de sincronización: cancelada.');
                expect(sincronizacion()).toContain(`Fecha de corte: ${corte}. Máximo ID: 2001. Total inicial: 3.`);
                expect(sincronizacion()).toContain('Recibidos únicos: 2. Duplicados: 0.');
                expect(total()).toBe('2');
                expect(raiz.textContent).not.toContain(alta.titulo);
                expect(mockOfertasService.obtenerOfertas).not.toHaveBeenCalled();

                const reanuda = accion === 'reanudar';
                const actualiza = accion === 'actualizar selección';
                const fechaAltaPosterior = new Date().toISOString();
                const altaVisible = reanuda ? alta : { ...crearOferta(3000, 92, 0), fecha_extraccion: fechaAltaPosterior };
                if (reanuda) {
                    const reanudar = boton('REANUDAR')!;
                    reanudar.click();
                    reanudar.click();
                } else if (actualiza) {
                    mockPersistenciaService.obtenerOfertasSincronizadas.and.resolveTo([altaVisible]);
                    boton('Seleccionar ofertas para reevaluar')!.click();
                } else {
                    entrarEnCiego('tanda-nueva-revision');
                    expect(boton('REANUDAR')).toBeUndefined();
                    revelar();
                }
                await fixture.whenStable();
                fixture.detectChanges();
                const cursores = [[500, null], [500, 'C1'], [500, reanuda ? 'C1' : null]];
                expect(mockOfertasService.obtenerBloqueSincronizacion.calls.allArgs()).toEqual(cursores);
                expect(sincronizacion()).toContain('Estado de sincronización: en_progreso.');
                expect(boton('REANUDAR')).toBeUndefined();
                if (reanuda) {
                    expect(sincronizacion()).toContain(`Fecha de corte: ${corte}. Máximo ID: 2001. Total inicial: 3.`);
                    expect(raiz.textContent).toContain('Sincronizando ofertas: 67%');
                    siguiente.next({ ...bloque, datos: [repetida, alta], cursor_siguiente: null, completada: true });
                } else {
                    siguiente.next({
                        ...bloque, datos: [altaVisible], total: 1, total_inicial: 1, max_id: altaVisible.id,
                        fecha_corte: fechaAltaPosterior, cursor_siguiente: null, completada: true,
                    });
                }
                await fixture.whenStable();
                fixture.detectChanges();
                expect(mockOfertasService.obtenerBloqueSincronizacion.calls.allArgs()).toEqual(cursores);
                expect(sincronizacion()).toContain('Estado de sincronización: completada.');
                expect(sincronizacion()).toContain(reanuda ? 'Recibidos únicos: 3. Duplicados: 1.' : 'Recibidos únicos: 1. Duplicados: 0.');
                expect(total()).toBe(reanuda ? '3' : '1');
                expect(raiz.textContent).toContain(altaVisible.titulo);
                for (const oferta of [primera, repetida]) {
                    if (reanuda) expect(raiz.textContent).toContain(oferta.titulo);
                    else expect(raiz.textContent).not.toContain(oferta.titulo);
                }
                expect(boton('REANUDAR')).toBeUndefined();
                expect(mockOfertasService.obtenerOfertas).not.toHaveBeenCalled();
                expect(mockPersistenciaService.limpiarSincronizacion).toHaveBeenCalledTimes(actualiza ? 1 : 0);
                expect(mockPersistenciaService.guardarBloqueSincronizacion).toHaveBeenCalledTimes(actualiza ? 1 : 0);
                expect(mockPersistenciaService.obtenerOfertasSincronizadas).toHaveBeenCalledTimes(actualiza ? 1 : 0);
            } finally {
                localStorage.removeItem(CLAVE_TANDA_CIEGA_PENDIENTE);
            }
        });
    }

    it('Work P2 ronda 4 (#171): si un rechazo definitivo cancela el modo ciego tras interrumpir la sincronización, retoma la lectura sin recargar', async () => {
        const ofertaInicial = crearOferta(10, 80, 0);
        const ofertaSegunda = crearOferta(11, 85, 0);
        const cursoresSolicitados: Array<string | null> = [];
        const segundoBloquePendiente = new Subject<any>();

        mockOfertasService.obtenerBloqueSincronizacion.and.callFake((_limite: number, cursor: string | null) => {
            cursoresSolicitados.push(cursor);
            if (cursoresSolicitados.length === 1) {
                return of({
                    exito: true,
                    datos: [ofertaInicial],
                    total: 1,
                    fecha_corte: '2026-12-18T10:00:00.000Z',
                    max_id: 11,
                    total_inicial: 2,
                    cursor_siguiente: 'cursor-pagina-2-rechazo',
                    completada: false,
                });
            }
            if (cursoresSolicitados.length === 2) {
                return segundoBloquePendiente.asObservable();
            }
            return of({
                exito: true,
                datos: [ofertaInicial, ofertaSegunda],
                total: 2,
                fecha_corte: '2026-12-18T10:01:00.000Z',
                max_id: 11,
                total_inicial: 2,
                cursor_siguiente: null,
                completada: true,
            });
        });
        let acumulado: Oferta[] = [];
        mockPersistenciaService.limpiarSincronizacion.and.callFake(async () => { acumulado = []; });
        mockPersistenciaService.guardarBloqueSincronizacion.and.callFake(async (bloque: Oferta[]) => {
            acumulado = [...acumulado, ...bloque];
            return { fallback: false, total: acumulado.length };
        });
        mockPersistenciaService.obtenerOfertasSincronizadas.and.callFake(async () => [...acumulado]);

        const syncInicial = (componente as any).sincronizarOfertas(false);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(cursoresSolicitados).toEqual([null, 'cursor-pagina-2-rechazo']);

        // Entra en modo ciego (cancela bloque 2) y luego un rechazo definitivo devuelve false sin emitir 'revelar-tanda'.
        componente.onCambioEstadoCiegoTanda(true);
        await syncInicial;
        componente.onCambioEstadoCiegoTanda(false);
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(componente.bloqueoCiegoTanda()).toBeFalse();
        expect(cursoresSolicitados).toEqual([null, 'cursor-pagina-2-rechazo', null]);
        expect(componente.ofertas().map(o => o.id).sort((a, b) => a - b)).toEqual([10, 11]);
    });

    it('#207 Codex P2: onAccionCompletada no contamina caché reciente cuando alcanceHistorial es completo', () => {
        const ofertaHistorica = crearOferta(501, 80, 0);
        componente.ofertas.set([ofertaHistorica]);
        componente.alcanceHistorial.set('completo');
        mockPersistenciaService.guardarCache.calls.reset();

        ofertaHistorica.estado_postulacion = 'cv_enviado';
        componente.onAccionCompletada();

        expect(componente.ofertas()[0].estado_postulacion).toBe('cv_enviado');
        expect(mockPersistenciaService.guardarCache).not.toHaveBeenCalled();
    });

    it('#207 Codex P2: conciliación masiva parcial en historial completo consulta alcance completo y no escribe caché', () => {
        const ofertaA = crearOferta(601, 85, 0);
        const ofertaB = crearOferta(602, 82, 0);
        componente.ofertas.set([ofertaA, ofertaB]);
        componente.alcanceHistorial.set('completo');
        mockOfertasService.obtenerOfertas.calls.reset();
        mockOfertasService.obtenerOfertas.and.returnValue(of({
            exito: true,
            datos: [
                { ...ofertaA, estado_postulacion: 'cv_enviado' },
                { ...ofertaB, estado_postulacion: 'no_postulado' },
            ],
        }));
        mockOfertasService.actualizarPostulacionMasiva.and.returnValue(of({
            exito: true,
            datos: { actualizadas: 1 },
        }));
        mockPersistenciaService.guardarCache.calls.reset();

        componente.onAccionMasiva({ ids: [601, 602], estadoPostulacion: 'cv_enviado' });

        expect(mockOfertasService.obtenerOfertas).toHaveBeenCalledWith({ alcance: 'completo' });
        expect(mockPersistenciaService.guardarCache).not.toHaveBeenCalled();
        expect(componente.conciliacionMasiva()).toEqual({ idsEnviados: [601, 602], idsReintentables: [602] });
    });

    it('#207 Codex P2: al volver de completo a reciente con fallo total de sincronización y alternativa, descarta históricos y no contamina caché reciente', async () => {
        const ofertaHistorica = crearOferta(701, 70, 0);
        const ofertaRecienteCache = crearOferta(702, 88, 0);
        mockOfertasService.obtenerBloqueSincronizacion.and.callFake((_l: number, _c: string | null, alcance?: string) => {
            if (alcance === 'completo') {
                return of({
                    exito: true,
                    datos: [ofertaHistorica],
                    total: 1,
                    fecha_corte: '2026-12-18T10:00:00.000Z',
                    max_id: 701,
                    total_inicial: 1,
                    cursor_siguiente: null,
                    completada: true,
                });
            }
            return throwError(() => new Error('Sin red en sincronización'));
        });
        mockOfertasService.obtenerOfertas.and.returnValue(throwError(() => new Error('Sin red en alternativa')));
        mockPersistenciaService.leerCache.and.returnValue({
            ofertas: [ofertaRecienteCache],
            estadisticas: null,
            fechaGuardado: '2026-12-18T09:00:00.000Z',
            version: 1,
        });

        componente.cambiarAlcanceHistorial(true);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(componente.ofertas().map(o => o.id)).toEqual([701]);

        mockPersistenciaService.guardarCache.calls.reset();
        componente.cambiarAlcanceHistorial(false);
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(componente.alcanceHistorial()).toBe('reciente');
        expect(componente.ofertas().map(o => o.id)).toEqual([702]);
        expect(mockPersistenciaService.guardarCache).not.toHaveBeenCalled();

        // Tampoco queda reclasificada la oferta histórica si luego falla sin caché previo.
        mockPersistenciaService.leerCache.and.returnValue(null);
        componente.cambiarAlcanceHistorial(true);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(componente.ofertas().map(o => o.id)).toEqual([701]);
        mockPersistenciaService.guardarCache.calls.reset();
        componente.cambiarAlcanceHistorial(false);
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(componente.ofertas()).toEqual([]);
        componente.onAccionCompletada();
        if (mockPersistenciaService.guardarCache.calls.count() > 0) {
            expect(mockPersistenciaService.guardarCache.calls.mostRecent().args[0].ofertas).toEqual([]);
        }
    });

    it('#207 Codex P2: al volver de completo a reciente con múltiples bloques y cancelar antes de completar, no mezcla históricos ni escribe en caché reciente', async () => {
        const ofertaHistorica = crearOferta(801, 70, 0);
        const ofertaBloque1 = crearOferta(802, 85, 0);
        const segundoBloquePendiente = new Subject<RespuestaSincronizacionOfertas<Oferta>>();
        let acumulado: Oferta[] = [];

        mockPersistenciaService.limpiarSincronizacion.and.callFake(async () => { acumulado = []; });
        mockPersistenciaService.guardarBloqueSincronizacion.and.callFake(async (bloque: Oferta[]) => {
            acumulado = [...acumulado, ...bloque];
            return { fallback: false, total: acumulado.length };
        });
        mockPersistenciaService.obtenerOfertasSincronizadas.and.callFake(async () => [...acumulado]);

        mockOfertasService.obtenerBloqueSincronizacion.and.callFake((_l: number, cursor: string | null, alcance?: string) => {
            if (alcance === 'completo') {
                return of({
                    exito: true,
                    datos: [ofertaHistorica],
                    total: 1,
                    fecha_corte: '2026-12-18T10:00:00.000Z',
                    max_id: 801,
                    total_inicial: 1,
                    cursor_siguiente: null,
                    completada: true,
                });
            }
            if (!cursor) {
                return of({
                    exito: true,
                    datos: [ofertaBloque1],
                    total: 1,
                    fecha_corte: '2026-12-18T10:01:00.000Z',
                    max_id: 803,
                    total_inicial: 2,
                    cursor_siguiente: 'cursor-2',
                    completada: false,
                });
            }
            return segundoBloquePendiente.asObservable();
        });

        componente.cambiarAlcanceHistorial(true);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(componente.ofertas().map(o => o.id)).toEqual([801]);

        mockPersistenciaService.guardarCache.calls.reset();
        componente.cambiarAlcanceHistorial(false);
        await new Promise(resolve => setTimeout(resolve, 0));

        // Bloque 1 parcial no mezcla históricos ni reclasifica el conjunto como reciente.
        expect(componente.ofertas().map(o => o.id)).toEqual([802]);
        componente.cancelarSincronizacion();
        await new Promise(resolve => setTimeout(resolve, 0));
        componente.onAccionCompletada();
        expect(mockPersistenciaService.guardarCache).not.toHaveBeenCalled();
    });

    it('#207 Work P2: cancelar cambio de completo a reciente antes del primer bloque retira históricos incompatibles', async () => {
        const ofertaHistorica = crearOferta(901, 70, 0);
        const ofertaCacheReciente = crearOferta(902, 90, 0);
        const primerBloqueReciente = new Subject<RespuestaSincronizacionOfertas<Oferta>>();

        mockOfertasService.obtenerBloqueSincronizacion.and.callFake((_l: number, _c: string | null, alcance?: string) => {
            if (alcance === 'completo') {
                return of({
                    exito: true,
                    datos: [ofertaHistorica],
                    total: 1,
                    fecha_corte: '2026-12-18T10:00:00.000Z',
                    max_id: 901,
                    total_inicial: 1,
                    cursor_siguiente: null,
                    completada: true,
                });
            }
            return primerBloqueReciente.asObservable();
        });
        mockPersistenciaService.leerCache.and.returnValue({
            ofertas: [ofertaCacheReciente],
            estadisticas: null,
            fechaGuardado: '2026-12-18T09:00:00.000Z',
            version: 1,
        });

        componente.cambiarAlcanceHistorial(true);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(componente.ofertas().map(o => o.id)).toEqual([901]);

        componente.cambiarAlcanceHistorial(false);
        await new Promise(resolve => setTimeout(resolve, 0));
        componente.cancelarSincronizacion();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(componente.alcanceHistorial()).toBe('reciente');
        expect(componente.ofertas().map(o => o.id)).toEqual([902]);
    });

    it('#207 Work R2 P2: fallo en bloque 2 seguido de cancelación de consulta alternativa no reinyecta históricos', async () => {
        const ofertaHistorica = crearOferta(951, 70, 0);
        const ofertaRecienteBloque1 = crearOferta(952, 85, 0);
        const legacyPendiente = new Subject<RespuestaApi<Oferta[]>>();
        let acumulado: Oferta[] = [];

        mockPersistenciaService.limpiarSincronizacion.and.callFake(async () => { acumulado = []; });
        mockPersistenciaService.guardarBloqueSincronizacion.and.callFake(async (bloque: Oferta[]) => {
            acumulado = [...acumulado, ...bloque];
            return { fallback: false, total: acumulado.length };
        });
        mockPersistenciaService.obtenerOfertasSincronizadas.and.callFake(async () => [...acumulado]);
        mockOfertasService.obtenerOfertas.and.returnValue(legacyPendiente.asObservable());
        mockOfertasService.obtenerBloqueSincronizacion.and.callFake((_l: number, cursor: string | null, alcance?: string) => {
            if (alcance === 'completo') {
                return of({
                    exito: true,
                    datos: [ofertaHistorica],
                    total: 1,
                    fecha_corte: '2026-12-18T10:00:00.000Z',
                    max_id: 951,
                    total_inicial: 1,
                    cursor_siguiente: null,
                    completada: true,
                });
            }
            if (!cursor) {
                return of({
                    exito: true,
                    datos: [ofertaRecienteBloque1],
                    total: 1,
                    fecha_corte: '2026-12-18T10:01:00.000Z',
                    max_id: 953,
                    total_inicial: 2,
                    cursor_siguiente: 'cursor-falla-2',
                    completada: false,
                });
            }
            return throwError(() => new Error('Fallo bloque 2'));
        });

        componente.cambiarAlcanceHistorial(true);
        await new Promise(resolve => setTimeout(resolve, 0));
        expect(componente.ofertas().map(o => o.id)).toEqual([951]);

        componente.cambiarAlcanceHistorial(false);
        await new Promise(resolve => setTimeout(resolve, 0));
        componente.cancelarSincronizacion();
        await new Promise(resolve => setTimeout(resolve, 0));

        expect(componente.alcanceHistorial()).toBe('reciente');
        expect(componente.ofertas().map(o => o.id)).toEqual([952]);
        expect(componente.ofertas().some(o => o.id === 951)).toBeFalse();
    });

    it('#213: muestra los cinco filtros permanentes (5/2/1/1/2) aun con Filtros colapsado y distingue ámbito 6/5/2', async () => {
        const reciente = new Date().toISOString();
        componente.integradaEnMesa.set(true);
        fixture.detectChanges();
        await new Promise(resolve => setTimeout(resolve, 0));
        const base: Oferta[] = [
            { ...crearOferta(901, 88, 0), plataforma: 'linkedin', titulo: 'QA Automation Junior', fecha_extraccion: reciente, estado_evaluacion: 'aprobada', situacion_evaluacion: 'aprobada', ultimo_intento_evaluacion: null },
            { ...crearOferta(902, 74, 0), plataforma: 'computrabajo', titulo: 'QA Funcional Trainee', fecha_extraccion: reciente, estado_evaluacion: 'aprobada', situacion_evaluacion: 'aprobada', ultimo_intento_evaluacion: 'fallo_tecnico' },
            { ...crearOferta(903, 18, 0), plataforma: 'linkedin', titulo: 'Senior Java Lead', fecha_extraccion: reciente, estado_evaluacion: 'rechazada', situacion_evaluacion: 'rechazada', ultimo_intento_evaluacion: null },
            { ...crearOferta(904, 0, 0), plataforma: 'linkedin', titulo: 'Analista QA Sin Evaluar', fecha_extraccion: reciente, estado_evaluacion: 'pendiente', situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'fallo_tecnico' },
            { ...crearOferta(905, 50, 0), plataforma: 'linkedin', titulo: 'Soporte Técnico Jr', fecha_extraccion: reciente, estado_evaluacion: 'aprobada', situacion_evaluacion: 'legado', ultimo_intento_evaluacion: null },
        ];
        componente.ofertas.set(base);
        componente.filtrosVisibles.set(false);
        fixture.detectChanges();

        const raiz: HTMLElement = fixture.nativeElement;
        const botones = Array.from(raiz.querySelectorAll<HTMLButtonElement>('.indice-states button[data-indice-filter]'));
        expect(botones.length).toBe(5);
        expect(botones.map(b => b.querySelector('.indice-counter')?.textContent?.trim())).toEqual(['5', '2', '1', '1', '2']);
        expect(raiz.querySelector('#filtros-mesa')?.hasAttribute('hidden')).toBeTrue();

        // Fixture ampliado: LinkedIn + Ofertas + texto QA => Total general 6, Todas 5, Resultados 2
        const ampliado: Oferta[] = [
            ...base.map(o => o.id === 902 ? { ...o, plataforma: 'linkedin' as const, titulo: 'Desarrollador Backend' } : o),
            { ...crearOferta(906, 90, 0), plataforma: 'linkedin' as const, titulo: 'QA Postulada', estado_postulacion: 'cv_enviado', fecha_extraccion: reciente, situacion_evaluacion: 'aprobada', ultimo_intento_evaluacion: null },
            { ...crearOferta(907, 80, 0), plataforma: 'adzuna' as const, titulo: 'QA Adzuna', fecha_extraccion: reciente, situacion_evaluacion: 'aprobada', ultimo_intento_evaluacion: null },
        ];
        componente.ofertas.set(ampliado);
        componente.filtroPlataforma.set('linkedin');
        fixture.detectChanges();

        expect(componente.statTotal()).toBe(6);
        expect(componente.conteoAmbitos().ofertas).toBe(5);
        expect(raiz.querySelector('[data-indice-filter="all"] .indice-counter')?.textContent?.trim()).toBe('5');
        expect(raiz.querySelector('.mesa-ambitos .dashboard-stat__valor')?.textContent?.trim()).toBe('6');
    });

    it('#213: cambia el botón de consulta entre Reevaluar y Nueva revisión según selección activa', async () => {
        componente.integradaEnMesa.set(true);
        fixture.detectChanges();
        await new Promise(resolve => setTimeout(resolve, 0));
        componente.ofertas.set([{
            ...crearOferta(901, 88, 0),
            fecha_extraccion: new Date().toISOString(),
            plataforma: 'linkedin',
            situacion_evaluacion: 'aprobada',
            ultimo_intento_evaluacion: null,
        }]);
        fixture.detectChanges();
        const raiz: HTMLElement = fixture.nativeElement;
        expect(raiz.querySelector('.mesa-seleccion .mesa-reevaluar')?.textContent?.trim()).toBe('Reevaluar');

        componente.tablaConsulta()!.seleccionadas.set(new Set([901]));
        fixture.detectChanges();
        expect(raiz.querySelector('.mesa-seleccion .mesa-reevaluar')?.textContent?.trim()).toBe('Nueva revisión');
    });

    it('#213: pendientesGlobalesConfirmadas excluye fallos/avisos, informa null ante por_confirmar/legado indeterminados y 0 si solo hay excluidas', async () => {
        const reciente = new Date().toISOString();
        componente.integradaEnMesa.set(true);
        fixture.detectChanges();
        await new Promise(resolve => setTimeout(resolve, 0));

        // 1. Sin por_confirmar/legado ambiguos: cuenta solo elegibles confirmadas (1 sin_evaluar + 1 reevaluacion_solicitada)
        componente.ofertas.set([
            { ...crearOferta(1, 0, 0), estado_evaluacion: 'pendiente', fecha_extraccion: reciente, situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: null },
            { ...crearOferta(2, 0, 0), estado_evaluacion: 'pendiente', fecha_extraccion: reciente, situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'fallo_tecnico' },
            { ...crearOferta(3, 0, 0), estado_evaluacion: 'pendiente', fecha_extraccion: reciente, situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'aviso_insuficiente' },
            { ...crearOferta(4, 0, 0), estado_evaluacion: 'pendiente', fecha_extraccion: reciente, situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'perfil_por_confirmar' },
            { ...crearOferta(7, 0, 0), estado_evaluacion: 'pendiente', fecha_extraccion: reciente, situacion_evaluacion: 'legado', ultimo_intento_evaluacion: 'reevaluacion_solicitada' },
        ]);
        fixture.detectChanges();
        expect(componente.pendientesGlobalesConfirmadas()).toBe(2);

        // 2. Solo fallo técnico / aviso insuficiente / perfil por confirmar -> 0 (permite informar vacío)
        componente.ofertas.set([
            { ...crearOferta(2, 0, 0), estado_evaluacion: 'pendiente', fecha_extraccion: reciente, situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'fallo_tecnico' },
            { ...crearOferta(3, 0, 0), estado_evaluacion: 'pendiente', fecha_extraccion: reciente, situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'aviso_insuficiente' },
            { ...crearOferta(4, 0, 0), estado_evaluacion: 'pendiente', fecha_extraccion: reciente, situacion_evaluacion: 'sin_evaluar', ultimo_intento_evaluacion: 'perfil_por_confirmar' },
        ]);
        fixture.detectChanges();
        expect(componente.pendientesGlobalesConfirmadas()).toBe(0);

        // 3. Con por_confirmar o legado recientes sin intento excluido -> null (indeterminado, no bloquea el diálogo)
        for (const situacion of ['por_confirmar', 'legado'] as const) {
            componente.ofertas.set([
                { ...crearOferta(5, 0, 0), estado_evaluacion: 'pendiente', fecha_extraccion: reciente, situacion_evaluacion: situacion, ultimo_intento_evaluacion: null },
            ]);
            fixture.detectChanges();
            expect(componente.pendientesGlobalesConfirmadas()).toBeNull();
        }
    });
});
