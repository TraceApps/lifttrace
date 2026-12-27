// Settings sections that need a server, or a key nobody should type into a demo.
export const HIDDEN_SETTINGS = new Set([
  'trace', 'radio', 'federation', 'apiTokens', 'notifications', 'data', 'updates', 'users', 'authentication', 'webhooks', 'email',
]);

export const HIDDEN_SETTINGS_NOTE = {
  text: "This demo leaves out settings that need a server, like users, backups, radio and the Trace assistant. They're all in the full app.",
  link: 'See all settings',
  url: 'https://traceapps.github.io/docs/lifttrace/settings/',
};
