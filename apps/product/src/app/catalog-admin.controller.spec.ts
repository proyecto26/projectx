import {
  BadRequestException,
  NotFoundException,
  ValidationPipe,
} from "@nestjs/common";
import type { ProductRepositoryService } from "@projectx/db";
import { ProductStatus } from "@projectx/models";
import { CatalogAdminController } from "./catalog-admin.controller";
import { CatalogEntry } from "./catalog-admin.dto";

const product = {
  name: "Plant pot",
  category: "Garden",
  description: "Plain ceramic",
  imageUrl: "",
  estimatedPrice: 23.5,
  status: ProductStatus.Active,
};
const validate = (input: unknown) =>
  new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
  }).transform(input, { type: "body", metatype: CatalogEntry });
describe("Admin catalog", () => {
  it.each([
    { name: " " },
    { category: null },
    { estimatedPrice: 19.999 },
    { estimatedPrice: 0 },
    { sku: "overwrite" },
    { status: "other" },
  ])("rejects invalid product data %o", async (invalid) => {
    await expect(validate({ ...product, ...invalid })).rejects.toThrow(
      BadRequestException,
    );
  });
  it("leaves non-editable fields and asset attribution intact", async () => {
    const repository = {
      findProductById: jest.fn(),
      updateProduct: jest.fn(),
      createProduct: jest.fn(),
    };
    repository.findProductById.mockResolvedValue(null);
    const controller = new CatalogAdminController(
      repository as unknown as ProductRepositoryService,
    );
    await expect(controller.edit(1, product)).rejects.toThrow(
      NotFoundException,
    );
    expect(repository.updateProduct).not.toHaveBeenCalled();
    repository.findProductById.mockResolvedValue({ ...product, id: 1 });
    repository.updateProduct.mockResolvedValue({ ...product, id: 1 });
    await controller.edit(1, product);
    expect(repository.updateProduct).toHaveBeenCalledWith(1, {
      ...product,
      imageUrl: null,
      managedByStore: true,
    });
  });
  it("rejects an image that the storefront cannot display", async () => {
    const repository = {
      findProductById: jest.fn(),
      updateProduct: jest.fn(),
      createProduct: jest.fn(),
    };
    const controller = new CatalogAdminController(
      repository as unknown as ProductRepositoryService,
    );
    await expect(
      controller.create(
        { id: 1, username: "store", email: "store@example.test", roles: [] },
        {
          ...product,
          imageUrl: "https://unconfigured.invalid/photo.jpg",
        },
      ),
    ).rejects.toThrow(BadRequestException);
    expect(repository.createProduct).not.toHaveBeenCalled();
  });

  describe("store bucket", () => {
    const { S3_PUBLIC_URL } = process.env;
    afterEach(() => {
      if (S3_PUBLIC_URL === undefined) delete process.env.S3_PUBLIC_URL;
      else process.env.S3_PUBLIC_URL = S3_PUBLIC_URL;
    });
    const create = async (bucket: string, imageUrl: string) => {
      process.env.S3_PUBLIC_URL = bucket;
      const createProduct = jest.fn().mockResolvedValue({ ...product, id: 1 });
      await new CatalogAdminController({
        createProduct,
      } as unknown as ProductRepositoryService).create(
        { id: 1, username: "store", email: "store@example.test", roles: [] },
        { ...product, imageUrl },
      );
      expect(createProduct.mock.calls[0]).toEqual(
        expect.arrayContaining([expect.objectContaining({ imageUrl })]),
      );
    };

    it.each([
      ["http://localhost:9000/assets", "http://localhost:9000/assets/a.png"],
      ["https://cdn.shop.example", "https://cdn.shop.example/a.png"],
    ])("accepts an image in %s", async (bucket, image) => {
      await create(bucket, image);
    });

    it.each([
      // Another port on this computer isn't the bucket.
      ["http://localhost:9000/assets", "http://localhost:8083/a.png"],
      ["https://cdn.shop.example", "http://localhost:9000/a.png"],
      ["http://cdn.shop.example", "http://cdn.shop.example/a.png"],
      ["http://localhost:9000/assets", "http://huggingface.co/a.png"],
      ["", "http://localhost:9000/a.png"],
    ])("with the bucket at %s, rejects %s", async (bucket, image) => {
      await expect(create(bucket, image)).rejects.toThrow(BadRequestException);
    });
  });
});
