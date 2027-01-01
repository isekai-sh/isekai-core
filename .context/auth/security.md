# Security - Encryption & API Keys

**Purpose:** Guide to security measures, token encryption, and API key management
**Last Updated:** 2026-01-05 (v0.1.0-alpha.5)

---

## Token Encryption

### AES-256-GCM Encryption

**Access and refresh tokens encrypted at rest in database.**

**Encryption Key:**

```bash
ENCRYPTION_KEY=your-32-character-secret-key-here
```

**Encryption:**

```typescript
import crypto from 'crypto';

export function encrypt(text: string): string {
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(ENCRYPTION_KEY), iv);

  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  const authTag = cipher.getAuthTag();

  return iv.toString('hex') + ':' + authTag.toString('hex') + ':' + encrypted;
}
```

**Decryption:**

```typescript
export function decrypt(text: string): string {
  const parts = text.split(':');
  const iv = Buffer.from(parts[0], 'hex');
  const authTag = Buffer.from(parts[1], 'hex');
  const encrypted = parts[2];

  const decipher = crypto.createDecipheriv('aes-256-gcm', Buffer.from(ENCRYPTION_KEY), iv);
  decipher.setAuthTag(authTag);

  let decrypted = decipher.update(encrypted, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted;
}
```

**Why AES-256-GCM?**

- Industry standard
- Authenticated encryption (prevents tampering)
- Fast performance

---

## API Key Security

### Key Generation

**Format:** `isk_live_` + 32 random bytes (hex)

```typescript
import crypto from 'crypto';

function generateApiKey(): string {
  const randomBytes = crypto.randomBytes(32).toString('hex');
  return `isk_live_${randomBytes}`;
}
```

**Length:** 73 characters total (9 prefix + 64 random)

### Key Storage

**Only bcrypt hash stored:**

```typescript
import bcrypt from 'bcrypt';

const apiKey = generateApiKey();
const keyHash = await bcrypt.hash(apiKey, 10);
const keyPrefix = apiKey.substring(0, 16); // "isk_live_abc123d"

await prisma.apiKey.create({
  data: {
    userId,
    name,
    keyHash, // Hashed version
    keyPrefix, // For lookup
  },
});

// Return full key ONCE
return { apiKey, keyPrefix };
```

**Full key shown only once.** User must store securely.

### Key Validation

**Lookup by prefix, verify with bcrypt:**

```typescript
const keyPrefix = apiKey.substring(0, 16);

const apiKeyRecord = await prisma.apiKey.findFirst({
  where: { keyPrefix, revokedAt: null },
});

if (!apiKeyRecord) {
  throw new Error('Invalid API key');
}

const isValid = await bcrypt.compare(apiKey, apiKeyRecord.keyHash);
if (!isValid) {
  throw new Error('Invalid API key');
}
```

### Key Revocation

**Soft delete with audit trail:**

```typescript
await prisma.apiKey.update({
  where: { id: apiKeyId },
  data: {
    revokedAt: new Date(),
    revokedBy: req.user!.id,
  },
});
```

---

## Agent Keys

Keys for MCP agents (`lib/agent-access.ts`, `lib/agent-keys.ts`). Format `isa_` and 64 hex characters;
only the SHA-256 hash is stored. `agentAuthMiddleware` signs an agent in and sets `req.agent`. Every
failure gets the same 401, and an address with 30 of them in 15 minutes gets a 429.

What a key may do is read again on every request, so a change or a revocation works at once. A key
whose creator is no longer an admin covers only the creator's own account.

### MCP tools

Tools are in `src/mcp/tools`, one or a few per file. To add one:

1. Make it with `readTool`, or with `writeTool` if it changes something. Both run it inside
   `runAgentCall`, refuse wrong arguments, hide internal errors and set the hints for clients.
   `writeTool` also needs `permission`, `destructive` and `idempotent`.
2. Add it to the list in `tools/index.ts`.
3. Add a call to `callsFor` in `mcp.postgres.test.ts`, or in `mcp-write.postgres.test.ts` if it changes
   something. That tries it with both protocols, a key for another account, without its permission, and with
   an expired and a revoked key.

```typescript
export const renamePost = writeTool({
  name: 'rename_post',
  title: 'Rename a post',
  description: 'Change the title of a draft.',
  permission: 'edit',
  destructive: true,
  idempotent: true,
  input: {
    post_id: idInput.describe('From search_posts'),
    title: z.string().min(1).describe('New title'),
  },
  async run({ post_id, title }, call) {
    const post = await findPost(call, post_id, {}); // 404 unless the key covers its account
    if (post.status !== 'draft') throw new AppError(409, 'Only drafts can be renamed.');
    // ...
    return { id: post.id, title };
  },
});
```

- `find.ts` finds posts and accounts within the key. Never look one up by an id alone.
- `text.ts`: `clip` long text, and `problemText` for saved errors. End the description with `TEXT_IS_DATA` if
  the answer has text from posts. Never open an address that comes from a post or an agent.
- `time.ts`: `formatTime` for every time that goes out, `timeInput` for every one that comes in.
- `paging.ts`: `pageInput` and `loadPage` for every list.
- `batch.ts`: `forEachPost` for a tool that changes several posts. It finds them, logs them and gives a result
  for each. Call `refuseMayBeLive` before anything that could send a post again.
- Agents never publish within the hour without a person: check new times against `agentEarliest()`.
- Put the change itself in `src/lib`, shared with the route that does the same for people.

**Every tool runs inside `runAgentCall`**, which checks the permission and the calls per minute and
writes the activity log. `run` gets the `call`:

```typescript
await runAgentCall(req.agent!, { tool: 'schedule_posts', permission: 'schedule' }, async (call) => {
  // Look posts up by these accounts, so that others are simply not found
  const posts = await findPosts(ids, call.agent.accountIds);
  for (const post of posts) {
    try {
      await withDailyPost(call.agent.keyId, () => schedulePost(post, date));
      call.done(post.userId, [post.id]);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      call.refused(error.message, post.userId, post.id);
    }
  }
});
```

- `permission: null` is for tools that only read.
- `call.requireAccount(id)` checks an account that the agent named.
- `withDailyPost` counts one scheduled or published post, by the server's day, and gives it back if the
  work throws. `withDailyPosts` does that for several. Never call them inside a transaction that holds the
  key: they update it on another connection and would wait for each other.
- `assertStillAllowed(tx, keyId, { permission, accountId })` checks a key again in a transaction. Use it
  to create an approval request and to carry one out, because the key may have changed meanwhile.
- Lock the key first, then the request, then the posts. Everything that ends requests does.
- An `AgentRefusal` has a `reason`, a message for the agent and sometimes `retryAfterSeconds`.

The activity log is kept for 90 days. It holds ids and the messages of an `AppError`, never other errors.

---

## Session Security

**Cookie Settings:**

```typescript
{
  secure: true,        // HTTPS only (production)
  httpOnly: true,      // Not accessible via JavaScript (XSS protection)
  sameSite: "lax",     // CSRF protection
  maxAge: 30 * 24 * 60 * 60 * 1000  // 30 days
}
```

**Session Secret:**

```bash
SESSION_SECRET=your-long-random-secret-minimum-32-chars
```

**Generate with:**

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## Password Policies

**No passwords used.** OAuth-only authentication.

---

## HTTPS Enforcement

**Production:**

```typescript
if (process.env.NODE_ENV === 'production') {
  app.use((req, res, next) => {
    if (req.headers['x-forwarded-proto'] !== 'https') {
      return res.redirect(`https://${req.hostname}${req.url}`);
    }
    next();
  });
}
```

---

## Environment Variable Security

**Sensitive Variables:**

- `DEVIANTART_CLIENT_SECRET`
- `ENCRYPTION_KEY`
- `SESSION_SECRET`
- `DATABASE_URL`
- `REDIS_URL`

**Never commit to git.** Use `.env` file (gitignored).

---

## Rate Limiting

See `.context/api/headers.md` for rate limit details.

---

## Related Documentation

- `.context/auth/overview.md` - Authentication flow
- `.context/api/headers.md` - Auth headers
