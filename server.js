import { createApp } from './lib/app.js';

const port = Number(process.env.PORT) || 3000;
const app = await createApp();
const server = app.listen(port, '0.0.0.0', () => {
  console.log(`Blake nutrition listening on http://127.0.0.1:${port} (storage: ${app.locals.storage})`);
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use.`);
    process.exit(1);
  }
  throw error;
});
