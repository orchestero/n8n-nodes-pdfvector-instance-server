// This node runs inside customers' n8n instances and must not send telemetry anywhere: no error reporting or
// analytics SDK, no request to any host other than the PDF Vector instance the user configured. PDF Vector
// observes this traffic server-side through the `x-pdfvector-source: n8n` header (instance api_usage.source).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const root = new URL('..', import.meta.url).pathname;
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

const telemetryPackage =
	/(^|\/)(@sentry|sentry|posthog|mixpanel|@segment|analytics-node|@datadog|dd-trace|bugsnag|@bugsnag|rollbar|newrelic|@orchestero\/watch|@opentelemetry)/i;
const telemetryHost =
	/sentry\.io|ingest\.sentry|posthog\.com|i\.posthog|mixpanel\.com|segment\.(io|com)|datadoghq|bugsnag\.com|rollbar\.com|nr-data\.net|watch-in\.orchestero\.com/i;

function filesUnder(dir) {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? filesUnder(path) : [path];
	});
}

function executeContext(params, requests) {
	return {
		getInputData: () => [{ json: {} }],
		getCredentials: async () => ({
			apiKey: 'pdfvector_test_key',
			domain: 'acme.instance.example.test/',
		}),
		getNodeParameter: (name, _i, fallback) => (name in params ? params[name] : fallback),
		getNode: () => ({
			name: 'PDF Vector V2',
			type: 'n8n-nodes-pdfvector-instance-server.pdfVectorV2',
		}),
		continueOnFail: () => false,
		helpers: {
			httpRequest: async (options) => {
				requests.push(options);
				return { statusCode: 200, body: { markdown: '# ok' } };
			},
			returnJsonArray: (data) => (Array.isArray(data) ? data : [data]).map((json) => ({ json })),
			constructExecutionMetaData: (items) => items,
		},
	};
}

test('ships no runtime dependency and no telemetry SDK', () => {
	assert.deepEqual(Object.keys(pkg.dependencies ?? {}), []);
	const all = [
		...Object.keys(pkg.devDependencies ?? {}),
		...Object.keys(pkg.peerDependencies ?? {}),
		...Object.keys(pkg.optionalDependencies ?? {}),
	];
	assert.deepEqual(
		all.filter((name) => telemetryPackage.test(name)),
		[],
	);
});

test('built output references no telemetry host or SDK', () => {
	const shipped = filesUnder(join(root, 'dist')).filter((file) => /\.(js|json)$/.test(file));
	assert.ok(shipped.length > 0, 'run npm run build first');
	for (const file of shipped) {
		const text = readFileSync(file, 'utf8');
		assert.doesNotMatch(text, telemetryHost, file);
		assert.doesNotMatch(text, /require\(["'](@sentry|posthog|mixpanel|@orchestero\/watch)/, file);
	}
});

test('credential test request carries x-pdfvector-source: n8n', () => {
	const { PdfVectorApi } = require('../dist/credentials/PdfVectorApi.credentials.js');
	assert.equal(new PdfVectorApi().authenticate.properties.headers['x-pdfvector-source'], 'n8n');
});

test('execute calls only the configured instance, tagged x-pdfvector-source: n8n', async () => {
	const { PdfVectorV2 } = require('../dist/nodes/PdfVectorV2/PdfVectorV2.node.js');
	const requests = [];
	const ctx = executeContext(
		{ operation: 'parse', inputSource: 'url', url: 'https://example.test/a.pdf', model: 'auto' },
		requests,
	);
	const [out] = await new PdfVectorV2().execute.call(ctx);
	assert.equal(out.length, 1);
	assert.equal(requests.length, 1);
	assert.equal(requests[0].url, 'https://acme.instance.example.test/api/document/parse');
	assert.equal(requests[0].headers['x-pdfvector-source'], 'n8n');
});
