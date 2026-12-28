// Cloudflare Worker entry. The self-hosted entry is server.mjs; both run the same src/.
import { daily, routes } from './src/routes.js';

export default { fetch: (req, env) => routes(req, env), scheduled: (_e, env, ctx) => ctx.waitUntil(daily(env)) };
