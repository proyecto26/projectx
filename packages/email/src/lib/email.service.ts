import {
  Inject,
  Injectable,
  InternalServerErrorException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Resend } from "resend";
import type { LoginEmailData } from "./auth/login";
import { PROJECT_NAME } from "./common";
import { EmailTemplates, getEmailTemplate } from "./template";

export class EmailAuthorizationError extends Error {
  constructor() {
    super("Email delivery is not authorized");
    this.name = "EmailAuthorizationError";
  }
}

export class EmailValidationError extends Error {
  readonly statusCode = 422;
  constructor(providerName: unknown) {
    super("Email provider rejected the request");
    this.name =
      providerName === "validation_error"
        ? providerName
        : "EmailValidationError";
  }
}

type EmailMessage = { to: string | string[]; subject: string; html: string };

@Injectable()
export class EmailService {
  private readonly client: Resend;
  readonly fromEmail: string;
  readonly fromName: string;

  constructor(@Inject(ConfigService) config: ConfigService) {
    const apiKey = config.get<string>("email.apiKey");
    const fromEmail = config.get<string>("email.fromEmail");
    const fromName = config.get<string>("email.fromName");
    if (!apiKey || !fromEmail || !fromName)
      throw new InternalServerErrorException("Email configuration is missing");
    if (!fromName.trim() || /[,<>";:\\\r\n]/.test(fromName))
      throw new InternalServerErrorException("Invalid email sender name");
    this.fromEmail = fromEmail;
    this.fromName = fromName;
    this.client = new Resend(apiKey);
  }

  async sendEmail(
    mail: EmailMessage,
    template: EmailTemplates,
    idempotencyKey?: string,
  ): Promise<{ id: string }> {
    try {
      const { data, error } = await this.client.emails.send(
        { ...mail, from: `${this.fromName} <${this.fromEmail}>` },
        { idempotencyKey },
      );
      if (error) throw error;
      if (data?.id) return { id: data.id };
    } catch (error) {
      // Do not propagate provider payloads or recipient details into history.
      if (typeof error === "object" && error && "statusCode" in error) {
        if (error.statusCode === 401 || error.statusCode === 403)
          throw new EmailAuthorizationError();
        if (error.statusCode === 422)
          throw new EmailValidationError(
            "name" in error ? error.name : undefined,
          );
      }
    }
    throw new Error(`Email delivery failed for ${template}`);
  }

  async sendLoginEmail(
    data: LoginEmailData,
    email: string,
    idempotencyKey?: string,
  ) {
    const html = getEmailTemplate(EmailTemplates.AuthLogin, data);
    if (!html)
      throw new InternalServerErrorException("Email template not found");
    return this.sendEmail(
      { to: email, subject: `${PROJECT_NAME} - Let's sign you up!`, html },
      EmailTemplates.AuthLogin,
      idempotencyKey,
    );
  }
}
