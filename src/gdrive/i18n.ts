import type { GdriveTranslations } from './translations';

const SETUP_GUIDE_URL =
	'https://github.com/monomind-ai-lab/obsidian-gdrive-smart-sync/blob/main/TECHNICAL.md#setup';

const en: GdriveTranslations = {
	accountConnected: 'Account connected',
	accountConnectedDescription: (email) =>
		email ? `Connected as ${email}.` : 'Connected to Google Drive.',
	authorizationFailed: (reason) => `Authorization failed: ${reason}`,
	baseDirectory: 'Base directory',
	baseDirectoryDescription: () =>
		createFragment((frag) => {
			frag.appendText(
				'Drive folder for this vault, created on the first sync. Use the same one on every device. ',
			);
			frag.createSpan({
				cls: 'smart-sync-warning-text',
				text: 'Sync goes both ways, so use a folder for this vault only.',
			});
		}),
	baseDirectoryPlaceholder: 'my-vault/',
	cancel: 'Cancel',
	clickToConnect: 'Click to connect',
	clientFromJson: 'Client ID and secret filled in from the downloaded JSON.',
	clientId: 'OAuth client ID',
	clientIdDescription: 'From your Google Cloud project. Saved in plugin settings.',
	clientIdMissing: 'Client ID missing',
	clientIdNeeded:
		'Missing on this device, which is connected. Paste the client ID from your Google Cloud project, or the connection stops when the token needs refreshing.',
	clientSecret: 'OAuth client secret',
	clientSecretDescription:
		"From the same client. Kept in this device's secure storage, never synced.",
	clientSecretMissing: 'Client secret missing',
	configureFirst: 'Enter the OAuth client ID and client secret first.',
	connect: 'Connect',
	connectAccount: 'Refresh token',
	connectAccountDescription: () =>
		createFragment((frag) => {
			frag.appendText('Have one? Paste it and press Connect. A token from ');
			frag.createEl('code', { text: 'rclone authorize "drive"' });
			frag.appendText(
				' works too. After Sign in with Google, paste the address the browser ends on here. Kept in secure storage.',
			);
		}),
	connectFirst: 'Connect your Google account first.',
	connectPrompt: 'Connect your Google account',
	connectPromptDescription: 'Start here: Smart Sync syncs with a folder in your Google Drive.',
	connectSuccess: 'Connected to Google Drive.',
	connected: 'Connected',
	connection: 'Connection',
	connectionDescription: "Checks that Google Drive answers with this device's sign-in.",
	connectionUsage: ({ used, limit }) =>
		`${used} of ${limit} used on Google Drive. Test connection checks this device's sign-in.`,
	create: 'Create',
	disconnect: 'Forget on this device',
	driveAlmostFull: ({ used, limit }) =>
		`Google Drive is almost full: ${used} of ${limit} used. Uploads fail once it is full; free some space in Drive.`,
	enterClientId: 'Enter the OAuth client ID first.',
	enterClientSecret: 'Enter the OAuth client secret first.',
	enterRefreshToken: 'Paste a refresh token first.',
	errorAccountRead: (status) => `Could not read the Google account: HTTP ${status}`,
	errorAuthExpired:
		'Google Drive authorization expired or was revoked, please reconnect your Google account in the settings.',
	errorNoClient: 'Enter the OAuth client ID and client secret in the settings.',
	errorNoRefreshToken: 'Google returned no refresh token.',
	errorNotConnected: 'Connect a Google account in the settings first.',
	errorOtherAccount: (email) =>
		`This device is signed in to Google as ${email || 'another account'}, not the account this vault syncs with. Connect the account again in the settings.`,
	errorTokenRefresh: (reason) => `Google Drive token refresh failed: ${reason}`,
	folderCreateFailed: 'Could not create the Drive folder',
	folderListFailed: 'Could not read Drive folders',
	folderNameSlash: 'A folder name cannot contain a slash.',
	forgetVaultTag: 'Forget this device’s folder tag',
	forgetVaultTagConfirm:
		'The next sync will adopt whatever id the Drive folder already carries, or write a new one. Only do this if a sync is failing because the folder is tagged for another vault.',
	forgetVaultTagDescription:
		'Smart Sync tags the vault folder so it is found again if moved; this forgets this device’s copy of that tag.',
	gdrive: 'Google Drive',
	googleAccount: 'Google account',
	guide: 'Guide',
	guideLabelDescription: 'Step-by-step instructions.',
	invalidRefreshToken: 'That does not look like a refresh token or rclone token output.',
	limitedScope:
		'This token only has limited Drive access (drive.file). Create it with rclone\'s default "drive" scope.',
	myDrive: 'My Drive',
	newFolder: 'Create folder',
	newFolderPrompt: 'New folder name',
	noSubfolders: 'No folders here yet.',
	openConsole: 'Open',
	or: 'or',
	pickFolder: 'Browse Drive folders',
	pickFolderTitle: 'Choose a Drive folder',
	pickSubfolder: 'Open a folder first; the whole Drive cannot be the vault folder.',
	problemApiOff: '“Google Drive API has not been used” or “is disabled”',
	problemApiOffDescription:
		'Turn on the Google Drive API for the project of this client, wait a few minutes and connect again. The project is named at the top of the Google Cloud page.',
	problemLostSecret: 'You lost the client secret',
	problemLostSecretDescription:
		'Google shows it only once. Open the client in Google Cloud, add a new secret and enter that here.',
	problemOtherAccount: '“Access blocked” or “client_user_mismatch”',
	problemOtherAccountDescription:
		'You signed in with another account than the one that created the client. Sign in with that one, or create the client the other way, described on this page.',
	problemSevenDays: 'Google signs you out every 7 days',
	problemSevenDaysDescription:
		'The app is still in testing. Under Audience in Google Cloud, press Publish app, then sign in here again.',
	problemsHeading: 'If something goes wrong',
	refreshTokenPlaceholder: 'Address from the browser, or a token',
	remoteScan: 'Drive scan',
	remoteScanChanges: 'Changes only',
	remoteScanDescription:
		'Full scan lists the vault folder at every sync. Changes only asks Drive what changed since the last sync, which is faster on a large vault but not yet tested as much. It still does a full scan once a day.',
	remoteScanFull: 'Full scan',
	setUpAnotherDevice: 'Set up another device',
	setUpAnotherDeviceDescription:
		'Export these settings, with the Google account encrypted by a passphrase. On the new device, use Set up from another device.',
	setUpFromDevice: 'Set up from another device',
	setUpFromDeviceDescription:
		'Import the settings exported on a device that is already connected, with its passphrase.',
	setupPage: 'Set up a Google client',
	setupPageDescription: 'Every step, from Google Cloud to the first sync.',
	setupSteps: () =>
		createFragment((frag) => {
			frag.appendText('Smart Sync uses your own Google Cloud OAuth client (details in the ');
			frag.createEl('a', {
				attr: { href: SETUP_GUIDE_URL },
				text: 'setup guide',
			});
			frag.appendText('). You create it once, for free, and use it on all your devices.');
		}),
	sharedClient: 'Create the client',
	sharedClientDescription:
		'Choose Desktop app as the application type, keep or change the name and press Create. Then press Download JSON: Google shows the secret only this once.',
	sharedConsent: 'Set up the consent screen',
	sharedConsentDescription:
		'Press Get started. Enter an app name, such as Vault sync, and choose your email. Under Audience choose External. Enter your email as the contact, agree to the policy and press Create.',
	sharedContinue: 'Go on with step 4 above',
	sharedContinueDescription:
		'When you sign in, Google warns that it has not verified the app. That is expected, because the app is your own: press Advanced, then Go to your app.',
	sharedDriveApi: 'Turn on the Google Drive API',
	sharedDriveApiDescription:
		'Check that the new project is selected at the top of the page, then press Enable.',
	sharedHeading: 'The other way: no Personal mode, or several accounts sign in',
	sharedProject: 'Create a project',
	sharedProjectDescription: 'Enter any name and press Create.',
	sharedPublish: 'Publish the app',
	sharedPublishDescription:
		'Under Audience, press Publish app, so that the status says In production. Otherwise Google signs you out every 7 days. You do not need to send the app to Google for verification.',
	signInDenied: 'Google access was not allowed. Sign in again and choose Allow.',
	signInOpened:
		'Google opened in your browser. After you allow access, the page fails to load: copy its address and paste it under Refresh token.',
	signInStartAgain: 'That address is from another sign-in. Press Sign in with Google again.',
	signInWithGoogle: 'Sign in with Google',
	signInWithGoogleDescription:
		'No token? Opens Google in your browser to allow access with the client above, then paste the address it ends on under Refresh token. No terminal needed.',
	stepAccount: 'Choose the Google account',
	stepAccountDescription:
		'Take the account whose Drive will hold your notes, and use it in every step: only the account that creates the client can sign in with it. A separate account is safer, because Smart Sync asks for access to the whole Drive.',
	stepDriveApi: 'Turn on the Google Drive API',
	stepDriveApiDescription:
		'Check that the project from step 2 is selected at the top of the page, then press Enable. If it says Manage, it is on already.',
	stepEnter: 'Enter the client here',
	stepEnterDescription:
		'Go back to the Google account page. Open the downloaded file with a text editor, copy everything and paste it into OAuth client ID: that fills in the ID and the secret. Then keep the file private, or delete it.',
	stepFolder: 'Choose the Drive folder',
	stepFolderDescription:
		'Under Base directory, pick or create the folder for this vault, then start the first sync. On your other devices, use Set up from another device instead of these steps.',
	stepPersonal: 'Create the client',
	stepPersonalDescription:
		'On the page that opens, keep Create a new project and choose Desktop app as the application type. Leave Use this client for an AI-powered agent off, tick I agree to the Google API Services: User Data Policy and press Continue. Then press Download JSON: Google shows the secret only this once.',
	stepSignInDescription:
		'Choose the same account and allow access. The browser then ends on a page that does not load. That is expected: copy its whole address, paste it under Refresh token and press Connect.',
	tapToConnect: 'Tap to connect',
	testConnection: 'Test connection',
	useThisFolder: 'Use this folder',
	useTrash: 'Delete to trash',
	useTrashDescription: "Deleted files go to Drive's trash for 30 days instead of being removed.",
	vaultTagForgotten: 'Folder tag forgotten',
};

export default en;
