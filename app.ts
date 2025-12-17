import express from 'express';
import helmet from 'helmet';
import { oauthRouter } from './routes/oauth';
import { createLogger } from './lib/logger';

const log = createLogger('app');

export const app = express();

app.use(helmet());
app.use(express.json({ limit: '3mb' }));

app.use(oauthRouter);

app.get('/health', (_, res) => {
	log.info('Health check');
	res.json({ status: 'ok' });
});

log.info('App inicializado');
