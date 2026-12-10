import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Watch } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { Collector, Offer } from './collector.types';

const API = 'https://api.mercadolibre.com';
const REFRESH_KEY = 'ml_refresh_token';

/**
 * Busca no Mercado Livre pela API oficial.
 *
 * Desde 2025 a busca (/sites/MLB/search) exige access token. O fluxo aqui:
 * 1) você cria um app em developers.mercadolivre.com.br e autoriza UMA vez
 *    (authorization_code) para obter o primeiro refresh_token;
 * 2) coloca ML_CLIENT_ID, ML_CLIENT_SECRET e ML_REFRESH_TOKEN no .env;
 * 3) o serviço renova o access token sozinho e salva o refresh_token novo
 *    no banco (o ML troca o refresh_token a cada renovação).
 */
@Injectable()
export class MercadoLivreCollector implements Collector {
  readonly name = 'mercadolivre';
  private readonly logger = new Logger(MercadoLivreCollector.name);
  private accessToken: string | null = null;
  private tokenExpiresAt = 0;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
  ) {}

  get enabled(): boolean {
    return !!this.config.get('ML_CLIENT_ID') && !!this.config.get('ML_CLIENT_SECRET');
  }

  supports(watch: Watch): boolean {
    return watch.type === 'SEARCH' && !!watch.query && this.enabled;
  }

  async collect(watch: Watch): Promise<Offer[]> {
    const token = await this.getAccessToken();
    const params = new URLSearchParams({
      q: watch.query!,
      sort: 'price_asc',
      condition: 'new',
      limit: '30',
    });
    const res = await fetch(`${API}/sites/MLB/search?${params}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 401) this.accessToken = null; // força renovar na próxima
    if (!res.ok) throw new Error(`Mercado Livre respondeu HTTP ${res.status}: ${await res.text()}`);

    const body: any = await res.json();
    return (body.results ?? []).map(
      (item: any): Offer => ({
        title: item.title,
        price: Number(item.price),
        url: item.permalink,
        store: item.official_store_name ? `ML · ${item.official_store_name}` : 'mercadolivre',
        inStock: (item.available_quantity ?? 1) > 0,
        imageUrl: item.thumbnail?.replace(/^http:/, 'https:'),
      }),
    );
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessToken && Date.now() < this.tokenExpiresAt - 60_000) return this.accessToken;

    const stored = await this.prisma.setting.findUnique({ where: { key: REFRESH_KEY } });
    const refreshToken = stored?.value ?? this.config.get<string>('ML_REFRESH_TOKEN');
    if (!refreshToken) throw new Error('ML_REFRESH_TOKEN não configurado (veja o README)');

    const res = await fetch(`${API}/oauth/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: this.config.get<string>('ML_CLIENT_ID')!,
        client_secret: this.config.get<string>('ML_CLIENT_SECRET')!,
        refresh_token: refreshToken,
      }),
    });
    if (!res.ok) throw new Error(`Falha ao renovar token do ML: HTTP ${res.status} ${await res.text()}`);

    const data: any = await res.json();
    this.accessToken = data.access_token;
    this.tokenExpiresAt = Date.now() + Number(data.expires_in ?? 21600) * 1000;
    if (data.refresh_token) {
      await this.prisma.setting.upsert({
        where: { key: REFRESH_KEY },
        create: { key: REFRESH_KEY, value: data.refresh_token },
        update: { value: data.refresh_token },
      });
    }
    this.logger.log('Access token do Mercado Livre renovado');
    return this.accessToken!;
  }
}
