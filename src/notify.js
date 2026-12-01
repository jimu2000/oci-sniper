/**
 * Notification channels.
 *
 * Every channel is optional and best-effort: a failing webhook must never
 * prevent an instance that was successfully created from being reported.
 */

/**
 * Remove account-identifying values before anything reaches a log.
 * Cloudflare Worker logs are visible to anyone with account access, and this
 * project is meant to be safe to operate while sharing logs in screenshots.
 *
 * @param {string} value
 * @returns {string}
 */
export function redact(value) {
  return String(value)
    .replace(/ocid1\.[A-Za-z0-9._-]+/g, "ocid1.***")
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, "x.x.x.x")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "***@***");
}

/**
 * Send a message to every configured channel.
 *
 * Supported, in order of precedence:
 *   - Telegram: TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID
 *   - Discord:  DISCORD_WEBHOOK_URL
 *   - Generic:  NOTIFY_WEBHOOK_URL (receives { subject, body } as JSON)
 *
 * @param {object} env      Worker environment.
 * @param {string} subject  Short headline.
 * @param {string} body     Plain-text detail.
 * @param {(m: string) => void} log
 */
export async function notify(env, subject, body, log) {
  const sends = [];

  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    sends.push(
      sendTelegram(env, subject, body).catch((error) =>
        log(`Telegram delivery failed: ${error.message}`),
      ),
    );
  }

  if (env.DISCORD_WEBHOOK_URL) {
    sends.push(
      sendDiscord(env, subject, body).catch((error) =>
        log(`Discord delivery failed: ${error.message}`),
      ),
    );
  }

  if (env.NOTIFY_WEBHOOK_URL) {
    sends.push(
      fetch(env.NOTIFY_WEBHOOK_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subject, body }),
      }).catch((error) => log(`Webhook delivery failed: ${error.message}`)),
    );
  }

  if (sends.length === 0) {
    log("No notification channel configured; message not delivered:");
    log(`${subject}\n${body}`);
    return;
  }

  await Promise.all(sends);
}

async function sendTelegram(env, subject, body) {
  const response = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: env.TELEGRAM_CHAT_ID,
        text: `${subject}\n\n${body}`,
        disable_web_page_preview: true,
      }),
    },
  );

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Telegram returned ${response.status}: ${detail.slice(0, 200)}`);
  }
}

async function sendDiscord(env, subject, body) {
  const response = await fetch(env.DISCORD_WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      content: `**${subject}**\n\`\`\`\n${body}\n\`\`\``,
    }),
  });

  if (!response.ok) {
    throw new Error(`Discord returned ${response.status}`);
  }
}
