import { type INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";

import { AppController } from "./app.controller";
import { AppService } from "./app.service";

describe("catalog page requests", () => {
  let app: INestApplication;
  const getProductsFiltered = jest
    .fn()
    .mockResolvedValue({ products: [], total: 0 });
  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AppController],
      providers: [{ provide: AppService, useValue: { getProductsFiltered } }],
    }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix("product");
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });
  beforeEach(() => {
    getProductsFiltered.mockClear();
  });
  afterAll(() => app.close());

  it.each([
    "page=0",
    "page=-1",
    "page=",
    "page=3.2",
    "page=1abc",
    "page=2&page=3",
    "page=100001",
    "limit=0",
    "limit=-2",
    "limit=1e2",
    "limit=",
    "limit=5.1",
    "limit=49",
    "limit=100000",
    "limit=3&limit=4",
    "sort=unknown",
  ])("rejects %s before reading products", async (query) => {
    await request(app.getHttpServer()).get(`/product?${query}`).expect(400);
    expect(getProductsFiltered).not.toHaveBeenCalled();
  });

  it("preserves the defaults, category, search and selected price order", async () => {
    const api = request(app.getHttpServer());
    await api.get("/product").expect(200);
    expect(getProductsFiltered).toHaveBeenLastCalledWith(
      expect.objectContaining({
        page: undefined,
        limit: undefined,
        sort: undefined,
      }),
    );
    await api
      .get("/product?category=Books&search=blue&sort=asc&page=2&limit=48")
      .expect(200);
    expect(getProductsFiltered).toHaveBeenLastCalledWith(
      expect.objectContaining({
        page: 2,
        limit: 48,
        sort: "asc",
        category: "Books",
        search: "blue",
      }),
    );
  });
});
