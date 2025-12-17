type Provider = 'github' | 'gitlab' | 'bitbucket' | 'unknown';

interface OutputHTMLContentSuccess {
	provider: Provider;
	token: string;
}

interface OutputHTMLContentError {
	provider: Provider;
	error: string;
	errorCode?: string;
}

type OutputHTMLContent = OutputHTMLContentSuccess | OutputHTMLContentError;

interface OutputHTMLOptions {
	provider?: Provider;
	token?: string;
	error?: string;
	errorCode?: string;
}

export { Provider, OutputHTMLContent, OutputHTMLOptions };
