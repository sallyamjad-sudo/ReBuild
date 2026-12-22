import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsDateString,
  IsIn,
  IsObject,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

const present = (_object: object, value: unknown) => value !== undefined;
const quantity = /^(?=.*[1-9])\d{1,15}(?:\.\d{1,3})?$/;
const money = /^\d{1,16}(?:\.\d{1,2})?$/;
const code = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const date = /^\d{4}-\d{2}-\d{2}$/;

export class BoqLineDto {
  @Matches(code)
  itemCode!: string;

  @IsUUID()
  materialId!: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(500)
  description!: string;

  @IsString()
  @Matches(/\S/)
  @MaxLength(30)
  unit!: string;

  @Matches(quantity)
  quantity!: string;

  @ValidateIf(present)
  @Matches(money)
  estimatedUnitCost?: string;
}

export class ReviseBoqDto {
  @IsString()
  @Matches(/\S/)
  @MaxLength(200)
  title!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => BoqLineDto)
  items!: BoqLineDto[];
}

export class CreateBoqDto extends ReviseBoqDto {
  @Matches(code)
  code!: string;
}

export class LinkDemandRequestDto {
  @IsUUID()
  requestItemId!: string;
}

export class CreatePurchaseRequestDto {
  @Matches(code)
  clientReference!: string;

  @IsUUID()
  demandId!: string;

  @Matches(quantity)
  quantity!: string;

  @ValidateIf(present)
  @IsUUID()
  optimizationOptionLineId?: string;

  @ValidateIf(present)
  @IsString()
  @Matches(/\S/)
  @MaxLength(1000)
  justification?: string;
}

export class PurchaseReceiptDto {
  @IsUUID() requestKey!: string;
  @IsUUID() batchId!: string;
  @IsUUID() locationId!: string;
  @Matches(/^\d{1,15}(?:\.\d{1,3})?$/) usable!: string;
  @Matches(/^\d{1,15}(?:\.\d{1,3})?$/) damaged!: string;
  @Matches(/^\d{1,15}(?:\.\d{1,3})?$/) quarantined!: string;
}

export class PurchaseRequestTransitionDto {
  @ValidateIf(present) @IsUUID() stepId?: string;
  @ValidateIf(present) @IsString() @MaxLength(500) reason?: string;
  @IsIn(['PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'CANCELLED'])
  status!: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
}

export class CreatePurchaseOrderDto {
  @IsUUID()
  purchaseRequestItemId!: string;

  @IsUUID()
  supplierCommitmentId!: string;

  @Matches(code)
  orderNumber!: string;

  @Matches(quantity)
  quantity!: string;

  @ValidateIf(present)
  @IsDateString({ strict: true })
  @Matches(date)
  expectedDeliveryDate?: string;
}

export class PurchaseOrderTransitionDto {
  @IsIn(['ISSUED', 'CANCELLED'])
  status!: 'ISSUED' | 'CANCELLED';
}

export const documentTargets = [
  'boqs',
  'purchase-requests',
  'purchase-orders',
  'supplier-quotations',
] as const;
export type DocumentTarget = (typeof documentTargets)[number];

export class UploadDocumentDto {
  @ValidateIf(present)
  @IsUUID()
  previousDocumentId?: string;
  @ValidateIf(present)
  @IsIn(['INVOICE', 'DELIVERY_NOTE', 'CERTIFICATE'])
  kind?: 'INVOICE' | 'DELIVERY_NOTE' | 'CERTIFICATE';
}
