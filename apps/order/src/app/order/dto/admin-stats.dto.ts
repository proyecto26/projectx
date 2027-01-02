import { ApiProperty } from "@nestjs/swagger";
import { IsNumber, IsOptional } from "class-validator";

class DailySalesDto {
  @ApiProperty({ description: "UTC order creation date (YYYY-MM-DD)" })
  day!: string;
  @ApiProperty()
  revenue!: number;
  @ApiProperty()
  paidOrders!: number;
}

export class AdminStatsDto {
  @ApiProperty({
    type: [DailySalesDto],
    description: "Last 30 UTC days, including today",
  })
  dailySales!: DailySalesDto[];
  @ApiProperty({ type: "object", additionalProperties: { type: "integer" } })
  orderCounts!: Record<
    "Pending" | "Confirmed" | "Shipped" | "Delivered" | "Cancelled" | "Failed",
    number
  >;

  @ApiProperty({
    description: "Value of paid orders excluding successful refunds",
  })
  @IsNumber()
  totalRevenue!: number;

  @ApiProperty({
    description: "Average paid order value excluding successful refunds",
  })
  @IsNumber()
  averageOrderValue!: number;

  @ApiProperty({ description: "Number of pending orders" })
  @IsNumber()
  pendingOrders!: number;

  @ApiProperty({ description: "Percentage of pending orders" })
  @IsNumber()
  pendingPercentage!: number;

  @ApiProperty({ description: "Number of completed orders" })
  @IsNumber()
  completedOrders!: number;

  @ApiProperty({ description: "Total number of unique customers" })
  @IsNumber()
  totalCustomers!: number;

  @ApiProperty({
    description: "Conversion rate (completed orders / total orders)",
  })
  @IsNumber()
  conversionRate!: number;

  @ApiProperty({
    description: "Average delivery time in hours",
    required: false,
  })
  @IsNumber()
  @IsOptional()
  avgDeliveryTime?: number;
}
