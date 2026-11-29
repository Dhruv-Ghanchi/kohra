import { createServer } from 'node:http';
import { createApp } from './server/app.js';

const port = Number(process.env.PORT) || 8080;
const server = createServer(createApp());
server.listen(port, () => console.log(`Kohra running on http://localhost:${port}`));

for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => server.close(() => process.exit(0)));
