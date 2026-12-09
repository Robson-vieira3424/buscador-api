import { Category, WatchType } from '@prisma/client';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUrl,
  Max,
  Min,
  ValidateIf,
} from 'class-validator';
import { PartialType } from '@nestjs/mapped-types';

export class CreateWatchDto {
  @IsString()
  name!: string;

  @IsEnum(Category)
  @IsOptional()
  category?: Category;

  @IsEnum(WatchType)
  type!: WatchType;

  @ValidateIf((o) => o.type === 'PRODUCT_URL')
  @IsUrl()
  url?: string;

  @ValidateIf((o) => o.type === 'SEARCH')
  @IsString()
  query?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  mustInclude?: string[];

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  mustExclude?: string[];

  @IsNumber()
  @IsPositive()
  @IsOptional()
  targetPrice?: number;

  @IsInt()
  @Min(1)
  @Max(90)
  @IsOptional()
  dropPercent?: number;

  @IsBoolean()
  @IsOptional()
  active?: boolean;
}

export class UpdateWatchDto extends PartialType(CreateWatchDto) {}
