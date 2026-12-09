import { startStudioServer } from './app.js';

const port = Number(process.env.JOURNEY_STUDIO_PORT ?? 4317);
const handle = await startStudioServer({
  port,
  logger: true,
  openBrowser: process.argv.includes('--open'),
});
console.log(`Journey Studio listening on ${handle.url}`);
console.log('Press Ctrl+C to stop.');

const shutdown = async () => {
  await handle.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
