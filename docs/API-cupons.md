# API de cupons — contrato para o painel

Base: `http://localhost:3010` (na VPS; via túnel/Cloudflare no painel). CORS liberado (`CORS_ORIGIN`).
Valores em reais são `number` (ex.: `4649.99`). Datas em ISO 8601 (UTC).

## Conceitos

| Campo | Valores | Significado |
|---|---|---|
| `status` | `PENDING` · `ACTIVE` · `IGNORED` · `EXPIRED` | estado gravado. Descobertos de todo o site/categoria já nascem `ACTIVE`; `PENDING` = "produtos selecionados" sem lista (ou com lista: vale sozinho para os produtos listados) |
| `state` | `PENDING` · `ACTIVE` · `EXPIRES_SOON` · `EXPIRED` · `IGNORED` | **use este no front** — já considera a validade (`EXPIRES_SOON` = vence em < 24h) |
| `scope` | `LISTED` · `SITEWIDE` · `CATEGORY` · `UNKNOWN` | lista de produtos · todo o site · categorias · "produtos selecionados" sem lista |
| `confidence` | `CONFIRMED` · `PROBABLE` | 🟢 produto está na lista / você confirmou · 🟡 regra geral, conferir no carrinho |
| `source` | `MANUAL` · `KABUM` · `CUPONOMIA` · `PROMOBIT` · `OTHER` | de onde veio |

Quando um cupom vale para um produto:
- `LISTED`: o código do produto (KaBuM `779095`) está na lista da seleção → `CONFIRMED` (vale mesmo `PENDING`).
- `SITEWIDE` / `CATEGORY` com `status=ACTIVE`: `CONFIRMED` se você cadastrou, `PROBABLE` se foi descoberto.
- `UNKNOWN`: só depois que você ativa (`status=ACTIVE`) → `CONFIRMED`.
- Nunca: outra loja, vencido, `IGNORED`, abaixo da compra mínima, ou com palavra de `excludes` no título/categoria.

## Seção "Com cupom ativo"

### `GET /coupons/active-products`
Produtos monitorados com cupom aplicável **agora**, ordenados pelo maior desconto.

```json
[
  {
    "watchId": 5,
    "name": "RX 9060 XT 16GB - ASRock Challenger (KaBuM)",
    "category": "GPU",
    "title": "Placa de Vídeo ASRock RX 9060 XT CL 16GO AMD Radeon, 16GB...",
    "url": "https://www.kabum.com.br/produto/779095/...",
    "store": "kabum",
    "imageUrl": "https://images.kabum.com.br/...jpg",
    "price": 4649.99,
    "discount": 300,
    "finalPrice": 4349.99,
    "targetPrice": 3300,
    "belowTarget": false,
    "confidence": "CONFIRMED",
    "coupon": {
      "id": 1,
      "code": "KABUM10",
      "title": "10% até R$ 300...",
      "rule": "10% até R$ 300,00, mín. R$ 3.000,00, só GPU",
      "validUntil": "2027-01-01T02:59:59.000Z",
      "state": "ACTIVE",
      "appliesOnPix": true,
      "sourceUrl": null
    },
    "collectedAt": "2026-12-10T13:20:02.000Z"
  }
]
```
`coupon.code` pode ser `null` (desconto pelo link) → mostrar "via link" e usar `sourceUrl`.
`imageUrl` pode ser `null` até a próxima coleta do produto.

## Painel principal

### `GET /watches/summary`
Todos os itens com último preço, melhor cupom e distância do alvo.
```json
[
  {
    "id": 5, "name": "...", "category": "GPU", "type": "PRODUCT_URL", "url": "...",
    "targetPrice": 3300, "dropPercent": 8, "active": true,
    "lastCheckedAt": "...", "lastError": null,
    "last": { "title": "...", "url": "...", "store": "kabum", "imageUrl": "...", "inStock": true, "price": 4649.99, "collectedAt": "..." },
    "finalPrice": 4349.99,
    "coupon": { "id": 1, "code": "KABUM10", "rule": "...", "discount": 300, "confidence": "CONFIRMED", "validUntil": "...", "state": "ACTIVE" },
    "gapToTarget": 1049.99,
    "belowTarget": false
  }
]
```
`last` é `null` se o item nunca foi coletado; `coupon` é `null` se nenhum cupom vale.
`gapToTarget` > 0 = quanto falta cair; ≤ 0 = já está no alvo.

### `GET /watches/:id/history?days=30`
Agora cada ponto traz o cupom usado (para marcar no gráfico):
```json
[{ "price": 4649.99, "finalPrice": 4349.99, "couponConfidence": "CONFIRMED", "coupon": { "id": 1, "code": "KABUM10" },
   "title": "...", "store": "kabum", "url": "...", "inStock": true, "imageUrl": "...", "collectedAt": "..." }]
```
`finalPrice`/`coupon` são `null` nos pontos sem cupom.

## Tela de cupons

### `GET /coupons?status=ACTIVE,PENDING`
(sem `status` = todos). Cada item:
```json
{
  "id": 1, "code": "KABUM10", "store": "kabum", "title": "...",
  "discountType": "PERCENT", "value": 10, "minPurchase": 3000, "maxDiscount": 300,
  "scope": "CATEGORY", "categories": ["GPU"], "excludes": [], "selectionUrl": null, "productCount": 0,
  "appliesOnPix": true, "validUntil": "...", "status": "ACTIVE", "source": "MANUAL", "sourceUrl": null,
  "rawText": "...", "rule": "10% até R$ 300,00, mín. R$ 3.000,00, só GPU", "state": "ACTIVE",
  "lastSeenAt": "...", "createdAt": "...", "updatedAt": "..."
}
```

### `POST /coupons` — cadastrar
Mínimo: `store` + (`rule` **ou** `discountType` + `value`). Cupom manual já nasce `ACTIVE` e dispara rechecagem da loja.
```json
{ "code": "KABUM10", "store": "kabum", "rule": "10% até R$ 300, mín. R$ 3.000, em placas de vídeo", "validUntil": "2026-12-31" }
```
Campos aceitos: `code`, `store`, `title`, `rule`, `discountType` (`PERCENT`|`FIXED`), `value`, `minPurchase`, `maxDiscount`,
`scope`, `categories` (`GPU`|`SSD`|`CPU`|`OTHER`), `excludes` (string[]), `selectionUrl`, `productIds`, `appliesOnPix`,
`validUntil` (`YYYY-MM-DD` = até 23:59 de Brasília), `status`.
Campos explícitos têm prioridade sobre o que for lido de `rule`. Com `selectionUrl`, o escopo vira `LISTED` e a lista é lida na hora.
Erros: `400` com `message` (validação ou cupom duplicado).

### `PATCH /coupons/:id`
Mesmos campos, todos opcionais. Botões do front:
- "Vale" → `{ "status": "ACTIVE" }` (dispara rechecagem da loja)
- "Ignorar" → `{ "status": "IGNORED" }`

### `DELETE /coupons/:id` → `204`

### `GET /coupons/:id/affected`
Para o card de cupom descoberto ("se valer pra placa..."):
```json
{
  "affected": [ /* mesmo formato de active-products: onde o cupom vale hoje */ ],
  "hypothetical": [ { "watchId": 5, "name": "...", "price": 4649.99, "finalPrice": 4184.99, "discount": 465 } ]
}
```

### `POST /coupons/:id/resolve-selection`
Relê a página da seleção. Retorna o cupom com `productCount` atualizado e `pages`.

### `POST /coupons/discover?dryRun=true[&source=kabum]`
Roda a descoberta. `dryRun=true` não grava (mostra `candidates`). Retorno por fonte:
```json
[{ "source": "kabum", "url": "...", "status": "ok", "found": 3, "created": 1, "error": null }]
```

### `GET /coupons/sources`
Fontes configuradas (`name`, `source`, `store`, `storeDomain`, `url`).
