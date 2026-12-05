import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiErrorDto } from '../common/api-error.dto';
import { RouteThrottleLimit } from '../common/decorators/route-throttle-limit.decorator';
import { AuthService } from './auth.service';
import { AuthUser } from './auth.types';
import { CurrentUser } from './current-user.decorator';
import { Public } from './public.decorator';
import {
  AuthTokensDto,
  LogoutResponseDto,
  OtpRequestedDto,
  RefreshTokenDto,
  RequestOtpDto,
  VerifyOtpDto,
} from './dto/auth.dto';

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Public()
  @RouteThrottleLimit(10)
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
  @RouteThrottleLimit(20)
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
  @RouteThrottleLimit(20)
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
  @ApiOkResponse({ type: LogoutResponseDto })
  @ApiResponse({ status: 401, type: ApiErrorDto })
  logout(@CurrentUser() user: AuthUser, @Body() body: RefreshTokenDto): Promise<LogoutResponseDto> {
    return this.authService.logout(user.userId, body.refreshToken);
  }
}
