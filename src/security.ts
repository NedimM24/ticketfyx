import type { Express, RequestHandler } from 'express';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isIP, SocketAddress } from 'node:net';

declare module 'express-session' {
    interface SessionData {
        csrfToken?: string;
    }
}

export function configureSecurity(app: Express, production: boolean, trustedProxies?: string) {
    app.disable('x-powered-by');
    if (production && trustedProxies?.trim()) {
        // Use Express's CIDR matcher, but never follow a chain beyond the ingress.
        app.set('trust proxy', trustedProxies);
        const matches = app.get('trust proxy fn');
        app.set('trust proxy', (address: string, hop: number) => hop === 0 && matches(address));
    } else if (production && process.env.TRUST_RAILWAY_PROXY === 'true') {
        // Requires Railway's HTTP edge as the only untrusted traffic entry point.
        app.set('trust proxy', 1);
        app.enable('railway proxy');
    }

    app.use((req, res, next) => {
        res.set({
            'Content-Security-Policy': [
                "default-src 'none'", "base-uri 'none'", "frame-ancestors 'none'",
                "form-action 'self'", "script-src 'self'", "img-src 'self'",
                "style-src 'self' https://fonts.googleapis.com",
                "font-src 'self' https://fonts.gstatic.com"
            ].join('; '),
            'X-Content-Type-Options': 'nosniff',
            'X-Frame-Options': 'DENY',
            'Referrer-Policy': 'strict-origin-when-cross-origin',
            'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
            'Cross-Origin-Opener-Policy': 'same-origin',
            'Cross-Origin-Resource-Policy': 'same-origin'
        });
        if (production && req.secure) {
            res.set('Strict-Transport-Security', 'max-age=31536000');
        }
        next();
    });
}

export const csrfProtection: RequestHandler = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const token = req.session.csrfToken;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const supplied = req.body?._csrf;
        if (!token || typeof supplied !== 'string' || supplied.length !== 64 ||
            !/^[a-f0-9]+$/.test(supplied) ||
            !timingSafeEqual(Buffer.from(token), Buffer.from(supplied))) {
            res.status(403).send('Invalid form token. Reload the page and try again.');
            return;
        }
    }
    // Only create a session token when a view is rendered.
    Object.defineProperty(res.locals, 'csrfToken', {
        enumerable: true,
        get: () => req.session.csrfToken ??= randomBytes(32).toString('hex')
    });
    next();
};

// Group IPv6 privacy addresses by /64 and normalize IPv4-mapped clients.
function networkKey(address: string): string {
    if (!isIP(address)) return 'unknown';
    if (isIP(address) === 4) return address;
    const normalized = new SocketAddress({ address, family: 'ipv6' }).address;
    if (normalized.startsWith('::ffff:')) return normalized.slice(7);
    const [left, right] = normalized.split('::');
    const groups = left ? left.split(':') : [];
    if (right !== undefined) {
        const tail = right ? right.split(':') : [];
        groups.push(...Array(8 - groups.length - tail.length).fill('0'), ...tail);
    }
    return groups.slice(0, 4).join(':');
}

const windowMs = 15 * 60 * 1000;

export function attemptLimit(max: number, byWorker = false): RequestHandler {
    const attempts = new Map<string, number[]>();
    const cleanup = setInterval(() => {
        const cutoff = Date.now() - windowMs;
        for (const [key, times] of attempts) {
            if (times[times.length - 1]! <= cutoff) attempts.delete(key);
        }
    }, windowMs);
    cleanup.unref();

    return (req, res, next) => {
        const clientIp = req.app.enabled('railway proxy') ? req.get('X-Real-IP') : req.ip;
        const key = byWorker
            ? String((req.user as { id: number }).id)
            : networkKey(clientIp ?? '');
        const now = Date.now();
        const recent = (attempts.get(key) ?? []).filter(time => time > now - windowMs);
        if (recent.length >= max || (!recent.length && attempts.size >= 50000 && !attempts.has(key))) {
            const wait = Math.ceil(((recent[0] ?? now) + windowMs - now) / 1000);
            res.set('Retry-After', String(wait)).status(429).send('Too many attempts. Try again later.');
            return;
        }
        recent.push(now);
        attempts.set(key, recent);
        next();
    };
}
