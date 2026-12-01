import { Body, Controller, Get, HttpCode, HttpStatus, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiErrorDto } from '../common/api-error.dto';
import { AuthService } from './auth.service';
import { AuthUser } from './auth.types';
import { CurrentUser } from './current-user.decorator';
import { Public } from './public.decorator';
import {
  AuthTokensDto,
  OtpRequestedDto,
  RefreshTokenDto,
  RequestOtpDto,
  UpdateProfileDto,
  UserProfileDto,
  VerifyOtpDto,
} from './dto/auth.dto';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @Post('otp/request')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Request a 6-digit email OTP verification code' })
  @ApiOkResponse({ type: OtpRequestedDto })
  @ApiResponse({ status: 400, type: ApiErrorDto })
  @ApiResponse({ status: 429, type: ApiErrorDto })
  requestOtp(@Body() body: RequestOtpDto): Promise<OtpRequestedDto> {
    return this.authService.requestOtp(body.email);
  }

  @Public()
  @Post('otp/verify')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Verify email OTP and obtain JWT access & refresh tokens' })
  @ApiOkResponse({ type: AuthTokensDto })
  @ApiResponse({ status: 400, type: ApiErrorDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  @ApiResponse({ status: 429, type: ApiErrorDto })
  verifyOtp(@Body() body: VerifyOtpDto): Promise<AuthTokensDto> {
    return this.authService.verifyOtp(body.email, body.code, body.displayName);
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Rotate refresh token and obtain a new access token' })
  @ApiOkResponse({ type: AuthTokensDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  @ApiResponse({ status: 429, type: ApiErrorDto })
  refresh(@Body() body: RefreshTokenDto): Promise<AuthTokensDto> {
    return this.authService.refresh(body.refreshToken);
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Revoke the current refresh token' })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  logout(
    @CurrentUser() user: AuthUser,
    @Body() body: RefreshTokenDto,
  ): Promise<{ loggedOut: true }> {
    return this.authService.logout(user.userId, body.refreshToken);
  }
}

@ApiTags('Auth')
@ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(private readonly authService: AuthService) {}

  @Get()
  @ApiOperation({ summary: 'Get the authenticated user profile' })
  @ApiOkResponse({ type: UserProfileDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  getMe(@CurrentUser() user: AuthUser): Promise<UserProfileDto> {
    return this.authService.getMe(user.userId);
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
    return this.authService.updateMe(user.userId, body.displayName);
  }
}
