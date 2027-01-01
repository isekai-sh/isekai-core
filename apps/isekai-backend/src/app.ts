/*
 * Copyright (C) 2025 Isekai
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 */

import 'express-async-errors'; // Must be imported before Express
import express, { type Express, type Request } from 'express';
import cors, { type CorsOptions } from 'cors';
import cookieParser from 'cookie-parser';
import session, { type Store } from 'express-session';
import { ACCOUNT_HEADER } from '@isekai/shared/api';

import { authRouter } from './routes/auth.js';
import { homeRouter } from './routes/home.js';
import { postsRouter } from './routes/posts.js';
import { comingUpRouter } from './routes/coming-up.js';
import { pauseRouter } from './routes/pause.js';
import { historyRouter } from './routes/history.js';
import { salesRouter } from './routes/sales.js';
import { connectionsRouter } from './routes/connections.js';
import { agentRequestsRouter } from './routes/agent-requests.js';
import { deviationsRouter } from './routes/deviations.js';
import { uploadsRouter } from './routes/uploads.js';
import { deviantartRouter } from './routes/deviantart.js';
import { browseRouter } from './routes/browse.js';
import { galleriesRouter } from './routes/galleries.js';
import { templatesRouter } from './routes/templates.js';
import { healthRouter } from './routes/health.js';
import { cacheRouter } from './routes/cache.js';
import { apiKeysRouter } from './routes/api-keys.js';
import { agentKeysRouter } from './routes/agent-keys.js';
import { comfyuiRouter } from './routes/comfyui.js';
import { pricePresetsRouter } from './routes/price-presets.js';
import { saleQueueRouter } from './routes/sale-queue.js';
import { subscriptionQueueRouter } from './routes/subscription-queue.js';
import { automationsRouter } from './routes/automations.js';
import { generationRouter } from './routes/generation.js';
import { adminRouter } from './routes/admin.js';
import { configRouter } from './routes/config.js';
import { errorHandler } from './middleware/error.js';
import { applyJsonBodyParsers } from './middleware/json-body.js';
import { privateAnswers } from './middleware/private-answers.js';
import { authMiddleware } from './middleware/auth.js';
import { hybridAuthMiddleware } from './middleware/hybrid-auth.js';
import { env } from './lib/env.js';
import { createMcpEndpoint, mcpHosts } from './mcp/endpoint.js';

/** The whole API with every route, also for tests that need all of them. */
export function createApp({ sessionStore }: { sessionStore: Store }): Express {
  const app = express();

  // Trust proxy - required when running behind a reverse proxy/load balancer
  // This allows Express to correctly read client IP from X-Forwarded-* headers
  app.set('trust proxy', 1);

  // MCP for agents. Before CORS and the body parsers: it has its own Origin check and reads the
  // body only after the sign-in
  app.use('/mcp', createMcpEndpoint({ hosts: mcpHosts(env) }));

  // CORS configuration
  const allowedOrigins = [
    env.FRONTEND_URL,
    'http://localhost:3000', // Always allow local development
    'http://localhost:3001', // Alternative port
    'http://localhost:5173', // Vite default port
    'http://localhost:5174', // Vite alternative port
  ].filter(Boolean);

  // Normalize origins - remove trailing slashes and deduplicate
  const uniqueOrigins = [...new Set(allowedOrigins.map((origin) => origin.replace(/\/$/, '')))];

  // The browser helper signs in with its key. No extension may act for a signed-in account.
  const isExtension = (origin?: string) => origin?.startsWith('chrome-extension://') ?? false;
  const headers = ['Content-Type', 'Authorization', 'X-Requested-With'];
  const corsOptions: CorsOptions = {
    origin: (origin, callback) => {
      // Allow requests with no origin (mobile apps, Postman, etc.)
      if (!origin) return callback(null, true);

      // Allow Chrome extension origins
      if (isExtension(origin)) {
        return callback(null, true);
      }

      if (uniqueOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    exposedHeaders: ['Set-Cookie', 'Retry-After'],
    maxAge: 86400, // 24 hours
  };
  app.use(
    cors<Request>((req, callback) =>
      callback(null, {
        ...corsOptions,
        allowedHeaders: isExtension(req.headers.origin) ? headers : [...headers, ACCOUNT_HEADER],
      })
    )
  );
  app.use('/api', privateAnswers, healthRouter);
  app.use(cookieParser());

  applyJsonBodyParsers(app);

  // Session with persistent store
  app.use(
    session({
      store: sessionStore,
      secret: env.SESSION_SECRET,
      resave: false,
      saveUninitialized: false,
      cookie: {
        secure: env.COOKIE_SECURE ?? env.FRONTEND_URL.startsWith('https://'),
        httpOnly: true,
        sameSite: 'lax',
        domain: env.COOKIE_DOMAIN, // Set to ".yourdomain.com" to share cookies across subdomains
        maxAge: 1000 * 60 * 60 * 24 * env.SESSION_MAX_AGE_DAYS,
      },
    })
  );

  // Public routes
  app.use('/api/auth', authRouter);
  app.use('/api/config', configRouter); // Whitelabel and instance config (public)

  // Protected routes
  app.use('/api/home', authMiddleware, homeRouter);
  app.use('/api/posts', authMiddleware, postsRouter);
  app.use('/api/coming-up', authMiddleware, comingUpRouter);
  app.use('/api/pause', authMiddleware, pauseRouter);
  app.use('/api/history', authMiddleware, historyRouter);
  app.use('/api/sales', authMiddleware, salesRouter);
  app.use('/api/connections', authMiddleware, connectionsRouter);
  app.use('/api/agent-requests', authMiddleware, agentRequestsRouter); // What agents asked for
  // Until every page uses the routes above, and for the browser helper
  app.use('/api/deviations', authMiddleware, deviationsRouter);
  app.use('/api/uploads', authMiddleware, uploadsRouter);
  app.use('/api/deviantart', authMiddleware, deviantartRouter);
  app.use('/api/browse', authMiddleware, browseRouter);
  app.use('/api/galleries', authMiddleware, galleriesRouter);
  app.use('/api/templates', authMiddleware, templatesRouter);
  app.use('/api/cache', authMiddleware, cacheRouter); // Cache management
  app.use('/api/api-keys', authMiddleware, apiKeysRouter); // API key management
  app.use('/api/agent-keys', authMiddleware, agentKeysRouter); // Keys for MCP agents
  app.use('/api/price-presets', authMiddleware, pricePresetsRouter); // Price preset management
  app.use('/api/sale-queue', hybridAuthMiddleware, saleQueueRouter); // Sale queue management (supports session + API key)
  app.use('/api/subscription-queue', hybridAuthMiddleware, subscriptionQueueRouter);
  app.use('/api/automations', authMiddleware, automationsRouter); // Automation management
  app.use('/api/generation', authMiddleware, generationRouter); // Per-user ComfyUI generation control plane
  app.use('/api/comfyui', comfyuiRouter); // ComfyUI integration (uses apiKeyAuthMiddleware internally)
  app.use('/api/admin', adminRouter); // Admin routes (auth + admin role required internally)

  // Error handling
  app.use(errorHandler);

  return app;
}
