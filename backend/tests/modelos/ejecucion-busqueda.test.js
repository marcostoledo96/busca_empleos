jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
const pool = require('../../src/config/base-datos');
const modelo = require('../../src/modelos/ejecucion-busqueda');
beforeEach(() => jest.resetAllMocks());
test('sanitizo con lista permitida sin ofertas, credenciales, snapshots ni errores textuales', () => {
    const resumen = modelo.sanitizarResumen({ estado: 'parcial', token: 'NO_GUARDAR', configuracion: { secreto: 'NO_GUARDAR' },
        fuentes: [{ plataforma: 'linkedin', estado: 'parcial', nuevas: 1, actualizadas: 2, reapariciones: 3,
            peticionesRealizadas: null, ofertas: [{ descripcion: 'NO_GUARDAR' }],
            errores: [{ tipo: 'http', codigoHttp: 503, mensaje: 'NO_GUARDAR' }],
            resultadosConsultas: [{ consulta: 'junior', estado: 'error', peticionesRealizadas: 1, totalCrudos: 0,
                errores: [{ tipo: 'red', mensaje: 'NO_GUARDAR' }] }] }] });
    expect(resumen).toMatchObject({ estado: 'parcial', fuentes: [{ nuevas: 1, actualizadas: 2, reapariciones: 3, peticionesRealizadas: null,
        errores: [{ tipo: 'http', codigoHttp: 503 }], resultadosConsultas: [{ consulta: 'junior' }] }] });
    expect(JSON.stringify(resumen)).not.toContain('NO_GUARDAR');
});
test.each([
    ['bumeran', 'http', 403, 'sin_run_id', { faseActor: 'sin_run_id' }],
    ['bumeran', 'http', 403, 'con_run_id', { faseActor: 'con_run_id' }],
    ['bumeran', 'http', 403, 'NO_GUARDAR', {}],
    ['bumeran', 'http', 403, undefined, {}],
    ['bumeran', 'http', 429, 'con_run_id', {}],
    ['bumeran', 'actor', 403, 'con_run_id', {}],
    ['linkedin', 'http', 403, 'sin_run_id', {}],
])('historial sanea la fase para %s %s %i %s', (plataforma, tipo, codigoHttp, faseActor, fase) => {
    const errores = [{ tipo, codigoHttp, faseActor, runId: 'NO_GUARDAR', mensaje: 'NO_GUARDAR', abortado: true }];
    const resumen = modelo.sanitizarResumen({ estado: 'error', fuentes: [{
        plataforma, estado: 'error', errores, resultadosConsultas: [{ consulta: 'qa', estado: 'error', errores }],
    }] });
    const esperado = [{ tipo, codigoHttp, ...fase }];
    expect(resumen.fuentes[0].errores).toEqual(esperado);
    expect(resumen.fuentes[0].resultadosConsultas[0].errores).toEqual(esperado);
    expect(JSON.stringify(resumen)).not.toContain('NO_GUARDAR');
});

test.each([
    [null, null, null, null], ['error', 0, 'error', 0], ['completada', 2, 'completada', 2],
    ['NO_GUARDAR', 'NO_GUARDAR', 'error', null], [undefined, undefined, 'error', null],
])('conservo estado de consulta %s y elegibles %s sin inventar éxito ni error', (estado, elegibles, estadoEsperado, elegiblesEsperados) => {
    const resumen = modelo.sanitizarResumen({ estado: 'sin_resultados', fuentes: [{
        plataforma: 'linkedin', estado: 'sin_resultados', errores: [],
        resultadosConsultas: [{ consulta: 'qa', estado, totalElegibles: elegibles,
            errores: estado === 'error' ? [{ tipo: 'http', codigoHttp: 503, mensaje: 'NO_GUARDAR' }] : [],
            token: 'NO_GUARDAR', ofertas: ['NO_GUARDAR'] }],
    }] });
    expect(resumen.fuentes[0].resultadosConsultas[0]).toEqual({
        consulta: 'qa', estado: estadoEsperado, totalElegibles: elegiblesEsperados,
        peticionesRealizadas: null, totalCrudos: null,
        errores: estado === 'error' ? [{ tipo: 'http', codigoHttp: 503 }] : [],
    });
    expect(JSON.stringify(resumen)).not.toContain('NO_GUARDAR');
});
test('conservo motivo de evaluación global fallida separado de las fuentes correctas', () => {
    const resumen = modelo.sanitizarResumen({ estado: 'parcial', estadoScraping: 'completada', estadoEvaluacion: 'error', fuentes: [] });
    expect(resumen).toMatchObject({ estado: 'parcial', estadoScraping: 'completada', estadoEvaluacion: 'error', motivoFinalizacion: 'evaluacion' });
});
test.each([
    ['interrupcion', undefined, 'interrupcion'],
    ['NO_GUARDAR', undefined, 'error'],
    ['NO_GUARDAR', 'error', 'evaluacion'],
    [undefined, 'cancelada', 'cancelacion'],
])('saneo motivo de cierre explícito %s con estado de evaluación %s', (motivoFinalizacion, estadoEvaluacion, esperado) => {
    const resumen = modelo.sanitizarResumen({ estado: 'error', estadoEvaluacion, motivoFinalizacion, fuentes: [] });
    expect(resumen).toEqual({ estado: 'error', estadoScraping: undefined, estadoEvaluacion,
        motivoFinalizacion: esperado, fuentes: [], evaluacionGlobal: true });
});
test('no sobreescribo una ejecución interrumpida con éxito tardío', async () => {
    pool.query.mockResolvedValue({ rowCount: 0 });
    await expect(modelo.finalizar(1, { estado: 'completada', fuentes: [] })).rejects.toThrow('ya no está activa');
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls[0][0]).toContain("AND estado = 'ejecutando'");
});
test('al reiniciar también acoto las ejecuciones interrumpidas', async () => {
    pool.query.mockResolvedValue({ rowCount: 25 });
    await modelo.interrumpirPendientes();
    expect(pool.query).toHaveBeenCalledTimes(2);
    const [[actualizar], [podar]] = pool.query.mock.calls;
    expect(actualizar).toContain("SET estado = 'interrumpida', fin = clock_timestamp()");
    expect(actualizar).toContain("WHERE estado = 'ejecutando'");
    expect(actualizar).toContain('{"estado":"interrumpida","motivoFinalizacion":"reinicio","fuentes":[]}');
    expect(podar).toContain("WHERE estado <> 'ejecutando'");
    expect(podar).toContain('LIMIT 20');
});
test('conservo cancelación y checkpoint GetOnBrd saneado sin metadatos arbitrarios', () => {
    const resumen = modelo.sanitizarResumen({ estado: 'cancelada', fuentes: [{ plataforma: 'getonbrd', estado: 'cancelada',
        motivoFinalizacion: 'cancelacion', checkpoint: { termino_indice: 2, termino: 'qa', pagina_confirmada: 1,
            pagina_siguiente: 2, item_offset: 3, secreto: 'NO_GUARDAR' }, errores: [{ tipo: 'cancelacion' }] }] });
    expect(resumen).toMatchObject({ estado: 'cancelada', fuentes: [{ estado: 'cancelada', motivoFinalizacion: 'cancelacion',
        checkpoint: { termino_indice: 2, termino: 'qa', pagina_confirmada: 1, pagina_siguiente: 2, item_offset: 3 } }] });
    expect(JSON.stringify(resumen)).not.toContain('NO_GUARDAR');
});

test('un fallo de lectura se propaga, no devuelvo lista vacía', async () => {
    pool.query.mockRejectedValue(new Error('BD sintética'));
    await expect(modelo.listar()).rejects.toThrow('BD sintética');
});
