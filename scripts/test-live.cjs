const assert = require('node:assert/strict');
const { Readeck } = require('../dist/nodes/Readeck/Readeck.node.js');

assert.ok(process.env.HOST && process.env.TOKEN, 'Set HOST and TOKEN before running the live test');
const base = new URL(
	process.env.HOST.includes('://') ? process.env.HOST : `https://${process.env.HOST}`,
);
base.pathname = base.pathname.replace(/\/+$/, '').replace(/\/api$/, '') + '/api';
const token = process.env.TOKEN;
assert.ok(token, 'Set HOST and TOKEN before running the live test');
const stamp = `n8n-test-${Date.now()}`;
const calls = [];
let bookmarkId;
let secondBookmarkId;
let collectionId;
let highlightId;
let labelName = stamp;

async function run(parameters) {
	const context = {
		getInputData: () => [{ json: {} }],
		getNodeParameter: (name, _index, fallback) =>
			Object.hasOwn(parameters, name) ? parameters[name] : fallback,
		getNode: () => ({
			name: 'Readeck',
			type: 'readeck',
			typeVersion: 1,
			position: [0, 0],
			parameters: {},
		}),
		getCredentials: async () => ({ url: base.href }),
		continueOnFail: () => false,
		helpers: {
			async httpRequestWithAuthentication(_type, options) {
				const url = new URL(options.baseURL + options.url);
				for (const [key, value] of Object.entries(options.qs ?? {})) {
					for (const entry of Array.isArray(value) ? value : [value])
						url.searchParams.append(key, String(entry));
				}
				const response = await fetch(url, {
					method: options.method,
					headers: {
						...options.headers,
						Authorization: `Bearer ${token}`,
						...(options.body ? { 'Content-Type': 'application/json' } : {}),
					},
					body: options.body ? JSON.stringify(options.body) : undefined,
					signal: AbortSignal.timeout(20000),
				});
				let body;
				if (options.encoding === 'arraybuffer') body = Buffer.from(await response.arrayBuffer());
				else {
					const text = await response.text();
					body = options.json && text ? JSON.parse(text) : text;
				}
				calls.push({ method: options.method, path: options.url, status: response.status });
				if (!response.ok)
					throw {
						message: `Readeck returned HTTP ${response.status}`,
						statusCode: response.status,
					};
				return { body, headers: Object.fromEntries(response.headers), statusCode: response.status };
			},
			async prepareBinaryData(buffer, fileName, mimeType) {
				assert.ok(Buffer.isBuffer(buffer));
				return { data: buffer.toString('base64'), fileName, mimeType };
			},
		},
	};
	return (await new Readeck().execute.call(context))[0];
}

async function main() {
	try {
		await run({ resource: 'profile', operation: 'get' });
		const created = await run({
			resource: 'bookmark',
			operation: 'create',
			url: `https://example.org/${stamp}`,
			additionalFields: {
				title: stamp,
				labels: stamp,
				html: `<!doctype html><html lang="en"><head><title>${stamp}</title></head><body><article><h1>${stamp}</h1><p>This is a temporary article created to test the n8n Readeck integration. It contains enough text for exports and annotation range checks.</p><p>This paragraph provides a second section for reader content extraction.</p></article></body></html>`,
			},
		});
		bookmarkId = created[0].json.id;
		assert.ok(bookmarkId);
		for (let attempt = 0; attempt < 30; attempt++) {
			const [bookmark] = await run({ resource: 'bookmark', operation: 'get', bookmarkId });
			if (bookmark.json.loaded) {
				assert.equal(bookmark.json.has_article, true);
				break;
			}
			assert.ok(attempt < 29, 'Timed out waiting for extraction');
			await new Promise((resolve) => setTimeout(resolve, 1000));
		}
		await run({
			resource: 'bookmark',
			operation: 'update',
			bookmarkId,
			updateFields: {
				title: `${stamp}-updated`,
				isMarked: false,
				readProgress: 0,
				note: 'Temporary test note',
			},
		});
		const [updated] = await run({ resource: 'bookmark', operation: 'get', bookmarkId });
		assert.equal(updated.json.title, `${stamp}-updated`);
		assert.equal(updated.json.note, 'Temporary test note');
		const bookmarks = await run({
			resource: 'bookmark',
			operation: 'getMany',
			returnAll: true,
			filters: { labels: stamp },
		});
		assert.ok(bookmarks.some((item) => item.json.id === bookmarkId));
		await run({ resource: 'label', operation: 'getMany', returnAll: false, limit: 2 });
		await run({ resource: 'label', operation: 'get', label: stamp });
		await run({
			resource: 'label',
			operation: 'update',
			label: stamp,
			newName: `${stamp}-renamed`,
		});
		labelName = `${stamp}-renamed`;
		await run({ resource: 'label', operation: 'get', label: labelName });
		const [collection] = await run({
			resource: 'collection',
			operation: 'create',
			name: stamp,
			additionalFields: { labels: labelName, isPinned: true },
		});
		collectionId = collection.json.id;
		assert.ok(collectionId);
		assert.equal(collection.json.is_pinned, true);
		await run({ resource: 'collection', operation: 'get', collectionId });
		await run({
			resource: 'collection',
			operation: 'update',
			collectionId,
			updateFields: { name: `${stamp}-updated`, isPinned: false },
		});
		const collections = await run({
			resource: 'collection',
			operation: 'getMany',
			returnAll: true,
		});
		assert.ok(collections.some((item) => item.json.id === collectionId));
		for (const format of ['html', 'md', 'epub']) {
			const [result] = await run({
				resource: 'bookmark',
				operation: 'export',
				bookmarkId,
				format,
				binaryProperty: 'data',
			});
			if (format === 'epub') {
				const bytes = Buffer.from(result.binary.data.data, 'base64');
				assert.equal(bytes.subarray(0, 2).toString(), 'PK');
			} else {
				assert.equal(typeof result.json.content, 'string');
				assert.ok(result.json.content.length > 0);
			}
		}
		const [second] = await run({
			resource: 'bookmark',
			operation: 'create',
			url: `https://example.org/${stamp}-second`,
			additionalFields: {
				title: `${stamp}-second`,
				labels: labelName,
				html: '<html><head><title>Second test article</title></head><body><article><p>This is the second temporary article used to verify that both matching bookmarks appear in one exported EPUB file.</p></article></body></html>',
			},
		});
		secondBookmarkId = second.json.id;
		assert.ok(secondBookmarkId);
		const selected = await run({
			resource: 'bookmark',
			operation: 'getMany',
			returnAll: true,
			filters: { id: `${bookmarkId}, ${secondBookmarkId}` },
		});
		assert.deepEqual(
			selected.map((item) => item.json.id).sort(),
			[bookmarkId, secondBookmarkId].sort(),
		);
		for (let attempt = 0; attempt < 30; attempt++) {
			const [bookmark] = await run({
				resource: 'bookmark',
				operation: 'get',
				bookmarkId: secondBookmarkId,
			});
			if (bookmark.json.loaded) {
				assert.equal(bookmark.json.has_article, true);
				break;
			}
			assert.ok(attempt < 29, 'Timed out waiting for second article extraction');
			await new Promise((resolve) => setTimeout(resolve, 1000));
		}
		for (const resource of ['label', 'collection']) {
			const [result] = await run({
				resource,
				operation: 'exportEpub',
				label: labelName,
				collectionId,
				binaryProperty: 'ebook',
			});
			const bytes = Buffer.from(result.binary.ebook.data, 'base64');
			assert.equal(bytes.subarray(0, 2).toString(), 'PK');
			assert.equal(result.binary.ebook.mimeType, 'application/epub+zip');
			for (const id of [bookmarkId, secondBookmarkId])
				assert.ok(
					bytes.includes(Buffer.from(`Text/${id}.html`)),
					'EPUB must contain both articles',
				);
		}
		const [highlight] = await run({
			resource: 'highlight',
			operation: 'create',
			bookmarkId,
			startSelector: 'descendant::p[1]',
			startOffset: 0,
			endSelector: 'descendant::p[1]',
			endOffset: 4,
			color: 'yellow',
		});
		highlightId = highlight.json.id;
		assert.ok(highlightId);
		await run({
			resource: 'highlight',
			operation: 'update',
			bookmarkId,
			highlightId,
			color: 'blue',
		});
		const highlights = await run({
			resource: 'highlight',
			operation: 'getMany',
			returnAll: true,
			filters: { bookmarkId },
		});
		assert.ok(highlights.some((item) => item.json.id === highlightId));
		await run({
			resource: 'highlight',
			operation: 'getMany',
			returnAll: false,
			limit: 1,
			filters: {},
		});
		console.log(
			'PASS: authenticated profile, bookmark create/get/list/update, label list/get/rename, collection create/get/list/update, HTML/Markdown/EPUB and label/collection EPUB exports, highlight create/update/list',
		);
	} catch (error) {
		console.error('Last API call:', JSON.stringify(calls.at(-1)));
		throw error;
	} finally {
		const cleanup = [];
		if (highlightId)
			cleanup.push({ resource: 'highlight', operation: 'delete', bookmarkId, highlightId });
		if (collectionId) cleanup.push({ resource: 'collection', operation: 'delete', collectionId });
		if (bookmarkId) cleanup.push({ resource: 'label', operation: 'delete', label: labelName });
		if (bookmarkId) cleanup.push({ resource: 'bookmark', operation: 'delete', bookmarkId });
		if (secondBookmarkId)
			cleanup.push({ resource: 'bookmark', operation: 'delete', bookmarkId: secondBookmarkId });
		let failures = 0;
		for (const parameters of cleanup) {
			try {
				await run(parameters);
			} catch {
				failures++;
				console.error(`Cleanup failed for ${parameters.resource}`);
			}
		}
		assert.equal(failures, 0, 'Cleanup failed');
		console.log(`PASS: temporary resources cleaned; ${calls.length} API calls`);
	}
}
main().catch((error) => {
	console.error(
		'FAIL:',
		error.message.replaceAll(base.host, '[host]').replaceAll(token, '[token]'),
	);
	process.exitCode = 1;
});
