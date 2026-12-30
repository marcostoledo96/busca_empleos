// Mantengo los límites y la telemetría separados de las reglas de cada proveedor.
const TIEMPO_FUENTE_MS = 180000;
const TIEMPO_PETICION_MS = 15000;
const CODIGOS_REDIRECCION = new Set([301, 302, 303, 307, 308]);

function crearEjecucionFuente(plataforma, opciones = {}) {
    const inicio = Date.now();
    const acotar = (valor, maximo) => Number.isFinite(valor) && valor > 0 ? Math.min(valor, maximo) : maximo;
    const limite = inicio + acotar(opciones.timeoutMs, TIEMPO_FUENTE_MS);
    const controlRedireccion = opciones.controlRedireccion || null;
    const hostsRedireccionPermitidos = Array.isArray(controlRedireccion?.hostsPermitidos)
        ? new Set(controlRedireccion.hostsPermitidos.map(h => String(h).toLowerCase()))
        : null;
    const maxPeticionesHttp = Number.isSafeInteger(controlRedireccion?.maxPeticionesHttp) && controlRedireccion.maxPeticionesHttp > 0
        ? controlRedireccion.maxPeticionesHttp
        : null;
    const maxSaltosRedireccion = Number.isSafeInteger(controlRedireccion?.maxSaltosPorSolicitud) && controlRedireccion.maxSaltosPorSolicitud >= 0
        ? controlRedireccion.maxSaltosPorSolicitud
        : 3;
    const codigosCorteProveedor = Array.isArray(controlRedireccion?.codigosCorteProveedor)
        ? new Set(controlRedireccion.codigosCorteProveedor)
        : null;
    const errores = [];
    const consultas = new Map();
    const consultaPorUrl = new Map();
    const consultasAtribuibles = new Set();
    let peticiones = 0;
    let corteProveedor = null;
    const validarDestinoPermitido = (urlTexto, baseUrl) => {
        if (typeof urlTexto !== 'string' || !urlTexto.trim()) return null;
        let parsed;
        try {
            parsed = baseUrl ? new URL(urlTexto, baseUrl) : new URL(urlTexto);
        } catch {
            return null;
        }
        if (parsed.protocol !== 'https:') return null;
        if (parsed.username || parsed.password || parsed.port) return null;
        if (hostsRedireccionPermitidos && !hostsRedireccionPermitidos.has(parsed.hostname.toLowerCase())) {
            return null;
        }
        return parsed.toString();
    };
    let snapshot = () => ({ ofertas: [], metricas: {} });
    let estadoForzado;
    let motivoForzado;
    let esApify = false;
    const restante = () => Math.max(0, limite - Date.now());
    const registrarError = (tipo, consulta, codigoHttp) => {
        const mensajes = {
            http: 'El proveedor rechazó la petición.', limite_solicitudes: 'Alcancé el límite de solicitudes del proveedor.',
            red: 'No pude comunicarme con el proveedor.', respuesta_invalida: 'Recibí una respuesta inválida del proveedor.',
            timeout: 'Alcancé el tiempo máximo permitido.', cancelacion: 'Detuve la ejecución por cancelación.',
            actor: 'El Actor no finalizó correctamente.', cancelacion_no_confirmada: 'No pude confirmar la cancelación remota del Actor.',
        };
        const error = { tipo, mensaje: mensajes[tipo] || 'No pude completar la fuente.', ...(consulta !== undefined ? { consulta } : {}), ...(codigoHttp ? { codigoHttp } : {}) };
        errores.push(error);
        if (consulta !== undefined && consultas.has(consulta)) consultas.get(consulta).errores.push(error);
        else if (esApify) for (const detalle of consultas.values()) detalle.errores.push(error);
        return error;
    };
    const comprobar = () => {
        if (opciones.signal?.aborted || !restante()) {
            const tipo = opciones.signal?.aborted ? 'cancelacion' : 'timeout';
            if (!errores.some(e => e.tipo === tipo)) registrarError(tipo);
            throw Object.assign(new Error('Detuve la fuente.'), { controlado: true });
        }
    };
    const consultaEjecutada = consulta => {
        if (!consultas.has(consulta)) consultas.set(consulta, { consulta, peticionesRealizadas: 0, totalCrudos: 0, errores: [] });
        return consultas.get(consulta);
    };
    const esperar = async ms => {
        comprobar();
        await new Promise(resolve => {
            const finalizar = () => { clearTimeout(timer); opciones.signal?.removeEventListener('abort', finalizar); resolve(); };
            const timer = setTimeout(finalizar, Math.min(ms, restante()));
            opciones.signal?.addEventListener('abort', finalizar, { once: true });
        });
        comprobar();
    };
    const solicitar = async (url, opcionesFetch = {}, consulta, formato = 'json', campo) => {
        comprobar();
        const detalle = consultaEjecutada(consulta);
        if (controlRedireccion) {
            if (corteProveedor) {
                return { ok: false, status: 0, corteProveedor: true };
            }
            const destinoInicial = validarDestinoPermitido(url);
            if (!destinoInicial) {
                registrarError('respuesta_invalida', consulta);
                return { ok: false, status: 0, destinoInvalido: true };
            }
            url = destinoInicial;
            if (maxPeticionesHttp !== null && peticiones >= maxPeticionesHttp) {
                return { ok: false, status: 0, limitePeticionesAlcanzado: true };
            }
        }
        if (!controlRedireccion) {
            detalle.peticionesRealizadas++;
            peticiones++;
        }
        const abortador = new AbortController();
        const cancelar = () => abortador.abort();
        opciones.signal?.addEventListener('abort', cancelar, { once: true });
        const timer = setTimeout(cancelar, Math.min(acotar(opciones.timeoutPeticionMs, TIEMPO_PETICION_MS), restante()));
        let quitarAbort;
        let etapa = 'red';
        try {
            // La carrera sólo descarta la lectura; aborto también el fetch real y nunca persisto desde esta tarea.
            const abortada = new Promise((_, reject) => {
                const rechazar = () => reject(Object.assign(new Error('Petición abortada.'), { abortada: true }));
                quitarAbort = () => abortador.signal.removeEventListener('abort', rechazar);
                abortador.signal.addEventListener('abort', rechazar, { once: true });
                if (abortador.signal.aborted) rechazar();
            });
            const operacion = (async () => {
                let respuesta;
                if (controlRedireccion) {
                    let urlActual = url;
                    let saltos = 0;
                    while (true) {
                        if (corteProveedor) {
                            return { ok: false, status: 0, corteProveedor: true };
                        }
                        const destinoValidado = validarDestinoPermitido(urlActual);
                        if (!destinoValidado) {
                            registrarError('respuesta_invalida', consulta);
                            return { ok: false, status: 0, destinoInvalido: true };
                        }
                        urlActual = destinoValidado;
                        if (maxPeticionesHttp !== null && peticiones >= maxPeticionesHttp) {
                            return { ok: false, status: 0, limitePeticionesAlcanzado: true };
                        }
                        detalle.peticionesRealizadas++;
                        peticiones++;
                        etapa = 'red';
                        respuesta = await fetch(urlActual, { ...opcionesFetch, redirect: 'manual', signal: abortador.signal });
                        if (abortador.signal.aborted) throw new Error('Petición abortada.');
                        if (CODIGOS_REDIRECCION.has(respuesta?.status)) {
                            await respuesta?.body?.cancel?.();
                            const ubicacion = respuesta.headers?.get?.('location');
                            const destinoSalto = ubicacion ? validarDestinoPermitido(ubicacion, urlActual) : null;
                            if (!destinoSalto || saltos >= maxSaltosRedireccion) {
                                registrarError('http', consulta, respuesta.status);
                                return { ok: false, status: respuesta.status };
                            }
                            if (corteProveedor) {
                                return { ok: false, status: respuesta.status, corteProveedor: true };
                            }
                            if (maxPeticionesHttp !== null && peticiones >= maxPeticionesHttp) {
                                return { ok: false, status: respuesta.status, limitePeticionesAlcanzado: true };
                            }
                            saltos++;
                            urlActual = destinoSalto;
                            continue;
                        }
                        break;
                    }
                } else {
                    respuesta = await fetch(url, { ...opcionesFetch, signal: abortador.signal });
                    if (abortador.signal.aborted) throw new Error('Petición abortada.');
                }
                if (!respuesta?.ok) {
                    const tipoError = respuesta?.status === 429 ? 'limite_solicitudes' : 'http';
                    registrarError(tipoError, consulta, respuesta?.status);
                    if (codigosCorteProveedor && codigosCorteProveedor.has(respuesta?.status) && !corteProveedor) {
                        corteProveedor = { codigoHttp: respuesta.status, tipo: tipoError };
                    }
                    // No leo ni guardo cuerpos de error que puedan contener credenciales.
                    await respuesta?.body?.cancel?.();
                    if (codigosCorteProveedor && codigosCorteProveedor.has(respuesta?.status)) {
                        return { ok: false, status: respuesta.status, corteProveedor: true };
                    }
                    return { ok: false, status: respuesta?.status || 0 };
                }
                etapa = 'respuesta_invalida';
                const cuerpo = await respuesta[formato]();
                if (abortador.signal.aborted) throw new Error('Lectura abortada.');
                if (formato === 'json' && !(campo ? Array.isArray(cuerpo?.[campo]) : Array.isArray(cuerpo))) throw new Error('Estructura inválida.');
                if (formato === 'text' && typeof cuerpo !== 'string') throw new Error('HTML inválido.');
                if (formato === 'json' && campo) detalle.totalCrudos += cuerpo[campo].length;
                return { ok: true, json: async () => cuerpo, text: async () => cuerpo };
            })();
            return await Promise.race([operacion, abortada]);
        } catch (error) {
            registrarError(abortador.signal.aborted ? (opciones.signal?.aborted ? 'cancelacion' : 'timeout') : etapa, consulta);
            return { ok: false, status: 0 };
        } finally {
            clearTimeout(timer);
            quitarAbort?.();
            opciones.signal?.removeEventListener('abort', cancelar);
        }
    };
    const finalizar = (resultado, error) => {
        const parcial = resultado ? { metricas: {} } : snapshot();
        resultado = resultado || parcial.ofertas.slice();
        if (error && !error.controlado) registrarError('respuesta_invalida');
        const metricas = { ...parcial.metricas, ...resultado.metricas };
        const consultasPrevistas = Number.isFinite(metricas.consultasEjecutadas)
            ? metricas.consultasEjecutadas + (metricas.consultasOmitidas || 0) : null;
        const timeout = errores.some(e => e.tipo === 'timeout');
        const limitado = ['limite_peticiones', 'limite_paginas'].includes(metricas.motivoFinalizacion);
        let estado = resultado.length ? 'completada' : 'sin_resultados';
        if (errores.length || limitado) estado = 'error';
        if (timeout) estado = 'timeout';
        if (resultado.length && (errores.length || limitado)) estado = 'parcial';
        if (estadoForzado) estado = estadoForzado;
        Object.assign(metricas, {
            plataforma, estado, totalElegibles: resultado.length,
            consultasEjecutadas: consultas.size,
            ...(consultasPrevistas !== null ? { consultasOmitidas: Math.max(0, consultasPrevistas - consultas.size) } : {}),
            peticionesRealizadas: esApify ? null : peticiones,
            totalCrudos: metricas.totalCrudos || 0,
            idiomaDescartadas: 0,
            errores: errores.slice(), duracionMs: Date.now() - inicio,
            ...(corteProveedor ? { corteProveedor: { ...corteProveedor } } : {}),
            motivoFinalizacion: motivoForzado || (timeout ? 'timeout' : limitado ? metricas.motivoFinalizacion : errores.length ? errores[0].tipo : metricas.motivoFinalizacion || 'agotado'),
            resultadosConsultas: [...consultas.values()].map(c => {
                const totalElegibles = consultasAtribuibles.has(c.consulta)
                    ? resultado.filter(oferta => consultaPorUrl.get(oferta.url) === c.consulta).length : null;
                return {
                    ...c, totalElegibles,
                    estado: c.errores.length
                        ? (totalElegibles > 0 ? 'parcial' : c.errores.some(e => e.tipo === 'timeout') ? 'timeout' : 'error')
                        : totalElegibles === null ? (c.totalCrudos === 0 ? 'sin_resultados' : null)
                            : totalElegibles === 0 ? 'sin_resultados' : 'completada',
                };
            }),
        });
        for (const [clave, valor] of Object.entries({ ...metricas, metricas })) Object.defineProperty(resultado, clave, { value: valor, enumerable: false, configurable: true, writable: true });
        return resultado;
    };
    const ejecutarActor = async (cliente, actor, input, consultasReales, opcionesInicio) => {
        esApify = true;
        comprobar();
        // Reservo margen para arranque, lectura del dataset y eventual abort (15 s por HTTP del SDK).
        if (restante() < 45000) { registrarError('timeout'); throw Object.assign(new Error('Sin margen para iniciar Actor.'), { controlado: true }); }
        for (const consulta of consultasReales) {
            const detalle = consultaEjecutada(consulta);
            detalle.peticionesRealizadas = null;
            detalle.totalCrudos = null;
        }
        let run;
        let abortIntentado = false;
        try {
            const timeout = Math.min(120, Math.floor((restante() - 45000) / 1000));
            // start entrega el ID antes del polling; call lo oculta si falla la espera del SDK.
            run = opcionesInicio
                ? await cliente.actor(actor).start(input, { ...opcionesInicio, timeout, waitForFinish: 0 })
                : await cliente.actor(actor).call(input, { timeout, waitSecs: 1 });
            const terminales = ['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'];
            if (!run?.id && (opcionesInicio || !terminales.includes(run?.status))) throw Object.assign(new Error('Run sin ID.'), { tipo: 'respuesta_invalida' });
            while (run?.status && !terminales.includes(run.status) && restante() > 45000 && !opciones.signal?.aborted) {
                await esperar(1000);
                if (restante() <= 45000) break;
                const actual = await cliente.run(run.id).get();
                if (!actual?.status || (opcionesInicio && actual.id !== run.id)) throw Object.assign(new Error('Run inválido.'), { tipo: 'respuesta_invalida' });
                run = actual;
            }
            if (!run?.status) throw Object.assign(new Error('Run inválido.'), { tipo: 'respuesta_invalida' });
            if (!terminales.includes(run.status)) {
                registrarError('timeout');
                if (run?.id) {
                    abortIntentado = true;
                    try {
                        const detenida = await cliente.run(run.id).abort();
                        if (!['ABORTED', 'SUCCEEDED', 'FAILED', 'TIMED-OUT'].includes(detenida?.status)) registrarError('cancelacion_no_confirmada');
                    } catch { registrarError('cancelacion_no_confirmada'); }
                }
            } else if (run.status !== 'SUCCEEDED') registrarError(run.status === 'TIMED-OUT' ? 'timeout' : 'actor');
            comprobar();
            if (!run?.defaultDatasetId) {
                if (opcionesInicio && run.status === 'SUCCEEDED') registrarError('respuesta_invalida');
                return { items: [] };
            }
            const datos = await cliente.dataset(run.defaultDatasetId).listItems();
            comprobar();
            if (!Array.isArray(datos?.items)) {
                throw Object.assign(new Error('Dataset inválido.'), opcionesInicio ? { tipo: 'respuesta_invalida' } : {});
            }
            return datos;
        } catch (error) {
            if (!error.controlado) {
                const codigoHttp = error.statusCode;
                const registrado = registrarError(error.tipo || (['ECONNABORTED', 'ETIMEDOUT'].includes(error.code)
                    ? 'timeout' : codigoHttp === 429 ? 'limite_solicitudes' : codigoHttp ? 'http' : 'red'), undefined, codigoHttp);
                if (plataforma === 'bumeran' && registrado.tipo === 'http' && codigoHttp === 403) {
                    registrado.faseActor = run?.id ? 'con_run_id' : 'sin_run_id';
                }
                if (!run?.id) registrado.mensaje = codigoHttp === 403
                    ? 'El proveedor rechazó el inicio del Actor. No recibí un run ID; no intenté cancelación remota.'
                    : `${registrado.mensaje} No recibí un run ID; no intenté cancelación remota y no puedo confirmar si el Actor inició.`;
                error.controlado = true;
            }
            if (run?.id && !abortIntentado && !['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'].includes(run.status)) {
                abortIntentado = true;
                try {
                    const detenida = await cliente.run(run.id).abort();
                    if (!['ABORTED', 'SUCCEEDED', 'FAILED', 'TIMED-OUT'].includes(detenida?.status)) registrarError('cancelacion_no_confirmada');
                } catch { registrarError('cancelacion_no_confirmada'); }
            }
            throw error;
        }
    };
    return {
        solicitar, esperar, finalizar, ejecutarActor, comprobar, registrarError,
        peticionesUsadas: () => peticiones,
        corteProveedorDetectado: () => (corteProveedor ? { ...corteProveedor } : null),
        atribuirOfertas: (consulta, ofertas) => {
            consultasAtribuibles.add(consulta);
            for (const oferta of ofertas) {
                if (oferta.url && !consultaPorUrl.has(oferta.url)) consultaPorUrl.set(oferta.url, consulta);
            }
        },
        recibidas: (consulta, cantidad) => { consultaEjecutada(consulta).totalCrudos += cantidad; },
        registrarFilasInvalidas: consulta => {
            const error = registrarError('respuesta_invalida', consulta);
            error.mensaje = 'No pude normalizar todas las filas recibidas del proveedor.';
        },
        conservar: obtener => { snapshot = obtener; },
        sinCredenciales: () => { estadoForzado = 'sin_credenciales'; motivoForzado = 'sin_credenciales'; return finalizar([]); },
    };
}

module.exports = { crearEjecucionFuente };
