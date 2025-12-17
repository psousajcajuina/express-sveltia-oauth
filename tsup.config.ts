import { defineConfig } from 'tsup';
import AdmZip from 'adm-zip';
import { logger } from './lib/logger';

export default defineConfig({
	entry: ['index.ts'],
	format: ['cjs'],
	target: 'node20',
	minify: true,
	bundle: true,
	noExternal: [/.*/],
	external: ['aws-sdk', 'pino-pretty'],
	outDir: 'dist',
	clean: true,
	sourcemap: false,

	async onSuccess() {
		try {
			const zip = new AdmZip();
			zip.addLocalFile('./dist/index.js');
			zip.writeZip('lambda.zip');
			logger.info('📦 lambda.zip gerado com sucesso!');
		} catch (err) {
			logger.error(`❌ Erro ao gerar zip ${err}`);
		}
	},
});
