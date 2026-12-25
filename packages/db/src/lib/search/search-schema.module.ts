import { Module } from "@nestjs/common";
import { PrismaModule } from "../prisma.module";
import { SearchRepositoryService } from "./search-repository.service";
import { SearchSessionService } from "./search-session.service";
import { ThumbnailReconciliationService } from "./thumbnail-reconciliation.service";

const providers = [
  SearchRepositoryService,
  SearchSessionService,
  ThumbnailReconciliationService,
];

@Module({
  imports: [PrismaModule],
  exports: providers,
  providers,
})
export class SearchSchemaModule {}
