// Prueba de autorización real para la descarga de captura ciega (#171).
// A diferencia de la suite funcional general, aquí NO se mockea middleware-auth:
// se ejercita verificarAuth completo contra Express (401 sin token, 401 inválido,
// 403 usuario ajeno, 200 solo para EMAIL_AUTORIZADO).

const { createHash } = require('node:crypto');

jest.mock('dotenv', () => ({ config: jest.fn() }));
jest.mock('node-cron', () => ({
    validate: jest.fn(() => true),
    createTask: jest.fn(() => ({ start: jest.fn(), stop: jest.fn(), destroy: jest.fn(), getStatus: jest.fn(() => 'idle') })),
}));
jest.mock('apify-client', () => ({
    ApifyClient: jest.fn(() => ({
        actor: jest.fn(() => { throw new Error('Prohibido Apify'); }),
        dataset: jest.fn(() => { throw new Error('Prohibido Apify'); }),
    })),
}));
jest.mock('nodemailer', () => ({
    createTransport: jest.fn(() => { throw new Error('Prohibido correo'); }),
}));

const mockVerifyIdToken = jest.fn();
jest.mock('../../src/config/firebase-admin', () => ({
    verifyIdToken: (...args) => mockVerifyIdToken(...args),
}));

const locksActivos = new Set();
const ofertas = [];
let nextId = 500;
const preferencias = {
    id: 1,
    terminos_busqueda: ['desarrollador junior'],
    stack_tecnologico: ['TypeScript', 'Node.js'],
    nivel_experiencia: 'junior',
    perfil_profesional: 'Desarrollador web junior con TypeScript y Node.js.',
    zonas_preferidas: [],
    reglas_exclusion: ['Java'],
    modelo_ia_evaluacion: 'deepseek-flash',
};

const mockBd = {
    query: jest.fn(async (sql, params = []) => {
        if (/^(?:BEGIN|COMMIT|ROLLBACK)$/i.test(sql.trim())) return { rows: [] };
        if (/SELECT set_config\('statement_timeout'/i.test(sql)) return { rows: [{ set_config: params[0] }] };
        if (/SELECT pg_try_advisory_lock\(\$1\)/i.test(sql)) {
            if (locksActivos.has(params[0])) return { rows: [{ ok: false }] };
            locksActivos.add(params[0]);
            return { rows: [{ ok: true }] };
        }
        if (/SELECT pg_advisory_unlock\(\$1\)/i.test(sql)) {
            locksActivos.delete(params[0]);
            return { rows: [{ pg_advisory_unlock: true }] };
        }
        if (/SELECT \* FROM preferencias/i.test(sql)) return { rows: [{ ...preferencias }] };
        if (/INSERT INTO ofertas[\s\S]*ON CONFLICT DO NOTHING[\s\S]*RETURNING \*/i.test(sql)) {
            const nueva = {
                id: nextId++,
                titulo: params[0],
                empresa: params[1],
                ubicacion: params[2],
                modalidad: params[3],
                descripcion: params[4],
                url: params[5],
                plataforma: params[6],
                identidad_canonica: params[15],
                estado_evaluacion: 'pendiente',
                fecha_extraccion: new Date().toISOString(),
                fecha_ultima_extraccion: new Date().toISOString(),
            };
            ofertas.push(nueva);
            return { rows: [{ ...nueva }] };
        }
        if (/INSERT INTO evaluacion_lotes/i.test(sql)) {
            return { rows: [{ id: 1, total: params[0], modelo_ia: params[1], estado: 'activo' }] };
        }
        if (/UPDATE evaluacion_lotes/i.test(sql) && /RETURNING \*/i.test(sql)) {
            return { rows: [{ id: 1, estado: params[0] }] };
        }
        if (/UPDATE evaluacion_lotes|SELECT resultado FROM evaluaciones_cache|INSERT INTO evaluaciones_cache/i.test(sql)) {
            return { rows: [] };
        }
        if (/UPDATE ofertas\s+SET estado_evaluacion/i.test(sql)) {
            const fila = ofertas.find(o => o.id === params[3]);
            if (!fila) return { rows: [] };
            Object.assign(fila, { estado_evaluacion: params[0], razon_evaluacion: params[1], porcentaje_match: params[2] });
            return { rows: [{ ...fila }] };
        }
        throw new Error(`SQL no esperado en captura-ciega-auth: ${sql}`);
    }),
    connect: jest.fn(async () => ({ query: mockBd.query, release: jest.fn() })),
};

jest.mock('../../src/config/base-datos', () => mockBd);

process.env.EMAIL_AUTORIZADO = 'dueno@example.com';
process.env.DEEPSEEK_API_KEY = 'clave-deepseek-sintetica-auth';
delete process.env.JOOBLE_API_KEY;

const request = require('supertest');
const app = require('../../src/app');
const servicioTanda = require('../../src/servicios/servicio-tanda-acotada');

describe('Autorización real en GET /api/automatizacion/tanda-acotada/captura-ciega (#171)', () => {
    beforeEach(() => {
        locksActivos.clear();
        ofertas.length = 0;
        nextId = 500;
        mockVerifyIdToken.mockReset();
        servicioTanda._resetearEstado();
        jest.restoreAllMocks();
    });

    test('bloquea sin token (401), token inválido (401) y otro email (403); permite solo al dueño (200 sin caché y sin predicciones)', async () => {
        const ruta = '/ofertas-de-trabajo/oferta-de-trabajo-de-ts-jr-000000000000000000000000000000aa';
        const urlDetalle = `https://ar.computrabajo.com${ruta}`;
        const textoUnico = 'TEXTO_PRIVADO_UNICO_AUTH_171 TypeScript y Node.js junior remoto en Argentina.';
        let payloadEnviado = null;

        jest.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
            const u = String(url);
            if (u.startsWith('https://www.computrabajo.com.ar/trabajo-de-')) {
                return {
                    ok: true, status: 200, headers: { get: () => null },
                    text: async () => `<html><body><article class="box_offer"><h2><a class="js-o-link" href="${ruta}">Dev TS Junior</a></h2><p class="fs16 fc_base mt5">Alfa <span class="mr10">Buenos Aires</span></p><p class="fs13 fc_aux mt15">Hace 1 día</p></article></body></html>`,
                };
            }
            if (u === urlDetalle) {
                return {
                    ok: true, status: 200, headers: { get: () => null },
                    text: async () => `<html><body><p class="mbB">${textoUnico}</p><div class="mbB"><span class="tag base mb10">Remoto</span></div></body></html>`,
                };
            }
            if (u === 'https://api.deepseek.com/v1/chat/completions') {
                payloadEnviado = init.body;
                return {
                    ok: true, status: 200, headers: { get: () => null },
                    json: async () => ({
                        model: 'deepseek-flash',
                        choices: [{
                            finish_reason: 'stop',
                            message: {
                                content: JSON.stringify({
                                    match: true,
                                    porcentaje: 91,
                                    razon: 'DECISION_PRIVADA_NO_EXPONER_EN_CIEGA',
                                    explicacion: {
                                        cumplidos: [{ requisito: 'TypeScript', tipo: 'obligatorio', evidencia_oferta: 'TypeScript', evidencia_perfil: 'TypeScript', explicacion: 'OK' }],
                                        no_cumplidos: [], exclusiones: [], por_confirmar: [],
                                    },
                                }),
                            },
                        }],
                        usage: { prompt_tokens: 300, completion_tokens: 90 },
                    }),
                };
            }
            throw new Error(`Red externa bloqueada: ${u}`);
        });

        const preparada = await servicioTanda.prepararTandaAcotada({ termino: 'desarrollador junior' });
        const resumen = await servicioTanda.ejecutarTandaAcotada(preparada);
        const rutaCaptura = `/api/automatizacion/tanda-acotada/captura-ciega?tandaId=${encodeURIComponent(resumen.tandaId)}`;

        // 1. Sin header Authorization -> 401
        const sinToken = await request(app).get(rutaCaptura);
        expect(sinToken.status).toBe(401);
        expect(JSON.stringify(sinToken.body)).not.toContain('TEXTO_PRIVADO_UNICO_AUTH_171');

        // 2. Token inválido -> 401
        mockVerifyIdToken.mockRejectedValueOnce(Object.assign(new Error('invalid'), { code: 'auth/argument-error' }));
        const tokenInvalido = await request(app).get(rutaCaptura).set('Authorization', 'Bearer token-malo');
        expect(tokenInvalido.status).toBe(401);
        expect(JSON.stringify(tokenInvalido.body)).not.toContain('TEXTO_PRIVADO_UNICO_AUTH_171');

        // 3. Usuario autenticado distinto al dueño -> 403
        mockVerifyIdToken.mockResolvedValueOnce({ uid: 'u2', email: 'intruso@example.com' });
        const otroUsuario = await request(app).get(rutaCaptura).set('Authorization', 'Bearer token-ajeno');
        expect(otroUsuario.status).toBe(403);
        expect(JSON.stringify(otroUsuario.body)).not.toContain('TEXTO_PRIVADO_UNICO_AUTH_171');

        // 4. Dueño autorizado -> 200 con no-store, texto exacto del payload y cero predicciones/secretos
        mockVerifyIdToken.mockResolvedValueOnce({ uid: 'u1', email: 'dueno@example.com' });
        const dueno = await request(app).get(rutaCaptura).set('Authorization', 'Bearer token-dueno');
        expect(dueno.status).toBe(200);
        expect(dueno.headers['cache-control']).toMatch(/no-store/i);
        expect(dueno.body.exito).toBe(true);
        expect(dueno.body.datos.capturaDisponible).toBe(true);
        expect(dueno.body.datos.tandaId).toBe(resumen.tandaId);
        expect(dueno.body.datos.entradas).toHaveLength(1);

        const cuerpoReal = JSON.parse(payloadEnviado);
        const entrada = dueno.body.datos.entradas[0];
        expect(entrada.ofertaId).toBe(500);
        expect(entrada.intento).toBe(1);
        expect(entrada.textoExactoEnviado).toBe(cuerpoReal.messages[1].content);
        expect(entrada.huellaPayload).toBe(createHash('sha256').update(payloadEnviado, 'utf8').digest('hex'));

        const textoRespuesta = JSON.stringify(dueno.body);
        expect(textoRespuesta).not.toContain('DECISION_PRIVADA_NO_EXPONER_EN_CIEGA');
        expect(textoRespuesta).not.toContain('clave-deepseek-sintetica-auth');
        expect(textoRespuesta).not.toContain('Bearer');
        expect(textoRespuesta).not.toMatch(/"(porcentaje|porcentaje_match|razon|razon_evaluacion|decision|match|estado_evaluacion)"/);
    });
});
