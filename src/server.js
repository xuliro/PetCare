import { criarApp } from './app.js';
import { pool } from './db.js';

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL não definida. Veja .env.example.');
  process.exit(1);
}

if (!process.env.GOOGLE_CLIENT_ID) {
  console.warn('GOOGLE_CLIENT_ID não definida: o login com Google ficará indisponível.');
}

const port = Number(process.env.PORT || 8080);
const server = criarApp().listen(port, () => console.log(`PetCare API ouvindo na porta ${port}`));

// O Cloud Run envia SIGTERM antes de desligar a instância.
const encerrar = sinal => {
  console.log(`${sinal} recebido, encerrando...`);
  server.close(() => pool.end().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 9_000).unref();
};
process.on('SIGTERM', () => encerrar('SIGTERM'));
process.on('SIGINT', () => encerrar('SIGINT'));
