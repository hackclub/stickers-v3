// Channels Hack Club Auth joins every new Stickers member to. Keep in step with
// app/models/onboarding_scenarios/stickers.rb and config/slack_channels.yml in hackclub/auth.
const CHANNELS = {
  stickers: 'C1FV67WVB',
  'stickers-bulletin': 'C0ASA11S84A',
  'stickers-help': 'C0B2MMC68E9',
  'identity-help': 'C092833JXKK',
  help: 'C07TM4C0AQ5',
  'welcome-to-hack-club': 'C0A9PMV58R5',
  'slack-guide': 'C0B73A5V2UD',
  library: 'C078Q8PBD4G',
  lounge: 'C0266FRGV',
  welcome: 'C75M7C0SY',
  happenings: 'C05B6DBN802',
  community: 'C01D7AHKMPF',
  announcements: 'C0266FRGT',
  'news-wire': 'C0BJ6LTLAFJ',
};

export function loadConfig(env = process.env) {
  const baseUrl = (env.BASE_URL || 'http://localhost:5210').replace(/\/$/, '');
  const dev = ['localhost', '127.0.0.1'].includes(new URL(baseUrl).hostname);
  if (env.DEV_SLACK_ID && !dev)
    throw new Error('DEV_SLACK_ID only works when BASE_URL is on localhost');
  return {
    baseUrl,
    dev,
    port: Number(env.PORT) || Number(new URL(baseUrl).port) || 5210,
    dataDir: env.DATA_DIR || 'data',
    authUrl: (env.AUTH_URL || 'https://auth.hackclub.com').replace(/\/$/, ''),
    clientId: env.AUTH_CLIENT_ID || '',
    clientSecret: env.AUTH_CLIENT_SECRET || '',
    slackToken: env.SLACK_BOT_TOKEN || '',
    airtable: {
      token: env.AIRTABLE_PAT || '',
      base: env.AIRTABLE_BASE_ID || '',
      table: env.AIRTABLE_STICKER_DB_TABLE_ID || '',
    },
    devSlackId: env.DEV_SLACK_ID || '',
    reviewers: (env.REVIEWER_SLACK_IDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    admins: (env.ADMIN_SLACK_IDS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    tourUrl: env.TOUR_URL || 'https://welcome.hackclub.com/program/stickers',
    programStart: env.PROGRAM_START || '',
    tokensPerHour: Number(env.TOKENS_PER_HOUR) || null,
    introChannel: CHANNELS['welcome-to-hack-club'],
    autoChannels: new Set(Object.values(CHANNELS)),
    channelsWanted: 3,
  };
}
