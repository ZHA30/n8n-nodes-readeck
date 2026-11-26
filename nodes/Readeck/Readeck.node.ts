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
					!['create', 'getMany', 'exportEpub'].includes(operation)
				) {
					path += `/${encodeURIComponent(parameter(resource === 'bookmark' ? 'bookmarkId' : 'collectionId'))}`;
				}
				const qs: IDataObject =
					resource === 'label' && operation !== 'getMany' ? { name: parameter('label') } : {};
				let data: IDataObject | IDataObject[];
				if (operation === 'getMany') {
					data = await getMany(
						this,
						itemIndex,
						path,
						resource === 'bookmark' ? fields('filters') : {},
						resource !== 'label' &&
							!(resource === 'highlight' && path !== '/bookmarks/annotations'),
					);
				} else if (operation === 'export' || operation === 'exportEpub') {
					const combined = operation === 'exportEpub';
					const format = combined ? 'epub' : parameter('format');
					const identifier = parameter(
						combined ? (resource === 'label' ? 'label' : 'collectionId') : 'bookmarkId',
					);
					const exportQuery: IDataObject = combined
						? resource === 'label'
							? { labels: JSON.stringify(identifier) }
							: { collection: identifier }
						: {};
					const response = await request(this, itemIndex, {
						method: 'GET',
						url: combined
							? '/bookmarks/export.epub'
							: `${path}/article${format === 'html' ? '' : `.${format}`}`,
						qs: exportQuery,
						json: false,
						encoding: format === 'epub' ? 'arraybuffer' : 'text',
						headers: {
							Accept:
								format === 'epub'
									? 'application/epub+zip'
									: format === 'html'
										? 'text/html'
										: 'text/markdown',
						},
					});
					const contentType = response.headers['content-type']?.split(';')[0].trim().toLowerCase();
					const expectedType =
						format === 'epub'
							? 'application/epub+zip'
							: format === 'html'
								? 'text/html'
								: 'text/markdown';
					if (contentType && contentType !== expectedType)
						throw new NodeOperationError(
							this.getNode(),
							`Expected ${expectedType} from Readeck but received ${contentType}. Check the URL and reverse proxy configuration.`,
							{ itemIndex },
						);
					if (format === 'epub') {
						const binary = await this.helpers.prepareBinaryData(
							response.body as unknown as Buffer,
							`${combined ? resource + '-' : ''}${identifier.replace(/[\\/:*?"<>|]/g, '_')}.epub`,
							'application/epub+zip',
						);
						output.push({
							json: { [resource === 'label' ? 'label' : 'id']: identifier, format },
							binary: { [parameter('binaryProperty')]: binary },
							pairedItem: { item: itemIndex },
						});
						continue;
					}
					data = {
						id: parameter('bookmarkId'),
						format,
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
					data = operation === 'update' && response.statusCode === 204
						? { success: true }
						: response.body;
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
