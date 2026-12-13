import { existsSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import path from 'node:path';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { Server } from 'socket.io';
import type { Config } from './config';
import type { Logger } from './logger';
import { registerSocketHandlers, type ChatIoServer } from './socket';
import type { MessageStore } from './store';
import { attachXmpp } from './xmpp'; //xmpp

export interface ChatServer {
  httpServer: HttpServer;
  io: ChatIoServer;
  /** Starts listening (use port 0 for a random free port) and resolves with the bound port. */
  listen(port: number): Promise<number>;
  close(): Promise<void>;
}

interface Deps {
  config: Config;
  logger: Logger;
  store: MessageStore;
}

export function createChatServer({ config, logger, store }: Deps): ChatServer {
  const origins = config.CORS_ORIGIN.split(',').map((o) => o.trim());

  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: origins }));
  app.use(express.json({ limit: '10kb' }));

  app.get('/api/health', async (_req, res) => {
    try {
      await store.ping();
      res.json({ status: 'ok', uptime: Math.round(process.uptime()) });
    } catch (err) {
      logger.error({ err }, 'health check failed');
      res.status(503).json({ status: 'degraded' });
    }
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  // Production: serve the built single-page app from the same origin as the API.
  if (config.CLIENT_DIST && existsSync(config.CLIENT_DIST)) {
    const dist = path.resolve(config.CLIENT_DIST);
    app.use(express.static(dist));
    app.use((req, res, next) => {
      if (req.method !== 'GET') {
        next();
        return;
      }
      res.sendFile(path.join(dist, 'index.html'));
    });
  }

  // Express identifies error handlers by their four-argument signature.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    logger.error({ err }, 'unhandled request error');
    res.status(500).json({ error: 'Internal server error' });
  });

  const httpServer = createServer(app);
  const io: ChatIoServer = new Server(httpServer, {
    cors: { origin: origins },
  });
  registerSocketHandlers(io, store, logger);
  const closeXmpp = attachXmpp(httpServer, io, store, logger); //xmpp

  return {
    httpServer,
    io,
    listen: (port) =>
      new Promise((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(port, () => {
          httpServer.off('error', reject);
          const address = httpServer.address();
          resolve(typeof address === 'object' && address ? address.port : port);
        });
      }),
    close: async () => {
      closeXmpp(); //xmpp
      // io.close() also closes the underlying HTTP server and disconnects all sockets.
      await new Promise<void>((resolve) => {
        void io.close(() => resolve());
      });
    },
  };
}
