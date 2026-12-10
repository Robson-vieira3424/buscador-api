/**
 * Proxy da Vercel para o buscador-api.
 *
 * Copie para o projeto do FRONT em: api/proxy.ts   (e o vercel.json ao lado do package.json)
 *
 * O navegador chama  /backend/watches/summary
 * a Vercel reescreve para  /api/proxy?__path=watches/summary
 * e esta função repassa para  API_URL/watches/summary  com a x-api-key.
 *
 * Assim a API_KEY fica só no servidor da Vercel (nunca no JavaScript do navegador),
 * e o painel exige a senha PANEL_PASSWORD no header x-panel-password.
 *
 * Variáveis de ambiente na Vercel (Settings → Environment Variables):
 *   API_URL         https://promo-api.seudominio.com.br   (sem barra no final)
 *   API_KEY         a mesma do .env da VPS
 *   PANEL_PASSWORD  senha que você digita no painel
 */
async function handler(req: Request): Promise<Response> {
  const { API_URL, API_KEY, PANEL_PASSWORD } = process.env;
  if (!API_URL || !API_KEY || !PANEL_PASSWORD) {
    return json(500, { message: 'Proxy sem API_URL / API_KEY / PANEL_PASSWORD configurados na Vercel' });
  }

  if (!safeEqual(req.headers.get('x-panel-password') ?? '', PANEL_PASSWORD)) {
    return json(401, { message: 'Senha do painel inválida' });
  }

  const url = new URL(req.url);
  const path = (url.searchParams.get('__path') ?? '').replace(/^\/+/, '');
  url.searchParams.delete('__path');
  const query = url.searchParams.toString();
  const target = `${API_URL}/${path}${query ? `?${query}` : ''}`;

  const hasBody = !['GET', 'HEAD'].includes(req.method);
  const res = await fetch(target, {
    method: req.method,
    headers: {
      'x-api-key': API_KEY,
      ...(hasBody ? { 'content-type': req.headers.get('content-type') ?? 'application/json' } : {}),
    },
    body: hasBody ? await req.text() : undefined,
  });

  return new Response(res.status === 204 ? null : res.body, {
    status: res.status,
    headers: { 'content-type': res.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' },
  });
}

// formato atual das Vercel Functions (runtime Node, padrão): fetch Web Standard
export default { fetch: handler };

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/** Comparação em tempo constante (não vaza a senha pelo tempo de resposta). */
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
