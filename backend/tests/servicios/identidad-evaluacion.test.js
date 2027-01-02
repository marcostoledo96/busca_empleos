jest.mock('dotenv', () => ({ config: jest.fn() }));
const identidad = require('../../src/servicios/evaluacion/identidad-evaluacion');
const entradas = require('../../src/servicios/evaluacion/entradas-evaluacion');
const proveedor = require('../../src/config/deepseek');
const prefs = { nombre: 'Perfil sintético', stack_tecnologico: ['TypeScript'], modelo_ia: 'deepseek-v4-flash' };
const oferta = { titulo: 'Desarrollo junior', descripcion: 'TypeScript' };

test('ordeno objetos recursivamente sin ordenar arrays ni perder null, cero o vacíos', () => {
    expect(identidad.serializarCanonico({ z: 0, a: { y: null, b: [] } })).toBe('{"a":{"b":[],"y":null},"z":0}');
    expect(identidad.crearHash({ a: ['X', 'Y'] })).not.toBe(identidad.crearHash({ a: ['Y', 'X'] }));
});

test('la firma usa instrucciones finales reales y configuración efectiva sin secretos', () => {
    const actual = identidad.construirIdentidadEvaluacion(oferta, prefs);
    expect(actual.criterios.mensaje_sistema).toBe(entradas.construirInstruccionesDesdePreferencias(prefs, { compacto: true }));
    expect(actual.criterios.proveedor).toEqual(proveedor.CONFIGURACION_DECISION);
    expect(actual.criterios.modelo).toBe('deepseek-flash');
    expect(actual.oferta.mensaje_usuario).toBe(entradas.construirPromptEvaluacion(oferta, { compacto: true, porEvidencia: true }));
    expect(JSON.stringify(actual)).not.toMatch(/API_KEY|Authorization|Bearer/);
});

test('alias y modelo canónico comparten firma, Pro no y temperatura inerte no afecta', () => {
    const firma = identidad.crearFirmaCriterios(prefs);
    expect(identidad.crearFirmaCriterios({ ...prefs, modelo_ia: 'deepseek-flash' })).toBe(firma);
    expect(identidad.crearFirmaCriterios({ ...prefs, modelo_ia: 'deepseek-v4-pro' })).not.toBe(firma);
    expect(identidad.crearFirmaCriterios({ ...prefs, temperatura_evaluacion: 0.9 })).toBe(firma);
    expect(actualesSinOperativos()).not.toMatch(/timeout|usage|duracion|API_KEY/);
    function actualesSinOperativos() { return JSON.stringify(identidad.construirCriteriosEvaluacion(prefs)); }
});

test.each([
    { thinking: { type: 'disabled' } }, { reasoning_effort: 'high' },
    { max_tokens: 4096 }, { response_format: { type: 'text' } },
])('configuración efectiva distinta genera firma distinta sin cambiar el hash de la oferta: %j', cambio => {
    const actual = identidad.construirIdentidadEvaluacion(oferta, prefs);
    let otra;
    jest.isolateModules(() => {
        jest.doMock('../../src/config/deepseek', () => ({ ...proveedor,
            CONFIGURACION_DECISION: { ...proveedor.CONFIGURACION_DECISION, ...cambio },
        }));
        otra = require('../../src/servicios/evaluacion/identidad-evaluacion').construirIdentidadEvaluacion(oferta, prefs);
    });
    jest.dontMock('../../src/config/deepseek');
    expect(otra.hash_oferta).toBe(actual.hash_oferta);
    expect(otra.firma_criterios_evaluacion).not.toBe(actual.firma_criterios_evaluacion);
});

test.each(['evaluacion-v13', 'evaluacion-v14', 'evaluacion-v15', 'evaluacion-v16', 'evaluacion-v17', 'evaluacion-v18', 'evaluacion-v29', 'evaluacion-v30', 'evaluacion-v31', 'evaluacion-v32', 'evaluacion-v33', 'evaluacion-v34', 'evaluacion-v35'])('el contrato activo separa la firma y la clave de caché de %s', version => {
    const opciones = { instrucciones: 'Sistema sintético explícito' };
    const actual = identidad.construirIdentidadEvaluacion(oferta, prefs, opciones);
    const firmaAnterior = identidad.crearFirmaCriterios(prefs, { ...opciones, version });
    expect(actual.criterios.version).toBe('evaluacion-v36');
    expect(actual.firma_criterios_evaluacion).not.toBe(firmaAnterior);
    expect(actual.oferta.version).toBe('evaluacion-v36');
    const anterior = identidad.construirIdentidadEvaluacion(oferta, prefs, { ...opciones, version });
    const compacto = ['evaluacion-v33', 'evaluacion-v34', 'evaluacion-v35'].includes(version);
    const porEvidencia = ['evaluacion-v34', 'evaluacion-v35'].includes(version);
    const porEvidenciaHistorica = version === 'evaluacion-v34';
    expect(anterior.criterios.mensaje_sistema).toBe(
        porEvidenciaHistorica
            ? `${opciones.instrucciones}\n\n${entradas.INSTRUCCIONES_CONTRATO_COMPACTO}\n\n${entradas.INSTRUCCIONES_DECISION_EVIDENCIA}`
            : compacto
                ? `${opciones.instrucciones}\n\n${entradas.INSTRUCCIONES_CONTRATO_COMPACTO}`
                : opciones.instrucciones
    );
    expect(anterior.firma_criterios_evaluacion).toBe(firmaAnterior);
    expect(anterior.oferta).toEqual({
        ...actual.oferta,
        version,
        mensaje_usuario: entradas.construirPromptEvaluacion(oferta, { compacto, porEvidencia }),
    });
    expect(actual.hash_oferta).not.toBe(anterior.hash_oferta);
    const legado = { estado_evaluacion: 'rechazada', firma_criterios_evaluacion: firmaAnterior };
    expect(identidad.obtenerVigenciaEvaluacion(legado, actual.firma_criterios_evaluacion)).toBe('anterior');
    expect(legado).toEqual({ estado_evaluacion: 'rechazada', firma_criterios_evaluacion: firmaAnterior });
});

test('versionar reglas provoca miss sin modificar mensajes reales', () => {
    const anterior = identidad.construirIdentidadEvaluacion(oferta, prefs, { version: 'evaluacion-v31' });
    const ultimaLegada = identidad.construirIdentidadEvaluacion(oferta, prefs, { version: 'evaluacion-v32' });
    expect(ultimaLegada.criterios.mensaje_sistema).toBe(anterior.criterios.mensaje_sistema);
    expect(ultimaLegada.oferta.mensaje_usuario).toBe(anterior.oferta.mensaje_usuario);
    expect(ultimaLegada.firma_criterios_evaluacion).not.toBe(anterior.firma_criterios_evaluacion);
    expect(ultimaLegada.hash_oferta).not.toBe(anterior.hash_oferta);
});

test('orden equivalente de objetos produce mensajes y firmas equivalentes', () => {
    const una = { ...prefs, tecnologias_detalle: [{ nombre: 'TypeScript', nivel: 'basico', evidencia: 'Proyecto sintético' }] };
    const otra = { tecnologias_detalle: [{ evidencia: 'Proyecto sintético', nivel: 'basico', nombre: 'TypeScript' }], ...prefs };
    expect(identidad.construirIdentidadEvaluacion(oferta, una)).toEqual(identidad.construirIdentidadEvaluacion(oferta, otra));
});

test('firma legacy ausente es desconocida, distinta anterior, igual actual; errores nunca actual', () => {
    const fila = { estado_evaluacion: 'aprobada', firma_criterios_evaluacion: 'firma' };
    expect(identidad.obtenerVigenciaEvaluacion(fila, 'firma')).toBe('actual');
    expect(identidad.obtenerVigenciaEvaluacion(fila, 'otra')).toBe('anterior');
    expect(identidad.obtenerVigenciaEvaluacion({ ...fila, firma_criterios_evaluacion: null }, 'firma')).toBe('desconocida');
    expect(identidad.obtenerVigenciaEvaluacion({ ...fila, evaluacion_error_mensaje: 'Error' }, 'firma')).toBe('desconocida');
    expect(identidad.obtenerVigenciaEvaluacion({ ...fila, estado_evaluacion: 'pendiente' }, 'firma')).toBe('desconocida');
    expect(identidad.obtenerVigenciaEvaluacion(fila, null)).toBe('desconocida');
});
