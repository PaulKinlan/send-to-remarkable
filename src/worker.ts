/**
 * sendvia.me Worker entrypoint.
 *  - fetch: Hono JSON API under /api/*, everything else via Workers Static Assets.
 *  - email: Cloudflare Email Routing catch-all for the delivery domain.
 */
import { createApp, defaultRemarkable } from "./app";
import { handleIncomingEmail } from "./email-handler";

const app = createApp();

export default {
  fetch: app.fetch,

  async email(message, env, _ctx) {
    try {
      await handleIncomingEmail(message, env, { remarkable: defaultRemarkable(env) });
    } catch (err) {
      console.error(JSON.stringify({ msg: "email_handler_error", to: message.to, error: String(err) }));
      message.setReject("Temporary processing error, please try again later");
    }
  },
} satisfies ExportedHandler<Env>;
