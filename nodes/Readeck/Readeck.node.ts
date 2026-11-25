import { randomUUID } from 'node:crypto';
import {
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
} from 'n8n-workflow';
import { properties } from './properties';
import { apiFields, getMany, request } from './transport';

const exportTypes: Record<string, string> = {
	csv: 'text/csv',
	epub: 'application/epub+zip',
	html: 'text/html',
	md: 'text/markdown',
	'md.zip': 'application/zip',
};

export class Readeck implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Readeck',
		name: 'readeck',
		icon: { light: 'file:readeck.svg', dark: 'file:readeck.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Manage Readeck bookmarks, collections, highlights, and labels',
		defaults: { name: 'Readeck' },
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'readeckApi', required: true }],
		codex: {
			categories: ['Productivity'],
			resources: { primaryDocumentation: [{ url: 'https://readeck.org/en/docs/' }] },
		},
		properties,
		usableAsTool: true,
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const output: INodeExecutionData[] = [];
		const items = this.getInputData();
		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const resource = this.getNodeParameter('resource', itemIndex) as string;
				const operation = this.getNodeParameter('operation', itemIndex) as string;
				const parameter = (name: string) => this.getNodeParameter(name, itemIndex) as string;
				const fields = (name: string) =>
					apiFields(
						this.getNodeParameter(name, itemIndex, {}) as IDataObject,
						resource === 'bookmark' && name !== 'filters',
					);
				let path = '/profile';
				if (resource === 'bookmark' || resource === 'highlight') path = '/bookmarks';
				if (resource === 'collection') path = '/bookmarks/collections';
				if (resource === 'label') path = '/bookmarks/labels';
				if (resource === 'highlight') {
					if (operation === 'getMany') {
						const filters = this.getNodeParameter('filters', itemIndex, {}) as IDataObject;
						path = filters.bookmarkId
							? `/bookmarks/${encodeURIComponent(String(filters.bookmarkId))}/annotations`
							: '/bookmarks/annotations';
					} else {
						path = `/bookmarks/${encodeURIComponent(parameter('bookmarkId'))}/annotations`;
						if (operation !== 'create') path += `/${encodeURIComponent(parameter('highlightId'))}`;
					}
				}
				if (
					['bookmark', 'collection'].includes(resource) &&
					![
						'create',
						'getMany',
						'exportEpub',
						'exportMany',
						'import',
						'importStatus',
						'syncList',
						'syncDownload',
					].includes(operation)
				) {
					path += `/${encodeURIComponent(parameter(resource === 'bookmark' ? 'bookmarkId' : 'collectionId'))}`;
				}
				const qs: IDataObject =
					resource === 'label' && operation !== 'getMany' ? { name: parameter('label') } : {};
				let data: IDataObject | IDataObject[];
				if (resource === 'cookbook') {
					if (operation === 'listUrls') {
						data = (await request(this, itemIndex, { method: 'GET', url: '/cookbook/urls' })).body;
					} else {
						const url = parameter('url');
						const html = this.getNodeParameter('html', itemIndex, '') as string;
						const asHtml = parameter('responseFormat') === 'html';
						const response = await request(this, itemIndex, {
							url: '/cookbook/extract',
							...(html ? { method: 'POST', body: { url, html } } : { method: 'GET', qs: { url } }),
							json: !asHtml,
							...(asHtml
								? {
										encoding: 'text',
										headers: {
											Accept: 'text/html',
											...(html ? { 'Content-Type': 'application/json' } : {}),
										},
									}
								: {}),
						});
						if (asHtml && !/^text\/html(?:;|$)/i.test(response.headers['content-type'] ?? ''))
							throw new NodeOperationError(this.getNode(), 'Expected HTML from Readeck Cookbook', {
								itemIndex,
							});
						data = asHtml ? { url, content: response.body as unknown as string } : response.body;
					}
				} else if (operation === 'syncList') {
					const since = this.getNodeParameter('since', itemIndex, '') as string;
					data = (
						await request(this, itemIndex, {
							method: 'GET',
							url: '/bookmarks/sync',
							qs: since ? { since } : {},
						})
					).body;
				} else if (operation === 'syncDownload') {
					const response = await request(this, itemIndex, {
						method: 'POST',
						url: '/bookmarks/sync',
						body: fields('syncOptions'),
						json: false,
						encoding: 'arraybuffer',
						headers: { Accept: 'multipart/mixed' },
					});
					const contentType = response.headers['content-type'] ?? '';
					if (!/^multipart\/mixed\s*;/i.test(contentType))
						throw new NodeOperationError(
							this.getNode(),
							'Expected multipart sync data from Readeck',
							{ itemIndex },
						);
					const binary = await this.helpers.prepareBinaryData(
						response.body as unknown as Buffer,
						'bookmarks.mime',
						'multipart/mixed',
					);
					output.push({
						json: { contentType },
						binary: { [parameter('syncBinary')]: binary },
						pairedItem: { item: itemIndex },
					});
					continue;
				} else if (operation === 'importStatus') {
					data = (
						await request(this, itemIndex, {
							method: 'GET',
							url: `/bookmarks/import/${encodeURIComponent(parameter('trackId'))}`,
						})
					).body;
				} else if (operation === 'import') {
					const source = parameter('source');
					const options = fields('importOptions');
					const response = await request(this, itemIndex, {
						method: 'POST',
						url: `/bookmarks/import/${encodeURIComponent(source)}`,
						...(source === 'wallabag'
							? {
									body: {
										...options,
										url: parameter('wallabagUrl'),
										username: parameter('username'),
										password: parameter('password'),
										client_id: parameter('clientId'),
										client_secret: parameter('clientSecret'),
									},
								}
							: await (async () => {
									const file = await this.helpers.getBinaryDataBuffer(
										itemIndex,
										parameter('importBinary'),
									);
									const boundary = randomUUID();
									const parts = Object.entries(options).map(([name, value]) =>
										Buffer.from(
											`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${String(value)}\r\n`,
										),
									);
									return {
										headers: {
											Accept: 'application/json',
											'Content-Type': `multipart/form-data; boundary=${boundary}`,
										},
										body: Buffer.concat([
											...parts,
											Buffer.from(
												`--${boundary}\r\nContent-Disposition: form-data; name="data"; filename="import"\r\nContent-Type: application/octet-stream\r\n\r\n`,
											),
											file,
											Buffer.from(`\r\n--${boundary}--\r\n`),
										]),
									};
								})()),
					});
					const location = response.headers.location;
					const trackId =
						location &&
						new URL(location, 'https://readeck.invalid').pathname.split('/').filter(Boolean).pop();
					if (!trackId || !/^[a-zA-Z0-9]{18,22}$/.test(trackId))
						throw new NodeOperationError(
							this.getNode(),
							'Readeck did not return an import task ID',
							{ itemIndex },
						);
					data = { trackId, location };
				} else if (operation === 'getMany') {
					data = await getMany(
						this,
						itemIndex,
						path,
						resource === 'bookmark' ? fields('filters') : {},
						resource !== 'label' &&
							!(resource === 'highlight' && path !== '/bookmarks/annotations'),
					);
				} else if (['export', 'exportEpub', 'exportMany'].includes(operation)) {
					const combined = operation === 'exportEpub';
					const many = operation === 'exportMany';
					const format = combined ? 'epub' : parameter('format');
					const identifier = many
						? 'bookmarks'
						: parameter(
								combined ? (resource === 'label' ? 'label' : 'collectionId') : 'bookmarkId',
							);
					const exportQuery: IDataObject = many
						? fields('filters')
						: combined
							? resource === 'label'
								? { labels: JSON.stringify(identifier) }
								: { collection: identifier }
							: {};
					if (combined) exportQuery.sort = parameter('sort');
					const expectedType = exportTypes[format];
					const binaryOutput = format === 'epub' || format === 'md.zip';
					const response = await request(this, itemIndex, {
						method: 'GET',
						url:
							combined || many
								? `/bookmarks/export.${format}`
								: `${path}/article${format === 'html' ? '' : `.${format}`}`,
						qs: exportQuery,
						json: false,
						encoding: binaryOutput ? 'arraybuffer' : 'text',
						headers: { Accept: expectedType },
					});
					const contentType = response.headers['content-type']?.split(';')[0].trim().toLowerCase();
					if (contentType && contentType !== expectedType)
						throw new NodeOperationError(
							this.getNode(),
							`Expected ${expectedType} from Readeck but received ${contentType}. Check the URL and reverse proxy configuration.`,
							{ itemIndex },
						);
					const metadata = many
						? { format }
						: { [resource === 'label' ? 'label' : 'id']: identifier, format };
					if (binaryOutput) {
						const binary = await this.helpers.prepareBinaryData(
							response.body as unknown as Buffer,
							`${combined ? resource + '-' : ''}${identifier.replace(/[\\/:*?"<>|]/g, '_')}.${format}`,
							expectedType,
						);
						output.push({
							json: metadata,
							binary: { [parameter('binaryProperty')]: binary },
							pairedItem: { item: itemIndex },
						});
						continue;
					}
					data = {
						...metadata,
						content: response.body as unknown as string,
					};
				} else if (operation === 'shareLink') {
					data = (
						await request(this, itemIndex, {
							method: 'GET',
							url: `${path}/share/link`,
							qs: { with_notes: this.getNodeParameter('withNotes', itemIndex) },
						})
					).body;
				} else if (operation === 'shareEmail') {
					data = (
						await request(this, itemIndex, {
							method: 'POST',
							url: `${path}/share/email`,
							body: {
								email: parameter('email'),
								format: parameter('emailFormat'),
								with_notes: this.getNodeParameter('withNotes', itemIndex),
							},
						})
					).body;
				} else if (operation === 'get') {
					data = (await request(this, itemIndex, { method: 'GET', url: path, qs })).body;
				} else if (operation === 'delete') {
					await request(this, itemIndex, { method: 'DELETE', url: path, qs });
					data = { success: true };
				} else if (operation === 'create' || operation === 'update') {
					let body: IDataObject = {};
					if (resource === 'bookmark' || resource === 'collection') {
						body = fields(operation === 'create' ? 'additionalFields' : 'updateFields');
						if (operation === 'create') {
							const key = resource === 'bookmark' ? 'url' : 'name';
							body[key] = parameter(key);
						}
					} else if (resource === 'label') body = { name: parameter('newName') };
					else if (resource === 'highlight') {
						body.color = parameter('color');
						if (operation === 'create') {
							for (const name of ['startSelector', 'startOffset', 'endSelector', 'endOffset'])
								Object.assign(body, apiFields({ [name]: this.getNodeParameter(name, itemIndex) }));
						}
					}
					if (operation === 'update' && Object.keys(body).length === 0)
						throw new NodeOperationError(this.getNode(), 'Add at least one update field', {
							itemIndex,
						});
					const response = await request(this, itemIndex, {
						method: operation === 'create' ? 'POST' : 'PATCH',
						url: path,
						qs,
						body,
					});
					data = response.body;
					if (operation === 'create' && resource === 'bookmark') {
						data = {
							...response.body,
							id: response.headers['bookmark-id'],
							location: response.headers.location,
						};
					} else if (operation === 'create' && resource === 'collection') {
						const location = response.headers.location;
						if (!location)
							throw new NodeOperationError(
								this.getNode(),
								'Readeck did not return the created collection location',
								{ itemIndex },
							);
						const id = location.replace(/\/+$/, '').split('/').pop()!;
						if (body.is_pinned === true)
							await request(this, itemIndex, {
								method: 'PATCH',
								url: `/bookmarks/collections/${encodeURIComponent(decodeURIComponent(id))}`,
								body: { is_pinned: true },
							});
						data = (
							await request(this, itemIndex, {
								method: 'GET',
								url: `/bookmarks/collections/${encodeURIComponent(decodeURIComponent(id))}`,
							})
						).body;
					}
				} else
					throw new NodeOperationError(this.getNode(), `Unsupported operation: ${operation}`, {
						itemIndex,
					});
				for (const record of Array.isArray(data) ? data : [data]) {
					if (!record || typeof record !== 'object')
						throw new NodeOperationError(this.getNode(), 'Expected a JSON object from Readeck', {
							itemIndex,
						});
					output.push({ json: record, pairedItem: { item: itemIndex } });
				}
			} catch (error) {
				if (!this.continueOnFail()) {
					if (error instanceof NodeApiError || error instanceof NodeOperationError) {
						// Keep API status and per-item context supplied by the request helper.
						// eslint-disable-next-line @n8n/community-nodes/require-node-api-error
						throw error;
					}
					throw new NodeOperationError(this.getNode(), error as Error, { itemIndex });
				}
				output.push({ json: { error: (error as Error).message }, pairedItem: { item: itemIndex } });
			}
		}
		return [output];
	}
}
