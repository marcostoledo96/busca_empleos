jest.mock('../../src/config/base-datos', () => ({}));
const { CLAVES, liberarBloqueoSeguro } = require('../../src/utils/bloqueo-concurrente');
const sql = 'SELECT pg_advisory_unlock($1)';

afterEach(() => jest.restoreAllMocks());

test('descarto el cliente si falla el unlock, sin reintento ni error para el llamador', async () => {
    const client = { query: jest.fn().mockRejectedValue(new Error('Red sintética')), release: jest.fn() };
    const aviso = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(liberarBloqueoSeguro(client, CLAVES.OPERACION_SCRAPING)).resolves.toBeUndefined();
    expect(client.query.mock.calls).toEqual([[sql, [CLAVES.OPERACION_SCRAPING]]]);
    expect(client.release.mock.calls).toEqual([[true]]);
    expect(aviso.mock.calls).toEqual([['[Bloqueo] No pude confirmar la liberación del bloqueo.']]);
});

test('si el unlock responde, devuelvo el cliente normalmente al pool', async () => {
    const client = { query: jest.fn().mockResolvedValue({ rows: [{ pg_advisory_unlock: true }] }), release: jest.fn() };
    await expect(liberarBloqueoSeguro(client, CLAVES.EVALUACION_OFERTAS)).resolves.toBeUndefined();
    expect(client.query.mock.calls).toEqual([[sql, [CLAVES.EVALUACION_OFERTAS]]]);
    expect(client.release.mock.calls).toEqual([[]]);
});
