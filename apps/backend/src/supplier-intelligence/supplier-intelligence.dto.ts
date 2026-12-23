import { IsBoolean, IsISO8601, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';

export class CompareSuppliersDto {
  @IsUUID()
  materialId!: string;

  @Matches(/^(?!0(?:\.0+)?$)(?:0|[1-9]\d{0,14})(?:\.\d{1,3})?$/)
  requiredQuantity!: string;

  @Matches(/^[A-Z]{3}$/)
  currencyCode!: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/)
  deadline?: string;
}

const nonNegativeMoney = /^(?:0|[1-9]\d{0,14})(?:\.\d{1,4})?$/;
const nonNegativeQuantity = /^(?:0|[1-9]\d{0,14})(?:\.\d{1,3})?$/;

export class CreateSupplierQuotationDto {
  @IsUUID() offerId!: string;
  @IsUUID() dispatchLocationId!: string;
  @Matches(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/) reference!: string;
  @Matches(/^[A-Z]{3}$/) currencyCode!: string;
  @IsString() @Matches(/^\S.{0,29}$/) unit!: string;
  @Matches(nonNegativeMoney) unitPrice!: string;
  @Matches(nonNegativeQuantity) minimumQuantity!: string;
  @Matches(nonNegativeMoney) handlingFee!: string;
  @Matches(nonNegativeMoney) deliveryFee!: string;
  @IsBoolean() deliveryIncludesTransport!: boolean;
  @IsISO8601({ strict: true })
  @Matches(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/)
  validFrom!: string;
  @IsISO8601({ strict: true })
  @Matches(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/)
  validUntil!: string;
}

export class ApproveSupplierQuotationDto {
  @IsString() @Matches(/\S/) @MaxLength(1000) reason!: string;
}
