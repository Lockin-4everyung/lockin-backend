import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AuthUser } from '../auth/auth.types';
import { CurrentUser } from '../auth/current-user.decorator';
import { UpdateProfileDto, UserProfileDto } from '../auth/dto/auth.dto';
import { ApiErrorDto } from '../common/api-error.dto';
import { UsersService } from './users.service';

@ApiTags('Auth')
@ApiBearerAuth()
@Controller('me')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'Get the authenticated user profile' })
  @ApiOkResponse({ type: UserProfileDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  getMe(@CurrentUser() user: AuthUser): Promise<UserProfileDto> {
    return this.usersService.getProfile(user.userId);
  }

  @Patch()
  @ApiOperation({ summary: 'Update display name for the authenticated user' })
  @ApiOkResponse({ type: UserProfileDto })
  @ApiResponse({ status: 400, type: ApiErrorDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  updateMe(
    @CurrentUser() user: AuthUser,
    @Body() body: UpdateProfileDto,
  ): Promise<UserProfileDto> {
    return this.usersService.updateDisplayName(user.userId, body.displayName);
  }
}
