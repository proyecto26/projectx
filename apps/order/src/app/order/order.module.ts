import { Module } from "@nestjs/common";
import {
  OrderSchemaModule,
  PaymentSchemaModule,
  PrismaModule,
} from "@projectx/db";
import { PaymentModule } from "@projectx/payment";
import { OrderService } from "./order.service";
import { RefundService } from "./refund.service";

@Module({
  imports: [
    PaymentModule,
    OrderSchemaModule,
    PaymentSchemaModule,
    PrismaModule,
  ],
  providers: [OrderService, RefundService],
  exports: [OrderService, RefundService],
})
export class OrderModule {}
