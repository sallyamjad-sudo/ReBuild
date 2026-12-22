
import {
  IsDateString,
  IsInt,
  IsString,
  IsUUID,
  Matches,
  Max,
  Min,
} from 'class-validator';

export class CreateAssessmentDto {
  @IsUUID()
  materialId!: string;

  @IsString()
  @Matches(/^\d+(\.\d{1,3})?$/, {
    message: 'safetyStock must be a non-negative decimal with up to 3 decimal places',
  })
  safetyStock!: string;

  @IsInt()
  @Min(0)
  @Max(365)
  planningHorizonDays!: number;

  @IsDateString()
  assessmentDate!: string;
}
