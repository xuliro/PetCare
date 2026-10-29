import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';

// O Firebase Hosting só repassa ao Cloud Run o cookie com este nome exato.
export const COOKIE_SESSAO = '__session';
const DURACAO_SESSAO_S = 7 * 24 * 3600; // 7 dias

// Valida o ID token emitido pelo Google Identity Services no navegador:
// assinatura, emissor, validade e se foi emitido para o NOSSO client ID.
export function criarVerificadorGoogle(clientId) {
  const client = new OAuth2Client(clientId);
  return async credential => {
    const ticket = await client.verifyIdToken({ idToken: credential, audience: clientId });
    return ticket.getPayload();
  };
}

export function lerCookie(req, nome) {
  const cabecalho = req.headers.cookie;
  if (!cabecalho) return null;
  for (const parte of cabecalho.split(';')) {
    const i = parte.indexOf('=');
    if (i > 0 && parte.slice(0, i).trim() === nome) {
      try { return decodeURIComponent(parte.slice(i + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

const opcoesCookie = seguro => ({ httpOnly: true, secure: seguro, sameSite: 'lax', path: '/' });

export function emitirSessao(res, usuarioId, segredo, seguro) {
  const token = jwt.sign({}, segredo, {
    subject: String(usuarioId), expiresIn: DURACAO_SESSAO_S, algorithm: 'HS256', issuer: 'petcare',
  });
  res.cookie(COOKIE_SESSAO, token, { ...opcoesCookie(seguro), maxAge: DURACAO_SESSAO_S * 1000 });
}

// Devolve o id do usuário da sessão, ou null se não houver sessão válida.
export function lerSessao(req, segredo) {
  const token = lerCookie(req, COOKIE_SESSAO);
  if (!token) return null;
  try {
    const p = jwt.verify(token, segredo, { algorithms: ['HS256'], issuer: 'petcare' });
    const id = Number(p.sub);
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

export function encerrarSessao(res, seguro) {
  res.clearCookie(COOKIE_SESSAO, opcoesCookie(seguro));
}
