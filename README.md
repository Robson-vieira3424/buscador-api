# promo-watch

API em NestJS que monitora preços de hardware (GPU, SSD, processador...) em intervalos
configuráveis e manda alerta no Telegram quando o preço entra em promoção.

## Como funciona

```
cron (a cada N min) ─▶ coletores ─▶ histórico de preço (Postgres) ─▶ regra de alerta ─▶ Telegram
```

- **Watch**: um item monitorado. Pode ser:
  - `PRODUCT_URL`: link de um produto específico em qualquer loja (KaBuM, Pichau, Terabyte, Amazon...).
    O coletor lê o JSON-LD `schema.org/Product` que as lojas publicam para o Google, então
    **não depende do layout da página**. Se não achar, tenta as meta tags de preço.
  - `SEARCH`: busca por termo no Mercado Livre (API oficial), pegando o menor preço de produto novo.
    Use `mustInclude` / `mustExclude` para filtrar anúncios errados ("usado", "7700x", "cooler"...).
- **Regras de alerta** (qualquer uma dispara):
  - preço ≤ `targetPrice`;
  - preço `dropPercent`% abaixo da média dos últimos 7 dias (precisa de ≥ 3 coletas).
- **Anti-spam**: dentro de `ALERT_COOLDOWN_HOURS` só avisa de novo se o preço cair ainda mais.
- Itens são verificados um por vez, com `DELAY_BETWEEN_REQUESTS_MS` entre eles, para não martelar as lojas.

## Subindo local

```bash
cp .env.example .env          # preencha o Telegram
docker compose up -d db   # antes, descomente o "ports" do db no docker-compose.yml
npm install
npx prisma migrate deploy
npm run start:dev
```

Depois use o `requests.http` para testar o Telegram e cadastrar os itens.
Sempre teste um item novo com `POST /monitor/run/:id?notify=false` para confirmar que o preço foi lido certo.

## Subindo na VPS

```bash
git clone https://github.com/Robson-vieira3424/buscador-api.git && cd buscador-api
cp .env.example .env && nano .env   # Telegram
docker compose up -d --build
docker compose logs -f api

# atualizar depois
git pull && docker compose up -d --build
```

As migrations rodam sozinhas ao subir o container (`prisma migrate deploy`).

```bash
# testar de dentro da VPS (a API só escuta em 127.0.0.1)
curl -X POST localhost:3010/monitor/test-telegram
```

Ou sem Docker, com PM2: `npm ci && npx prisma generate && npm run build && npx prisma migrate deploy && pm2 start dist/main.js --name promo-watch`.

## Telegram

1. No Telegram, fale com **@BotFather** → `/newbot` → copie o token para `TELEGRAM_BOT_TOKEN`.
2. Mande qualquer mensagem para o seu bot.
3. Abra `https://api.telegram.org/bot<TOKEN>/getUpdates` e copie `message.chat.id` para `TELEGRAM_CHAT_ID`.
4. `POST /monitor/test-telegram`.

## Mercado Livre (opcional)

A busca da API do ML exige access token. Configuração única:

1. Crie um app em https://developers.mercadolivre.com.br (Minhas aplicações) com um redirect URI qualquer seu.
2. Abra no navegador:
   `https://auth.mercadolivre.com.br/authorization?response_type=code&client_id=SEU_APP_ID&redirect_uri=SEU_REDIRECT`
3. Autorize e copie o `code` da URL de retorno.
4. Troque o code pelo token:
   ```bash
   curl -X POST https://api.mercadolibre.com/oauth/token \
     -d grant_type=authorization_code -d client_id=SEU_APP_ID -d client_secret=SEU_SECRET \
     -d code=O_CODE -d redirect_uri=SEU_REDIRECT
   ```
5. Coloque `ML_CLIENT_ID`, `ML_CLIENT_SECRET` e o `refresh_token` retornado (`ML_REFRESH_TOKEN`) no `.env`.

Depois disso a API renova o token sozinha e salva o refresh_token novo na tabela `Setting`.

## Cupons

O alerta olha o **preço final**: preço da página menos o melhor cupom que vale para aquele produto.

- **O buscador descobre sozinho** a cada `COUPON_DISCOVERY_MINUTES` (padrão 5 min) na página de cupons da KaBuM e na Cuponomia,
  e avisa no Telegram com o efeito nas suas placas. Você não precisa fazer nada:
  - cupom com lista de produtos → vale sozinho para os produtos da lista (🟢);
  - cupom de todo o site / categoria → entra sozinho no cálculo (🟡 conferir no carrinho). Desligue com `COUPON_AUTO_ACTIVATE=false`;
  - "produtos selecionados" sem lista → só avisa, porque não dá para saber se vale (ative pelo painel se quiser).
- **Cadastro manual é opcional** (`POST /coupons`), para cupom que você achou por conta própria:
  `"10% até R$ 300, mín. R$ 3.000, em placas de vídeo"`.
- **Cruzamento**: se o cupom tem link de "produtos selecionados", o buscador abre a lista e confere se o código
  do seu produto (KaBuM `779095`) está lá. Se estiver, o cupom vale (🟢 `CONFIRMED`) mesmo sem você confirmar.
  Cupom de regra geral ("todo o site", "hardware") que você ativar vale como 🟡 `PROBABLE` (conferir no carrinho).
  "Produtos selecionados" sem lista só vale depois que você ativa.
- A média de 7 dias continua usando o preço sem cupom, para um cupom passageiro não distorcer.

Contrato completo para o painel: [`docs/API-cupons.md`](docs/API-cupons.md).
Para calibrar as fontes sem gravar nada: `POST /coupons/discover?dryRun=true`.

## Endpoints

| Método | Rota | O quê |
|---|---|---|
| POST | `/watches` | cadastra item |
| GET | `/watches` | lista |
| PATCH / DELETE | `/watches/:id` | edita / remove |
| GET | `/watches/:id/history?days=30` | histórico de preço |
| GET | `/watches/:id/alerts` | alertas enviados |
| POST | `/monitor/run` | roda todos agora |
| POST | `/monitor/run/:id?notify=false` | testa um item |
| POST | `/monitor/test-telegram` | testa o bot |
| GET | `/watches/summary` | painel: último preço, cupom e distância do alvo |
| GET / POST | `/coupons` | lista (`?status=`) / cadastra cupom |
| PATCH / DELETE | `/coupons/:id` | ativa, ignora, edita / remove |
| GET | `/coupons/active-products` | produtos com cupom valendo agora |
| GET | `/coupons/:id/affected` | onde o cupom vale e o "se valer" |
| POST | `/coupons/discover?dryRun=true` | roda a descoberta (dry-run não grava) |

> Com `API_KEY` no `.env`, toda rota exige o header `x-api-key` (menos `GET /health`). Sem `API_KEY`, a API fica aberta —
> só aceitável enquanto ela escuta apenas em `127.0.0.1`. Painel na Vercel: [`docs/deploy-vercel.md`](docs/deploy-vercel.md).

## Limitações conhecidas

- Algumas lojas usam Cloudflare/anti-bot e podem responder 403 para `fetch`. O erro fica em `lastError`
  do watch. Se acontecer com uma loja que você quer muito, o próximo passo é um coletor com Playwright.
- Preço à vista no PIX nem sempre está no JSON-LD. A loja pode mostrar um valor menor na página.

## Próximos passos

- Coletor de agregadores (Pelando/Promobit) para pegar promoções relâmpago e cupons.
- Comandos no bot do Telegram (`/add <link> <preço>`, `/list`) para não precisar de REST.
- Gráfico de histórico de preço.
