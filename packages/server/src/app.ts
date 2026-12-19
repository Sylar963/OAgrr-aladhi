import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import compress from '@fastify/compress';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import { bootstrapAdapters, disposeAdapters } from './adapters.js';
import { disposeChainWarmup, warmupChainRuntimes } from './chain-warmup.js';
import { disposeFundedSettlementJob, startFundedSettlementJob } from './funded-settlement-job.js';
import {
  bindAssistantMarketData,
  disposePortfolioAssistantServices,
  startAssistantMcpFromEnv,
  startPortfolioAssistantFeedbackFlush,
  startPortfolioAssistantMemoryDistillation,
  startPortfolioAssistantRetentionCleanup,
} from './portfolio-assistant-services.js';
import { disposePortfolioServices, setPortfolioExitBookRuntime } from './portfolio-services.js';
import { thalexPositionStore } from './thalex-position-store.js';
import { disposeThesisServices } from './thesis-services.js';
import { registerRoutes } from './routes/index.js';
import { disposeSocialServices, startSocialServices } from './social-services.js';
import { disposeRuntimeMetrics, startRuntimeMetrics } from './runtime-metrics.js';
import {
  blockFlowService,
  bootstrapServices,
  dealerBookService,
  disposeServiceStores,
  dvolService,
  exposureRecorder,
  volHeatmapRuntime,
  orderBookRuntime,
  publicDepthRuntime,
  flowService,
  flowOiRecorder,
  flowOiStore,
  gexWallStore,
  breakEvenStore,
  newsArchive,
  indexPriceService,
  ivHistoryService,
  ivHistoryStore,
  venueIvHistoryStore,
  markHistoryBuffer,
  spotCandleService,
  aggregatedSpotRuntime,
  spotService,
  shortStraddleSnapshotStore,
  tradeStore,
} from './services.js';
import { paperWriteGateHealth } from './paper-write-gate.js';
import { paperTradeMarkStore } from './paper-trade-follow-services.js';
import { paperTradingStore, venueCredentialsStore } from './trading-services.js';
import { cipherFromEnv } from './venue-credential-cipher.js';
import { allowedOrigins, reportOnlyCsp, trustedProxies } from './security-configuration.js';

export const SERVER_BOOT_TIME = Date.now();

interface WebEntryAssets {
  entryJs: string | null;
  entryCss: string | null;
}

function readWebEntryAssets(webDist: string): WebEntryAssets {
  try {
    const indexHtml = readFileSync(resolve(webDist, 'index.html'), 'utf-8');
    const jsMatch = indexHtml.match(/<script[^>]+src="([^"]*\/assets\/index-[^"]+\.js)"/i);
    const cssMatch = indexHtml.match(
      /<link[^>]+rel="stylesheet"[^>]+href="([^"]*\/assets\/index-[^"]+\.css)"/i,
    );
    return {
      entryJs: jsMatch?.[1]?.replace(/^\//, '') ?? null,
      entryCss: cssMatch?.[1]?.replace(/^\//, '') ?? null,
    };
  } catch {
    return { entryJs: null, entryCss: null };
  }
}

export const SERVER_VERSION = (() => {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const pkgPath = resolve(here, '../package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

let ready = false;
let shuttingDown = false;

export function isReady() {
  return ready && !shuttingDown;
}

export function isShuttingDown() {
  return shuttingDown;
}

export function startShutdown() {
  shuttingDown = true;
  ready = false;
}

const isDev = process.env['NODE_ENV'] !== 'production';

export function validateProductionAuthConfiguration(env: NodeJS.ProcessEnv): void {
  if (env['NODE_ENV'] !== 'production') return;
  const missing = ['DATABASE_URL', 'CLERK_JWKS_URL'].filter((key) => !env[key]);
  const privateAdaptersEnabled =
    env['PRIVATE_VENUE_ADAPTERS_ENABLED'] === '1' ||
    env['PRIVATE_VENUE_ADAPTERS_ENABLED'] === 'true';
  const encryptionKey = env['VENUE_CREDENTIALS_ENCRYPTION_KEY'];
  if (privateAdaptersEnabled && !encryptionKey) {
    missing.push('VENUE_CREDENTIALS_ENCRYPTION_KEY');
  }
  if (privateAdaptersEnabled && encryptionKey) {
    cipherFromEnv(env);
  }
  if (missing.length > 0) {
    throw new Error(`Missing production authentication configuration: ${missing.join(', ')}`);
  }
}

export async function buildApp(): Promise<FastifyInstance> {
  validateProductionAuthConfiguration(process.env);
  shuttingDown = false;
  ready = false;

  const app = Fastify({
    trustProxy: trustedProxies(process.env),
    logger: {
      serializers: {
        req: (request) => ({
          method: request.method,
          url: request.url.split('?')[0] ?? '/',
          remoteAddress: request.ip,
        }),
      },
      ...(isDev
        ? {
            transport: {
              target: 'pino-pretty',
              options: { translateTime: 'HH:MM:ss Z', ignore: 'pid,hostname' },
            },
          }
        : {}),
    },
  });

  const origins = allowedOrigins(process.env);
  await app.register(cors, {
    origin: origins,
    credentials: false,
  });
  // gzip/deflate JSON responses; small payloads (<1KB) skip compression to
  // avoid CPU overhead on health/ready probes.
  await app.register(compress, { global: true, threshold: 1024 });
  await app.register(websocket, {
    options: {
      maxPayload: 64 * 1024,
      // Compress outbound WS frames. Snapshot/delta JSON compresses ~80%.
      perMessageDeflate: {
        zlibDeflateOptions: { level: 3 },
        threshold: 1024,
      },
    },
  });

  await app.register(helmet, {
    contentSecurityPolicy: reportOnlyCsp,
    crossOriginResourcePolicy: false,
    crossOriginEmbedderPolicy: false,
  });
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header(
      'Content-Security-Policy',
      "object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
    );
    return payload;
  });
  await app.register(rateLimit, { global: true, max: 600, timeWindow: '1 minute' });
  app.addHook('onRequest', async (request, reply) => {
    if (request.headers.upgrade?.toLowerCase() === 'websocket') {
      const origin = request.headers.origin;
      if (origin && !origins.includes(origin)) {
        return reply.code(403).send({ error: 'origin_not_allowed' });
      }
    }
  });

  setPortfolioExitBookRuntime(orderBookRuntime);
  // The anonymous book socket is refused once this IP is at Thalex's unauthenticated cap;
  // it logs in with the user's own mainnet portfolio key while that session is live.
  const bookRuntime = orderBookRuntime;
  const unsubscribeBookAuth =
    bookRuntime == null
      ? () => {}
      : thalexPositionStore.subscribeMainnetKeys(() =>
          bookRuntime.setAuth(thalexPositionStore.mainnetBookAuth()),
        );
  registerRoutes(app);
  startRuntimeMetrics(app.log);
  startPortfolioAssistantRetentionCleanup(app.log);
  startPortfolioAssistantMemoryDistillation(app.log);
  startPortfolioAssistantFeedbackFlush();
  startSocialServices();
  bindAssistantMarketData(app);
  app.addHook('onListen', async () => {
    app.log.info({ paperWrites: paperWriteGateHealth() }, 'paper write gate configured');
    await startAssistantMcpFromEnv(app.log);
  });

  // Tracked so onClose can await any in-flight bootstrap before disposing —
  // otherwise SIGTERM arriving mid-bootstrap would start runtimes that nobody
  // shuts down, leaving WS reconnect loops alive until forceExitTimer fires.
  let bootstrap: Promise<void> = Promise.resolve();

  app.addHook('onClose', async () => {
    // Wait for bootstrap to finish (or fail) so all runtimes that will ever
    // exist are visible before we dispose them.
    await bootstrap.catch(() => {});
    // Stop the dealer-book timer before its flow dependencies so no new tick
    // can start (and read flow/block-flow) during the rest of teardown.
    await publicDepthRuntime.dispose();
    await dealerBookService.dispose();
    // Stop runtimes first: dispose() flips shouldReconnect=false, clears
    // timers, and closes sockets. If we did this after disposeAdapters(),
    // the runtimes' ws.on('close') handlers would reschedule reconnects.
    flowService.dispose();
    blockFlowService.dispose();
    spotService.dispose();
    spotCandleService.dispose();
    aggregatedSpotRuntime.dispose();
    dvolService.dispose();
    await exposureRecorder?.dispose();
    await volHeatmapRuntime?.dispose();
    unsubscribeBookAuth();
    await orderBookRuntime?.dispose();
    indexPriceService.dispose();
    ivHistoryService.dispose();
    await shortStraddleSnapshotStore?.dispose();
    disposeFundedSettlementJob();
    await disposeChainWarmup();
    await disposePortfolioAssistantServices();
    await disposeThesisServices();
    await disposePortfolioServices();
    await disposeSocialServices();
    await disposeAdapters(app.log);
    await disposeServiceStores();
    await ivHistoryStore.dispose();
    await gexWallStore.dispose();
    await breakEvenStore.dispose();
    await newsArchive.dispose();
    await venueIvHistoryStore.dispose();
    await tradeStore.dispose();
    await venueCredentialsStore.dispose();
    await paperTradeMarkStore.dispose();
    await paperTradingStore.dispose();
    disposeRuntimeMetrics();
  });

  // Serve the built web SPA in production (single-service deploy)
  const here = dirname(fileURLToPath(import.meta.url));
  const webDist = resolve(here, '../../web/dist');
  if (!isDev && existsSync(webDist)) {
    const webEntryAssets = readWebEntryAssets(webDist);

    app.addHook('onSend', async (req, reply, payload) => {
      if (
        req.url === '/' ||
        req.url.endsWith('.html') ||
        req.url === '/sw.js' ||
        req.url === '/manifest.json'
      ) {
        reply.header('Cache-Control', 'no-store, no-cache, must-revalidate');
      }
      return payload;
    });

    await app.register(fastifyStatic, {
      root: webDist,
      wildcard: false,
    });

    app.setNotFoundHandler((req, reply) => {
      if (
        req.url.startsWith('/assets/index-') &&
        req.url.endsWith('.js') &&
        webEntryAssets.entryJs
      ) {
        return reply.type('application/javascript; charset=utf-8').sendFile(webEntryAssets.entryJs);
      }
      if (
        req.url.startsWith('/assets/index-') &&
        req.url.endsWith('.css') &&
        webEntryAssets.entryCss
      ) {
        return reply.type('text/css; charset=utf-8').sendFile(webEntryAssets.entryCss);
      }
      if (req.url.startsWith('/assets/')) {
        return reply.status(404).send({ error: 'asset_not_found' });
      }
      return reply.sendFile('index.html');
    });
  }

  bootstrap = bootstrapAdapters(app.log, {
    flowOiRecorder,
    writeFlowOiBatch: (ticks) => flowOiStore.appendBatch(ticks),
    markHistoryBuffer,
    tradeRuntime: flowService,
  }).then(async () => {
    if (shuttingDown) return;
    ready = true;
    try {
      await bootstrapServices(app.log);
    } catch (err: unknown) {
      app.log.warn({ err: String(err) }, 'services bootstrap failed');
    }
    if (shuttingDown) return;
    try {
      await warmupChainRuntimes(app.log);
    } catch (err: unknown) {
      app.log.warn({ err: String(err) }, 'chain warmup failed');
    }
    try {
      startFundedSettlementJob(app.log);
    } catch (err: unknown) {
      app.log.warn({ err: String(err) }, 'funded settlement job start failed');
    }
  });

  return app;
}
