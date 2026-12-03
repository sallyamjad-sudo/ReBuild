import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsObject,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const present = (_object: object, value: unknown) => value !== undefined;
const quantity = /^\d{1,12}(?:\.\d{1,3})?$/;
const money = /^\d{1,10}(?:\.\d{1,4})?$/;
const deadline = /^\d{4}-\d{2}-\d{2}(?:T.+(?:Z|[+-]\d{2}:\d{2}))?$/;
const timestamp = /^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/;

export class WhatIfSourceDto {
  @IsUUID()
  sourceId!: string;

  @ValidateIf(present)
  @IsBoolean()
  exclude?: boolean;

  @ValidateIf(present)
  @Matches(quantity)
  maxQuantity?: string;

  @ValidateIf(present)
  @Matches(money)
  unitPrice?: string;

  @ValidateIf(present)
  @Matches(money)
  fixedChargePerTrip?: string;

  @ValidateIf(present)
  @Matches(money)
  chargePerKilometer?: string;

  @ValidateIf(present)
  @IsDateString({ strict: true })
  @Matches(timestamp)
  @MaxLength(40)
  readyAt?: string;
}

export class WhatIfOverridesDto {
  @ValidateIf(present)
  @Matches(quantity)
  requiredQuantity?: string;

  @ValidateIf(present)
  @IsDateString({ strict: true })
  @Matches(deadline)
  @MaxLength(40)
  deadline?: string;

  @ValidateIf(present)
  @IsArray()
  @ArrayMaxSize(50)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => WhatIfSourceDto)
  sources?: WhatIfSourceDto[];
}

export class WhatIfScenarioDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(100)
  name!: string;

  @IsObject()
  @ValidateNested()
  @Type(() => WhatIfOverridesDto)
  overrides!: WhatIfOverridesDto;
}

export class CreateWhatIfSimulationDto {
  @Matches(/^[A-Z]{3}$/)
  currencyCode!: string;

  @ValidateIf(present)
  @IsDateString({ strict: true })
  @Matches(deadline)
  @MaxLength(40)
  deadline?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(8)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => WhatIfScenarioDto)
  scenarios!: WhatIfScenarioDto[];
}
