import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensureAppDirs, loadConfig } from './core/config.js';
import { collectDiagnostics } from './core/doctor.js';
import { EventBus } from './core/event_bus.js';
import { Logger } from './core/logger.js';
import { Store } from './core/store.js';
import { StreamManager } from './stream/manager.js';
import { createServer } from './api/server.js';

function parseArgs(argv) {
  const args = { doctor: false, host: null, port: null, lan: false, config: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--doctor') args.doctor = true;
    else if (a === '--lan') args.lan = true;
    else if (a === '--host' && argv[i + 1]) args.host = argv[++i];
    else if (a === '--port' && argv[i + 1]) args.port = Number(argv[++i]);
    else if (a === '--config' && argv[i + 1]) args.config = argv[++i];
  }
  return args;
}

export async function startApp(options = {}) {
  const rootDir = options.rootDir || process.cwd();
  const overrides = {};
  if (options.host) overrides.host = options.host;
  if (options.port !== undefined && options.port !== null) overrides.port = options.port;
  if (options.lan) {
    overrides.allowLan = true;
    overrides.host = '0.0.0.0';
  }

  const cfg = loadConfig({ rootDir, configPath: options.config || null, overrides });
  ensureAppDirs(cfg);

  const eventBus = new EventBus();
  const logger = new Logger({ logFile: path.join(cfg.logsDir, 'nexus-live.log'), eventBus });
  const store = new Store(path.join(cfg.dataDir, 'nexus-live.db'));

  if (options.doctor) {
    const report = await collectDiagnostics(cfg, store);
    store.close();
    return { mode: 'doctor', report };
  }

  const interrupted = store.resetActiveStatesOnStartup();
  if (interrupted > 0) {
    logger.warn(`Đã đánh dấu ${interrupted} luồng bị ngắt trước khi server khởi động lại.`);
  }

  const manager = new StreamManager({ cfg, store, eventBus, logger });
  manager.startScheduler();

  const { server } = createServer({ cfg, store, manager, eventBus, logger });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, cfg.host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : cfg.port;

  const stop = async () => {
    logger.info('Đang tắt Nexus Live an toàn...');
    manager.stopScheduler();
    await manager.stopAll();
    await new Promise((resolve) => server.close(() => resolve()));
    store.close();
  };

  return {
    mode: 'server',
    cfg: { ...cfg, port: actualPort },
    url: `http://${cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host}:${actualPort}`,
    store,
    manager,
    server,
    stop,
  };
}

const isMain = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const cli = parseArgs(process.argv.slice(2));
  process.on('unhandledRejection', (reason) => {
    console.error('[Nexus Live unhandledRejection]', reason);
  });

  startApp(cli)
    .then((app) => {
      if (app.mode === 'doctor') {
        console.log(JSON.stringify(app.report, null, 2));
        process.exit(0);
      }
      if (app.cfg.host === '0.0.0.0') {
        console.warn('[CẢNH BÁO BẢO MẬT] Đang mở truy cập LAN (0.0.0.0). Chỉ dùng trên mạng tin cậy!');
      }
      console.log(`Nexus Live v1.1.0 đang chạy tại ${app.url}`);
      console.log(`Database: ${app.store.health().mode} | Max Concurrent Streams: ${app.cfg.maxConcurrentStreams}`);

      const shutdown = async () => {
        await app.stop();
        process.exit(0);
      };
      process.once('SIGINT', shutdown);
      process.once('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error(`Lỗi khởi động Nexus Live: ${err.message}`);
      process.exit(1);
    });
}
