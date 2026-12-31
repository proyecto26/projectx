import { applyDecorators } from "@nestjs/common";
import { ApiProperty, PickType } from "@nestjs/swagger";
import { Expose, Transform, Type } from "class-transformer";
import {
  IsDefined,
  IsObject,
  IsString,
  Matches,
  MaxLength,
  ValidateNested,
} from "class-validator";
import { CreateOrderDto } from "./create-order.dto";

const AddressLine = () =>
  applyDecorators(
    ApiProperty({ maxLength: 120 }),
    Expose(),
    Transform(({ value }) =>
      typeof value === "string" ? value.trim() : value,
    ),
    IsString(),
    MaxLength(120),
    Matches(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u, {
      message: "$property must be a single, non-empty line",
    }),
  );

export class ShippingAddressDto {
  @AddressLine()
  name!: string;

  @AddressLine()
  address!: string;

  @AddressLine()
  city!: string;

  @AddressLine()
  region!: string;

  @AddressLine()
  postalCode!: string;

  @AddressLine()
  country!: string;
}

export class CheckoutOrderDto extends PickType(CreateOrderDto, [
  "referenceId",
  "items",
] as const) {
  @ApiProperty({ type: ShippingAddressDto })
  @Expose()
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Type(() => ShippingAddressDto)
  shippingAddress!: ShippingAddressDto;
}
