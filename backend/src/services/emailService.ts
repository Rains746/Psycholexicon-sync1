export interface OtpEmailResult {
  sent: boolean;
  provider: 'resend' | 'brevo' | 'console';
  devPreviewCode?: string;
}

function buildOtpHtml(code: string, purpose: 'verify' | 'reset' | 'google'): string {
  const title = purpose === 'reset'
    ? 'Reset your Psycholexicon password'
    : 'Verify your Psycholexicon email';
  const copy = purpose === 'reset'
    ? 'Use this 6-digit one-time code to reset your password. It expires in 10 minutes.'
    : 'Use this 6-digit one-time code to complete your sign-in. It expires in 10 minutes.';

  return `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;max-width:460px;margin:0 auto;padding:24px;background:#f5f2ff;border-radius:16px;color:#161029;">
      <div style="font-size:18px;font-weight:800;letter-spacing:0.04em;color:#4c1d95;margin-bottom:12px;">Ψ PSYCHOLEXICON</div>
      <div style="background:#ffffff;border:1px solid #e5dff5;border-radius:14px;padding:22px;">
        <h2 style="margin:0 0 8px;font-size:19px;color:#161029;">${title}</h2>
        <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:#5b527a;">${copy}</p>
        <div style="font-size:30px;font-weight:800;letter-spacing:8px;text-align:center;padding:14px;border-radius:12px;background:#efeaff;color:#5b21b6;border:1px solid #d5c8fa;">${code}</div>
        <p style="margin:16px 0 0;font-size:12px;color:#6f668e;">If you didn't request this code, you can safely ignore this email.</p>
      </div>
    </div>`;
}

export async function sendOtpEmail(
  toEmail: string,
  code: string,
  purpose: 'verify' | 'reset' | 'google'
): Promise<OtpEmailResult> {
  const subject = purpose === 'reset'
    ? `${code} is your Psycholexicon password reset code`
    : `${code} is your Psycholexicon verification code`;
  const html = buildOtpHtml(code, purpose);
  const text = `Your Psycholexicon code is ${code}. It expires in 10 minutes.`;
  const from = process.env.EMAIL_FROM || 'Psycholexicon <onboarding@resend.dev>';

  // 1. Resend REST API (works reliably on Render where SMTP ports are blocked)
  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (resendKey) {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from, to: [toEmail], subject, html, text }),
    });
    if (!res.ok) {
      const detail = await res.text();
      throw new Error(`Resend email failed (${res.status}): ${detail.slice(0, 200)}`);
    }
    return { sent: true, provider: 'resend' };
  }

  // 2. Brevo REST API fallback
  const brevoKey = process.env.BREVO_API_KEY?.trim();
  if (brevoKey) {
    const senderEmail = from.includes('<') ? from.split('<')[1].replace('>', '').trim() : from;
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': brevoKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sender: { name: 'Psycholexicon', email: senderEmail },
        to: [{ email: toEmail }],
        subject,
        htmlContent: html,
        textContent: text,
      }),
    });
    if (!res.ok) {
      const detail = await res.text();
      throw new Error(`Brevo email failed (${res.status}): ${detail.slice(0, 200)}`);
    }
    return { sent: true, provider: 'brevo' };
  }

  // 3. Console fallback when no email provider key is configured yet
  console.log(`[learner-otp:${purpose}] to=${toEmail} code=${code} (configure RESEND_API_KEY or BREVO_API_KEY to send real emails)`);
  const allowPreview = process.env.ALLOW_DEV_OTP_PREVIEW === 'true' || process.env.NODE_ENV !== 'production';
  return {
    sent: false,
    provider: 'console',
    ...(allowPreview ? { devPreviewCode: code } : {}),
  };
}
