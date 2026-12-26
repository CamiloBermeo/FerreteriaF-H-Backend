import { CSRF_COOKIE_NAME } from '../../../shared/http/csrf-contract.js';
import { REFRESH_LIFETIME_SECONDS } from '../application/refresh-sessions.js';
import { ACCESS_LIFETIME_SECONDS } from '../infrastructure/jwt-session-token.js';

export const SESSION_COOKIE_NAME = 'ferro_session';
export const REFRESH_COOKIE_NAME = 'ferro_refresh';
const REFRESH_COOKIE_PATH = '/api/auth';

export interface AuthCookieOptions {
  readonly secure: boolean;
}

export class AuthCookies {
  constructor(private readonly options: AuthCookieOptions) {}

  access(token: string): string {
    return this.cookie(SESSION_COOKIE_NAME, token, ACCESS_LIFETIME_SECONDS);
  }

  refresh(token: string): string {
    return this.cookie(REFRESH_COOKIE_NAME, token, REFRESH_LIFETIME_SECONDS, REFRESH_COOKIE_PATH);
  }

  csrf(token: string): string {
    return this.cookie(CSRF_COOKIE_NAME, token, 3600);
  }

  clearAll(): readonly string[] {
    return [
      this.cookie(SESSION_COOKIE_NAME, '', 0),
      this.cookie(CSRF_COOKIE_NAME, '', 0),
      this.cookie(REFRESH_COOKIE_NAME, '', 0, REFRESH_COOKIE_PATH),
    ];
  }

  private cookie(name: string, value: string, maxAge: number, path = '/'): string {
    const secure = this.options.secure ? '; Secure' : '';
    return `${name}=${encodeURIComponent(value)}; Path=${path}; SameSite=Lax${secure}; HttpOnly; Max-Age=${maxAge}`;
  }
}
