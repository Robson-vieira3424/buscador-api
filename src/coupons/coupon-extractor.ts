import * as cheerio from 'cheerio';
import type { AnyNode, Element } from 'domhandler';

export interface CouponCandidate {
  text: string;
  code?: string;
  /** link para a lista de produtos participantes, se o bloco tiver um */
  selectionUrl?: string;
  /** link do próprio cupom na fonte (para você abrir e ver o código) */
  link?: string;
}

const DISCOUNT = /\d{1,2}(?:[.,]\d{1,2})?\s*%|r\$\s*\d[\d.,]*\s*(?:mil\s*)?(?:off|de\s+desconto|de\s+volta|em\s+desconto)/gi;
const COUPON_WORDS = /\b(off|desconto|cupom|c[óo]digo)\b/i;
const CODE_ATTR = /code|cupom|coupon|voucher|promo/i;
const CODE_VALUE = /^[A-Z0-9][A-Z0-9_-]{3,19}$/;
const LISTING_PATH = /\/(hotsite|promocao|promocoes|ofertas?|busca|lista|selecao|campanha|landing|cupom)/i;

function clean(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/** Texto do elemento com espaço entre os filhos ("5% OFF" + "Cupom" → "5% OFF Cupom"). */
function textOf($: cheerio.CheerioAPI, el: Element): string {
  return $(el)
    .find('*')
    .addBack()
    .contents()
    .filter((_, n) => n.type === 'text')
    .map((_, n) => $(n).text())
    .get()
    .join(' ');
}

// cashback não é cupom: "+ até 12% de cashback", "1,1% de volta em cashback"
const CASHBACK = /\+?\s*(?:at[ée]\s+)?\d{1,2}(?:[.,]\d{1,2})?\s*%\s*(?:de\s+)?(?:volta\s+(?:em\s+)?)?cashback/gi;
const SHOWCASE = /a\s+partir\s+de\s+r\$|\bat[ée]\s+\d{1,2}\s*%|lista\s+exclusiva/i;
const APPLY_CODE = /cupom\s*:|c[óo]digo|aplicando\s+(?:o\s+)?cupom|usando\s+(?:o\s+)?cupom|use\s+o\s+cupom/i;
// banners e textos institucionais da página
const NOISE = /extens[ãa]o|links?\s+de\s+afiliados|termos\s+de\s+uso|baixe\s+o\s+app|adicionar\s+ao/i;

/**
 * Encontra blocos de cupom em uma página qualquer (página de cupons da loja, Cuponomia, Promobit...).
 *
 * Heurística: um bloco é candidato se tem entre 15 e 600 caracteres, fala em OFF/desconto/cupom
 * e contém EXATAMENTE um valor de desconto distinto (para não juntar dois cupons num bloco só).
 * Dos candidatos aninhados, fica o maior (ex.: o card inteiro, não só o selo "10% OFF").
 */
export function extractCoupons(html: string, pageUrl: string, storeDomain: string): CouponCandidate[] {
  const $ = cheerio.load(html);
  $('script, style, noscript, svg, header, footer, nav').remove();

  const qualifies = new Map<Element, string>();
  $('body *').each((_, el) => {
    const text = clean(textOf($, el as Element)).replace(CASHBACK, '').trim();
    if (text.length < 15 || text.length > 600) return;
    if (NOISE.test(text)) return;
    // vários "Cupom: XXX" no mesmo bloco = lista de cupons, não um cupom (usa os filhos)
    if ((text.match(/cupom\s*:/gi) ?? []).length > 1) return;
    // vitrine de ofertas, não cupom: "até 80% OFF", "a partir de R$ 449", sem código para aplicar
    if (SHOWCASE.test(text) && !APPLY_CODE.test(text)) return;
    if (!COUPON_WORDS.test(text)) return;
    // descontos distintos ("10% OFF" repetido no selo e no texto conta uma vez só)
    const hits = new Set((text.match(DISCOUNT) ?? []).map((h) => h.toLowerCase().replace(/[^\d,.%r$]/g, '')));
    if (hits.size !== 1) return;
    qualifies.set(el as Element, text);
  });

  const out: CouponCandidate[] = [];
  const seen = new Set<string>();
  for (const [el, text] of qualifies) {
    // pula se algum ancestral também é candidato (vamos usar o ancestral)
    let parent: AnyNode | null = el.parent;
    let nested = false;
    while (parent) {
      if (qualifies.has(parent as Element)) {
        nested = true;
        break;
      }
      parent = parent.parent;
    }
    if (nested || seen.has(text)) continue;
    seen.add(text);

    const $el = $(el);
    const candidate: CouponCandidate = { text };

    // código em atributos (data-code="ABC10", data-cupom...) ou em elementos de código
    $el.find('*').addBack().each((_, node) => {
      if (candidate.code) return;
      const attribs = (node as Element).attribs ?? {};
      for (const [k, v] of Object.entries(attribs)) {
        if (CODE_ATTR.test(k) && CODE_VALUE.test(v.trim())) {
          candidate.code = v.trim();
          return;
        }
      }
    });
    if (!candidate.code) {
      const codeText = clean($el.find('code, [class*="code"], [class*="cupom"], [class*="coupon"]').first().text());
      if (CODE_VALUE.test(codeText)) candidate.code = codeText;
    }

    // links: o que aponta para listagem da loja vira selectionUrl; o primeiro link vira "link"
    $el.find('a[href]').addBack('a[href]').each((_, a) => {
      const href = $(a).attr('href');
      if (!href) return;
      let abs: string;
      try {
        abs = new URL(href, pageUrl).toString();
      } catch {
        return;
      }
      if (!candidate.link) candidate.link = abs;
      if (!candidate.selectionUrl && abs.includes(storeDomain) && LISTING_PATH.test(new URL(abs).pathname)) {
        candidate.selectionUrl = abs;
      }
    });

    if (!candidate.link) {
      $el.find('[data-href], [data-url], [data-link], [data-redirect], [data-out]').addBack('[data-href], [data-url], [data-link], [data-redirect], [data-out]').each((_, node) => {
        if (candidate.link) return;
        const a = (node as Element).attribs ?? {};
        const raw = a['data-href'] ?? a['data-url'] ?? a['data-link'] ?? a['data-redirect'] ?? a['data-out'];
        try {
          if (raw) candidate.link = new URL(raw, pageUrl).toString();
        } catch {
          /* ignora */
        }
      });
    }

    out.push(candidate);
  }
  return out;
}
