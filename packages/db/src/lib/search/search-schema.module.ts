import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma.module";
import { SearchRepositoryService } from "./search-repository.service";
import { ThumbnailReconciliationService } from "./thumbnail-reconciliation.service";

@Module({
  imports: [PrismaModule],
  exports: [SearchRepositoryService, ThumbnailReconciliationService],
  providers: [SearchRepositoryService, ThumbnailReconciliationService],
})
export class SearchSchemaModule {}
