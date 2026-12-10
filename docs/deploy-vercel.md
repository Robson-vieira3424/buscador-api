# Painel na Vercel + API na VPS

```
navegador ──▶ Vercel (front + /api/proxy) ──HTTPS + x-api-key──▶ Cloudflare Tunnel ──▶ VPS 127.0.0.1:3010
              senha do painel (x-panel-password)
```

- A **API_KEY nunca vai para o navegador**: fica nas variáveis da Vercel e o proxy adiciona no servidor.
- O navegador só conhece a **senha do painel**, que o proxy confere antes de repassar.
- A VPS continua sem porta nova aberta: o túnel da Cloudflare sai de dentro dela.

## 1. VPS: ligar a chave

```bash
cd /opt/buscador-api && git pull
echo "API_KEY=$(openssl rand -hex 32)" >> .env
grep API_KEY .env            # copie o valor para usar na Vercel
docker compose up -d --build
curl -s localhost:3010/health                       # {"ok":true}  (aberta)
curl -s -o /dev/null -w "%{http_code}\n" localhost:3010/watches   # 401 (sem chave)
```

Depois disso, os comandos `curl` na VPS precisam da chave:
```bash
K=$(grep ^API_KEY .env | cut -d= -f2)
curl -s -H "x-api-key: $K" localhost:3010/watches/summary
```

## 2. Cloudflare Tunnel: publicar a API

No painel da Cloudflare (Zero Trust → Networks → Tunnels), abra o túnel que já atende esta VPS e
adicione um **Public Hostname**:

| Campo | Valor |
|---|---|
| Subdomain | `promo-api` |
| Domain | o seu domínio |
| Service | `HTTP` · `localhost:3010` |

Teste de fora: `curl https://promo-api.SEUDOMINIO/health` → `{"ok":true}`.

> Se o `cloudflared` rodar dentro de um container Docker (e não como serviço da VPS), `localhost:3010`
> não alcança a API. Nesse caso use o IP da VPS na rede do Docker e ajuste o `ports` do compose.

## 3. Front: arquivos para o projeto da Vercel

Copie da pasta `vercel/` deste repositório para a **raiz do projeto do front**:

- `vercel/api/proxy.ts` → `api/proxy.ts`
- `vercel/vercel.json` → `vercel.json` (se já existir, junte os `rewrites`)

O segundo rewrite (`/index.html`) é para SPA com rotas (React Router). Se o front for Next.js,
remova-o e coloque o proxy em `app/api/proxy/route.ts` exportando `GET/POST/PATCH/DELETE`.

No front, chame **`/backend/...`** em vez da URL da API, enviando a senha:

```ts
const senha = localStorage.getItem('painel-senha') ?? '';

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`/backend${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-panel-password': senha, ...init.headers },
  });
  if (res.status === 401) throw new Error('senha');      // mostrar tela de senha
  if (!res.ok) throw new Error((await res.json()).message);
  return res.status === 204 ? (undefined as T) : res.json();
}

// exemplos
api('/watches/summary');
api('/coupons/active-products');
api(`/coupons/${id}`, { method: 'PATCH', body: JSON.stringify({ status: 'ACTIVE' }) });
```

Uma tela simples de senha que salva em `localStorage('painel-senha')` resolve o login.

## 4. Variáveis na Vercel

Settings → Environment Variables (Production e Preview):

| Nome | Valor |
|---|---|
| `API_URL` | `https://promo-api.SEUDOMINIO` (sem barra no final) |
| `API_KEY` | o valor gerado no passo 1 |
| `PANEL_PASSWORD` | a senha que você vai digitar no painel |

Faça um novo deploy depois de criar as variáveis.

## 5. Conferir

```bash
curl -s https://SEU-PAINEL.vercel.app/backend/watches/summary                                 # 401
curl -s -H "x-panel-password: SUA_SENHA" https://SEU-PAINEL.vercel.app/backend/watches/summary  # JSON
```
