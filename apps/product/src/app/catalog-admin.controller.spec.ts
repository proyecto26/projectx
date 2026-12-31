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
});
