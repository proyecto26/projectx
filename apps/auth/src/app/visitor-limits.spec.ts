import type { INestApplication } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Test } from "@nestjs/testing";
import { setupAppSecurity } from "@projectx/core";
import request from "supertest";
import appConfig from "../config/app.config";
import { AppController } from "./app.controller";
import { AppService } from "./app.service";

describe("login attempts per visitor", () => {
  let app: INestApplication;
  const login = jest.fn().mockResolvedValue({});
  const verifyLoginCode = jest.fn().mockResolvedValue({ user: { id: 1 } });

  async function start(trustedVisitorProxies: string[]) {
    const config = { ...appConfig(), trustedVisitorProxies };
    const module = await Test.createTestingModule({
      controllers: [AppController],
      providers: [
        { provide: AppService, useValue: { login, verifyLoginCode } },
        {
          provide: ConfigService,
          useValue: new ConfigService({ app: config }),
        },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix(config.apiPrefix);
    setupAppSecurity(app);
    await app.init();
  }

  afterEach(async () => {
    await app.close();
    jest.clearAllMocks();
  });

  const post = (visitor: string, path = "login") =>
    request(app.getHttpServer())
      .post(`/auth/${path}`)
      .set("X-ProjectX-Visitor", visitor)
      .send({ email: "buyer@example.test" });

  it("lets a second visitor request and verify a code when the first is blocked", async () => {
    await start(["localhost"]);
    const a = "192.0.2.1";
    const b = "192.0.2.2";
    for (let n = 0; n < 10; n++) await post(a).expect(201);
    await post(a).expect(429);
    await post(b).expect(201);
    expect(login).toHaveBeenCalledTimes(11);

    for (let n = 0; n < 10; n++) await post(a, "verify-code").expect(200);
    await post(a, "verify-code").expect(429);
    await post(b, "verify-code").expect(200, { user: { id: 1 } });
    expect(verifyLoginCode).toHaveBeenCalledTimes(11);
  });

  it.each(
    [[], ["192.0.2.3"]].map((proxies) => ({ proxies })),
  )("ignores all supplied addresses unless the socket matches $proxies", async ({
    proxies,
  }) => {
    await start(proxies);
    for (let n = 1; n <= 11; n++) {
      const forged = `192.0.2.${n}`;
      await post(forged)
        .set("X-Forwarded-For", forged)
        .set("CF-Connecting-IP", forged)
        .expect(n === 11 ? 429 : 201);
    }
  });

  it("falls back to the socket for invalid values and groups a rotating IPv6 prefix", async () => {
    await start(["127.0.0.1"]);
    for (const [i, value] of [
      "bad",
      "192.0.2.1, 192.0.2.2",
      "fe80::1%zone",
      "",
    ].entries()) {
      await post(value).expect("X-RateLimit-Remaining", String(9 - i));
    }
    await post("2001:db8::1").expect("X-RateLimit-Remaining", "9");
    await post("2001:db8::2").expect("X-RateLimit-Remaining", "8");
    await post("2001:db8:ff00::1").expect("X-RateLimit-Remaining", "9");
  });
});
