import { ProductStatus } from "@projectx/models";
import { Transform, type TransformFnParams, Type } from "class-transformer";
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from "class-validator";

const trim = ({ value }: TransformFnParams) =>
  typeof value === "string" ? value.trim() : value;

export class CatalogQuery {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000000)
  page = 1;

  @ValidateIf((_, v) => v !== undefined)
  @IsString()
  @MaxLength(100)
  @Transform(trim)
  search?: string;

  @ValidateIf((_, v) => v !== undefined)
  @IsEnum(ProductStatus)
  status?: ProductStatus;
}

export class CatalogStatus {
  @IsEnum(ProductStatus)
  status!: ProductStatus;
}

export class CatalogEntry extends CatalogStatus {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @Transform(trim)
  name!: string;

  @IsString()
  @MaxLength(5000)
  @Transform(trim)
  description!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  @Transform(trim)
  category!: string;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0.01)
  @Max(99999999.99)
  estimatedPrice!: number;

  @IsString()
  @MaxLength(2048)
  @Transform(trim)
  imageUrl!: string;
}
