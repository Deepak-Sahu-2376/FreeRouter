export const PROVIDERS = {
  chatgpt: {
    id: 'chatgpt',
    name: 'ChatGPT',
    urlPatterns: ['https://chatgpt.com/*', 'https://chat.openai.com/*'],
    defaultUrl: 'https://chatgpt.com/',
    aliases: ['chatgpt', 'gpt-4o', 'gpt-4', 'gpt-4.1', 'o1', 'o3', 'o4-mini']
  },
  claude: {
    id: 'claude',
    name: 'Claude',
    urlPatterns: ['https://claude.ai/*'],
    defaultUrl: 'https://claude.ai/',
    aliases: ['claude', 'claude-3.5-sonnet', 'claude-3.7-sonnet', 'claude-sonnet', 'claude-opus', 'claude-4']
  },
  gemini: {
    id: 'gemini',
    name: 'Gemini',
    urlPatterns: ['https://gemini.google.com/*'],
    defaultUrl: 'https://gemini.google.com/',
    aliases: ['gemini', 'gemini-pro', 'gemini-flash', 'gemini-2.5-pro', 'gemini-2.5-flash']
  },
  deepseek: {
    id: 'deepseek',
    name: 'DeepSeek',
    urlPatterns: ['https://chat.deepseek.com/*'],
    defaultUrl: 'https://chat.deepseek.com/',
    aliases: ['deepseek', 'deepseek-chat', 'deepseek-r1', 'deepseek-v3']
  },
  perplexity: {
    id: 'perplexity',
    name: 'Perplexity',
    urlPatterns: ['https://www.perplexity.ai/*', 'https://perplexity.ai/*'],
    defaultUrl: 'https://www.perplexity.ai/',
    aliases: ['perplexity', 'sonar', 'sonar-pro']
  }
};

export function resolveTarget(modelName, availableProviders = []) {
  if (!modelName || modelName === 'auto' || modelName === 'default') {
    return { provider: availableProviders[0] || 'chatgpt', subModel: null };
  }

  const raw = String(modelName).trim();
  const slashIdx = raw.indexOf('/');
  if (slashIdx > 0) {
    const prefix = raw.slice(0, slashIdx).toLowerCase();
    const subModel = raw.slice(slashIdx + 1).trim();
    return {
      provider: resolveProvider(prefix, availableProviders),
      subModel: subModel || null
    };
  }

  return {
    provider: resolveProvider(raw, availableProviders),
    subModel: null
  };
}

export function resolveProvider(modelName, availableProviders = []) {
  if (!modelName || modelName === 'auto' || modelName === 'default') {
    return availableProviders[0] || 'chatgpt';
  }

  const normalized = String(modelName).trim().toLowerCase();
  if (PROVIDERS[normalized]) {
    return normalized;
  }

  for (const [providerId, info] of Object.entries(PROVIDERS)) {
    if (info.aliases.some((alias) => normalized === alias || normalized.startsWith(alias))) {
      return providerId;
    }
  }

  return normalized;
}

export function parseCliArgs(argv = process.argv.slice(2)) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--help' || token === '-h') {
      args.help = true;
    } else if ((token === '--port' || token === '-p') && argv[i + 1]) {
      args.httpPort = Number(argv[++i]);
    } else if (token.startsWith('--port=')) {
      args.httpPort = Number(token.slice('--port='.length));
    } else if (token === '--ws-port' && argv[i + 1]) {
      args.wsPort = Number(argv[++i]);
    } else if (token.startsWith('--ws-port=')) {
      args.wsPort = Number(token.slice('--ws-port='.length));
    } else if (token === '--timeout' && argv[i + 1]) {
      args.requestTimeoutMs = Number(argv[++i]);
    } else if (token.startsWith('--timeout=')) {
      args.requestTimeoutMs = Number(token.slice('--timeout='.length));
    } else if (token === '--host' && argv[i + 1]) {
      args.host = argv[++i];
    } else if (token.startsWith('--host=')) {
      args.host = token.slice('--host='.length);
    }
  }
  return args;
}

export function getConfig(argv = process.argv.slice(2)) {
  const cli = parseCliArgs(argv);
  const host = cli.host || process.env.HOST || '127.0.0.1';
  const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1']);
  if (!allowedHosts.has(host)) {
    throw new Error(
      `Security guardrail: HOST="${host}" is not allowed. FreeRouter must bind strictly to localhost (127.0.0.1 / localhost / ::1).`
    );
  }

  const explicitPort = cli.httpPort || process.env.HTTP_PORT || process.env.PORT;

  return {
    help: Boolean(cli.help),
    host,
    httpPort: Number(explicitPort || 11480),
    httpPortExplicit: Boolean(explicitPort),
    wsPort: Number(cli.wsPort || process.env.WS_PORT || 9450),
    requestTimeoutMs: Number(cli.requestTimeoutMs || process.env.REQUEST_TIMEOUT_MS || 180000)
  };
}

