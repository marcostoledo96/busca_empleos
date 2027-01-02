jest.mock('dotenv', () => ({ config: jest.fn() }));
process.env.DEEPSEEK_API_KEY = 'clave-sintetica-de-prueba';
const { consultarDeepSeek } = require('../../src/config/deepseek');

beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(global, 'fetch');
});
afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });

function responder(content = '{}', finish_reason = 'stop', extras = {}) {
    global.fetch.mockResolvedValue({ ok: true, json: async () => ({
        choices: [{ finish_reason, message: { content, reasoning_content: 'RAZONAMIENTO_PRIVADO' } }], ...extras,
    }) });
}

test.each([
    ['deepseek-v4-flash', false, 'deepseek-flash', 8192],
    ['deepseek-flash', false, 'deepseek-flash', 8192],
    ['deepseek-v4-pro', false, 'deepseek-v4-pro', 8192],
    ['deepseek-v4-pro', true, 'deepseek-v4-pro', 16384],
    ['deepseek-flash', true, 'deepseek-flash', 16384],
])('envío configuración explícita de %s, importación %s', async (modelo, importacionCv, efectivo, tokens) => {
    responder('{"nombre":null}');
    const alRecibirMetadatos = jest.fn();
    await expect(consultarDeepSeek('Devolvé JSON', 'Texto sintético', modelo, { importacionCv, alRecibirMetadatos })).resolves.toBe('{"nombre":null}');
    expect(alRecibirMetadatos).toHaveBeenCalledTimes(1);
    expect(alRecibirMetadatos).toHaveBeenCalledWith(expect.objectContaining({ modelo_solicitado: efectivo, max_tokens: tokens }));
    const cuerpo = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(cuerpo).toEqual({ model: efectivo, messages: [
        { role: 'system', content: 'Devolvé JSON' }, { role: 'user', content: 'Texto sintético' },
    ], thinking: { type: 'enabled' }, reasoning_effort: 'low', response_format: { type: 'json_object' }, max_tokens: tokens });
});

test.each([false, true])('rechazo truncamiento en ambas tareas: %s', async importacionCv => {
    responder('{}', 'length');
    await expect(consultarDeepSeek('JSON', 'Texto', undefined, { importacionCv })).rejects.toMatchObject({ codigo: 'SALIDA_TRUNCADA' });
});

test('las guardias de credencial y modelo no invocan transporte ni observador', async () => {
    const alRecibirMetadatos = jest.fn();
    await expect(consultarDeepSeek('JSON', 'Texto', 'modelo-no-compatible', { alRecibirMetadatos }))
        .rejects.toThrow('El modelo DeepSeek configurado no es compatible.');
    const entorno = { ...process.env };
    delete entorno.DEEPSEEK_API_KEY;
    const restaurar = jest.replaceProperty(process, 'env', entorno);
    try {
        await jest.isolateModulesAsync(async () => {
            const cliente = require('../../src/config/deepseek');
            await expect(cliente.consultarDeepSeek('JSON', 'Texto', undefined, { alRecibirMetadatos }))
                .rejects.toThrow('DEEPSEEK_API_KEY no está configurada.');
        });
    } finally {
        restaurar.restore();
    }
    expect(alRecibirMetadatos).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
});

test.each(['content_filter', 'tool_calls', 'aborted', 'insufficient_system_resource', 'desconocido', null, undefined])('rechazo finalización no segura: %s', async motivo => {
    responder('{}', 'stop', { choices: [{ finish_reason: motivo, message: { content: '{}' } }] });
    await expect(consultarDeepSeek('JSON', 'Texto')).rejects.toMatchObject({ codigo: 'SALIDA_INCOMPLETA' });
});

test.each([undefined, [], null])('rechazo choices ausente o vacío: %s', async choices => {
    responder('{}', 'stop', { choices });
    await expect(consultarDeepSeek('JSON', 'Texto')).rejects.toMatchObject({ codigo: 'SALIDA_INCOMPLETA' });
});

test.each(['', '  ', null, 12, undefined])('rechazo contenido no textual o vacío: %s', async content => {
    responder('{}', 'stop', { choices: [{ finish_reason: 'stop', message: { content } }] });
    await expect(consultarDeepSeek('JSON', 'Texto')).rejects.toMatchObject({ codigo: 'SALIDA_INCOMPLETA' });
});

test.each(['{', '[]', 'null', 'true', '```json\n{}\n```'])('exijo un objeto JSON completo tras 1 único intento correctivo: %s', async content => {
    responder(content, 'stop', { usage: { prompt_tokens: 10, completion_tokens: 5 } });
    await expect(consultarDeepSeek('JSON', 'Texto')).rejects.toMatchObject({ codigo: 'JSON_INVALIDO' });
    expect(global.fetch).toHaveBeenCalledTimes(2);
});

test('devuelvo metadatos seguros opcionales sin cambiar el retorno de texto', async () => {
    responder('{"nombre":null}', 'stop', { model: 'deepseek-flash', usage: {
        prompt_tokens: 100, completion_tokens: 30, completion_tokens_details: { reasoning_tokens: 20 }, privado: 'CV_PRIVADO',
    }, bytes_mensaje_sistema: 999, bytes_mensaje_usuario: 999 });
    const alRecibirMetadatos = jest.fn();
    await expect(consultarDeepSeek('JSON PRIVADO', 'CV_PRIVADO', 'deepseek-v4-flash', { alRecibirMetadatos })).resolves.toBe('{"nombre":null}');
    expect(alRecibirMetadatos).toHaveBeenCalledWith({ modelo_solicitado: 'deepseek-flash', modelo_reportado: 'deepseek-flash',
        finish_reason: 'stop', max_tokens: 8192, bytes_mensaje_sistema: 12, bytes_mensaje_usuario: 10,
        duracion_ms: expect.any(Number), tokens_entrada: 100, tokens_salida: 30, tokens_razonamiento: 20 });
    expect(alRecibirMetadatos).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(alRecibirMetadatos.mock.calls)).not.toMatch(/PRIVADO|Bearer/);
});

test.each([false, true])('mido UTF-8 sin modificar el cuerpo, importación %s', async importacionCv => {
    responder();
    const sistema = ' A ñ😀\n é ';
    const usuario = ' A ñ😀\n e\u0301 ';
    const alRecibirMetadatos = jest.fn();
    await expect(consultarDeepSeek(sistema, usuario, undefined, { alRecibirMetadatos, importacionCv })).resolves.toBe('{}');
    expect(JSON.parse(global.fetch.mock.calls[0][1].body).messages).toEqual([
        { role: 'system', content: sistema }, { role: 'user', content: usuario },
    ]);
    expect(alRecibirMetadatos).toHaveBeenCalledTimes(1);
    expect(alRecibirMetadatos).toHaveBeenCalledWith({ modelo_solicitado: 'deepseek-flash',
        max_tokens: importacionCv ? 16384 : 8192, finish_reason: 'stop', duracion_ms: expect.any(Number),
        bytes_mensaje_sistema: 14, bytes_mensaje_usuario: 15 });
    expect(global.fetch).toHaveBeenCalledTimes(1);
});

test.each([
    ['', null, { bytes_mensaje_sistema: 0 }],
    [undefined, '', { bytes_mensaje_usuario: 0 }],
    [42, { texto: 'No convertir' }, {}],
    [new String('Texto encapsulado'), false, {}],
])('distingo cero de ausencia sin coerción: %j, %j', async (sistema, usuario, tamanos) => {
    responder('{}', 'stop', { bytes_mensaje_sistema: 999, bytes_mensaje_usuario: 999 });
    const alRecibirMetadatos = jest.fn();
    await expect(consultarDeepSeek(sistema, usuario, undefined, { alRecibirMetadatos })).resolves.toBe('{}');
    expect(JSON.parse(global.fetch.mock.calls[0][1].body).messages).toEqual(JSON.parse(JSON.stringify([
        { role: 'system', content: sistema }, { role: 'user', content: usuario },
    ])));
    expect(alRecibirMetadatos).toHaveBeenCalledWith({ modelo_solicitado: 'deepseek-flash', max_tokens: 8192,
        finish_reason: 'stop', duracion_ms: expect.any(Number), ...tamanos });
    expect(global.fetch).toHaveBeenCalledTimes(1);
});

test('omito cadenas maliciosas y métricas inválidas sin divulgar contenido', async () => {
    responder('{}', 'stop', { model: 'CV_PRIVADO\nBearer secreto', usage: { prompt_tokens: -1, completion_tokens: '30' },
        choices: [{ finish_reason: 'CV_PRIVADO', message: { content: 'CV_PRIVADO' } }] });
    const alRecibirMetadatos = jest.fn();
    await expect(consultarDeepSeek('JSON', 'Texto', undefined, { alRecibirMetadatos })).rejects.toMatchObject({ codigo: 'SALIDA_INCOMPLETA' });
    expect(alRecibirMetadatos).toHaveBeenCalledWith({ modelo_solicitado: 'deepseek-flash', max_tokens: 8192,
        duracion_ms: expect.any(Number), codigo: 'SALIDA_INCOMPLETA', bytes_mensaje_sistema: 4, bytes_mensaje_usuario: 5 });
    expect(JSON.stringify(alRecibirMetadatos.mock.calls)).not.toContain('PRIVADO');
    expect(global.fetch).toHaveBeenCalledTimes(1);
});

test.each(['stop', 'length'])('un observador que falla no modifica el resultado de %s', async motivo => {
    responder('{}', motivo);
    const alRecibirMetadatos = jest.fn(() => { throw new Error('CV_PRIVADO'); });
    const resultado = consultarDeepSeek('JSON', 'Texto', undefined, { alRecibirMetadatos });
    if (motivo === 'stop') await expect(resultado).resolves.toBe('{}');
    else await expect(resultado).rejects.toMatchObject({ codigo: 'SALIDA_TRUNCADA', message: 'DeepSeek devolvió una respuesta incompleta. Volvé a intentar.' });
    expect(alRecibirMetadatos).toHaveBeenCalledTimes(1);
    expect(global.fetch).toHaveBeenCalledTimes(1);
});

test.each([429, 503, 'red', 'timeout'])('entrego diagnóstico seguro del fallo de transporte %s', async caso => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    if (typeof caso === 'number') global.fetch.mockResolvedValue({ ok: false, status: caso, headers: { get: () => '0' } });
    else if (caso === 'timeout') global.fetch.mockImplementation((url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('CV_PRIVADO')));
    }));
    else global.fetch.mockRejectedValue(Object.assign(new Error('CV_PRIVADO'), { name: 'Error' }));
    const alRecibirMetadatos = jest.fn();
    const codigo = typeof caso === 'number' ? `HTTP_${caso}` : { red: 'ERROR_TRANSPORTE', timeout: 'TIMEOUT' }[caso];
    const comprobacion = expect(consultarDeepSeek('JSON', 'Texto', undefined, { alRecibirMetadatos })).rejects.toMatchObject({ codigo });
    await jest.runAllTimersAsync();
    await comprobacion;
    expect(alRecibirMetadatos).toHaveBeenCalledTimes(1);
    expect(alRecibirMetadatos).toHaveBeenCalledWith({ modelo_solicitado: 'deepseek-flash', max_tokens: 8192,
        duracion_ms: expect.any(Number), codigo, bytes_mensaje_sistema: 4, bytes_mensaje_usuario: 5 });
    expect(global.fetch).toHaveBeenCalledTimes(4);
    expect(JSON.stringify([alRecibirMetadatos.mock.calls, console.warn.mock.calls])).not.toContain('CV_PRIVADO');
});

test('cancelación en transporte (AbortError) no reintenta y ejecuta 1 solo intento HTTP', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    global.fetch.mockRejectedValue(Object.assign(new Error('CV_PRIVADO'), { name: 'AbortError' }));
    const alRecibirMetadatos = jest.fn();
    await expect(consultarDeepSeek('JSON', 'Texto', undefined, { alRecibirMetadatos })).rejects.toMatchObject({ codigo: 'CANCELADA' });
    expect(alRecibirMetadatos).toHaveBeenCalledTimes(1);
    expect(alRecibirMetadatos).toHaveBeenCalledWith({ modelo_solicitado: 'deepseek-flash', max_tokens: 8192,
        duracion_ms: expect.any(Number), codigo: 'CANCELADA', bytes_mensaje_sistema: 4, bytes_mensaje_usuario: 5 });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([alRecibirMetadatos.mock.calls, console.warn.mock.calls])).not.toContain('CV_PRIVADO');
});

test.each([
    [402, { error: { code: 'insufficient_balance', message: 'CV_PRIVADO' } }, 'HTTP_402'],
    [429, { error: { code: 'insufficient_quota', message: 'CV_PRIVADO' } }, 'CUOTA_AGOTADA'],
    [429, { error: { type: 'insufficient_balance', message: 'CV_PRIVADO' } }, 'CUOTA_AGOTADA'],
    [429, { error: { code: 'quota_exceeded', message: 'CV_PRIVADO' } }, 'CUOTA_AGOTADA'],
])('no reintento ni filtro cuerpo privado ante HTTP %s (%s)', async (status, body, codigo) => {
    const aviso = jest.spyOn(console, 'warn').mockImplementation(() => {});
    global.fetch.mockResolvedValue({ ok: false, status, headers: { get: () => '0' }, json: async () => body, text: async () => 'CV_PRIVADO' });
    await expect(consultarDeepSeek('JSON', 'Texto')).rejects.toMatchObject({ codigo, noReintentar: true, detenerLote: true });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(aviso.mock.calls)).not.toContain('CV_PRIVADO');
});

test('importación de CV no ejecuta intento correctivo ante stop + JSON inválido', async () => {
    responder('{', 'stop', { usage: { prompt_tokens: 20, completion_tokens: 5 } });
    await expect(consultarDeepSeek('JSON', 'Texto', 'deepseek-v4-pro', { importacionCv: true })).rejects.toMatchObject({ codigo: 'JSON_INVALIDO' });
    expect(global.fetch).toHaveBeenCalledTimes(1);
});

test.each([
    ['ausente', undefined],
    ['vacío', {}],
    ['solo prompt_tokens', { prompt_tokens: 100 }],
    ['solo completion_tokens', { completion_tokens: 25 }],
])('stop + JSON inválido con usage %s no ejecuta intento correctivo (1 HTTP)', async (_caso, usage) => {
    responder('{', 'stop', usage !== undefined ? { usage } : {});
    const alRegistrarTelemetria = jest.fn();
    await expect(consultarDeepSeek('JSON', 'Texto', undefined, { alRegistrarTelemetria })).rejects.toMatchObject({ codigo: 'JSON_INVALIDO' });
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(alRegistrarTelemetria).toHaveBeenCalledWith(expect.objectContaining({
        intentos_http: 1,
        intento_correctivo_usado: false,
        uso: expect.objectContaining({ intentos_con_uso: 0, intentos_sin_uso: 1 }),
    }));
});

test.each([false, true])('no divulgo respuesta privada HTTP ni reintento errores permanentes, importación %s', async importacionCv => {
    global.fetch.mockResolvedValue({ ok: false, status: 400, text: async () => 'CV_PRIVADO', headers: { get: () => null } });
    const aviso = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const verificacion = expect(consultarDeepSeek('JSON', 'Texto', undefined, { importacionCv })).rejects.not.toThrow('CV_PRIVADO');
    await jest.runAllTimersAsync();
    await verificacion;
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(aviso.mock.calls)).not.toContain('CV_PRIVADO');
});

test.each([[429, 1], [503, 1], [429, 60]])('reintento HTTP transitorio %s respetando Retry-After de %s segundos', async (status, segundos) => {
    responder();
    const respuestaValida = global.fetch.getMockImplementation();
    global.fetch.mockReset().mockResolvedValueOnce({ ok: false, status, headers: { get: () => String(segundos) } }).mockImplementation(respuestaValida);
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const promesa = consultarDeepSeek('JSON', 'Texto');
    await jest.advanceTimersByTimeAsync(segundos * 1000 - 1);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await expect(promesa).resolves.toBe('{}');
    expect(global.fetch).toHaveBeenCalledTimes(2);
});

test.each([
    [429, 'segundos', '3600', null], [503, 'segundos', '3600', null], [503, 'IMF-fixdate', 'Tue, 08 Dec 2026 20:02:00 GMT', null],
    [429, 'RFC 850', 'Tuesday, 08-Dec-26 20:02:00 GMT', null], [503, 'RFC 850', 'Tuesday, 08-Dec-26 20:02:00 GMT', null],
    [429, 'decimal fuera de rango', '9'.repeat(309), null], [503, 'decimal fuera de rango', '9'.repeat(309), null],
    [503, 'asctime', 'Tue Dec  8 20:02:00 2026', null],
    [503, 'RFC 850 al cruzar de siglo', 'Friday, 01-Jan-00 00:01:00 GMT', '2099-12-31T23:59:00Z'],
])('no bloquea la evaluación si HTTP %s pide esperar más de un minuto (%s)', async (status, _formato, retryAfter, ahora) => {
    jest.setSystemTime(new Date(ahora || '2026-12-08T20:00:00Z'));
    global.fetch.mockResolvedValueOnce({ ok: false, status, headers: { get: () => retryAfter } });
    const aviso = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const alRecibirMetadatos = jest.fn();
    const codigo = `HTTP_${status}`;
    let error;
    const consulta = consultarDeepSeek('JSON', 'Texto', undefined, { alRecibirMetadatos }).catch(fallo => { error = fallo; });

    await jest.advanceTimersByTimeAsync(0);
    expect(error).toMatchObject({ codigo, message: `DeepSeek respondió con error ${status}.` });
    await consulta;
    expect(alRecibirMetadatos).toHaveBeenCalledTimes(1);
    expect(alRecibirMetadatos).toHaveBeenCalledWith(expect.objectContaining({ codigo }));
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(aviso).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
});

test.each([
    ['IMF-fixdate', 'Tue, 08 Dec 2026 20:00:10 GMT', 10, null],
    ['RFC 850', 'Tuesday, 08-Dec-26 20:01:00 GMT', 60, null],
    ['asctime', 'Tue Dec  8 20:01:00 2026', 60, null],
    ['IMF-fixdate con segundo intercalar', 'Sat, 31 Dec 2016 23:59:60 GMT', 60, '2016-12-31T23:59:00Z'],
    ['RFC 850 de hace 50 años', 'Wednesday, 08-Dec-76 20:00:01 GMT', 0, null],
    ['inválida con día fuera de rango', 'Wed Feb 31 20:02:00 2027', 1, null],
])('Retry-After en evaluación respeta fecha HTTP (%s) o conserva el backoff', async (_formato, retryAfter, segundos, ahora) => {
    jest.setSystemTime(new Date(ahora || '2026-12-08T20:00:00Z'));
    responder();
    const respuestaValida = global.fetch.getMockImplementation();
    global.fetch.mockReset().mockResolvedValueOnce({ ok: false, status: 503, headers: { get: () => retryAfter } }).mockImplementation(respuestaValida);
    const aviso = jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const consulta = consultarDeepSeek('JSON', 'Texto');

    if (segundos > 0) {
        await jest.advanceTimersByTimeAsync(segundos * 1000 - 1);
        expect(global.fetch).toHaveBeenCalledTimes(1);
    }
    await jest.advanceTimersByTimeAsync(1);
    await expect(consulta).resolves.toBe('{}');
    expect(aviso).toHaveBeenCalledWith(`[DeepSeek] Reintento 1/3 en ${segundos * 1000}ms (HTTP 503)`);
    expect(global.fetch).toHaveBeenCalledTimes(2);
});

test.each([
    ['segundos', '3600', 3600000], ['IMF-fixdate', 'Tue, 08 Dec 2026 20:02:00 GMT', 1000],
    ['RFC 850', 'Tuesday, 08-Dec-26 20:02:00 GMT', 1000], ['asctime', 'Tue Dec  8 20:02:00 2026', 1000],
    ['decimal fuera de rango', '9'.repeat(309), 1000],
])('la importación de CV conserva la espera anterior (%s)', async (_formato, retryAfter, espera) => {
    jest.setSystemTime(new Date('2026-12-08T20:00:00Z'));
    responder();
    const respuestaValida = global.fetch.getMockImplementation();
    global.fetch.mockReset().mockResolvedValueOnce({ ok: false, status: 429, headers: { get: () => retryAfter } }).mockImplementation(respuestaValida);
    const aviso = jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(Math, 'random').mockReturnValue(0);
    const consulta = consultarDeepSeek('JSON', 'Texto', 'deepseek-v4-pro', { importacionCv: true });

    await jest.advanceTimersByTimeAsync(espera - 1);
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(aviso).toHaveBeenCalledTimes(1);
    expect(aviso).toHaveBeenCalledWith(`[DeepSeek] Reintento 1/3 en ${espera}ms (HTTP 429)`);
    await jest.advanceTimersByTimeAsync(1);
    await expect(consulta).resolves.toBe('{}');
    expect(global.fetch).toHaveBeenCalledTimes(2);
});

test.each([[false, 60000], [true, 120000]])('timeout incluye lectura del cuerpo aunque ya llegaron headers: %s', async (importacionCv, timeout) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    global.fetch.mockImplementation(async (url, { signal }) => ({ ok: true, json: () => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(Object.assign(new Error('CUERPO_PRIVADO'), { name: 'AbortError' })));
    }) }));
    const resultado = consultarDeepSeek('JSON', 'Texto', undefined, { importacionCv });
    const verificacion = expect(resultado).rejects.toThrow(/timeout/i);
    await jest.advanceTimersByTimeAsync(timeout - 1);
    expect(global.fetch.mock.calls[0][1].signal.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);
    expect(global.fetch.mock.calls[0][1].signal.aborted).toBe(true);
    await jest.runAllTimersAsync();
    await verificacion;
    expect(global.fetch).toHaveBeenCalledTimes(4);
});

test('JSON inválido en el sobre es técnico, sin reintentar ni divulgar el cuerpo', async () => {
    global.fetch.mockResolvedValue({ ok: true, json: async () => { throw new SyntaxError('CUERPO_PRIVADO'); } });
    await expect(consultarDeepSeek('JSON', 'Texto')).rejects.toMatchObject({ codigo: 'JSON_INVALIDO', message: 'DeepSeek no devolvió JSON válido.' });
    expect(global.fetch).toHaveBeenCalledTimes(1);
});

test.each([[false, 60000], [true, 120000]])('timeout acotado por tarea: %s', async (importacionCv, timeout) => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    global.fetch.mockImplementation((url, { signal }) => new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('Timeout sintético')));
    }));
    const verificacion = expect(consultarDeepSeek('JSON', 'Texto', undefined, { importacionCv })).rejects.toThrow(/timeout/i);
    await jest.advanceTimersByTimeAsync(timeout - 1);
    expect(global.fetch.mock.calls[0][1].signal.aborted).toBe(false);
    await jest.runAllTimersAsync();
    await verificacion;
    expect(global.fetch).toHaveBeenCalledTimes(4);
});

test('stop con objeto JSON vacío pasa el cliente en 1 HTTP sin activar el intento correctivo', async () => {
    responder('{}', 'stop', { model: 'deepseek-flash', usage: { prompt_tokens: 100, completion_tokens: 12 } });
    const alRecibirMetadatos = jest.fn();
    const alRegistrarTelemetria = jest.fn();
    await expect(consultarDeepSeek('JSON', 'Texto', 'deepseek-flash', { alRecibirMetadatos, alRegistrarTelemetria })).resolves.toBe('{}');
    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(alRecibirMetadatos).toHaveBeenCalledWith(expect.objectContaining({
        modelo_solicitado: 'deepseek-flash',
        modelo_reportado: 'deepseek-flash',
        finish_reason: 'stop',
        max_tokens: 8192,
    }));
    expect(alRegistrarTelemetria).toHaveBeenCalledWith(expect.objectContaining({
        intentos_http: 1,
        intento_correctivo_usado: false,
        recuperado: false,
    }));
});
