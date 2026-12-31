import { IsIn, IsOptional, Matches } from 'class-validator';

import { OVERVIEW_PERIODS } from './overview-rules.js';
import type { OverviewPeriod } from './overview-rules.js';

/** `GET /overview?period=day|week|month&date=YYYY-MM-DD` (date: the day it ends on or falls in). */
export class OverviewQueryDto {
  @IsOptional()
  @IsIn(OVERVIEW_PERIODS)
  period?: OverviewPeriod;

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string;
}
