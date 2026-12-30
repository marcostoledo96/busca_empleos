jest.mock('node-cron', () => ({ validate: jest.fn(), createTask: jest.fn() }));
jest.mock('../../src/config/base-datos', () => ({ query: jest.fn() }));
jest.mock('../../src/config/getonbrd', () => ({
    ...jest.requireActual('../../src/config/getonbrd'),
    validarDestinoGetonbrd: () => ({ permitido: false, motivo: 'fuente_deshabilitada' }),
}));
jest.mock('../../src/servicios/servicio-scraping');
jest.mock('../../src/servicios/servicio-evaluacion');
jest.mock('../../src/servicios/servicio-notificacion-email');
jest.mock('../../src/modelos/configuracion-cron', () => ({ obtener: jest.fn(), guardar: jest.fn() }));
jest.mock('../../src/modelos/ejecucion-busqueda', () => ({
    iniciar: jest.fn(), finalizar: jest.fn(), interrumpirPendientes: jest.fn(), listar: jest.fn(),
}));
jest.mock('../../src/utils/bloqueo-concurrente', () => ({
    CLAVES: { EVALUACION_OFERTAS: 10001, OPERACION_SCRAPING: 10002 }, intentarAdquirirLock: jest.fn(), liberarBloqueoSeguro: jest.fn(),
}));
const cron = require('node-cron');
const pool = require('../../src/config/base-datos');
const scraping = require('../../src/servicios/servicio-scraping');
const evaluacion = require('../../src/servicios/servicio-evaluacion');
const email = require('../../src/servicios/servicio-notificacion-email');
const bloqueo = require('../../src/utils/bloqueo-concurrente');
const modelo = require('../../src/modelos/configuracion-cron');
const historial = require('../../src/modelos/ejecucion-busqueda');
const servicio = require('../../src/servicios/servicio-automatizacion');
let tarea;
let cliente;
beforeEach(() => {
    servicio._resetearEstado();
    jest.resetAllMocks();
    tarea = { start: jest.fn(), stop: jest.fn(), destroy: jest.fn(), getStatus: jest.fn(() => 'idle') };
    cron.createTask.mockReturnValue(tarea);
    cron.validate.mockReturnValue(true);
    modelo.guardar.mockResolvedValue();
    modelo.obtener.mockResolvedValue(null);
    historial.interrumpirPendientes.mockResolvedValue();
    cliente = { query: jest.fn() };
    bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: true, client: cliente });
});
test.each([null, { activo: false, expresion_cron: '0 20 * * 2', zona_horaria: 'America/Argentina/Buenos_Aires' }])('sin activación explícita no programo ni ejecuto', async configuracion => {
    modelo.obtener.mockResolvedValue(configuracion);
    await servicio.rehidratar();
    expect(servicio.obtenerEstado().activo).toBe(false);
    expect(cron.createTask).not.toHaveBeenCalled();
    expect(historial.interrumpirPendientes).toHaveBeenCalledTimes(1);
});
test('restauro una sola programación futura, sin ejecutar el callback', async () => {
    modelo.obtener.mockResolvedValue({ activo: true, expresion_cron: '0 20 * * 2', zona_horaria: 'America/Argentina/Buenos_Aires' });
    await Promise.all([servicio.rehidratar(), servicio.rehidratar()]);
    expect(cron.createTask).toHaveBeenCalledTimes(1);
    expect(cron.createTask).toHaveBeenCalledWith('0 20 * * 2', expect.any(Function), { timezone: 'America/Argentina/Buenos_Aires', noOverlap: true });
    expect(tarea.start).toHaveBeenCalledTimes(1);
    expect(servicio.obtenerEstado().activo).toBe(true);
    expect(modelo.guardar).not.toHaveBeenCalled();
});
test.each(['lectura', 'expresion', 'zona'])('fallo de %s deja cron inactivo y reportado', async fallo => {
    if (fallo === 'lectura') modelo.obtener.mockRejectedValue(new Error('BD sintética'));
    else {
        modelo.obtener.mockResolvedValue({ activo: true, expresion_cron: '* * * * *', zona_horaria: fallo === 'zona' ? 'invalida' : 'America/Argentina/Buenos_Aires' });
        if (fallo === 'expresion') cron.validate.mockReturnValue(false);
    }
    await servicio.rehidratar();
    expect(servicio.obtenerEstado()).toMatchObject({ activo: false, errorCron: expect.any(String) });
    expect(cron.createTask).not.toHaveBeenCalled();
});
test('valido el cron persistido aun con la conciliación omitida por bloqueo ocupado', async () => {
    bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: false });
    modelo.obtener.mockResolvedValue({ activo: true, expresion_cron: 'expresión inválida', zona_horaria: 'America/Argentina/Buenos_Aires' });
    cron.validate.mockReturnValue(false);
    const estado = await servicio.rehidratar();
    expect(estado).toMatchObject({ activo: false, errorCron: 'No pude verificar la configuración o el historial al iniciar; el cron permanece inactivo.' });
    expect(cron.validate).toHaveBeenCalledWith('expresión inválida');
    expect(historial.interrumpirPendientes).not.toHaveBeenCalled();
    expect(bloqueo.intentarAdquirirLock.mock.calls).toEqual([[bloqueo.CLAVES.OPERACION_SCRAPING]]);
    expect(bloqueo.liberarBloqueoSeguro).not.toHaveBeenCalled();
    expect(cron.createTask).not.toHaveBeenCalled();
    expect(modelo.guardar).not.toHaveBeenCalled();
});
test('si falla la conciliación libero el bloqueo y conservo el error de arranque', async () => {
    historial.interrumpirPendientes.mockRejectedValue(new Error('BD sintética'));
    const estado = await servicio.rehidratar();
    expect(estado).toMatchObject({ activo: false, errorCron: 'No pude verificar la configuración o el historial al iniciar; el cron permanece inactivo.' });
    expect(historial.interrumpirPendientes.mock.calls).toEqual([[cliente]]);
    expect(bloqueo.liberarBloqueoSeguro.mock.calls).toEqual([[cliente, bloqueo.CLAVES.OPERACION_SCRAPING]]);
    expect(cron.createTask).not.toHaveBeenCalled();
    expect(modelo.guardar).not.toHaveBeenCalled();
});
test('el callback de cron registra solo las fuentes habilitadas y distingue omisión, fallo y cero resultados', async () => {
    const ids = ['linkedin', 'computrabajo', 'indeed', 'bumeran', 'glassdoor', 'remotive', 'remoteok', 'adzuna'];
    const motivo = 'Necesito términos de búsqueda utilizables para Remotive; no envío consultas vacías ni las sustituyo por defaults.';
    pool.query.mockResolvedValue({ rows: [{ terminos_busqueda: ['secretario médico'] }] });
    historial.iniciar.mockResolvedValue({ id: 157 });
    bloqueo.intentarAdquirirLock.mockResolvedValue({ ok: true, client: {} });
    evaluacion.obtenerProgresoEvaluacion.mockReturnValue({ activo: false });
    evaluacion.evaluarOfertasPendientes.mockResolvedValue({ aprobadas: 0, rechazadas: 0, errores: 0 });
    email.enviarResumenCiclo.mockResolvedValue();
    for (const [nombre, scraper] of Object.entries(scraping)) {
        if (nombre.startsWith('ejecutarScraping')) scraper.mockResolvedValue([]);
    }
    scraping.ejecutarScrapingBumeran.mockRejectedValueOnce(new Error('403 sintético'));

    await servicio.programarCron();
    const [, ejecutarCron] = cron.createTask.mock.calls[0];
    await ejecutarCron();

    const { ultimoResultado } = servicio.obtenerEstado();
    const progreso = servicio.obtenerProgreso();
    expect(historial.iniciar).toHaveBeenCalledWith('cron');
    expect(historial.finalizar).toHaveBeenCalledWith(157, ultimoResultado);
    expect(progreso).toMatchObject({ activo: false, porcentaje: 100, configuracion: ultimoResultado.configuracion });
    expect(progreso.pasos.map(p => p.nombre)).toEqual([...ids, 'guardado', 'evaluacion']);
    expect(ultimoResultado.configuracion.map(c => c.plataforma)).toEqual(ids);
    expect(ultimoResultado.fuentes.map(f => f.plataforma)).toEqual(ids);
    expect(ultimoResultado).toMatchObject({ estado: 'parcial', scraping: { totalExtraidas: 0, guardadas: 0 } });
    expect(ultimoResultado.omisiones).toContainEqual({ plataforma: 'remotive', motivo });
    expect(ultimoResultado.fuentes).toEqual(expect.arrayContaining([
        { plataforma: 'remotive', estado: 'omitida', motivoFinalizacion: motivo },
        expect.objectContaining({ plataforma: 'bumeran', estado: 'error', motivoFinalizacion: 'error_proveedor' }),
        expect.objectContaining({ plataforma: 'linkedin', estado: 'sin_resultados', totalExtraidas: 0 }),
    ]));
    expect(scraping.ejecutarScrapingRemotive).not.toHaveBeenCalled();
    expect(scraping.ejecutarScrapingBumeran).toHaveBeenCalledTimes(1);
    expect(scraping.ejecutarScrapingLinkedin).toHaveBeenCalledTimes(1);
    expect(scraping.ejecutarScrapingGetonbrd).not.toHaveBeenCalled();
    expect(scraping.ejecutarScrapingGoogleJobs).not.toHaveBeenCalled();
    expect(scraping.ejecutarScrapingInfojobs).not.toHaveBeenCalled();
    for (const id of ['getonbrd', 'google_jobs', 'infojobs']) expect(ultimoResultado.scraping).not.toHaveProperty(id);
});
test('persisto antes de crear/iniciar tarea y confirmo estado aplicado', async () => {
    modelo.guardar.mockImplementation(async () => expect(cron.createTask).not.toHaveBeenCalled());
    await servicio.programarCron({ expresionCron: '0 8 * * *' });
    expect(modelo.guardar).toHaveBeenCalledWith({ activo: true, expresionCron: '0 8 * * *', zonaHoraria: 'America/Argentina/Buenos_Aires' });
    expect(servicio.obtenerEstado()).toMatchObject({ activo: true, expresionCron: '0 8 * * *' });
});
test('BD fallida al activar deja inactivo y no crea tarea', async () => {
    modelo.guardar.mockRejectedValue(new Error('BD sintética'));
    await expect(servicio.programarCron()).rejects.toThrow();
    expect(cron.createTask).not.toHaveBeenCalled();
    expect(servicio.obtenerEstado().activo).toBe(false);
});
test('fallo al iniciar revierte persistencia e informa error', async () => {
    tarea.start.mockImplementation(() => { throw new Error('scheduler sintético'); });
    await expect(servicio.programarCron()).rejects.toThrow();
    expect(modelo.guardar).toHaveBeenLastCalledWith(expect.objectContaining({ activo: false }));
    expect(servicio.obtenerEstado().activo).toBe(false);
    expect(tarea.destroy).toHaveBeenCalled();
});
test('detener corta tarea antes de persistir; fallo de BD no se anuncia como éxito', async () => {
    await servicio.programarCron();
    modelo.guardar.mockImplementation(async () => {
        expect(tarea.destroy).toHaveBeenCalled();
        throw new Error('BD sintética');
    });
    await expect(servicio.detenerCron()).rejects.toThrow();
    expect(servicio.obtenerEstado()).toMatchObject({ activo: false, errorCron: expect.any(String) });
});
test('serializo activación lenta seguida de detener sin reactivación tardía', async () => {
    let resolver;
    modelo.guardar.mockImplementationOnce(() => new Promise(resolve => { resolver = resolve; }));
    const activar = servicio.programarCron();
    await new Promise(resolve => setImmediate(resolve));
    const detener = servicio.detenerCron();
    resolver();
    await Promise.all([activar, detener]);
    expect(servicio.obtenerEstado().activo).toBe(false);
    expect(modelo.guardar).toHaveBeenLastCalledWith(expect.objectContaining({ activo: false }));
});
test('una rehidratación tardía no pisa una desactivación encolada', async () => {
    let resolver;
    modelo.obtener.mockImplementation(() => new Promise(resolve => { resolver = resolve; }));
    const restaurar = servicio.rehidratar();
    await new Promise(resolve => setImmediate(resolve));
    const detener = servicio.detenerCron();
    resolver({ activo: true, expresion_cron: '0 20 * * 2', zona_horaria: 'America/Argentina/Buenos_Aires' });
    await Promise.all([restaurar, detener]);
    await servicio.rehidratar();
    expect(servicio.obtenerEstado().activo).toBe(false);
    expect(cron.createTask).toHaveBeenCalledTimes(1);
});
