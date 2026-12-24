import { createMock } from "@golevelup/ts-jest";
import {
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from "@nestjs/common";
import { Test, type TestingModule } from "@nestjs/testing";

import { UpdateUserDto, UserDto, UserStatus } from "@projectx/models";
import { UserController } from "./user.controller";
import { UserService } from "./user.service";

describe("UserController", () => {
  let controller: UserController;
  let service: UserService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [UserController],
      providers: [
        { provide: UserService, useValue: createMock<UserService>() },
      ],
    }).compile();

    controller = module.get<UserController>(UserController);
    service = module.get(UserService);
  });

  it("should be defined", () => {
    expect(controller).toBeDefined();
    expect(service).toBeDefined();
  });

  const buyer = {
    id: 87,
    email: "buyer@example.test",
    username: "buyer",
    roles: [],
  };

  it("loads the current buyer and writes only to the authenticated id", async () => {
    const user = new UserDto({ ...buyer, status: UserStatus.Active });
    jest.spyOn(service, "findOne").mockResolvedValue(user);
    expect(await controller.getProfile(buyer)).toEqual(user);
    await controller.updateProfile(buyer, { city: "Medellín" });
    expect(service.updateProfile).toHaveBeenCalledWith(87, {
      city: "Medellín",
    });
  });

  it("rejects suspended or mismatched accounts before writing", async () => {
    const lookup = jest.spyOn(service, "findOne");
    lookup.mockResolvedValue(
      new UserDto({ ...buyer, status: UserStatus.Suspended }),
    );
    await expect(
      controller.updateProfile(buyer, { city: "X" }),
    ).rejects.toThrow(ForbiddenException);
    lookup.mockResolvedValue(
      new UserDto({ ...buyer, id: 88, status: UserStatus.Active }),
    );
    await expect(
      controller.updateProfile(buyer, { city: "X" }),
    ).rejects.toThrow(NotFoundException);
    expect(service.updateProfile).not.toHaveBeenCalled();
  });

  it("validates the update allowlist and column sizes", async () => {
    const pipe = new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    const parse = (value: unknown) =>
      pipe.transform(value, { type: "body", metatype: UpdateUserDto });
    for (const field of ["city", "state", "country"]) {
      await expect(parse({ [field]: "x".repeat(101) })).rejects.toThrow();
    }
    await expect(parse({ id: 88 })).rejects.toThrow();
    await expect(
      parse({ username: null, city: "  Lima " }),
    ).resolves.toMatchObject({ username: null, city: "Lima" });
  });
});
