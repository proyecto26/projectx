import {
  Controller,
  Get,
  Header,
  Param,
  Query,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiTags } from "@nestjs/swagger";
import { AdminGuard, JwtAuthGuard } from "@projectx/core";
import { CustomerAdminService } from "./customer-admin.service";
import {
  CustomerIdDto,
  CustomerListDto,
  CustomerPageDto,
} from "./dto/customer-admin.dto";

@ApiTags("customers/admin")
@Controller("customers/admin")
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, AdminGuard)
export class CustomerAdminController {
  constructor(private readonly customers: CustomerAdminService) {}

  @Get()
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({ summary: "Find customers with orders by name or email" })
  list(@Query() query: CustomerListDto) {
    return this.customers.list(query);
  }

  @Get(":id")
  @Header("Cache-Control", "private, no-store")
  @ApiOperation({ summary: "Read a customer's order history" })
  history(@Param() params: CustomerIdDto, @Query() query: CustomerPageDto) {
    return this.customers.history(params.id, query.page);
  }
}
