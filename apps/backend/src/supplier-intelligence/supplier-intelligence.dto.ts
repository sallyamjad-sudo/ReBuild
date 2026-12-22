import { IsISO8601, IsOptional, IsUUID, Matches } from 'class-validator';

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
