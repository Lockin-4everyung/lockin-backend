import { HttpStatus, Injectable } from '@nestjs/common';
import { Prisma, User } from '@prisma/client';
import { UserProfileDto } from '../auth/dto/auth.dto';
import { domainError, ErrorCode } from '../common/error-codes';
import { PrismaService } from '../prisma/prisma.service';

export function toUserProfileDto(user: User): UserProfileDto {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt.toISOString(),
  };
}

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async getProfile(userId: string): Promise<UserProfileDto> {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.AuthRequired, 'Account not found');
    }
    return toUserProfileDto(user);
  }

  async updateDisplayName(userId: string, displayName: string): Promise<UserProfileDto> {
    try {
      const user = await this.prisma.user.update({
        where: { id: userId },
        data: { displayName },
      });
      return toUserProfileDto(user);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw domainError(HttpStatus.UNAUTHORIZED, ErrorCode.AuthRequired, 'Account not found');
      }
      throw error;
    }
  }
}
