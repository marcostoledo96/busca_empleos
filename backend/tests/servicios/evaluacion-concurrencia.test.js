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
const entornoOriginal = process.env;
process.env = { ...entornoOriginal, DEEPSEEK_API_KEY: 'clave-sintetica-cas' };
const proveedor = require('../../src/config/deepseek');
process.env = entornoOriginal;
const ofertas = require('../../src/modelos/oferta');
const cache = require('../../src/modelos/evaluacion-cache');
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

describe('CAS de requisitos del lote', () => {
    const aviso = {
        id: 196, titulo: 'Desarrollo Junior', descripcion: 'TypeScript para desarrollar aplicaciones.',
        descripcion_modificada_en: '2026-01-01T12:00:00.000Z', modalidad: 'remoto', plataforma: 'linkedin',
        datos_crudos: { requirements: 'TypeScript' }, estado_evaluacion: 'pendiente',
    };
    const historial = {
        estado_evaluacion: 'aprobada', razon_evaluacion: 'Decisión previa', porcentaje_match: 70,
        fecha_evaluacion: '2025-12-30T12:00:00.000Z', firma_criterios_evaluacion: 'firma-previa',
        explicacion_evaluacion: { decision_binaria: true }, evaluacion_error_mensaje: 'Fallo previo',
    };
    const respuestas = {
        válida: APROBACION, insuficiente: '{"m":null,"r":"perfil"}', inválida: '{"m":true}',
    };
    let fila;
    let escritas;
    let fetchSimulado;

    beforeEach(() => {
        fila = structuredClone(aviso);
        escritas = [];
        const modelo = jest.requireActual('../../src/modelos/oferta');
        ofertas.actualizarEvaluacion.mockImplementation(modelo.actualizarEvaluacion);
        ofertas.registrarErrorEvaluacion.mockImplementation(modelo.registrarErrorEvaluacion);
        proveedor.consultarDeepSeek.mockImplementation(jest.requireActual('../../src/config/deepseek').consultarDeepSeek);
        fetchSimulado = jest.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 401, headers: { get: () => null } });
        const entradas = new Map();
        cache.buscarCache.mockImplementation(async (...clave) => entradas.get(JSON.stringify(clave)));
        cache.guardarCache.mockImplementation(async (...args) => {
            expect(escritas).toEqual(['decisión']);
            entradas.set(JSON.stringify(args.slice(0, 3)), args[3]);
        });
        pool.query.mockImplementation(async (sql, params) => {
            if (!sql.startsWith('UPDATE ofertas')) throw new Error('Consulta no prevista en el doble SQL');
            const soloError = sql.includes('SET evaluacion_error_mensaje');
            expect(params[soloError ? 2 : 11]).toBe(fila.descripcion);
            expect(params[soloError ? 4 : 13]).toBe(fila.descripcion_modificada_en);
            const where = sql.split('WHERE')[1].split('RETURNING')[0];
            for (const campo of ['requirements', 'requisitos']) {
                const guardia = where.match(new RegExp(`AND datos_crudos\\s*->\\s*'${campo}' IS NOT DISTINCT FROM \\$(\\d+)::jsonb`));
                if (guardia && params[Number(guardia[1]) - 1] !== (JSON.stringify(fila.datos_crudos?.[campo]) ?? null)) {
                    return { rows: [] };
                }
            }
            escritas.push(soloError ? 'error' : 'decisión');
            if (soloError) fila.evaluacion_error_mensaje = params[0];
            else Object.assign(fila, { estado_evaluacion: params[0], razon_evaluacion: params[1], porcentaje_match: params[2],
                evaluacion_error_mensaje: params[4], firma_criterios_evaluacion: params[9], explicacion_evaluacion: JSON.parse(params[10]) });
            return { rows: [structuredClone(fila)] };
        });
    });
    afterEach(() => jest.restoreAllMocks());

    function iniciarHttp(tipo) {
        const entrada = diferida();
        const salida = diferida();
        fetchSimulado.mockImplementationOnce(() => { entrada.resolver(); return salida.promesa; });
        return { entrada: entrada.promesa, contestar: () => salida.resolver({
            ok: tipo !== 'técnica', status: tipo === 'técnica' ? 401 : 200, headers: { get: () => null },
            json: async () => ({ model: 'deepseek-flash', choices: [{ finish_reason: 'stop', message: { content: respuestas[tipo] } }],
                usage: { prompt_tokens: 100, completion_tokens: 20, completion_tokens_details: { reasoning_tokens: 5 } } }),
        }) };
    }

    test.each(['requirements', 'requisitos'].flatMap(campo => [
        ['válida', false], ['insuficiente', false], ['insuficiente', true], ['inválida', false], ['técnica', true],
    ].map(([tipo, previa]) => [campo, tipo, previa])))('descarta %s editado en vuelo: respuesta %s, decisión previa %s', async (campo, tipo, previa) => {
        if (previa) Object.assign(fila, historial);
        const oferta = structuredClone(fila);
        const http = iniciarHttp(tipo);
        const lote = servicio.evaluarOfertasPendientes([oferta]);
        await http.entrada;
        fila.datos_crudos[campo] = 'PHP';
        http.contestar();
        const resultado = await lote;

        expect(resultado).toMatchObject({ procesadas: 1, pendientes: 1, evaluadas: 0, aprobadas: 0, rechazadas: 0,
            errores: 0, supersedidas: 1, metricas_lote: {
                intentos_http: 1, ofertas_consultadas: 1, decisiones_validas: 0, avisos_insuficientes: 0, supersedidas: 1,
                fallos_finales_por_causa: {}, uso_disponible: tipo === 'técnica'
                    ? { tokens_entrada: 0, tokens_salida: 0, tokens_razonamiento: 0, intentos_con_uso: 0, intentos_sin_uso: 1 }
                    : { tokens_entrada: 100, tokens_salida: 20, tokens_razonamiento: 5, intentos_con_uso: 1, intentos_sin_uso: 0 },
            },
        });
        expect(resultado.detalle).toEqual([{ id: aviso.id, titulo: aviso.titulo, estado: 'supersedida_concurrencia',
            razon: 'Evaluación descartada porque la oferta fue modificada concurrentemente; se conserva pendiente para el nuevo texto.',
            error: false, supersedida: true }]);
        expect(fetchSimulado).toHaveBeenCalledTimes(1);
        expect(pool.query).toHaveBeenCalledTimes(1);
        const [sql] = pool.query.mock.calls[0];
        expect(sql).toContain(!previa ? 'SET estado_evaluacion' : 'SET evaluacion_error_mensaje');
        expect(escritas).toEqual([]);
        expect(fila).toEqual({ ...oferta, datos_crudos: { ...oferta.datos_crudos, [campo]: 'PHP' } });
        expect(cache.guardarCache).not.toHaveBeenCalled();
    });

    test('conserva la entrada de la consulta y cachea sólo después de aplicar el resultado una vez', async () => {
        fila.datos_crudos = { requirements: ['TypeScript'], requisitos: null };
        const oferta = structuredClone(fila);
        const http = iniciarHttp('válida');
        const lote = servicio.evaluarOfertasPendientes([oferta]);
        await http.entrada;
        oferta.datos_crudos.requirements.push('Java obligatorio');
        fila.datos_crudos.dato_ajeno = 'editado';
        http.contestar();

        expect(await lote).toMatchObject({ aprobadas: 1, rechazadas: 0, errores: 0, supersedidas: 0 });
        expect(fila).toMatchObject({ estado_evaluacion: 'aprobada', porcentaje_match: 80, datos_crudos: {
            requirements: ['TypeScript'], requisitos: null, dato_ajeno: 'editado',
        } });
        expect(cache.guardarCache).toHaveBeenCalledTimes(1);
        expect(await servicio.evaluarOferta(fila)).toMatchObject({ match: true, porcentaje: 80 });
        expect(fetchSimulado).toHaveBeenCalledTimes(1);
        expect(pool.query).toHaveBeenCalledTimes(1);
        expect(escritas).toEqual(['decisión']);
    });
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
