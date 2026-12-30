// Utilidad de bloqueo concurrente — Advisory Locks de PostgreSQL.
//
// ¿Por qué Advisory Locks y no un booleano en memoria?
// Porque el bloqueo en memoria se pierde si el servidor se reinicia o si
// hay múltiples instancias. Los Advisory Locks son gestionados por PostgreSQL,
// así que sobreviven reinicios y funcionan incluso con múltiples procesos de Node.js.
//
// ¿Cómo funcionan?
// pg_try_advisory_lock(clave) intenta adquirir un lock con un número entero.
// Si ya está tomado, retorna false. Si lo consigue, retorna true.
// pg_advisory_unlock(clave) libera el lock.

const pool = require('../config/base-datos');

const CLAVES = {
    EVALUACION_OFERTAS: 10001,
    OPERACION_SCRAPING: 10002,
};

/**
 * Intenta adquirir un Advisory Lock de PostgreSQL.
 *
 * @param {number} clave - Número identificador del lock.
 * @returns {Object} { ok: true, client } si se adquirió, { ok: false } si ya está tomado.
 */
async function intentarAdquirirLock(clave) {
    const client = await pool.connect();
    try {
        const { rows } = await client.query('SELECT pg_try_advisory_lock($1) AS ok', [clave]);
        if (!rows[0].ok) {
            client.release();
            return { ok: false };
        }
        return { ok: true, client };
    } catch (err) {
        client.release();
        throw err;
    }
}

/**
 * Libera un Advisory Lock. Si la consulta falla, descarta el cliente para no reciclar una sesión bloqueada.
 *
 * @param {Object} client - Cliente de PostgreSQL con el lock adquirido.
 * @param {number} clave - Número identificador del lock.
 */
async function liberarBloqueo(client, clave) {
    try {
        await client.query('SELECT pg_advisory_unlock($1)', [clave]);
    } catch (error) {
        client.release(true);
        throw error;
    }
    client.release();
}

/**
 * Intenta liberar un Advisory Lock sin propagar errores al llamador.
 *
 * @param {Object|null} client - Cliente de PostgreSQL con el lock adquirido.
 * @param {number} clave - Número identificador del lock.
 */
async function liberarBloqueoSeguro(client, clave) {
    if (!client || !clave) return;
    try {
        await liberarBloqueo(client, clave);
    } catch {
        console.warn('[Bloqueo] No pude confirmar la liberación del bloqueo.');
    }
}

module.exports = { CLAVES, intentarAdquirirLock, liberarBloqueo, liberarBloqueoSeguro };
