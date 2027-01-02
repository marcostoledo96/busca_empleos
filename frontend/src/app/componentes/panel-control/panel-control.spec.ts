import { fuenteBumeran71, urlsBumeran71, errorBumeran71 } from '../../../../e2e/fixtures/issue-58';
import { ComponentFixture, TestBed, fakeAsync, tick, discardPeriodicTasks } from '@angular/core/testing';
import { provideNoopAnimations } from '@angular/platform-browser/animations';
import { PanelControl } from './panel-control';
import { ScrapingService } from '../../servicios/scraping.service';
import { EvaluacionService } from '../../servicios/evaluacion.service';
import { AutomatizacionService, CLAVE_TANDA_CIEGA_PENDIENTE, guardarInicioInciertoTandaCiega, guardarTandaCiegaPendiente, leerMarcaTandaCiega, limpiarTandaCiegaPendiente } from '../../servicios/automatizacion.service';
import { MessageService } from 'primeng/api';
import { of, throwError, Observable, Subject } from 'rxjs';
import { ProgresoAutomatizacion, ProgresoEvaluacion, ProgresoTandaAcotada, ResumenBusqueda, ResultadoFuente, RespuestaApi, RespuestaScraping } from '../../modelos/respuesta-api.model';

describe('PanelControl — Selector mobile de scraping', () => {

    let component: PanelControl;
    let fixture: ComponentFixture<PanelControl>;

    const mockScrapingService = {
        obtenerPrevisualizacion: () => of({ exito: true, datos: { plataformas: [] } }),
        scrapearGetonbrd: (): Observable<RespuestaApi<RespuestaScraping>> => of({ exito: true, datos: {
            mensaje: '', plataforma: 'getonbrd', total_extraidas: 2, ofertas_nuevas: 2, ofertas_duplicadas: 0,
            fuente: { plataforma: 'getonbrd', estado: 'completada', nuevas: 2 },
        } }),
        scrapearLinkedin:     () => of({ exito: true, datos: { total_extraidas: 5, ofertas_nuevas: 3 } }),
        scrapearComputrabajo: () => of({ exito: true, datos: { total_extraidas: 2, ofertas_nuevas: 1 } }),
        scrapearIndeed:       () => of({ exito: true, datos: { total_extraidas: 0, ofertas_nuevas: 0 } }),
        scrapearBumeran:      () => of({ exito: true, datos: { total_extraidas: 0, ofertas_nuevas: 0, ofertas_duplicadas: 0 } }),
        scrapearGlassdoor:    () => of({ exito: true, datos: { total_extraidas: 0, ofertas_nuevas: 0, ofertas_duplicadas: 0 } }),
        scrapearJooble:       () => of({ exito: true, datos: { total_extraidas: 0, ofertas_nuevas: 0, ofertas_duplicadas: 0 } }),
        scrapearGoogleJobs:   () => of({ exito: true, datos: { total_extraidas: 0, ofertas_nuevas: 0, ofertas_duplicadas: 0 } }),
        scrapearRemotive:     () => of({ exito: true, datos: { total_extraidas: 0, ofertas_nuevas: 0, ofertas_duplicadas: 0 } }),
        scrapearRemoteOK:     () => of({ exito: true, datos: { total_extraidas: 0, ofertas_nuevas: 0, ofertas_duplicadas: 0 } }),
        scrapearInfojobs:     () => of({ exito: true, datos: { total_extraidas: 0, ofertas_nuevas: 0, ofertas_duplicadas: 0 } }),
        scrapearAdzuna:       () => of({ exito: true, datos: { total_extraidas: 0, ofertas_nuevas: 0, ofertas_duplicadas: 0 } }),
    };

    const mockEvaluacionService = {
        ejecutarEvaluacion: () => of({ exito: true }),
        cancelarEvaluacion: () => of({ exito: true }),
        obtenerProgreso:    () => of({ exito: true, datos: { activo: false, evaluadas: 0, total: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } }),
        reintentarErrores:  () => of({ exito: true, en_curso: true, total: 1, mensaje: 'Reintentando...' }),
    };

    // Versión mutable del mock para poder cambiar respuestas dentro de los tests.
    let mockEvaluacionServiceMutable: jasmine.SpyObj<EvaluacionService>;

    const mockAutomatizacionService = {
        obtenerHistorial: () => of({ exito: true, datos: [] }),
        obtenerEstado:  () => of({ exito: true, datos: { activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null } }),
        iniciarCron:    () => of({ exito: true, datos: { activo: true,  expresionCron: null, ultimaEjecucion: null, ultimoResultado: null } }),
        detenerCron:    () => of({ exito: true }),
        obtenerProgreso:() => of({ exito: true, datos: { activo: false, porcentaje: 0, pasos: [] } as ProgresoAutomatizacion }),
        ejecutarCiclo:  () => of({ exito: true }),
        ejecutarTandaAcotada: () => of({ exito: true, datos: { tandaId: 'tanda-mock', activo: false, estado: 'completada', porcentaje: 100, pasos: [], extraccion: null, guardado: null, evaluacion: null, limites: null, error: null } as ProgresoTandaAcotada }),
        obtenerProgresoTandaAcotada: () => of({ exito: true, datos: { tandaId: null, activo: false, estado: 'inactivo', porcentaje: 0, pasos: [], extraccion: null, guardado: null, evaluacion: null, limites: null, error: null } as ProgresoTandaAcotada }),
        obtenerCapturaCiegaTandaAcotada: () => of({ exito: true, datos: { capturaDisponible: true, tandaId: 'tanda-mock', instanciaId: 'inst-mock', cantidadCapturadas: 0, entradas: [] } }),
    };

    beforeEach(async () => {
        await TestBed.configureTestingModule({
            imports: [PanelControl],
            providers: [
                { provide: ScrapingService,       useValue: mockScrapingService },
                { provide: EvaluacionService,     useValue: mockEvaluacionService },
                { provide: AutomatizacionService, useValue: mockAutomatizacionService },
                provideNoopAnimations(),
                MessageService,
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    it('priorizo acciones y conservo configuración e historial cerrados sin disparar operaciones', () => {
        const extraer = spyOn(mockScrapingService, 'scrapearLinkedin').and.callThrough();
        const cron = spyOn(mockAutomatizacionService, 'iniciarCron').and.callThrough();
        const evaluar = spyOn(mockEvaluacionService, 'ejecutarEvaluacion').and.callThrough();
        const raiz: HTMLElement = fixture.nativeElement;
        const detalles = raiz.querySelector<HTMLDetailsElement>('details[aria-label="Configuración efectiva de búsquedas"]');
        expect(detalles).not.toBeNull();
        expect(detalles?.open).toBeFalse();
        const accion = raiz.querySelector('[aria-label="Acciones de scraping"]')!;
        expect(accion.compareDocumentPosition(detalles!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        detalles!.open = true;
        raiz.querySelector<HTMLButtonElement>('details button')!.click();
        fixture.detectChanges();
        expect(extraer).not.toHaveBeenCalled();
        expect(cron).not.toHaveBeenCalled();
        expect(evaluar).not.toHaveBeenCalled();
        expect(raiz.querySelector<HTMLDetailsElement>('details[aria-label="Resultados e historial"]')?.open).toBeFalse();
    });

    it('agrupo avisos técnicos en un desplegable cerrado sin ejecutar operaciones', () => {
        const extraer = spyOn(mockScrapingService, 'scrapearGetonbrd').and.callThrough();
        const cron = spyOn(mockAutomatizacionService, 'iniciarCron').and.callThrough();
        const evaluar = spyOn(mockEvaluacionService, 'ejecutarEvaluacion').and.callThrough();
        const previsualizar = spyOn(mockScrapingService, 'obtenerPrevisualizacion').and.callThrough();
        component.previsualizacion.set([{ plataforma: 'getonbrd', nombre: 'GetOnBrd', habilitada: false,
            ejecutable: false, terminos: [], ubicacion: [], ventanaDias: 30, maxResultados: 40,
            advertencias: ['GetOnBrd requiere habilitación explícita mediante GETONBRD_ENABLED=true.',
                'No aplico ubicación ni zonas preferidas: esta integración conserva su ubicación fija.'],
            filtros: {}, origen: { terminos: 'preferencias', ubicacion: 'defecto' } }]);
        fixture.detectChanges();
        const raiz: HTMLElement = fixture.nativeElement;
        const detalles = raiz.querySelector<HTMLDetailsElement>('details[aria-label="Avisos operativos de búsquedas"]');
        expect(detalles).not.toBeNull();
        if (!detalles) return;
        const resumen = detalles.querySelector('summary')!;
        const estado = raiz.querySelector('[aria-label="Estado operativo de búsquedas"]')!;
        expect(detalles.open).toBeFalse();
        expect(resumen.textContent).toContain('Avisos de búsquedas');
        expect(resumen.textContent).not.toContain('GETONBRD_ENABLED');
        expect(detalles.textContent).toContain('GETONBRD_ENABLED=true');
        expect(detalles.textContent).toContain('No aplico ubicación ni zonas preferidas');
        expect(estado.textContent).not.toContain('GETONBRD_ENABLED');
        expect(estado.textContent).not.toContain('No aplico ubicación ni zonas preferidas');
        resumen.click();
        expect(detalles.open).toBeTrue();
        resumen.click();
        expect(detalles.open).toBeFalse();
        expect(raiz.querySelector<HTMLButtonElement>('[aria-label="Scrapear GetOnBrd"]')!.disabled).toBeTrue();
        expect(extraer).not.toHaveBeenCalled();
        expect(cron).not.toHaveBeenCalled();
        expect(evaluar).not.toHaveBeenCalled();
        expect(previsualizar).not.toHaveBeenCalled();
    });

    it('mantengo los errores reales visibles y agrupo la configuración fuera del estado', () => {
        component.previsualizacion.set([{ plataforma: 'jooble', nombre: 'Jooble', habilitada: true,
            ejecutable: false, terminos: [], ubicacion: [], ventanaDias: 30, maxResultados: 40,
            advertencias: ['Falta la clave del proveedor'], filtros: {},
            origen: { terminos: 'preferencias', ubicacion: 'preferencias' } }]);
        fixture.detectChanges();
        const resumen: HTMLDetailsElement = fixture.nativeElement.querySelector('[aria-label="Estado operativo de búsquedas"]');
        expect(resumen).not.toBeNull();
        // Sin errores bloqueantes, el estado operativo queda plegado por defecto.
        expect(resumen.open).toBeFalse();

        component.resultadoIndividual.set({ plataforma: 'linkedin', estado: 'parcial',
            motivoFinalizacion: 'Límite de peticiones', errores: [{ tipo: 'proveedor', mensaje: 'Cuota agotada' }] });
        component.errorHistorial.set('No pude leer el historial');
        fixture.detectChanges();
        expect(resumen.open).toBeTrue();
        expect(resumen.textContent).toContain('Cuota agotada');
        expect(resumen.textContent).toContain('Límite de peticiones');
        expect(resumen.textContent).not.toContain('Falta la clave del proveedor');
        expect(resumen.textContent).toContain('No pude leer el historial');
        const avisos = fixture.nativeElement.querySelector('details[aria-label="Avisos operativos de búsquedas"]');
        expect(avisos?.textContent).toContain('Falta la clave del proveedor');
        component.errorPrevisualizacion.set('No pude consultar la configuración');
        fixture.detectChanges();
        expect(resumen.open).toBeTrue();
        expect(resumen.querySelector('[role="alert"]')?.textContent).toContain('No pude consultar la configuración');
    });

    describe('alertas breves de la Mesa sin abrir Diagnósticos', () => {
        const alertas = (raiz: ParentNode, mensaje: string) => Array.from(raiz.querySelectorAll('[role="alert"]'))
            .filter(alerta => alerta.textContent?.trim().includes(mensaje));

        const esperarAlertaLateral = (mensaje: string) => {
            expect(component.panelVisible()).toBeNull();
            expect(component.alertaLateral()).toContain(mensaje);
            expect(alertas(fixture.nativeElement, mensaje).length).toBe(0);
        };

        beforeEach(() => fixture.componentRef.setInput('integradoEnMesa', true));

        it('aviso de la lectura fallida y reservo el detalle del historial al diálogo', async () => {
            component.errorHistorial.set('No pude leer el historial');
            fixture.detectChanges();
            esperarAlertaLateral('No pude confirmar el historial de búsquedas.');
            expect(alertas(fixture.nativeElement, 'No pude leer el historial').length).toBe(0);
            component.abrirPanel('diagnosticos', document.createElement('button'));
            fixture.detectChanges();
            await fixture.whenStable();
            const dialogo = document.body.querySelector('[role="dialog"]')!;
            expect(alertas(dialogo, 'No pude leer el historial').length).toBe(1);
        });

        it('aviso que no se confirmó el historial si el resultado informa que no fue guardado', () => {
            component.resultadoCiclo.set({ estado: 'completada', fuentes: [], historial: { id: 1, guardado: false, error: 'No guardé el historial' } });
            fixture.detectChanges();
            esperarAlertaLateral('No pude confirmar el historial de búsquedas.');
            expect(alertas(fixture.nativeElement, 'No guardé el historial').length).toBe(0);
        });

        for (const [estado, rotulo] of [['error', 'Error'], ['timeout', 'Timeout'], ['interrumpida', 'Interrumpida']] as const) {
            it(`mantengo visible el ciclo ${estado} sin errores individuales`, () => {
                component.resultadoCiclo.set({ estado, fuentes: [] });
                fixture.detectChanges();
                esperarAlertaLateral(`Último ciclo: ${rotulo}`);
            });
        }

        it('no duplico el error de configuración al abrir Extracción y conservo su reintento', async () => {
            const mensaje = 'No pude consultar la configuración';
            component.errorPrevisualizacion.set(mensaje);
            fixture.detectChanges();
            esperarAlertaLateral('No pude confirmar la configuración de búsquedas.');
            expect(alertas(fixture.nativeElement, mensaje).length).toBe(0);
            component.panelVisible.set('extraccion');
            fixture.detectChanges();
            await fixture.whenStable();
            const dialogo = document.body.querySelector('[role="dialog"]');
            expect(dialogo).not.toBeNull();
            expect(alertas(document.body, mensaje).length).toBe(1);
            expect(alertas(dialogo!, mensaje).length).toBe(1);
            const reintento = Array.from(dialogo!.querySelectorAll('button'))
                .filter(boton => boton.textContent?.trim() === 'Actualizar configuración guardada');
            expect(reintento.length).toBe(1);
            expect(reintento[0].disabled).toBeFalse();
        });
    });

    it('issue58: no duplico errores en avisos ni fusiono consultas o ejecuciones diferentes', () => {
        const fuente: ResultadoFuente = { plataforma: 'linkedin', estado: 'parcial', run_id: 'ciclo-58',
            errores: [{ tipo: 'proveedor', mensaje: 'Cuota agotada' }],
            resultadosConsultas: ['Angular', 'React'].map(consulta => ({ consulta, estado: 'error',
                peticionesRealizadas: 1, totalCrudos: 0,
                errores: [{ tipo: 'proveedor', mensaje: 'Servicio no disponible' }] })) };
        component.resultadoCiclo.set({ estado: 'parcial', fuentes: [fuente] });
        component.resultadoIndividual.set({ ...fuente, run_id: 'individual-58', resultadosConsultas: [] });
        fixture.detectChanges();
        const raiz: HTMLElement = fixture.nativeElement;
        const estado = raiz.querySelector('[aria-label="Estado operativo de búsquedas"]')!;
        const avisos = raiz.querySelector('details[aria-label="Avisos operativos de búsquedas"]')!;
        expect(avisos.textContent).not.toContain('Cuota agotada');
        expect(avisos.textContent).not.toContain('Servicio no disponible');
        expect(estado.textContent).toContain('Angular');
        expect(estado.textContent).toContain('React');
        expect(estado.textContent).toContain('ciclo-58');
        expect(estado.textContent).toContain('individual-58');
        expect(estado.querySelectorAll('[role="alert"]').length).toBe(0);
    });

    it('issue58 B1: muestro dos eventos de consulta aunque el backend también los agregue en la fuente', () => {
        const consultas = ['Angular', 'React'].map(consulta => ({ consulta, estado: 'error' as const,
            peticionesRealizadas: 1, totalCrudos: 0,
            errores: [{ tipo: 'http', codigoHttp: 503, mensaje: 'El proveedor rechazó la petición.', consulta }],
        }));
        const global = { tipo: 'red', mensaje: 'Fallo global sin consulta' };
        component.resultadoCiclo.set({ estado: 'parcial', fuentes: [{ plataforma: 'linkedin',
            estado: 'parcial', run_id: 'ciclo-B1', resultadosConsultas: structuredClone(consultas),
            errores: [...structuredClone(consultas.flatMap(consulta => consulta.errores)), global, { ...global }],
        }] });
        fixture.detectChanges();
        const estado = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Estado operativo de búsquedas"]')!;
        const mensajes = [...estado.querySelectorAll('p')].map(nodo => nodo.textContent || '');
        const eventos = mensajes.filter(mensaje => mensaje.includes('El proveedor rechazó la petición.'));
        expect(eventos.length).toBe(2);
        expect(eventos.filter(mensaje => mensaje.includes('Consulta: Angular')).length).toBe(1);
        expect(eventos.filter(mensaje => mensaje.includes('Consulta: React')).length).toBe(1);
        expect(mensajes.filter(mensaje => mensaje.includes('Fallo global sin consulta')).length).toBe(2);
    });

    it('issue58 B1: muestro una vez el error global de Apify compartido entre consultas', () => {
        const global = { tipo: 'actor', mensaje: 'El Actor no finalizó correctamente.' };
        component.resultadoIndividual.set({ plataforma: 'linkedin', estado: 'error', run_id: 'actor-B1',
            errores: [{ ...global }], resultadosConsultas: ['Angular', 'React'].map(consulta => ({
                consulta, estado: 'error', peticionesRealizadas: null, totalCrudos: null,
                errores: [{ ...global }],
            })),
        });
        fixture.detectChanges();
        const estado = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Estado operativo de búsquedas"]')!;
        const eventos = [...estado.querySelectorAll('p')].filter(nodo => nodo.textContent?.includes(global.mensaje));
        expect(eventos.length).toBe(1);
        expect(eventos[0]?.textContent).toContain('Angular');
        expect(eventos[0]?.textContent).toContain('React');
        expect(eventos[0]?.getAttribute('role')).toBe('alert');
    });

    it('issue71: agrupo el mismo HTTP403 de diez URLs sin inventar diez eventos ni cancelación', async () => {
        component.resultadoIndividual.set(structuredClone(fuenteBumeran71));
        fixture.autoDetectChanges();
        await fixture.whenStable();
        const raiz: HTMLElement = fixture.nativeElement;
        const estado = raiz.querySelector('[aria-label="Estado operativo de búsquedas"]')!;
        const mensajes = [...estado.querySelectorAll('p')];
        const resumen = mensajes.find(nodo => nodo.textContent?.includes('Bumeran · Búsqueda individual:'))!;
        expect(resumen.textContent?.trim()).toBe('Bumeran · Búsqueda individual: Error · http');
        expect(resumen.textContent).not.toContain('https://');
        const eventos = mensajes.filter(nodo => nodo.textContent?.includes('http 403'));
        expect(eventos.length).toBe(1);
        expect(eventos[0].textContent).toContain(errorBumeran71.mensaje);
        for (const url of urlsBumeran71) expect(eventos[0].textContent).toContain(url);
        expect(estado.textContent).not.toContain('cancelacion_no_confirmada');
        const detalles = raiz.querySelector<HTMLDetailsElement>('details[aria-label="Resultados e historial"]')!;
        expect(detalles.open).toBeFalse();
        detalles.querySelector('summary')!.click();
        expect(detalles.open).toBeTrue();
        for (const url of urlsBumeran71) expect(detalles.textContent).toContain(url);
    });

    it('issue58: distingo ausencia, curso y resultado anterior conservado', () => {
        const estado = () => (fixture.nativeElement as HTMLElement)
            .querySelector('[aria-label="Estado operativo de búsquedas"]')!.textContent;
        expect(estado()).toContain('Último ciclo: Sin ejecuciones');
        component.resultadoCiclo.set({ estado: 'completada', fuentes: [] });
        component.ejecutandoCiclo.set(true);
        fixture.detectChanges();
        expect(estado()).toContain('Último ciclo: En curso');
        expect(estado()).toContain('Resultado anterior conservado: Completada');
        expect(estado()).not.toContain('Último ciclo: Completada');
        component.ejecutandoCiclo.set(false);
        fixture.detectChanges();
        expect(estado()).toContain('Último ciclo: Completada');
    });

    it('issue58: conservo snapshots distintos y no convierto sin resultados en error', () => {
        const configuracion: ResumenBusqueda = { plataforma: 'bumeran', nombre: 'Bumeran',
            habilitada: true, ejecutable: true, terminos: ['Angular'], ubicacion: ['Argentina'],
            maxResultados: null, ventanaDias: 30, filtros: {},
            advertencias: ['No aplico maxResultados', 'Ubicación fija'],
            origen: { terminos: 'preferencias', ubicacion: 'fijo' } };
        component.previsualizacion.set([configuracion]);
        component.configuracionIndividual.set({ ...configuracion, terminos: ['React'],
            advertencias: ['No aplico maxResultados', 'Otro aviso de la ejecución'] });
        component.resultadoIndividual.set({ plataforma: 'bumeran', estado: 'sin_resultados', nuevas: 0 });
        fixture.detectChanges();
        const raiz: HTMLElement = fixture.nativeElement;
        const avisos = raiz.querySelector('details[aria-label="Avisos operativos de búsquedas"]')!;
        expect(avisos.querySelectorAll('section').length).toBe(1);
        expect(avisos.textContent?.split('No aplico maxResultados').length).toBe(2);
        expect(avisos.textContent).toContain('Ubicación fija');
        expect(avisos.textContent).toContain('Otro aviso de la ejecución');
        const diagnostico = raiz.querySelector('details[aria-label="Configuración efectiva de búsquedas"]')!;
        expect(diagnostico.textContent).toContain('Angular');
        expect(diagnostico.textContent).toContain('React');
        expect(raiz.querySelector('[aria-label="Estado operativo de búsquedas"] [role="alert"]')).toBeNull();
    });

    it('issue58: retiro alertas de una fuente recuperada sin borrar sus diagnósticos', () => {
        component.resultadoIndividual.set({ plataforma: 'linkedin', estado: 'error',
            errores: [{ tipo: 'red', mensaje: 'Fallo anterior' }] });
        fixture.detectChanges();
        const estado = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Estado operativo de búsquedas"]')!;
        expect(estado.querySelector('[role="alert"]')).not.toBeNull();
        component.resultadoIndividual.set({ plataforma: 'linkedin', estado: 'completada', nuevas: 2 });
        fixture.detectChanges();
        expect(estado.querySelector('[role="alert"]')).toBeNull();
        expect(estado.textContent).not.toContain('Fallo anterior');
        expect(fixture.nativeElement.textContent).toContain('Nuevas: 2');
    });

    it('issue58: cuento configuración y omisiones explícitas sin afirmar fuentes operativas', () => {
        const fuente: ResumenBusqueda = { plataforma: 'jooble', nombre: 'Jooble', habilitada: true,
            ejecutable: false, terminos: [], ubicacion: [], ventanaDias: 30, maxResultados: 40,
            filtros: {}, advertencias: [], origen: { terminos: 'preferencias', ubicacion: 'fijo' } };
        component.previsualizacion.set([fuente]);
        component.configuracionCiclo.set([{ ...fuente, motivoOmision: 'Consulta incompatible' }]);
        fixture.detectChanges();
        const estado = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Estado operativo de búsquedas"]')!;
        expect(estado.textContent).toContain('Fuentes configuradas: 1');
        expect(estado.textContent).toContain('Fuentes omitidas en el snapshot del ciclo: 1');
        expect(estado.textContent).not.toContain('operativas');
        component.configuracionCiclo.set([{ ...fuente }]);
        fixture.detectChanges();
        expect(estado.textContent).toContain('Fuentes omitidas en el snapshot del ciclo: 0');
    });

    const resumenGetonbrd: ResumenBusqueda = {
        plataforma: 'getonbrd', nombre: 'GetOnBrd', habilitada: true, ejecutable: true,
        terminos: ['junior'], ubicacion: [], ventanaDias: 30, maxResultados: 40,
        filtros: {}, advertencias: [], origen: { terminos: 'preferencias', ubicacion: 'defecto' },
    };

    function habilitarGetonbrd(): void {
        spyOn(mockScrapingService, 'obtenerPrevisualizacion').and.returnValue(of({
            exito: true, datos: { plataformas: [resumenGetonbrd] },
        }) as any);
        component.actualizarPrevisualizacion();
        fixture.detectChanges();
    }

    it('deniego GetOnBrd inicialmente y explico la ausencia de previsualización', () => {
        expect(component.opcionesPlataforma.some(o => o.value === 'getonbrd')).toBeFalse();
        const boton = fixture.nativeElement.querySelector('[aria-label="Scrapear GetOnBrd"]');
        expect(boton).not.toBeNull();
        expect(boton.disabled).toBeTrue();
        expect(fixture.nativeElement.textContent).toContain('No pude confirmar la disponibilidad de GetOnBrd');
    });

    for (const cambios of [
        { habilitada: false, ejecutable: false },
        { habilitada: true, ejecutable: false },
        { habilitada: false, ejecutable: true },
    ]) {
        it(`deniego GetOnBrd con disponibilidad ${JSON.stringify(cambios)} y muestro el motivo`, () => {
            spyOn(mockScrapingService, 'obtenerPrevisualizacion').and.returnValue(of({
                exito: true, datos: { plataformas: [{ ...resumenGetonbrd, ...cambios, advertencias: ['Evidencia no válida'] }] },
            }) as any);
            const extraer = spyOn(mockScrapingService, 'scrapearGetonbrd').and.callThrough();
            const evento = spyOn(component.accionCompletada, 'emit');
            component.actualizarPrevisualizacion();
            component.plataformaSeleccionadaModel = 'getonbrd';
            component.scrapearGetonbrd();
            fixture.detectChanges();
            expect(component.plataformaSeleccionada()).toBe('linkedin');
            expect(component.opcionesPlataforma.some(o => o.value === 'getonbrd')).toBeFalse();
            expect(extraer).not.toHaveBeenCalled();
            expect(evento).not.toHaveBeenCalled();
            expect(component.scrapeandoAlguno()).toBeFalse();
            expect(fixture.nativeElement.textContent).toContain('Evidencia no válida');
        });
    }

    it('habilito desktop y mobile sólo con ambos permisos efectivos, sin iniciar cron ni IA', () => {
        const cron = spyOn(mockAutomatizacionService, 'iniciarCron').and.callThrough();
        const evaluar = spyOn(mockEvaluacionService, 'ejecutarEvaluacion').and.callThrough();
        habilitarGetonbrd();
        expect(component.opcionesPlataforma.find(o => o.value === 'getonbrd')?.label).toBe('GetOnBrd');
        expect(fixture.nativeElement.querySelector('[aria-label="Scrapear GetOnBrd"]').disabled).toBeFalse();
        expect(cron).not.toHaveBeenCalled();
        expect(evaluar).not.toHaveBeenCalled();
    });

    for (const accion of ['desktop', 'mobile']) {
        it(`ejecuto GetOnBrd desde ${accion}, mantengo carga y publico el resultado común`, () => {
            habilitarGetonbrd();
            const pendiente = new Subject<RespuestaApi<RespuestaScraping>>();
            const extraer = spyOn(mockScrapingService, 'scrapearGetonbrd').and.returnValue(pendiente);
            const evento = spyOn(component.accionCompletada, 'emit');
            if (accion === 'desktop') fixture.nativeElement.querySelector('[aria-label="Scrapear GetOnBrd"]').click();
            else {
                component.plataformaSeleccionadaModel = 'getonbrd';
                fixture.detectChanges();
                fixture.nativeElement.querySelector('.scraping-selector-mobile__btn-extraer').click();
            }
            fixture.detectChanges();
            expect(extraer).toHaveBeenCalledTimes(1);
            expect(component.scrapeandoGetonbrd()).toBeTrue();
            expect(component.scrapeandoAlguno()).toBeTrue();
            expect(component.mostrarOverlayIndividual()).toBeTrue();
            expect(component.plataformaEnProceso()).toBe('GetOnBrd');
            expect(fixture.nativeElement.querySelector('.scraping-selector-mobile__btn-extraer').disabled).toBeTrue();
            const fuente: ResultadoFuente = { plataforma: 'getonbrd', estado: 'completada', nuevas: 2 };
            pendiente.next({ exito: true, datos: { mensaje: '', plataforma: 'getonbrd', total_extraidas: 2, ofertas_nuevas: 2, ofertas_duplicadas: 0, fuente } });
            pendiente.complete();
            fixture.detectChanges();
            expect(component.resultadoIndividual()).toEqual(fuente);
            expect(component.scrapeandoGetonbrd()).toBeFalse();
            expect(component.mostrarOverlayIndividual()).toBeFalse();
            expect(evento).toHaveBeenCalledTimes(1);
            expect(fixture.nativeElement.querySelector('app-resultado-fuente').textContent).toContain('GetOnBrd — Completada');
        });
    }

    it('retiro GetOnBrd si falla la actualización y no conservo un permiso anterior', () => {
        habilitarGetonbrd();
        component.plataformaSeleccionadaModel = 'getonbrd';
        (mockScrapingService.obtenerPrevisualizacion as jasmine.Spy).and.returnValue(throwError(() => new Error('Sin conexión')));
        const extraer = spyOn(mockScrapingService, 'scrapearGetonbrd').and.callThrough();
        component.actualizarPrevisualizacion();
        component.scrapearPlataformaSeleccionada();
        fixture.detectChanges();
        expect(component.opcionesPlataforma.some(o => o.value === 'getonbrd')).toBeFalse();
        expect(extraer).not.toHaveBeenCalled();
        expect(component.errorPrevisualizacion()).toContain('No pude consultar');
        expect(fixture.nativeElement.querySelector('[aria-label="Scrapear GetOnBrd"]').disabled).toBeTrue();
    });

    it('retiro el permiso mientras consulto y no inicio GetOnBrd si el preview no confirma la fuente', () => {
        habilitarGetonbrd();
        const pendiente = new Subject<any>();
        (mockScrapingService.obtenerPrevisualizacion as jasmine.Spy).and.returnValue(pendiente);
        const extraer = spyOn(mockScrapingService, 'scrapearGetonbrd').and.callThrough();
        component.actualizarPrevisualizacion();
        fixture.detectChanges();
        expect(component.getonbrdDisponible()).toBeFalse();
        expect(component.opcionesPlataforma.some(o => o.value === 'getonbrd')).toBeFalse();
        expect(fixture.nativeElement.querySelector('[aria-label="Scrapear GetOnBrd"]').disabled).toBeTrue();
        pendiente.next({ exito: false, error: 'No pude resolver la configuración', datos: { plataformas: [] } });
        pendiente.complete();
        expect(component.errorPrevisualizacion()).toBe('No pude resolver la configuración');
        (mockScrapingService.obtenerPrevisualizacion as jasmine.Spy).and.returnValue(of({ exito: true, datos: { plataformas: [] } }));
        component.scrapearGetonbrd();
        expect(extraer).not.toHaveBeenCalled();
        expect(component.errorPrevisualizacion()).toContain('No pude confirmar');
    });

    it('consulto otra vez antes de ejecutar y respeto una revocación del backend', () => {
        habilitarGetonbrd();
        (mockScrapingService.obtenerPrevisualizacion as jasmine.Spy).and.returnValue(of({
            exito: true, datos: { plataformas: [{ ...resumenGetonbrd, habilitada: false, ejecutable: false, advertencias: ['Fuente deshabilitada'] }] },
        }));
        const extraer = spyOn(mockScrapingService, 'scrapearGetonbrd').and.callThrough();
        component.scrapearGetonbrd();
        expect(extraer).not.toHaveBeenCalled();
        expect(component.errorPrevisualizacion()).toBe('GetOnBrd no está disponible. Fuente deshabilitada');
        expect(component.resultadoIndividual()).toBeNull();
    });

    it('uso el ciclo común una sola vez sin disparar un scraping individual adicional', fakeAsync(() => {
        habilitarGetonbrd();
        const ciclo = spyOn(mockAutomatizacionService, 'ejecutarCiclo').and.returnValue(of({
            exito: true, datos: { configuracion: [resumenGetonbrd] },
        }) as any);
        const extraer = spyOn(mockScrapingService, 'scrapearGetonbrd').and.callThrough();
        const evaluar = spyOn(mockEvaluacionService, 'ejecutarEvaluacion').and.callThrough();
        component.ejecutarCicloCompleto();
        expect(ciclo).toHaveBeenCalledTimes(1);
        expect(component.configuracionCiclo()).toEqual([resumenGetonbrd]);
        expect(extraer).not.toHaveBeenCalled();
        expect(evaluar).not.toHaveBeenCalled();
        component.resultadoCiclo.set({ estado: 'parcial', fuentes: [{ plataforma: 'getonbrd', estado: 'parcial', nuevas: 2 }] });
        fixture.detectChanges();
        expect(fixture.nativeElement.querySelector('app-resultado-fuente').textContent).toContain('GetOnBrd — Parcial');
        fixture.destroy();
        tick(500);
    }));

    for (const estado of ['parcial', 'cancelada', 'deshabilitada', 'error', 'timeout'] as const) {
        it(`muestro ${estado} con métricas y checkpoint, sin inventar una búsqueda vacía`, () => {
            habilitarGetonbrd();
            const fuente: ResultadoFuente = {
                plataforma: 'getonbrd', estado, nuevas: estado === 'parcial' ? 2 : 0,
                actualizadas: 1, reapariciones: 1, peticionesRealizadas: 2,
                run_id: 'run-sintetico', checkpoint: { termino_indice: 0, termino: 'junior', pagina_confirmada: 1, pagina_siguiente: 2, item_offset: 3 },
                errores: [{ tipo: 'limite_solicitudes', codigoHttp: 429, mensaje: 'Sin reintentos' }],
                motivoFinalizacion: 'limite_solicitudes',
            };
            const datos: RespuestaScraping = { mensaje: '', plataforma: 'getonbrd', total_extraidas: 2, ofertas_nuevas: 2, ofertas_duplicadas: 0, fuente };
            spyOn(mockScrapingService, 'scrapearGetonbrd').and.returnValue(
                ['error', 'timeout'].includes(estado)
                    ? throwError(() => ({ status: estado === 'error' ? 502 : 504, error: { error: 'No pude completar la consulta al proveedor.', datos } }))
                    : of({ exito: true, datos })
            );
            const mensajes = spyOn((component as any).mensajes, 'add');
            const evento = spyOn(component.accionCompletada, 'emit');
            component.scrapearGetonbrd();
            fixture.detectChanges();
            const texto = fixture.nativeElement.querySelector('app-resultado-fuente').textContent;
            expect(texto).toContain('429');
            expect(texto).toContain('run-sintetico');
            expect(texto).toContain('Checkpoint');
            expect(texto).toContain('Página siguiente: 2');
            expect(texto).toContain('Posición: 3');
            expect(texto).toContain('Peticiones: 2');
            if (estado === 'cancelada') expect(texto).toContain('Cancelada');
            expect(component.resultadoIndividual()).toEqual(fuente);
            expect(component.scrapeandoAlguno()).toBeFalse();
            expect(component.mostrarOverlayIndividual()).toBeFalse();
            expect(mensajes).toHaveBeenCalledWith(jasmine.objectContaining({ severity: ['error', 'timeout'].includes(estado) ? 'error' : 'warn' }));
            if (estado === 'parcial') expect(evento).toHaveBeenCalledTimes(1);
            if (estado === 'deshabilitada') expect(evento).not.toHaveBeenCalled();
        });
    }

    for (const estado of ['error', 'completada'] as const) {
        it(`notifico el ciclo terminal con paso ${estado} sin confundir 100% con éxito`, fakeAsync(() => {
            const datos = {
                activo: false, porcentaje: 100,
                pasos: [{ nombre: 'evaluacion', label: 'Evaluación IA', estado, extraidas: 1 }],
            };
            const progresoSpy = spyOn(mockAutomatizacionService, 'obtenerProgreso').and.returnValue(of({ exito: true, datos }));
            const mensajesSpy = spyOn((component as any).mensajes, 'add');
            const eventoSpy = spyOn(component.accionCompletada, 'emit');
            component.ejecutandoCiclo.set(true);
            component.mostrarOverlayCiclo.set(true);
            (component as any).iniciarPolling();
            tick(2000);
            expect(component.ejecutandoCiclo()).toBeFalse();
            expect(component.progresoCiclo()).toEqual(datos);
            tick(1200);
            expect(mensajesSpy).toHaveBeenCalledOnceWith(jasmine.objectContaining({
                severity: estado === 'error' ? 'error' : 'success',
                summary: estado === 'error' ? 'Ciclo con errores' : 'Ciclo completo',
            }));
            if (estado === 'error') {
                expect(mensajesSpy).toHaveBeenCalledWith(jasmine.objectContaining({
                    detail: jasmine.stringMatching('parciales'),
                }));
            }
            expect(eventoSpy).toHaveBeenCalledTimes(1);
            expect(component.mostrarOverlayCiclo()).toBeFalse();
            tick(4000);
            expect(progresoSpy).toHaveBeenCalledTimes(1);
        }));
    }

    it('no emito éxito ni finalización ante un resultado individual fallido', () => {
        spyOn(mockScrapingService, 'scrapearLinkedin').and.returnValue(of({
            exito: false, datos: { total_extraidas: 0, ofertas_nuevas: 0 },
        }));
        const evento = spyOn(component.accionCompletada, 'emit');
        const mensajes = spyOn((component as any).mensajes, 'add');
        component.scrapearLinkedin();
        expect(evento).not.toHaveBeenCalled();
        expect(mensajes).toHaveBeenCalledWith(jasmine.objectContaining({ severity: 'error' }));
        expect(component.mostrarOverlayIndividual()).toBeFalse();
    });

    it('modo demo bloquea también las llamadas directas sin spinner ni HTTP', () => {
        fixture.componentRef.setInput('modoDemo', true);
        const preview = spyOn(mockScrapingService, 'obtenerPrevisualizacion').and.callThrough();
        const extraer = spyOn(mockScrapingService, 'scrapearLinkedin').and.callThrough();
        component.scrapearLinkedin();
        component.ejecutarCicloCompleto();
        expect(preview).not.toHaveBeenCalled();
        expect(extraer).not.toHaveBeenCalled();
        expect(component.mostrarOverlayIndividual()).toBeFalse();
        expect(component.mostrarOverlayCiclo()).toBeFalse();
    });

    // --- Plataforma seleccionada por defecto ---

    it('debería crear el componente', () => {
        expect(component).toBeTruthy();
    });

    it('la plataforma seleccionada por defecto debería ser linkedin', () => {
        expect(component.plataformaSeleccionada()).toBe('linkedin');
    });

    // --- Sincronización del modelo two-way con la signal ---

    it('plataformaSeleccionadaModel setter actualiza la signal', () => {
        component.plataformaSeleccionadaModel = 'indeed';
        expect(component.plataformaSeleccionada()).toBe('indeed');
    });

    it('plataformaSeleccionadaModel getter refleja el valor de la signal', () => {
        component.plataformaSeleccionada.set('bumeran');
        expect(component.plataformaSeleccionadaModel).toBe('bumeran');
    });

    // --- opciones del p-select ---

    it('opcionesPlataforma debería contener las 8 plataformas activas', () => {
        expect(component.opcionesPlataforma.length).toBe(8);
    });

    it('opcionesPlataforma debería incluir LinkedIn con valor linkedin', () => {
        const opcion = component.opcionesPlataforma.find(o => o.value === 'linkedin');
        expect(opcion).toBeTruthy();
        expect(opcion!.label).toBe('LinkedIn');
    });

    it('opcionesPlataforma no debería incluir plataformas sin value ni label', () => {
        const invalidas = component.opcionesPlataforma.filter(o => !o.value || !o.label);
        expect(invalidas.length).toBe(0);
    });

    // --- Dispatcher de scraping ---

    it('scrapearPlataformaSeleccionada() con linkedin llama a scrapearLinkedin()', () => {
        spyOn(component, 'scrapearLinkedin');
        component.plataformaSeleccionada.set('linkedin');
        component.scrapearPlataformaSeleccionada();
        expect(component.scrapearLinkedin).toHaveBeenCalled();
    });

    it('scrapearPlataformaSeleccionada() con computrabajo llama a scrapearComputrabajo()', () => {
        spyOn(component, 'scrapearComputrabajo');
        component.plataformaSeleccionada.set('computrabajo');
        component.scrapearPlataformaSeleccionada();
        expect(component.scrapearComputrabajo).toHaveBeenCalled();
    });

    it('scrapearPlataformaSeleccionada() con indeed llama a scrapearIndeed()', () => {
        spyOn(component, 'scrapearIndeed');
        component.plataformaSeleccionada.set('indeed');
        component.scrapearPlataformaSeleccionada();
        expect(component.scrapearIndeed).toHaveBeenCalled();
    });

    // --- Estado de carga ---

    it('scrapeandoAlguno() debería ser false por defecto', () => {
        expect(component.scrapeandoAlguno()).toBeFalse();
    });

    it('scrapeandoAlguno() debería ser true cuando scrapeandoLinkedin es true', () => {
        component.scrapeandoLinkedin.set(true);
        expect(component.scrapeandoAlguno()).toBeTrue();
    });

    // --- Etiquetas para aria-label ---

    it('etiquetasPorPlataforma debería tener etiqueta para linkedin', () => {
        expect(component.etiquetasPorPlataforma['linkedin']).toBe('LinkedIn');
    });

    it('opcionesPlataforma no debería incluir Google Jobs (inactiva)', () => {
        const opcion = component.opcionesPlataforma.find(o => o.value === 'google_jobs');
        expect(opcion).toBeUndefined();
    });

    it('opcionesPlataforma no debería incluir InfoJobs (inactiva)', () => {
        const opcion = component.opcionesPlataforma.find(o => o.value === 'infojobs');
        expect(opcion).toBeUndefined();
    });

    it('etiquetasPorPlataforma debería tener etiqueta para infojobs (para overlays de scraping histórico)', () => {
        // etiquetasPorPlataforma incluye TODAS las plataformas (activas e inactivas)
        // porque puede usarse para mostrar labels en overlays o mensajes.
        // Solo opcionesPlataforma (selector de scraping) excluye inactivas.
        expect(component.etiquetasPorPlataforma['infojobs']).toBe('InfoJobs');
    });

    it('scrapearPlataformaSeleccionada() con infojobs no debería llamar a scrapearInfojobs()', () => {
        spyOn(component, 'scrapearInfojobs');
        component.plataformaSeleccionada.set('infojobs');
        component.scrapearPlataformaSeleccionada();
        expect(component.scrapearInfojobs).not.toHaveBeenCalled();
    });

    it('scrapeandoAlguno() debería ser false incluso cuando scrapeandoInfojobs es true (InfoJobs desactivado)', () => {
        component.scrapeandoInfojobs.set(true);
        expect(component.scrapeandoAlguno()).toBeFalse();
    });

    // --- InfoJobs deshabilitado por falta de credenciales ---

    it('scrapearInfojobs() muestra toast info (no success) cuando InfoJobs está deshabilitado', fakeAsync(() => {
        // Simulo la respuesta del backend cuando faltan ambas credenciales.
        const mockScrapingServiceLocal = jasmine.createSpyObj('ScrapingService', ['scrapearInfojobs']);
        mockScrapingServiceLocal.scrapearInfojobs.and.returnValue(of({
            exito: true,
            datos: {
                mensaje: 'InfoJobs está deshabilitado por falta de credenciales.',
                plataforma: 'infojobs',
                ofertas_nuevas: 0,
                ofertas_duplicadas: 0,
                total_extraidas: 0,
                codigo_resultado: 'infojobs_deshabilitado_sin_credenciales',
                advertencia: 'Configurá INFOJOBS_CLIENT_ID y INFOJOBS_CLIENT_SECRET en el backend para activarlo.',
            },
        }));

        // Overrideo el servicio inyectado en el componente ya creado.
        mockScrapingServiceLocal.obtenerPrevisualizacion = mockScrapingService.obtenerPrevisualizacion;
        (component as any).scrapingService = mockScrapingServiceLocal;

        const mensajesSpy = spyOn((component as any).mensajes, 'add');
        const accionCompletadaSpy = spyOn(component.accionCompletada, 'emit');

        component.scrapearInfojobs();
        tick(0);

        // Debe mostrar un toast de tipo 'info', no 'success'.
        expect(mensajesSpy).toHaveBeenCalledOnceWith(
            jasmine.objectContaining({ severity: 'info' })
        );
        // No debe emitir accionCompletada: no se guardó nada en la BD.
        expect(accionCompletadaSpy).not.toHaveBeenCalled();
        // El estado de carga debe haberse limpiado.
        expect(component.scrapeandoInfojobs()).toBeFalse();
        expect(component.mostrarOverlayIndividual()).toBeFalse();

        discardPeriodicTasks();
    }));

    it('scrapearInfojobs() muestra toast success cuando el scraping se ejecutó normalmente', fakeAsync(() => {
        const mockScrapingServiceLocal = jasmine.createSpyObj('ScrapingService', ['scrapearInfojobs']);
        mockScrapingServiceLocal.scrapearInfojobs.and.returnValue(of({
            exito: true,
            datos: {
                mensaje: 'Scraping de InfoJobs completado: 3 ofertas nuevas.',
                plataforma: 'infojobs',
                ofertas_nuevas: 3,
                ofertas_duplicadas: 1,
                total_extraidas: 4,
            },
        }));

        mockScrapingServiceLocal.obtenerPrevisualizacion = mockScrapingService.obtenerPrevisualizacion;
        (component as any).scrapingService = mockScrapingServiceLocal;

        const mensajesSpy = spyOn((component as any).mensajes, 'add');
        const accionCompletadaSpy = spyOn(component.accionCompletada, 'emit');

        component.scrapearInfojobs();
        tick(0);

        expect(mensajesSpy).toHaveBeenCalledOnceWith(
            jasmine.objectContaining({ severity: 'success' })
        );
        expect(accionCompletadaSpy).toHaveBeenCalledTimes(1);

        discardPeriodicTasks();
    }));

    // --- Visibilidad del selector mobile en el DOM ---

    it('el bloque .scraping-selector-mobile debería existir en el template', () => {
        const el = fixture.nativeElement.querySelector('.scraping-selector-mobile');
        expect(el).toBeTruthy();
    });

    it('los botones .scraping-solo-desktop deberían existir en el template', () => {
        const botones = fixture.nativeElement.querySelectorAll('.scraping-solo-desktop');
        expect(botones.length).toBe(9);
    });

    it('el p-select del selector mobile debería existir en el template', () => {
        const selectEl = fixture.nativeElement.querySelector('p-select');
        expect(selectEl).toBeTruthy();
    });

    // --- Adzuna: integración en opciones y dispatcher ---

    it('opcionesPlataforma debería incluir Adzuna con valor adzuna', () => {
        const opcion = component.opcionesPlataforma.find(o => o.value === 'adzuna');
        expect(opcion).toBeTruthy();
        expect(opcion!.label).toBe('Adzuna');
    });

    it('etiquetasPorPlataforma debería tener etiqueta para adzuna', () => {
        expect(component.etiquetasPorPlataforma['adzuna']).toBe('Adzuna');
    });

    it('scrapearPlataformaSeleccionada() con adzuna llama a scrapearAdzuna()', () => {
        spyOn(component, 'scrapearAdzuna');
        component.plataformaSeleccionada.set('adzuna');
        component.scrapearPlataformaSeleccionada();
        expect(component.scrapearAdzuna).toHaveBeenCalled();
    });

    it('scrapeandoAlguno() debería ser true cuando scrapeandoAdzuna es true', () => {
        component.scrapeandoAdzuna.set(true);
        expect(component.scrapeandoAlguno()).toBeTrue();
    });

    it('el botón de Adzuna debería existir en el template', () => {
        const boton = fixture.nativeElement.querySelector('[aria-label="Scrapear Adzuna"]');
        expect(boton).toBeTruthy();
    });
});

// ============================================================
// Suite de tests: Polling defensivo (requests solapadas y 429)
// ============================================================

describe('PanelControl — Polling defensivo', () => {

    let component: PanelControl;
    let fixture: ComponentFixture<PanelControl>;
    let evalSpy: jasmine.SpyObj<EvaluacionService>;
    let autoSpy: jasmine.SpyObj<AutomatizacionService>;

    beforeEach(async () => {
        evalSpy = jasmine.createSpyObj('EvaluacionService', [
            'ejecutarEvaluacion', 'cancelarEvaluacion', 'obtenerProgreso', 'reintentarErrores'
        ]);
        evalSpy.reintentarErrores.and.returnValue(
            of({ exito: true, en_curso: true, total: 1, mensaje: 'Reintentando...' })
        );
        autoSpy = jasmine.createSpyObj('AutomatizacionService', [
            'obtenerEstado', 'obtenerProgreso', 'iniciarCron', 'detenerCron', 'ejecutarCiclo'
        ]);
        autoSpy.obtenerHistorial = jasmine.createSpy().and.returnValue(of({ exito: true, datos: [] }));

        // Por defecto: sin evaluación activa en el ngOnInit para no activar rehidratación.
        // Cada test que necesite polling activo configura su propio retorno.
        evalSpy.obtenerProgreso.and.returnValue(
            of({ exito: true, datos: { activo: false, evaluadas: 0, total: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } })
        );
        autoSpy.obtenerEstado.and.returnValue(
            of({ exito: true, datos: { activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null } })
        );
        // Sin ciclo activo por defecto — los tests de polling lo configuran manualmente.
        autoSpy.obtenerProgreso.and.returnValue(
            of({ exito: true, datos: { activo: false, porcentaje: 0, pasos: [] } })
        );

        await TestBed.configureTestingModule({
            imports: [PanelControl],
            providers: [
                { provide: ScrapingService, useValue: { obtenerPrevisualizacion: () => of({ exito: true, datos: { plataformas: [] } }) } },
                { provide: EvaluacionService, useValue: evalSpy },
                { provide: AutomatizacionService, useValue: autoSpy },
                MessageService,
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges();
        // Reseteo el contador del spy después del ngOnInit para que los tests que
        // verifican conteos exactos no sean afectados por la llamada de rehidratación.
        evalSpy.obtenerProgreso.calls.reset();
        autoSpy.obtenerProgreso.calls.reset();
    });

    afterEach(() => {
        // Destruyo el componente para limpiar todos los intervalos.
        fixture.destroy();
    });

    it('el polling de evaluación no dispara requests solapadas', fakeAsync(() => {
        // Simulo una request lenta que no resuelve durante el test
        // usando un Observable que no emite nada mientras pollea.
        // Con el guard, aunque el tick se repita, solo debe haber 1 llamada en vuelo.
        let resolveFn: (() => void) | null = null;
        evalSpy.obtenerProgreso.and.callFake(() =>
            // Observable que resuelve cuando `resolveFn` es invocada.
            new Observable((observer: any) => {
                // Guardar el observer para resolver manualmente.
                resolveFn = () => {
                    observer.next({ exito: true, datos: { activo: true, evaluadas: 0, total: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } });
                    observer.complete();
                };
            })
        );

        // Arranco el polling (expongo el método vía cualquier llamada que lo active).
        // Llamo directamente al método privado via cast para el test.
        (component as any).iniciarPollingEvaluacion();

        // Avanzo 6 segundos (3 ticks de 2000ms): con el guard, solo debe haber 1 llamada
        // porque la primera request nunca resolvió.
        tick(2000);
        tick(2000);
        tick(2000);

        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(1);

        // Resuelvo la primera request.
        if (resolveFn) (resolveFn as () => void)();
        tick(0);

        // Ahora el siguiente tick sí debe poder disparar.
        tick(2000);
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(2);

        discardPeriodicTasks();
    }));

    it('el polling de evaluación se detiene tras 5 errores 429 consecutivos', fakeAsync(() => {
        // Simulo respuestas 429.
        evalSpy.obtenerProgreso.and.returnValue(
            throwError(() => ({ status: 429 }))
        );

        (component as any).iniciarPollingEvaluacion();

        // 5 ticks = 5 errores 429 → el polling debe detenerse.
        for (let i = 0; i < 5; i++) {
            tick(2000);
        }

        const llamadasAntes = evalSpy.obtenerProgreso.calls.count();

        // Un tick más no debe generar nuevas llamadas porque el intervalo fue limpiado.
        tick(2000);

        expect(evalSpy.obtenerProgreso.calls.count()).toBe(llamadasAntes);
        expect((component as any).intervalIdPollingEval).toBeNull();

        discardPeriodicTasks();
    }));

    it('el polling de automatización no dispara requests solapadas', fakeAsync(() => {
        let resolveFn: (() => void) | null = null;
        autoSpy.obtenerProgreso.and.callFake(() =>
            new Observable((observer: any) => {
                resolveFn = () => {
                    observer.next({ exito: true, datos: { activo: true, porcentaje: 10, pasos: [] } });
                    observer.complete();
                };
            })
        );

        (component as any).iniciarPolling();

        tick(2000);
        tick(2000);
        tick(2000);

        // Solo 1 llamada — las siguientes fueron bloqueadas por el guard.
        expect(autoSpy.obtenerProgreso).toHaveBeenCalledTimes(1);

        if (resolveFn) (resolveFn as () => void)();
        tick(0);
        tick(2000);

        expect(autoSpy.obtenerProgreso).toHaveBeenCalledTimes(2);

        discardPeriodicTasks();
    }));

    it('el polling de automatización se detiene tras 5 errores 429 consecutivos', fakeAsync(() => {
        autoSpy.obtenerProgreso.and.returnValue(
            throwError(() => ({ status: 429 }))
        );

        (component as any).iniciarPolling();

        for (let i = 0; i < 5; i++) {
            tick(2000);
        }

        const llamadasAntes = autoSpy.obtenerProgreso.calls.count();
        tick(2000);

        expect(autoSpy.obtenerProgreso.calls.count()).toBe(llamadasAntes);
        expect((component as any).intervalIdPolling).toBeNull();

        discardPeriodicTasks();
    }));

    it('ngOnDestroy limpia ambos intervalos de polling', fakeAsync(() => {
        evalSpy.obtenerProgreso.and.returnValue(
            of({ exito: true, datos: { activo: true, evaluadas: 0, total: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } })
        );

        (component as any).iniciarPollingEvaluacion();
        (component as any).iniciarPolling();

        expect((component as any).intervalIdPollingEval).not.toBeNull();
        expect((component as any).intervalIdPolling).not.toBeNull();

        component.ngOnDestroy();

        expect((component as any).intervalIdPollingEval).toBeNull();
        expect((component as any).intervalIdPolling).toBeNull();

        discardPeriodicTasks();
    }));

    // --- Regresión: un solo 429 no corta el polling ---
    //
    // El comportamiento esperado es: solo se corta después de MAX_ERRORES_429
    // errores 429 CONSECUTIVOS. Un único 429 aislado no debe detener el polling.

    it('el polling de evaluación NO se detiene con un único error 429', fakeAsync(() => {
        let llamada = 0;
        evalSpy.obtenerProgreso.and.callFake(() => {
            llamada++;
            if (llamada === 2) {
                // Solo la segunda llamada da 429.
                return throwError(() => ({ status: 429 }));
            }
            return of({ exito: true, datos: { activo: true, evaluadas: 0, total: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } });
        });

        (component as any).iniciarPollingEvaluacion();

        tick(2000); // 1.ª call: éxito
        tick(2000); // 2.ª call: 429 único
        tick(2000); // 3.ª call: debe continuar (solo 1 error, no 5)

        // El polling sigue activo: el intervalo no fue limpiado.
        expect((component as any).intervalIdPollingEval).not.toBeNull();
        // Hubo al menos 3 llamadas.
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(3);

        discardPeriodicTasks();
    }));

    it('el polling de evaluación retoma normalmente después de un 429 aislado', fakeAsync(() => {
        // 4 éxitos, luego 1 error 429, luego 4 éxitos más.
        // El contador interno debe resetearse con cada éxito, así que
        // al final el polling sigue activo y el intervalId no es null.
        let llamada = 0;
        evalSpy.obtenerProgreso.and.callFake(() => {
            llamada++;
            if (llamada === 3) {
                return throwError(() => ({ status: 429 }));
            }
            return of({ exito: true, datos: { activo: true, evaluadas: 0, total: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } });
        });

        (component as any).iniciarPollingEvaluacion();

        // 6 ticks: 2 éxitos → 1 error 429 → 3 éxitos más.
        for (let i = 0; i < 6; i++) tick(2000);

        // El contador de errores fue reseteado por los éxitos posteriores.
        expect((component as any).errores429Eval).toBe(0);
        // El polling sigue activo.
        expect((component as any).intervalIdPollingEval).not.toBeNull();

        discardPeriodicTasks();
    }));

    it('un error de red (no 429) no detiene el polling de evaluación', fakeAsync(() => {
        let llamada = 0;
        evalSpy.obtenerProgreso.and.callFake(() => {
            llamada++;
            if (llamada % 2 === 0) {
                // Cada segunda llamada da un error 500 (no 429).
                return throwError(() => ({ status: 500, message: 'Internal Server Error' }));
            }
            return of({ exito: true, datos: { activo: true, evaluadas: 0, total: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } });
        });

        (component as any).iniciarPollingEvaluacion();

        // 10 ticks alternando éxito/error 500.
        for (let i = 0; i < 10; i++) tick(2000);

        // El polling sigue activo: errores 500 no incrementan el contador de 429.
        expect((component as any).intervalIdPollingEval).not.toBeNull();
        expect((component as any).errores429Eval).toBe(0);

        discardPeriodicTasks();
    }));

    it('el polling de automatización retoma normalmente después de un 429 aislado', fakeAsync(() => {
        let llamada = 0;
        autoSpy.obtenerProgreso.and.callFake(() => {
            llamada++;
            if (llamada === 2) {
                return throwError(() => ({ status: 429 }));
            }
            return of({ exito: true, datos: { activo: true, porcentaje: 10, pasos: [] } });
        });

        (component as any).iniciarPolling();

        // 5 ticks: 1 éxito → 1 error 429 → 3 éxitos.
        for (let i = 0; i < 5; i++) tick(2000);

        // Contador reseteado por el éxito del tick 3.
        expect((component as any).errores429Ciclo).toBe(0);
        expect((component as any).intervalIdPolling).not.toBeNull();

        discardPeriodicTasks();
    }));

    it('un error de red (no 429) no detiene el polling de automatización', fakeAsync(() => {
        autoSpy.obtenerProgreso.and.returnValue(
            throwError(() => ({ status: 503, message: 'Service Unavailable' }))
        );

        (component as any).iniciarPolling();

        for (let i = 0; i < 10; i++) tick(2000);

        // Errores 503 no incrementan el contador de 429, el polling sigue.
        expect((component as any).intervalIdPolling).not.toBeNull();
        expect((component as any).errores429Ciclo).toBe(0);

        discardPeriodicTasks();
    }));
});

// ============================================================
// Suite de tests: Rehidratación de evaluación activa al montar
// ============================================================

describe('PanelControl — Rehidratación de evaluación al remount', () => {

    let component: PanelControl;
    let fixture: ComponentFixture<PanelControl>;
    let evalSpy: jasmine.SpyObj<EvaluacionService>;
    let autoSpy: jasmine.SpyObj<AutomatizacionService>;

    const progresoActivoMock = {
        activo: true,
        evaluadas: 3,
        total: 10,
        aprobadas: 2,
        rechazadas: 1,
        errores: 0,
        porcentaje: 30
    };

    beforeEach(async () => {
        evalSpy = jasmine.createSpyObj('EvaluacionService', [
            'ejecutarEvaluacion', 'cancelarEvaluacion', 'obtenerProgreso', 'reintentarErrores'
        ]);
        evalSpy.reintentarErrores.and.returnValue(
            of({ exito: true, en_curso: true, total: 1, mensaje: 'Reintentando...' })
        );
        autoSpy = jasmine.createSpyObj('AutomatizacionService', [
            'obtenerEstado', 'obtenerProgreso', 'iniciarCron', 'detenerCron', 'ejecutarCiclo'
        ]);
        autoSpy.obtenerHistorial = jasmine.createSpy().and.returnValue(of({ exito: true, datos: [] }));

        autoSpy.obtenerEstado.and.returnValue(
            of({ exito: true, datos: { activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null } })
        );
        autoSpy.obtenerProgreso.and.returnValue(
            of({ exito: true, datos: { activo: false, porcentaje: 0, pasos: [] } })
        );

        await TestBed.configureTestingModule({
            imports: [PanelControl],
            providers: [
                { provide: ScrapingService, useValue: { obtenerPrevisualizacion: () => of({ exito: true, datos: { plataformas: [] } }) } },
                { provide: EvaluacionService, useValue: evalSpy },
                { provide: AutomatizacionService, useValue: autoSpy },
                MessageService,
            ],
        }).compileComponents();
    });

    afterEach(() => {
        fixture.destroy();
    });

    it('rehidrata error terminal visible y limpia el aviso al iniciar un nuevo lote', async () => {
        evalSpy.obtenerProgreso.and.returnValue(of({ exito: true, datos: {
            ...progresoActivoMock, activo: false, estado: 'error', mensaje_error: 'Fallo SQL sintético', pendientes: 7,
        } }));
        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.autoDetectChanges();
        await fixture.whenStable();
        expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('Fallo SQL sintético');
        expect(fixture.nativeElement.textContent).toContain('3 resultado(s) actualizado(s), 7 pendiente(s) del lote');
        expect(fixture.nativeElement.textContent).toContain('Conservo el último resultado válido cuando existe.');
        expect(fixture.nativeElement.textContent).not.toContain('Evaluación completada');
        expect(component.evaluando()).toBeFalse();
        evalSpy.ejecutarEvaluacion.and.returnValue(of({ exito: true, en_curso: true, mensaje: 'Iniciada' }));
        component.ejecutarEvaluacion([1]);
        await fixture.whenStable();
        expect(component.errorEvaluacion()).toBeNull();
        expect(component.progresoEvaluacion()).toBeNull();
        expect(component.evaluando()).toBeTrue();
    });

    for (const [estado, summary, detail] of [
        ['completado', 'Evaluación completada', '2 aprobadas, 1 rechazadas de 4 · 1 pendiente(s) del lote'],
        ['cancelado', 'Evaluación cancelada', 'Evaluación cancelada: 3 resultado(s) actualizado(s), 1 pendiente(s) del lote.'],
        [undefined, 'Evaluación cancelada', 'Evaluación cancelada: 3 resultado(s) actualizado(s), 1 pendiente(s) del lote.'],
    ] as const) {
        it(`informa el cierre del lote con ofertas sin evaluar: ${estado ?? 'respuesta legada'}`, fakeAsync(() => {
            evalSpy.obtenerProgreso.and.returnValue(of({ exito: true, datos: {
                ...progresoActivoMock, activo: false, estado: 'inactivo', porcentaje: 0,
            } }));
            evalSpy.ejecutarEvaluacion.and.returnValue(of({ exito: true, en_curso: true, mensaje: 'Iniciada' }));
            fixture = TestBed.createComponent(PanelControl);
            component = fixture.componentInstance;
            fixture.detectChanges();
            const mensajes = spyOn(fixture.debugElement.injector.get(MessageService), 'add');
            const accion = spyOn(component.accionCompletada, 'emit');
            const completado = estado === 'completado';
            evalSpy.obtenerProgreso.and.returnValue(of({ exito: true, datos: {
                ...progresoActivoMock, activo: false, estado, total: 4,
                procesadas: completado ? 4 : 3, pendientes: 1, porcentaje: completado ? 100 : 75,
            } }));
            component.ejecutarEvaluacion([1, 2, 3, 4]);
            tick(2000);
            expect(mensajes).toHaveBeenCalledOnceWith(jasmine.objectContaining({ summary, detail }));
            expect(accion).toHaveBeenCalledTimes(1);
            expect(evalSpy.ejecutarEvaluacion).toHaveBeenCalledTimes(1);
            expect(component.errorEvaluacion()).toBeNull();
            tick(1500);
        }));
    }

    it('#180: no muestra categorías antiguas ni suma el subconjunto rechazado al diagnóstico', async () => {
        const progreso = { ...progresoActivoMock, activo: false, estado: 'error', errores: 1,
            mensaje_error: 'Timeout sintético', por_confirmar: 0, bajo_umbral: 2 } as const;
        evalSpy.obtenerProgreso.and.returnValue(of({ exito: true, datos: progreso }));
        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.autoDetectChanges();
        await fixture.whenStable();
        const raiz: HTMLElement = fixture.nativeElement;
        expect(raiz.querySelector('[aria-label="Resultados laborales del lote"]')).toBeNull();
        const diagnostico = raiz.querySelector('.panel-alerta-eval')?.textContent;
        expect(diagnostico).toContain('Timeout sintético');
        expect(raiz.textContent).not.toMatch(/por confirmar|bajo el umbral/i);
    });

    for (const [progreso, intentos] of [
        [{ ...progresoActivoMock, total: 4, procesadas: 4, errores: 1, porcentaje: 100 }, 'Intentos procesados: 4/4 (100%)'],
        [{ ...progresoActivoMock, total: 4, porcentaje: 75 }, 'Intentos procesados: 75%'],
    ] as const) {
        it(`distingue resultados válidos del progreso: ${intentos}`, fakeAsync(() => {
            evalSpy.obtenerProgreso.and.returnValue(of({ exito: true, datos: progreso }));
            fixture = TestBed.createComponent(PanelControl);
            fixture.detectChanges();

            const raiz: HTMLElement = fixture.nativeElement;
            const barra = raiz.querySelector('[role="progressbar"]');
            const resultados = 'Resultados válidos: 3/4';
            expect(barra?.getAttribute('aria-label')).toBe('Progreso de evaluación');
            expect(barra?.getAttribute('aria-valuenow')).toBe(String(progreso.porcentaje));
            expect(barra?.getAttribute('aria-valuetext')).toBe(`${resultados} · ${intentos}`);
            expect(barra?.textContent?.trim()).toBe(`${resultados} · ${intentos}`);
            expect(evalSpy.ejecutarEvaluacion).not.toHaveBeenCalled();
            discardPeriodicTasks();
        }));
    }

    it('al remontarse con evaluación activa, evaluando() queda en true', fakeAsync(() => {
        // El backend reporta evaluación en curso.
        evalSpy.obtenerProgreso.and.returnValue(
            of({ exito: true, datos: progresoActivoMock })
        );

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges(); // dispara ngOnInit → rehidratarEvaluacion()

        // La señal debe haberse rehidratado.
        expect(component.evaluando()).toBeTrue();

        discardPeriodicTasks();
    }));

    it('al remontarse con evaluación activa, progresoEvaluacion() NO queda en null', fakeAsync(() => {
        evalSpy.obtenerProgreso.and.returnValue(
            of({ exito: true, datos: progresoActivoMock })
        );

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges();

        const progreso = component.progresoEvaluacion();
        expect(progreso).not.toBeNull();
        expect(progreso!.evaluadas).toBe(3);
        expect(progreso!.porcentaje).toBe(30);

        discardPeriodicTasks();
    }));

    it('al remontarse sin evaluación activa, evaluando() queda en false', fakeAsync(() => {
        evalSpy.obtenerProgreso.and.returnValue(
            of({ exito: true, datos: { activo: false, evaluadas: 0, total: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } })
        );

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges();

        expect(component.evaluando()).toBeFalse();
        expect(component.progresoEvaluacion()).toBeNull();

        discardPeriodicTasks();
    }));

    it('al remontarse con evaluación activa, se inicia el polling de evaluación', fakeAsync(() => {
        evalSpy.obtenerProgreso.and.returnValue(
            of({ exito: true, datos: progresoActivoMock })
        );

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges();

        // El polling debe estar activo (intervalId no nulo).
        expect((component as any).intervalIdPollingEval).not.toBeNull();

        discardPeriodicTasks();
    }));

    it('si GET /progreso falla al remontarse, el componente arranca en estado inicial sin error', fakeAsync(() => {
        evalSpy.obtenerProgreso.and.returnValue(
            throwError(() => ({ status: 500 }))
        );

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        // No debe lanzar excepción.
        expect(() => fixture.detectChanges()).not.toThrow();

        expect(component.evaluando()).toBeFalse();
        expect(component.progresoEvaluacion()).toBeNull();

        discardPeriodicTasks();
    }));

    // --- Manejo de 409 en ejecutarEvaluacion() ---

    it('un 409 en ejecutarEvaluacion() rehidrata el estado en vez de mostrar error', fakeAsync(() => {
        // Primera llamada a obtenerProgreso: arranca sin evaluación.
        // Segunda llamada (tras el 409): reporta evaluación activa.
        let llamadaProgreso = 0;
        evalSpy.obtenerProgreso.and.callFake(() => {
            llamadaProgreso++;
            if (llamadaProgreso === 1) {
                // ngOnInit → rehidratarEvaluacion: sin evaluación activa.
                return of({ exito: true, datos: { activo: false, evaluadas: 0, total: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } });
            }
            // Llamada desde rehidratarEvaluacion() después del 409.
            return of({ exito: true, datos: progresoActivoMock });
        });

        evalSpy.ejecutarEvaluacion.and.returnValue(
            throwError(() => ({ status: 409, error: { error: 'Ya hay una evaluación en curso' } }))
        );

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges(); // ngOnInit → 1.ª llamada a obtenerProgreso (activo: false)

        // Ahora el usuario intenta iniciar evaluación → backend responde 409.
        component.ejecutarEvaluacion();
        tick(500); // Deja pasar el setTimeout del polling interno que luego se limpia.

        // La rehidratación debe haber corrido: evaluando = true.
        expect(component.evaluando()).toBeTrue();
        expect(component.progresoEvaluacion()).not.toBeNull();
        expect(component.progresoEvaluacion()!.porcentaje).toBe(30);

        discardPeriodicTasks();
    }));

    it('un 409 en ejecutarEvaluacion() NO muestra toast de error', fakeAsync(() => {
        let llamadaProgreso = 0;
        evalSpy.obtenerProgreso.and.callFake(() => {
            llamadaProgreso++;
            if (llamadaProgreso === 1) {
                return of({ exito: true, datos: { activo: false, evaluadas: 0, total: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } });
            }
            return of({ exito: true, datos: progresoActivoMock });
        });
        evalSpy.ejecutarEvaluacion.and.returnValue(
            throwError(() => ({ status: 409, error: { error: 'Ya hay una evaluación en curso' } }))
        );

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges();

        const mensajesSpy = spyOn((component as any).mensajes, 'add');
        component.ejecutarEvaluacion();
        tick(500);

        // El toast de error NO debe haberse mostrado por el 409.
        const llamadasError = mensajesSpy.calls.all().filter(c => (c.args[0] as { severity?: string })?.severity === 'error');
        expect(llamadasError.length).toBe(0);

        discardPeriodicTasks();
    }));

    it('un error no-409 en ejecutarEvaluacion() sí muestra toast de error', fakeAsync(() => {
        evalSpy.obtenerProgreso.and.returnValue(
            of({ exito: true, datos: { activo: false, evaluadas: 0, total: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } })
        );
        evalSpy.ejecutarEvaluacion.and.returnValue(
            throwError(() => ({ status: 500, error: { error: 'Error interno del servidor' } }))
        );

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges();

        const mensajesSpy = spyOn((component as any).mensajes, 'add');
        component.ejecutarEvaluacion();
        tick(500);

        const llamadasError = mensajesSpy.calls.all().filter(c => (c.args[0] as { severity?: string })?.severity === 'error');
        expect(llamadasError.length).toBe(1);
        expect(component.evaluando()).toBeFalse();

        discardPeriodicTasks();
    }));
});

// ============================================================
// Suite de tests: ejecutarCicloCompleto() — 202 y 409
// ============================================================

describe('PanelControl — Ciclo completo: 202 Accepted y 409 Conflict', () => {

    let component: PanelControl;
    let fixture: ComponentFixture<PanelControl>;
    let autoSpy: jasmine.SpyObj<AutomatizacionService>;

    beforeEach(async () => {
        autoSpy = jasmine.createSpyObj('AutomatizacionService', [
            'obtenerEstado', 'obtenerProgreso', 'iniciarCron', 'detenerCron', 'ejecutarCiclo'
        ]);
        autoSpy.obtenerHistorial = jasmine.createSpy().and.returnValue(of({ exito: true, datos: [] }));

        autoSpy.obtenerEstado.and.returnValue(
            of({ exito: true, datos: { activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null } })
        );
        // Sin ciclo activo por defecto en el ngOnInit.
        autoSpy.obtenerProgreso.and.returnValue(
            of({ exito: true, datos: { activo: false, porcentaje: 0, pasos: [] } })
        );

        await TestBed.configureTestingModule({
            imports: [PanelControl],
            providers: [
                { provide: ScrapingService, useValue: { obtenerPrevisualizacion: () => of({ exito: true, datos: { plataformas: [] } }) } },
                { provide: EvaluacionService, useValue: {
                    ejecutarEvaluacion: () => of({ exito: true }),
                    cancelarEvaluacion: () => of({ exito: true }),
                    obtenerProgreso: () => of({ exito: true, datos: { activo: false, evaluadas: 0, total: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } }),
                }},
                { provide: AutomatizacionService, useValue: autoSpy },
                MessageService,
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    afterEach(() => {
        fixture.destroy();
    });

    // --- 202 Accepted: inicio exitoso, NO cierre del overlay ---

    it('al recibir 202, ejecutandoCiclo sigue en true (no se pone en false)', fakeAsync(() => {
        // Simulo que el backend responde 202 (Observable next sin datos especiales).
        autoSpy.ejecutarCiclo.and.returnValue(of({ exito: true, datos: {} }));

        component.ejecutarCicloCompleto();
        tick(600); // Espero el setTimeout de 500ms del polling

        // El ciclo sigue activo: no se cerró al recibir el 202.
        expect(component.ejecutandoCiclo()).toBeTrue();
    }));

    it('al recibir 202, mostrarOverlayCiclo sigue en true', fakeAsync(() => {
        autoSpy.ejecutarCiclo.and.returnValue(of({ exito: true, datos: {} }));

        component.ejecutarCicloCompleto();
        tick(600);

        expect(component.mostrarOverlayCiclo()).toBeTrue();
    }));

    it('al recibir 202, NO se emite accionCompletada', fakeAsync(() => {
        autoSpy.ejecutarCiclo.and.returnValue(of({ exito: true, datos: {} }));

        const emitSpy = spyOn(component.accionCompletada, 'emit');

        component.ejecutarCicloCompleto();
        tick(600);

        // No se debe emitir accionCompletada hasta que el polling detecte el fin.
        expect(emitSpy).not.toHaveBeenCalled();
    }));

    it('al recibir 202, el polling se inicia para seguir el progreso', fakeAsync(() => {
        autoSpy.ejecutarCiclo.and.returnValue(of({ exito: true, datos: {} }));
        // El polling consulta obtenerProgreso periódicamente.
        // Reseteo los calls del ngOnInit para contar solo los del polling post-202.
        autoSpy.obtenerProgreso.calls.reset();
        // Devuelvo activo:false para que el polling no cierre el ciclo prematuramente.
        autoSpy.obtenerProgreso.and.returnValue(
            of({ exito: true, datos: { activo: true, porcentaje: 10, pasos: [] } })
        );

        component.ejecutarCicloCompleto();
        tick(501);  // Dispara setTimeout(() => iniciarPolling(), 500)
        tick(2000); // Primer tick del intervalo de polling

        // El polling debe haber consultado al menos una vez.
        expect(autoSpy.obtenerProgreso).toHaveBeenCalled();

        discardPeriodicTasks();
    }));

    // --- Polling detecta fin del ciclo y cierra overlay ---

    it('el polling cierra overlay y emite accionCompletada cuando activo=false y porcentaje=100', fakeAsync(() => {
        autoSpy.ejecutarCiclo.and.returnValue(of({ exito: true, datos: {} }));

        // Configuro el progreso para que primero responda activo y luego terminado.
        // El primer call es del setTimeout de 500ms (iniciarPolling no llama obtenerProgreso,
        // solo arranca el setInterval). Los siguientes calls son del interval de 2000ms.
        let llamada = 0;
        autoSpy.obtenerProgreso.and.callFake(() => {
            llamada++;
            if (llamada <= 1) {
                // Primer tick del polling: ciclo activo al 50%.
                return of({ exito: true, datos: { activo: true, porcentaje: 50, pasos: [] } });
            }
            // Segundo tick: ciclo completado.
            return of({ exito: true, datos: { activo: false, porcentaje: 100, pasos: [] } });
        });
        autoSpy.obtenerProgreso.calls.reset();

        const emitSpy = spyOn(component.accionCompletada, 'emit');

        component.ejecutarCicloCompleto();
        tick(501);   // Dispara setTimeout(() => iniciarPolling(), 500)
        tick(2000);  // Primer tick del polling: activo=true, porcentaje=50
        tick(2000);  // Segundo tick: activo=false, porcentaje=100 → detiene polling, programa cierre en 1200ms
        tick(1200);  // Se ejecuta el setTimeout de cierre del overlay

        // El overlay y el ciclo deben estar cerrados.
        expect(component.mostrarOverlayCiclo()).toBeFalse();
        expect(component.ejecutandoCiclo()).toBeFalse();
        expect(emitSpy).toHaveBeenCalledTimes(1);

        discardPeriodicTasks();
    }));

    const cicloId = 'ciclo-original';
    const pasoIA = { nombre: 'evaluacion', label: 'Evaluación IA', estado: 'procesando' as const, extraidas: 0 };
    const reservas = { activo: true, cicloId, porcentaje: 0, pasos: [] };
    const otroCiclo: ProgresoAutomatizacion = {
        activo: true, cicloId: 'otro-ciclo', porcentaje: 85, pasos: [pasoIA],
        evaluacion: { estado: 'activo', total: 40, procesadas: 8, porcentaje: 20, errores: 0 },
    };

    it('muestra resultados disjuntos del ciclo en vivo y el cierre parcial sin inflar pendientes', fakeAsync(() => {
        spyOn((component as any).mensajes, 'add');
        const evaluacion = {
            estado: 'activo' as const, total: 10, procesadas: 6, errores: 1, porcentaje: 60,
            resultados: { aprobadas: 1, rechazadas: 1, avisosInsuficientes: 1, supersedidas: 1 },
        };
        const enCurso = { ...reservas, porcentaje: 85, pasos: [pasoIA], evaluacion };
        const parcial = { ...enCurso, activo: false, porcentaje: 100, estado: 'parcial' as const,
            pasos: [{ ...pasoIA, estado: 'error' as const }], evaluacion: { ...evaluacion, estado: 'error' as const } };
        autoSpy.ejecutarCiclo.and.returnValue(throwError(() => ({ status: 409, error: { cicloId } })));
        autoSpy.obtenerProgreso.and.returnValues(of({ exito: true, datos: enCurso }), of({ exito: true, datos: parcial }));
        const dialogo = () => (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Ciclo completo en progreso"]')!;
        const modal = () => dialogo().textContent!;
        const avance = () => dialogo().querySelector<HTMLElement>('.overlay-progreso__relleno')?.style.width;

        component.ejecutarCicloCompleto();
        fixture.detectChanges();
        expect(modal()).toContain('Evaluación IA · 6 de 10 ofertas procesadas (60 %)');
        expect(avance()).toBe('60%');
        for (const indicador of ['Aprobadas: 1', 'Rechazadas: 1', 'Fallos técnicos: 1', 'Avisos insuficientes: 1',
            'Sin aplicar por cambios: 1', 'Sin decisión: 1', 'Sin procesar: 4']) expect(modal()).toContain(indicador);
        expect(modal()).not.toContain('100 %');

        tick(2000);
        fixture.detectChanges();
        expect(modal()).toContain('Ciclo con resultados parciales.');
        expect(modal()).toContain('Evaluación finalizada con errores.');
        expect(modal()).toContain('Sin procesar: 4');
        expect(avance()).toBe('60%');
        expect(modal()).not.toContain('100 %');
        tick(1200);
        discardPeriodicTasks();
    }));

    it('rechaza un desglose que cuenta más resultados que intentos procesados', fakeAsync(() => {
        spyOn((component as any).mensajes, 'add');
        const evaluacion = {
            estado: 'activo' as const, total: 10, procesadas: 1, errores: 0, porcentaje: 10,
            resultados: { aprobadas: 1, rechazadas: 0, avisosInsuficientes: 1, supersedidas: 0 },
        };
        autoSpy.ejecutarCiclo.and.returnValue(throwError(() => ({ status: 409, error: { cicloId } })));
        autoSpy.obtenerProgreso.and.returnValue(of({ exito: true, datos: { ...reservas, pasos: [pasoIA], evaluacion } }));

        component.ejecutarCicloCompleto();
        fixture.detectChanges();
        const modal = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Ciclo completo en progreso"]')!.textContent!;
        expect(modal).toContain('Progreso de evaluación no verificable.');
        expect(modal).not.toContain('Aprobadas:');
        expect(modal).not.toContain('%');
        discardPeriodicTasks();
    }));

    function montarConProgresoDiferido(): Subject<RespuestaApi<ProgresoAutomatizacion>> {
        const montaje = new Subject<RespuestaApi<ProgresoAutomatizacion>>();
        fixture.destroy();
        autoSpy.obtenerProgreso.calls.reset();
        autoSpy.obtenerProgreso.and.returnValue(montaje);
        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges();
        return montaje;
    }

    it('no muestra el lote de un GET de montaje tardío ni detiene el polling del ciclo aceptado', fakeAsync(() => {
        const montaje = montarConProgresoDiferido();
        const cicloAceptado: ProgresoAutomatizacion = {
            ...otroCiclo, cicloId,
            evaluacion: { estado: 'activo', total: 20, procesadas: 10, porcentaje: 50, errores: 0 },
        };
        autoSpy.ejecutarCiclo.and.returnValue(of({ exito: true, datos: { cicloId } }));
        autoSpy.obtenerProgreso.and.returnValue(of({ exito: true, datos: cicloAceptado }));
        const mensajes = spyOn((component as any).mensajes, 'add');
        const completada = spyOn(component.accionCompletada, 'emit');

        component.ejecutarCicloCompleto();
        montaje.next({ exito: true, datos: otroCiclo });
        montaje.complete();
        fixture.detectChanges();
        expect(component.progresoCiclo()).toBeNull();
        expect(fixture.nativeElement.textContent).not.toContain('8 de 40 ofertas procesadas');

        tick(2500);
        fixture.detectChanges();
        expect(component.progresoCiclo()).toEqual(cicloAceptado);
        expect(fixture.nativeElement.textContent).toContain('Evaluación IA · 10 de 20 ofertas procesadas (50 %)');
        expect(fixture.nativeElement.textContent).not.toContain('8 de 40 ofertas procesadas');
        expect(autoSpy.obtenerProgreso).toHaveBeenCalledTimes(2);

        tick(2000);
        expect(autoSpy.obtenerProgreso).toHaveBeenCalledTimes(3);
        expect(component.mostrarOverlayCiclo()).toBeTrue();
        expect(component.ejecutandoCiclo()).toBeTrue();
        expect(mensajes).not.toHaveBeenCalled();
        expect(completada).not.toHaveBeenCalled();
        discardPeriodicTasks();
    }));

    for (const antesDelPost of [false, true]) {
        it(`el ${antesDelPost ? 'reintento pendiente' : 'error tardío'} del montaje no invalida el ciclo aceptado`, fakeAsync(() => {
            const montaje = montarConProgresoDiferido();
            autoSpy.ejecutarCiclo.and.returnValue(of({ exito: true, datos: { cicloId } }));
            autoSpy.obtenerProgreso.and.returnValue(of({ exito: true, datos: reservas }));

            if (antesDelPost) montaje.error({ status: 503 });
            component.ejecutarCicloCompleto();
            if (!antesDelPost) montaje.error({ status: 503 });

            tick(2000);
            expect(autoSpy.obtenerProgreso).toHaveBeenCalledTimes(1);
            expect(component.lecturaCiclo()).toBe('confirmada');
            tick(500);
            expect(autoSpy.obtenerProgreso).toHaveBeenCalledTimes(2);
            expect(component.progresoCiclo()).toEqual(reservas);
            expect(component.ejecutandoCiclo()).toBeTrue();
            discardPeriodicTasks();
        }));
    }

    // --- 409 Conflict: sigo sólo la reserva que causó el conflicto ---
    it('al recibir 409, rehidrato y reanudo el polling del mismo ciclo activo sin mostrar error', fakeAsync(() => {
        autoSpy.ejecutarCiclo.and.returnValue(throwError(() => ({ status: 409, error: { cicloId } })));
        autoSpy.obtenerProgreso.calls.reset();
        autoSpy.obtenerProgreso.and.returnValue(of({ exito: true, datos: reservas }));
        const mensajes = spyOn((component as any).mensajes, 'add');

        component.ejecutarCicloCompleto();
        tick(2000);

        expect(autoSpy.obtenerProgreso).toHaveBeenCalledTimes(2);
        expect(component.progresoCiclo()).toEqual(reservas);
        expect(component.ejecutandoCiclo()).toBeTrue();
        expect(component.mostrarOverlayCiclo()).toBeTrue();
        expect(mensajes).toHaveBeenCalledOnceWith(jasmine.objectContaining({ severity: 'info' }));
        discardPeriodicTasks();
    }));

    for (const [caso, id, primero] of [
        ['reemplazado antes de la primera consulta', cicloId, otroCiclo],
        ['terminado antes de que arranque otro ciclo', cicloId, { ...reservas, activo: false, porcentaje: 100 }],
        ['sin identidad en el 409', undefined, otroCiclo],
    ] as const) {
        it(`no adopto otro ciclo tras un conflicto ${caso}`, fakeAsync(() => {
            autoSpy.ejecutarCiclo.and.returnValue(throwError(() => ({ status: 409, error: { cicloId: id } })));
            autoSpy.obtenerProgreso.calls.reset();
            let consultas = 0;
            autoSpy.obtenerProgreso.and.callFake(() => of({ exito: true, datos: consultas++ === 0 ? primero : otroCiclo }));
            spyOn((component as any).mensajes, 'add');
            const completada = spyOn(component.accionCompletada, 'emit');

            component.ejecutarCicloCompleto();
            tick(4000);
            fixture.detectChanges();

            expect(autoSpy.obtenerProgreso).toHaveBeenCalledTimes(id ? 1 : 0);
            expect(component.mostrarOverlayCiclo()).toBeFalse();
            expect(component.ejecutandoCiclo()).toBeFalse();
            expect(fixture.nativeElement.textContent).not.toContain('8 de 40 ofertas procesadas');
            expect(completada).not.toHaveBeenCalled();
            discardPeriodicTasks();
        }));
    }

    for (const error of [undefined, 'No pude preparar el ciclo.']) {
        it(`no anuncio éxito ni emito finalización para una reserva fallida ${error ? 'con error' : 'sin error explícito'}`, fakeAsync(() => {
            autoSpy.ejecutarCiclo.and.returnValue(throwError(() => ({ status: 409, error: { cicloId } })));
            autoSpy.obtenerProgreso.and.returnValues(
                of({ exito: true, datos: reservas }),
                of({ exito: true, datos: { ...reservas, activo: false, error } }),
            );
            const mensajes = spyOn((component as any).mensajes, 'add');
            const completada = spyOn(component.accionCompletada, 'emit');

            component.ejecutarCicloCompleto();
            tick(3200);

            expect(component.mostrarOverlayCiclo()).toBeFalse();
            expect(component.ejecutandoCiclo()).toBeFalse();
            expect(mensajes).not.toHaveBeenCalledWith(jasmine.objectContaining({ severity: 'success' }));
            expect(mensajes).toHaveBeenCalledWith(jasmine.objectContaining({ severity: 'error', summary: 'Ciclo con errores' }));
            expect(completada).not.toHaveBeenCalled();
            discardPeriodicTasks();
        }));
    }

    it('muestro preparación sin porcentaje sólo mientras el ciclo verificado espera el bloqueo', fakeAsync(() => {
        autoSpy.ejecutarCiclo.and.returnValue(throwError(() => ({ status: 409, error: { cicloId } })));
        spyOn((component as any).mensajes, 'add');
        const esperando = { ...reservas, porcentaje: 85, pasos: [pasoIA], evaluacion: null };
        autoSpy.obtenerProgreso.and.returnValues(
            of({ exito: true, datos: esperando }),
            of({ exito: true, datos: { ...esperando, evaluacion: { estado: 'activo', total: 40, procesadas: 8, porcentaje: 25, errores: 0 } } }),
            of({ exito: true, datos: { ...esperando, activo: false, porcentaje: 100, pasos: [{ ...pasoIA, estado: 'error' }] } }),
        );
        const modal = () => (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Ciclo completo en progreso"]')!.textContent!;

        component.ejecutarCicloCompleto();
        fixture.detectChanges();
        expect(modal()).toContain('Preparando evaluación…');
        expect(modal()).not.toContain('%');

        tick(2000);
        fixture.detectChanges();
        expect(modal()).toContain('Progreso de evaluación no verificable.');
        expect(modal()).not.toContain('Preparando evaluación…');
        expect(modal()).not.toContain('%');

        tick(2000);
        fixture.detectChanges();
        expect(modal()).toContain('No se pudo completar la evaluación.');
        expect(modal()).not.toContain('Preparando evaluación…');
        expect(modal()).not.toContain('%');
        tick(1200);
        discardPeriodicTasks();
    }));

    // --- Errores que NO son 409 siguen siendo fatales ---

    it('al recibir error 500, se cierra overlay y se muestra error', fakeAsync(() => {
        autoSpy.ejecutarCiclo.and.returnValue(
            throwError(() => ({ status: 500, error: { error: 'Error interno' } }))
        );
        autoSpy.obtenerProgreso.calls.reset();

        const mensajesSpy = spyOn((component as any).mensajes, 'add');

        component.ejecutarCicloCompleto();
        tick(600);

        expect(component.ejecutandoCiclo()).toBeFalse();
        expect(component.mostrarOverlayCiclo()).toBeFalse();

        const llamadasError = mensajesSpy.calls.all().filter(c => (c.args[0] as { severity?: string })?.severity === 'error');
        expect(llamadasError.length).toBe(1);

        discardPeriodicTasks();
    }));
});

describe('PanelControl — Visualización de consultas efectivas y equivalencias (Issue #14)', () => {
    let component: PanelControl;
    let fixture: ComponentFixture<PanelControl>;

    beforeEach(async () => {
        const mockScrapingService = {
            obtenerPrevisualizacion: () => of({
                exito: true,
                datos: {
                    plataformas: [
                        {
                            plataforma: 'indeed',
                            nombre: 'Indeed',
                            habilitada: true,
                            ejecutable: true,
                            terminos: ['soporte IT'],
                            ubicacion: ['Argentina'],
                            ventanaDias: 14,
                            maxResultados: 50,
                            filtros: { country: 'ar' },
                            consultasEfectivas: ['"soporte IT"'],
                            equivalenciasAplicadas: { 'c#': 'c-sharp' },
                            equivalenciasSugeridas: { 'soporte it': ['help desk', 'mesa de ayuda'] },
                            advertencias: [],
                            origen: { terminos: 'preferencias' as const, ubicacion: 'preferencias' as const },
                        },
                    ],
                },
            }),
        };

        const mockEval = {
            obtenerProgreso: () => of({ exito: true, datos: { activo: false } }),
            reintentarErrores: () => of({ exito: true, en_curso: true, total: 1, mensaje: 'Reintentando...' }),
        };
        const mockAuto = {
            obtenerHistorial: () => of({ exito: true, datos: [] }),
            obtenerEstado: () => of({ exito: true, datos: { activo: false } }),
            obtenerProgreso: () => of({ exito: true, datos: { activo: false, porcentaje: 0, pasos: [] } as ProgresoAutomatizacion }),
        };

        await TestBed.configureTestingModule({
            imports: [PanelControl],
            providers: [
                { provide: ScrapingService, useValue: mockScrapingService },
                { provide: EvaluacionService, useValue: mockEval },
                { provide: AutomatizacionService, useValue: mockAuto },
                MessageService,
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    it('renderiza consultas efectivas, equivalencias aplicadas y sugerencias en el resumen', () => {
        component.actualizarPrevisualizacion();
        fixture.detectChanges();

        const texto = fixture.nativeElement.textContent;
        expect(texto).toContain('Consultas efectivas: "soporte IT"');
        expect(texto).toContain('Equivalencias aplicadas:');
        expect(texto).toContain('Sugerencias disponibles (no enviadas):');
        expect(component.formatearConsultas(['"soporte IT"'])).toBe('"soporte IT"');
        expect(component.hayEquivalencias({ 'c#': 'c-sharp' })).toBeTrue();
        expect(component.hayEquivalencias({})).toBeFalse();
    });
});

describe('PanelControl — Revisión de fallos e interrupción por reinicio', () => {
    let component: PanelControl;
    let fixture: ComponentFixture<PanelControl>;
    let evalSpy: jasmine.SpyObj<EvaluacionService>;
    let autoSpy: jasmine.SpyObj<AutomatizacionService>;

    beforeEach(async () => {
        evalSpy = jasmine.createSpyObj('EvaluacionService', [
            'ejecutarEvaluacion', 'cancelarEvaluacion', 'obtenerProgreso', 'reintentarErrores'
        ]);
        autoSpy = jasmine.createSpyObj('AutomatizacionService', [
            'obtenerEstado', 'obtenerProgreso', 'iniciarCron', 'detenerCron', 'ejecutarCiclo'
        ]);
        autoSpy.obtenerHistorial = jasmine.createSpy().and.returnValue(of({ exito: true, datos: [] }));

        evalSpy.obtenerProgreso.and.returnValue(
            of({ exito: true, datos: { activo: false, evaluadas: 0, total: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } })
        );
        autoSpy.obtenerEstado.and.returnValue(
            of({ exito: true, datos: { activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null } })
        );
        autoSpy.obtenerProgreso.and.returnValue(
            of({ exito: true, datos: { activo: false, porcentaje: 0, pasos: [] } })
        );

        await TestBed.configureTestingModule({
            imports: [PanelControl],
            providers: [
                { provide: ScrapingService, useValue: { obtenerPrevisualizacion: () => of({ exito: true, datos: { plataformas: [] } }) } },
                { provide: EvaluacionService, useValue: evalSpy },
                { provide: AutomatizacionService, useValue: autoSpy },
                MessageService,
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    afterEach(() => {
        fixture.destroy();
    });

    it('Revisar fallos emite una intención sin ejecutar ni seguir una evaluación', fakeAsync(() => {
        const revisar = jasmine.createSpy('revisionFallosSolicitada');
        component.revisionFallosSolicitada.subscribe(revisar);
        evalSpy.obtenerProgreso.calls.reset();
        const boton = [...fixture.nativeElement.querySelectorAll('button')]
            .find((elemento: HTMLButtonElement) => elemento.textContent?.trim() === 'Revisar fallos');
        expect(boton).toBeDefined();

        boton?.click();
        tick(5000);

        expect(revisar).toHaveBeenCalledTimes(1);
        expect(evalSpy.reintentarErrores).not.toHaveBeenCalled();
        expect(evalSpy.ejecutarEvaluacion).not.toHaveBeenCalled();
        expect(evalSpy.obtenerProgreso).not.toHaveBeenCalled();
        expect(component.evaluando()).toBeFalse();
    }));

    it('interrupción de lote por reinicio muestra alerta sin quedar bloqueado como en curso', fakeAsync(() => {
        evalSpy.obtenerProgreso.and.returnValue(of({
            exito: true,
            datos: {
                activo: false,
                estado: 'error' as const,
                mensaje_error: 'La evaluación previa fue interrumpida por reinicio del servidor.',
                total: 10,
                evaluadas: 4,
                aprobadas: 2,
                rechazadas: 1,
                errores: 1,
                porcentaje: 40,
            }
        }));
        const mensajesSpy = spyOn((component as any).mensajes, 'add');

        (component as any).rehidratarEvaluacion();
        tick();
        fixture.detectChanges();

        expect(component.evaluando()).toBeFalse();
        expect(component.busquedaOcupada()).toBeFalse();
        expect(component.errorEvaluacion()).toContain('interrumpida por reinicio del servidor');
        expect(mensajesSpy).toHaveBeenCalledWith(jasmine.objectContaining({
            summary: 'Evaluación interrumpida',
            detail: 'La evaluación previa fue interrumpida por reinicio del servidor.',
        }));
        const alerta = fixture.nativeElement.querySelector('[role="alert"]');
        expect(alerta?.textContent).toContain('interrumpida por reinicio del servidor');
    }));

    it('botón "Revisar fallos" se habilita y deshabilita según el estado del panel', () => {
        const botonRevisar = [...fixture.nativeElement.querySelectorAll('button')]
            .find((elemento: HTMLButtonElement) => elemento.textContent?.trim() === 'Revisar fallos') as HTMLButtonElement;
        expect(botonRevisar).toBeTruthy();
        expect(botonRevisar.disabled).toBeFalse();

        // Cuando está evaluando, debe deshabilitarse
        component.evaluando.set(true);
        fixture.detectChanges();
        expect(botonRevisar.disabled).toBeTrue();

        component.evaluando.set(false);
        fixture.detectChanges();
        expect(botonRevisar.disabled).toBeFalse();

        // El dashboard puede bloquear la entrada durante una operación pendiente.
        fixture.componentRef.setInput('revisionFallosBloqueada', true);
        fixture.detectChanges();
        expect(botonRevisar.disabled).toBeTrue();

        fixture.componentRef.setInput('revisionFallosBloqueada', false);
        fixture.detectChanges();
        expect(botonRevisar.disabled).toBeFalse();

        // Cuando hay scraping en curso (busquedaOcupada)
        component.scrapeandoLinkedin.set(true);
        fixture.detectChanges();
        expect(botonRevisar.disabled).toBeTrue();

        component.scrapeandoLinkedin.set(false);
        fixture.detectChanges();
        expect(botonRevisar.disabled).toBeFalse();

        // En modo demo
        fixture.componentRef.setInput('modoDemo', true);
        fixture.detectChanges();
        expect(botonRevisar.disabled).toBeTrue();
    });

    it('detiene el polling de evaluación inmediatamente ante HTTP 401 y muestra alerta sin relanzar evaluación', fakeAsync(() => {
        evalSpy.obtenerProgreso.calls.reset();
        evalSpy.obtenerProgreso.and.returnValue(throwError(() => ({ status: 401, error: { error: 'Se requiere un token de autenticación' } })));
        component.evaluando.set(true);

        (component as any).iniciarPollingEvaluacion();
        tick(2000);
        fixture.detectChanges();

        expect((component as any).intervalIdPollingEval).toBeNull();
        expect(component.evaluando()).toBeFalse();
        expect(component.errorEvaluacion()).toContain('sesión expiró');
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(1);
        expect(evalSpy.ejecutarEvaluacion).not.toHaveBeenCalled();

        // Avanzar tiempo adicional no debe disparar nuevos ticks.
        tick(6000);
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(1);

        const alerta = fixture.nativeElement.querySelector('[role="alert"]');
        expect(alerta?.textContent).toContain('sesión expiró');
    }));

    it('detiene el polling de ciclo y cierra el overlay inmediatamente ante HTTP 401', fakeAsync(() => {
        const autoService = TestBed.inject(AutomatizacionService) as jasmine.SpyObj<AutomatizacionService>;
        autoService.obtenerProgreso.calls.reset();
        autoService.obtenerProgreso.and.returnValue(
            throwError(() => ({ status: 401, error: { error: 'Se requiere un token de autenticación' } }))
        );
        component.ejecutandoCiclo.set(true);
        component.mostrarOverlayCiclo.set(true);

        (component as any).iniciarPolling();
        tick(2000);
        fixture.detectChanges();

        expect((component as any).intervalIdPolling).toBeNull();
        expect(component.ejecutandoCiclo()).toBeFalse();
        expect(component.mostrarOverlayCiclo()).toBeFalse();
        expect(component.errorEvaluacion()).toContain('sesión expiró');
        expect(autoService.obtenerProgreso).toHaveBeenCalledTimes(1);

        tick(4000);
        expect(autoService.obtenerProgreso).toHaveBeenCalledTimes(1);
    }));

    it('muestra aviso no destructivo tras 3 cortes de red consecutivos en polling de evaluación y lo limpia al reconectar', fakeAsync(() => {
        let intentos = 0;
        evalSpy.obtenerProgreso.and.callFake(() => {
            intentos++;
            if (intentos <= 3) {
                return throwError(() => ({ status: 0, message: 'ERR_NETWORK_CHANGED' }));
            }
            return of({
                exito: true,
                datos: {
                    activo: true,
                    estado: 'activo' as const,
                    total: 6,
                    evaluadas: 3,
                    aprobadas: 2,
                    rechazadas: 1,
                    errores: 0,
                    porcentaje: 50,
                },
            });
        });

        component.evaluando.set(true);
        (component as any).iniciarPollingEvaluacion();

        tick(6000); // 3 ticks con error de red (status 0)
        fixture.detectChanges();

        expect(component.evaluando()).toBeTrue();
        expect((component as any).intervalIdPollingEval).not.toBeNull();
        expect((component as any).avisoRedEvaluacion()).toContain('Sin conexión temporal');

        tick(2000); // 4to tick recupera conexión
        fixture.detectChanges();

        expect((component as any).avisoRedEvaluacion()).toBeNull();
        expect(component.progresoEvaluacion()?.porcentaje).toBe(50);

        (component as any).detenerPollingEvaluacion();
    }));

    it('reintenta el primer GET de progreso de evaluación ante 0/503, retoma polling tras reconectar, tolera un segundo corte y cierra al completar sin POST', fakeAsync(() => {
        let llamada = 0;
        evalSpy.obtenerProgreso.calls.reset();
        evalSpy.ejecutarEvaluacion.calls.reset();
        evalSpy.obtenerProgreso.and.callFake(() => {
            llamada++;
            if (llamada === 1) return throwError(() => ({ status: 0, message: 'ERR_NETWORK_CHANGED' }));
            if (llamada === 2) return throwError(() => ({ status: 503, message: 'Service Unavailable' }));
            if (llamada === 3) {
                return of({
                    exito: true,
                    datos: {
                        activo: true,
                        estado: 'activo' as const,
                        total: 6,
                        evaluadas: 2,
                        aprobadas: 1,
                        rechazadas: 1,
                        errores: 0,
                        porcentaje: 33,
                    },
                });
            }
            if (llamada === 4) return throwError(() => ({ status: 503, message: 'Corte durante polling' }));
            return of({
                exito: true,
                datos: {
                    activo: false,
                    estado: 'completado' as const,
                    total: 6,
                    evaluadas: 6,
                    aprobadas: 4,
                    rechazadas: 2,
                    errores: 0,
                    porcentaje: 100,
                },
            });
        });

        (component as any).rehidratarEvaluacion();
        expect(component.evaluando()).toBeFalse();
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(1);

        // 1er reintento falla con 503 -> sigue reintentando acotadamente
        tick(2000);
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(2);
        expect(component.evaluando()).toBeFalse();

        // 2do reintento reconecta y encuentra lote activo -> activa evaluando e inicia polling
        tick(2000);
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(3);
        expect(component.evaluando()).toBeTrue();
        expect(component.progresoEvaluacion()?.porcentaje).toBe(33);
        expect((component as any).intervalIdPollingEval).not.toBeNull();

        // Primer tick del polling falla con 503 -> conserva resultado anterior y sigue consultando
        tick(2000);
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(4);
        expect(component.evaluando()).toBeTrue();
        expect(component.progresoEvaluacion()?.porcentaje).toBe(33);

        // Segundo tick del polling llega al estado terminal -> cierra polling y limpia
        tick(2000);
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(5);
        expect(component.evaluando()).toBeFalse();
        expect((component as any).intervalIdPollingEval).toBeNull();
        expect(evalSpy.ejecutarEvaluacion).not.toHaveBeenCalled();

        // Avanza el timeout de limpieza visual (1500ms) y comprueba que no salen más GETs
        tick(4000);
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(5);
        expect(evalSpy.ejecutarEvaluacion).not.toHaveBeenCalled();
    }));

    it('cancela reintentos pendientes de rehidratación al destruir el componente sin generar más GETs ni POSTs', fakeAsync(() => {
        const autoService = TestBed.inject(AutomatizacionService) as jasmine.SpyObj<AutomatizacionService>;
        evalSpy.obtenerProgreso.calls.reset();
        evalSpy.ejecutarEvaluacion.calls.reset();
        autoService.obtenerProgreso.calls.reset();
        autoService.ejecutarCiclo.calls.reset();

        evalSpy.obtenerProgreso.and.returnValue(throwError(() => ({ status: 503 })));
        autoService.obtenerProgreso.and.returnValue(throwError(() => ({ status: 0 })));

        (component as any).rehidratarEvaluacion();
        (component as any).rehidratarCiclo();
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(1);
        expect(autoService.obtenerProgreso).toHaveBeenCalledTimes(1);

        fixture.destroy();
        tick(10000);

        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(1);
        expect(autoService.obtenerProgreso).toHaveBeenCalledTimes(1);
        expect(evalSpy.ejecutarEvaluacion).not.toHaveBeenCalled();
        expect(autoService.ejecutarCiclo).not.toHaveBeenCalled();
    }));

    it('reintenta el primer GET de progreso de ciclo ante 503 y rehidrata overlay al reconectar sin lanzar POST', fakeAsync(() => {
        const autoService = TestBed.inject(AutomatizacionService) as jasmine.SpyObj<AutomatizacionService>;
        let llamada = 0;
        autoService.obtenerProgreso.calls.reset();
        autoService.ejecutarCiclo.calls.reset();
        autoService.obtenerProgreso.and.callFake(() => {
            llamada++;
            if (llamada === 1) return throwError(() => ({ status: 503 }));
            return of({
                exito: true,
                datos: {
                    activo: true,
                    porcentaje: 40,
                    pasos: [],
                },
            });
        });

        (component as any).rehidratarCiclo();
        expect(component.ejecutandoCiclo()).toBeFalse();
        expect(autoService.obtenerProgreso).toHaveBeenCalledTimes(1);

        tick(2000);
        expect(autoService.obtenerProgreso).toHaveBeenCalledTimes(2);
        expect(component.ejecutandoCiclo()).toBeTrue();
        expect(component.mostrarOverlayCiclo()).toBeTrue();
        expect(component.progresoCiclo()?.porcentaje).toBe(40);
        expect(autoService.ejecutarCiclo).not.toHaveBeenCalled();

        (component as any).detenerPolling();
    }));

    it('acota los reintentos de rehidratación al máximo configurado ante 503 persistente sin emitir POST', fakeAsync(() => {
        evalSpy.obtenerProgreso.calls.reset();
        evalSpy.ejecutarEvaluacion.calls.reset();
        evalSpy.obtenerProgreso.and.returnValue(throwError(() => ({ status: 503 })));

        (component as any).rehidratarEvaluacion();
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(1);

        // 3 reintentos acotados cada 2s (total 4 GETs); ticks adicionales no deben seguir consultando.
        tick(12000);
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(4);
        expect(component.evaluando()).toBeFalse();
        expect(evalSpy.ejecutarEvaluacion).not.toHaveBeenCalled();
    }));
});

describe('PanelControl — Tanda acotada Computrabajo (#170)', () => {
    let fixture: ComponentFixture<PanelControl>;
    let component: PanelControl;
    let scrapingSpy: jasmine.SpyObj<ScrapingService>;
    let autoSpy: jasmine.SpyObj<AutomatizacionService>;
    let evalSpy: jasmine.SpyObj<EvaluacionService>;

    beforeEach(async () => {
        localStorage.removeItem(CLAVE_TANDA_CIEGA_PENDIENTE);
        // En pruebas unitarias entrego el bloqueo de inmediato; las carreras reales se ejercitan en Playwright.
        spyOn(navigator.locks, 'request').and.callFake(<T>(_nombre: string, opciones: LockOptions | LockGrantedCallback<T>, callback?: LockGrantedCallback<T>) =>
            Promise.resolve((typeof opciones === 'function' ? opciones : callback!)({ name: CLAVE_TANDA_CIEGA_PENDIENTE, mode: 'exclusive' })));
        scrapingSpy = jasmine.createSpyObj<ScrapingService>('ScrapingService', ['obtenerPrevisualizacion']);
        scrapingSpy.obtenerPrevisualizacion.and.returnValue(of({
            exito: true,
            datos: {
                plataformas: [{
                    plataforma: 'computrabajo', nombre: 'Computrabajo', habilitada: true, ejecutable: true,
                    terminos: ['desarrollador junior'], ubicacion: ['Argentina'], ventanaDias: 30,
                    maxResultados: 50, filtros: {}, advertencias: [],
                    origen: { terminos: 'preferencias', ubicacion: 'fijo' },
                }],
            },
        }));
        autoSpy = jasmine.createSpyObj<AutomatizacionService>('AutomatizacionService', [
            'obtenerHistorial', 'obtenerEstado', 'obtenerProgreso',
            'ejecutarCiclo', 'iniciarCron', 'detenerCron',
            'ejecutarTandaAcotada', 'obtenerProgresoTandaAcotada',
            'obtenerCapturaCiegaTandaAcotada',
        ]);
        autoSpy.obtenerHistorial.and.returnValue(of({ exito: true, datos: [] }));
        autoSpy.obtenerEstado.and.returnValue(of({ exito: true, datos: { activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null } }));
        autoSpy.obtenerProgreso.and.returnValue(of({ exito: true, datos: { activo: false, porcentaje: 0, pasos: [] } }));

        evalSpy = jasmine.createSpyObj<EvaluacionService>('EvaluacionService', ['obtenerProgreso', 'ejecutarEvaluacion', 'cancelarEvaluacion', 'reintentarErrores']);
        evalSpy.obtenerProgreso.and.returnValue(of({ exito: true, datos: { activo: false, total: 0, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } }));

        await TestBed.configureTestingModule({
            imports: [PanelControl],
            providers: [
                { provide: ScrapingService, useValue: scrapingSpy },
                { provide: EvaluacionService, useValue: evalSpy },
                { provide: AutomatizacionService, useValue: autoSpy },
                provideNoopAnimations(),
                MessageService,
            ],
        }).compileComponents();

        fixture = TestBed.createComponent(PanelControl);
        component = fixture.componentInstance;
        fixture.detectChanges();
    });

    afterEach(() => {
        localStorage.removeItem(CLAVE_TANDA_CIEGA_PENDIENTE);
    });

    it('ejecuta la tanda acotada, muestra progreso de IA y presenta el resumen conciliado sin disparar ciclo global ni cron', fakeAsync(() => {
        const completada = jasmine.createSpy('completada');
        component.accionCompletada.subscribe(completada);

        const inicial: ProgresoTandaAcotada = {
            tandaId: 'tanda-170', activo: true, estado: 'en_curso', porcentaje: 10,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'procesando', cantidad: 0 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'pendiente', cantidad: 0 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'pendiente', cantidad: 0 },
            ],
            extraccion: { fuente: 'computrabajo', consulta: 'desarrollador junior', ubicacion: 'Argentina', peticiones: 0, recibidasCrudas: 0, elegibles: 0, descartadasIdioma: 0, duplicadasIntraRun: 0 },
            guardado: null, evaluacion: null,
            limites: { maxOfertasNuevas: 5, maxSolicitudesHttpIa: 5, maxDuracionMs: 600000, maxPresupuestoUsd: 0.25, solicitudesHttpUsadas: 0, duracionMs: 10, costoReservadoNanoUsd: 0, costoReservadoUsd: 0, costoUsoEstimadoNanoUsd: 0, costoUsoEstimadoUsd: 0, modeloEfectivo: 'deepseek-flash', motivoCorte: null },
            error: null,
        };
        const enEvaluacion: ProgresoTandaAcotada = {
            ...inicial, porcentaje: 75,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'completada', cantidad: 5 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'completada', cantidad: 4 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'procesando', cantidad: 2 },
            ],
            evaluacion: { estado: 'activo', total: 4, procesadas: 2, evaluadas: 2, porcentaje: 50, idsEvaluados: [101, 102, 103, 104] },
            limites: { ...inicial.limites!, solicitudesHttpUsadas: 2, costoReservadoUsd: 0.02 },
        };
        const finalizada: ProgresoTandaAcotada = {
            ...enEvaluacion, activo: false, estado: 'parcial', porcentaje: 100,
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 1, historicasActualizadas: 0, insertadas: 4, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [101, 102, 103, 104] },
            evaluacion: { estado: 'error', loteId: 31, cierreLoteConfirmado: false, total: 4, procesadas: 4, evaluadas: 3, porcentaje: 100, idsEvaluados: [101, 102, 103, 104], aprobadas: 1, rechazadas: 1, por_confirmar: 1, errores_tecnicos: 1, no_procesadas_por_corte: 0 },
            limites: { ...inicial.limites!, solicitudesHttpUsadas: 3, costoReservadoUsd: 0.03, costoUsoEstimadoUsd: 0.001, motivoCierre: 'completada_con_errores' },
        };

        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicial }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValues(
            of({ exito: true, datos: enEvaluacion }),
            of({ exito: true, datos: { ...enEvaluacion, estado: 'esperando_confirmacion_guardado' } }),
            of({ exito: true, datos: finalizada }),
        );

        component.ejecutarTandaAcotada();
        fixture.detectChanges();
        expect(component.ejecutandoTandaAcotada()).toBeTrue();
        expect(component.mostrarOverlayTandaAcotada()).toBeTrue();

        tick(400);
        fixture.detectChanges();
        const textoOverlay = (fixture.nativeElement as HTMLElement).textContent || '';
        expect(textoOverlay).toContain('Evaluación IA · 2 de 4 ofertas procesadas (50 %)');
        expect(textoOverlay).toContain('Solicitudes HTTP IA: 2/5');

        tick(1500);
        fixture.detectChanges();
        const espera = (fixture.nativeElement as HTMLElement).querySelector('dialog:modal[aria-label="Tanda acotada Computrabajo en progreso"]');
        expect(espera?.textContent).toContain('Esperando confirmación de guardado');
        expect(component.ejecutandoTandaAcotada()).toBeTrue();
        component.ejecutarTandaAcotada();
        expect(autoSpy.ejecutarTandaAcotada).toHaveBeenCalledTimes(1);
        expect(completada).not.toHaveBeenCalled();

        tick(1500);
        fixture.detectChanges();
        expect(component.ejecutandoTandaAcotada()).toBeFalse();
        expect(component.mostrarOverlayTandaAcotada()).toBeFalse();
        // Antes de revelar resultados, el resumen mantiene el cierre ciego y no refresca aún el tablero.
        const resumenCiego = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')?.textContent || '';
        expect(resumenCiego).toContain('4 alta(s) confirmada(s)');
        expect(resumenCiego).toContain('1 duplicada(s) omitida(s) sin tocar históricos');
        expect(resumenCiego).toContain('resultados laborales ocultos para etiquetado ciego');
        expect(resumenCiego).not.toContain('aprobada(s)');
        expect(resumenCiego).not.toContain('rechazada(s)');
        expect(resumenCiego).not.toContain('por confirmar');
        expect(resumenCiego).toContain('3/5 HTTP');
        expect(resumenCiego).toContain('No se confirmó el cierre persistente del lote de evaluación.');
        expect(completada).not.toHaveBeenCalled();

        // Al revelar explícitamente, muestra el balance completo de #175 y refresca el tablero una sola vez.
        const btnRevelar = (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button[aria-label="Revelar resultados de la tanda acotada y actualizar tablero"]');
        expect(btnRevelar).not.toBeNull();
        btnRevelar!.click();
        fixture.detectChanges();
        const resumen = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')?.textContent || '';
        expect(resumen).toContain('4 alta(s) confirmada(s) (IDs: 101, 102, 103, 104)');
        expect(resumen).toContain('1 duplicada(s) omitida(s) sin tocar históricos');
        expect(resumen).toContain('1 aprobada(s) · 1 rechazada(s) · 1 error(es) técnico(s)');
        expect(resumen).toContain('3/5 HTTP');
        expect(resumen).toContain('No se confirmó el cierre persistente del lote de evaluación.');
        expect(completada).toHaveBeenCalledTimes(1);
        expect(autoSpy.ejecutarCiclo).not.toHaveBeenCalled();
        expect(autoSpy.iniciarCron).not.toHaveBeenCalled();
    }));

    it('emite toast de éxito al completar sin cortes ni errores (motivoCorte null)', fakeAsync(() => {
        const mensajesSpy = spyOn((component as any).mensajes, 'add');
        const inicial: ProgresoTandaAcotada = {
            tandaId: 'tanda-ok', activo: true, estado: 'en_curso', porcentaje: 20,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'procesando', cantidad: 0 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'pendiente', cantidad: 0 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'pendiente', cantidad: 0 },
            ],
            extraccion: { fuente: 'computrabajo', consulta: 'desarrollador junior', ubicacion: 'Argentina', peticiones: 1, recibidasCrudas: 1, elegibles: 1, descartadasIdioma: 0, duplicadasIntraRun: 0 },
            guardado: null, evaluacion: null,
            limites: { maxOfertasNuevas: 5, maxSolicitudesHttpIa: 5, maxDuracionMs: 600000, maxPresupuestoUsd: 0.25, solicitudesHttpUsadas: 0, duracionMs: 10, costoReservadoNanoUsd: 0, costoReservadoUsd: 0, costoUsoEstimadoNanoUsd: 0, costoUsoEstimadoUsd: 0, modeloEfectivo: 'deepseek-flash', motivoCorte: null },
            error: null,
        };
        const completada: ProgresoTandaAcotada = {
            ...inicial, activo: false, estado: 'completada', porcentaje: 100,
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 1, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [201] },
            evaluacion: { estado: 'completado', total: 1, procesadas: 1, evaluadas: 1, porcentaje: 100, idsEvaluados: [201], aprobadas: 1, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, no_procesadas_por_corte: 0 },
            limites: { ...inicial.limites!, solicitudesHttpUsadas: 1, costoReservadoUsd: 0.01, costoUsoEstimadoUsd: 0.0004, motivoCorte: null, motivoCierre: 'completada' },
        };

        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicial }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: completada }));

        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();

        expect(mensajesSpy).toHaveBeenCalledWith(jasmine.objectContaining({
            severity: 'success',
            summary: 'Tanda acotada completada',
        }));
    }));

    it('informa errores parciales de guardado en el resumen y en el toast de error', fakeAsync(() => {
        const mensajesSpy = spyOn((component as any).mensajes, 'add');
        const inicial: ProgresoTandaAcotada = {
            tandaId: 'tanda-guardado-parcial', activo: true, estado: 'en_curso', porcentaje: 20,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'completada', cantidad: 2 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'procesando', cantidad: 0 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'pendiente', cantidad: 0 },
            ],
            extraccion: { fuente: 'computrabajo', consulta: 'desarrollador junior', ubicacion: 'Argentina', peticiones: 1, recibidasCrudas: 2, elegibles: 2, descartadasIdioma: 0, duplicadasIntraRun: 0 },
            guardado: null, evaluacion: null,
            limites: { maxOfertasNuevas: 5, maxSolicitudesHttpIa: 5, maxDuracionMs: 600000, maxPresupuestoUsd: 0.25, solicitudesHttpUsadas: 0, duracionMs: 10, costoReservadoNanoUsd: 0, costoReservadoUsd: 0, costoUsoEstimadoNanoUsd: 0, costoUsoEstimadoUsd: 0, modeloEfectivo: 'deepseek-flash', motivoCorte: null },
            error: null,
        };
        const parcial: ProgresoTandaAcotada = {
            ...inicial, activo: false, estado: 'parcial', porcentaje: 100,
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 1, omitidasPorTope: 0, erroresGuardado: 1, idsInsertados: [202] },
            evaluacion: { estado: 'completado', total: 1, procesadas: 1, evaluadas: 1, porcentaje: 100, idsEvaluados: [202], aprobadas: 1, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, no_procesadas_por_corte: 0 },
            limites: { ...inicial.limites!, solicitudesHttpUsadas: 1, costoReservadoUsd: 0.01, costoUsoEstimadoUsd: 0.0004, motivoCorte: null, motivoCierre: 'completada_con_errores' },
        };

        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicial }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: parcial }));

        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();

        const resumen = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')?.textContent || '';
        expect(resumen).toContain('1 error(es) de guardado.');
        expect(mensajesSpy).toHaveBeenCalledWith(jasmine.objectContaining({
            severity: 'error',
            summary: 'Tanda acotada con errores',
            detail: jasmine.stringContaining('Errores de guardado: 1'),
        }));
    }));

    it('informa cancelación de evaluación en el resumen y toast de advertencia sin confundirla con éxito ni corte por límite', fakeAsync(() => {
        const mensajesSpy = spyOn((component as any).mensajes, 'add');
        const inicial: ProgresoTandaAcotada = {
            tandaId: 'tanda-cancelada', activo: true, estado: 'en_curso', porcentaje: 55,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'completada', cantidad: 2 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'completada', cantidad: 2 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'procesando', cantidad: 1 },
            ],
            extraccion: { fuente: 'computrabajo', consulta: 'desarrollador junior', ubicacion: 'Argentina', peticiones: 1, recibidasCrudas: 2, elegibles: 2, descartadasIdioma: 0, duplicadasIntraRun: 0 },
            guardado: null, evaluacion: null,
            limites: { maxOfertasNuevas: 5, maxSolicitudesHttpIa: 5, maxDuracionMs: 600000, maxPresupuestoUsd: 0.25, solicitudesHttpUsadas: 1, duracionMs: 10, costoReservadoNanoUsd: 0, costoReservadoUsd: 0.01, costoUsoEstimadoNanoUsd: 0, costoUsoEstimadoUsd: 0.0004, modeloEfectivo: 'deepseek-flash', motivoCorte: null },
            error: null,
        };
        const cancelada: ProgresoTandaAcotada = {
            ...inicial, activo: false, estado: 'cancelada', porcentaje: 100,
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 2, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [301, 302] },
            evaluacion: { estado: 'cancelado', total: 2, procesadas: 1, evaluadas: 1, porcentaje: 50, idsEvaluados: [301, 302], aprobadas: 1, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, no_procesadas_por_corte: 0, no_procesadas_por_cancelacion: 1 },
            limites: { ...inicial.limites!, motivoCorte: null, motivoCierre: 'cancelada' },
        };

        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicial }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: cancelada }));

        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();

        const resumen = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')?.textContent || '';
        expect(resumen).toContain('1 pendiente(s) por cancelación.');
        expect(resumen).not.toContain('pendiente(s) por corte');
        expect(mensajesSpy).toHaveBeenCalledWith(jasmine.objectContaining({
            severity: 'warn',
            summary: 'Tanda acotada cancelada',
        }));
    }));

    it('informa evaluaciones supersedidas como tanda parcial (warn) sin mostrar éxito completo', fakeAsync(() => {
        const mensajesSpy = spyOn((component as any).mensajes, 'add');
        const inicial: ProgresoTandaAcotada = {
            tandaId: 'tanda-supersedida', activo: true, estado: 'en_curso', porcentaje: 55,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'completada', cantidad: 1 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'completada', cantidad: 1 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'procesando', cantidad: 0 },
            ],
            extraccion: { fuente: 'computrabajo', consulta: 'desarrollador junior', ubicacion: 'Argentina', peticiones: 1, recibidasCrudas: 1, elegibles: 1, descartadasIdioma: 0, duplicadasIntraRun: 0 },
            guardado: null, evaluacion: null,
            limites: { maxOfertasNuevas: 5, maxSolicitudesHttpIa: 5, maxDuracionMs: 600000, maxPresupuestoUsd: 0.25, solicitudesHttpUsadas: 1, duracionMs: 10, costoReservadoNanoUsd: 0, costoReservadoUsd: 0.01, costoUsoEstimadoNanoUsd: 0, costoUsoEstimadoUsd: 0.0004, modeloEfectivo: 'deepseek-flash', motivoCorte: null },
            error: null,
        };
        const parcialSupersedida: ProgresoTandaAcotada = {
            ...inicial, activo: false, estado: 'parcial', porcentaje: 100,
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 1, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [401] },
            evaluacion: { estado: 'parcial', total: 1, procesadas: 1, evaluadas: 0, porcentaje: 100, idsEvaluados: [401], aprobadas: 0, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, supersedidas: 1, no_procesadas_por_corte: 0, no_procesadas_por_cancelacion: 0 },
            limites: { ...inicial.limites!, motivoCorte: null, motivoCierre: 'completada_con_supersedidas' },
        };

        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicial }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: parcialSupersedida }));

        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();

        const resumen = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')?.textContent || '';
        expect(resumen).toContain('1 supersedida(s) pendiente(s).');
        expect(mensajesSpy).toHaveBeenCalledWith(jasmine.objectContaining({
            severity: 'warn',
            summary: 'Tanda acotada parcial',
            detail: jasmine.stringContaining('Supersedidas (pendientes): 1'),
        }));
    }));

    it('informa ofertas sin evaluar en el resumen y emite toast parcial sin tratarlas como éxito ni error', fakeAsync(() => {
        const mensajesSpy = spyOn((component as any).mensajes, 'add');
        const inicial: ProgresoTandaAcotada = {
            tandaId: 'tanda-sin-desc', activo: true, estado: 'en_curso', porcentaje: 55,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'completada', cantidad: 1 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'completada', cantidad: 1 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'procesando', cantidad: 0 },
            ],
            extraccion: { fuente: 'computrabajo', consulta: 'desarrollador junior', ubicacion: 'Argentina', peticiones: 1, recibidasCrudas: 1, elegibles: 1, descartadasIdioma: 0, duplicadasIntraRun: 0 },
            guardado: null, evaluacion: null,
            limites: { maxOfertasNuevas: 5, maxSolicitudesHttpIa: 5, maxDuracionMs: 600000, maxPresupuestoUsd: 0.25, solicitudesHttpUsadas: 0, duracionMs: 10, costoReservadoNanoUsd: 0, costoReservadoUsd: 0, costoUsoEstimadoNanoUsd: 0, costoUsoEstimadoUsd: 0, modeloEfectivo: 'deepseek-flash', motivoCorte: null },
            error: null,
        };
        const parcialSinEvaluar: ProgresoTandaAcotada = {
            ...inicial, activo: false, estado: 'parcial', porcentaje: 100,
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 1, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [501] },
            evaluacion: { estado: 'parcial', total: 1, procesadas: 1, evaluadas: 0, porcentaje: 100, idsEvaluados: [501], aprobadas: 0, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, supersedidas: 0, sin_evaluar: 1, no_procesadas_por_corte: 0, no_procesadas_por_cancelacion: 0 },
            limites: { ...inicial.limites!, motivoCorte: null, motivoCierre: 'completada_con_sin_evaluar' },
        };

        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicial }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: parcialSinEvaluar }));

        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();

        const resumen = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')?.textContent || '';
        expect(resumen).toContain('1 sin evaluar.');
        expect(mensajesSpy).toHaveBeenCalledWith(jasmine.objectContaining({
            severity: 'warn',
            summary: 'Tanda acotada parcial',
            detail: jasmine.stringContaining('Sin evaluar: 1'),
        }));
    }));

    it('rechaza progreso con tandaId nulo (reinicio del servidor) y comunica pérdida de resultado en vez de éxito', fakeAsync(() => {
        const mensajesSpy = spyOn((component as any).mensajes, 'add');
        const completada = jasmine.createSpy('completada');
        component.accionCompletada.subscribe(completada);

        const inicial: ProgresoTandaAcotada = {
            tandaId: 'tanda-reinicio', activo: true, estado: 'en_curso', porcentaje: 20,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'procesando', cantidad: 0 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'pendiente', cantidad: 0 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'pendiente', cantidad: 0 },
            ],
            extraccion: null, guardado: null, evaluacion: null, limites: null, error: null,
        };
        const reiniciado: ProgresoTandaAcotada = {
            tandaId: null, activo: false, estado: 'inactivo', porcentaje: 0,
            pasos: [], extraccion: null, guardado: null, evaluacion: null, limites: null, error: null,
        };

        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicial }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: reiniciado }));

        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();

        expect(component.ejecutandoTandaAcotada()).toBeFalse();
        expect(component.mostrarOverlayTandaAcotada()).toBeFalse();
        expect(component.progresoTandaAcotada()).toBeNull();
        expect(component.errorTandaAcotada()).toContain('reinicio del servidor');
        expect((fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')).toBeNull();
        expect(mensajesSpy).toHaveBeenCalledWith(jasmine.objectContaining({
            severity: 'error',
            summary: 'Resultado de tanda no verificable',
        }));
        expect(completada).not.toHaveBeenCalled();
    }));

    it('W3/W5/W6: muestra balance cerrado, bloquea nuevo inicio mientras concilia, descarta GET tardíos de otra tanda y recupera sólo por GET', fakeAsync(() => {
        const mensajesSpy = spyOn((component as any).mensajes, 'add');

        // 1. Primera tanda finaliza con balance cerrado parcial (loteId, procesadas vs evaluadas, detenidas, inciertas, pendiente por error y uso desconocido).
        const inicial1: ProgresoTandaAcotada = {
            tandaId: 'tanda-uno', activo: true, estado: 'en_curso', porcentaje: 20,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'completada', cantidad: 4 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'completada', cantidad: 2 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'procesando', cantidad: 0 },
            ],
            extraccion: null, guardado: null, evaluacion: null, limites: null, error: null,
        };
        const final1: ProgresoTandaAcotada = {
            ...inicial1, activo: false, estado: 'error', porcentaje: 100,
            guardado: {
                modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0,
                insertadas: 2, omitidasPorTope: 0, omitidasPorDetencion: 1, erroresGuardado: 1,
                pendientesConciliar: [{ indice: 2, titulo: 'Incierta', url: 'https://example.invalid/inc', motivo: 'escritura_incierta_o_error' }],
                idsInsertados: [601, 602],
            },
            evaluacion: {
                loteId: 42, estado: 'error', total: 2, procesadas: 1, evaluadas: 1, porcentaje: 50,
                idsProcesados: [601], idsEvaluados: [601],
                aprobadas: 1, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0,
                no_procesadas_por_corte: 0, no_procesadas_por_cancelacion: 0, no_procesadas_por_error: 1,
            },
            limites: {
                maxOfertasNuevas: 5, maxSolicitudesHttpIa: 5, maxDuracionMs: 600000, maxPresupuestoUsd: 0.25,
                solicitudesHttpUsadas: 1, duracionMs: 20, costoReservadoNanoUsd: 10_000_000, costoReservadoUsd: 0.01,
                costoUsoEstimadoNanoUsd: null, costoUsoEstimadoUsd: null, intentosSinUso: 1, estadoCostoUso: 'desconocido',
                modeloEfectivo: 'deepseek-flash', motivoCorte: null, motivoCierre: 'error_inesperado',
            },
            error: 'Fallo SQL en 2do UPDATE',
        };

        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicial1 }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: final1 }));

        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();
        component.revelarResultadosTandaAcotada();
        fixture.detectChanges();
        const resumen1 = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')?.textContent || '';
        expect(resumen1).toContain('2 alta(s) confirmada(s) (IDs: 601, 602)');
        expect(resumen1).toContain('1 detenida(s) sin intentar');
        expect(resumen1).toContain('1 escritura(s) incierta(s) pendiente(s) de conciliar');
        expect(resumen1).toContain('Evaluación IA (Lote: #42): procesadas 1/2 (IDs procesados: 601) · evaluadas 1 (IDs evaluados: 601)');
        expect(resumen1).toContain('1 pendiente(s) por error');
        expect(resumen1).toContain('Uso estimado: costo no verificable (sin usage en 1 intento(s))');

        // 1b. Modelo divergente informa «costo no verificable (modelo divergente)» en vez de atribuirlo a falta de usage.
        const finalDivergente: ProgresoTandaAcotada = {
            ...final1,
            tandaId: 'tanda-div',
            estado: 'cortada',
            error: null,
            guardado: {
                modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0,
                insertadas: 2, omitidasPorTope: 0, omitidasPorDetencion: 1, erroresGuardado: 0,
                pendientesConciliar: [],
                idsInsertados: [701, 702],
            },
            evaluacion: {
                loteId: null, estado: 'omitida', total: 2, procesadas: 0, evaluadas: 0, porcentaje: 0,
                idsProcesados: [], idsEvaluados: [],
                aprobadas: 0, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0,
                no_procesadas_por_corte: 2, no_procesadas_por_cancelacion: 0, no_procesadas_por_error: 0,
            },
            limites: {
                ...final1.limites!,
                intentosModeloDivergente: 1,
                motivoCorte: 'modelo_divergente',
                motivoCierre: 'modelo_divergente',
            },
        };
        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: { ...inicial1, tandaId: 'tanda-div' } }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: finalDivergente }));
        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();
        component.revelarResultadosTandaAcotada();
        fixture.detectChanges();
        const resumenDiv = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')?.textContent || '';
        expect(resumenDiv).toContain('2 alta(s) confirmada(s) (IDs: 701, 702)');
        expect(resumenDiv).not.toContain('escritura(s) incierta(s)');
        expect(resumenDiv).toContain('2 pendiente(s) por corte');
        expect(resumenDiv).toContain('Uso estimado: costo no verificable (modelo divergente)');

        // 1c. Timeout individual de escritura con alta confirmada tarde reconciliada -> 2 altas confirmadas, 0 inciertas, 2 pendientes por error y cierre timeout_escritura.
        const finalTimeoutIndiv: ProgresoTandaAcotada = {
            ...finalDivergente,
            tandaId: 'tanda-timeout-indiv',
            estado: 'error',
            error: 'El guardado se detuvo por timeout individual de escritura en BD; no se enviaron solicitudes a DeepSeek.',
            evaluacion: {
                loteId: null, estado: 'omitida', total: 2, procesadas: 0, evaluadas: 0, porcentaje: 0,
                idsProcesados: [], idsEvaluados: [],
                aprobadas: 0, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0,
                no_procesadas_por_corte: 0, no_procesadas_por_cancelacion: 0, no_procesadas_por_error: 2,
            },
            limites: {
                ...final1.limites!,
                solicitudesHttpUsadas: 0,
                costoReservadoNanoUsd: 0,
                costoReservadoUsd: 0,
                costoUsoEstimadoNanoUsd: 0,
                costoUsoEstimadoUsd: 0,
                intentosSinUso: 0,
                intentosModeloDivergente: 0,
                estadoCostoUso: 'sin_consumo',
                motivoCorte: null,
                motivoCierre: 'timeout_escritura',
            },
        };
        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: { ...inicial1, tandaId: 'tanda-timeout-indiv' } }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: finalTimeoutIndiv }));
        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();
        component.revelarResultadosTandaAcotada();
        fixture.detectChanges();
        const resumenTimeout = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')?.textContent || '';
        expect(resumenTimeout).toContain('2 alta(s) confirmada(s) (IDs: 701, 702)');
        expect(resumenTimeout).toContain('1 detenida(s) sin intentar');
        expect(resumenTimeout).not.toContain('escritura(s) incierta(s)');
        expect(resumenTimeout).toContain('2 pendiente(s) por error');
        expect(resumenTimeout).not.toContain('pendiente(s) por corte');
        expect(resumenTimeout).toContain('Cierre: timeout_escritura');

        // 1d. Cruce de plazos (individual vencido y luego plazo global 600 s vencido antes de confirmar) -> siempre refleja corte global en panel y toast.
        const finalCruceGlobal: ProgresoTandaAcotada = {
            ...finalTimeoutIndiv,
            tandaId: 'tanda-cruce-global',
            estado: 'cortada',
            error: null,
            evaluacion: {
                ...finalTimeoutIndiv.evaluacion!,
                no_procesadas_por_corte: 2,
                no_procesadas_por_error: 0,
            },
            limites: {
                ...finalTimeoutIndiv.limites!,
                motivoCorte: 'tiempo_agotado',
                motivoCierre: 'tiempo_agotado',
            },
        };
        mensajesSpy.calls.reset();
        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: { ...inicial1, tandaId: 'tanda-cruce-global' } }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: finalCruceGlobal }));
        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();
        component.revelarResultadosTandaAcotada();
        fixture.detectChanges();
        const resumenCruce = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')?.textContent || '';
        expect(resumenCruce).toContain('Tanda acotada Computrabajo (cortada)');
        expect(resumenCruce).toContain('2 alta(s) confirmada(s) (IDs: 701, 702)');
        expect(resumenCruce).toContain('1 detenida(s) sin intentar');
        expect(resumenCruce).not.toContain('escritura(s) incierta(s)');
        expect(resumenCruce).toContain('2 pendiente(s) por corte');
        expect(resumenCruce).not.toContain('pendiente(s) por error');
        expect(resumenCruce).toContain('Cierre: tiempo_agotado');
        expect(mensajesSpy).toHaveBeenCalledWith(jasmine.objectContaining({
            severity: 'warn',
            summary: 'Tanda acotada detenida por límite',
        }));

        // 2. Nuevo inicio recibe 409 con tandaId activo: limpia el resumen previo, bloquea nuevo inicio mientras concilia y usa GET diferido.
        autoSpy.ejecutarTandaAcotada.and.returnValue(throwError(() => ({ status: 409, error: { error: 'Ya hay una tanda en curso.', tandaId: 'tanda-dos' } })));
        component.ejecutarTandaAcotada();
        fixture.detectChanges();
        const botonTanda = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Ejecutar tanda acotada de Computrabajo (hasta 5 ofertas nuevas)"]') as HTMLButtonElement;
        expect(component.progresoTandaAcotada()).toBeNull();
        expect((fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')).toBeNull();
        expect(component.reconsultaTandaAcotada()).toBe('disponible');
        expect(component.tandaPendienteConciliar()).toBeTrue();
        expect(botonTanda.disabled).toBeTrue();

        // Intentar iniciar otra tanda con conciliación pendiente no dispara POST.
        const postsTras409 = autoSpy.ejecutarTandaAcotada.calls.count();
        component.ejecutarTandaAcotada();
        expect(autoSpy.ejecutarTandaAcotada.calls.count()).toBe(postsTras409);

        // Conciliación manual diferida (GET en vuelo): sigue bloqueando nuevo inicio hasta resolver.
        const getDiferido409 = new Subject<RespuestaApi<ProgresoTandaAcotada>>();
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(getDiferido409.asObservable());
        component.consultarEstadoTandaAcotada();
        fixture.detectChanges();
        expect(component.reconsultaTandaAcotada()).toBe('consultando');
        expect(botonTanda.disabled).toBeTrue();
        component.ejecutarTandaAcotada();
        expect(autoSpy.ejecutarTandaAcotada.calls.count()).toBe(postsTras409);

        getDiferido409.next({ exito: true, datos: { ...final1, tandaId: 'tanda-dos', estado: 'completada', error: null } });
        getDiferido409.complete();
        fixture.detectChanges();
        expect(component.reconsultaTandaAcotada()).toBeNull();
        // Mientras tanda-dos siga sin revelar en modo ciego, el botón de inicio permanece bloqueado (#171).
        expect(botonTanda.disabled).toBeTrue();
        component.revelarResultadosTandaAcotada();
        fixture.detectChanges();
        expect(botonTanda.disabled).toBeFalse();

        // 3. Inicio de tanda-tres con 5 fallos 503 seguidos en polling -> corta overlay, bloquea nuevo inicio y recupera sólo por GET diferido.
        const inicial3: ProgresoTandaAcotada = { ...inicial1, tandaId: 'tanda-tres' };
        const final3: ProgresoTandaAcotada = { ...final1, tandaId: 'tanda-tres', estado: 'completada', error: null };
        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicial3 }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(throwError(() => ({ status: 503 })));
        const postsAntes3 = autoSpy.ejecutarTandaAcotada.calls.count();

        component.ejecutarTandaAcotada();
        tick(400); // 1er fallo 503
        for (let i = 0; i < 4; i++) tick(1500); // 2do..5to fallos 503
        fixture.detectChanges();

        expect(component.ejecutandoTandaAcotada()).toBeFalse();
        expect(component.mostrarOverlayTandaAcotada()).toBeFalse();
        expect(component.reconsultaTandaAcotada()).toBe('disponible');
        expect(botonTanda.disabled).toBeTrue();
        expect(component.errorTandaAcotada()).toContain('Consultar estado de tanda acotada');
        expect(mensajesSpy).toHaveBeenCalledWith(jasmine.objectContaining({
            severity: 'error',
            summary: 'Seguimiento de tanda interrumpido',
        }));

        // Reconsulta manual diferida (GET) resuelve sin repetir POST.
        const getDiferido3 = new Subject<RespuestaApi<ProgresoTandaAcotada>>();
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(getDiferido3.asObservable());
        component.consultarEstadoTandaAcotada();
        expect(component.reconsultaTandaAcotada()).toBe('consultando');
        getDiferido3.next({ exito: true, datos: final3 });
        getDiferido3.complete();
        fixture.detectChanges();

        expect(autoSpy.ejecutarTandaAcotada.calls.count()).toBe(postsAntes3 + 1);
        expect(component.reconsultaTandaAcotada()).toBeNull();
        expect(component.progresoTandaAcotada()?.tandaId).toBe('tanda-tres');
        expect((fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')).not.toBeNull();

        // 4. Defensa contra lectura tardía: si un GET de una tanda anterior llega cuando ya corre tanda-cuatro, se descarta sin alterar la vigente.
        const getTardioA = new Subject<RespuestaApi<ProgresoTandaAcotada>>();
        const inicial4: ProgresoTandaAcotada = { ...inicial1, tandaId: 'tanda-cuatro' };
        const polling4 = new Subject<RespuestaApi<ProgresoTandaAcotada>>();

        // Simulamos un GET en vuelo de tanda-tres que por algún motivo no se cancelara en capa de red
        // y emite cuando ya inició tanda-cuatro.
        (component as any).tandaIdActual = 'tanda-tres';
        component.reconsultaTandaAcotada.set('disponible');
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(getTardioA.asObservable());
        component.consultarEstadoTandaAcotada();
        expect(component.reconsultaTandaAcotada()).toBe('consultando');

        // Habilitamos inicio de tanda-cuatro (revelando tanda-tres antes y simulando cambio de secuencia) y verificamos que un evento tardío no tumba tanda-cuatro.
        const subPrevia = (component as any).subConsultaTanda;
        (component as any).subConsultaTanda = null; // Dejamos deliberadamente la suscripción viva para probar el filtro de secuencia/origen.
        component.revelarResultadosTandaAcotada();
        component.reconsultaTandaAcotada.set(null);
        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicial4 }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(polling4.asObservable());
        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();
        expect(component.ejecutandoTandaAcotada()).toBeTrue();
        expect(component.mostrarOverlayTandaAcotada()).toBeTrue();
        expect(component.progresoTandaAcotada()?.tandaId).toBe('tanda-cuatro');

        // Emite el GET tardío de tanda-tres: DEBE descartarse silenciosamente sin frenar tanda-cuatro.
        getTardioA.next({ exito: true, datos: { ...final3, tandaId: 'tanda-tres' } });
        getTardioA.complete();
        subPrevia?.unsubscribe();
        fixture.detectChanges();

        expect(component.ejecutandoTandaAcotada()).toBeTrue();
        expect(component.mostrarOverlayTandaAcotada()).toBeTrue();
        expect(component.progresoTandaAcotada()?.tandaId).toBe('tanda-cuatro');
        expect(component.errorTandaAcotada()).toBeNull();

        // Cerramos tanda-cuatro limpiamente.
        polling4.next({ exito: true, datos: { ...final1, tandaId: 'tanda-cuatro', estado: 'completada', error: null } });
        polling4.complete();
        fixture.detectChanges();
        expect(component.ejecutandoTandaAcotada()).toBeFalse();
        expect(component.progresoTandaAcotada()?.tandaId).toBe('tanda-cuatro');
    }));

    it('muestra error claro ante 409 de concurrencia sin iniciar polling', () => {
        autoSpy.ejecutarTandaAcotada.and.returnValue(throwError(() => ({ status: 409, error: { error: 'Ya hay una tanda acotada en curso.' } })));
        component.ejecutarTandaAcotada();
        fixture.detectChanges();
        expect(component.ejecutandoTandaAcotada()).toBeFalse();
        expect(component.errorTandaAcotada()).toContain('Ya hay una tanda acotada en curso.');
        expect(autoSpy.obtenerProgresoTandaAcotada).not.toHaveBeenCalled();
    });

    it('oculta el botón de scraping individual de Jooble y expone el botón «Tanda Computrabajo (≤5)»', () => {
        const raiz = fixture.nativeElement as HTMLElement;
        expect(raiz.querySelector('[aria-label="Scrapear Jooble"]')).toBeNull();
        const botonTanda = raiz.querySelector<HTMLButtonElement>('[aria-label="Ejecutar tanda acotada de Computrabajo (hasta 5 ofertas nuevas)"]');
        expect(botonTanda).not.toBeNull();
        expect(botonTanda!.textContent).toContain('Tanda Computrabajo (≤5)');
        expect(component.opcionesPlataforma.some(o => o.value === 'jooble')).toBeFalse();
    });

    it('Codex P2: permite iniciar tanda acotada si hay al menos un término válido en consultasEfectivas (preferencias mixtas) sin relajar scraping general', () => {
        scrapingSpy.obtenerPrevisualizacion.and.returnValue(of({
            exito: true,
            datos: {
                plataformas: [{
                    plataforma: 'computrabajo', nombre: 'Computrabajo', habilitada: true, ejecutable: false,
                    terminos: ['###', 'programador'], consultasEfectivas: ['programador'], ubicacion: ['Argentina'],
                    ventanaDias: 30, maxResultados: 50, filtros: {},
                    advertencias: ['Necesito términos de búsqueda utilizables para Computrabajo; no envío consultas vacías ni las sustituyo por defaults.'],
                    origen: { terminos: 'preferencias', ubicacion: 'fijo' },
                }],
            },
        }));
        autoSpy.ejecutarTandaAcotada.and.returnValue(of({
            exito: true,
            datos: {
                tandaId: 'tanda-mixta', activo: true, estado: 'en_curso', porcentaje: 10,
                pasos: [], extraccion: null, guardado: null, evaluacion: null, limites: null, error: null,
            },
        }));

        // Scraping general de Computrabajo sigue bloqueando preferencias mixtas.
        component.scrapearComputrabajo();
        expect(component.errorPrevisualizacion()).toContain('Computrabajo no está disponible');

        // La tanda acotada (que elige el primer término válido en servidor) sí envía el POST.
        component.ejecutarTandaAcotada();
        expect(autoSpy.ejecutarTandaAcotada).toHaveBeenCalledTimes(1);
        expect(component.errorPrevisualizacion()).toBeNull();

        // Con consultasEfectivas vacío (sin ningún término utilizable), la tanda sí bloquea antes del POST.
        component.ejecutandoTandaAcotada.set(false);
        component.progresoTandaAcotada.set(null);
        component.revelarResultadosTandaAcotada();
        scrapingSpy.obtenerPrevisualizacion.and.returnValue(of({
            exito: true,
            datos: {
                plataformas: [{
                    plataforma: 'computrabajo', nombre: 'Computrabajo', habilitada: true, ejecutable: false,
                    terminos: ['###'], consultasEfectivas: [], ubicacion: ['Argentina'],
                    ventanaDias: 30, maxResultados: 50, filtros: {},
                    advertencias: ['Necesito términos de búsqueda utilizables para Computrabajo; no envío consultas vacías ni las sustituyo por defaults.'],
                    origen: { terminos: 'preferencias', ubicacion: 'fijo' },
                }],
            },
        }));
        component.ejecutarTandaAcotada();
        expect(autoSpy.ejecutarTandaAcotada).toHaveBeenCalledTimes(1);
        expect(component.errorPrevisualizacion()).toContain('Computrabajo no está disponible');

        // Con Computrabajo deshabilitada, también bloquea incluso si consultasEfectivas trajera valores.
        scrapingSpy.obtenerPrevisualizacion.and.returnValue(of({
            exito: true,
            datos: {
                plataformas: [{
                    plataforma: 'computrabajo', nombre: 'Computrabajo', habilitada: false, ejecutable: false,
                    terminos: ['programador'], consultasEfectivas: ['programador'], ubicacion: ['Argentina'],
                    ventanaDias: 30, maxResultados: 50, filtros: {},
                    advertencias: ['Plataforma inactiva.'],
                    origen: { terminos: 'preferencias', ubicacion: 'fijo' },
                }],
            },
        }));
        component.ejecutarTandaAcotada();
        expect(autoSpy.ejecutarTandaAcotada).toHaveBeenCalledTimes(1);
        expect(component.errorPrevisualizacion()).toContain('Computrabajo no está disponible');

        // Caso defensivo Work: si la previsualización exitosa omite la fila de Computrabajo, bloquea antes del POST.
        scrapingSpy.obtenerPrevisualizacion.and.returnValue(of({
            exito: true,
            datos: { plataformas: [] },
        }));
        component.ejecutarTandaAcotada();
        expect(autoSpy.ejecutarTandaAcotada).toHaveBeenCalledTimes(1);
        expect(component.errorPrevisualizacion()).toContain('No pude confirmar la disponibilidad de Computrabajo');
    });

    it('Work P2: comunica extracción parcial en toast (warn) y en el resumen accesible aunque haya altas aprobadas o cero IA', fakeAsync(() => {
        const mensajesSpy = spyOn((component as any).mensajes, 'add');
        const inicial: ProgresoTandaAcotada = {
            tandaId: 'tanda-ext-parcial', activo: true, estado: 'en_curso', porcentaje: 35,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'parcial', cantidad: 5 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'procesando', cantidad: 0 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'pendiente', cantidad: 0 },
            ],
            extraccion: { fuente: 'computrabajo', consulta: 'programador', ubicacion: 'Argentina', estado: 'parcial', peticiones: 7, recibidasCrudas: 6, elegibles: 5, descartadasIdioma: 0, duplicadasIntraRun: 0, errores: [{ tipo: 'http', codigoHttp: 503 }] },
            guardado: null, evaluacion: null,
            limites: { maxOfertasNuevas: 5, maxSolicitudesHttpIa: 5, maxDuracionMs: 600000, maxPresupuestoUsd: 0.25, solicitudesHttpUsadas: 0, duracionMs: 10, costoReservadoNanoUsd: 0, costoReservadoUsd: 0, costoUsoEstimadoNanoUsd: 0, costoUsoEstimadoUsd: 0, modeloEfectivo: 'deepseek-flash', motivoCorte: null },
            error: null,
        };
        // Simula incluso el caso defensivo donde estado='completada' pero extraccion.estado='parcial'
        const finalParcial: ProgresoTandaAcotada = {
            ...inicial, activo: false, estado: 'parcial', porcentaje: 100,
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 5, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [1, 2, 3, 4, 5] },
            evaluacion: { estado: 'completado', total: 5, procesadas: 5, evaluadas: 5, porcentaje: 100, idsEvaluados: [1, 2, 3, 4, 5], aprobadas: 5, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, no_procesadas_por_corte: 0 },
            limites: { ...inicial.limites!, solicitudesHttpUsadas: 5, costoReservadoUsd: 0.05, costoUsoEstimadoUsd: 0.002, motivoCorte: null, motivoCierre: 'completada_con_extraccion_parcial' },
        };

        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicial }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: finalParcial }));

        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();

        const resumen = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')?.textContent || '';
        expect(resumen).toContain('Tanda acotada Computrabajo (parcial)');
        expect(resumen).toContain('estado: parcial (1 error(es) parcial(es) en proveedor)');
        expect(mensajesSpy).toHaveBeenCalledWith(jasmine.objectContaining({
            severity: 'warn',
            summary: 'Tanda acotada parcial',
            detail: jasmine.stringContaining('Extracción parcial'),
        }));

        // También con 0 altas nuevas (todas duplicadas, 0 IA) y extraccion.estado='parcial':
        component.revelarResultadosTandaAcotada();
        mensajesSpy.calls.reset();
        const inicial0: ProgresoTandaAcotada = { ...inicial, tandaId: 'tanda-ext-parcial-0' };
        const final0: ProgresoTandaAcotada = {
            ...inicial0, activo: false, estado: 'completada', porcentaje: 100,
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 2, historicasActualizadas: 0, insertadas: 0, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [] },
            evaluacion: { estado: 'omitida', total: 0, procesadas: 0, evaluadas: 0, porcentaje: 100, idsEvaluados: [], aprobadas: 0, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, no_procesadas_por_corte: 0 },
            limites: { ...inicial.limites!, motivoCorte: null, motivoCierre: 'sin_ofertas_nuevas_extraccion_parcial' },
        };
        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicial0 }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: final0 }));

        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();
        expect(mensajesSpy).toHaveBeenCalledWith(jasmine.objectContaining({
            severity: 'warn',
            summary: 'Tanda acotada parcial',
            detail: jasmine.stringContaining('Extracción parcial'),
        }));
    }));

    it('Work P2 #171: difiere revelación con una sola alta, distingue descarga iniciada, cero envíos, captura parcial, incongruente y reinicio', fakeAsync(() => {
        const mensajesSpy = spyOn((component as any).mensajes, 'add');
        const completada = jasmine.createSpy('completada');
        component.accionCompletada.subscribe(completada);

        const baseLimites = {
            maxOfertasNuevas: 5, maxSolicitudesHttpIa: 5, maxDuracionMs: 600000, maxPresupuestoUsd: 0.25,
            solicitudesHttpUsadas: 0, duracionMs: 10, costoReservadoNanoUsd: 0, costoReservadoUsd: 0,
            costoUsoEstimadoNanoUsd: 0, costoUsoEstimadoUsd: 0, modeloEfectivo: 'deepseek-flash', motivoCorte: null,
        };
        const inicialUna: ProgresoTandaAcotada = {
            tandaId: 'tanda-captura-171', activo: true, estado: 'en_curso', porcentaje: 50,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'completada', cantidad: 1 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'completada', cantidad: 1 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'procesando', cantidad: 0 },
            ],
            extraccion: { fuente: 'computrabajo', consulta: 'desarrollador junior', ubicacion: 'Argentina', peticiones: 2, recibidasCrudas: 1, elegibles: 1, descartadasIdioma: 0, duplicadasIntraRun: 0 },
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 1, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [301] },
            evaluacion: null,
            limites: baseLimites,
            error: null,
        };
        const finalUna: ProgresoTandaAcotada = {
            ...inicialUna, activo: false, estado: 'completada', porcentaje: 100,
            evaluacion: {
                estado: 'completado', loteId: 12, cierreLoteConfirmado: true, total: 1, procesadas: 1, evaluadas: 1, porcentaje: 100,
                idsProcesados: [301], idsEvaluados: [301], aprobadas: 1, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, no_procesadas_por_corte: 0,
                detalle: [{ id: 301, titulo: 'Dev TS Junior', estado: 'aprobada', situacion: 'aprobada', porcentaje_match: 88, error: false, codigo_error: null, razon: 'OK', cantidad_intentos_http: 1, intentos_http: [1] }],
            },
            limites: {
                ...baseLimites, solicitudesHttpUsadas: 1, costoReservadoUsd: 0.01, costoUsoEstimadoUsd: 0.0003, motivoCierre: 'completada',
                intentosHttp: [{ intento: 1, ofertaId: 301 }],
            },
        };
        const entrada301 = {
            intento: 1,
            ofertaId: 301,
            capturadoEn: '2026-12-18T10:00:00.000Z',
            textoExactoEnviado: 'OFERTA_EXACTA_301',
            bytesTextoOferta: 17,
            huellaTextoOferta: 'c'.repeat(64),
            huellaPayload: 'd'.repeat(64),
            bytesPayload: 120,
            huellaInstruccionesSistema: 'b'.repeat(64),
            bytesInstruccionesSistema: 50,
            modeloSolicitado: 'deepseek-flash',
            maxTokens: 4096,
        };
        const capturaValidaUna = {
            capturaDisponible: true,
            tandaId: 'tanda-captura-171',
            activa: false,
            instanciaId: 'inst-1',
            iniciadaEn: '2026-12-18T09:59:50.000Z',
            finalizadaEn: '2026-12-18T10:00:05.000Z',
            versionContratoEvaluacion: 'evaluacion-v31',
            firmaCriteriosEvaluacion: 'a'.repeat(64),
            huellaInstruccionesSistema: 'b'.repeat(64),
            modeloSolicitado: 'deepseek-flash',
            maxEntradas: 5,
            intentosHttpIaEsperados: 1,
            cantidadCapturadas: 1,
            cantidadOfertasUnicas: 1,
            entradas: [entrada301],
        };

        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicialUna }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: finalUna }));
        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(of({ exito: true, datos: capturaValidaUna }));

        const createUrlSpy = spyOn(URL, 'createObjectURL').and.returnValue('blob:captura-ciega-test');
        const revokeUrlSpy = spyOn(URL, 'revokeObjectURL');
        const clickSpy = spyOn(HTMLAnchorElement.prototype, 'click');

        // 1. Con una sola alta aprobada, el cierre NO revela la decisión, ID ni refresco de tablero antes de etiquetar.
        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();

        expect(autoSpy.obtenerCapturaCiegaTandaAcotada).not.toHaveBeenCalled();
        expect(completada).not.toHaveBeenCalled();
        const resumenCiego = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')?.textContent || '';
        expect(resumenCiego).not.toContain('aprobada(s)');
        expect(resumenCiego).not.toContain('rechazada(s)');
        expect(resumenCiego).not.toContain('por confirmar');
        expect(resumenCiego).not.toContain('301');
        expect(resumenCiego).toContain('resultados laborales ocultos para etiquetado ciego');
        expect(mensajesSpy).toHaveBeenCalledWith(jasmine.objectContaining({
            severity: 'success',
            summary: 'Tanda acotada completada',
            detail: jasmine.stringMatching(/Resultados laborales ocultos para etiquetado ciego/),
        }));
        const ultimoToast = (mensajesSpy.calls.mostRecent().args[0] as { detail?: string }).detail || '';
        expect(ultimoToast).not.toMatch(/Aprobadas|Rechazadas|Por confirmar/i);

        // Descarga positiva: informa «Descarga iniciada» (no guardado confirmado en disco) con intentos y ofertas únicas.
        const btnCaptura = (fixture.nativeElement as HTMLElement)
            .querySelector<HTMLButtonElement>('button[aria-label="Descargar captura ciega de la tanda acotada"]');
        expect(btnCaptura).not.toBeNull();
        btnCaptura!.click();
        tick();
        fixture.detectChanges();

        expect(autoSpy.obtenerCapturaCiegaTandaAcotada).toHaveBeenCalledOnceWith('tanda-captura-171');
        expect(createUrlSpy).toHaveBeenCalledTimes(1);
        expect(clickSpy).toHaveBeenCalledTimes(1);
        expect((fixture.nativeElement as HTMLElement).textContent)
            .toContain('Descarga iniciada de captura ciega (1 intento(s) en 1 oferta(s) única(s), sin predicciones). Verificá el archivo guardado antes de revelar resultados.');
        tick(100);
        expect(revokeUrlSpy).toHaveBeenCalledWith('blob:captura-ciega-test');

        // 2. Respuestas incongruentes NO inician descarga (otra tanda, activa, sin texto, conteo divergente).
        clickSpy.calls.reset();
        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(of({
            exito: true,
            datos: { ...capturaValidaUna, tandaId: 'otra-tanda' },
        }));
        btnCaptura!.click();
        fixture.detectChanges();
        expect(clickSpy).not.toHaveBeenCalled();
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('no coincide con la solicitada');
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('no capturado');

        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(of({
            exito: true,
            datos: { ...capturaValidaUna, activa: true, finalizadaEn: null },
        }));
        btnCaptura!.click();
        fixture.detectChanges();
        expect(clickSpy).not.toHaveBeenCalled();
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('todavía figura activa o sin cierre confirmado');

        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(of({
            exito: true,
            datos: { ...capturaValidaUna, entradas: [{ ...entrada301, textoExactoEnviado: '   ' }] },
        }));
        btnCaptura!.click();
        fixture.detectChanges();
        expect(clickSpy).not.toHaveBeenCalled();
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('sin texto exacto o incompletas');

        // 2b. Contrajemplos de igual cantidad pero intento fuera de rango (2 en tanda de 1) u oferta ajena (999) -> bloqueados sin archivo.
        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(of({
            exito: true,
            datos: { ...capturaValidaUna, entradas: [{ ...entrada301, intento: 2 }] },
        }));
        btnCaptura!.click();
        fixture.detectChanges();
        expect(clickSpy).not.toHaveBeenCalled();
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('fuera del rango esperado');
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('no capturado');

        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(of({
            exito: true,
            datos: { ...capturaValidaUna, entradas: [{ ...entrada301, ofertaId: 999 }] },
        }));
        btnCaptura!.click();
        fixture.detectChanges();
        expect(clickSpy).not.toHaveBeenCalled();
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('oferta ajena');
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('no capturado');

        // 3. Pérdida por reinicio (404) y tanda en curso (409) tampoco inician descarga.
        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(throwError(() => ({
            status: 404,
            error: { error: 'No hay una captura ciega temporal en memoria para esta tanda. Registrala como «no capturado».' },
        })));
        btnCaptura!.click();
        fixture.detectChanges();
        expect(clickSpy).not.toHaveBeenCalled();
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('no capturado');

        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(throwError(() => ({
            status: 409,
            error: { error: 'La tanda acotada sigue en curso; esperá a que finalice antes de descargar la captura ciega.' },
        })));
        btnCaptura!.click();
        fixture.detectChanges();
        expect(clickSpy).not.toHaveBeenCalled();
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('sigue en curso');

        // 4. Recién al revelar explícitamente se muestran IDs, decisión y se refresca el tablero una sola vez.
        const btnRevelar = (fixture.nativeElement as HTMLElement)
            .querySelector<HTMLButtonElement>('button[aria-label="Revelar resultados de la tanda acotada y actualizar tablero"]');
        expect(btnRevelar).not.toBeNull();
        btnRevelar!.click();
        fixture.detectChanges();
        const resumenRevelado = (fixture.nativeElement as HTMLElement).querySelector('[aria-label="Resumen de tanda acotada Computrabajo"]')?.textContent || '';
        expect(resumenRevelado).toContain('1 alta(s) confirmada(s) (IDs: 301)');
        expect(resumenRevelado).toContain('1 aprobada(s) · 0 rechazada(s) · 0 error(es) técnico(s)');
        expect(completada).toHaveBeenCalledTimes(1);
        component.revelarResultadosTandaAcotada();
        expect(completada).toHaveBeenCalledTimes(1);

        // 5. Cero envíos a DeepSeek (comprobante vacío legítimo, distinto de 404 «no capturado»).
        clickSpy.calls.reset();
        const inicialCero: ProgresoTandaAcotada = { ...inicialUna, tandaId: 'tanda-cero-envios' };
        const finalCero: ProgresoTandaAcotada = {
            ...inicialCero, activo: false, estado: 'completada', porcentaje: 100,
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 2, historicasActualizadas: 0, insertadas: 0, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [] },
            evaluacion: { estado: 'omitida', loteId: null, total: 0, procesadas: 0, evaluadas: 0, porcentaje: 100, idsProcesados: [], idsEvaluados: [], aprobadas: 0, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, no_procesadas_por_corte: 0 },
            limites: { ...baseLimites, solicitudesHttpUsadas: 0, motivoCierre: 'sin_ofertas_nuevas' },
        };
        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicialCero }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: finalCero }));
        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(of({
            exito: true,
            datos: {
                ...capturaValidaUna,
                tandaId: 'tanda-cero-envios',
                intentosHttpIaEsperados: 0,
                cantidadCapturadas: 0,
                cantidadOfertasUnicas: 0,
                huellaInstruccionesSistema: null,
                entradas: [],
            },
        }));
        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();
        const btnCapturaCero = (fixture.nativeElement as HTMLElement)
            .querySelector<HTMLButtonElement>('button[aria-label="Descargar captura ciega de la tanda acotada"]');
        btnCapturaCero!.click();
        tick();
        fixture.detectChanges();
        expect(clickSpy).toHaveBeenCalledTimes(1);
        expect((fixture.nativeElement as HTMLElement).textContent)
            .toContain('Descarga iniciada del comprobante vacío: 0 envíos a DeepSeek, sin textos para etiquetar (distinto de «no capturado»). Verificá el archivo guardado.');
        tick(100);

        // 6. Respuesta parcial válida, reintentos sin duplicar ofertas, y contraejemplos de asociación/rango invertidos.
        component.revelarResultadosTandaAcotada();
        clickSpy.calls.reset();
        const inicialParcial: ProgresoTandaAcotada = { ...inicialUna, tandaId: 'tanda-parcial-captura' };
        const finalParcial: ProgresoTandaAcotada = {
            ...inicialParcial, activo: false, estado: 'completada', porcentaje: 100,
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 2, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [301, 302] },
            evaluacion: {
                estado: 'completado', loteId: 13, cierreLoteConfirmado: true, total: 2, procesadas: 2, evaluadas: 2, porcentaje: 100,
                idsProcesados: [301, 302], idsEvaluados: [301, 302], aprobadas: 2, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, no_procesadas_por_corte: 0,
                detalle: [
                    { id: 301, titulo: 'Dev 301', estado: 'aprobada', situacion: 'aprobada', porcentaje_match: 85, error: false, codigo_error: null, razon: 'OK', cantidad_intentos_http: 2, intentos_http: [1, 2] },
                    { id: 302, titulo: 'Dev 302', estado: 'aprobada', situacion: 'aprobada', porcentaje_match: 82, error: false, codigo_error: null, razon: 'OK', cantidad_intentos_http: 1, intentos_http: [3] },
                ],
            },
            limites: {
                ...baseLimites, solicitudesHttpUsadas: 3, motivoCierre: 'completada',
                intentosHttp: [{ intento: 1, ofertaId: 301 }, { intento: 2, ofertaId: 301 }, { intento: 3, ofertaId: 302 }],
            },
        };
        const entrada301Reintento = { ...entrada301, intento: 2 };
        const entrada302 = { ...entrada301, intento: 3, ofertaId: 302, textoExactoEnviado: 'OFERTA_EXACTA_302' };

        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicialParcial }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: finalParcial }));
        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(of({
            exito: true,
            datos: {
                ...capturaValidaUna,
                tandaId: 'tanda-parcial-captura',
                intentosHttpIaEsperados: 3,
                cantidadCapturadas: 1,
                cantidadOfertasUnicas: 1,
                entradas: [entrada301],
            },
        }));
        component.ejecutarTandaAcotada();
        tick(400);
        fixture.detectChanges();
        const btnCapturaParcial = (fixture.nativeElement as HTMLElement)
            .querySelector<HTMLButtonElement>('button[aria-label="Descargar captura ciega de la tanda acotada"]');
        btnCapturaParcial!.click();
        tick();
        fixture.detectChanges();
        expect(clickSpy).toHaveBeenCalledTimes(1);
        expect((fixture.nativeElement as HTMLElement).textContent)
            .toContain('Descarga iniciada con faltantes: se capturaron 1 de 3 intento(s) de IA (faltan 2; registralos como «no capturado» sin reconstruir). Verificá el archivo guardado.');
        tick(100);

        // Completa con reintento (3 intentos en 2 ofertas únicas): no convierte el reintento en un tercer caso.
        clickSpy.calls.reset();
        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(of({
            exito: true,
            datos: {
                ...capturaValidaUna,
                tandaId: 'tanda-parcial-captura',
                intentosHttpIaEsperados: 3,
                cantidadCapturadas: 3,
                cantidadOfertasUnicas: 2,
                entradas: [entrada301, entrada301Reintento, entrada302],
            },
        }));
        btnCapturaParcial!.click();
        tick();
        fixture.detectChanges();
        expect(clickSpy).toHaveBeenCalledTimes(1);
        expect((fixture.nativeElement as HTMLElement).textContent)
            .toContain('Descarga iniciada de captura ciega (3 intento(s) en 2 oferta(s) única(s), sin predicciones). Verificá el archivo guardado antes de revelar resultados.');
        tick(100);

        // Negativo con igual cantidad (3 intentos, 2 ofertas únicas) pero asociación intento↔oferta invertida -> bloquea sin archivo.
        clickSpy.calls.reset();
        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(of({
            exito: true,
            datos: {
                ...capturaValidaUna,
                tandaId: 'tanda-parcial-captura',
                intentosHttpIaEsperados: 3,
                cantidadCapturadas: 3,
                cantidadOfertasUnicas: 2,
                entradas: [
                    { ...entrada301, intento: 1, ofertaId: 302 },
                    { ...entrada301, intento: 2, ofertaId: 301 },
                    { ...entrada302, intento: 3, ofertaId: 301 },
                ],
            },
        }));
        btnCapturaParcial!.click();
        fixture.detectChanges();
        expect(clickSpy).not.toHaveBeenCalled();
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('asociación entre intento y oferta');
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('no capturado');

        // Negativo parcial con intento fuera de rango (intento 4 en tanda de 3) -> bloquea sin archivo.
        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(of({
            exito: true,
            datos: {
                ...capturaValidaUna,
                tandaId: 'tanda-parcial-captura',
                intentosHttpIaEsperados: 3,
                cantidadCapturadas: 1,
                cantidadOfertasUnicas: 1,
                entradas: [{ ...entrada301, intento: 4 }],
            },
        }));
        btnCapturaParcial!.click();
        fixture.detectChanges();
        expect(clickSpy).not.toHaveBeenCalled();
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('fuera del rango esperado');

        // 0 de 3 esperados -> bloquea descarga sin crear archivo.
        autoSpy.obtenerCapturaCiegaTandaAcotada.and.returnValue(of({
            exito: true,
            datos: {
                ...capturaValidaUna,
                tandaId: 'tanda-parcial-captura',
                intentosHttpIaEsperados: 3,
                cantidadCapturadas: 0,
                cantidadOfertasUnicas: 0,
                entradas: [],
            },
        }));
        btnCapturaParcial!.click();
        fixture.detectChanges();
        expect(clickSpy).not.toHaveBeenCalled();
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('Captura ciega incompleta');
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('faltan 3');
        expect((fixture.nativeElement as HTMLElement).textContent).toContain('no capturado');
    }));

    it('Work P2 ronda 2: al rehidratar tras recarga o vuelta conserva modo ciego, evita seguimiento general de evaluación y no repite POST', fakeAsync(() => {
        guardarTandaCiegaPendiente('tanda-rehidrata-171', null);
        const estadoFinal: ProgresoTandaAcotada = {
            tandaId: 'tanda-rehidrata-171', activo: false, estado: 'completada', porcentaje: 100,
            pasos: [
                { nombre: 'computrabajo', label: 'Computrabajo (1 término, pág. 1)', estado: 'completada', cantidad: 1 },
                { nombre: 'guardado', label: 'Guardado sólo nuevas (máx. 5)', estado: 'completada', cantidad: 1 },
                { nombre: 'evaluacion', label: 'Evaluación IA (sólo IDs insertados)', estado: 'completada', cantidad: 1 },
            ],
            extraccion: { fuente: 'computrabajo', consulta: 'desarrollador junior', ubicacion: 'Argentina', peticiones: 2, recibidasCrudas: 1, elegibles: 1, descartadasIdioma: 0, duplicadasIntraRun: 0 },
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 1, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [901] },
            evaluacion: {
                estado: 'completado', loteId: 91, cierreLoteConfirmado: true, total: 1, procesadas: 1, evaluadas: 1, porcentaje: 100,
                idsProcesados: [901], idsEvaluados: [901], aprobadas: 1, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, no_procesadas_por_corte: 0,
                detalle: [{ id: 901, titulo: 'Dev 901', estado: 'aprobada', situacion: 'aprobada', porcentaje_match: 90, error: false, codigo_error: null, razon: 'OK', cantidad_intentos_http: 1, intentos_http: [1] }],
            },
            limites: {
                maxOfertasNuevas: 5, maxSolicitudesHttpIa: 5, maxDuracionMs: 600000, maxPresupuestoUsd: 0.25,
                solicitudesHttpUsadas: 1, duracionMs: 12, costoReservadoNanoUsd: 10_000_000, costoReservadoUsd: 0.01,
                costoUsoEstimadoNanoUsd: 300_000, costoUsoEstimadoUsd: 0.0003, modeloEfectivo: 'deepseek-flash', motivoCorte: null, motivoCierre: 'completada',
                intentosHttp: [{ intento: 1, ofertaId: 901 }],
            },
            error: null,
        };
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: estadoFinal }));
        evalSpy.obtenerProgreso.calls.reset();
        autoSpy.ejecutarTandaAcotada.calls.reset();

        const fixtureNuevo = TestBed.createComponent(PanelControl);
        const compNuevo = fixtureNuevo.componentInstance;
        const cambiosCiego: boolean[] = [];
        const completada = jasmine.createSpy('completada');
        compNuevo.estadoCiegoTandaCambio.subscribe(v => cambiosCiego.push(v));
        compNuevo.accionCompletada.subscribe(completada);
        fixtureNuevo.detectChanges();

        expect(autoSpy.ejecutarTandaAcotada).not.toHaveBeenCalled();
        expect(evalSpy.obtenerProgreso).not.toHaveBeenCalled();
        expect(autoSpy.obtenerProgresoTandaAcotada).toHaveBeenCalledTimes(1);
        expect(cambiosCiego).toEqual([true]);
        expect(completada).not.toHaveBeenCalled();
        const textoCiego = (fixtureNuevo.nativeElement as HTMLElement).textContent || '';
        expect(textoCiego).toContain('resultados laborales ocultos para etiquetado ciego');
        expect(textoCiego).not.toContain('aprobada(s)');
        expect(textoCiego).not.toContain('901');
        expect((fixtureNuevo.nativeElement as HTMLElement).querySelector('button[aria-label="Descargar captura ciega de la tanda acotada"]')).not.toBeNull();

        // Al revelar explícitamente: limpia la marca persistente, desbloquea tablero, refresca ofertas y confirma evaluación en silencio.
        compNuevo.revelarResultadosTandaAcotada();
        fixtureNuevo.detectChanges();
        expect(leerMarcaTandaCiega()).toBeNull();
        expect(cambiosCiego).toEqual([true, false]);
        expect(completada).toHaveBeenCalledTimes(1);
        expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(1);
        expect((fixtureNuevo.nativeElement as HTMLElement).textContent).toContain('1 alta(s) confirmada(s) (IDs: 901)');
        expect((fixtureNuevo.nativeElement as HTMLElement).textContent).toContain('1 aprobada(s)');
        fixtureNuevo.destroy();
    }));

    it('Work P2 ronda 3: invalida reintento de 503 y respuestas en vuelo de evaluación general al entrar en modo ciego sin anunciar resultados', fakeAsync(() => {
        const respuestaEnVueloEval = new Subject<any>();
        let llamadaEval = 0;
        evalSpy.obtenerProgreso.and.callFake(() => {
            llamadaEval += 1;
            if (llamadaEval === 1) return throwError(() => ({ status: 503 }));
            return respuestaEnVueloEval.asObservable();
        });

        const fixture503 = TestBed.createComponent(PanelControl);
        const comp503 = fixture503.componentInstance;
        const mensajesSpy = spyOn((comp503 as any).mensajes, 'add');
        fixture503.detectChanges();
        // 1) Tras 503 inicial se programa un reintento a 2 s; dejamos que dispare la 2da llamada y quede EN VUELO antes de iniciar la tanda.
        expect(llamadaEval).toBe(1);
        tick(2000);
        expect(llamadaEval).toBe(2);
        expect(respuestaEnVueloEval.observed).toBeTrue();

        const baseLimites = {
            maxOfertasNuevas: 5, maxSolicitudesHttpIa: 5, maxDuracionMs: 600000, maxPresupuestoUsd: 0.25,
            solicitudesHttpUsadas: 1, duracionMs: 10, costoReservadoNanoUsd: 10_000_000, costoReservadoUsd: 0.01,
            costoUsoEstimadoNanoUsd: 200_000, costoUsoEstimadoUsd: 0.0002, modeloEfectivo: 'deepseek-flash', motivoCorte: null,
        };
        const inicial: ProgresoTandaAcotada = {
            tandaId: 'tanda-bloquea-eval', activo: true, estado: 'en_curso', porcentaje: 50,
            pasos: [], extraccion: null, guardado: null, evaluacion: null, limites: baseLimites, error: null,
        };
        const finalizada: ProgresoTandaAcotada = {
            ...inicial, activo: false, estado: 'completada', porcentaje: 100,
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 1, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [910] },
            evaluacion: { estado: 'completado', loteId: 99, cierreLoteConfirmado: true, total: 1, procesadas: 1, evaluadas: 1, porcentaje: 100, idsProcesados: [910], idsEvaluados: [910], aprobadas: 1, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, no_procesadas_por_corte: 0 },
            limites: { ...baseLimites, motivoCierre: 'completada' },
        };
        autoSpy.ejecutarTandaAcotada.and.returnValue(of({ exito: true, datos: inicial }));
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: finalizada }));

        comp503.ejecutarTandaAcotada();
        tick(400);
        fixture503.detectChanges();

        // Resuelve la respuesta EN VUELO de evaluación general (activo: true + resultados laborales): DEBE descartarse sin acoplar polling ni mostrar avisos.
        respuestaEnVueloEval.next({
            exito: true,
            datos: { activo: true, estado: 'activo', total: 1, evaluadas: 1, aprobadas: 1, rechazadas: 0, por_confirmar: 1, bajo_umbral: 0, errores: 0, porcentaje: 100 },
        });
        tick(4000);
        fixture503.detectChanges();

        expect(llamadaEval).toBe(2);
        expect(comp503.evaluando()).toBeFalse();
        const textosToast = mensajesSpy.calls.allArgs().map(a => JSON.stringify(a[0])).join('\n');
        expect(textosToast).not.toMatch(/aprobadas|rechazadas|por confirmar|evaluación completada/i);
        const domCompleto = (fixture503.nativeElement as HTMLElement).textContent || '';
        expect(domCompleto).not.toMatch(/aprobada\(s\)|rechazada\(s\)|por confirmar|bajo el umbral|910/i);
        expect(domCompleto).toContain('resultados laborales ocultos para etiquetado ciego');
        fixture503.destroy();
    }));

    it('Work P2 ronda 4: correlaciona inicio incierto solo por solicitudId opaco (rechaza tanda previa reciente desconocida y posterior; acepta con reloj desfasado)', fakeAsync(() => {
        // 1. Almacenamiento local no disponible -> impide emitir POST para no perder la marca ciega al recargar.
        const setItemSpy = spyOn(Storage.prototype, 'setItem').and.throwError('QuotaExceededError');
        autoSpy.ejecutarTandaAcotada.calls.reset();
        component.ejecutarTandaAcotada();
        fixture.detectChanges();
        expect(autoSpy.ejecutarTandaAcotada).not.toHaveBeenCalled();
        expect(component.errorTandaAcotada()).toContain('almacenamiento no disponible');
        setItemSpy.and.callThrough();

        // 2. Navegador limpio (sin historial local): el POST de B envía solicitudId opaco y pierde la respuesta 202 (status 0).
        autoSpy.ejecutarTandaAcotada.and.returnValue(throwError(() => ({ status: 0, message: 'Network dropped before 202' })));
        component.ejecutarTandaAcotada();
        fixture.detectChanges();
        const marcaGuardada = leerMarcaTandaCiega();
        expect(component.tandaCiegaPendiente()).toBeTrue();
        expect(marcaGuardada?.estado).toBe('inicio_incierto');
        const argPost = autoSpy.ejecutarTandaAcotada.calls.mostRecent().args[0];
        const solicitudEnviada = typeof argPost === 'object' ? argPost?.solicitudId : undefined;
        expect(solicitudEnviada).toBeTruthy();
        expect(marcaGuardada).toEqual({ estado: 'inicio_incierto', solicitudId: solicitudEnviada! });

        const baseProgreso: ProgresoTandaAcotada = {
            tandaId: 'tanda-a-reciente', solicitudId: 'sol-otra-tanda-a', iniciadaEn: new Date(Date.now() - 10_000).toISOString(),
            activo: false, estado: 'completada', porcentaje: 100, pasos: [], extraccion: null,
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 1, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [101] },
            evaluacion: { estado: 'completado', loteId: 1, total: 1, procesadas: 1, evaluadas: 1, porcentaje: 100, idsProcesados: [101], idsEvaluados: [101], aprobadas: 1, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0 },
            limites: null, error: null,
        };

        fixture.destroy();
        // 2a. Anterior reciente desconocida (empezó hace 10 s y ya cerró, distinta solicitudId) -> NO se atribuye ni habilita descarga.
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: baseProgreso }));
        autoSpy.ejecutarTandaAcotada.calls.reset();
        const fixtureReciente = TestBed.createComponent(PanelControl);
        const compReciente = fixtureReciente.componentInstance;
        fixtureReciente.detectChanges();
        expect(autoSpy.ejecutarTandaAcotada).not.toHaveBeenCalled();
        expect(compReciente.progresoTandaAcotada()).toBeNull();
        expect(compReciente.tandaCiegaPendiente()).toBeTrue();
        expect(leerMarcaTandaCiega()).toEqual({ estado: 'inicio_incierto', solicitudId: solicitudEnviada! });
        expect((fixtureReciente.nativeElement as HTMLElement).querySelector('button[aria-label="Descargar captura ciega de la tanda acotada"]')).toBeNull();
        fixtureReciente.destroy();

        // 2b. Otra ejecución posterior C (iniciada después con otro solicitudId, incluso activa) -> NO se atribuye ni reenvía POST.
        const ejecucionPosterior: ProgresoTandaAcotada = {
            ...baseProgreso, tandaId: 'tanda-c-posterior', solicitudId: 'sol-otra-tanda-c',
            iniciadaEn: new Date(Date.now() + 5_000).toISOString(), activo: true, estado: 'en_curso',
        };
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: ejecucionPosterior }));
        const fixturePosterior = TestBed.createComponent(PanelControl);
        const compPosterior = fixturePosterior.componentInstance;
        fixturePosterior.detectChanges();
        expect(autoSpy.ejecutarTandaAcotada).not.toHaveBeenCalled();
        expect(compPosterior.progresoTandaAcotada()).toBeNull();
        expect(compPosterior.tandaCiegaPendiente()).toBeTrue();
        expect(leerMarcaTandaCiega()).toEqual({ estado: 'inicio_incierto', solicitudId: solicitudEnviada! });
        fixturePosterior.destroy();

        // 2c. Relojes desfasados (+10 min adelantado en navegador frente a servidor): B sí coincide por solicitudId exacto -> reconcilia sin repetir POST y habilita descarga.
        const tandaBDesfasada: ProgresoTandaAcotada = {
            ...baseProgreso, tandaId: 'tanda-b-aceptada-sin-202', solicitudId: solicitudEnviada,
            iniciadaEn: new Date(Date.now() - 10 * 60_000).toISOString(),
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 1, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [920] },
            evaluacion: { estado: 'completado', loteId: 2, total: 1, procesadas: 1, evaluadas: 1, porcentaje: 100, idsProcesados: [920], idsEvaluados: [920], aprobadas: 1, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0 },
        };
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: tandaBDesfasada }));
        const fixtureDesfasada = TestBed.createComponent(PanelControl);
        const compDesfasada = fixtureDesfasada.componentInstance;
        fixtureDesfasada.detectChanges();
        expect(autoSpy.ejecutarTandaAcotada).not.toHaveBeenCalled();
        expect(compDesfasada.progresoTandaAcotada()?.tandaId).toBe('tanda-b-aceptada-sin-202');
        expect(leerMarcaTandaCiega()).toEqual({ estado: 'confirmada', tandaId: 'tanda-b-aceptada-sin-202' });
        expect((fixtureDesfasada.nativeElement as HTMLElement).textContent).toContain('resultados laborales ocultos para etiquetado ciego');
        expect((fixtureDesfasada.nativeElement as HTMLElement).textContent).not.toContain('920');
        expect((fixtureDesfasada.nativeElement as HTMLElement).querySelector('button[aria-label="Descargar captura ciega de la tanda acotada"]')).not.toBeNull();
        fixtureDesfasada.destroy();
    }));

    it('Work P2 ronda 4: bloquea un nuevo inicio tras recarga con GET retenido y mientras la tanda previa siga cerrada sin revelar (preserva marca y captura)', fakeAsync(() => {
        guardarTandaCiegaPendiente('tanda-a-pendiente', null);
        const getRetenido = new Subject<RespuestaApi<ProgresoTandaAcotada>>();
        autoSpy.obtenerProgresoTandaAcotada.and.returnValue(getRetenido.asObservable());
        autoSpy.ejecutarTandaAcotada.calls.reset();

        const fixtureRecarga = TestBed.createComponent(PanelControl);
        const compRecarga = fixtureRecarga.componentInstance;
        fixtureRecarga.detectChanges();

        // Previsualización ya resuelta y GET de rehidratación aún retenido en vuelo: botón deshabilitado e intento de inicio ignorado.
        const botonTanda = (fixtureRecarga.nativeElement as HTMLElement).querySelector(
            'button[aria-label="Ejecutar tanda acotada de Computrabajo (hasta 5 ofertas nuevas)"]'
        ) as HTMLButtonElement;
        expect(compRecarga.reconsultaTandaAcotada()).toBe('consultando');
        expect(compRecarga.tandaPendienteConciliar()).toBeTrue();
        expect(botonTanda.disabled).toBeTrue();
        expect(getRetenido.observed).toBeTrue();

        compRecarga.ejecutarTandaAcotada();
        fixtureRecarga.detectChanges();
        expect(autoSpy.ejecutarTandaAcotada).not.toHaveBeenCalled();
        expect(getRetenido.observed).toBeTrue(); // no canceló la consulta en vuelo
        expect(leerMarcaTandaCiega()).toEqual({ estado: 'confirmada', tandaId: 'tanda-a-pendiente' });

        // El GET resuelve con tanda A cerrada pero sin revelar: sigue bloqueando nuevo inicio para no sobrescribir la captura ni borrar la marca.
        const finalA: ProgresoTandaAcotada = {
            tandaId: 'tanda-a-pendiente', activo: false, estado: 'completada', porcentaje: 100, pasos: [], extraccion: null,
            guardado: { modo: 'solo_nuevas', duplicadasOmitidas: 0, historicasActualizadas: 0, insertadas: 1, omitidasPorTope: 0, erroresGuardado: 0, idsInsertados: [801] },
            evaluacion: { estado: 'completado', loteId: 7, cierreLoteConfirmado: true, total: 1, procesadas: 1, evaluadas: 1, porcentaje: 100, idsProcesados: [801], idsEvaluados: [801], aprobadas: 1, rechazadas: 0, por_confirmar: 0, errores_tecnicos: 0, detalle: [{ id: 801, titulo: 'A', estado: 'aprobada', situacion: 'aprobada', porcentaje_match: 90, error: false, codigo_error: null, razon: 'ok', cantidad_intentos_http: 1, intentos_http: [1] }] },
            limites: { maxOfertasNuevas: 5, maxSolicitudesHttpIa: 5, maxDuracionMs: 600000, maxPresupuestoUsd: 0.25, solicitudesHttpUsadas: 1, duracionMs: 10, costoReservadoNanoUsd: 10_000_000, costoReservadoUsd: 0.01, costoUsoEstimadoNanoUsd: 100_000, costoUsoEstimadoUsd: 0.0001, modeloEfectivo: 'deepseek-flash', motivoCorte: null, motivoCierre: 'completada', intentosHttp: [{ intento: 1, ofertaId: 801 }] },
            error: null,
        };
        getRetenido.next({ exito: true, datos: finalA });
        getRetenido.complete();
        fixtureRecarga.detectChanges();

        expect(compRecarga.progresoTandaAcotada()?.tandaId).toBe('tanda-a-pendiente');
        expect(botonTanda.disabled).toBeTrue();
        compRecarga.ejecutarTandaAcotada();
        expect(autoSpy.ejecutarTandaAcotada).not.toHaveBeenCalled();
        expect(leerMarcaTandaCiega()).toEqual({ estado: 'confirmada', tandaId: 'tanda-a-pendiente' });
        expect((fixtureRecarga.nativeElement as HTMLElement).querySelector('button[aria-label="Descargar captura ciega de la tanda acotada"]')).not.toBeNull();
        expect((fixtureRecarga.nativeElement as HTMLElement).querySelector('button[aria-label="Revelar resultados de la tanda acotada y actualizar tablero"]')).not.toBeNull();

        // Sólo tras revelar explícitamente se limpia la marca y se habilita iniciar otra tanda.
        compRecarga.revelarResultadosTandaAcotada();
        fixtureRecarga.detectChanges();
        expect(leerMarcaTandaCiega()).toBeNull();
        expect(botonTanda.disabled).toBeFalse();
        fixtureRecarga.destroy();
    }));

    it('no inicia la tanda si el navegador no puede serializar el control entre pestañas', fakeAsync(() => {
        spyOnProperty(Navigator.prototype, 'locks', 'get').and.returnValue(undefined as unknown as LockManager);
        autoSpy.ejecutarTandaAcotada.and.returnValue(throwError(() => ({ status: 409 })));
        component.ejecutarTandaAcotada();
        tick();
        fixture.detectChanges();
        expect(autoSpy.ejecutarTandaAcotada).not.toHaveBeenCalled();
        expect(leerMarcaTandaCiega()).toBeNull();
        expect(component.tandaCiegaPendiente()).toBeFalse();
        expect(component.errorTandaAcotada()).toContain('bloqueo entre pestañas no disponible');
    }));

    for (const aceptada of [false, true]) {
        it(`reanuda la consulta manual interrumpida tras ${aceptada ? 'revelar' : 'rechazo definitivo'} sin repetir el POST`, fakeAsync(() => {
            const tardia = new Subject<RespuestaApi<ProgresoEvaluacion>>();
            const inactivo: ProgresoEvaluacion = { activo: false, estado: 'inactivo', total: 0, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 };
            evalSpy.ejecutarEvaluacion.and.returnValue(throwError(() => ({ status: 409 })));
            component.ejecutarEvaluacion([42]);
            evalSpy.obtenerProgreso.and.returnValues(tardia, of({ exito: true, datos: inactivo }));

            const raiz: HTMLElement = fixture.nativeElement;
            const consultar = () => raiz.querySelector<HTMLButtonElement>('[aria-label="Consultar estado de evaluación"]');
            fixture.detectChanges();
            consultar()!.click();
            fixture.detectChanges();
            expect(consultar()?.textContent?.trim()).toBe('Consultando estado…');
            expect(component.seleccionEvaluable()).toBeFalse();

            const cerrada: ProgresoTandaAcotada = {
                tandaId: 'tanda-manual', activo: false, estado: 'completada', porcentaje: 100, pasos: [],
                extraccion: null, guardado: null, evaluacion: null, limites: null, error: null,
            };
            autoSpy.ejecutarTandaAcotada.and.returnValue(aceptada
                ? of({ exito: true, datos: cerrada })
                : throwError(() => ({ status: 409, error: { error: 'Rechazo definitivo' } })));
            autoSpy.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: cerrada }));
            component.ejecutarTandaAcotada();
            if (aceptada) {
                tick(400);
                fixture.detectChanges();
                raiz.querySelector<HTMLButtonElement>('[aria-label="Revelar resultados de la tanda acotada y actualizar tablero"]')!.click();
            }
            tardia.next({ exito: true, datos: { ...inactivo, activo: true } });
            tardia.complete();
            fixture.detectChanges();
            expect(consultar()).toBeNull();
            expect(component.seleccionEvaluable()).toBeTrue();
            expect(component.evaluando()).toBeFalse();
            expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(3);
            expect(evalSpy.ejecutarEvaluacion).toHaveBeenCalledTimes(1);
            expect(autoSpy.ejecutarTandaAcotada).toHaveBeenCalledTimes(1);
            expect(leerMarcaTandaCiega()).toBeNull();
            expect(component.errorTandaAcotada()).toBe(aceptada ? null : 'Rechazo definitivo');
            discardPeriodicTasks();
        }));
    }

    for (const respuestaTardia of [false, true]) {
        it(`retoma la evaluación activa tras el rechazo de la tanda de otra pestaña${respuestaTardia ? ' con respuesta tardía' : ''}`, fakeAsync(() => {
            const solicitud = new Subject<{ exito: boolean; en_curso: boolean; mensaje: string }>();
            const estado = new Subject<RespuestaApi<ProgresoEvaluacion>>();
            evalSpy.ejecutarEvaluacion.and.returnValue(solicitud);
            evalSpy.obtenerProgreso.calls.reset();
            evalSpy.obtenerProgreso.and.returnValue(estado);
            // La otra pestaña conserva el Web Lock hasta borrar su propia marca.
            (navigator.locks.request as jasmine.Spy).and.returnValue(Promise.resolve());
            const notificarMarca = () => window.dispatchEvent(new StorageEvent('storage', { key: CLAVE_TANDA_CIEGA_PENDIENTE }));
            const aceptar = () => {
                solicitud.next({ exito: true, en_curso: true, mensaje: 'Iniciada' });
                solicitud.complete();
            };

            component.ejecutarEvaluacion([42]);
            if (!respuestaTardia) aceptar();
            expect(component.evaluando()).toBeTrue();
            const marca = guardarInicioInciertoTandaCiega()!;
            notificarMarca();
            expect(component.tandaCiegaPendiente()).toBeTrue();
            expect(component.seleccionEvaluable()).toBeFalse();
            expect(evalSpy.obtenerProgreso).not.toHaveBeenCalled();

            // El 409 sin tandaId no inició trabajo: el dueño retira la marca y avisa al par.
            expect(limpiarTandaCiegaPendiente(marca)).toBeTrue();
            notificarMarca();
            expect(component.tandaCiegaPendiente()).toBeFalse();
            expect(component.seleccionEvaluable()).toBeFalse();
            if (respuestaTardia) {
                expect(evalSpy.obtenerProgreso).not.toHaveBeenCalled();
                aceptar();
            }
            expect(evalSpy.obtenerProgreso).toHaveBeenCalledTimes(1);
            estado.next({ exito: true, datos: { activo: true, estado: 'activo', total: 1, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } });
            expect(component.evaluando()).toBeTrue();
            expect(component.seleccionEvaluable()).toBeFalse();
            expect(evalSpy.ejecutarEvaluacion).toHaveBeenCalledOnceWith([42]);
            expect(autoSpy.ejecutarTandaAcotada).not.toHaveBeenCalled();
            discardPeriodicTasks();
        }));
    }

    it('Work P2 ronda 4: distingue 429 y 503 de preparación frente a corte ambiguo, restaura estado previo y recupera selección tras 503 general + 409 sin ID', fakeAsync(() => {
        // 1. 429 del limitador previo al controlador: limpia marca, informa motivo real y NO pide conciliar.
        autoSpy.ejecutarTandaAcotada.and.returnValue(throwError(() => ({
            status: 429,
            error: { exito: false, error: 'Demasiadas solicitudes. Esperá un minuto antes de intentar de nuevo.' },
        })));
        component.ejecutarTandaAcotada();
        fixture.detectChanges();
        expect(leerMarcaTandaCiega()).toBeNull();
        expect(component.tandaCiegaPendiente()).toBeFalse();
        expect(component.reconsultaTandaAcotada()).toBeNull();
        expect(component.errorTandaAcotada()).toContain('Demasiadas solicitudes');

        // 2. 503 de preparación de la API (exito: false, tandaIniciada: false): limpia marca, informa motivo real y NO pide conciliar.
        autoSpy.ejecutarTandaAcotada.and.returnValue(throwError(() => ({
            status: 503,
            error: { exito: false, tandaIniciada: false, error: 'No se pudo verificar el presupuesto local de la tanda.' },
        })));
        component.ejecutarTandaAcotada();
        fixture.detectChanges();
        expect(leerMarcaTandaCiega()).toBeNull();
        expect(component.tandaCiegaPendiente()).toBeFalse();
        expect(component.reconsultaTandaAcotada()).toBeNull();
        expect(component.errorTandaAcotada()).toContain('presupuesto local');

        // 3. Contraste: 503 ambiguo de proxy (sin tandaIniciada: false) SÍ mantiene inicio_incierto y modo ciego para conciliar por GET.
        autoSpy.ejecutarTandaAcotada.and.returnValue(throwError(() => ({
            status: 503,
            error: 'Service Unavailable',
        })));
        component.ejecutarTandaAcotada();
        fixture.detectChanges();
        expect(leerMarcaTandaCiega()?.estado).toBe('inicio_incierto');
        expect(component.tandaCiegaPendiente()).toBeTrue();
        expect(component.reconsultaTandaAcotada()).toBe('disponible');
        expect(component.errorTandaAcotada()).toContain('posible pérdida de la respuesta 202');
        component.revelarResultadosTandaAcotada();
        fixture.detectChanges();

        // 4. 503 en lectura general de evaluación seguido de 409 sin tandaId al intentar tanda: restaura marca y retoma lectura general hasta habilitar seleccionEvaluable sin recargar ni repetir POST.
        let llamadasEval = 0;
        evalSpy.obtenerProgreso.and.callFake(() => {
            llamadasEval += 1;
            if (llamadasEval === 1) return throwError(() => ({ status: 503 }));
            return of({ exito: true, datos: { activo: false, estado: 'inactivo', total: 0, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } });
        });
        autoSpy.ejecutarTandaAcotada.calls.reset();
        autoSpy.ejecutarTandaAcotada.and.returnValue(throwError(() => ({
            status: 409,
            error: { exito: false, tandaIniciada: false, error: 'Ya hay una evaluación en curso.' },
        })));

        const fixture409 = TestBed.createComponent(PanelControl);
        const comp409 = fixture409.componentInstance;
        fixture409.detectChanges();
        expect(llamadasEval).toBe(1);
        expect(comp409.lecturaEvaluacion()).toBe('inicial');
        expect(comp409.seleccionEvaluable()).toBeFalse();

        comp409.ejecutarTandaAcotada();
        fixture409.detectChanges();

        expect(autoSpy.ejecutarTandaAcotada).toHaveBeenCalledTimes(1);
        expect(leerMarcaTandaCiega()).toBeNull();
        expect(comp409.tandaCiegaPendiente()).toBeFalse();
        expect(llamadasEval).toBe(2);
        expect(comp409.lecturaEvaluacion()).toBe('confirmada');
        expect(comp409.seleccionEvaluable()).toBeTrue();
        fixture409.destroy();
    }));
});

describe('PanelControl — Índice operativo (#213)', () => {
    it('en Mesa controla multiselección de extracción, evaluación sin selector y ciclo con subconjunto sin POST previo', async () => {
        const plataformasPrevia: ResumenBusqueda[] = [
            { plataforma: 'computrabajo', nombre: 'Computrabajo', habilitada: true, ejecutable: true, terminos: ['qa'], ubicacion: ['AR'], ventanaDias: 30, maxResultados: 15, advertencias: [], filtros: {}, origen: { terminos: 'preferencias', ubicacion: 'preferencias' } },
            { plataforma: 'linkedin', nombre: 'LinkedIn', habilitada: true, ejecutable: true, terminos: ['dev'], ubicacion: ['AR'], ventanaDias: 14, maxResultados: 20, advertencias: [], filtros: {}, origen: { terminos: 'preferencias', ubicacion: 'preferencias' } },
            { plataforma: 'jooble', nombre: 'Jooble', habilitada: false, ejecutable: false, terminos: [], ubicacion: [], ventanaDias: 30, maxResultados: 20, advertencias: ['Desactivada'], filtros: {}, origen: { terminos: 'preferencias', ubicacion: 'defecto' } },
        ];
        const scrapingMock = jasmine.createSpyObj<ScrapingService>('ScrapingService', [
            'obtenerPrevisualizacion', 'scrapearComputrabajo', 'scrapearLinkedin',
        ]);
        scrapingMock.obtenerPrevisualizacion.and.returnValue(of({ exito: true, datos: { plataformas: plataformasPrevia } }));
        scrapingMock.scrapearComputrabajo.and.returnValue(of({ exito: true, datos: { mensaje: '', plataforma: 'computrabajo', total_extraidas: 0, ofertas_nuevas: 0, ofertas_duplicadas: 0 } }));
        scrapingMock.scrapearLinkedin.and.returnValue(of({ exito: true, datos: { mensaje: '', plataforma: 'linkedin', total_extraidas: 0, ofertas_nuevas: 0, ofertas_duplicadas: 0 } }));
        const evalMock = jasmine.createSpyObj<EvaluacionService>('EvaluacionService', ['ejecutarEvaluacion', 'obtenerProgreso']);
        evalMock.ejecutarEvaluacion.and.returnValue(of({ exito: true, en_curso: true, mensaje: 'Iniciada' }));
        evalMock.obtenerProgreso.and.returnValue(of({ exito: true, datos: { activo: false, estado: 'inactivo', total: 0, evaluadas: 0, aprobadas: 0, rechazadas: 0, errores: 0, porcentaje: 0 } }));
        const autoMock = jasmine.createSpyObj<AutomatizacionService>('AutomatizacionService', ['obtenerHistorial', 'obtenerEstado', 'obtenerProgreso', 'obtenerProgresoTandaAcotada', 'ejecutarCiclo']);
        autoMock.obtenerHistorial.and.returnValue(of({ exito: true, datos: [] }));
        autoMock.obtenerEstado.and.returnValue(of({ exito: true, datos: { activo: false, expresionCron: null, ultimaEjecucion: null, ultimoResultado: null } }));
        autoMock.obtenerProgreso.and.returnValue(of({ exito: true, datos: { activo: false, porcentaje: 0, pasos: [] } }));
        autoMock.obtenerProgresoTandaAcotada.and.returnValue(of({ exito: true, datos: { tandaId: null, activo: false, estado: 'inactivo', porcentaje: 0, pasos: [], extraccion: null, guardado: null, evaluacion: null, limites: null, error: null } }));
        autoMock.ejecutarCiclo.and.returnValue(of({ exito: true, datos: { cicloId: 'c1' } }));

        await TestBed.configureTestingModule({
            imports: [PanelControl],
            providers: [
                { provide: ScrapingService, useValue: scrapingMock },
                { provide: EvaluacionService, useValue: evalMock },
                { provide: AutomatizacionService, useValue: autoMock },
                provideNoopAnimations(),
                MessageService,
            ],
        }).compileComponents();

        const fixture = TestBed.createComponent(PanelControl);
        const component = fixture.componentInstance;
        try {
            fixture.componentRef.setInput('integradoEnMesa', true);
            fixture.componentRef.setInput('pendientesGlobales', 3);
            fixture.detectChanges();
            component.previsualizacion.set(plataformasPrevia);
            const trigger = document.createElement('button');

            // 0 seleccionadas -> deshabilitado, sin POST; fuente deshabilitada no puede marcarse
            component.abrirPanel('extraccion', trigger);
            fixture.detectChanges();
            expect(component.puedeConfirmarFuentes()).toBeFalse();
            component.alternarFuenteSeleccionada('jooble');
            expect(component.fuentesSeleccionadas().size).toBe(0);
            component.seleccionarTodasFuentes();
            expect([...component.fuentesSeleccionadas()]).toEqual(['computrabajo', 'linkedin']);
            component.quitarSeleccionFuentes();
            expect(component.puedeConfirmarFuentes()).toBeFalse();
            component.panelVisible.set(null);
            fixture.detectChanges();
            expect(scrapingMock.scrapearComputrabajo).not.toHaveBeenCalled();
            expect(scrapingMock.scrapearLinkedin).not.toHaveBeenCalled();
            expect(autoMock.ejecutarCiclo).not.toHaveBeenCalled();

            // 1 fuente -> scraping individual
            component.abrirPanel('extraccion', trigger);
            component.alternarFuenteSeleccionada('computrabajo');
            expect(component.puedeConfirmarFuentes()).toBeTrue();
            component.confirmarExtraccionSeleccionada();
            expect(scrapingMock.scrapearComputrabajo).toHaveBeenCalledTimes(1);
            expect(autoMock.ejecutarCiclo).not.toHaveBeenCalled();

            // 2+ fuentes -> ejecutarCiclo con incluirEvaluacion: false
            component.abrirPanel('extraccion', trigger);
            component.alternarFuenteSeleccionada('computrabajo');
            component.alternarFuenteSeleccionada('linkedin');
            component.confirmarExtraccionSeleccionada();
            expect(autoMock.ejecutarCiclo).toHaveBeenCalledOnceWith({ fuentes: ['computrabajo', 'linkedin'], incluirEvaluacion: false });

            // Realizar ciclo completo con subconjunto -> ejecutarCiclo({ fuentes })
            component.ejecutandoCiclo.set(false);
            component.mostrarOverlayCiclo.set(false);
            autoMock.ejecutarCiclo.calls.reset();
            component.abrirPanel('ciclo', trigger);
            component.alternarFuenteSeleccionada('linkedin');
            component.confirmarCicloSeleccionado();
            expect(autoMock.ejecutarCiclo).toHaveBeenCalledOnceWith({ fuentes: ['linkedin'] });

            // Evaluar pendientes -> sin selector; bloqueado si pendientesGlobales === 0
            component.ejecutandoCiclo.set(false);
            component.mostrarOverlayCiclo.set(false);
            fixture.componentRef.setInput('pendientesGlobales', 0);
            component.abrirPanel('evaluar', trigger);
            component.confirmarEvaluacionPendientes();
            expect(evalMock.ejecutarEvaluacion).not.toHaveBeenCalled();

            fixture.componentRef.setInput('pendientesGlobales', 3);
            component.lecturaEvaluacion.set('confirmada');
            component.confirmarEvaluacionPendientes();
            expect(evalMock.ejecutarEvaluacion).toHaveBeenCalledTimes(1);

            // Si falla la prevalidación al confirmar, conserva el diálogo abierto y expone el error
            component.ejecutandoCiclo.set(false);
            component.mostrarOverlayCiclo.set(false);
            component.evaluando.set(false);
            component.enviandoSolicitudEvaluacion.set(false);
            scrapingMock.scrapearComputrabajo.calls.reset();
            autoMock.ejecutarCiclo.calls.reset();
            scrapingMock.obtenerPrevisualizacion.and.returnValue(throwError(() => new Error('Error de red')));
            component.abrirPanel('extraccion', trigger);
            component.alternarFuenteSeleccionada('computrabajo');
            component.confirmarExtraccionSeleccionada();
            expect(component.panelVisible()).toBe('extraccion');
            expect(component.errorPrevisualizacion()).toBeTruthy();
            expect(scrapingMock.scrapearComputrabajo).not.toHaveBeenCalled();

            component.errorPrevisualizacion.set(null);
            component.abrirPanel('ciclo', trigger);
            component.alternarFuenteSeleccionada('computrabajo');
            component.alternarFuenteSeleccionada('linkedin');
            component.confirmarCicloSeleccionado();
            expect(component.panelVisible()).toBe('ciclo');
            expect(component.errorPrevisualizacion()).toBeTruthy();
            expect(autoMock.ejecutarCiclo).not.toHaveBeenCalled();

            // Si la fuente deja de estar habilitada entre selección y confirmación, conserva el diálogo y avisa
            component.errorPrevisualizacion.set(null);
            component.previsualizacion.set(plataformasPrevia);
            scrapingMock.obtenerPrevisualizacion.and.returnValue(of({
                exito: true,
                datos: {
                    plataformas: plataformasPrevia.map(p => p.plataforma === 'computrabajo'
                        ? { ...p, habilitada: false, ejecutable: false }
                        : p),
                },
            }));
            component.abrirPanel('extraccion', trigger);
            component.alternarFuenteSeleccionada('computrabajo');
            component.confirmarExtraccionSeleccionada();
            expect(component.panelVisible()).toBe('extraccion');
            expect(component.errorPrevisualizacion()).toBeTruthy();
            expect(scrapingMock.scrapearComputrabajo).not.toHaveBeenCalled();

            // Cerrar (o cerrar y reabrir) mientras la prevalidación sigue en curso invalida el intento y evita envíos tardíos
            for (const escenario of ['una_fuente', 'multi_fuente', 'ciclo'] as const) {
                for (const reabrir of [false, true]) {
                    const diferido = new Subject<RespuestaApi<{ plataformas: ResumenBusqueda[] }>>();
                    scrapingMock.obtenerPrevisualizacion.and.returnValue(diferido);
                    scrapingMock.scrapearComputrabajo.calls.reset();
                    autoMock.ejecutarCiclo.calls.reset();
                    component.errorPrevisualizacion.set(null);
                    component.previsualizacion.set(plataformasPrevia);
                    const panel = escenario === 'ciclo' ? 'ciclo' : 'extraccion';
                    component.abrirPanel(panel, trigger);
                    component.alternarFuenteSeleccionada('computrabajo');
                    if (escenario !== 'una_fuente') component.alternarFuenteSeleccionada('linkedin');
                    if (escenario === 'ciclo') component.confirmarCicloSeleccionado();
                    else component.confirmarExtraccionSeleccionada();

                    component.cerrarPanel();
                    if (reabrir) component.abrirPanel(panel, trigger);
                    diferido.next({ exito: true, datos: { plataformas: plataformasPrevia } });
                    diferido.complete();

                    expect(scrapingMock.scrapearComputrabajo).not.toHaveBeenCalled();
                    expect(autoMock.ejecutarCiclo).not.toHaveBeenCalled();
                }
            }
        } finally {
            component.panelVisible.set(null);
            fixture.detectChanges();
            fixture.destroy();
        }
    });
});
