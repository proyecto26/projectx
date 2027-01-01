import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type CreateUserDto,
  type UpdateUserDto,
  UserDto,
  UserStatus,
} from "@projectx/models";
import { plainToInstance } from "class-transformer";

import { PrismaService } from "../prisma.service";

@Injectable()
export class UserRepositoryService {
  private logger = new Logger(UserRepositoryService.name);

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  async findAll() {
    this.logger.verbose("findAll()");
    return this.prisma.user.findMany();
  }

  async createUser(data: CreateUserDto): Promise<UserDto> {
    const user = await this.prisma.user.create({
      data,
    });
    this.logger.verbose(`createUser() - created user ${user.id}`);
    const userDto = plainToInstance(UserDto, user, {
      excludeExtraneousValues: true,
    });
    return userDto;
  }

  async findOneByEmail(email: string): Promise<UserDto | null> {
    const user = await this.prisma.user.findFirst({
      where: { email },
    });
    this.logger.verbose(
      `findOneByEmail() - ${user ? `found user ${user.id}` : "no user"}`,
    );
    if (!user) {
      return null;
    }
    return plainToInstance(UserDto, user, {
      excludeExtraneousValues: true,
    });
  }

  async updateUser(userId: number, data: UpdateUserDto): Promise<UserDto> {
    this.logger.verbose(`updateUser(${userId})`);
    const user = await this.prisma.user.update({
      where: { id: userId },
      data,
    });
    return plainToInstance(UserDto, user, {
      excludeExtraneousValues: true,
    });
  }

  async getOrCreate(email: string) {
    let user = await this.findOneByEmail(email);
    if (!user) {
      const newUser: CreateUserDto = {
        email,
        status: UserStatus.Active,
      };
      user = await this.createUser(newUser);
    }
    return user;
  }
}
