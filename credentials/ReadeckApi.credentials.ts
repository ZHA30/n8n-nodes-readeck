import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class ReadeckApi implements ICredentialType {
	name = 'readeckApi';
	displayName = 'Readeck API';
	icon = {
		light: 'file:../nodes/Readeck/readeck.svg',
		dark: 'file:../nodes/Readeck/readeck.svg',
	} as const;
	documentationUrl = 'https://readeck.org/en/docs/';
	properties: INodeProperties[] = [
		{
			displayName: 'API URL',
			name: 'url',
			type: 'string',
			default: '',
			placeholder: 'https://readeck.example.com/api',
			required: true,
			description: 'Readeck API base URL, including any installation subpath and /api',
		},
		{
			displayName: 'API Token',
			name: 'token',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
		},
	];
	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: { headers: { Authorization: '=Bearer {{$credentials.token}}' } },
	};
	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.url.replace(/[/]+$/, "")}}',
			url: '/profile',
			method: 'GET',
		},
	};
}
