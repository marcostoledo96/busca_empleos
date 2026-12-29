const { TOKEN, EMAIL, ofertaLinkedin } = require('./issue-57-entorno');

const CITA_JS = 'desarrollar aplicaciones JavaScript';
const CITA_DIRECTORIO = 'Active Directory es obligatorio';
const CITA_KAFKA = 'Kafka es obligatorio';
const CITA_JAVA = 'Java obligatorio y excluyente';

function aprobacionCompacta(p) {
    return { m: true, p, r: 'JavaScript', o: CITA_JS, c: ['stack_tecnologico', 'JavaScript'] };
}

function crearProveedores() {
    let escenario = 'correcto';
    let liberar;
    let espera;
    let esperaEvaluacion;
    let liberarEvaluacion;
    const llamadas = [];
    const inesperadas = [];
    const prohibir = nombre => {
        inesperadas.push(nombre);
        throw new Error(`Operación externa no permitida: ${nombre}`);
    };
    const cambiar = valor => {
        if (!['correcto', 'vacio', '429', '500', '503', 'timeout', 'invalido', 'parcial', 'retenido', 'volumen', 'ia_aprobada_con_evidencia', 'ia_aprobada_compacta', 'ia_aprobada_legada_con_evidencia', 'ia_incompleta', 'ia_error', 'ia_rechazada', 'ia_rechazo_java', 'ia_cv', 'ia_decision_binaria'].includes(valor)) {
            throw new Error('Escenario sintético desconocido.');
        }
        escenario = valor;
        if (valor === 'retenido') espera = new Promise(resolve => { liberar = resolve; });
    };
    class ApifyClient {
        actor(id) {
            const permitidos = ['hKByXkMQaC5Qt9UMN', 'TrtlecxAsNRbKl1na', 'shahidirfan/bumeran-jobs-scraper', 'bYSAbQqxwImLaf2nb'];
            if (!permitidos.includes(id)) return prohibir('Actor desconocido');
            const ejecutar = async input => {
                llamadas.push({ tipo: 'actor', id, input });
                if (escenario === 'retenido') await espera;
                if (['429', '500', '503'].includes(escenario) || (escenario === 'parcial' && id !== permitidos[0])) {
                    throw Object.assign(new Error('Proveedor sintético no disponible.'), { statusCode: Number(escenario) || 503 });
                }
                return { id: 'run-ficticio', status: escenario === 'timeout' ? 'TIMED-OUT' : 'SUCCEEDED',
                    defaultDatasetId: `${id}-dataset` };
            };
            return id === 'shahidirfan/bumeran-jobs-scraper' ? { start: ejecutar } : { call: ejecutar };
        }
        dataset(id) {
            return { listItems: async () => {
                llamadas.push({ tipo: 'dataset', id });
                if (escenario === 'invalido') return { items: null };
                return { items: id === 'hKByXkMQaC5Qt9UMN-dataset' && !['vacio', 'timeout'].includes(escenario)
                    ? (escenario === 'volumen' ? Array.from({ length: 25 }, (_, indice) => ofertaLinkedin(indice + 1))
                        : escenario === 'ia_decision_binaria' ? [ofertaLinkedin(1), { ...ofertaLinkedin(2),
                            jobDescription: `${CITA_DIRECTORIO} para este puesto.` }]
                            : escenario === 'ia_rechazada' ? [ofertaLinkedin(1), { ...ofertaLinkedin(2),
                                jobDescription: `${CITA_KAFKA} para este puesto.` }, ofertaLinkedin(1)]
                                : [ofertaLinkedin(1), ofertaLinkedin(2), ofertaLinkedin(1)]) : [] };
            } };
        }
        run() { return prohibir('control remoto inesperado de Actor'); }
    }
    const firebase = { verifyIdToken: async token => {
        if (token === TOKEN) return { uid: 'persona-ficticia-57', email: EMAIL };
        if (token === 'issue57-identidad-ajena') return { uid: 'otra-persona', email: 'otra@example.invalid' };
        throw new Error('Token ficticio inválido.');
    } };
    const fetchSintetico = async (url, opciones = {}) => {
        const destino = new URL(url);
        const llamada = { tipo: 'http', destino: `${destino.origin}${destino.pathname}` };
        llamadas.push(llamada);
        if (destino.hostname === 'api.deepseek.com' && destino.pathname === '/v1/chat/completions') {
            if (esperaEvaluacion) await esperaEvaluacion;
            if (escenario === 'ia_decision_binaria') {
                const texto = JSON.parse(opciones.body).messages.find(mensaje => mensaje.role === 'user')?.content;
                const oferta = texto?.includes(CITA_DIRECTORIO) ? 2 : texto?.includes(CITA_JS) ? 1 : null;
                if (!oferta) return prohibir('Oferta ajena a la decisión binaria');
                llamada.ofertaSintetica = oferta;
                const contenido = oferta === 1 ? aprobacionCompacta(25)
                    : { m: false, p: 90, r: 'Active Directory', o: CITA_DIRECTORIO, c: ['conocimientos_ausentes', 'Active Directory'] };
                return { ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(contenido) } }] }) };
            }
            if (escenario === 'ia_rechazo_java') {
                const texto = JSON.parse(opciones.body).messages.find(mensaje => mensaje.role === 'user')?.content;
                if (!texto?.includes(CITA_JAVA)) return prohibir('Falta el requisito de Java en el aviso enviado a IA');
                const contenido = { m: false, p: 90, r: 'Java', o: CITA_JAVA, c: null };
                return { ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(contenido) } }] }) };
            }
            if (escenario === 'ia_error') return { ok: false, status: 503, headers: { get: () => '0.001' }, text: async () => 'Fallo sintético de IA.' };
            // El ciclo vacío no extrae avisos nuevos, pero evalúa los pendientes sintéticos de JavaScript.
            return { ok: true, json: async () => ({ choices: [{ finish_reason: 'stop', message: {
                content: JSON.stringify(escenario === 'ia_cv' ? {
                    nombre: 'Propuesta sintética revisable', perfil_profesional: 'Documento pruebas de software.',
                    preguntas: [
                        { campo: 'docker', pregunta: '¿Confirmo Docker básico?', motivo: 'Requiere revisión.', sugerencia: 'basico' },
                        { campo: 'modalidad_aceptada', pregunta: '¿Confirmo remoto?', motivo: 'No es un hecho acreditado.', sugerencia: 'remoto' },
                    ],
                } : ['vacio', 'ia_aprobada_compacta', 'ia_aprobada_con_evidencia'].includes(escenario) ? aprobacionCompacta(85)
                    : escenario === 'ia_rechazada' ? { m: false, p: 20, r: 'Kafka', o: CITA_KAFKA, c: ['conocimientos_ausentes', 'Kafka'] }
                    : escenario === 'ia_incompleta' ? { match: true }
                    : { match: true, porcentaje: 85, razon: 'Cumplo los requisitos sintéticos.',
                        ...(escenario === 'ia_aprobada_legada_con_evidencia' ? { explicacion: { cumplidos: [{
                            requisito: 'JavaScript', tipo: 'obligatorio',
                            evidencia_oferta: CITA_JS,
                            evidencia_perfil: 'Desarrollo junior JavaScript',
                            explicacion: 'El perfil coincide con la tecnología solicitada.',
                        }] } } : {}),
                    }),
            } }] }) };
        }
        if (destino.origin === 'https://www.computrabajo.com.ar'
            && destino.pathname === '/trabajo-de-desarrollo-junior' && destino.search === ''
            && (opciones.method || 'GET') === 'GET') {
            return { ok: true, text: async () => '<html><body><div id="offersGrid"></div></body></html>' };
        }
        if (destino.hostname === 'ar.computrabajo.com') {
            return { ok: true, text: async () => '<html><body><div id="offersGrid"></div></body></html>' };
        }
        if (destino.hostname === 'remotive.com' && destino.pathname === '/api/remote-jobs') {
            return { ok: true, json: async () => ({ jobs: [] }) };
        }
        if (destino.hostname === 'jooble.org' && destino.pathname === '/api/issue57-sintetico') {
            return { ok: true, json: async () => ({ jobs: [], totalCount: 0 }) };
        }
        if (destino.hostname === 'api.adzuna.com' && destino.pathname.startsWith('/v1/api/jobs/')) {
            return { ok: true, json: async () => ({ results: [], count: 0 }) };
        }
        if (destino.hostname === 'remoteok.com' && destino.pathname.startsWith('/api')) {
            return { ok: true, json: async () => [{}] };
        }
        return prohibir(`HTTP ${destino.hostname}${destino.pathname} ${opciones.method || 'GET'}`);
    };
    return {
        cambiar, llamadas, inesperadas, liberar: () => liberar?.(), fetch: fetchSintetico,
        retenerEvaluacion: () => { esperaEvaluacion = new Promise(resolve => { liberarEvaluacion = resolve; }); },
        liberarEvaluacion: () => { liberarEvaluacion?.(); esperaEvaluacion = undefined; },
        modulos: {
            dotenv: { config: () => ({ parsed: {} }) },
            'apify-client': { ApifyClient },
            firebase,
            'node-cron': { validate: () => true, createTask: () => prohibir('cron'), schedule: () => prohibir('cron') },
            nodemailer: { createTransport: () => prohibir('correo') },
        },
    };
}

// Bloqueo también los transportes nativos: ningún proveedor puede escapar de fetch/SDK.
function cerrarRed(proveedores) {
    const net = require('net');
    const conectar = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function (...argumentos) {
        const normalizados = net._normalizeArgs(argumentos)[0];
        if (normalizados.path || !['127.0.0.1', 'localhost', '::1', undefined].includes(normalizados.host)) {
            proveedores.inesperadas.push('socket externo');
            throw new Error('Socket externo no permitido.');
        }
        return conectar.apply(this, argumentos);
    };
    const fetchAnterior = global.fetch;
    global.fetch = proveedores.fetch;
    return () => { net.Socket.prototype.connect = conectar; global.fetch = fetchAnterior; };
}

function instalarModulos(proveedores) {
    const Module = require('module');
    const original = Module._load;
    const firebase = require.resolve('../../src/config/firebase-admin');
    Module._load = function (nombre, padre, ...resto) {
        if (Object.hasOwn(proveedores.modulos, nombre)) return proveedores.modulos[nombre];
        if (Module._resolveFilename(nombre, padre) === firebase) return proveedores.modulos.firebase;
        return original.call(this, nombre, padre, ...resto);
    };
    return () => { Module._load = original; };
}

module.exports = { crearProveedores, cerrarRed, instalarModulos };
