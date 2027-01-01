# Authentication Overview

**Purpose:** Complete guide to authentication, session management, and token lifecycle
**Last Updated:** 2026-01-05 (v0.1.0-alpha.5)

---

## Overview

Isekai Core uses **DeviantArt OAuth 2.0** for user authentication. Users log in with their DeviantArt accounts, and the system stores access/refresh tokens for API access.

**Authentication Methods:**

1. **Session Authentication** - Cookie-based for web frontend
2. **API Key Authentication** - Token-based for ComfyUI and integrations

**Session Storage:**

- **Redis** (default)
- **PostgreSQL** - With `SESSION_STORE=postgres`

---

## OAuth Flow

### Step 1: User Clicks "Login with DeviantArt"

**Frontend:**

```typescript
window.location.href = 'http://localhost:4000/api/auth/deviantart';
```

**Backend Redirect:**

```typescript
// GET /api/auth/deviantart
const params = new URLSearchParams({
  response_type: 'code',
  client_id: process.env.DEVIANTART_CLIENT_ID!,
  redirect_uri: process.env.DEVIANTART_REDIRECT_URI!,
  scope: 'user browse stash publish note message gallery',
});

const authUrl = `https://www.deviantart.com/oauth2/authorize?${params}`;
res.redirect(authUrl); // Redirect to DeviantArt
```

### Step 2: User Authorizes on DeviantArt

**DeviantArt OAuth Page:**

- Shows app name, requested scopes
- User clicks "Authorize"

**Scopes Requested:**

- `user` - Basic user info
- `browse` - Browse content
- `stash` - Upload files to stash
- `publish` - Publish deviations
- `note` - Send notes (future)
- `message` - Send messages (future)
- `gallery` - Manage galleries

### Step 3: DeviantArt Redirects to Callback

**Callback URL:**

```
http://localhost:4000/api/auth/deviantart/callback?code=ABC123
```

**Backend Handler:**

```typescript
// GET /api/auth/deviantart/callback
const { code } = req.query;

// Exchange authorization code for tokens
const tokenResponse = await fetch('https://www.deviantart.com/oauth2/token', {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: process.env.DEVIANTART_CLIENT_ID!,
    client_secret: process.env.DEVIANTART_CLIENT_SECRET!,
    redirect_uri: process.env.DEVIANTART_REDIRECT_URI!,
    code,
  }),
});

const tokenData = await tokenResponse.json();
// { access_token, refresh_token, expires_in }
```

### Step 4: Fetch User Info

**Using Access Token:**

```typescript
const userResponse = await fetch('https://www.deviantart.com/api/v1/oauth2/user/whoami', {
  headers: { Authorization: `Bearer ${access_token}` },
});

const userData = await userResponse.json();
// { userid, username, usericon, type }
```

### Step 5: Create or Update User

**New User:**

```typescript
const user = await prisma.user.create({
  data: {
    deviantartId: userData.userid,
    deviantartUsername: userData.username,
    email: userData.email,
    avatarUrl: userData.usericon,
    accessToken: encrypt(access_token),
    refreshToken: encrypt(refresh_token),
    tokenExpiresAt: new Date(Date.now() + expires_in * 1000),
    refreshTokenExpiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000), // 90 days
  },
});
```

**Existing User:**

```typescript
const user = await prisma.user.update({
  where: { deviantartId: userData.userid },
  data: {
    accessToken: encrypt(access_token),
    refreshToken: encrypt(refresh_token),
    tokenExpiresAt: new Date(Date.now() + expires_in * 1000),
    refreshTokenExpiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
    avatarUrl: userData.usericon,
  },
});
```

### Step 6: Create Session

The session holds a list of accounts, `session.accounts: { userId, addedAt }[]`, at most 10, and no
current account. Each login regenerates the session id and carries the list over; then the browser
is sent to the page the login started from. `lib/session-accounts.ts` is the only code that reads or
changes the list.

**Session Cookie:**

```
connect.sid=s%3AabcdefXYZ...; Path=/; HttpOnly; SameSite=Lax
```

---

## Token Lifecycle

### Access Token

**Expiry:** 1 hour (3600 seconds)

**Storage:** Encrypted in database (AES-256-GCM)

**Refresh Logic:**

```typescript
// Check if token expires in next 5 minutes
const expiresIn5Min = new Date(Date.now() + 5 * 60 * 1000);

if (user.tokenExpiresAt < expiresIn5Min) {
  // Refresh access token
  const tokenResponse = await fetch('https://www.deviantart.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: process.env.DEVIANTART_CLIENT_ID!,
      client_secret: process.env.DEVIANTART_CLIENT_SECRET!,
      refresh_token: decrypt(user.refreshToken),
    }),
  });

  const { access_token, expires_in } = await tokenResponse.json();

  await prisma.user.update({
    where: { id: user.id },
    data: {
      accessToken: encrypt(access_token),
      tokenExpiresAt: new Date(Date.now() + expires_in * 1000),
    },
  });
}
```

**Proactive Refresh:** Token maintenance job refreshes 7 days before expiry.

### Refresh Token

**Expiry:** 90 days (configurable via `REFRESH_TOKEN_EXPIRY_DAYS`)

**Storage:** Encrypted in database

**Proactive Maintenance:** `apps/isekai-publisher/src/queues/token-maintenance.ts` refreshes the
tokens of accounts with enabled automations or scheduled posts every 10 minutes when they are about
to expire, and once a day those of every account whose refresh token expires within 60 days.

**Expiration Handling:** The account needs a reconnect. The banner in the app
(`AuthHealthBanner`) says so; no email is sent. Scheduled posts stay scheduled and are queued again
after the reconnect.

---

## Session Management

### Session Store

Sessions are kept in Redis. `SESSION_STORE=postgres` keeps them in Postgres instead (`apps/isekai-backend/src/lib/session-store.ts`).

The setting alone decides. The API never switches to the other store when Redis is down, because that store does not know the sessions: everyone would be logged out, and again when Redis is back. Until Redis is back, requests with a session get a 503 (see "Without Redis" in `.context/env.md`).

**Redis Store:**

- Fast (in-memory)
- Scales horizontally
- Sessions survive server restart
- TTL-based automatic cleanup

**PostgreSQL Store:**

- Logged-in users can work while Redis is down
- Manual cleanup recommended (cron job)

### Session Configuration

```typescript
app.use(
  session({
    store: sessionStore,
    secret: env.SESSION_SECRET, // 32+ character random string
    resave: false, // Don't save unchanged sessions
    saveUninitialized: false, // Don't create session until data stored
    cookie: {
      secure: env.NODE_ENV === 'production', // HTTPS only in production
      httpOnly: true, // Not accessible via JavaScript
      sameSite: 'lax', // CSRF protection
      domain: env.COOKIE_DOMAIN, // e.g., ".yourdomain.com" for subdomains
      maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
    },
  })
);
```

### Session Data

`accounts`, and while a login is under way `login` (intent, state, PKCE verifier, 10 minutes). No
tokens and no role: both are read from the database.

### Session Lifecycle

Each account ends `SESSION_MAX_AGE_DAYS` after its own login, also if the cookie was renewed.
`POST /api/auth/sign-out` removes one account or all. Removing a member takes the account out of
every session. Old sessions with `userId` become a list of one.

---

## Authentication Middleware

- `authMiddleware`: the request names its account in `X-Isekai-Account`; it must be in the session
  (400 `account_required`, 403 `account_not_signed_in`, 401 if the session is empty). No default.
- `requireAdmin`: the role of the named account, read from the database on every request.
- `apiKeyAuthMiddleware` (ComfyUI, helper): `Authorization: Bearer isk_...`, looked up by hash, only
  for the account of the key.
- `hybridAuthMiddleware` (`/api/sale-queue`, `/api/subscription-queue`): a Bearer key if present,
  otherwise the session.
- `/mcp`: agent keys (`isa_...`) only, see `lib/agent-access.ts`.

---

## Troubleshooting

### "Session not persisting"

**Cause:** Missing `credentials: "include"` in frontend fetch.

**Solution:**

```typescript
fetch('http://localhost:4000/api/auth/me', {
  credentials: 'include', // Send cookies
});
```

### "Token refresh failed"

**Cause:** Refresh token expired or invalid.

**Solution:** User must re-login via OAuth.

### "Rate limit on OAuth"

**Cause:** DeviantArt API rate limited.

**Error:**

```
DeviantArt API rate limit reached. Please wait a few minutes and try logging in again.
```

**Solution:** Wait 5 minutes before retry.

### "Account limit reached"

**Cause:** `MAX_DA_ACCOUNTS` limit exceeded.

**Solution:** Increase limit or remove existing accounts.

---

## Related Documentation

- `.context/auth/oauth.md` - DeviantArt OAuth setup
- `.context/auth/security.md` - API key generation, encryption
- `.context/api/headers.md` - Auth headers reference
- `.context/database/models.md` - User, ApiKey, InstanceUser models
