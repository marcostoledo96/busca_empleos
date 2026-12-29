jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ connect: jest.fn(), query: jest.fn() }));
jest.mock('../../src/config/deepseek', () => ({ ...jest.requireActual('../../src/config/deepseek'), consultarDeepSeek: jest.fn() }));
jest.mock('../../src/modelos/oferta');
jest.mock('../../src/modelos/preferencia');
jest.mock('../../src/modelos/evaluacion-cache');
jest.mock('../../src/modelos/evaluacion-lote');
jest.mock('node-cron');
jest.mock('../../src/modelos/configuracion-cron');
jest.mock('../../src/modelos/ejecucion-busqueda', () => ({
    iniciar: jest.fn(async () => ({ id: 1 })), finalizar: jest.fn(async () => {}), listar: jest.fn(),
}));
jest.mock('../../src/servicios/servicio-scraping');
jest.mock('../../src/servicios/servicio-notificacion-email');
const pool = require('../../src/config/base-datos');
const proveedor = require('../../src/config/deepseek');
const ofertas = require('../../src/modelos/oferta');
const preferencias = require('../../src/modelos/preferencia');
const lotes = require('../../src/modelos/evaluacion-lote');
const scraping = require('../../src/servicios/servicio-scraping');
const email = require('../../src/servicios/servicio-notificacion-email');
const bloqueo = require('../../src/utils/bloqueo-concurrente');
const servicio = require('../../src/servicios/servicio-evaluacion');
const automatizacion = require('../../src/servicios/servicio-automatizacion');
const controlador = require('../../src/controladores/controlador-evaluacion');
let propietarios;
let clientes;
const APROBACION = JSON.stringify({ m: true, p: 80, r: 'TypeScript', o: 'TypeScript', c: ['stack_tecnologico', 'TypeScript'] });
function diferida() {
    let resolver;
    const promesa = new Promise(resolve => { resolver = resolve; });
    return { promesa, resolver };
}
function respuesta() {
    return { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
}
beforeEach(() => {
    jest.clearAllMocks();
    propietarios = new Map();
    clientes = [];
    pool.query.mockResolvedValue({ rows: [] });
    pool.connect.mockImplementation(async () => {
        const cliente = { release: jest.fn(), query: jest.fn(async (sql, params = []) => {
            const clave = params[0];
            if (sql.includes('pg_try_advisory_lock')) {
                const actual = propietarios.get(clave);
                const ok = !actual || actual === cliente;
                if (ok) propietarios.set(clave, cliente);
                return { rows: [{ ok }] };
            }
            if (propietarios.get(clave) === cliente) propietarios.delete(clave);
            return { rows: [] };
        }) };
        clientes.push(cliente);
        return cliente;
    });
    preferencias.obtenerPreferencias.mockResolvedValue({ stack_tecnologico: ['TypeScript'] });
    ofertas.obtenerOfertasPendientes.mockResolvedValue([{ id: 1, titulo: 'Desarrollo junior', descripcion: 'TypeScript', modalidad: 'remoto' }]);
    lotes.crearLote.mockResolvedValue({ id: 1 });
    lotes.actualizarProgreso.mockResolvedValue();
    lotes.finalizarLote.mockResolvedValue();
    for (const fn of Object.values(scraping)) if (jest.isMockFunction(fn)) fn.mockResolvedValue([]);
    email.enviarResumenCiclo.mockResolvedValue();
});
test('automatización conserva el mutex hasta terminar el proveedor y rechaza selección y reset', async () => {
    const entrada = diferida();
    const salida = diferida();
    proveedor.consultarDeepSeek.mockImplementation(() => { entrada.resolver(); return salida.promesa; });
    const trabajo = automatizacion.ejecutarCicloCompleto();
    await entrada.promesa;
    const progreso = servicio.obtenerProgresoEvaluacion();
    const seleccion = respuesta();
    const reset = respuesta();
    await controlador.ejecutarEvaluacion({ body: { ids: [1] } }, seleccion);
    await controlador.resetearEvaluaciones({ body: {} }, reset);
    const retenido = propietarios.get(bloqueo.CLAVES.EVALUACION_OFERTAS) || null;
    salida.resolver(APROBACION);
    await trabajo;
    expect(retenido).not.toBeNull();
    expect(seleccion.status).toHaveBeenCalledWith(409);
    expect(reset.status).toHaveBeenCalledWith(409);
    expect(ofertas.obtenerOfertasSeleccionadas).not.toHaveBeenCalled();
    expect(ofertas.resetearEvaluacionesPorDias).not.toHaveBeenCalled();
    expect(progreso.activo).toBe(true);
    expect(proveedor.consultarDeepSeek).toHaveBeenCalledTimes(1);
    expect(propietarios.get(bloqueo.CLAVES.EVALUACION_OFERTAS) || null).toBeNull();
    expect(propietarios.size).toBe(0);
    for (const cliente of clientes) expect(cliente.release).toHaveBeenCalledTimes(1);
});
test.each([false, true])('retengo el mutex durante finalización con cancelación o error: %s', async errorEscritura => {
    const entrada = diferida();
    const salida = diferida();
    const finalizando = diferida();
    const finalizado = diferida();
    const escribiendo = diferida();
    const escritura = diferida();
    proveedor.consultarDeepSeek.mockImplementation(() => { entrada.resolver(); return salida.promesa; });
    ofertas.actualizarEvaluacion.mockImplementation(async () => {
        escribiendo.resolver();
        await escritura.promesa;
        if (errorEscritura) throw new Error('Falla de escritura');
        return { id: 1 };
    });
    lotes.finalizarLote.mockImplementation(() => { finalizando.resolver(); return finalizado.promesa; });
    const trabajo = automatizacion.ejecutarCicloCompleto();
    await entrada.promesa;
    salida.resolver(APROBACION);
    await escribiendo.promesa;
    await servicio.cancelarEvaluacionPendiente();
    escritura.resolver();
    await finalizando.promesa;
    expect(propietarios.get(bloqueo.CLAVES.EVALUACION_OFERTAS) || null).not.toBeNull();
    const competidor = await bloqueo.intentarAdquirirLock(bloqueo.CLAVES.EVALUACION_OFERTAS);
    expect(competidor.ok).toBe(false);
    finalizado.resolver();
    const resultado = await trabajo;
    expect(lotes.finalizarLote).toHaveBeenCalledWith(1, errorEscritura ? 'error' : 'cancelado');
    expect(resultado.exito).toBe(false);
    expect(resultado.errores).toEqual([errorEscritura
        ? 'Error en evaluación: Falla de escritura'
        : 'La evaluación fue cancelada. Conservo los resultados parciales.']);
    if (errorEscritura) {
        expect(resultado.evaluacion).toBeNull();
        expect(servicio.obtenerProgresoEvaluacion()).toMatchObject({
            activo: false, estado: 'error', evaluadas: 0, pendientes: 1,
            mensaje_error: 'Falla de escritura',
        });
    } else {
        expect(resultado.evaluacion).toMatchObject({
            activo: false, estado: 'cancelado', total: 1, evaluadas: 1,
            aprobadas: 1, rechazadas: 0, errores: 0, pendientes: 0,
            detalle: [expect.objectContaining({ id: 1, estado: 'aprobada', error: false })],
        });
    }
    expect(automatizacion.obtenerProgreso()).toMatchObject({
        activo: false, porcentaje: 100,
        evaluacion: { total: 1, procesadas: errorEscritura ? 0 : 1, porcentaje: errorEscritura ? 0 : 100,
            errores: 0, estado: errorEscritura ? 'error' : 'cancelado' },
        pasos: expect.arrayContaining([
            expect.objectContaining({ nombre: 'evaluacion', estado: 'error', extraidas: errorEscritura ? 0 : 1 }),
        ]),
    });
    expect(resultado.scraping.totalExtraidas).toBe(0);
    expect(email.enviarResumenCiclo).toHaveBeenCalledWith(resultado);
    expect(automatizacion.obtenerEstado().ultimoResultado).toEqual(resultado);
    expect(propietarios.get(bloqueo.CLAVES.EVALUACION_OFERTAS) || null).toBeNull();
    expect(propietarios.size).toBe(0);
    for (const cliente of clientes) expect(cliente.release).toHaveBeenCalledTimes(1);
});
test('el ciclo conserva su propio snapshot durante la selección, el proceso y después de un lote manual', async () => {
    const seleccionando = diferida();
    const seleccion = diferida();
    const novena = diferida();
    const continuar = diferida();
    const candidatas = Array.from({ length: 40 }, (_, i) => ({
        id: i + 1, titulo: 'Desarrollo junior', descripcion: 'TypeScript', modalidad: 'remoto',
    }));
    ofertas.obtenerOfertasPendientes.mockImplementationOnce(() => {
        seleccionando.resolver();
        return seleccion.promesa;
    });
    let llamadas = 0;
    proveedor.consultarDeepSeek.mockImplementation(async () => {
        if (++llamadas === 9) {
            novena.resolver();
            await continuar.promesa;
        }
        return APROBACION;
    });
    ofertas.actualizarEvaluacion.mockResolvedValueOnce(null).mockResolvedValue(undefined);

    const trabajo = automatizacion.ejecutarCicloCompleto();
    await seleccionando.promesa;
    const preparando = automatizacion.obtenerProgreso();
    seleccion.resolver(candidatas);
    await novena.promesa;
    const procesando = automatizacion.obtenerProgreso();
    servicio.cancelarEvaluacionPendiente();
    continuar.resolver();
    await trabajo;
    const terminado = automatizacion.obtenerProgreso();

    const manual = diferida();
    const original = lotes.finalizarLote.getMockImplementation();
    lotes.finalizarLote.mockImplementationOnce(async () => { manual.resolver(); });
    const res = respuesta();
    ofertas.obtenerOfertasSeleccionadas.mockResolvedValueOnce([candidatas[0]]);
    await controlador.ejecutarEvaluacion({ body: { ids: [1] } }, res);
    await manual.promesa;
    await new Promise(resolve => setImmediate(resolve));
    lotes.finalizarLote.mockImplementation(original);

    expect(res.status).not.toHaveBeenCalled();
    expect(res.json).toHaveBeenCalledWith({ exito: true, mensaje: 'Evaluación iniciada.', cantidad: 1, en_curso: true, periodo_dias: 30 });
    expect(preparando).toMatchObject({
        cicloId: expect.any(String), evaluacion: { total: null, estado: 'activo' },
    });
    expect(procesando).toMatchObject({
        cicloId: preparando.cicloId, evaluacion: { total: 40, procesadas: 8, porcentaje: 20, errores: 0, estado: 'activo' },
    });
    expect(terminado).toMatchObject({
        activo: false, cicloId: preparando.cicloId,
        evaluacion: { total: 40, procesadas: 8, porcentaje: 20, errores: 0, estado: 'cancelado' },
    });
    expect(servicio.obtenerProgresoEvaluacion()).toMatchObject({ total: 1, procesadas: 1, porcentaje: 100 });
    expect(automatizacion.obtenerProgreso()).toEqual(terminado);
    terminado.evaluacion.procesadas = 0;
    expect(automatizacion.obtenerProgreso().evaluacion.procesadas).toBe(8);
});

test('una nueva reserva no hereda el lote anterior; sólo el worker confirma que no hay pendientes', async () => {
    const anterior = automatizacion.obtenerProgreso().cicloId;
    const fuentes = await automatizacion.prepararCiclo();
    const reserva = automatizacion.obtenerProgreso();
    ofertas.obtenerOfertasPendientes.mockResolvedValueOnce([]);
    const resultado = await automatizacion.ejecutarCicloCompleto({}, fuentes);
    expect(reserva).toMatchObject({ activo: true, cicloId: expect.any(String), evaluacion: null });
    expect(reserva.cicloId).not.toBe(anterior);
    expect(resultado.evaluacion).toMatchObject({ estado: 'completado', total: 0 });
    expect(automatizacion.obtenerProgreso()).toMatchObject({ activo: false, cicloId: reserva.cicloId,
        evaluacion: { estado: 'completado', total: 0, procesadas: 0, errores: 0, porcentaje: 0 } });
    expect(proveedor.consultarDeepSeek).not.toHaveBeenCalled();
});

test('automatización no entra al worker cuando otro cliente tiene el mutex', async () => {
    const lock = await bloqueo.intentarAdquirirLock(bloqueo.CLAVES.EVALUACION_OFERTAS);
    const previo = servicio.obtenerProgresoEvaluacion();
    const resultado = await automatizacion.ejecutarCicloCompleto();
    await bloqueo.liberarBloqueoSeguro(lock.client, bloqueo.CLAVES.EVALUACION_OFERTAS);
    expect(resultado.errores).toEqual(expect.arrayContaining([expect.stringContaining('evaluación en curso')]));
    expect(ofertas.obtenerOfertasPendientes).not.toHaveBeenCalled();
    expect(servicio.obtenerProgresoEvaluacion()).toEqual(previo);
    expect(automatizacion.obtenerProgreso()).toMatchObject({ activo: false, cicloId: expect.any(String), evaluacion: null });
});
