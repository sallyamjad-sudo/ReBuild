import { IsISO8601, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

const coordinate = /^-?(?:0|[1-9]\d{0,2})(?:\.\d{1,6})?$/;
const money = /^(?:0|[1-9]\d{0,14})(?:\.\d{1,2})?$/;

export class VerifyFulfillmentLocationDto {
  @IsOptional() @IsUUID() siteId?: string;
  @IsOptional() @IsUUID() warehouseId?: string;
  @Matches(coordinate) latitude!: string;
  @Matches(coordinate) longitude!: string;
  @IsOptional() @IsString() @MaxLength(80) timeZone?: string;
}

export class CreateFulfillmentRateDto {
  @IsUUID() materialId!: string;
  @IsUUID() originId!: string;
  @IsUUID() destinationId!: string;
  @IsString() @Matches(/^[A-Za-z0-9._-]{1,80}$/) vehicleProfile!: string;
  @Matches(/^[A-Z]{3}$/) currencyCode!: string;
  @Matches(/^(?!0(?:\.0{1,3})?$)(?:0|[1-9]\d{0,14})(?:\.\d{1,3})?$/) capacityQuantity!: string;
  @IsOptional() @Matches(money) fixedChargePerTrip?: string;
  @IsOptional() @Matches(/^(?:0|[1-9]\d{0,14})(?:\.\d{1,4})?$/) chargePerKilometer?: string;
  @IsOptional() @Matches(/^(?:0|[1-9]\d{0,14})(?:\.\d{1,4})?$/) handlingPerUnit?: string;
  @IsOptional() @Matches(money) deliveryChargePerTrip?: string;
  @IsInt() @Min(0) @Max(86400) handlingSeconds!: number;
  @IsISO8601({ strict: true }) effectiveFrom!: string;
  @IsOptional() @IsISO8601({ strict: true }) effectiveUntil?: string;
}

export class ApproveFulfillmentRateDto {
  @IsString() @Matches(/\S/) @MaxLength(1000) reason!: string;
}
