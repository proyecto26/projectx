import { Module } from "@nestjs/common";
import { SearchSchemaModule } from "@projectx/db";
import { ActivitiesService } from "./activities.service";

@Module({
  imports: [SearchSchemaModule],
  providers: [ActivitiesService],
  exports: [ActivitiesService],
})
export class ActivitiesModule {}
