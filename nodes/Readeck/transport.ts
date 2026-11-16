import {
	NodeApiError,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type IHttpRequestOptions,
	type JsonObject,
} from 'n8n-workflow';

export interface ApiResponse {
	body: IDataObject | IDataObject[];
	headers: Record<string, string>;
	statusCode: number;
}

export function apiFields(fields: IDataObject, convertLists = true): IDataObject {
	const result: IDataObject = {};
	for (const [key, value] of Object.entries(fields)) {
		const apiKey = key.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);
		result[apiKey] =
			(apiKey === 'id' ||
				(convertLists && ['labels', 'add_labels', 'remove_labels', 'authors'].includes(apiKey))) &&
			typeof value === 'string'
				? value
						.split(',')
						.map((entry) => entry.trim())
						.filter(Boolean)
				: apiKey === 'published' && value === ''
					? null
					: value;
	}
	return result;
}

export async function request(
	context: IExecuteFunctions,
	itemIndex: number,
	options: IHttpRequestOptions,
): Promise<ApiResponse> {
	const credentials = await context.getCredentials('readeckApi');
	let response: ApiResponse;
	try {
		response = (await context.helpers.httpRequestWithAuthentication.call(context, 'readeckApi', {
			baseURL: String(credentials.url)
				.trim()
				.replace(/\/+$/, '')
				.replace(/(?:\/api)?$/, '/api'),
			json: true,
			returnFullResponse: true,
			headers: { Accept: 'application/json' },
			arrayFormat: 'repeat',
			...options,
		})) as ApiResponse;
	} catch (error) {
		throw new NodeApiError(context.getNode(), error as JsonObject, { itemIndex });
	}
	const body: unknown = response.body;
	if (
		options.json !== false &&
		body !== '' &&
		body != null &&
		(typeof body !== 'object' || Buffer.isBuffer(body))
	)
		throw new NodeOperationError(
			context.getNode(),
			'Readeck returned a non-JSON response. Check the Readeck URL and any reverse proxy redirects.',
			{ itemIndex },
		);
	return response;
}

export async function getMany(
	context: IExecuteFunctions,
	itemIndex: number,
	path: string,
	qs: IDataObject = {},
	paginated = true,
): Promise<IDataObject[]> {
	const returnAll = context.getNodeParameter('returnAll', itemIndex) as boolean;
	const limit = returnAll ? Infinity : (context.getNodeParameter('limit', itemIndex) as number);
	const results: IDataObject[] = [];
	let offset = 0;
	while (results.length < limit) {
		const pageSize = Math.min(100, limit - results.length);
		const response = await request(context, itemIndex, {
			method: 'GET',
			url: path,
			qs: { ...qs, ...(paginated ? { limit: pageSize, offset } : {}) },
		});
		if (!Array.isArray(response.body))
			throw new NodeOperationError(context.getNode(), 'Expected a list from Readeck', {
				itemIndex,
			});
		results.push(...response.body.slice(0, limit - results.length));
		offset += response.body.length;
		const total = response.headers['total-count'];
		if (
			!paginated ||
			response.body.length < pageSize ||
			(total !== undefined && offset >= Number(total))
		)
			break;
	}
	return results;
}
