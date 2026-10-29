import pg from 'pg';

// NUMERIC/DECIMAL → number (preços com 2 casas cabem com folga em double)
pg.types.setTypeParser(1700, v => (v === null ? null : Number(v)));
// TIMESTAMP sem fuso → string "YYYY-MM-DDTHH:MM:SS" (horário de São Paulo, sem conversão)
pg.types.setTypeParser(1114, v => v.replace(' ', 'T').slice(0, 19));
// DATE → string "YYYY-MM-DD"
pg.types.setTypeParser(1082, v => v);

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.PG_POOL_MAX || 5),
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 15_000, // folga para o banco "acordar" (scale-to-zero)
});

// Conexões ociosas podem ser derrubadas pelo provedor; sem este handler o processo cai.
pool.on('error', err => console.error('Conexão ociosa do Postgres encerrada:', err.message));

export const query = (text, params) => pool.query(text, params);

export async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
