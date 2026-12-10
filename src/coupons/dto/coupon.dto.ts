import { Category, CouponScope, CouponStatus, DiscountType } from '@prisma/client';
import { PartialType } from '@nestjs/mapped-types';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUrl,
  MaxLength,
} from 'class-validator';

export class CreateCouponDto {
  /** Código do cupom (vazio se o desconto vem pelo link). */
  @IsString()
  @IsOptional()
  @MaxLength(40)
  code?: string;

  /** kabum, pichau, terabyteshop, mercadolivre... (mesmo nome que aparece em "store" nas ofertas) */
  @IsString()
  store!: string;

  @IsString()
  @IsOptional()
  title?: string;

  /**
   * Atalho: regra em texto livre, como no campo "Regra" do front.
   * Ex.: "10% até R$ 300, mín. R$ 3.000, só placas de vídeo, até 31/12"
   * Os campos explícitos abaixo têm prioridade sobre o que for lido daqui.
   */
  @IsString()
  @IsOptional()
  rule?: string;

  @IsEnum(DiscountType)
  @IsOptional()
  discountType?: DiscountType;

  @IsNumber()
  @IsPositive()
  @IsOptional()
  value?: number;

  @IsNumber()
  @IsPositive()
  @IsOptional()
  minPurchase?: number;

  @IsNumber()
  @IsPositive()
  @IsOptional()
  maxDiscount?: number;

  @IsEnum(CouponScope)
  @IsOptional()
  scope?: CouponScope;

  @IsArray()
  @IsEnum(Category, { each: true })
  @IsOptional()
  categories?: Category[];

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  excludes?: string[];

  /** Link da página com os produtos participantes. Se vier, o escopo vira LISTED e a lista é lida na hora. */
  @IsUrl()
  @IsOptional()
  selectionUrl?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  productIds?: string[];

  @IsBoolean()
  @IsOptional()
  appliesOnPix?: boolean;

  /** ISO (2026-12-31 ou 2026-12-31T23:59:59-03:00). Só a data = vale até o fim do dia. */
  @IsDateString()
  @IsOptional()
  validUntil?: string;

  @IsEnum(CouponStatus)
  @IsOptional()
  status?: CouponStatus;
}

export class UpdateCouponDto extends PartialType(CreateCouponDto) {}
