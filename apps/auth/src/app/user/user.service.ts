import { ConflictException, Inject, Injectable, Logger } from "@nestjs/common";
import type { AuthUser } from "@projectx/core";
import { UserRepositoryService } from "@projectx/db";
import type { UpdateUserDto } from "@projectx/models";

@Injectable()
export class UserService {
  readonly logger = new Logger(UserService.name);
  constructor(
    @Inject(UserRepositoryService)
    private readonly userService: UserRepositoryService,
  ) {}

  findOne(user: AuthUser) {
    this.logger.log(`findOne(${user.id})`);
    return this.userService.findOneByEmail(user.email);
  }

  getOrCreate(...params: Parameters<typeof this.userService.getOrCreate>) {
    return this.userService.getOrCreate(...params);
  }

  async updateProfile(userId: number, data: UpdateUserDto) {
    this.logger.log(`updateProfile(${userId})`);
    try {
      return await this.userService.updateUser(userId, data);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "P2002") {
        throw new ConflictException("Username is already taken");
      }
      throw error;
    }
  }
}
