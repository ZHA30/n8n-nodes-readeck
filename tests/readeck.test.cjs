const assert = require('node:assert/strict');
const { test } = require('node:test');
const { Readeck } = require('../dist/nodes/Readeck/Readeck.node.js');
const { ReadeckApi } = require('../dist/credentials/ReadeckApi.credentials.js');
const { NodeApiError, NodeOperationError } = require('n8n-workflow');

function setup(
	parameters,
	respond,
	count = 1,
	continueOnFail = false,
	url = 'https://example.com/reader/api/',
) {
	const requests = [];
	const context = {
		getInputData: () => Array.from({ length: count }, () => ({ json: {} })),
		getNodeParameter(name, index, fallback) {
			const values = Array.isArray(parameters) ? parameters[index] : parameters;
			return Object.hasOwn(values, name) ? values[name] : fallback;
		},
		getNode: () => ({
			name: 'Readeck',
			type: 'readeck',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		getCredentials: async () => ({ url }),
		continueOnFail: () => continueOnFail,
		helpers: {
			async httpRequestWithAuthentication(credential, options) {
				assert.equal(credential, 'readeckApi');
				assert.equal(this, context);
				assert.equal(options.baseURL, 'https://example.com/reader/api');
				requests.push(options);
				return {
					statusCode: 200,
					headers: {},
					body: {},
					...(await respond(options, requests.length)),
				};
			},
			async prepareBinaryData(buffer, fileName, mimeType) {
				assert.ok(Buffer.isBuffer(buffer));
				return { data: buffer.toString('base64'), fileName, mimeType };
			},
			async getBinaryDataBuffer(index, field) {
				assert.equal(index, 0);
				assert.equal(field, 'data');
				return Buffer.from([0, 255, 13, 10]);
			},
		},
	};
	return { requests, run: () => new Readeck().execute.call(context) };
}

test('sync download preserves multipart metadata and bytes', async () => {
	const contentType = 'multipart/mixed; boundary="sync"';
	const { requests, run } = setup(
		{
			resource: 'bookmark',
			operation: 'syncDownload',
			syncBinary: 'data',
			syncOptions: { id: 'one,two', withJson: true },
		},
		() => ({ body: Buffer.from('--sync--\r\n'), headers: { 'content-type': contentType } }),
	);
	const [[item]] = await run();
	assert.equal(requests[0].url, '/bookmarks/sync');
	assert.deepEqual(requests[0].body, { id: ['one', 'two'], with_json: true });
	assert.equal(item.json.contentType, contentType);
	assert.equal(Buffer.from(item.binary.data.data, 'base64').toString(), '--sync--\r\n');
});

test('file import uploads binary bytes and returns an ID for status polling', async () => {
	const trackId = '123456789abcdefghijk';
	const location = `/reader/api/bookmarks/import/${trackId}`;
	const { requests, run } = setup(
		[
			{
				resource: 'bookmark',
				operation: 'import',
				source: 'pocket-file',
				importBinary: 'data',
				importOptions: { ignoreDuplicates: false },
			},
			{ resource: 'bookmark', operation: 'importStatus', trackId },
		],
		(_request, number) =>
			number === 1 ? { headers: { location } } : { body: { scheduled: true } },
		2,
	);
	const [items] = await run();
	assert.equal(requests[0].url, '/bookmarks/import/pocket-file');
	assert.match(requests[0].headers['Content-Type'], /^multipart\/form-data; boundary=/);
	assert.ok(requests[0].body.includes(Buffer.from([0, 255, 13, 10])));
	assert.match(requests[0].body.toString(), /name="ignore_duplicates"\r\n\r\nfalse/);
	assert.deepEqual(items[0].json, { trackId, location });
	assert.equal(requests[1].url, `/bookmarks/import/${trackId}`);
	assert.deepEqual(items[1].json, { scheduled: true });
});

test('Cookbook lists URLs and extracts a URL or supplied HTML', async () => {
	const url = 'https://example.org/article';
	const html = '<article>Example</article>';
	const { requests, run } = setup(
		[
			{ resource: 'cookbook', operation: 'listUrls' },
			{ resource: 'cookbook', operation: 'extract', url, responseFormat: 'json' },
			{ resource: 'cookbook', operation: 'extract', url, html, responseFormat: 'html' },
		],
		(_request, number) =>
			number === 3
				? { body: html, headers: { 'content-type': 'text/html; charset=utf-8' } }
				: { body: { url } },
		3,
	);
	const [items] = await run();
	assert.deepEqual(
		requests.map((request) => [request.method, request.url]),
		[
			['GET', '/cookbook/urls'],
			['GET', '/cookbook/extract'],
			['POST', '/cookbook/extract'],
		],
	);
	assert.deepEqual(requests[1].qs, { url });
	assert.deepEqual(requests[2].body, { url, html });
	assert.equal(requests[2].headers.Accept, 'text/html');
	assert.deepEqual(items[2], { json: { url, content: html }, pairedItem: { item: 2 } });
});

test('bulk Markdown export forwards filters and returns a ZIP file', async () => {
	const { requests, run } = setup(
		{
			resource: 'bookmark',
			operation: 'exportMany',
			format: 'md.zip',
			binaryProperty: 'file',
			filters: { sort: 'random', seed: 0, isArchived: false },
		},
		() => ({ body: Buffer.from('zip'), headers: { 'content-type': 'application/zip' } }),
	);
	const [[item]] = await run();
	assert.equal(requests[0].url, '/bookmarks/export.md.zip');
	assert.deepEqual(requests[0].qs, { sort: 'random', seed: 0, is_archived: false });
	assert.equal(item.binary.file.fileName, 'bookmarks.md.zip');
	assert.equal(item.binary.file.mimeType, 'application/zip');
});

test('credential protects token, injects bearer authentication and tests profile', () => {
	const credential = new ReadeckApi();
	assert.equal(credential.properties.find((p) => p.name === 'token').typeOptions.password, true);
	assert.equal(
		credential.authenticate.properties.headers.Authorization,
		'=Bearer {{$credentials.token}}',
	);
	assert.equal(credential.test.request.url, '/profile');
});

test('get many paginates, keeps label filter strings, stops at total, and links items', async () => {
	const { requests, run } = setup(
		{
			resource: 'bookmark',
			operation: 'getMany',
			returnAll: true,
			filters: { labels: 'one, two', isMarked: false, readStatus: ['unread', 'reading'] },
		},
		(request, page) => ({
			body: Array.from({ length: page === 1 ? 100 : 3 }, (_, i) => ({ id: request.qs.offset + i })),
			headers: { 'total-count': '103' },
		}),
	);
	const [items] = await run();
	assert.equal(items.length, 103);
	assert.deepEqual(
		requests.map((r) => r.qs.offset),
		[0, 100],
	);
	assert.equal(requests[0].qs.labels, 'one, two');
	assert.equal(requests[0].qs.is_marked, false);
	assert.deepEqual(requests[0].qs.read_status, ['unread', 'reading']);
	assert.ok(items.every((item) => item.pairedItem.item === 0));
});

test('limit bounds the total across pages and empty pages stop', async () => {
	const { run, requests } = setup(
		{ resource: 'collection', operation: 'getMany', returnAll: false, limit: 102 },
		(r) => ({ body: Array.from({ length: r.qs.limit }, (_, id) => ({ id })) }),
	);
	assert.equal((await run())[0].length, 102);
	assert.deepEqual(
		requests.map((r) => r.qs.limit),
		[100, 2],
	);
	const empty = setup({ resource: 'bookmark', operation: 'getMany', returnAll: true }, () => ({
		body: [],
	}));
	assert.deepEqual(await empty.run(), [[]]);
	assert.equal(empty.requests.length, 1);
});

test('update sends only selected fields, preserving false, zero, clearing and per-item values', async () => {
	const parameters = [
		{
			resource: 'bookmark',
			operation: 'update',
			bookmarkId: 'a/b',
			updateFields: { isMarked: false, readProgress: 0, labels: '', published: '' },
		},
		{
			resource: 'bookmark',
			operation: 'update',
			bookmarkId: 'second',
			updateFields: { addLabels: 'a, b', title: 'Second' },
		},
	];
	const { run, requests } = setup(parameters, (r) => ({ body: r.body }), 2);
	const [items] = await run();
	assert.equal(requests[0].url, '/bookmarks/a%2Fb');
	assert.deepEqual(requests[0].body, {
		is_marked: false,
		read_progress: 0,
		labels: [],
		published: null,
	});
	assert.deepEqual(requests[1].body, { add_labels: ['a', 'b'], title: 'Second' });
	assert.deepEqual(
		items.map((i) => i.pairedItem),
		[{ item: 0 }, { item: 1 }],
	);
});

test('bookmark create returns asynchronous identifier without waiting for extraction', async () => {
	const { run, requests } = setup(
		{
			resource: 'bookmark',
			operation: 'create',
			url: 'https://example.org',
			additionalFields: { labels: 'a,b' },
		},
		() => ({
			statusCode: 202,
			body: { message: 'Submitted' },
			headers: { 'bookmark-id': 'new', location: 'https://example.com/reader/api/bookmarks/new' },
		}),
	);
	const [items] = await run();
	assert.equal(items[0].json.id, 'new');
	assert.equal(requests.length, 1);
	assert.deepEqual(requests[0].body.labels, ['a', 'b']);
});

test('collection creation reads details using a local path and retains label filter string', async () => {
	const { run, requests } = setup(
		{
			resource: 'collection',
			operation: 'create',
			name: 'Read',
			additionalFields: { labels: 'a,b', isPinned: false },
		},
		(_r, n) =>
			n === 1
				? {
						statusCode: 201,
						headers: { location: 'https://example.com/reader/api/bookmarks/collections/new' },
						body: { message: 'Created' },
					}
				: { body: { id: 'new', name: 'Read' } },
	);
	assert.equal((await run())[0][0].json.id, 'new');
	assert.equal(requests[0].body.labels, 'a,b');
	assert.equal(requests[1].url, '/bookmarks/collections/new');
});

test('EPUB uses binary helper; Markdown and HTML return text', async () => {
	for (const format of ['epub', 'md', 'html']) {
		const body = format === 'epub' ? Buffer.from('epub bytes') : 'article text';
		const { run, requests } = setup(
			{
				resource: 'bookmark',
				operation: 'export',
				bookmarkId: 'book',
				format,
				binaryProperty: 'file',
			},
			() => ({ body }),
		);
		const item = (await run())[0][0];
		assert.equal(
			requests[0].url,
			`/bookmarks/book/article${format === 'html' ? '' : '.' + format}`,
		);
		if (format === 'epub') {
			assert.equal(item.binary.file.mimeType, 'application/epub+zip');
			assert.equal(Buffer.from(item.binary.file.data, 'base64').toString(), 'epub bytes');
		} else assert.equal(item.json.content, 'article text');
	}
});

test('bookmark highlights are unpaginated and label names stay in query parameters', async () => {
	const highlights = setup(
		{
			resource: 'highlight',
			operation: 'getMany',
			returnAll: false,
			limit: 1,
			filters: { bookmarkId: 'book' },
		},
		() => ({ body: [{ id: 'a' }, { id: 'b' }] }),
	);
	assert.equal((await highlights.run())[0].length, 1);
	assert.equal(highlights.requests[0].url, '/bookmarks/book/annotations');
	assert.deepEqual(highlights.requests[0].qs, {});
	const labels = setup(
		{ resource: 'label', operation: 'update', label: 'a & b', newName: 'c' },
		() => ({ body: { message: 'Renamed' } }),
	);
	await labels.run();
	assert.deepEqual(labels.requests[0].qs, { name: 'a & b' });
	assert.deepEqual(labels.requests[0].body, { name: 'c' });
});

test('highlight creation preserves zero offsets and delete returns success for empty responses', async () => {
	const highlight = setup(
		{
			resource: 'highlight',
			operation: 'create',
			bookmarkId: 'book',
			startSelector: '//p',
			startOffset: 0,
			endSelector: '//p',
			endOffset: 4,
			color: 'yellow',
		},
		() => ({ body: { id: 'h' } }),
	);
	await highlight.run();
	assert.deepEqual(highlight.requests[0].body, {
		color: 'yellow',
		start_selector: '//p',
		start_offset: 0,
		end_selector: '//p',
		end_offset: 4,
	});
	const deletion = setup({ resource: 'bookmark', operation: 'delete', bookmarkId: 'book' }, () => ({
		statusCode: 204,
		body: '',
	}));
	assert.deepEqual((await deletion.run())[0][0].json, { success: true });
});

test('API errors retain item context and continue-on-fail preserves subsequent successes', async () => {
	const parameters = [
		{ resource: 'bookmark', operation: 'get', bookmarkId: 'missing' },
		{ resource: 'profile', operation: 'get' },
	];
	const respond = (_r, n) => {
		if (n === 1) throw { message: 'Not found', statusCode: 404 };
		return { body: { user: { username: 'reader' } } };
	};
	const stopped = setup(parameters, respond, 2);
	await assert.rejects(
		stopped.run(),
		(error) => error instanceof NodeApiError && error.context.itemIndex === 0,
	);
	const continued = setup(parameters, respond, 2, true);
	const [items] = await continued.run();
	assert.ok(items[0].json.error);
	assert.equal(items[1].json.user.username, 'reader');
	assert.deepEqual(items[1].pairedItem, { item: 1 });
	const emptyUpdate = setup(
		{ resource: 'bookmark', operation: 'update', bookmarkId: 'book', updateFields: {} },
		() => assert.fail('should not send'),
	);
	await assert.rejects(emptyUpdate.run(), NodeOperationError);
});

test('sharing maps notes and email format without sending mail during tests', async () => {
	const link = setup(
		{ resource: 'bookmark', operation: 'shareLink', bookmarkId: 'book', withNotes: false },
		() => ({ body: { url: 'https://example.org/share' } }),
	);
	await link.run();
	assert.equal(link.requests[0].url, '/bookmarks/book/share/link');
	assert.deepEqual(link.requests[0].qs, { with_notes: false });
	const mail = setup(
		{
			resource: 'bookmark',
			operation: 'shareEmail',
			bookmarkId: 'book',
			withNotes: true,
			email: 'reader@example.org',
			emailFormat: 'epub',
		},
		() => ({ body: { message: 'Sent' } }),
	);
	await mail.run();
	assert.equal(mail.requests[0].method, 'POST');
	assert.equal(mail.requests[0].url, '/bookmarks/book/share/email');
	assert.deepEqual(mail.requests[0].body, {
		email: 'reader@example.org',
		format: 'epub',
		with_notes: true,
	});
});

test('label and collection exports produce one EPUB per input with exact label filtering', async () => {
	const label = 'read, "later" / today';
	const { run, requests } = setup(
		[
			{
				resource: 'label',
				operation: 'exportEpub',
				label,
				binaryProperty: 'ebook',
				sort: '-published',
			},
			{
				resource: 'collection',
				operation: 'exportEpub',
				collectionId: 'collection-id',
				binaryProperty: 'file',
				sort: 'title',
			},
		],
		() => ({ body: Buffer.from('PK combined EPUB') }),
		2,
	);
	const [items] = await run();
	assert.equal(items.length, 2);
	assert.ok(
		requests.every((r) => r.url === '/bookmarks/export.epub' && r.encoding === 'arraybuffer'),
	);
	assert.deepEqual(requests[0].qs, { labels: JSON.stringify(label), sort: '-published' });
	assert.deepEqual(requests[1].qs, { collection: 'collection-id', sort: 'title' });
	assert.equal(items[0].binary.ebook.mimeType, 'application/epub+zip');
	assert.equal(items[0].binary.ebook.fileName, 'label-read, _later_ _ today.epub');
	assert.deepEqual(items[0].json, { label, format: 'epub' });
	assert.deepEqual(items[1].json, { id: 'collection-id', format: 'epub' });
	assert.deepEqual(
		items.map((item) => item.pairedItem),
		[{ item: 0 }, { item: 1 }],
	);
});

test('empty export results preserve Readeck 404 errors', async () => {
	const { run } = setup(
		{ resource: 'label', operation: 'exportEpub', label: 'missing', binaryProperty: 'data' },
		() => {
			throw { message: 'Not found', statusCode: 404 };
		},
	);
	await assert.rejects(run(), (error) => error instanceof NodeApiError && error.httpCode === '404');
});

test('site and API URLs use the same API path in requests and credential tests', async () => {
	for (const url of [
		'https://example.com/reader',
		'https://example.com/reader/',
		'https://example.com/reader/api',
		' https://example.com/reader/api/ ',
	]) {
		const expression = new ReadeckApi().test.request.baseURL;
		const resolved = new Function('$credentials', 'return ' + expression.slice(3, -2))({ url });
		assert.equal(resolved, 'https://example.com/reader/api');
		await setup(
			{ resource: 'profile', operation: 'get' },
			() => ({ body: { user: {} } }),
			1,
			false,
			url,
		).run();
	}
});

test('JSON operations reject HTML before it can become character-indexed output', async () => {
	for (const parameters of [
		{ resource: 'bookmark', operation: 'create', url: 'https://example.org' },
		{ resource: 'bookmark', operation: 'get', bookmarkId: 'book' },
		{ resource: 'collection', operation: 'create', name: 'Read' },
		{ resource: 'label', operation: 'update', label: 'old', newName: 'new' },
		{ resource: 'profile', operation: 'get' },
		{ resource: 'bookmark', operation: 'getMany', returnAll: true },
	]) {
		const { run } = setup(parameters, () => ({ body: '<!doctype html><title>Readeck</title>' }));
		await assert.rejects(
			run(),
			(error) => error instanceof NodeOperationError && /non-JSON/.test(error.message),
		);
	}
});

test('bookmark ID filters send repeated IDs without changing label expressions', async () => {
	const { requests, run } = setup(
		{
			resource: 'bookmark',
			operation: 'getMany',
			returnAll: true,
			filters: { id: ' first, second, ,third ', labels: 'one, two' },
		},
		() => ({ body: [] }),
	);
	await run();
	assert.deepEqual(requests[0].qs.id, ['first', 'second', 'third']);
	assert.equal(requests[0].qs.labels, 'one, two');
});

test('creating a pinned collection applies pinning before reading details', async () => {
	const { requests, run } = setup(
		{
			resource: 'collection',
			operation: 'create',
			name: 'Read',
			additionalFields: { isPinned: true },
		},
		(_r, n) =>
			n === 1
				? {
						statusCode: 201,
						headers: { location: '/api/bookmarks/collections/new' },
						body: { message: 'Created' },
					}
				: { body: { id: 'new', is_pinned: true } },
	);
	const [items] = await run();
	assert.deepEqual(
		requests.map((r) => r.method),
		['POST', 'PATCH', 'GET'],
	);
	assert.equal(requests[1].url, '/bookmarks/collections/new');
	assert.deepEqual(requests[1].body, { is_pinned: true });
	assert.equal(items[0].json.is_pinned, true);
});

test('EPUB and Markdown exports reject HTML error pages returned with HTTP 200', async () => {
	for (const format of ['epub', 'md']) {
		const { run } = setup(
			{
				resource: 'bookmark',
				operation: 'export',
				bookmarkId: 'book',
				format,
				binaryProperty: 'data',
			},
			() => ({
				headers: { 'content-type': 'text/html; charset=utf-8' },
				body: format === 'epub' ? Buffer.from('<html>Login</html>') : '<html>Login</html>',
			}),
		);
		await assert.rejects(
			run(),
			(error) => error instanceof NodeOperationError && /received text\/html/.test(error.message),
		);
	}
});
