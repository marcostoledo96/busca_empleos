jest.mock('../../src/config/base-datos', () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock('node-cron', () => ({ validate: jest.fn(), createTask: jest.fn() }));
jest.mock('../../src/modelos/oferta', () => ({ crearOferta: jest.fn() }));
jest.mock('../../src/servicios/servicio-configuracion-busqueda', () => ({ resolverConfiguraciones: jest.fn() }));
jest.mock('../../src/servicios/servicio-scraping', () => ({
    ejecutarScrapingLinkedin: jest.fn(),
    ejecutarScrapingComputrabajo: jest.fn(),
    ejecutarScrapingIndeed: jest.fn(),
}));
jest.mock('../../src/servicios/servicio-evaluacion', () => ({
    obtenerProgresoEvaluacion: jest.fn(),
    evaluarOfertasPendientes: jest.fn(),
}));
jest.mock('../../src/servicios/servicio-notificacion-email', () => ({ enviarResumenCiclo: jest.fn() }));

const pool = require('../../src/config/base-datos');
const cron = require('node-cron');
const { CLAVES } = require('../../src/utils/bloqueo-concurrente');
const modeloHistorial = require('../../src/modelos/ejecucion-busqueda');
const modeloOferta = require('../../src/modelos/oferta');
const { resolverConfiguraciones } = require('../../src/servicios/servicio-configuracion-busqueda');
const scraping = require('../../src/servicios/servicio-scraping');
const evaluacion = require('../../src/servicios/servicio-evaluacion');
const email = require('../../src/servicios/servicio-notificacion-email');
const resultadosFuente = require('../../src/servicios/servicio-resultados-fuente');
const automatizacion = require('../../src/servicios/servicio-automatizacion');

let fila;
let actualizar;
let lockScraping;
let lockEvaluacion;

function cliente() {
    return { query: jest.fn().mockResolvedValue({ rows: [{ ok: true }] }), release: jest.fn() };
}

const cronGuardado = { activo: true, expresion_cron: '0 20 * * 2', zona_horaria: 'America/Argentina/Buenos_Aires' };
const resumenReinicio = { estado: 'interrumpida', motivoFinalizacion: 'reinicio', fuentes: [] };

function demora() {
    let notificar;
    let resolver;
    const iniciada = new Promise(resolve => { notificar = resolve; });
    const pendiente = new Promise(resolve => { resolver = resolve; });
    return { iniciada, resolver, esperar() { notificar(); return pendiente; } };
}

beforeEach(() => {
    jest.resetAllMocks();
    automatizacion._resetearEstado();
    fila = null;
    lockScraping = cliente();
    lockEvaluacion = cliente();
    pool.connect.mockResolvedValueOnce(lockScraping).mockResolvedValueOnce(lockEvaluacion);
    actualizar = jest.fn(async ([id, estado, resumen]) => {
        if (fila?.id !== id || fila.estado !== 'ejecutando') return { rowCount: 0 };
        fila = { ...fila, id, estado, resumen: JSON.parse(resumen), fin: 'confirmado' };
        return { rowCount: 1 };
    });
    pool.query.mockImplementation(async (sql, valores) => {
        if (sql.startsWith('INSERT')) {
            fila = { id: 172, tipo: valores[0], estado: 'ejecutando', fin: null, resumen: {} };
            return { rows: [fila] };
        }
        if (sql.includes("SET estado = 'interrumpida'")) {
            if (fila?.estado === 'ejecutando') {
                fila = { ...fila, estado: 'interrumpida', fin: 'reinicio', resumen: resumenReinicio };
                return { rowCount: 1 };
            }
            return { rowCount: 0 };
        }
        if (sql.startsWith('UPDATE')) return actualizar(valores);
        if (sql.includes('FROM configuracion_cron')) return { rows: [cronGuardado] };
        if (sql.startsWith('SELECT')) return { rows: fila ? [fila] : [] };
        if (sql.startsWith('DELETE')) return {};
        throw new Error('Consulta sintética inesperada.');
    });
    resolverConfiguraciones.mockResolvedValue({
        linkedin: { resumen: { plataforma: 'linkedin', nombre: 'LinkedIn', habilitada: true } },
    });
    scraping.ejecutarScrapingLinkedin.mockResolvedValue([]);
    modeloOferta.crearOferta.mockResolvedValue({ id: 1 });
    evaluacion.obtenerProgresoEvaluacion.mockReturnValue({ activo: false });
    evaluacion.evaluarOfertasPendientes.mockResolvedValue({ estado: 'completado', aprobadas: 0, rechazadas: 0, errores: 0 });
    email.enviarResumenCiclo.mockResolvedValue();
    cron.validate.mockReturnValue(true);
    cron.createTask.mockReturnValue({ start: jest.fn(), stop: jest.fn(), destroy: jest.fn(), getStatus: () => 'idle' });
});
afterEach(() => jest.restoreAllMocks());

test('otra instancia rehidrata el cron sin interrumpir el ciclo que conserva el lock de scraping', async () => {
    let retenido = false;
    lockScraping.query.mockImplementation(async sql => {
        retenido = sql.includes('pg_try_advisory_lock');
        return { rows: [{ ok: true }] };
    });
    const clienteArranque = cliente();
    clienteArranque.query.mockImplementation(async () => ({ rows: [{ ok: !retenido }] }));
    pool.connect.mockReset().mockResolvedValueOnce(lockScraping);
    const espera = demora();
    scraping.ejecutarScrapingLinkedin.mockImplementation(() => espera.esperar());
    const oferta = { titulo: 'Puesto junior', url: 'https://example.test/1' };
    const ciclo = automatizacion.ejecutarCicloCompleto();
    await espera.iniciada;
    const antes = { retenido, historial: await automatizacion.obtenerHistorial(), altas: modeloOferta.crearOferta.mock.calls.length };

    let instanciaB;
    jest.isolateModules(() => { instanciaB = require('../../src/servicios/servicio-automatizacion'); });
    pool.connect.mockResolvedValue(clienteArranque);
    const arranque = await instanciaB.rehidratar();
    const durante = await automatizacion.obtenerHistorial();
    pool.connect.mockResolvedValue(lockEvaluacion);
    espera.resolver([oferta]);
    const resultado = await ciclo;
    await instanciaB.rehidratar();

    expect(antes).toEqual({ retenido: true, historial: [{ id: 172, tipo: 'ciclo_manual', estado: 'ejecutando', fin: null, resumen: {} }], altas: 0 });
    expect(arranque).toMatchObject({ activo: true, expresionCron: cronGuardado.expresion_cron, errorCron: null });
    expect({ durante, resultado, progreso: automatizacion.obtenerProgreso(), correos: email.enviarResumenCiclo.mock.calls.length })
        .toMatchObject({ durante: antes.historial, resultado: { estado: 'completada', scraping: { guardadas: 1 },
            historial: { id: 172, guardado: true } }, progreso: { activo: false, porcentaje: 100 }, correos: 1 });
    expect(await automatizacion.obtenerHistorial()).toEqual([expect.objectContaining({ estado: 'completada', fin: 'confirmado' })]);
    expect(modeloOferta.crearOferta.mock.calls).toEqual([[oferta]]);
    expect(actualizar).toHaveBeenCalledTimes(1);
    expect(cron.createTask).toHaveBeenCalledTimes(1);
    expect(cron.createTask).toHaveBeenCalledWith(cronGuardado.expresion_cron, expect.any(Function), { timezone: cronGuardado.zona_horaria, noOverlap: true });
    expect(clienteArranque.query.mock.calls).toEqual([['SELECT pg_try_advisory_lock($1) AS ok', [CLAVES.OPERACION_SCRAPING]]]);
    expect(clienteArranque.release).toHaveBeenCalledTimes(1);
    expect(lockScraping.release).toHaveBeenCalledTimes(1);
    expect(retenido).toBe(false);
});

test('el arranque libre concilia una huérfana y poda en el cliente que mantiene el lock', async () => {
    const { id } = await modeloHistorial.iniciar('ciclo_manual');
    const ejecutarQuery = pool.query.getMockImplementation();
    lockScraping.query.mockImplementation(async (sql, valores) => {
        if (sql.includes('pg_try_advisory_lock')) return { rows: [{ ok: true }] };
        if (sql.includes('pg_advisory_unlock')) return { rows: [{ pg_advisory_unlock: true }] };
        return ejecutarQuery(sql, valores);
    });
    const arranque = await automatizacion.rehidratar();
    expect(await automatizacion.obtenerHistorial()).toEqual([
        { id, tipo: 'ciclo_manual', estado: 'interrumpida', fin: 'reinicio', resumen: resumenReinicio },
    ]);
    expect(lockScraping.query.mock.calls).toEqual([
        ['SELECT pg_try_advisory_lock($1) AS ok', [CLAVES.OPERACION_SCRAPING]],
        [expect.stringContaining("WHERE estado = 'ejecutando'")],
        [expect.stringContaining('LIMIT 20')],
        ['SELECT pg_advisory_unlock($1)', [CLAVES.OPERACION_SCRAPING]],
    ]);
    expect(pool.query.mock.calls.filter(([sql]) => /^(UPDATE|DELETE)/.test(sql))).toEqual([]);
    expect(lockScraping.release).toHaveBeenCalledTimes(1);
    expect(arranque).toMatchObject({ activo: true, errorCron: null });
    expect(modeloOferta.crearOferta).not.toHaveBeenCalled();
    expect(scraping.ejecutarScrapingLinkedin).not.toHaveBeenCalled();
    expect(email.enviarResumenCiclo).not.toHaveBeenCalled();
});

test('conservo el motivo de interrupción cuando el ejecutor rechaza antes de devolver un resultado', async () => {
    const fallo = new Error('Detalle interno sintético');
    await expect(resultadosFuente.conHistorial('individual', async () => { throw fallo; })).rejects.toBe(fallo);
    expect(await automatizacion.obtenerHistorial()).toEqual([{
        id: 172, tipo: 'individual', estado: 'error', fin: 'confirmado',
        resumen: { estado: 'error', motivoFinalizacion: 'interrupcion', fuentes: [], evaluacionGlobal: true },
    }]);
    expect(actualizar).toHaveBeenCalledTimes(1);
    expect(modeloOferta.crearOferta).not.toHaveBeenCalled();
    expect(email.enviarResumenCiclo).not.toHaveBeenCalled();
});

test('no publico cierre ni correo mientras el UPDATE terminal siga pendiente', async () => {
    const demoraUpdate = demora();
    const confirmar = actualizar.getMockImplementation();
    actualizar.mockImplementationOnce(async valores => {
        await demoraUpdate.esperar();
        return confirmar(valores);
    });
    const ciclo = automatizacion.ejecutarCicloCompleto();
    await demoraUpdate.iniciada;
    const durante = {
        progreso: automatizacion.obtenerProgreso(),
        estado: automatizacion.obtenerEstado(),
        historial: await automatizacion.obtenerHistorial(),
        correos: email.enviarResumenCiclo.mock.calls.length,
        liberaciones: lockScraping.release.mock.calls.length,
    };
    demoraUpdate.resolver();
    const resultado = await ciclo;
    expect(durante.progreso).toMatchObject({ activo: true, porcentaje: 99 });
    expect(durante.progreso).not.toHaveProperty('estado');
    expect(durante.estado).toMatchObject({ ultimaEjecucion: null, ultimoResultado: null });
    expect(durante.historial).toEqual([{ id: 172, tipo: 'ciclo_manual', estado: 'ejecutando', fin: null, resumen: {} }]);
    expect(durante.correos).toBe(0);
    expect(durante.liberaciones).toBe(0);
    expect(await automatizacion.obtenerHistorial()).toEqual([
        expect.objectContaining({ estado: 'sin_resultados', fin: 'confirmado' }),
    ]);
    expect(resultado.historial).toEqual({ id: 172, guardado: true });
    expect(automatizacion.obtenerProgreso()).toMatchObject({ activo: false, porcentaje: 100, estado: 'sin_resultados' });
    expect(automatizacion.obtenerEstado().ultimoResultado).toEqual(resultado);
    expect(email.enviarResumenCiclo).toHaveBeenCalledTimes(1);
    expect(email.enviarResumenCiclo).toHaveBeenCalledWith(resultado);
});

test('aunque el historial esté cerrado, mantengo la reserva hasta liberar el lock de scraping', async () => {
    const desbloqueo = demora();
    lockScraping.query.mockResolvedValueOnce({ rows: [{ ok: true }] }).mockImplementationOnce(() => desbloqueo.esperar());
    const ciclo = automatizacion.ejecutarCicloCompleto();
    await desbloqueo.iniciada;
    const progreso = automatizacion.obtenerProgreso();
    const estado = automatizacion.obtenerEstado();
    const correos = email.enviarResumenCiclo.mock.calls.length;
    const historial = await automatizacion.obtenerHistorial();
    const conflicto = await automatizacion.prepararCiclo().catch(error => error);
    desbloqueo.resolver();
    await ciclo;
    expect(progreso).toMatchObject({ activo: true, porcentaje: 99 });
    expect(progreso).not.toHaveProperty('estado');
    expect(estado.ultimoResultado).toBeNull();
    expect(correos).toBe(0);
    expect(historial[0]).toMatchObject({ estado: 'sin_resultados', fin: 'confirmado' });
    expect(conflicto).toMatchObject({ statusCode: 409, cicloId: progreso.cicloId });
    expect(pool.connect).toHaveBeenCalledTimes(2);
    expect(lockScraping.release).toHaveBeenCalledTimes(1);
    expect(automatizacion.obtenerProgreso()).toMatchObject({ activo: false, porcentaje: 100 });
    expect(email.enviarResumenCiclo).toHaveBeenCalledTimes(1);
});

test.each([
    ['fallo sin cierre', 'ejecutando', null],
    ['respuesta perdida tras confirmar', 'completada', 'confirmado'],
    ['ejecución ya interrumpida', 'interrumpida', 'reinicio'],
])('si no confirmo el UPDATE (%s), conservo las altas y no anuncio cierre durable', async (caso, estado, fin) => {
    const confirmar = actualizar.getMockImplementation();
    actualizar.mockImplementationOnce(async valores => {
        if (estado === 'interrumpida') {
            fila = { ...fila, estado, fin };
            return { rowCount: 0 };
        }
        if (estado === 'completada') await confirmar(valores);
        throw new Error(caso);
    });
    scraping.ejecutarScrapingLinkedin.mockResolvedValue([{ titulo: 'Puesto junior', url: 'https://example.test/1' }]);
    const resultado = await automatizacion.ejecutarCicloCompleto();
    const error = 'No pude finalizar el historial; el resultado de scraping se conserva.';
    expect(resultado).toMatchObject({ exito: false, estado: 'error', estadoScraping: 'completada', scraping: { guardadas: 1 },
        historial: { id: 172, guardado: false, error } });
    expect(automatizacion.obtenerEstado().ultimoResultado).toEqual(resultado);
    expect(automatizacion.obtenerProgreso()).toMatchObject({ activo: false, porcentaje: 99, estado: 'error', error });
    expect(await automatizacion.obtenerHistorial()).toEqual([
        expect.objectContaining({ id: 172, tipo: 'ciclo_manual', estado, fin }),
    ]);
    expect(actualizar).toHaveBeenCalledTimes(1);
    expect(modeloOferta.crearOferta).toHaveBeenCalledTimes(1);
    expect(pool.query.mock.calls.some(([sql]) => sql.startsWith('DELETE'))).toBe(false);
    expect(lockScraping.release).toHaveBeenCalledTimes(1);
    expect(email.enviarResumenCiclo).not.toHaveBeenCalled();
});

test('conservo y notifico el cierre durable aunque falle la poda posterior', async () => {
    const ejecutarQuery = pool.query.getMockImplementation();
    pool.query.mockImplementation((sql, valores) => sql.startsWith('DELETE')
        ? Promise.reject(new Error('BD sintética')) : ejecutarQuery(sql, valores));
    const aviso = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const resultado = await automatizacion.ejecutarCicloCompleto();
    expect(resultado).toMatchObject({ estado: 'sin_resultados', exito: true, historial: { id: 172, guardado: true } });
    expect(await automatizacion.obtenerHistorial()).toEqual([
        expect.objectContaining({ estado: 'sin_resultados', fin: 'confirmado' }),
    ]);
    expect(automatizacion.obtenerProgreso()).toMatchObject({ activo: false, porcentaje: 100, estado: 'sin_resultados' });
    expect(email.enviarResumenCiclo).toHaveBeenCalledTimes(1);
    expect(email.enviarResumenCiclo).toHaveBeenCalledWith(resultado);
    expect(aviso.mock.calls).toEqual([['[Historial] No pude acotar el historial después de confirmar la ejecución.']]);
});

test('un rechazo escapado después de guardar una fuente no descarta las otras ni inventa totales', async () => {
    const ofertas = [1, 2, 3].map(id => ({ titulo: 'Puesto junior', url: `https://example.test/${id}` }));
    resolverConfiguraciones.mockResolvedValue({
        linkedin: { resumen: { plataforma: 'linkedin', nombre: 'LinkedIn', habilitada: true } },
        computrabajo: { resumen: { plataforma: 'computrabajo', nombre: 'Computrabajo', habilitada: true } },
        indeed: { resumen: { plataforma: 'indeed', nombre: 'Indeed', habilitada: true } },
    });
    scraping.ejecutarScrapingLinkedin.mockResolvedValue([ofertas[0]]);
    scraping.ejecutarScrapingComputrabajo.mockResolvedValue([ofertas[1]]);
    scraping.ejecutarScrapingIndeed.mockResolvedValue([ofertas[2]]);
    const ejecutar = resultadosFuente.ejecutarFuente;
    jest.spyOn(resultadosFuente, 'ejecutarFuente').mockImplementation(async (...args) => {
        const fuente = await ejecutar(...args);
        if (args[0] === 'computrabajo') throw new Error('Detalle interno sintético');
        return fuente;
    });

    const resultado = await automatizacion.ejecutarCicloCompleto().catch(error => error);
    const fallo = 'No pude completar Computrabajo ni confirmar sus conteos.';
    expect(resultado).toMatchObject({ exito: false, estado: 'parcial', estadoScraping: 'parcial',
        scraping: { linkedin: 1, computrabajo: null, indeed: 1, totalExtraidas: null, guardadas: null,
            actualizadas: null, reapariciones: null, duplicadas: null, descartadasPorIdioma: null },
        erroresGuardado: null, errores: [fallo], historial: { guardado: true } });
    const fuentes = [
        expect.objectContaining({ plataforma: 'linkedin', estado: 'completada', nuevas: 1 }),
        expect.objectContaining({ plataforma: 'computrabajo', estado: 'error', motivoFinalizacion: 'interrupcion',
            nuevas: null, erroresGuardado: null, totalExtraidas: null }),
        expect.objectContaining({ plataforma: 'indeed', estado: 'completada', nuevas: 1 }),
    ];
    expect(resultado.fuentes).toEqual(fuentes);
    const [durable] = await automatizacion.obtenerHistorial();
    expect(durable).toMatchObject({ estado: 'parcial', resumen: { fuentes } });
    expect(durable.resumen.fuentes[1].errores).toEqual([{ tipo: 'interno' }]);
    expect(modeloOferta.crearOferta.mock.calls).toEqual(ofertas.map(oferta => [oferta]));
    expect(evaluacion.evaluarOfertasPendientes).toHaveBeenCalledTimes(1);
    expect(automatizacion.obtenerEstado().ultimoResultado).toEqual(resultado);
    expect(automatizacion.obtenerProgreso().pasos).toEqual(expect.arrayContaining([
        expect.objectContaining({ nombre: 'guardado', estado: 'error', extraidas: null }),
    ]));
    expect(JSON.stringify(resultado)).not.toContain('Detalle interno sintético');
    expect(email.enviarResumenCiclo).toHaveBeenCalledTimes(1);
    const { armarResumenEmail } = jest.requireActual('../../src/servicios/servicio-notificacion-email');
    const aviso = armarResumenEmail(email.enviarResumenCiclo.mock.calls[0][0]);
    expect(aviso.asunto).toContain('(sin confirmar extraídas, sin confirmar guardadas)');
    expect(aviso.html).toContain('Guardadas (nuevas):</strong> sin confirmar');
    expect(aviso.texto).toContain('Guardadas (nuevas): sin confirmar');
    expect(aviso.texto).toContain(fallo);
    expect(aviso.texto).not.toContain('Sin errores');
});

test('registro cancelación de evaluación sin cambiar el estado terminal del ciclo ni confundir pendientes con rechazos', async () => {
    const resumen = { estado: 'cancelado', pendientes: 2, errores: 0, rechazadas: 0, aprobadas: 1 };
    evaluacion.evaluarOfertasPendientes.mockResolvedValue(resumen);
    const resultado = await automatizacion.ejecutarCicloCompleto();
    expect(resultado).toMatchObject({ exito: false, estado: 'parcial', estadoEvaluacion: 'cancelada', evaluacion: resumen });
    expect(await automatizacion.obtenerHistorial()).toEqual([
        expect.objectContaining({ estado: 'parcial', fin: 'confirmado', resumen: expect.objectContaining({
            estadoEvaluacion: 'cancelada', motivoFinalizacion: 'cancelacion',
        }) }),
    ]);
});
