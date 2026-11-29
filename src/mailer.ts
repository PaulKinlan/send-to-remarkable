/** Outbound transactional email (account verification) via the send_email binding. */

export interface Mailer {
  sendVerification(to: string, link: string): Promise<void>;
}

export interface MailerConfig {
  from: string;
  fromName?: string;
}

export function verificationEmail(link: string) {
  const subject = "Verify your email address for SendVia me";
  const text = [
    "Welcome to SendVia me!",
    "",
    "Please verify your email address by opening the link below:",
    link,
    "",
    "This link expires in 24 hours. If you didn't create this account you can ignore this email.",
  ].join("\n");
  const safeLink = link.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const html = `<div style="font-family:system-ui,sans-serif;line-height:1.5">
<h1 style="font-size:20px">Welcome to SendVia me!</h1>
<p>Please verify your email address by clicking the link below:</p>
<p><a href="${safeLink}">Verify email address</a></p>
<p style="color:#555">This link expires in 24 hours. If you didn't create this account you can safely ignore this email.</p>
</div>`;
  return { subject, text, html };
}

export function createMailer(binding: SendEmail | undefined, config: MailerConfig): Mailer {
  return {
    async sendVerification(to, link) {
      if (!binding) throw new Error("EMAIL send_email binding is not configured");
      const { subject, text, html } = verificationEmail(link);
      await binding.send({
        from: config.fromName ? { email: config.from, name: config.fromName } : config.from,
        to,
        subject,
        text,
        html,
      });
    },
  };
}
