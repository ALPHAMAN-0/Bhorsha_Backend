import { Role } from './entities/user.entity.js';

export interface WelcomeEmail {
  subject: string;
  html: string;
  text: string;
}

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** The next step for each kind of account, shown under the greeting. */
const NEXT_STEP: Partial<Record<Role, string>> = {
  [Role.RIDER]: 'Open the Bhorsha app to book your first ride, solo or shared.',
  [Role.DRIVER]:
    'Next, add your vehicle in the Bhorsha app. Once Bhorsha has verified your driver profile, you can go online and take rides.',
};

/** The subject and body of the email a new rider or driver gets after signing up. */
export function welcomeEmail(user: { fullName: string; role: Role }): WelcomeEmail {
  const name = user.fullName.replace(/[\r\n]+/g, ' ').trim();
  const next = NEXT_STEP[user.role] ?? 'You can now log in to Bhorsha with your phone number.';
  const footer = 'You get this email because this address was given when the Bhorsha account was made.';
  return {
    subject: 'Welcome to Bhorsha',
    html: [
      '<div style="font-family:Arial,sans-serif;max-width:480px">',
      `<h2 style="margin:0 0 8px">Welcome to Bhorsha, ${escapeHtml(name)}</h2>`,
      '<p style="margin:0 0 12px">Your account is ready. You log in with your phone number and password.</p>',
      `<p style="margin:0 0 16px">${escapeHtml(next)}</p>`,
      `<p style="color:#777;font-size:12px">${escapeHtml(footer)}</p>`,
      '</div>',
    ].join('\r\n'),
    text: [
      `Welcome to Bhorsha, ${name}`,
      '',
      'Your account is ready. You log in with your phone number and password.',
      next,
      '',
      footer,
    ].join('\n'),
  };
}

/** Names come from users: escaped before they go into HTML. */
function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);
}
