import { Category, CouponScope, DiscountType } from '@prisma/client';

/** Regras extraídas do texto livre de um cupom. */
export interface ParsedRules {
  code?: string;
  discountType?: DiscountType;
  value?: number;
  minPurchase?: number;
  maxDiscount?: number;
  scope: CouponScope;
  categories: Category[];
  excludes: string[];
  validUntil?: Date;
  firstPurchaseOnly: boolean;
}

const NUM = String.raw`(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)`;

/** "3.000" → 3000, "3 mil" → 3000, "299,90" → 299.9 */
function toNumber(raw: string, mil?: string): number | undefined {
  let s = raw.trim();
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  let n = Number(s);
  if (!Number.isFinite(n)) return undefined;
  if (mil) n *= 1000;
  return n;
}

const CATEGORY_WORDS: Array<[RegExp, Category[]]> = [
  [/placas?\s+de\s+v[ií]deo|\bgpus?\b|\brtx\b|\bradeon\b|\bgeforce\b/, ['GPU']],
  [/\bssds?\b|armazenamento|\bnvme\b/, ['SSD']],
  [/processador(es)?|\bcpus?\b|\bryzen\b|\bintel core\b/, ['CPU']],
  [/\bhardware\b|componentes|pe[çc]as\s+(de\s+)?pc/, ['GPU', 'SSD', 'CPU']],
];

// stopwords que parecem código mas não são
const NOT_CODES = new Set(['OFF', 'PIX', 'CUPOM', 'KABUM', 'FRETE', 'GRATIS', 'GRÁTIS', 'BLACK', 'FRIDAY', 'APP', 'SITE', 'HOJE']);

/**
 * Lê regras de um texto como:
 *   "10% OFF até R$ 300 em hardware acima de R$ 3 mil, exceto Apple. Cupom: HARD10. Válido até 31/12"
 *   "R$ 200 OFF em placas de vídeo selecionadas"
 *   "10% até R$ 300, mín. R$ 3.000"   (formato do campo "Regra" do front)
 */
export function parseCouponText(text: string, now = new Date()): ParsedRules {
  const t = text.replace(/\s+/g, ' ').trim();
  const lower = t.toLowerCase();
  const out: ParsedRules = { scope: 'UNKNOWN', categories: [], excludes: [], firstPurchaseOnly: false };

  // código: "cupom: ABC10", "código ABC10", "use ABC10"
  const code =
    // "Cupom: SSDPROMO" tem prioridade; a palavra-chave não diferencia maiúsculas, o código sim
    t.match(/[Cc]upom\s*:\s*"?([A-Z0-9][A-Z0-9_-]{3,19})\b/)?.[1] ??
    t.match(/(?:[Cc]upom|[Cc][óo]digo|[Cc]ode|[Uu]se|[Uu]tilize)\s*[:\-"“]?\s*"?([A-Z0-9][A-Z0-9_-]{3,19})\b/)?.[1] ??
    t.match(/\b([A-Z]{2,}[A-Z0-9]*\d+[A-Z0-9]*)\b/)?.[1];
  if (code && !NOT_CODES.has(code.toUpperCase())) out.code = code.toUpperCase();

  // desconto percentual
  const pct = lower.match(/(\d{1,2}(?:[.,]\d{1,2})?)\s*%/);
  // desconto fixo: "R$ 200 OFF", "R$200 de desconto"
  const fixed = lower.match(new RegExp(String.raw`r\$\s*${NUM}\s*(mil)?\s*(?:off|de\s+desconto|de\s+volta|em\s+desconto)`));
  if (pct) {
    out.discountType = 'PERCENT';
    out.value = toNumber(pct[1]);
  } else if (fixed) {
    out.discountType = 'FIXED';
    out.value = toNumber(fixed[1], fixed[2]);
  }

  // compra mínima: "acima de R$ 3 mil", "mín. R$ 3.000", "compras a partir de R$ 500"
  const min = lower.match(
    new RegExp(String.raw`(?:acima\s+de|a\s+partir\s+de|m[íi]n(?:imo|\.)?(?:\s+de)?|pedido\s+m[íi]nimo(?:\s+de)?|compras?\s+(?:de|acima\s+de))\s*r\$\s*${NUM}\s*(mil)?`),
  );
  if (min) out.minPurchase = toNumber(min[1], min[2]);

  // teto: "até R$ 300", "limite de R$ 300", "máximo de R$ 300" (só faz sentido em percentual)
  if (out.discountType === 'PERCENT') {
    const max = lower.match(new RegExp(String.raw`(?:at[ée]|limite(?:\s+de)?|m[áa]x(?:imo|\.)?(?:\s+de)?|teto(?:\s+de)?)\s*r\$\s*${NUM}\s*(mil)?`));
    if (max && (!min || max.index !== min.index)) out.maxDiscount = toNumber(max[1], max[2]);
  }

  // validade: "até 31/12", "válido até 31/12/2026", "expira: 06/09/2026"
  const date = lower.match(/(?:v[áa]lid[oa]\s+at[ée]|expira(?:\s+em)?:?|at[ée]\s+(?:o\s+dia\s+)?)\s*(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?/);
  if (date) {
    const d = Number(date[1]);
    const m = Number(date[2]) - 1;
    let y = date[3] ? Number(date[3]) : now.getFullYear();
    if (y < 100) y += 2000;
    // 23:59:59 no horário de Brasília (UTC-3), independente do fuso do servidor
    const endOfDayBrt = (year: number) => new Date(Date.UTC(year, m, d, 23 + 3, 59, 59));
    let when = endOfDayBrt(y);
    if (!date[3] && when.getTime() < now.getTime() - 86_400_000) when = endOfDayBrt(y + 1);
    if (!Number.isNaN(when.getTime())) out.validUntil = when;
  }

  // exclusões: "exceto Apple e placas de vídeo"
  const exc = lower.match(/(?:exceto|exclui|n[ãa]o\s+v[áa]lido\s+para|n[ãa]o\s+vale\s+para)\s+([^.;()]+)/);
  if (exc) {
    out.excludes = exc[1]
      .split(/,|\se\s|\sou\s/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 3 && s.length <= 40);
  }

  // escopo
  const textWithoutExcludes = exc ? lower.replace(exc[0], '') : lower;
  if (/todo\s+o\s+site|site\s+todo|qualquer\s+produto|em\s+tudo|todos\s+os\s+produtos/.test(textWithoutExcludes)) {
    out.scope = 'SITEWIDE';
  } else {
    const cats = new Set<Category>();
    for (const [re, list] of CATEGORY_WORDS) if (re.test(textWithoutExcludes)) list.forEach((c) => cats.add(c));
    if (cats.size) {
      out.scope = 'CATEGORY';
      out.categories = [...cats];
    }
  }

  out.firstPurchaseOnly = /primeira\s+compra|novos\s+clientes|1[ªa]\s+compra/.test(lower);
  return out;
}
