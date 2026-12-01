import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response, RequestHandler } from 'express';
import { rateLimit } from 'express-rate-limit';

/** Cookie the SPA reads the CSRF token from. Deliberately not httpOnly. */
export const CSRF_COOKIE = 'tripsheet_csrf';
/** Header every state-changing request must echo the token in. */
export const CSRF_HEADER = 'x-csrf-token';

/**
 * Per-client ceiling for every request. Generous on purpose: the SPA polls
 * while documents parse, and several people may share one address.
 */
const REQUESTS_PER_MINUTE = 1000;
/** Failed sign-in or sign-up attempts allowed per client per window. */
const FAILED_CREDENTIAL_ATTEMPTS = 20;
const CREDENTIAL_WINDOW_MS = 15 * 60 * 1000;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function newToken(): string {
  return randomBytes(32).toString('base64url');
}

function setTokenCookie(req: Request, res: Response, token: string): void {
  res.cookie(CSRF_COOKIE, token, { sameSite: 'lax', secure: req.secure, path: '/' });
}

function tokensEqual(sent: string, expected: string): boolean {
  const a = Buffer.from(sent);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Limiter applied to the whole app, ahead of every other middleware. */
export function requestLimiter(): RequestHandler {
  return rateLimit({
    windowMs: 60 * 1000,
    limit: REQUESTS_PER_MINUTE,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many requests, try again shortly' },
  });
}

/** Slows password and allowlist guessing. Successful requests are not counted. */
export function credentialLimiter(): RequestHandler {
  return rateLimit({
    windowMs: CREDENTIAL_WINDOW_MS,
    limit: FAILED_CREDENTIAL_ATTEMPTS,
    skipSuccessfulRequests: true,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many failed attempts, try again in a few minutes' },
  });
}

/**
 * Synchronizer-token CSRF protection. The token lives in the signed session and
 * is mirrored into a readable cookie; unsafe methods must send it back in the
 * `x-csrf-token` header, which another origin can neither read nor set.
 *
 * Must be mounted after the session middleware and before any route.
 */
export function csrfProtection(): RequestHandler {
  return (req, res, next) => {
    if (!req.session) {
      next(new Error('csrfProtection requires a session middleware before it'));
      return;
    }
    const expected: unknown = req.session.csrfToken;
    if (typeof expected !== 'string') req.session.csrfToken = newToken();
    // Re-sent every time, so a client whose copy is missing or stale recovers.
    setTokenCookie(req, res, req.session.csrfToken as string);

    if (SAFE_METHODS.has(req.method)) {
      next();
      return;
    }
    const sent = req.get(CSRF_HEADER);
    if (typeof expected !== 'string' || !sent || !tokensEqual(sent, expected)) {
      res.status(403).json({ error: 'Invalid or missing CSRF token', code: 'csrf' });
      return;
    }
    next();
  };
}

/**
 * Replace the session on sign-in, sign-up and sign-out, rotating the CSRF token
 * so one issued before the change stops working.
 */
export function replaceSession(req: Request, res: Response, userId?: number): void {
  const csrfToken = newToken();
  req.session = userId === undefined ? { csrfToken } : { userId, csrfToken };
  setTokenCookie(req, res, csrfToken);
}
