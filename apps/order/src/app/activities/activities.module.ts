import { HttpModule } from "@nestjs/axios";
import { Module } from "@nestjs/common";
import { PrismaModule } from "@projectx/db";
import { EmailModule } from "@projectx/email";
import { OrderModule } from "../order/order.module";
import { ActivitiesService } from "./activities.service";
import { OrderEmailService } from "./order-email.service";

@Module({
  imports: [HttpModule, OrderModule, PrismaModule, EmailModule],
  providers: [ActivitiesService, OrderEmailService],
  exports: [ActivitiesService],
})
export class ActivitiesModule {}
