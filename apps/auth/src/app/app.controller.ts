import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
} from "@nestjs/common";
import {
  ApiBadRequestResponse,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
} from "@nestjs/swagger";
import {
  AuthRequestCodeDto,
  AuthResponseDto,
  AuthVerifyDto,
} from "@projectx/models";

import { AppService } from "./app.service";

@ApiTags("Auth")
@Controller()
export class AppController {
  constructor(@Inject(AppService) private readonly appService: AppService) {}

  /**
   * Endpoint to initiate the login process by sending a verification email.
   * @param body AuthRequestCodeDto containing the user's email.
   * @returns A message indicating the email was sent.
   */
  @ApiOperation({
    summary: "Login with email",
    description: "Request a login code or replace a previously sent code",
  })
  @ApiCreatedResponse({
    description:
      "The provider accepted the email or a code is already available",
  })
  @ApiBadRequestResponse({
    description: "Invalid email or resend option",
  })
  @ApiTooManyRequestsResponse({
    description: "Wait before requesting a new code",
  })
  @ApiServiceUnavailableResponse({ description: "Could not send a login code" })
  @Post("login")
  @HttpCode(HttpStatus.CREATED)
  login(@Body() body: AuthRequestCodeDto) {
    return this.appService.login(body);
  }

  /**
   * Endpoint to verify the login code and authenticate the user.
   * @param body AuthVerifyDto containing the user's email and verification code.
   * @returns AuthResponseDto containing the access token and user information.
   */
  @ApiOperation({
    summary: "Verify login code",
    description: "This endpoint allow a user to verify the login code",
  })
  @ApiOkResponse({
    description: "The user was verified successfully",
    type: AuthResponseDto,
  })
  @ApiBadRequestResponse({
    description: "There was an error verifying the user",
  })
  @Post("verify-code")
  @HttpCode(HttpStatus.OK)
  verify(@Body() body: AuthVerifyDto) {
    return this.appService.verifyLoginCode(body);
  }
}
