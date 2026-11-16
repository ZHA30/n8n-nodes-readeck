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
			displayName: 'Readeck URL',
			name: 'url',
			type: 'string',
			default: '',
			placeholder: 'https://readeck.example.com',
			required: true,
			description:
				'Readeck base URL, including any installation subpath. The /api suffix is optional.',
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
			baseURL: '={{$credentials.url.trim().replace(/[/]+$/, "").replace(/(?:[/]api)?$/, "/api")}}',
			url: '/profile',
			method: 'GET',
		},
		rules: [
			{
				type: 'responseSuccessBody',
				properties: {
					key: 'user',
					value: undefined,
					message:
						'The URL did not return a Readeck API profile. Check the URL and reverse proxy configuration.',
				},
			},
		],
	};
}
