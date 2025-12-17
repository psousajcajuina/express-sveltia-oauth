import { Router, type Request, type Response } from 'express';
import { type EnvType, env } from '../lib/env';
import { OutputHTMLContent, OutputHTMLOptions, Provider } from '../types';

/**
 * List of supported OAuth providers.
 */
const supportedProviders: readonly string[] = ['github', 'gitlab', 'bitbucket'];

/**
 * Escape the given string for safe use in a regular expression.
 * @param str - Original string.
 * @returns Escaped string.
 * @see https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Regular_expressions#escaping
 */
const escapeRegExp = (str: string): string => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Get HTTP status code based on error code.
 * @param errorCode - Error code.
 * @returns HTTP status code.
 */
const getStatusCode = (errorCode?: string): number => {
	if (!errorCode) return 200;

	const statusMap: Record<string, number> = {
		UNSUPPORTED_BACKEND: 400,
		UNSUPPORTED_DOMAIN: 400,
		MISCONFIGURED_CLIENT: 500,
		AUTH_CODE_REQUEST_FAILED: 401,
		CSRF_DETECTED: 401,
		TOKEN_REQUEST_FAILED: 500,
		MALFORMED_RESPONSE: 500,
	};

	return statusMap[errorCode] || 500;
};

/**
 * Output HTML response that communicates with the window opener.
 * @param res - Express response object.
 * @param options - Options.
 * @param env - Environment variables.
 */
const outputHTML = (res: Response, { provider = 'unknown', token, error, errorCode }: OutputHTMLOptions, env: EnvType): void => {
	const state = error ? 'error' : 'success';
	const content: OutputHTMLContent = error ? { provider, error, errorCode } : { provider, token: token! };

	// Allow disabling Secure cookie for local testing by setting INSECURE_COOKIES=1
	const insecureCookies = env.INSECURE_COOKIES === '1';
	const secureAttr = insecureCookies ? '' : '; Secure';

	const statusCode = getStatusCode(errorCode);

	const html = `
      <!doctype html><html><body><script>
        (() => {
          window.addEventListener('message', ({ data, origin }) => {
            if (data === 'authorizing:${provider}') {
              window.opener?.postMessage(
                'authorization:${provider}:${state}:${JSON.stringify(content)}',
                origin
              );
            }
          });
          window.opener?.postMessage('authorizing:${provider}', '*');
        })();
      </script></body></html>
    `;

	res
		.status(statusCode)
		.header('Content-Type', 'text/html;charset=UTF-8')
		.header('Set-Cookie', `csrf-token=deleted; HttpOnly; Max-Age=0; Path=/; SameSite=Lax${secureAttr}`)
		.send(html);
};

/**
 * Handle the `auth` method, which is the first request in the authorization flow.
 * @param req - Express request object.
 * @param res - Express response object.
 */
const handleAuth = async (req: Request, res: Response): Promise<void> => {
	const provider = req.query.provider as string | undefined;
	const domain = req.query.site_id as string | undefined;
	const origin = `${req.protocol}://${req.get('host')}`;

	const reqProvider: Provider = supportedProviders.includes(provider ?? '') ? (provider as Provider) : 'unknown';

	if (!provider || !supportedProviders.includes(provider)) {
		return outputHTML(
			res,
			{
				error: 'Your Git backend is not supported by the authenticator.',
				errorCode: 'UNSUPPORTED_BACKEND',
			},
			env,
		);
	}

	const {
		ALLOWED_DOMAINS,
		GITHUB_CLIENT_ID,
		GITHUB_CLIENT_SECRET,
		GITHUB_HOSTNAME = 'github.com',
		GITLAB_CLIENT_ID,
		GITLAB_CLIENT_SECRET,
		GITLAB_HOSTNAME = 'gitlab.com',
		//@ts-expect-error because it's a TODO feature
		_BITBUCKET_CLIENT_ID,
		//@ts-expect-error because it's a TODO feature
		_BITBUCKET_CLIENT_SECRET,
		//@ts-expect-error because it's a TODO feature
		_BITBUCKET_HOSTNAME = 'bitbucket.com',
	} = env;

	// Check if the domain is whitelisted
	if (
		ALLOWED_DOMAINS &&
		!ALLOWED_DOMAINS.split(/,/).some((str) =>
			// Escape the input, then replace a wildcard for regex
			(domain ?? '').match(new RegExp(`^${escapeRegExp(str.trim()).replace('\\*', '.+')}$`)),
		)
	) {
		return outputHTML(
			res,
			{
				provider: reqProvider,
				error: 'Your domain is not allowed to use the authenticator.',
				errorCode: 'UNSUPPORTED_DOMAIN',
			},
			env,
		);
	}

	// Generate a random string for CSRF protection
	const csrfToken = crypto.randomUUID().replaceAll('-', '');
	const cookieProvider = supportedProviders.includes(provider) ? provider : 'unknown';
	let authURL = '';

	// GitHub
	if (provider === 'github') {
		if (!GITHUB_CLIENT_ID || !GITHUB_CLIENT_SECRET) {
			return outputHTML(
				res,
				{
					provider: reqProvider,
					error: 'OAuth app client ID or secret is not configured.',
					errorCode: 'MISCONFIGURED_CLIENT',
				},
				env,
			);
		}

		const params = new URLSearchParams({
			client_id: GITHUB_CLIENT_ID,
			scope: 'repo,user',
			state: csrfToken,
		});

		authURL = `https://${GITHUB_HOSTNAME}/login/oauth/authorize?${params.toString()}`;
	}

	// GitLab
	if (provider === 'gitlab') {
		if (!GITLAB_CLIENT_ID || !GITLAB_CLIENT_SECRET) {
			return outputHTML(
				res,
				{
					provider: reqProvider,
					error: 'OAuth app client ID or secret is not configured.',
					errorCode: 'MISCONFIGURED_CLIENT',
				},
				env,
			);
		}

		const params = new URLSearchParams({
			client_id: GITLAB_CLIENT_ID,
			redirect_uri: `${origin}/callback`,
			response_type: 'code',
			scope: 'api',
			state: csrfToken,
		});

		authURL = `https://${GITLAB_HOSTNAME}/oauth/authorize?${params.toString()}`;
	}

	// bitbucket
	if (provider === 'bitbucket') {
		return outputHTML(
			res,
			{
				provider: reqProvider,
				error: 'Bitbucket OAuth is not yet supported.',
				errorCode: 'UNSUPPORTED_BACKEND',
			},
			env,
		);
	}

	// Redirect to the authorization server
	res
		.status(302)
		.header('Location', authURL)
		.header('Set-Cookie', `csrf-token=${cookieProvider}_${csrfToken}; HttpOnly; Path=/; Max-Age=600; SameSite=Lax; Secure`)
		.send();
};

/**
 * Handle the `callback` method, which is the second request in the authorization flow.
 * @param req - Express request object.
 * @param res - Express response object.
 */
const handleCallback = async (req: Request, res: Response): Promise<void> => {
	const code = req.query.code as string | undefined;
	const state = req.query.state as string | undefined;
	const origin = `${req.protocol}://${req.get('host')}`;

	const cookieMatch = req.headers.cookie?.match(/\bcsrf-token=([a-z-]+?)_([0-9a-f]{32})\b/);
	const provider = cookieMatch?.[1];
	const csrfToken = cookieMatch?.[2];

	const cookieProvider: Provider = supportedProviders.includes(provider ?? '') ? (provider as Provider) : 'unknown';

	if (!provider || !supportedProviders.includes(provider)) {
		return outputHTML(
			res,
			{
				error: 'Your Git backend is not supported by the authenticator.',
				errorCode: 'UNSUPPORTED_BACKEND',
			},
			env,
		);
	}

	if (!code || !state) {
		return outputHTML(
			res,
			{
				provider: cookieProvider,
				error: 'Failed to receive an authorization code. Please try again later.',
				errorCode: 'AUTH_CODE_REQUEST_FAILED',
			},
			env,
		);
	}

	if (!csrfToken || state !== csrfToken) {
		return outputHTML(
			res,
			{
				provider: cookieProvider,
				error: 'Potential CSRF attack detected. Authentication flow aborted.',
				errorCode: 'CSRF_DETECTED',
			},
			env,
		);
	}

	const {
		GITHUB_CLIENT_ID,
		GITHUB_CLIENT_SECRET,
		GITHUB_HOSTNAME = 'github.com',
		GITLAB_CLIENT_ID,
		GITLAB_CLIENT_SECRET,
		GITLAB_HOSTNAME = 'gitlab.com',
		//@ts-expect-error because it's a TODO feature
		_BITBUCKET_CLIENT_ID,
		//@ts-expect-error because it's a TODO feature
		_BITBUCKET_CLIENT_SECRET,
		//@ts-expect-error because it's a TODO feature
		_BITBUCKET_HOSTNAME = 'bitbucket.com',
	} = env;

	let tokenURL = '';
	let requestBody: Record<string, string> = {};

	// GitHub
	if (provider === 'github') {
		if (!GITHUB_CLIENT_ID || !GITHUB_CLIENT_SECRET) {
			return outputHTML(
				res,
				{
					provider: cookieProvider,
					error: 'OAuth app client ID or secret is not configured.',
					errorCode: 'MISCONFIGURED_CLIENT',
				},
				env,
			);
		}

		tokenURL = `https://${GITHUB_HOSTNAME}/login/oauth/access_token`;
		requestBody = {
			code,
			client_id: GITHUB_CLIENT_ID,
			client_secret: GITHUB_CLIENT_SECRET,
		};
	}

	if (provider === 'gitlab') {
		if (!GITLAB_CLIENT_ID || !GITLAB_CLIENT_SECRET) {
			return outputHTML(
				res,
				{
					provider: cookieProvider,
					error: 'OAuth app client ID or secret is not configured.',
					errorCode: 'MISCONFIGURED_CLIENT',
				},
				env,
			);
		}

		tokenURL = `https://${GITLAB_HOSTNAME}/oauth/token`;
		requestBody = {
			code,
			client_id: GITLAB_CLIENT_ID,
			client_secret: GITLAB_CLIENT_SECRET,
			grant_type: 'authorization_code',
			redirect_uri: `${origin}/callback`,
		};
	}

	if (provider === 'bitbucket') {
		return outputHTML(
			res,
			{
				provider: cookieProvider,
				error: 'Bitbucket OAuth is not yet supported.',
				errorCode: 'UNSUPPORTED_BACKEND',
			},
			env,
		);
	}

	let response: globalThis.Response | undefined;
	let token = '';
	let error = '';

	try {
		response = await fetch(tokenURL, {
			method: 'POST',
			headers: {
				Accept: 'application/json',
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(requestBody),
		});
	} catch {
		//
	}

	if (!response) {
		return outputHTML(
			res,
			{
				provider: cookieProvider,
				error: 'Failed to request an access token. Please try again later.',
				errorCode: 'TOKEN_REQUEST_FAILED',
			},
			env,
		);
	}

	try {
		const data = (await response.json()) as {
			access_token?: string;
			error?: string;
		};
		token = data.access_token ?? '';
		error = data.error ?? '';
	} catch {
		return outputHTML(
			res,
			{
				provider: cookieProvider,
				error: 'Server responded with malformed data. Please try again later.',
				errorCode: 'MALFORMED_RESPONSE',
			},
			env,
		);
	}

	return outputHTML(res, { provider: cookieProvider, token, error }, env);
};

// Create router
export const oauthRouter = Router();

// Auth routes (all aliases point to the same handler)
oauthRouter.get('/auth', handleAuth);
oauthRouter.get('/oauth/authorize', handleAuth);
oauthRouter.get('/oauth/auth', handleAuth);

// Callback routes (all aliases point to the same handler)
oauthRouter.get('/callback', handleCallback);
oauthRouter.get('/oauth/redirect', handleCallback);
