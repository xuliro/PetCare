// Aplica os arquivos db/*.sql em ordem, uma única vez cada.
// Uso:  DATABASE_URL=... node scripts/migrate.js          (só schema)
//       DATABASE_URL=... node scripts/migrate.js --demo   (schema + dados de demonstração)
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db');
const incluirDemo = process.argv.includes('--demo');
const url = process.env.DATABASE_URL_DIRECT || process.env.DATABASE_URL;

if (!url) {
  console.error('Defina DATABASE_URL (ou DATABASE_URL_DIRECT) antes de rodar a migração.');
  process.exit(1);
}

const client = new pg.Client({ connectionString: url });
await client.connect();

try {
  await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    arquivo VARCHAR(200) PRIMARY KEY,
    aplicado_em TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);
  const { rows } = await client.query('SELECT arquivo FROM schema_migrations');
  const feitos = new Set(rows.map(r => r.arquivo));

  const arquivos = (await readdir(dir))
    .filter(f => f.endsWith('.sql'))
    .filter(f => incluirDemo || !f.includes('demo'))
    .sort();

  for (const arquivo of arquivos) {
    if (feitos.has(arquivo)) { console.log(`= ${arquivo} (já aplicado)`); continue; }
    const sql = await readFile(path.join(dir, arquivo), 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (arquivo) VALUES ($1)', [arquivo]);
      await client.query('COMMIT');
      console.log(`+ ${arquivo}`);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Falha em ${arquivo}: ${err.message}`);
    }
  }
  console.log('Migração concluída.');
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
} finally {
  await client.end();
}
